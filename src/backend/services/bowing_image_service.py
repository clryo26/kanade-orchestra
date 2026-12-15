"""Normalize both published variants while holding the shared decoder slot."""
import io

from fastapi import HTTPException
from PIL import Image, ImageCms, ImageOps

from . import member_photo_service


def normalize(content: bytes) -> tuple[bytes, bytes]:
    if not member_photo_service._worker.acquire(timeout=5):
        raise HTTPException(503, detail="Image converter busy")
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
        # The JPEG decoder also identifies MPO containers.
        with Image.open(io.BytesIO(content), formats=("JPEG", "PNG", "WEBP", "HEIF", "GIF", "BMP", "TIFF")) as image:
            if image.width * image.height > member_photo_service.MAX_PIXELS:
                raise HTTPException(413, detail="Image exceeds 60 megapixels")
            image.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
            small = ImageOps.exif_transpose(image)
            alpha = (small.convert("RGBA").getchannel("A")
                     if "A" in small.getbands() or "transparency" in small.info else None)
            profile = small.info.get("icc_profile")
            if profile:
                color = small if small.mode in {"RGB", "CMYK", "LAB", "L"} else small.convert("RGB")
                rgb = ImageCms.profileToProfile(color, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                                                ImageCms.createProfile("sRGB"), outputMode="RGB")
            else:
                rgb = small.convert("RGB")
            result = Image.new("RGB", rgb.size, "white")
            result.paste(rgb, mask=alpha)
            main = _webp(result)
            result.thumbnail((400, 400), Image.Resampling.LANCZOS)
            return main, _webp(result)
    except Image.DecompressionBombError as exc:
        raise HTTPException(413, detail="Image exceeds 60 megapixels") from exc
    except (OSError, ValueError, SyntaxError, EOFError, ImageCms.PyCMSError) as exc:
        raise HTTPException(422, detail="Unreadable image") from exc
    finally:
        member_photo_service._worker.release()


def _webp(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, "WEBP", quality=88, exif=b"", xmp=b"", icc_profile=b"")
    return output.getvalue()
