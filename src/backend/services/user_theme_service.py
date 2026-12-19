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


def theme_for_device(device: dict[str, Any], *, db_mode: bool, fallback: bool = False) -> dict[str, str | None]:
    if fallback:
        return {"theme": None}
    if not db_mode:
        return {"theme": "normal" if local_json_fallback_enabled() else None}
    key = principal_key(device)
    if key is None:
        return {"theme": None}
    try:
        theme, display = repository.load_theme(get_current_tenant_id(), key)
        return {**theme_response(theme, display)}
    except Exception:
        return {"theme": None}


def theme_response(theme: str, display: str) -> dict[str, str]:
    return {"theme": theme, "metronome_display": display} if theme == "eva" else {"theme": theme}


def save_device_theme(
    device: dict[str, Any], generation_header: str, theme: str | None = None, *,
    db_mode: bool, metronome_display: str | None = None,
) -> dict[str, str]:
    key = principal_key(device)
    generation = instant_or_none(generation_header)
    current = instant_or_none(device.get("authenticated_at") or device.get("created_at"))
    if key is None or generation is None or generation != current:
        raise HTTPException(status_code=409, detail="認証状態が変わりました。設定画面を開き直してください。")
    if not db_mode:
        raise HTTPException(status_code=503, detail="画面テーマの保存にはPostgreSQLが必要です。")
    if metronome_display is not None and device.get("member_id") is None:
        raise HTTPException(status_code=403, detail="団員本人の端末で設定してください。")
    try:
        return theme_response(*repository.save_theme(
            get_current_tenant_id(), key, device, generation, theme=theme, metronome_display=metronome_display,
        ))
    except repository.ThemeSessionChanged:
        raise HTTPException(status_code=409, detail="認証状態が変わりました。設定画面を開き直してください。") from None
    except repository.ThemeAccessExpired:
        raise HTTPException(status_code=403, detail="利用期限が切れています。") from None
    except repository.ThemeNotEva:
        raise HTTPException(status_code=409, detail="画面テーマをEVAに設定してください。") from None
    except Exception:
        raise HTTPException(status_code=503, detail="画面テーマを保存できませんでした。再試行してください。") from None
