from fastapi import FastAPI, Depends, HTTPException
from fastapi.responses import FileResponse, HTMLResponse

from ..context import AppContext
from ..store import ROOT, SAMPLES_SETTING, Setting


def gallery_page():
    index = (ROOT / "index.html").read_text(encoding="utf-8")
    return HTMLResponse(index.replace("<head>", '<head>\n  <base href="/">', 1))


def register_pages_routes(app: FastAPI, ctx: AppContext) -> None:
    admin_path = ctx.admin_path
    database = ctx.database
    require_admin = ctx.require_admin
    find_row = ctx.find_row

    @app.get("/health")
    def health(db=Depends(database)):
        if not db.get(Setting, SAMPLES_SETTING):
            raise HTTPException(503, "데이터 초기화가 필요합니다.")
        return {"status": "ok"}

    @app.get("/")
    def archive():
        return FileResponse(ROOT / "index.html")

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

