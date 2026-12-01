import hmac
import secrets
import time
from collections import deque
from ipaddress import ip_address
from threading import Lock
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import delete

from .auth import csrf_token, token_digest
from .config import (
    ADMIN_API, COOKIE, CSP, FAILURE_WINDOW_SECONDS, LOCAL_HOSTS, LOCKOUT_SECONDS, LOGIN_COOKIE,
    MAX_ACCOUNT_FAILURES, MSG_INVALID_CREDENTIALS, MSG_LOGIN_REQUIRED, MSG_RETRY_LATER, SESSION_SECONDS,
    TOKEN_LENGTH, Settings,
)
from .store import CREDENTIAL_FINGERPRINT_SETTING, AdminLogin, AdminSession, Setting


class LoginRateLimiter:
    """In-memory per-IP sliding-window rate limiter for admin login attempts."""

    WINDOW_SECONDS = 60
    MAX_ATTEMPTS = 8
    MAX_TRACKED_IPS = 2048

    def __init__(self):
        self._lock = Lock()
        self._attempts = {}

    @staticmethod
    def _too_many_attempts():
        return HTTPException(429, MSG_RETRY_LATER, headers={"Retry-After": "60"})

    def check_and_record(self, ip):
        now = time.monotonic()
        with self._lock:
            for key in list(self._attempts):
                if self._attempts[key][-1] < now - self.WINDOW_SECONDS:
                    del self._attempts[key]
            if ip not in self._attempts and len(self._attempts) >= self.MAX_TRACKED_IPS:
                raise self._too_many_attempts()
            recent = self._attempts.setdefault(ip, deque())
            while recent and recent[0] < now - self.WINDOW_SECONDS:
                recent.popleft()
            if len(recent) >= self.MAX_ATTEMPTS:
                raise self._too_many_attempts()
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


def _sync_credential_fingerprint(db, settings: Settings) -> None:
    signing = token_digest(settings.username + "\0" + settings.password_hash)
    saved = db.get(Setting, CREDENTIAL_FINGERPRINT_SETTING)
    if saved is None or saved.value != signing:
        db.execute(delete(AdminSession))
        db.execute(delete(AdminLogin))
        db.merge(Setting(key=CREDENTIAL_FINGERPRINT_SETTING, value=signing))


def _verify_admin_write_request(request: Request, path: str, settings: Settings) -> JSONResponse | None:
    if request.headers.get("origin") != settings.origin:
        return JSONResponse({"detail": "요청 출처가 올바르지 않습니다."}, status_code=403)
    is_login = request.method == "POST" and path == ADMIN_API + "/session"
    token = request.cookies.get(LOGIN_COOKIE if is_login else COOKIE, "")
    provided = request.headers.get("x-csrf-token", "").encode()
    if not token and not is_login:
        return JSONResponse({"detail": MSG_LOGIN_REQUIRED}, status_code=401)
    if len(token) != TOKEN_LENGTH or not hmac.compare_digest(provided, csrf_token(token).encode()):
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
        raise HTTPException(429, MSG_RETRY_LATER, headers={"Retry-After": str(LOCKOUT_SECONDS)})
    raise HTTPException(401, MSG_INVALID_CREDENTIALS)


def _issue_admin_session(db, request: Request, response: Response, settings: Settings, now: int) -> dict:
    expiry = now + SESSION_SECONDS
    token = secrets.token_urlsafe(32)
    expired = AdminSession.expires <= now
    old_token = request.cookies.get(COOKIE, "")
    if len(old_token) == TOKEN_LENGTH:
        expired = expired | (AdminSession.digest == token_digest(old_token))
    db.execute(delete(AdminSession).where(expired))
    db.add(AdminSession(digest=token_digest(token), expires=expiry))
    db.commit()
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
                        secure=settings.secure, samesite="lax", path="/")
    response.delete_cookie(LOGIN_COOKIE, path=ADMIN_API, httponly=True, secure=settings.secure, samesite="strict")
    return {"username": settings.username, "csrfToken": csrf_token(token)}


def _session_cleared_response(settings: Settings) -> Response:
    """204 response that drops the admin session cookie (logout and after a restore)."""
    response = Response(status_code=204)
    response.delete_cookie(COOKIE, path="/", httponly=True, secure=settings.secure, samesite="lax")
    return response
