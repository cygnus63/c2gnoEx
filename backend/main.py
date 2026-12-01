import errno
import hmac
import logging
import os
import re
import secrets
import shutil
import sqlite3
import tarfile
import tempfile
import time
import zlib
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from ipaddress import ip_address, ip_network
from pathlib import Path
from threading import BoundedSemaphore, Lock
from urllib.parse import unquote, urlsplit
from uuid import UUID, uuid4

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from starlette.background import BackgroundTask

from .auth import MIN_PASSWORD_LENGTH, csrf_token, token_digest, valid_password_hash, verify_password
from .backup import ArchiveTooLarge, backup
from .image_worker import poster_thumbnail
from .live_archive import MAX_ARCHIVE, MAX_EXPANDED, active_media, archive_lock, install_restore, remove_media, validate_restore
from .schema import Exhibition, Login, Save, publication_errors, rendering_errors, structural_errors
from .storage import (
    IMAGE_TIMEOUT_SECONDS, MAX_UPLOAD_BYTES, detect_image_magic, format_extension,
    media_variant_path, publish_converted_assets, run_image_worker, validate_upload_extension,
)
from .store import (
    ROOT, AdminLogin, AdminSession, Base, ExhibitionRow, Media, MediaJob, PublicMedia, Setting,
    admin_document, exhibition_view, image_url, make_session_factory, media_ids, migrate_media_layout, seed, summary, viewer_document,
)

COOKIE = "archive_session"
LOGIN_COOKIE = "archive_login"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_NONCE_SECONDS = 5 * 60
FAILURE_WINDOW_SECONDS = 10 * 60
LOCKOUT_SECONDS = 5 * 60
MAX_ACCOUNT_FAILURES = 5
MAX_UPLOAD = MAX_UPLOAD_BYTES
ADMIN_API = "/api/admin"
BACKUP_API = ADMIN_API + "/backup"
RESTORE_API = ADMIN_API + "/restore"
WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")
CSP = (
    "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; "
    "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; "
    "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net"
)
LOG = logging.getLogger(__name__)


@dataclass(frozen=True)
class Settings:
    data: Path
    origin: str
    username: str
    password_hash: str
    trust_internal_proxy: bool = False
    admin_path: str = "/admin"
    admin_allowed_ips: str = ""
    trusted_nas_proxy: str = ""
    internal_tls: bool = False

    @classmethod
    def from_env(cls):
        return cls(
            Path(os.environ.get("ARCHIVE_DATA_DIR", ROOT / "data")),
            os.environ.get("APP_ORIGIN", "http://127.0.0.1:8000").rstrip("/"),
            os.environ.get("ADMIN_USERNAME", "admin"),
            os.environ.get("ADMIN_PASSWORD_HASH", ""),
            os.environ.get("TRUST_INTERNAL_PROXY") == "1",
            os.environ.get("ADMIN_PATH", "/admin"),
            os.environ.get("ADMIN_ALLOWED_IPS", ""),
            os.environ.get("ARCHIVE_TRUSTED_PROXY", ""),
            os.environ.get("ARCHIVE_INTERNAL_TLS") == "1",
        )

    @property
    def secure(self):
        return self.origin.startswith("https://")

    @property
    def admin_networks(self):
        return tuple(ip_network(value.strip()) for value in self.admin_allowed_ips.split(",") if value.strip())

    def validate(self):
        url = urlsplit(self.origin)
        if (url.scheme not in ("http", "https") or not url.hostname or url.username
                or url.path or url.query or url.fragment
                or (not self.secure and url.hostname not in LOCAL_HOSTS)):
            raise ValueError("APP_ORIGIN must be a canonical HTTPS origin or a local HTTP test origin.")
        if not self.username or not valid_password_hash(self.password_hash):
            raise ValueError("Set ADMIN_USERNAME and ADMIN_PASSWORD_HASH (python -m backend.auth).")
        if self.secure and verify_password("admin", self.password_hash):
            raise ValueError("The local development password cannot be used on HTTPS deployments.")
        if not re.fullmatch(r"/admin(?:-[a-z0-9]{16,64})?", self.admin_path):
            raise ValueError("ADMIN_PATH must be /admin or /admin- followed by 16–64 lowercase letters or digits.")
        if self.secure and self.trust_internal_proxy:
            if (self.admin_path == "/admin" or not self.admin_networks
                    or any(network.prefixlen == 0 for network in self.admin_networks) or not self.trusted_nas_proxy):
                raise ValueError("HTTPS deployment needs a custom ADMIN_PATH, restricted ADMIN_ALLOWED_IPS and ARCHIVE_TRUSTED_PROXY.")
            if ip_network(self.trusted_nas_proxy).num_addresses != 1:
                raise ValueError("ARCHIVE_TRUSTED_PROXY must specify a single proxy address.")
            if not self.internal_tls:
                raise ValueError("Use compose.nas.yaml for HTTPS deployments.")


class LoginRateLimiter:
    """In-memory per-IP sliding-window rate limiter for admin login attempts."""

    WINDOW_SECONDS = 60
    MAX_ATTEMPTS = 8
    MAX_TRACKED_IPS = 2048

    def __init__(self):
        self._lock = Lock()
        self._attempts = {}

    def check_and_record(self, ip):
        now = time.monotonic()
        with self._lock:
            for key in list(self._attempts):
                if self._attempts[key][-1] < now - self.WINDOW_SECONDS:
                    del self._attempts[key]
            if ip not in self._attempts and len(self._attempts) >= self.MAX_TRACKED_IPS:
                raise HTTPException(429, "잠시 후 다시 시도하세요.", headers={"Retry-After": "60"})
            recent = self._attempts.setdefault(ip, deque())
            while recent and recent[0] < now - self.WINDOW_SECONDS:
                recent.popleft()
            if len(recent) >= self.MAX_ATTEMPTS:
                raise HTTPException(429, "잠시 후 다시 시도하세요.", headers={"Retry-After": "60"})
            recent.append(now)


def _compute_local_aliases(settings: Settings) -> set[str]:
    if settings.secure:
        return set()
    origin = urlsplit(settings.origin)
    port = origin.port or 80
    loopback_hosts = {f"[{host}]" if ":" in host else host for host in LOCAL_HOSTS}
    aliases = {f"{host}:{port}" for host in loopback_hosts}
    if port == 80:
        aliases.update(loopback_hosts)
    aliases.discard(origin.netloc.lower())
    return aliases


def _resolve_client_ip(request: Request, trust_internal_proxy: bool):
    value = request.client.host if request.client else ""
    if trust_internal_proxy:
        value = request.headers.get("x-archive-client", value)
    try:
        address = ip_address(value)
    except ValueError:
        return None
    return getattr(address, "ipv4_mapped", None) or address


def _is_admin_network_allowed(request: Request, admin_networks: tuple, trust_internal_proxy: bool) -> bool:
    if not admin_networks:
        return True
    address = _resolve_client_ip(request, trust_internal_proxy)
    return address is not None and any(address in network for network in admin_networks)


def _cleanup_incomplete_uploads(staging: Path) -> None:
    for incomplete in staging.glob("upload-*"):
        if incomplete.is_dir() and not incomplete.is_symlink():
            shutil.rmtree(incomplete)


def _sync_credential_fingerprint(db, settings: Settings) -> None:
    signing = token_digest(settings.username + "\0" + settings.password_hash)
    saved = db.get(Setting, "credential_fingerprint")
    if saved is None or saved.value != signing:
        db.execute(delete(AdminSession))
        db.execute(delete(AdminLogin))
        db.merge(Setting(key="credential_fingerprint", value=signing))


def _verify_admin_write_request(request: Request, path: str, settings: Settings) -> JSONResponse | None:
    if request.headers.get("origin") != settings.origin:
        return JSONResponse({"detail": "요청 출처가 올바르지 않습니다."}, status_code=403)
    is_login = request.method == "POST" and path == ADMIN_API + "/session"
    token = request.cookies.get(LOGIN_COOKIE if is_login else COOKIE, "")
    provided = request.headers.get("x-csrf-token", "").encode()
    if not token and not is_login:
        return JSONResponse({"detail": "관리자 로그인이 필요합니다."}, status_code=401)
    if len(token) != 43 or not hmac.compare_digest(provided, csrf_token(token).encode()):
        return JSONResponse({"detail": "요청 확인에 실패했습니다. 페이지를 새로고침해 주세요."}, status_code=403)
    return None


def _apply_security_headers(response: Response, settings: Settings, admin_ui: bool, path: str, scheme: str) -> None:
    if (admin_ui or path.startswith(("/api/", "/media/", "/exhibitions/"))) and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "no-referrer" if admin_ui else "strict-origin-when-cross-origin"
    if response.headers.get("content-type", "").startswith("text/html"):
        response.headers["Content-Security-Policy"] = CSP
    if settings.secure and scheme == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000"


def _record_login_failure(db, username: str, now: int) -> None:
    state = db.get(AdminLogin, username)
    if state is None:
        state = AdminLogin(username=username, failures=0, window_started=now, locked_until=0)
        db.add(state)
    elif state.locked_until or now - state.window_started >= FAILURE_WINDOW_SECONDS:
        state.failures = 0
        state.window_started = now
        state.locked_until = 0
    state.failures += 1
    if state.failures >= MAX_ACCOUNT_FAILURES:
        state.locked_until = now + LOCKOUT_SECONDS
    db.commit()
    if state.locked_until:
        raise HTTPException(429, "잠시 후 다시 시도하세요.", headers={"Retry-After": str(LOCKOUT_SECONDS)})
    raise HTTPException(401, "아이디 또는 비밀번호를 확인하세요.")


def _issue_admin_session(db, request: Request, response: Response, settings: Settings, now: int) -> dict:
    expiry = now + SESSION_SECONDS
    token = secrets.token_urlsafe(32)
    expired = AdminSession.expires <= now
    old_token = request.cookies.get(COOKIE, "")
    if len(old_token) == 43:
        expired = expired | (AdminSession.digest == token_digest(old_token))
    db.execute(delete(AdminSession).where(expired))
    db.add(AdminSession(digest=token_digest(token), expires=expiry))
    db.commit()
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
                        secure=settings.secure, samesite="lax", path="/")
    response.delete_cookie(LOGIN_COOKIE, path=ADMIN_API, httponly=True, secure=settings.secure, samesite="strict")
    return {"username": settings.username, "csrfToken": csrf_token(token)}


def _parse_upload_length(request: Request) -> int:
    try:
        return int(request.headers.get("content-length", "0"))
    except ValueError as exc:
        raise HTTPException(400, "잘못된 파일 크기입니다.") from exc


async def _stream_upload_to_file(request: Request, destination: Path, *, limit=MAX_UPLOAD,
                                 too_large="사진은 20 MiB까지 업로드할 수 있습니다.") -> None:
    if _parse_upload_length(request) > limit:
        raise HTTPException(413, too_large)
    size = 0
    with destination.open("wb") as output:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, too_large)
            if chunk:
                await run_in_threadpool(output.write, chunk)


def _etag_matches(etag: str | None, if_none_match: str) -> bool:
    if not etag or not if_none_match:
        return False
    if if_none_match.strip() == "*":
        return True
    return etag in [tag.strip().removeprefix("W/") for tag in if_none_match.split(",")]


def create_app(settings=None):
    settings = settings or Settings.from_env()
    admin_path = settings.admin_path
    data = settings.data.resolve()
    media_folder = data / "media"
    staging = data / "staging"
    processing = data / ".processing"
    content_lock = staging / "content.lock"
    restore_lock = staging / "restore.lock"
    engine, sessions = make_session_factory(data)
    image_slots = BoundedSemaphore(2)
    rate_limiter = LoginRateLimiter()
    admin_networks = settings.admin_networks
    local_aliases = _compute_local_aliases(settings)

    def admin_network_allows(request):
        return _is_admin_network_allowed(request, admin_networks, settings.trust_internal_proxy)

    @asynccontextmanager
    async def lifespan(_):
        settings.validate()
        media_folder.mkdir(parents=True, exist_ok=True)
        staging.mkdir(parents=True, exist_ok=True)
        processing.mkdir(parents=True, exist_ok=True)
        _cleanup_incomplete_uploads(staging)
        _cleanup_incomplete_uploads(processing)
        with engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA journal_mode=WAL")
        Base.metadata.create_all(engine)
        with sessions.begin() as db:
            seed(db, media_folder)
            migrate_media_layout(db, active_media(data, db))
            db.execute(
                update(MediaJob)
                .where(MediaJob.status.in_(("pending", "processing")))
                .values(status="failed", error="서버가 재시작되어 사진 처리가 중단되었습니다.")
            )
            _sync_credential_fingerprint(db, settings)
        try:
            yield
        finally:
            engine.dispose()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    class ArchiveAccess:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            path = scope.get("path", "")
            uses_data = path.startswith(("/api/", "/media/", "/exhibitions/", admin_path + "/preview/"))
            if scope["type"] != "http" or not uses_data or path == RESTORE_API:
                await self.app(scope, receive, send)
                return
            # Hold through the response because FileResponse opens the photo after the route returns.
            with archive_lock(content_lock) as acquired:
                if acquired:
                    await self.app(scope, receive, send)
                else:
                    response = JSONResponse({"detail": "전시를 복원 중입니다. 잠시 후 다시 시도하세요."},
                                            status_code=503, headers={"Retry-After": "2"})
                    await response(scope, receive, send)

    app.add_middleware(ArchiveAccess)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request, exc):
        details = [{key: error[key] for key in ("loc", "msg", "type")} for error in exc.errors()]
        return JSONResponse({"detail": details}, status_code=422)

    def database():
        with sessions() as db:
            yield db

    def authenticated(request: Request, db):
        if not admin_network_allows(request):
            return False
        token = request.cookies.get(COOKIE, "")
        if len(token) != 43:
            return False
        row = db.get(AdminSession, token_digest(token))
        return row is not None and row.expires > int(time.time())

    def require_admin(request: Request, db=Depends(database)):
        if not authenticated(request, db):
            raise HTTPException(401, "관리자 로그인이 필요합니다.")

    @app.middleware("http")
    async def boundaries(request, call_next):
        path = request.url.path
        admin_ui = path == admin_path or path.startswith(admin_path + "/")
        admin_api = path == ADMIN_API or path.startswith(ADMIN_API + "/")
        scheme = request.url.scheme
        if settings.trust_internal_proxy:
            scheme = "https" if request.headers.get("x-archive-scheme") == "https" else "http"
            request.scope["scheme"] = scheme
        if settings.secure and scheme != "https" and path != "/health":
            if request.method in {"GET", "HEAD"}:
                destination = request.url.replace(scheme="", netloc="")
                return RedirectResponse(settings.origin + str(destination), status_code=308)
            return JSONResponse({"detail": "HTTPS 연결이 필요합니다."}, status_code=403)
        if (admin_ui or admin_api) and not admin_network_allows(request):
            return JSONResponse({"detail": "Not Found"}, status_code=404, headers={"Cache-Control": "no-store"})
        if (admin_ui and request.method in {"GET", "HEAD"}
                and request.headers.get("host", "").lower() in local_aliases):
            destination = request.url.replace(scheme="", netloc="")
            return RedirectResponse(settings.origin + str(destination), headers={"Cache-Control": "no-store"})
        if admin_api and request.method in WRITE_METHODS:
            if failure := _verify_admin_write_request(request, path, settings):
                return failure
        response = await call_next(request)
        _apply_security_headers(response, settings, admin_ui, path, scheme)
        return response

    def find_row(db, key, public=False):
        if public:
            row = db.scalar(select(ExhibitionRow).where(ExhibitionRow.slug == key, ExhibitionRow.status == "published"))
        else:
            row = db.get(ExhibitionRow, key)
        if not row:
            raise HTTPException(404, "전시를 찾을 수 없습니다.")
        return row

    @app.get("/health")
    def health(db=Depends(database)):
        if not db.get(Setting, "samples_v1"):
            raise HTTPException(503, "데이터 초기화가 필요합니다.")
        return {"status": "ok"}

    @app.get("/")
    def archive():
        return FileResponse(ROOT / "index.html")

    def gallery_page():
        index = (ROOT / "index.html").read_text(encoding="utf-8")
        return HTMLResponse(index.replace("<head>", '<head>\n  <base href="/">', 1))

    @app.get("/exhibitions/{slug}")
    def exhibition_page(slug: str, db=Depends(database)):
        find_row(db, slug, public=True)
        return gallery_page()

    @app.get(admin_path + "/preview/draft", dependencies=[Depends(require_admin)])
    def draft_preview_page():
        return gallery_page()

    @app.get(admin_path + "/preview/{key}")
    def preview_page(key: str, db=Depends(database), _=Depends(require_admin)):
        find_row(db, key)
        return gallery_page()

    @app.get("/api/exhibitions")
    def list_exhibitions(db=Depends(database)):
        rows = db.scalars(select(ExhibitionRow).where(ExhibitionRow.status == "published")
                          .order_by(ExhibitionRow.sort_order, ExhibitionRow.slug))
        return [summary(row) for row in rows]

    @app.get("/api/exhibitions/{slug}")
    def public_exhibition(slug: str, db=Depends(database)):
        return viewer_document(find_row(db, slug, public=True))

    @app.get("/api/admin/csrf")
    def login_csrf(request: Request, response: Response):
        nonce = request.cookies.get(LOGIN_COOKIE, "")
        if len(nonce) != 43:
            nonce = secrets.token_urlsafe(32)
            response.set_cookie(LOGIN_COOKIE, nonce, max_age=LOGIN_NONCE_SECONDS, httponly=True,
                                secure=settings.secure, samesite="strict", path=ADMIN_API)
        return {"csrfToken": csrf_token(nonce)}

    @app.post("/api/admin/session")
    def login(payload: Login, request: Request, response: Response, db=Depends(database)):
        rate_limiter.check_and_record(_resolve_client_ip(request, settings.trust_internal_proxy))
        valid_password = verify_password(payload.password, settings.password_hash)
        if settings.secure and len(payload.password) < MIN_PASSWORD_LENGTH:
            valid_password = False
        if payload.username != settings.username:
            raise HTTPException(401, "아이디 또는 비밀번호를 확인하세요.")
        # Serialize changes to the account counter even across backend processes.
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        now = int(time.time())
        state = db.get(AdminLogin, settings.username)
        if state and state.locked_until > now:
            raise HTTPException(429, "잠시 후 다시 시도하세요.", headers={"Retry-After": str(state.locked_until - now)})
        if not valid_password:
            _record_login_failure(db, settings.username, now)
        if state is not None:
            db.delete(state)
        return _issue_admin_session(db, request, response, settings, now)

    @app.get("/api/admin/session")
    def check_session(request: Request, _=Depends(require_admin)):
        return {"username": settings.username, "csrfToken": csrf_token(request.cookies[COOKIE])}

    @app.delete("/api/admin/session", status_code=204)
    def logout(request: Request, db=Depends(database)):
        token = request.cookies.get(COOKIE, "")
        if len(token) == 43:
            db.execute(delete(AdminSession).where(AdminSession.digest == token_digest(token)))
            db.commit()
        response = Response(status_code=204)
        response.delete_cookie(COOKIE, path="/", httponly=True, secure=settings.secure, samesite="lax")
        return response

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
                    raise HTTPException(401, "관리자 로그인이 필요합니다.")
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
                    raise HTTPException(507, "복원에 필요한 서버 저장 공간이 부족합니다.") from exc
                try:
                    content = await run_in_threadpool(validate_restore, source, restored)
                except ArchiveTooLarge as exc:
                    raise HTTPException(413, "압축을 푼 백업은 2 GiB까지 복원할 수 있습니다.") from exc
                except (EOFError, OSError, ValueError, TypeError, sqlite3.Error, tarfile.TarError, zlib.error) as exc:
                    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                        raise HTTPException(507, "복원에 필요한 서버 저장 공간이 부족합니다.") from exc
                    raise HTTPException(422, "올바른 c2gnoEx 백업 파일인지 확인해 주세요.") from exc
                await run_in_threadpool(apply_restore, request, restored / "media", content)
        response = Response(status_code=204)
        response.delete_cookie(COOKIE, path="/", httponly=True, secure=settings.secure, samesite="lax")
        return response

    @app.get("/api/admin/exhibitions", dependencies=[Depends(require_admin)])
    def admin_list(db=Depends(database)):
        rows = db.scalars(select(ExhibitionRow).order_by(ExhibitionRow.sort_order, ExhibitionRow.slug))
        return [
            {
                "id": row.id,
                "slug": row.slug,
                "status": row.status,
                "title": row.document["titleWall"]["koreanTitle"],
                "order": row.sort_order,
                "artist": row.document["poster"].get("artist", ""),
                "period": row.document["poster"].get("period", ""),
                "stationCount": len(row.document.get("stations", [])),
                "artworkCount": sum(len(s.get("panels", [])) for s in row.document.get("stations", [])),
                "posterThumb": image_url(row.document["poster"].get("mediaId"), "poster"),
            }
            for row in rows
        ]

    @app.get("/api/admin/exhibitions/{key}", dependencies=[Depends(require_admin)])
    def admin_read(key: str, db=Depends(database)):
        return admin_document(find_row(db, key))

    @app.get("/api/admin/exhibitions/{key}/preview", dependencies=[Depends(require_admin)])
    def preview_data(key: str, db=Depends(database)):
        row = find_row(db, key)
        if errors := rendering_errors(Exhibition.model_validate(row.document)):
            raise HTTPException(422, errors)
        return viewer_document(row, public=False)

    @app.post("/api/admin/exhibitions/preview", dependencies=[Depends(require_admin)])
    def draft_preview_data(exhibition: Exhibition):
        errors = structural_errors(exhibition)
        if not any(step.visible for step in exhibition.tour):
            errors.append("표시할 관람 단계를 하나 이상 선택하세요.")
        if errors:
            raise HTTPException(422, errors)
        return exhibition_view(exhibition.model_dump(mode="json"), public=False)

    def save_exhibition(db, payload, existing=None):
        exhibition = payload.exhibition
        errors = structural_errors(exhibition)
        if payload.status == "published":
            errors += publication_errors(exhibition)
        ids = media_ids(exhibition)
        if ids and ids != set(db.scalars(select(Media.id).where(Media.id.in_(ids)))):
            errors.append("업로드가 완료되지 않은 사진이 있습니다.")
        if errors:
            raise HTTPException(422, errors)
        if existing and existing.has_published and exhibition.slug != existing.slug:
            raise HTTPException(409, "처음 공개된 주소는 변경할 수 없습니다.")
        values = dict(slug=exhibition.slug, sort_order=exhibition.order, status=payload.status,
                      document=exhibition.model_dump(mode="json"),
                      has_published=payload.status == "published" or bool(existing and existing.has_published))
        try:
            if existing:
                key = existing.id
                result = db.execute(update(ExhibitionRow)
                                    .where(ExhibitionRow.id == key, ExhibitionRow.version == payload.version)
                                    .values(**values, version=ExhibitionRow.version + 1))
                if result.rowcount != 1:
                    raise HTTPException(409, "다른 탭에서 먼저 저장했습니다. 내용을 복사한 뒤 최신 버전을 다시 여세요.")
                db.execute(delete(PublicMedia).where(PublicMedia.exhibition_id == key))
            else:
                key = str(uuid4())
                db.add(ExhibitionRow(id=key, **values, version=1))
                db.flush()
            if payload.status == "published":
                db.add_all(PublicMedia(exhibition_id=key, media_id=mid)
                           for mid in media_ids(exhibition, visible_only=True))
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "이미 사용 중인 전시 주소입니다.") from exc
        return admin_document(db.get(ExhibitionRow, key))

    @app.post("/api/admin/exhibitions", status_code=201, dependencies=[Depends(require_admin)])
    def admin_create(payload: Save, db=Depends(database)):
        if payload.status != "draft":
            raise HTTPException(422, "먼저 새 전시를 초안으로 저장하세요.")
        return save_exhibition(db, payload)

    @app.put("/api/admin/exhibitions/{key}", dependencies=[Depends(require_admin)])
    def admin_update(key: str, payload: Save, db=Depends(database)):
        return save_exhibition(db, payload, find_row(db, key))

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
                    raise RuntimeError("전시를 복원 중입니다. 잠시 후 다시 시도하세요.")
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
            with sessions.begin() as db:
                job = db.get(MediaJob, key)
                if job:
                    job.status = "failed"
                    job.error = "사진 변환 시간이 초과됐습니다. 다시 시도하세요."
        except ValueError:
            with sessions.begin() as db:
                job = db.get(MediaJob, key)
                if job:
                    job.status = "failed"
                    job.error = "지원되는 단일 프레임 JPEG·PNG 사진인지 확인하세요."
        except Exception as exc:
            LOG.exception("Failed to process uploaded media %s", key)
            with sessions.begin() as db:
                job = db.get(MediaJob, key)
                if job:
                    job.status = "failed"
                    job.error = str(exc) if isinstance(exc, RuntimeError) else "사진 처리 중 오류가 발생했습니다."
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
                raise HTTPException(422, "지원되는 단일 프레임 JPEG·PNG 사진인지 확인하세요.")
            with sessions.begin() as db:
                db.add(MediaJob(id=key, status="pending", error=None, created_at=int(time.time())))
        except Exception:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise
        background_tasks.add_task(process_media_job, key, temp_dir, source)
        return {
            "id": key,
            "status": "pending",
            "thumbnail": f"/media/{key}/thumb",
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
                "thumbnail": f"/media/{media_key}/thumb" if job.status == "ready" else None,
            }
        if db.get(Media, media_key) is not None:
            return {
                "id": media_key,
                "status": "ready",
                "error": None,
                "thumbnail": f"/media/{media_key}/thumb",
            }
        raise HTTPException(404, "사진을 찾을 수 없습니다.")

    @app.get("/media/originals/{path:path}")
    def blocked_original_media(path: str):
        raise HTTPException(403, "원본 파일에는 직접 접근할 수 없습니다.")

    @app.get("/media/{key}/{variant}")
    def media(key: UUID, variant: str, request: Request, db=Depends(database)):
        key = str(key)
        if variant not in ("display", "thumb", "poster") or not db.get(Media, key):
            raise HTTPException(404)
        is_public = bool(db.scalar(select(PublicMedia.media_id).where(PublicMedia.media_id == key).limit(1)))
        if not is_public and not authenticated(request, db):
            raise HTTPException(404)
        path = media_variant_path(active_media(data, db), key, "thumb" if variant == "poster" else variant)
        if path.is_symlink() or not path.is_file():
            raise HTTPException(404)
        try:
            stat_result = path.stat()
        except FileNotFoundError as exc:
            raise HTTPException(404) from exc
        cache_control = "private, no-cache" if is_public else "no-store"
        if variant == "poster":
            etag = f'"poster-v1-{stat_result.st_mtime_ns}-{stat_result.st_size}"'
            headers = {"Cache-Control": cache_control, "ETag": etag}
            if is_public and _etag_matches(etag, request.headers.get("if-none-match", "")):
                return Response(status_code=304, headers=headers)
            try:
                poster = poster_thumbnail(path)
            except FileNotFoundError as exc:
                raise HTTPException(404) from exc
            return Response(poster, media_type="image/webp", headers=headers)
        response = FileResponse(
            path,
            media_type="image/webp",
            stat_result=stat_result,
            headers={"Cache-Control": cache_control},
        )
        if is_public and _etag_matches(response.headers.get("etag"), request.headers.get("if-none-match", "")):
            return Response(
                status_code=304,
                headers={
                    "Cache-Control": "private, no-cache",
                    "ETag": response.headers["etag"],
                    "Last-Modified": response.headers["last-modified"],
                },
            )
        return response

    app.mount("/js", StaticFiles(directory=ROOT / "js"))
    app.mount("/css", StaticFiles(directory=ROOT / "css"))
    @app.get(admin_path, include_in_schema=False)
    def admin_redirect():
        return RedirectResponse(admin_path + "/", status_code=308)

    @app.get(admin_path + "/index.html", include_in_schema=False)
    def admin_index_redirect():
        return RedirectResponse(admin_path + "/", status_code=308)

    app.mount(admin_path, StaticFiles(directory=ROOT / "admin", html=True))
    return app


app = create_app()
