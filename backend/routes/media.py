from uuid import UUID

from fastapi import FastAPI, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import select

from ..context import AppContext
from ..image_worker import poster_thumbnail
from ..live_archive import active_media
from ..storage import media_variant_path
from ..store import Media, PublicMedia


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

