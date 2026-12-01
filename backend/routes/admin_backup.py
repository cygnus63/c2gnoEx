import errno
import sqlite3
import tarfile
import tempfile
import zlib
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from ..backup import ArchiveTooLarge, backup
from ..config import BACKUP_API, MSG_LOGIN_REQUIRED, MSG_RESTORE_NO_SPACE, RESTORE_API
from ..context import LOG, AppContext
from ..live_archive import MAX_ARCHIVE, MAX_EXPANDED, archive_lock, install_restore, remove_media, validate_restore
from ..security import _session_cleared_response
from ..uploads import _stream_upload_to_file


def register_admin_backup_routes(app: FastAPI, ctx: AppContext) -> None:
    settings = ctx.settings
    data = ctx.data
    staging = ctx.staging
    content_lock = ctx.content_lock
    restore_lock = ctx.restore_lock
    sessions = ctx.sessions
    authenticated = ctx.authenticated
    require_admin = ctx.require_admin

    @app.get(BACKUP_API, dependencies=[Depends(require_admin)])
    def download_backup():
        work = tempfile.TemporaryDirectory(prefix="backup-", dir=staging)
        snapshot = Path(work.name) / "archive.tar.gz"
        try:
            backup(data, snapshot, max_expanded=MAX_EXPANDED, max_file=MAX_ARCHIVE)
        except ArchiveTooLarge as exc:
            work.cleanup()
            raise HTTPException(413, "관리자 화면의 백업 크기 한도를 초과했습니다. 서버에서 백업해 주세요.") from exc
        except Exception as exc:
            work.cleanup()
            LOG.exception("Could not create archive backup")
            raise HTTPException(500, "백업을 만들지 못했습니다. 서버 저장 공간과 전시 데이터를 확인해 주세요.") from exc
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
        return FileResponse(snapshot, filename=f"c2gnoex-{stamp}.tar.gz", media_type="application/gzip",
                            background=BackgroundTask(work.cleanup))

    def apply_restore(request, restored_media, content):
        with archive_lock(content_lock, exclusive=True, timeout=3) as acquired:
            if not acquired:
                raise HTTPException(409, "다른 전시 요청을 처리 중입니다. 잠시 후 복원을 다시 시도해 주세요.")
            with sessions() as db:
                if not authenticated(request, db):
                    raise HTTPException(401, MSG_LOGIN_REQUIRED)
                previous = install_restore(data, db, restored_media, content)
        try:
            remove_media(previous)
        except OSError:
            LOG.exception("Could not remove previous archive media directory")

    @app.post(RESTORE_API, status_code=204, dependencies=[Depends(require_admin)])
    async def restore_backup(request: Request):
        with archive_lock(restore_lock, exclusive=True) as acquired:
            if not acquired:
                raise HTTPException(409, "다른 백업 파일을 복원 중입니다.")
            with tempfile.TemporaryDirectory(prefix="restore-", dir=staging) as work:
                source = Path(work) / "archive.tar.gz"
                restored = Path(work) / "restored"
                try:
                    await _stream_upload_to_file(
                        request, source, limit=MAX_ARCHIVE, too_large="백업 파일은 1 GiB까지 업로드할 수 있습니다."
                    )
                except OSError as exc:
                    if exc.errno != errno.ENOSPC:
                        raise
                    raise HTTPException(507, MSG_RESTORE_NO_SPACE) from exc
                try:
                    content = await run_in_threadpool(validate_restore, source, restored)
                except ArchiveTooLarge as exc:
                    raise HTTPException(413, "압축을 푼 백업은 2 GiB까지 복원할 수 있습니다.") from exc
                except (EOFError, OSError, ValueError, TypeError, sqlite3.Error, tarfile.TarError, zlib.error) as exc:
                    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                        raise HTTPException(507, MSG_RESTORE_NO_SPACE) from exc
                    raise HTTPException(422, "올바른 c2gnoEx 백업 파일인지 확인해 주세요.") from exc
                await run_in_threadpool(apply_restore, request, restored / "media", content)
        return _session_cleared_response(settings)

