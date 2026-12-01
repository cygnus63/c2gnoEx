from fastapi import FastAPI, Depends
from sqlalchemy import select

from ..context import AppContext
from ..store import ExhibitionRow, summary, viewer_document


def register_public_api_routes(app: FastAPI, ctx: AppContext) -> None:
    database = ctx.database
    find_row = ctx.find_row

    @app.get("/api/exhibitions")
    def list_exhibitions(db=Depends(database)):
        rows = db.scalars(select(ExhibitionRow).where(ExhibitionRow.status == "published")
                          .order_by(ExhibitionRow.sort_order, ExhibitionRow.slug))
        return [summary(row) for row in rows]

    @app.get("/api/exhibitions/{slug}")
    def public_exhibition(slug: str, db=Depends(database)):
        return viewer_document(find_row(db, slug, public=True))

