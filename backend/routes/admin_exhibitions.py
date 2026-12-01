from uuid import uuid4

from fastapi import FastAPI, Depends, HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from ..context import AppContext
from ..schema import Exhibition, Save, publication_errors, rendering_errors, structural_errors
from ..store import (
    ExhibitionRow, Media, PublicMedia, admin_document, exhibition_view, image_url, media_ids, viewer_document,
)


def register_admin_exhibitions_routes(app: FastAPI, ctx: AppContext) -> None:
    database = ctx.database
    require_admin = ctx.require_admin
    find_row = ctx.find_row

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

