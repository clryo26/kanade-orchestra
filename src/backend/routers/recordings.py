from __future__ import annotations

import logging
import mimetypes
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel
from fastapi.responses import FileResponse, StreamingResponse

from ..core.auth_dependencies import get_recording_manager_device_auth
from ..drive_storage import get_storage_bucket, storage_enabled
from ..models.schemas import RecordingDeleteRequest
from ..services import recording_upload_service
from ..services.bowing_storage_paths import protected_name, protected_path
from ..utils.datetime_utils import jst_today
from ..services.blob_streaming_service import stream_storage_blob
from ..services.file_service import format_duration, safe_segment, safe_upload_name
from ..services.recording_asset_service import (
    forget_drive_file,
    local_recording_path,
    protected_recording_path,
    recording_payload,
    remember_drive_file,
)
from ..services.recording_service import duration_seconds_for_file, remember_recording_duration
from ..services.recording_upload_service import (
    complete_recording_upload,
    convert_audio_upload,
    create_recording_upload_session,
    upload_to_drive_only,
)
from ..services.sheet_asset_service import unique_zip_name
from ..services.storage_service import load_json_data, save_json_data

router = APIRouter()
logger = logging.getLogger(__name__)


class RecordingUploadSessionRequest(BaseModel):
    filename: str
    date: str = ""
    piece: str = ""
    size: int
    content_type: str = "application/octet-stream"


class RecordingUploadCompleteRequest(BaseModel):
    object_name: str
    filename: str
    date: str = ""
    piece: str = ""
    size: int
    duration_seconds: float | None = None


def _check_local_upload(file: UploadFile, date: str, piece: str) -> None:
    # Even safe audio segments may resolve through an existing filesystem link.
    destination = (recording_upload_service.CONVERTED_DIR / safe_segment(date, jst_today().isoformat())
                   / safe_segment(piece, "uncategorized") / safe_upload_name(file.filename or "audio"))
    if protected_path(recording_upload_service.UPLOAD_DIR, str(destination)):
        raise HTTPException(400, detail="Invalid recording path")

@router.post("/api/convert")
async def convert_audio(
    file: UploadFile = File(...),
    date: str = Form(""),
    piece: str = Form(""),
    _recording_manager: dict[str, Any] = Depends(get_recording_manager_device_auth),
) -> dict[str, Any]:
    _check_local_upload(file, date, piece)
    return convert_audio_upload(
        file,
        date,
        piece,
        duration_getter=duration_seconds_for_file,
        remember_recording_duration=remember_recording_duration,
        format_duration=format_duration,
        remember_drive_file=lambda item: remember_drive_file(item, load_json_data=load_json_data, save_json_data=save_json_data),
        logger=logger,
    )

@router.get("/api/recordings")
async def get_recordings() -> dict[str, list[dict[str, Any]]]:
    return recording_payload(load_json_data=load_json_data, format_duration=format_duration)


ZIP_STREAM_CHUNK_SIZE = 1024 * 1024


class _StreamingZipWriter:
    def __init__(self) -> None:
        self._offset = 0
        self._chunks: list[bytes] = []

    def write(self, data: bytes) -> int:
        chunk = bytes(data)
        if chunk:
            self._chunks.append(chunk)
            self._offset += len(chunk)
        return len(chunk)

    def tell(self) -> int:
        return self._offset

    def flush(self) -> None:
        return None

    def seekable(self) -> bool:
        return False

    def drain(self) -> list[bytes]:
        chunks = self._chunks
        self._chunks = []
        return chunks


def _recording_exists(item: dict[str, Any]) -> bool:
    if item.get("source") == "google_cloud_storage":
        object_name = str(item.get("object_name") or "")
        if not object_name or not storage_enabled():
            return False
        return bool(get_storage_bucket().blob(object_name).exists())

    path = str(item.get("path") or "")
    if not path:
        return False
    try:
        local_recording_path(path)
    except HTTPException:
        return False
    return True


def _stream_recordings_zip(recordings: list[dict[str, Any]]):
    sink: Any = _StreamingZipWriter()
    used_names: set[str] = set()

    with zipfile.ZipFile(
        sink,
        "w",
        compression=zipfile.ZIP_STORED,
        allowZip64=True,
    ) as archive:
        for item in recordings:
            filename = safe_upload_name(str(item.get("name") or "recording.mp3"))
            if not Path(filename).suffix:
                filename = f"{filename}.mp3"
            filename = unique_zip_name(filename, used_names)

            if item.get("source") == "google_cloud_storage":
                object_name = str(item.get("object_name") or "")
                source = get_storage_bucket().blob(object_name).open("rb")
            else:
                source = local_recording_path(str(item.get("path") or "")).open("rb")

            with source, archive.open(filename, "w", force_zip64=True) as target:
                while True:
                    chunk = source.read(ZIP_STREAM_CHUNK_SIZE)
                    if not chunk:
                        break
                    target.write(chunk)
                    yield from sink.drain()
            yield from sink.drain()

    yield from sink.drain()


def _zip_candidates(date: str, piece: str) -> list[dict[str, Any]]:
    return [
        item
        for item in recording_payload(load_json_data=load_json_data, format_duration=format_duration)["files"]
        if not protected_name(str(item.get("object_name") or ""))
        and not protected_recording_path(str(item.get("path") or ""))
        and (not date or str(item.get("date") or "") == date)
        and (not piece or str(item.get("piece") or "") == piece)
    ]


def _recording_size(item: dict[str, Any]) -> int | None:
    """Bytes of one recording, or None when it cannot be included in a ZIP
    (the same rule as _recording_exists). One storage request per object."""
    if item.get("source") == "google_cloud_storage":
        object_name = str(item.get("object_name") or "")
        if not object_name or not storage_enabled():
            return None
        # Bound each metadata request before download, without automatic SDK
        # retries. On a transient failure the UI offers a retry instead.
        blob = get_storage_bucket().get_blob(object_name, timeout=10, retry=None)
        return int(blob.size or 0) if blob is not None else None
    path = str(item.get("path") or "")
    if not path:
        return None
    try:
        return local_recording_path(path).stat().st_size
    except (HTTPException, OSError):
        return None


@router.get("/api/recordings/download-zip/info")
def recordings_zip_info(date: str = "", piece: str = "") -> dict[str, int]:
    # Shown before a 一括DL starts (the ZIP itself is streamed without a
    # Content-Length). The ZIP is stored, not compressed, so its size is the
    # recordings' total plus a small header per file: reported as "about".
    sizes = [_recording_size(item) for item in _zip_candidates(date, piece)]
    available = [size for size in sizes if size is not None]
    if not available:
        raise HTTPException(status_code=404, detail="Recording files not found")
    return {
        "file_count": len(available),
        "missing_count": len(sizes) - len(available),
        "total_bytes": sum(available),
    }


@router.get("/api/recordings/download-zip")
async def download_recordings_zip(date: str = "", piece: str = "") -> StreamingResponse:
    recordings = _zip_candidates(date, piece)
    if not recordings:
        raise HTTPException(status_code=404, detail="Recordings not found")

    available_recordings = [item for item in recordings if _recording_exists(item)]
    if not available_recordings:
        raise HTTPException(status_code=404, detail="Recording files not found")

    zip_name = safe_segment(f"recordings_{date or 'all'}_{piece or 'all'}", "recordings") + ".zip"
    return StreamingResponse(
        _stream_recordings_zip(available_recordings),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(zip_name)}",
            "Cache-Control": "private, max-age=60",
        },
    )

@router.get("/api/recordings/play/{path:path}")
async def play_recording(path: str) -> FileResponse:
    requested = local_recording_path(path)
    return FileResponse(
        requested,
        media_type=mimetypes.guess_type(requested.name)[0] or "application/octet-stream",
    )


@router.get("/api/recordings/download/{path:path}")
async def download_recording(path: str) -> FileResponse:
    requested = local_recording_path(path)
    return FileResponse(requested, filename=requested.name)


@router.delete("/api/recordings")
async def delete_recording(
    payload: RecordingDeleteRequest,
    _recording_manager: dict[str, Any] = Depends(get_recording_manager_device_auth),
) -> dict[str, str]:
    if payload.source == "google_cloud_storage":
        object_name = payload.object_name.strip()
        if protected_name(object_name):
            raise HTTPException(404, detail="File not found")
        if not object_name:
            raise HTTPException(status_code=400, detail="object_name is required")

        blob = get_storage_bucket().blob(object_name)
        if blob.exists():
            blob.delete()
        forget_drive_file(object_name, load_json_data=load_json_data, save_json_data=save_json_data)
        return {"message": "Deleted"}

    path = payload.path.strip()
    if not path:
        raise HTTPException(status_code=400, detail="path is required")

    requested = local_recording_path(path)
    requested.unlink()
    return {"message": "Deleted"}



@router.get("/api/recordings/cloud/play/{object_name:path}")
async def play_cloud_recording(object_name: str, request: Request):
    return stream_storage_blob(object_name, download=False, request=request)


@router.get("/api/recordings/cloud/download/{object_name:path}")
async def download_cloud_recording(object_name: str, request: Request) :
    return stream_storage_blob(object_name, download=True, request=request)


@router.post("/api/drive/upload")
async def upload_to_drive(
    file: UploadFile = File(...),
    date: str = Form(""),
    piece: str = Form(""),
    _recording_manager: dict[str, Any] = Depends(get_recording_manager_device_auth),
) -> dict[str, Any]:
    _check_local_upload(file, date, piece)
    return upload_to_drive_only(
        file,
        date,
        piece,
        duration_getter=duration_seconds_for_file,
        remember_recording_duration=remember_recording_duration,
        format_duration=format_duration,
        remember_drive_file=lambda item: remember_drive_file(item, load_json_data=load_json_data, save_json_data=save_json_data),
        logger=logger,
    )


@router.post("/api/drive/upload/session")
async def create_recording_upload_session_route(
    payload: RecordingUploadSessionRequest,
    request: Request,
    _recording_manager: dict[str, Any] = Depends(get_recording_manager_device_auth),
) -> dict[str, Any]:
    return create_recording_upload_session(
        payload.filename,
        payload.date,
        payload.piece,
        payload.size,
        payload.content_type,
        request.headers.get("origin"),
    )


@router.post("/api/drive/upload/complete")
async def complete_recording_upload_route(
    payload: RecordingUploadCompleteRequest,
    _recording_manager: dict[str, Any] = Depends(get_recording_manager_device_auth),
) -> dict[str, Any]:
    if protected_name(payload.object_name):
        raise HTTPException(400, detail="Upload metadata does not match the recording path")
    return complete_recording_upload(
        payload.object_name,
        payload.filename,
        payload.date,
        payload.piece,
        payload.size,
        payload.duration_seconds,
        remember_recording_duration=remember_recording_duration,
        remember_drive_file=lambda item: remember_drive_file(item, load_json_data=load_json_data, save_json_data=save_json_data),
        format_duration=format_duration,
    )


@router.get("/api/drive/files")
async def get_drive_files() -> dict[str, list[dict[str, Any]]]:
    return {"files": load_json_data("drive_files")}


