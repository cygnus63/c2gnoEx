import shutil
import tempfile
import time
from pathlib import Path
from urllib.parse import unquote
from uuid import UUID, uuid4

from fastapi import FastAPI, BackgroundTasks, Depends, HTTPException, Request

from ..config import MSG_RESTORING, MSG_UNSUPPORTED_IMAGE
from ..context import LOG, AppContext
from ..live_archive import active_media, archive_lock
from ..storage import (
    IMAGE_TIMEOUT_SECONDS, detect_image_magic, format_extension, publish_converted_assets, run_image_worker,
    validate_upload_extension,
)
from ..store import Media, MediaJob, image_url
from ..uploads import _stream_upload_to_file


def register_admin_media_routes(app: FastAPI, ctx: AppContext) -> None:
    data = ctx.data
    processing = ctx.processing
    content_lock = ctx.content_lock
    sessions = ctx.sessions
    image_slots = ctx.image_slots
    database = ctx.database
    require_admin = ctx.require_admin

    def mark_job_failed(key: str, error: str) -> None:
        with sessions.begin() as db:
            job = db.get(MediaJob, key)
            if job:
                job.status = "failed"
                job.error = error

    def process_media_job(key: str, temp_dir: Path, source: Path) -> None:
        acquired = False
        try:
            with sessions.begin() as db:
                job = db.get(MediaJob, key)
                if job:
                    job.status = "processing"
            acquired = image_slots.acquire(timeout=IMAGE_TIMEOUT_SECONDS)
            if not acquired:
                raise TimeoutError("Image processing capacity reached")
            metadata = run_image_worker(source, temp_dir, key)
            ext = format_extension(metadata["format"])
            with archive_lock(content_lock, timeout=5) as locked:
                if not locked:
                    raise RuntimeError(MSG_RESTORING)
                published: list[Path] = []
                try:
                    with sessions.begin() as db:
                        destination = active_media(data, db)
                        published = publish_converted_assets(source, temp_dir, key, ext, destination)
                        db.add(Media(id=key))
                        job = db.get(MediaJob, key)
                        if job:
                            job.status = "ready"
                            job.error = None
                except Exception:
                    for target in published:
                        target.unlink(missing_ok=True)
                    raise
        except TimeoutError:
            mark_job_failed(key, "사진 변환 시간이 초과됐습니다. 다시 시도하세요.")
        except ValueError:
            mark_job_failed(key, MSG_UNSUPPORTED_IMAGE)
        except Exception as exc:
            LOG.exception("Failed to process uploaded media %s", key)
            mark_job_failed(key, str(exc) if isinstance(exc, RuntimeError) else "사진 처리 중 오류가 발생했습니다.")
        finally:
            if acquired:
                image_slots.release()
            shutil.rmtree(temp_dir, ignore_errors=True)

    @app.post("/api/admin/media", status_code=202, dependencies=[Depends(require_admin)])
    async def upload(request: Request, background_tasks: BackgroundTasks):
        raw_filename = request.headers.get("x-upload-filename")
        if raw_filename:
            try:
                validate_upload_extension(unquote(raw_filename))
            except ValueError as exc:
                raise HTTPException(400, "JPG 또는 PNG 사진만 업로드할 수 있습니다.") from exc
        key = str(uuid4())
        temp_dir = Path(tempfile.mkdtemp(prefix="upload-", dir=processing))
        source = temp_dir / "upload"
        try:
            await _stream_upload_to_file(request, source)
            with source.open("rb") as stream:
                header = stream.read(12)
            if detect_image_magic(header) is None:
                raise HTTPException(422, MSG_UNSUPPORTED_IMAGE)
            with sessions.begin() as db:
                db.add(MediaJob(id=key, status="pending", error=None, created_at=int(time.time())))
        except Exception:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise
        background_tasks.add_task(process_media_job, key, temp_dir, source)
        return {
            "id": key,
            "status": "pending",
            "thumbnail": image_url(key, "thumb"),
            "statusUrl": f"/api/admin/media/{key}/status",
        }

    @app.get("/api/admin/media/{key}/status", dependencies=[Depends(require_admin)])
    def media_status(key: UUID, db=Depends(database)):
        media_key = str(key)
        job = db.get(MediaJob, media_key)
        if job is not None:
            return {
                "id": media_key,
                "status": job.status,
                "error": job.error,
                "thumbnail": image_url(media_key, "thumb") if job.status == "ready" else None,
            }
        if db.get(Media, media_key) is not None:
            return {
                "id": media_key,
                "status": "ready",
                "error": None,
                "thumbnail": image_url(media_key, "thumb"),
            }
        raise HTTPException(404, "사진을 찾을 수 없습니다.")

