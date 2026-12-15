"""Shared namespace boundary for recording and album storage."""
import posixpath
from pathlib import Path
from uuid import UUID

PREFIX = "sheets/bowings/v1"


def object_names(org_hash: str, file_id: UUID, image: bool) -> tuple[str, str | None]:
    base = f"{PREFIX}/{org_hash}/{file_id}"
    return (base + ".webp", base + "_thumb.webp") if image else (base + ".pdf", None)


def protected_name(name: str) -> bool:
    normalized = posixpath.normpath("/" + name.replace("\\", "/").lstrip("/")).lstrip("/")
    return normalized == PREFIX or normalized.startswith(PREFIX + "/")


def protected_path(root: Path, name: str) -> bool:
    if protected_name(name):
        return True
    try:
        protected = (root / PREFIX).resolve()
        if (root / name).resolve().is_relative_to(protected):
            return True
        return "\\" in name and (root / name.replace("\\", "/")).resolve().is_relative_to(protected)
    except (OSError, RuntimeError, ValueError):
        return True
