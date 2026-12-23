"""Select menu updates visible to the authenticated viewer."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from ..db.database import db_data_enabled
from ..repositories import portal_update_repository as repository

SCREEN_KEYS = frozenset(repository.COLLECTION_SCREENS.values())
NEW_DURATION = timedelta(days=7)
EXTRA_HIDDEN = frozenset({"member-event", "member-date-adjustment"})


def _visible(screen: str, device: dict[str, Any]) -> bool:
    return screen in SCREEN_KEYS and not (device.get("permission") == "エキストラ" and screen in EXTRA_HIDDEN)


def list_new_screens(device: dict[str, Any]) -> dict[str, Any]:
    empty: dict[str, Any] = {"server_time": None, "screens": [], "rows": []}
    try:
        principal = repository.principal_key()
        if not principal or not db_data_enabled():
            return empty
        now, screen_updates, row_updates = repository.load_updates(principal)
        screens = []
        for key, updated, opened in screen_updates:
            expires = updated + NEW_DURATION
            if _visible(key, device) and expires > now and (opened is None or updated > opened):
                screens.append({"key": key, "updated_at": updated.isoformat(), "expires_at": expires.isoformat()})
        opened_by_screen = {key: opened for key, _, opened in screen_updates}
        rows = []
        # The repository checks row existence; screen permissions complete the visibility check.
        for collection, row_id, updated in row_updates:
            if collection not in repository.ROW_COLLECTIONS:
                continue
            screen = repository.COLLECTION_SCREENS[collection]
            if not _visible(screen, device):
                continue
            expires = updated + NEW_DURATION
            opened = opened_by_screen.get(screen)
            if expires > now and (opened is None or updated > opened):
                rows.append({
                    "screen": screen,
                    "id": str(row_id),
                    "updated_at": updated.isoformat(),
                    "expires_at": expires.isoformat(),
                })
        return {"server_time": now.isoformat(), "screens": screens, "rows": rows}
    except Exception:
        return empty


def mark_opened(screen: str, opened_at: datetime, device: dict[str, Any]) -> bool:
    try:
        principal = repository.principal_key()
        if not principal or not db_data_enabled() or not _visible(screen, device):
            return False
        repository.save_opened(principal, screen, opened_at)
        return True
    except Exception:
        return False
