from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..core.auth_dependencies import get_device_auth
from ..services import portal_update_service as service
from ..utils.datetime_utils import InvalidDateTimeValue, parse_instant

router = APIRouter(prefix="/api/portal-updates")


class ScreenOpen(BaseModel):
    opened_at: str


@router.get("")
def list_portal_updates(device: dict[str, Any] = Depends(get_device_auth)):
    return service.list_new_screens(device)


@router.post("/{screen_key}/open")
def open_portal_screen(screen_key: str, body: ScreenOpen, device: dict[str, Any] = Depends(get_device_auth)):
    if screen_key not in service.SCREEN_KEYS:
        raise HTTPException(404, detail="Unknown portal screen")
    try:
        opened_at = parse_instant(body.opened_at, field="opened_at")
    except InvalidDateTimeValue:
        raise HTTPException(422, detail="opened_at must include a valid time zone") from None
    return {"recorded": service.mark_opened(screen_key, opened_at, device)}
