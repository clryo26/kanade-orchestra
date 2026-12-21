from __future__ import annotations

from typing import Any, Callable, cast

from fastapi import HTTPException

from ..auth_helpers import find_member_by_login_name, member_access_expired, member_display_name
from ..services.auth_session_fallback import fallback_auth_device
from ..services.image_asset_service import ensure_public_image_url
from ..services.security_service import hash_password, is_hashed_password, is_password_placeholder, verify_password
from .storage_service import load_json_data
from ..db.database import db_data_enabled
from ..core.tenant_context import PortalPrincipal, register_portal_principal
from ..repositories.db_json_repository import load_auth_device_by_device_id as db_load_auth_device
from ..repositories.db_json_repository import load_member_by_id as db_load_member
from ..utils.serialization import model_dump


def validate_member_login(name: str, part: str, password: str) -> dict[str, Any]:
    members = load_json_data("members")
    _, member = find_member_by_login_name(members, name, part)
    if member_access_expired(member):
        raise HTTPException(status_code=403, detail="システム利用期限が終了しています")
    member_password = str(member.get("password") or "")
    if is_password_placeholder(member_password):
        raise HTTPException(status_code=401, detail="Member password is not set")
    if not verify_password(password, member_password):
        raise HTTPException(status_code=401, detail="Invalid member password")
    return member


def prepare_member_payload(member: Any, current: dict[str, Any] | None = None) -> dict[str, Any]:
    payload = model_dump(member)
    raw_password = str(payload.get("password") or "")
    if raw_password:
        payload["password"] = raw_password if is_hashed_password(raw_password) else hash_password(raw_password)
    elif current is not None:
        payload["password"] = current.get("password") or ""
    else:
        payload["password"] = ""
    payload.pop("password_set", None)
    payload["name"] = member_display_name(payload)
    return payload


def _public_member_payload_base(member: dict[str, Any]) -> dict[str, Any]:
    payload = dict(member)
    member_id = int(payload.get("id") or 0)
    if member_id:
        payload["photo_url"] = ensure_public_image_url(
            payload.get("photo_url") or "",
            route_path=f"/api/members/{member_id}/photo",
        )

    for key in [
        "name",
        "last_name",
        "first_name",
        "maiden_name",
        "last_name_kana",
        "first_name_kana",
        "maiden_name_kana",
        "part",
        "photo_url",
        "permission",
        "joined_at",
        "system_access_until",
        "introducer",
        "role",
        "instrument_history",
        "past_orchestras",
        "comment",
    ]:
        if payload.get(key) is None:
            payload[key] = ""

    for key in [
        "is_founder",
        "is_recording_manager",
        "is_sheet_manager",
    ]:
        payload[key] = bool(payload.get(key))

    payload["password_set"] = not is_password_placeholder(str(payload.get("password") or ""))
    payload.pop("password", None)
    payload.pop("created_at", None)
    payload.pop("updated_at", None)
    return payload


def public_member_summary_payload(member: dict[str, Any]) -> dict[str, Any]:
    payload = _public_member_payload_base(member)
    for key in [
        "maiden_name_kana",
        "is_founder",
        "is_recording_manager",
        "is_sheet_manager",
        "introducer",
        "role",
        "instrument_history",
        "past_orchestras",
        "comment",
    ]:
        payload.pop(key, None)
    return payload


def public_member_public_profile_payload(member: dict[str, Any]) -> dict[str, Any]:
    payload = _public_member_payload_base(member)
    for key in [
        "maiden_name_kana",
        "is_recording_manager",
        "is_sheet_manager",
        "permission",
        "system_access_until",
        "password_set",
    ]:
        payload.pop(key, None)
    return payload


def public_member_payload(member: dict[str, Any]) -> dict[str, Any]:
    return _public_member_payload_base(member)


def public_member_list(members: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [public_member_summary_payload(member) for member in members]


def device_auth_record(device_id: str) -> dict[str, Any]:
    # PERF-R05: only the same request may reuse a checked authentication result.
    from ..core.read_context import current_read_context
    frame = current_read_context()
    if frame is None:
        return _device_auth_record(device_id)
    if device_id in frame.auth_results:
        result = frame.auth_results[device_id]
        if isinstance(result, HTTPException):
            raise result
        return cast(dict[str, Any], result)
    try:
        result = _device_auth_record(device_id)
    except HTTPException as exc:
        frame.auth_results[device_id] = exc
        raise
    frame.auth_results[device_id] = result
    return cast(dict[str, Any], result)


def _device_auth_record(device_id: str) -> dict[str, Any]:
    if not device_id:
        raise HTTPException(status_code=401, detail="X-Device-Id is required")
    try:
        # Auth devices are session-critical. In DB mode, bypass the per-process
        # collection cache so Cloud Run instance switching cannot read stale
        # authentication state and force a relogin.
        db_mode = db_data_enabled()
        if db_mode:
            device = db_load_auth_device(device_id)
        else:
            devices = load_json_data("auth_devices")
    except Exception:
        fallback = fallback_auth_device(device_id)
        if fallback:
            from ..core.read_context import current_read_context
            frame = current_read_context()
            if frame is not None:
                frame.auth_trusted = False
            return fallback
        raise
    if not db_mode:
        device = next((item for item in devices if item.get("device_id") == device_id), None)
    if not device:
        fallback = fallback_auth_device(device_id)
        if fallback:
            from ..core.read_context import current_read_context
            frame = current_read_context()
            if frame is not None:
                frame.auth_trusted = False
            return fallback
        raise HTTPException(status_code=401, detail="Device is not authenticated")
    member = None
    member_id = device.get("member_id")
    if member_id is not None:
        # Auth devices are sessions. Resolve a linked member's current
        # authorization state so a changed permission cannot remain cached.
        # Hidden system-admin credentials intentionally have no member_id.
        if db_data_enabled():
            member = db_load_member(member_id)
        else:
            members = load_json_data("members")
            member = next((value for value in members if value.get("id") == member_id), None)
        if member:
            if member_access_expired(member):
                raise HTTPException(status_code=403, detail="Member access expired")
            device = {
                **device,
                "member_name": member_display_name(member),
                "permission": normalized_permission(member),
                "system_access_until": member.get("system_access_until") or "",
                "is_recording_manager": bool(member.get("is_recording_manager")),
                "is_sheet_manager": bool(member.get("is_sheet_manager")),
            }
    if db_mode:
        register_portal_principal(PortalPrincipal(
            member_id if member else None,
            member.get("created_at") if member else None,
            member_id is None and bool(device.get("hidden_user")),
        ))
    return cast(dict[str, Any], device)


def _require_manager_device(
    device_id: str,
    manager_flag: str,
    required_message: str,
    *,
    resolver: Callable[[str], dict[str, Any]] = device_auth_record,
) -> dict[str, Any]:
    device = resolver(device_id)
    permission = str(device.get("permission") or "")
    if permission in {"管理者", "システム管理者"} or bool(device.get(manager_flag)):
        return device
    raise HTTPException(status_code=403, detail=required_message)


def require_recording_manager_device(device_id: str) -> dict[str, Any]:
    return _require_manager_device(
        device_id,
        "is_recording_manager",
        "Recording manager permission is required",
    )


def require_sheet_manager_device(device_id: str) -> dict[str, Any]:
    return _require_manager_device(
        device_id,
        "is_sheet_manager",
        "Sheet manager permission is required",
    )


def personal_payment_list(
    payments: list[dict[str, Any]],
    device: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """bootstrap-lite ??????????????????????????"""
    if device is None:
        return []

    member_id = str(device.get("member_id") or "")
    if member_id:
        return [payment for payment in payments if str(payment.get("member_id") or "") == member_id]

    member_name = str(device.get("member_name") or "")
    if member_name:
        return [payment for payment in payments if payment.get("name") == member_name]

    return []


def normalized_permission(member: dict[str, Any]) -> str:
    # role未設定データは既存互換として一般団員相当で扱う。
    permission = str(member.get("permission") or "").strip()
    if permission:
        return permission
    return "一般"


def issue_portal_session(member: dict[str, Any], remember_me: bool = False) -> dict[str, Any]:
    return {
        "member_id": member.get("id"),
        "remember_me": bool(remember_me),
    }
