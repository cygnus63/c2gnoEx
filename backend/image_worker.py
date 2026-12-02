import json
import sys
import warnings
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

MAX_PIXELS = 50_000_000
FORMATS = ("JPEG", "PNG")
DISPLAY_MAX_DIMENSION = 2048
THUMB_MAX_DIMENSION = 640

_LOGO_PATH = Path(__file__).with_name("logo_white.png")
_WATERMARK_WIDTH_RATIO_PORTRAIT = 0.154
_WATERMARK_WIDTH_RATIO_LANDSCAPE = 0.098
_WATERMARK_OPACITY = 0.30
_WATERMARK_MARGIN_RATIO = 0.07


def _apply_watermark(image: Image.Image) -> Image.Image:
    """Stamp a semi-transparent logo onto the bottom-centre of *image*."""
    if not _LOGO_PATH.exists():
        return image

    original_mode = image.mode
    canvas = image.convert("RGBA")
    w, h = canvas.size

    ratio = _WATERMARK_WIDTH_RATIO_LANDSCAPE if w >= h else _WATERMARK_WIDTH_RATIO_PORTRAIT
    logo_target_w = min(w, max(60, int(w * ratio)))

    with Image.open(_LOGO_PATH) as logo_file:
        logo = logo_file.convert("RGBA")
    logo_target_h = max(1, int(logo.height * (logo_target_w / max(1, logo.width))))
    logo = logo.resize((logo_target_w, logo_target_h), Image.Resampling.LANCZOS)

    _, _, _, alpha = logo.split()
    alpha = alpha.point(lambda value: int(value * _WATERMARK_OPACITY))
    logo.putalpha(alpha)

    margin = min(max(0, h - logo_target_h), max(16, int(min(w, h) * _WATERMARK_MARGIN_RATIO)))
    x = max(0, (w - logo_target_w) // 2)
    y = max(0, h - logo_target_h - margin)

    canvas.alpha_composite(logo, (x, y))
    result = canvas if original_mode == "RGBA" else canvas.convert("RGB")
    result.info.clear()
    return result


def _open_single_frame(source: Path, formats: tuple[str, ...]) -> tuple[Image.Image, str]:
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(source, formats=formats) as original:
            if original.width * original.height > MAX_PIXELS or getattr(original, "n_frames", 1) != 1:
                raise ValueError("Image exceeds pixel limit or contains multiple frames")
            detected_format = original.format or ""
            oriented = ImageOps.exif_transpose(original)
            mode = "RGBA" if "A" in oriented.getbands() or "transparency" in oriented.info else "RGB"
            image = oriented.convert(mode)
    image.info.clear()
    return image, detected_format


def convert(source: Path, destination: Path, key: str) -> dict:
    image, detected_format = _open_single_frame(source, FORMATS)
    width, height = image.size

    display = image.copy()
    display.thumbnail((DISPLAY_MAX_DIMENSION, DISPLAY_MAX_DIMENSION), Image.Resampling.LANCZOS)
    display = _apply_watermark(display)
    display.info.clear()
    display.save(destination / f"{key}.webp", "WEBP", quality=80, method=6)

    thumb = image.copy()
    thumb.thumbnail((THUMB_MAX_DIMENSION, THUMB_MAX_DIMENSION), Image.Resampling.LANCZOS)
    thumb.info.clear()
    thumb.save(destination / f"{key}_thumb.webp", "WEBP", quality=82, method=6)

    (destination / f"{key}_poster.webp").write_bytes(poster_thumbnail(destination / f"{key}_thumb.webp"))

    metadata = {"width": width, "height": height, "format": detected_format}
    (destination / f"{key}.json").write_text(json.dumps(metadata), encoding="utf-8")
    return metadata


def poster_thumbnail(source: Path) -> bytes:
    with Image.open(source, formats=("WEBP",)) as image:
        scale = max(1, min(image.width // 2, image.height // 3))
        poster = ImageOps.fit(image, (2 * scale, 3 * scale), Image.Resampling.LANCZOS)
        with BytesIO() as output:
            poster.save(output, "WEBP", quality=82)
            return output.getvalue()


def watermark_existing_webp(source: Path, destination: Path) -> None:
    """Re-encode an existing flat display WebP with max 2048px bounds and watermark."""
    image, _ = _open_single_frame(source, ("WEBP",))
    image.thumbnail((DISPLAY_MAX_DIMENSION, DISPLAY_MAX_DIMENSION), Image.Resampling.LANCZOS)
    watermarked = _apply_watermark(image)
    watermarked.info.clear()
    watermarked.save(destination, "WEBP", quality=80, method=6)


if __name__ == "__main__":
    try:
        convert(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    except (OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        sys.exit(2)
