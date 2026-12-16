"""Authenticated row-based bowing API. Sync handlers run DB, storage and codecs off the event loop."""
import asyncio
import re
import sqlite3
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Body, Depends, File, Form, Header, HTTPException, Request, UploadFile
import psycopg
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool

from ..core.auth_dependencies import get_device_auth
from ..repositories import bowing_repository as repo
from ..services import bowing_cleanup_service as cleanup
from ..services import bowing_notification_service as bowing_notifications
from ..services import bowing_service as service
from ..services.notification_service import schedule_retry_scan
from ..services.sheet_storage_service import iter_chunks


class BowingRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                try:
                    return await handler(request)
                except RequestValidationError as exc:
                    if request.method == "DELETE":
                        await run_in_threadpool(check_delete_request, request)
                    invalid = await request_validation_exception_handler(request, exc)
                    invalid.headers["Cache-Control"] = "no-store"
                    return invalid
                except HTTPException as exc:
                    if request.method == "DELETE" and exc.status_code == 400:
                        await run_in_threadpool(check_delete_request, request)
                    raise
            except HTTPException as exc:
                exc.headers = {**(exc.headers or {}), "Cache-Control": "no-store"}
                raise
            except (psycopg.Error, sqlite3.Error) as exc:
                raise HTTPException(503, detail="Bowing data unavailable", headers={"Cache-Control": "no-store"}) from exc
        return handle


router = APIRouter(prefix="/api/bowings", route_class=BowingRoute)


def authenticated(x_device_id: Annotated[str, Header(alias="X-Device-Id")] = ""):
    try:
        return get_device_auth(x_device_id)
    except HTTPException as exc:
        if exc.status_code < 500:
            raise
        raise HTTPException(503, detail="Authentication data unavailable") from exc
    except Exception as exc:
        raise HTTPException(503, detail="Authentication data unavailable") from exc


def check_delete_request(request):
    device = authenticated(request.headers.get("X-Device-Id", ""))
    raw_id = request.path_params["row_id"].strip()
    digits = re.fullmatch(r"([+-]?)0*([0-9]{1,19})", raw_id)
    row_id = int("".join(digits.groups())) if digits else None
    if row_id is not None and not -(2**63) <= row_id < 2**63:
        row_id = None
    service.check_deletion(device, row_id)


Device = Annotated[dict, Depends(authenticated)]
Key = Annotated[str | None, Header(alias="Idempotency-Key")]
Heading = Annotated[str | None, Form(max_length=100)]
Order = Annotated[int | None, Form(ge=0, le=2147483647)]


def response(result):
    status, body = result
    return JSONResponse(body, status_code=status, headers={"Cache-Control": "no-store"})


@router.get("")
def list_files(device: Device, background: BackgroundTasks, performance_id: int | None = None,
               piece: str | None = None, part: str | None = None):
    body = service.listing(device, performance_id, piece, part)
    background.add_task(cleanup.background, repo.tenant())
    schedule_retry_scan()
    return response((200, body))


@router.post("/notifications")
async def finalize_notifications(device: Device):
    delay = await run_in_threadpool(bowing_notifications.seconds_until_ready, device)
    if delay is not None:
        if delay > 0:
            await asyncio.sleep(delay)
        schedule_retry_scan()
    return response((202, {}))


@router.get("/operations/{operation_id}")
def operation(operation_id: str, device: Device):
    return response(service.status(device, operation_id))


def stream(device, row_id, thumbnail, download):
    reader, mime, name = service.read_file(device, row_id, thumbnail)
    disposition = "attachment" if download else "inline"
    return StreamingResponse(iter_chunks(reader), media_type=mime,
                             headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
                                      "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(name, safe='')}"})


@router.get("/{row_id}/file")
def file_response(row_id: int, device: Device, download: bool = False):
    return stream(device, row_id, False, download)


@router.get("/{row_id}/thumbnail")
def thumbnail(row_id: int, device: Device):
    return stream(device, row_id, True, False)


def change(background, *args, **kwargs):
    result = service.mutate(*args, **kwargs)
    background.add_task(cleanup.background, repo.tenant())
    return response(result)


@router.post("")
def create(device: Device, background: BackgroundTasks, performance_id: Annotated[int, Form()],
           performance_title: Annotated[str, Form()], piece: Annotated[str, Form()], part: Annotated[str, Form()],
           file: Annotated[UploadFile, File()], heading: Heading = None, sort_order: Order = None, key: Key = None):
    if not piece.strip():
        raise HTTPException(422, detail="Piece required")
    return change(background, "create", device, key, dict(performance_id=performance_id, performance_title=performance_title,
                  piece=piece.strip(), part=part, heading=heading or "", sort_order=sort_order), file)


async def replacement_heading(request: Request, heading: Heading = None):
    # Form parsing maps an empty optional string to None. Explicitly clearing
    # a heading must remain distinct from keeping the previous value.
    return "" if heading is None and "heading" in await request.form() else heading


@router.put("/{row_id}")
def replace(row_id: int, device: Device, background: BackgroundTasks, file: Annotated[UploadFile, File()],
            expected_revision: Annotated[int | None, Form()] = None,
            heading: Annotated[str | None, Depends(replacement_heading)] = None,
            sort_order: Order = None, key: Key = None):
    return change(background, "replace", device, key, dict(heading=heading, sort_order=sort_order),
                  file, row_id, expected_revision)


@router.delete("/{row_id}")
def delete(row_id: int, device: Device, background: BackgroundTasks,
           expected_revision: Annotated[int | None, Body(embed=True)] = None, key: Key = None):
    return change(background, "delete", device, key, {}, row_id=row_id, revision=expected_revision)
