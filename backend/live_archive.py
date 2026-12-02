import fcntl
import os
import re
import shutil
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from PIL import Image
from sqlalchemy import delete

from .backup import DATABASE, MEDIA_DIRECTORY, extract_backup, media_directory, open_snapshot
from .schema import Exhibition, publication_errors, structural_errors
from .storage import ensure_poster, media_variant_path
from .store import AdminSession, ExhibitionRow, Media, PublicMedia, Setting, media_ids

MAX_ARCHIVE = 1024 ** 3
MAX_EXPANDED = 2 * MAX_ARCHIVE
EXHIBITION_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}")


@contextmanager
def archive_lock(path: Path, *, exclusive: bool = False, timeout: float = 0):
    deadline = time.monotonic() + timeout
    mode = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
    with path.open("ab") as lock:
        while True:
            try:
                fcntl.flock(lock, mode | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    yield False
                    return
                time.sleep(0.05)
        yield True  # Closing the handle releases the lock, including after errors.


def active_media(data, db):
    entry = db.get(Setting, MEDIA_DIRECTORY)
    return media_directory(data, entry.value if entry else None)


def validate_restore(source, destination, *, max_expanded: int | None = MAX_EXPANDED):
    files = extract_backup(source, destination, max_expanded=max_expanded)
    for file in files:
        if file.parent.name == "originals":
            with Image.open(file, formats=("JPEG", "PNG")) as image:
                if image.width * image.height > 50_000_000 or getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Invalid archive photo.")
                image.load()
        else:
            maximum = 640 if (file.name.endswith("_thumb.webp") or file.name.endswith("-thumb.webp")) else 2400
            with Image.open(file, formats=("WEBP",)) as image:
                if max(image.size) > maximum or getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Invalid archive photo.")
                image.load()
        sync_path(file)
    keys = {file.name[:36] for file in files}
    for key in keys:
        ensure_poster(destination / "media", key)
        sync_path(media_variant_path(destination / "media", key, "poster"))
    for relative in ("media", "media/originals", "media/derived", "media/derived/webp", "media/derived/thumbs", "media/derived/posters"):
        subdir = destination / relative
        if subdir.is_dir():
            sync_path(subdir)
    exhibitions = []
    public_media = []
    with open_snapshot(destination / DATABASE) as snapshot:
        rows = snapshot.execute("SELECT id, slug, status, sort_order, version, has_published, document FROM exhibitions")
        for key, slug, status, order, version, published, document in rows:
            exhibition = Exhibition.model_validate_json(document)
            if (
                not isinstance(key, str) or not EXHIBITION_ID.fullmatch(key)
                or slug != exhibition.slug or order != exhibition.order or status not in ("draft", "published")
                or type(version) is not int or version < 1 or published not in (0, 1)
                or structural_errors(exhibition) or not media_ids(exhibition) <= keys
            ):
                raise ValueError("Invalid exhibition record.")
            if status == "published":
                if not published or publication_errors(exhibition):
                    raise ValueError("Invalid published exhibition.")
                public_media.extend(
                    PublicMedia(exhibition_id=key, media_id=photo)
                    for photo in media_ids(exhibition, visible_only=True)
                )
            exhibitions.append(ExhibitionRow(
                id=key, slug=slug, status=status, sort_order=order, version=version,
                has_published=bool(published), document=exhibition.model_dump(mode="json"),
            ))
    if len({row.id for row in exhibitions}) != len(exhibitions) or len(
        {row.slug for row in exhibitions}
    ) != len(exhibitions):
        raise ValueError("Duplicate exhibition in archive.")
    return [Media(id=key) for key in sorted(keys)], exhibitions, public_media


def sync_path(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def install_restore(data, db, restored_media, content):
    photos, exhibitions, public_media = content
    previous = active_media(data, db)
    name = f"media-{uuid4().hex}"
    next_media = media_directory(data, name)

    # Publish the directory before committing the DB pointer to it.
    # A stopped process can leave unused files, but never a half-restored exhibition.
    restored_media.rename(next_media)
    sync_path(data)
    db.execute(delete(PublicMedia))
    db.execute(delete(ExhibitionRow))
    db.execute(delete(Media))
    db.execute(delete(AdminSession))
    db.add_all([*photos, *exhibitions])
    db.flush()
    db.add_all(public_media)
    db.merge(Setting(key=MEDIA_DIRECTORY, value=name))
    db.commit()
    return previous


def remove_media(path):
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
