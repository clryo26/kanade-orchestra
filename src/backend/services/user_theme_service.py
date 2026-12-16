"""Resolve each theme to an authenticated principal in the current organization."""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from ..core.db_runtime import local_json_fallback_enabled
from ..core.tenant_context import get_current_tenant_id
from ..repositories import user_theme_repository as repository
from ..utils.datetime_utils import instant_or_none


def principal_key(device: dict[str, Any]) -> str | None:
    if device.get("member_id") is not None:
        return f"member:{device['member_id']}"
    if device.get("hidden_user"):
        return "system:hidden-admin"
    return None


def theme_for_device(device: dict[str, Any], *, db_mode: bool, fallback: bool = False) -> str | None:
    if fallback:
        return None
    if not db_mode:
        return "normal" if local_json_fallback_enabled() else None
    key = principal_key(device)
    if key is None:
        return None
    try:
        return repository.load_theme(get_current_tenant_id(), key)
    except Exception:
        return None


def save_device_theme(device: dict[str, Any], generation_header: str, theme: str, *, db_mode: bool) -> str:
    key = principal_key(device)
    generation = instant_or_none(generation_header)
    current = instant_or_none(device.get("authenticated_at") or device.get("created_at"))
    if key is None or generation is None or generation != current:
        raise HTTPException(status_code=409, detail="認証状態が変わりました。設定画面を開き直してください。")
    if not db_mode:
        raise HTTPException(status_code=503, detail="画面テーマの保存にはPostgreSQLが必要です。")
    try:
        return repository.save_theme(get_current_tenant_id(), key, device, generation, theme)
    except repository.ThemeSessionChanged:
        raise HTTPException(status_code=409, detail="認証状態が変わりました。設定画面を開き直してください。") from None
    except repository.ThemeAccessExpired:
        raise HTTPException(status_code=403, detail="利用期限が切れています。") from None
    except Exception:
        raise HTTPException(status_code=503, detail="画面テーマを保存できませんでした。再試行してください。") from None
