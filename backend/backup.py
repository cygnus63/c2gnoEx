"""Portable c2gnoEx database and media backups.

`backup` needs only the standard library. `restore` validates the archive with the backend's
Pillow, SQLAlchemy and pydantic models, so run it in the backend environment or container.
"""
import argparse
import gzip
import re
import shutil
import sqlite3
import tarfile
import tempfile
import zlib
from contextlib import closing
from pathlib import Path, PurePosixPath
from uuid import UUID

DATABASE = "archive.sqlite3"
MEDIA_DIRECTORY = "media_directory"
_UUID_PATTERN = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
LEGACY_MEDIA_FILE = re.compile(rf"{_UUID_PATTERN}-(?:display|thumb)\.webp")
STRUCTURED_DISPLAY_FILE = re.compile(rf"{_UUID_PATTERN}\.webp")
STRUCTURED_THUMB_FILE = re.compile(rf"{_UUID_PATTERN}_thumb\.webp")
ORIGINAL_MEDIA_FILE = re.compile(rf"{_UUID_PATTERN}\.(?:jpg|jpeg|png)")


def _is_valid_media_archive_path(name: PurePosixPath) -> bool:
    if len(name.parts) == 2 and name.parts[0] == "media":
        return bool(LEGACY_MEDIA_FILE.fullmatch(name.name))
    if len(name.parts) == 3 and name.parts[0] == "media" and name.parts[1] == "originals":
        return bool(ORIGINAL_MEDIA_FILE.fullmatch(name.name))
    if len(name.parts) == 4 and name.parts[0] == "media" and name.parts[1] == "derived":
        if name.parts[2] == "webp":
            return bool(STRUCTURED_DISPLAY_FILE.fullmatch(name.name))
        if name.parts[2] == "thumbs":
            return bool(STRUCTURED_THUMB_FILE.fullmatch(name.name))
    return False


def open_database(database, **options):
    db = sqlite3.connect(database, **options)
    db.execute("PRAGMA trusted_schema=OFF")
    return closing(db)


def open_snapshot(database: Path):
    return open_database(database.resolve().as_uri() + "?mode=ro", uri=True)


def media_directory(data: Path, name: str | None) -> Path:
    if name is None:
        return data / "media"
    if not re.fullmatch(r"media-[0-9a-f]{32}", name):
        raise ValueError("Invalid media directory.")
    return data / name


def _valid_file(path: Path) -> bool:
    return path.is_file() and not path.is_symlink() and path.stat().st_size > 0


def validate_schema_objects(db):
    for kind, sql in db.execute("SELECT type, sql FROM sqlite_master"):
        if kind == "index":
            continue
        if kind != "table" or not sql or not sql.upper().startswith("CREATE TABLE "):
            raise ValueError("Unexpected archive schema object.")


def checked_media(directory: Path, media: Path | None = None):
    with open_snapshot(directory / DATABASE) as db:
        validate_schema_objects(db)
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("The archive database failed its integrity check.")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("The archive database contains invalid references.")
        keys = [str(UUID(row[0])) for row in db.execute("SELECT id FROM media")]
    media = media if media is not None else directory / "media"
    files: list[Path] = []
    for key in keys:
        display_structured = media / "derived" / "webp" / f"{key}.webp"
        display_legacy = media / f"{key}-display.webp"
        display = display_structured if _valid_file(display_structured) else display_legacy
        if not _valid_file(display):
            raise ValueError(f"Missing photo {display_structured.name}.")

        thumb_structured = media / "derived" / "thumbs" / f"{key}_thumb.webp"
        thumb_legacy = media / f"{key}-thumb.webp"
        thumb = thumb_structured if _valid_file(thumb_structured) else thumb_legacy
        if not _valid_file(thumb):
            raise ValueError(f"Missing photo {thumb_structured.name}.")

        files.extend((display, thumb))

        for ext in ("jpg", "jpeg", "png"):
            original = media / "originals" / f"{key}.{ext}"
            if original.exists() or original.is_symlink():
                if not _valid_file(original):
                    raise ValueError(f"Invalid photo {original.name}.")
                files.append(original)
    return files


def backup(source: Path, output: Path, *, max_expanded: int | None = None, max_file: int | None = None):
    if output.exists():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        work = Path(work)
        with (open_snapshot(source / DATABASE) as src,
              open_database(work / DATABASE) as dst):
            src.backup(dst)
            validate_schema_objects(dst)
            entry = dst.execute("SELECT value FROM settings WHERE key = ?", (MEDIA_DIRECTORY,)).fetchone()
            media = media_directory(source, entry[0] if entry else None)
            dst.execute("DELETE FROM sessions")
            dst.execute("DELETE FROM admin_logins")
            if dst.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_jobs'").fetchone():
                dst.execute("DELETE FROM media_jobs")
            dst.execute("DELETE FROM settings WHERE key IN (?, 'credential_fingerprint')", (MEDIA_DIRECTORY,))
            dst.commit()
            dst.execute("VACUUM")
        files = checked_media(work, media)
        target = work / "archive.tar.gz"
        with gzip.open(target, "wb", compresslevel=1) as stream, tarfile.open(
            fileobj=stream, mode="w|", format=tarfile.USTAR_FORMAT
        ) as archive:
            entries = [
                (work / DATABASE, DATABASE),
                *((file, f"media/{file.relative_to(media).as_posix()}") for file in files),
            ]
            planned_size = sum(512 + ((file.stat().st_size + 511) // 512) * 512 for file, _ in entries)
            tar_size = ((planned_size + 1024 + tarfile.RECORDSIZE - 1) // tarfile.RECORDSIZE) * tarfile.RECORDSIZE
            if max_expanded is not None and tar_size > max_expanded:
                raise ArchiveTooLarge("Expanded archive exceeds the size limit.")
            for file, name in entries:
                archive.add(file, name, recursive=False)
        if max_file is not None and target.stat().st_size > max_file:
            raise ArchiveTooLarge("Archive exceeds the download size limit.")
        target.rename(output)


class ArchiveTooLarge(ValueError):
    pass


class LimitedArchive:
    def __init__(self, source, limit):
        self.source = source
        self.remaining = limit

    def read(self, size):
        if self.remaining is None:
            return self.source.read(size)
        data = self.source.read(min(size, self.remaining + 1))
        self.remaining -= len(data)
        if self.remaining < 0:
            raise ArchiveTooLarge("Expanded archive exceeds the size limit.")
        return data


def extract_backup(source: Path, staging: Path, *, max_expanded: int | None = None):
    (staging / "media").mkdir(parents=True)
    with gzip.open(source, "rb") as compressed:
        stream = LimitedArchive(compressed, max_expanded)
        with tarfile.open(fileobj=stream, mode="r|", bufsize=64 * 1024) as archive:
            for member in archive:
                name = PurePosixPath(member.name)
                is_media = _is_valid_media_archive_path(name)
                if (not member.isfile() or member.size <= 0 or member.name != name.as_posix()
                        or (name.parts != (DATABASE,) and not is_media)):
                    raise ValueError(f"Unexpected entry {member.name!r}.")
                if stream.remaining is not None and member.size > max_expanded:
                    raise ArchiveTooLarge("Archive entry exceeds the size limit.")
                target = staging.joinpath(*name.parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as reader, target.open("xb") as writer:
                    shutil.copyfileobj(reader, writer)
        while stream.read(64 * 1024):
            pass  # Read the gzip trailer so corrupt or truncated downloads fail validation.
    if not (staging / DATABASE).is_file():
        raise ValueError("Missing archive database.")
    files = checked_media(staging)
    actual_files = {p for p in (staging / "media").rglob("*") if p.is_file() or p.is_symlink()}
    if set(files) != actual_files:
        raise ValueError("The archive includes unregistered photos.")
    return files


def restore(source: Path, destination: Path):
    if destination.exists():
        raise FileExistsError(destination)
    with tempfile.TemporaryDirectory(dir=destination.parent) as work:
        staging = Path(work) / "restored"
        from .live_archive import validate_restore
        from .store import Base, SAMPLES_SETTING, Setting, make_session_factory

        # Server-side restores have no upload limit, matching CLI backups.
        photos, exhibitions, public_media = validate_restore(source, staging, max_expanded=None)
        clean = Path(work) / "clean"
        clean.mkdir()
        engine, sessions = make_session_factory(clean)
        try:
            Base.metadata.create_all(engine)
            with sessions.begin() as db:
                db.add_all([*photos, *exhibitions])
                db.flush()
                db.add_all(public_media)
                db.add(Setting(key=SAMPLES_SETTING, value="1"))
        finally:
            engine.dispose()
        (staging / "media").rename(clean / "media")
        clean.rename(destination)


if __name__ == "__main__":
    if not __package__:
        # Support the standalone script invocation as well as python -m backend.backup.
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        __package__ = "backend"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "restore"))
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    errors = (EOFError, OSError, ValueError, TypeError, sqlite3.Error, tarfile.TarError, zlib.error)
    try:
        from PIL import Image
        errors += (Image.DecompressionBombError,)
    except ImportError:
        pass
    try:
        (backup if args.action == "backup" else restore)(args.source, args.destination)
    except ImportError as exc:
        parser.exit(1, f"restore needs the backend dependencies; run it in the backend container ({exc}).\n")
    except errors as exc:
        parser.exit(1, f"{exc}\n")
    print(args.destination)
