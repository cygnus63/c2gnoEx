import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from threading import BoundedSemaphore

from sqlalchemy.orm import sessionmaker

from .config import Settings
from .security import LoginRateLimiter

# Route modules keep logging under the name used before they were split out of backend.main.
LOG = logging.getLogger("backend.main")


@dataclass(frozen=True, eq=False)
class AppContext:
    """Per-app state shared by the route registration functions in backend.routes.

    The dependency callables must be the exact objects created in create_app():
    FastAPI caches dependency results per callable within a request.
    """

    settings: Settings
    admin_path: str
    data: Path
    staging: Path
    processing: Path
    content_lock: Path
    restore_lock: Path
    sessions: sessionmaker
    image_slots: BoundedSemaphore
    rate_limiter: LoginRateLimiter
    database: Callable
    authenticated: Callable
    require_admin: Callable
    find_row: Callable
