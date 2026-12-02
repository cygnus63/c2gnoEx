import json
import logging
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from .image_worker import convert, poster_thumbnail

ALLOWED_IMAGE_EXTENSIONS = {"jpg", "jpeg", "png"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
IMAGE_TIMEOUT_SECONDS = 15
WORKER = Path(__file__).with_name("image_worker.py")
LOG = logging.getLogger(__name__)


def ensure_media_layout(media_root: Path) -> None:
    for folder in ("originals", "derived/webp", "derived/thumbs", "derived/posters"):
        (media_root / folder).mkdir(parents=True, exist_ok=True)


def validate_upload_extension(filename: str | None) -> None:
    if not filename:
        return
    if "." not in filename:
        raise ValueError("Unsupported file type: unknown")
    ext = filename.rsplit(".", 1)[-1].lower()
    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise ValueError(f"Unsupported file type: {ext or 'unknown'}")


def detect_image_magic(header: bytes) -> str | None:
    if header.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    return None


def format_extension(detected_format: str) -> str:
    if detected_format == "JPEG":
        return ".jpg"
    if detected_format == "PNG":
        return ".png"
    raise ValueError(f"Unsupported decoded image format: {detected_format}")


def media_variant_path(media_root: Path, key: str, variant: str) -> Path:
    if variant == "poster":
        return media_root / "derived" / "posters" / f"{key}_poster.webp"
    if variant == "display":
        structured = media_root / "derived" / "webp" / f"{key}.webp"
        if structured.is_file() or structured.is_symlink():
            return structured
        return media_root / f"{key}-display.webp"
    if variant == "thumb":
        structured = media_root / "derived" / "thumbs" / f"{key}_thumb.webp"
        if structured.is_file() or structured.is_symlink():
            return structured
        return media_root / f"{key}-thumb.webp"
    raise ValueError(f"Unknown media variant: {variant}")


def ensure_poster(media_root: Path, key: str) -> None:
    target = media_variant_path(media_root, key, "poster")
    if target.is_file():
        return
    source = media_variant_path(media_root, key, "thumb")
    if source.is_symlink() or not source.is_file():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = poster_thumbnail(source)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        staged = Path(temp) / target.name
        staged.write_bytes(payload)
        staged.replace(target)


def run_image_worker(source: Path, work_dir: Path, key: str) -> dict:
    try:
        subprocess.run(
            [sys.executable, str(WORKER), str(source), str(work_dir), key],
            check=True,
            timeout=IMAGE_TIMEOUT_SECONDS,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    except subprocess.TimeoutExpired as exc:
        raise TimeoutError("Image processing timed out") from exc
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 2:
            LOG.warning("image worker exited with status %s", exc.returncode)
        raise ValueError("Invalid image or image processing failed") from exc
    return json.loads((work_dir / f"{key}.json").read_text(encoding="utf-8"))


def publish_converted_assets(
    source: Path,
    work_dir: Path,
    key: str,
    ext: str,
    destination: Path,
) -> list[Path]:
    ensure_media_layout(destination)
    normalized_ext = ext if ext.startswith(".") else f".{ext}"
    moves = (
        (work_dir / f"{key}_poster.webp", media_variant_path(destination, key, "poster")),
        (source, destination / "originals" / f"{key}{normalized_ext}"),
        (work_dir / f"{key}.webp", destination / "derived" / "webp" / f"{key}.webp"),
        (work_dir / f"{key}_thumb.webp", destination / "derived" / "thumbs" / f"{key}_thumb.webp"),
    )
    published: list[Path] = []
    try:
        for src, dst in moves:
            src.replace(dst)
            published.append(dst)
    except OSError:
        for path in published:
            path.unlink(missing_ok=True)
        raise
    return published


def import_seed_asset(
    source: Path,
    media_root: Path,
    key: str,
    staging_root: Path | None = None,
) -> None:
    staging_dir = staging_root if staging_root is not None else media_root.parent
    staging_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="seed-", dir=staging_dir) as temp:
        work_dir = Path(temp)
        staged_source = work_dir / "upload"
        shutil.copyfile(source, staged_source)
        metadata = convert(staged_source, work_dir, key)
        ext = format_extension(metadata["format"])
        publish_converted_assets(staged_source, work_dir, key, ext, media_root)
