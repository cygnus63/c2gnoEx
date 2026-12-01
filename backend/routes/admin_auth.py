import secrets
import time

from fastapi import FastAPI, Depends, HTTPException, Request, Response
from sqlalchemy import delete

from ..auth import MIN_PASSWORD_LENGTH, csrf_token, token_digest, verify_password
from ..config import (
    ADMIN_API, COOKIE, LOGIN_COOKIE, LOGIN_NONCE_SECONDS, MSG_INVALID_CREDENTIALS, MSG_RETRY_LATER, TOKEN_LENGTH,
)
from ..context import AppContext
from ..schema import Login
from ..security import _issue_admin_session, _record_login_failure, _resolve_client_ip, _session_cleared_response
from ..store import AdminLogin, AdminSession


def register_admin_auth_routes(app: FastAPI, ctx: AppContext) -> None:
    settings = ctx.settings
    rate_limiter = ctx.rate_limiter
    database = ctx.database
    require_admin = ctx.require_admin

    @app.get("/api/admin/csrf")
    def login_csrf(request: Request, response: Response):
        nonce = request.cookies.get(LOGIN_COOKIE, "")
        if len(nonce) != TOKEN_LENGTH:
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
            raise HTTPException(401, MSG_INVALID_CREDENTIALS)
        # Serialize changes to the account counter even across backend processes.
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        now = int(time.time())
        state = db.get(AdminLogin, settings.username)
        if state and state.locked_until > now:
            raise HTTPException(429, MSG_RETRY_LATER, headers={"Retry-After": str(state.locked_until - now)})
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
        if len(token) == TOKEN_LENGTH:
            db.execute(delete(AdminSession).where(AdminSession.digest == token_digest(token)))
            db.commit()
        return _session_cleared_response(settings)

