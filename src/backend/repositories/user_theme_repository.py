"""PostgreSQL storage for personal theme settings."""
from __future__ import annotations

from datetime import datetime
from typing import Any, cast

from ..auth_helpers import member_access_expired
from ..core.db_config import db_connection_string
from ..core.db_pool import pooled_psycopg as psycopg


class ThemeSessionChanged(Exception):
    pass


class ThemeAccessExpired(Exception):
    pass


class ThemeNotEva(Exception):
    pass


def _connection():
    return psycopg.connect(db_connection_string(), autocommit=False, connect_timeout=5)


def load_theme(organization_id: str, principal_key: str) -> tuple[str, str]:
    with _connection() as conn, conn.cursor() as cur:
        cur.execute("SET LOCAL statement_timeout = '5s'")
        cur.execute(
            "SELECT theme, metronome_display FROM user_theme_preferences WHERE organization_id = %s AND principal_key = %s",
            (organization_id, principal_key),
        )
        row = cast(tuple[str, str] | None, cur.fetchone())
        return row if row else ("normal", "radar")


def save_theme(
    organization_id: str, principal_key: str, device: dict[str, Any], generation: datetime,
    *, theme: str | None = None, metronome_display: str | None = None,
) -> tuple[str, str]:
    with _connection() as conn, conn.cursor() as cur:
        cur.execute("SET LOCAL statement_timeout = '5s'")
        # Lock the same session row that login replaces. PostgreSQL rechecks
        # the predicate after waiting for a concurrent replacement.
        cur.execute(
            """SELECT member_id FROM auth_devices
               WHERE id = (
                   SELECT id FROM auth_devices
                   WHERE organization_id = %s AND device_id = %s ORDER BY id LIMIT 1
               ) AND member_id IS NOT DISTINCT FROM %s AND hidden_user = %s
                 AND COALESCE(authenticated_at, created_at) = %s
               FOR UPDATE""",
            (organization_id, device["device_id"], device.get("member_id"), bool(device.get("hidden_user")), generation),
        )
        session = cur.fetchone()
        if session is None:
            raise ThemeSessionChanged
        if session[0] is not None:
            cur.execute(
                """SELECT permission, system_access_until FROM members
                   WHERE organization_id = %s AND id = %s FOR SHARE""",
                (organization_id, session[0]),
            )
            member = cur.fetchone()
            if member is None:
                raise ThemeSessionChanged
            if member_access_expired({"permission": member[0], "system_access_until": member[1]}):
                raise ThemeAccessExpired
        if theme is not None:
            cur.execute(
                """INSERT INTO user_theme_preferences (organization_id, principal_key, theme)
                   VALUES (%s, %s, %s)
                   ON CONFLICT (organization_id, principal_key) DO UPDATE SET theme = EXCLUDED.theme
                   RETURNING theme, metronome_display""",
                (organization_id, principal_key, theme),
            )
        else:
            # Check the saved theme in the write to serialize with changes on other devices.
            cur.execute(
                """UPDATE user_theme_preferences SET metronome_display = %s
                   WHERE organization_id = %s AND principal_key = %s AND theme = 'eva'
                   RETURNING theme, metronome_display""",
                (metronome_display, organization_id, principal_key),
            )
        saved = cast(tuple[str, str] | None, cur.fetchone())
        if saved is None:
            raise ThemeNotEva
        conn.commit()
        return saved
