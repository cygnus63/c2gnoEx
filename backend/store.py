import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import ForeignKey, Integer, JSON, String, URL, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from .backup import DATABASE
from .image_worker import watermark_existing_webp
from .schema import Exhibition, publication_errors, visit_ids
from .storage import ensure_media_layout, import_seed_asset

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "preview-data.js"
FIXTURE_PREFIX = "window.ARCHIVE_PREVIEW = "
# Keys of rows in the settings table.
SAMPLES_SETTING = "samples_v1"
MEDIA_PIPELINE_SETTING = "media_pipeline_v2"
CREDENTIAL_FINGERPRINT_SETTING = "credential_fingerprint"


class Base(DeclarativeBase):
    pass


class ExhibitionRow(Base):
    __tablename__ = "exhibitions"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    status: Mapped[str] = mapped_column(String(12), index=True)
    sort_order: Mapped[int]
    version: Mapped[int]
    has_published: Mapped[bool]
    document: Mapped[dict] = mapped_column(JSON)


class Media(Base):
    __tablename__ = "media"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)


class MediaJob(Base):
    __tablename__ = "media_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    status: Mapped[str] = mapped_column(String(16), index=True)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[int] = mapped_column(Integer)


class PublicMedia(Base):
    __tablename__ = "public_media"

    exhibition_id: Mapped[str] = mapped_column(
        ForeignKey("exhibitions.id", ondelete="CASCADE"), primary_key=True
    )
    media_id: Mapped[str] = mapped_column(
        ForeignKey("media.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class AdminSession(Base):
    __tablename__ = "sessions"

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires: Mapped[int] = mapped_column(index=True)


class AdminLogin(Base):
    __tablename__ = "admin_logins"

    username: Mapped[str] = mapped_column(String(254), primary_key=True)
    failures: Mapped[int]
    window_started: Mapped[int]
    locked_until: Mapped[int]


class Setting(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[str]


def media_ids(exhibition, visible_only=False):
    visible = visit_ids(exhibition)
    ids = {str(exhibition.poster.mediaId)} if exhibition.poster.mediaId else set()
    ids.update(
        str(panel.mediaId)
        for station in exhibition.stations
        if not visible_only or station.id in visible
        for panel in station.panels
        if panel.mediaId
    )
    return ids


def row_document(row):
    return {**row.document, "id": row.id}


def admin_document(row):
    return {
        "exhibition": row_document(row), "status": row.status,
        "version": row.version, "slugLocked": row.has_published,
    }


def image_url(key, variant):
    return f"/media/{key}/{variant}" if key else None


def viewer_document(row, public=True):
    return exhibition_view(row_document(row), public)


def _strip_private_viewer_fields(source, tour):
    types = {step["type"] for step in tour}
    if "statement" not in types:
        source.pop("artistStatement")
    if "credits" not in types:
        source.pop("credits")
    if "title" not in types:
        source["titleWall"] = {key: source["titleWall"][key] for key in ("style", "lines", "koreanTitle")}
    for station in source["stations"]:
        if not station["placardVisible"]:
            station["placard"] = {"title": station["roomLabel"]}
            for mode in ("desktop", "mobile"):
                if station[mode] is not None:
                    station[mode] = {key: rect for key, rect in station[mode].items() if key != "@placard"}


def exhibition_view(source, public):
    poster = source["poster"]
    source["poster"] = {**poster, "image": image_url(poster["mediaId"], "poster")}
    source["poster"].pop("mediaId")
    for key, field, fallback in (("titleWall", "period", "period"), ("artistStatement", "artistName", "artist"),
                                 ("credits", "artist", "artist"), ("credits", "period", "period")):
        source[key] = {**source[key], field: source[key][field] or poster[fallback]}
    tour = [step for step in source["tour"] if step["visible"]]
    visible_ids = {step["stationId"] for step in tour if step["type"] == "artwork"}
    source["tour"] = tour
    stations = []
    for station in source["stations"]:
        if station["id"] not in visible_ids:
            continue
        panels = [
            {
                **{k: v for k, v in panel.items() if k != "mediaId"},
                "src": image_url(panel["mediaId"], "display"),
                "thumbSrc": image_url(panel["mediaId"], "thumb"),
            }
            for panel in station["panels"]
        ]
        stations.append({**station, "panels": panels})
    source["stations"] = stations
    if public:
        _strip_private_viewer_fields(source, tour)
    return source


def summary(row):
    poster = row.document["poster"]
    title = row.document["titleWall"]
    return {
        "id": row.id, "slug": row.slug, "order": row.sort_order,
        "poster": {"image": image_url(poster["mediaId"], "poster"),
                   "artist": poster["artist"], "period": poster["period"],
                   "styleHint": poster["styleHint"], "paletteHint": poster["paletteHint"]},
        "titleWall": {key: title[key] for key in ("style", "lines", "koreanTitle")},
    }


def make_session_factory(data: Path):
    database = URL.create("sqlite", database=str(data / DATABASE))
    engine = create_engine(database, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def configure(connection, _):
        connection.execute("PRAGMA trusted_schema=OFF")
        connection.execute("PRAGMA foreign_keys=ON")

    return engine, sessionmaker(engine, expire_on_commit=False)


def _load_preview_fixture():
    fixture = FIXTURE.read_text(encoding="utf-8").strip()
    if not fixture.startswith(FIXTURE_PREFIX) or not fixture.endswith(";"):
        raise ValueError("Invalid exhibition fixture")
    return json.loads(fixture[len(FIXTURE_PREFIX):-1])


def seed_media_key(filename):
    return str(uuid5(NAMESPACE_URL, "c2gnoex-seed:" + filename))


def seed(db, media_folder):
    if db.get(Setting, SAMPLES_SETTING):
        return
    ensure_media_layout(media_folder)
    sources = {}

    def import_photo(filename):
        if filename not in sources:
            key = seed_media_key(filename)
            sources[filename] = key
            import_seed_asset(ROOT / filename, media_folder, key)
            db.add(Media(id=key))
        return sources[filename]

    for source in _load_preview_fixture():
        key = source.pop("id")
        poster = source["poster"]
        poster["mediaId"] = import_photo(poster.pop("image"))
        stations = source["stations"]
        source["tour"] = [{"type": "title"}, {"type": "statement"}, *(
            {"type": "artwork", "stationId": station["id"]} for station in stations
        ), {"type": "credits"}]
        for station in stations:
            for panel in station["panels"]:
                panel["mediaId"] = import_photo(panel.pop("src"))
        exhibition = Exhibition.model_validate(source)
        if errors := publication_errors(exhibition):
            raise ValueError(f"Invalid starter exhibition {key}: {errors}")
        db.add(ExhibitionRow(id=key, slug=exhibition.slug, status="published", sort_order=exhibition.order,
                             version=1, has_published=True, document=exhibition.model_dump(mode="json")))
        db.flush()
        db.add_all(PublicMedia(exhibition_id=key, media_id=media_id) for media_id in media_ids(exhibition))
    db.add(Setting(key=SAMPLES_SETTING, value="1"))
    db.add(Setting(key=MEDIA_PIPELINE_SETTING, value="1"))


def _seed_source_map() -> dict[str, Path]:
    if not FIXTURE.is_file():
        return {}
    sources: dict[str, Path] = {}
    for source in _load_preview_fixture():
        filenames = [source["poster"]["image"]]
        for station in source.get("stations", []):
            for panel in station.get("panels", []):
                filenames.append(panel["src"])
        for filename in filenames:
            key = seed_media_key(filename)
            sources.setdefault(key, ROOT / filename)
    return sources


def migrate_media_layout(db, media_folder: Path) -> None:
    ensure_media_layout(media_folder)
    if db.get(Setting, MEDIA_PIPELINE_SETTING):
        return
    seed_sources = _seed_source_map()
    keys = [row.id for row in db.query(Media).all()]
    for key in keys:
        target_display = media_folder / "derived" / "webp" / f"{key}.webp"
        target_thumb = media_folder / "derived" / "thumbs" / f"{key}_thumb.webp"
        flat_display = media_folder / f"{key}-display.webp"
        flat_thumb = media_folder / f"{key}-thumb.webp"

        source_file = seed_sources.get(key)
        if source_file and source_file.is_file():
            if not (target_display.is_file() and target_thumb.is_file()):
                import_seed_asset(source_file, media_folder, key)
            flat_display.unlink(missing_ok=True)
            flat_thumb.unlink(missing_ok=True)
            continue

        if flat_display.is_file() and not target_display.exists():
            watermark_existing_webp(flat_display, target_display)
            flat_display.unlink(missing_ok=True)
        if flat_thumb.is_file() and not target_thumb.exists():
            flat_thumb.replace(target_thumb)

    db.merge(Setting(key=MEDIA_PIPELINE_SETTING, value="1"))
