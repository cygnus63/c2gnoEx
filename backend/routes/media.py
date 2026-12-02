import logging
from threading import BoundedSemaphore
from uuid import UUID

from fastapi import FastAPI, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import select

from ..context import AppContext
from ..live_archive import active_media
from ..storage import ensure_poster, media_variant_path
from ..store import Media, PublicMedia

LOG = logging.getLogger("backend.main")
POSTER_WAIT_SECONDS = 10


def _etag_matches(etag: str | None, if_none_match: str) -> bool:
    if not etag or not if_none_match:
        return False
    if if_none_match.strip() == "*":
        return True
    return etag in [tag.strip().removeprefix("W/") for tag in if_none_match.split(",")]


def register_media_routes(app: FastAPI, ctx: AppContext) -> None:
    data = ctx.data
    database = ctx.database
    authenticated = ctx.authenticated
    poster_slots = BoundedSemaphore(2)

    def generate_poster(media_root, key):
        # Photos from before posters were stored get theirs on first request, once per photo.
        if not poster_slots.acquire(timeout=POSTER_WAIT_SECONDS):
            raise HTTPException(503, headers={"Retry-After": "2"})
        try:
            ensure_poster(media_root, key)
        except Exception as exc:
            LOG.warning("Could not generate poster for %s", key, exc_info=True)
            raise HTTPException(404) from exc
        finally:
            poster_slots.release()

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
        media_root = active_media(data, db)
        path = media_variant_path(media_root, key, variant)
        if variant == "poster" and not path.is_file() and not path.is_symlink():
            generate_poster(media_root, key)
        if path.is_symlink() or not path.is_file():
            raise HTTPException(404)
        try:
            stat_result = path.stat()
        except FileNotFoundError as exc:
            raise HTTPException(404) from exc
        cache_control = "private, no-cache" if is_public else "no-store"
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

