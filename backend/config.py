import os
import re
from dataclasses import dataclass
from ipaddress import ip_network
from pathlib import Path
from urllib.parse import urlsplit

from .auth import valid_password_hash, verify_password
from .store import ROOT

COOKIE = "archive_session"
LOGIN_COOKIE = "archive_login"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_NONCE_SECONDS = 5 * 60
FAILURE_WINDOW_SECONDS = 10 * 60
LOCKOUT_SECONDS = 5 * 60
MAX_ACCOUNT_FAILURES = 5
# Length of secrets.token_urlsafe(32), used for session and login-nonce cookies.
TOKEN_LENGTH = 43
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

# User-facing messages that are shared by several responses.
MSG_RETRY_LATER = "잠시 후 다시 시도하세요."
MSG_LOGIN_REQUIRED = "관리자 로그인이 필요합니다."
MSG_INVALID_CREDENTIALS = "아이디 또는 비밀번호를 확인하세요."
MSG_RESTORING = "전시를 복원 중입니다. 잠시 후 다시 시도하세요."
MSG_UNSUPPORTED_IMAGE = "지원되는 단일 프레임 JPEG·PNG 사진인지 확인하세요."
MSG_RESTORE_NO_SPACE = "복원에 필요한 서버 저장 공간이 부족합니다."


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
        if self.trust_internal_proxy and self.trusted_nas_proxy:
            proxy = ip_network(self.trusted_nas_proxy)
            if proxy.num_addresses != 1:
                raise ValueError("ARCHIVE_TRUSTED_PROXY must specify a single proxy address.")
            if any(proxy.network_address in network for network in self.admin_networks):
                raise ValueError("ADMIN_ALLOWED_IPS must exclude ARCHIVE_TRUSTED_PROXY.")
        if self.secure and self.trust_internal_proxy:
            if (self.admin_path == "/admin" or not self.admin_networks
                    or any(network.prefixlen == 0 for network in self.admin_networks) or not self.trusted_nas_proxy):
                raise ValueError("HTTPS deployment needs a custom ADMIN_PATH, restricted ADMIN_ALLOWED_IPS and ARCHIVE_TRUSTED_PROXY.")
            if not self.internal_tls:
                raise ValueError("Use compose.nas.yaml for HTTPS deployments.")
