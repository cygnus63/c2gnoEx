import logging
import time
from contextlib import asynccontextmanager
from threading import BoundedSemaphore

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select, update

from .auth import token_digest
from .config import (
    ADMIN_API, BACKUP_API, COOKIE, CSP, FAILURE_WINDOW_SECONDS, LOCAL_HOSTS, LOCKOUT_SECONDS, LOGIN_COOKIE,
    LOGIN_NONCE_SECONDS, MAX_ACCOUNT_FAILURES, MSG_LOGIN_REQUIRED, MSG_RESTORING, RESTORE_API, SESSION_SECONDS,
    TOKEN_LENGTH, WRITE_METHODS, Settings,
)
from .context import AppContext
from .live_archive import active_media, archive_lock
from .routes.admin_auth import register_admin_auth_routes
from .routes.admin_backup import register_admin_backup_routes
from .routes.admin_exhibitions import register_admin_exhibitions_routes
from .routes.admin_media import register_admin_media_routes
from .routes.media import register_media_routes
from .routes.pages import register_pages_routes
from .routes.public_api import register_public_api_routes
from .security import (
    LoginRateLimiter, _apply_security_headers, _compute_local_aliases, _is_admin_network_allowed,
    _sync_credential_fingerprint, _verify_admin_write_request,
)
from .store import ROOT, AdminSession, Base, ExhibitionRow, MediaJob, make_session_factory, migrate_media_layout, seed
from .uploads import _cleanup_incomplete_uploads

# Re-exported for callers that import these from backend.main (e.g. the test suite).
__all__ = [
    "ADMIN_API", "BACKUP_API", "COOKIE", "CSP", "FAILURE_WINDOW_SECONDS", "LOCAL_HOSTS", "LOCKOUT_SECONDS",
    "LOGIN_COOKIE", "LOGIN_NONCE_SECONDS", "MAX_ACCOUNT_FAILURES", "RESTORE_API", "SESSION_SECONDS",
    "WRITE_METHODS", "LoginRateLimiter", "Settings", "app", "create_app",
]

LOG = logging.getLogger(__name__)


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
            # Posters for existing photos are generated on first request (routes/media.py).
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
                    response = JSONResponse({"detail": MSG_RESTORING},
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
        if len(token) != TOKEN_LENGTH:
            return False
        row = db.get(AdminSession, token_digest(token))
        return row is not None and row.expires > int(time.time())

    def require_admin(request: Request, db=Depends(database)):
        if not authenticated(request, db):
            raise HTTPException(401, MSG_LOGIN_REQUIRED)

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

    ctx = AppContext(
        settings=settings,
        admin_path=admin_path,
        data=data,
        staging=staging,
        processing=processing,
        content_lock=content_lock,
        restore_lock=restore_lock,
        sessions=sessions,
        image_slots=image_slots,
        rate_limiter=rate_limiter,
        database=database,
        authenticated=authenticated,
        require_admin=require_admin,
        find_row=find_row,
    )
    # Registration order is route matching order; keep it identical to the original registration order.
    register_pages_routes(app, ctx)
    register_public_api_routes(app, ctx)
    register_admin_auth_routes(app, ctx)
    register_admin_backup_routes(app, ctx)
    register_admin_exhibitions_routes(app, ctx)
    register_admin_media_routes(app, ctx)
    register_media_routes(app, ctx)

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
