"""Store menu updates alongside the business transaction, isolated by a savepoint."""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

from ..core.db_config import db_connection_string
from ..core.db_pool import pooled_psycopg as psycopg
from ..core.tenant_context import get_current_tenant_id, get_portal_principal
from ..utils.datetime_utils import instant_or_none, jst_today
from .member_introduction_repository import FIELDS

ROW_SCREENS = {
    "schedules": "member-schedule",
    "practice_instructions": "member-practice-instruction",
    "performance_day_infos": "member-performance-day",
    "members": "member-intro",
    "events": "member-event",
    "date_adjustments": "member-date-adjustment",
}
COLLECTION_SCREENS = {
    **ROW_SCREENS,
    "drive_files": "member-recording",
    "sheet_library": "member-sheet",
    "bowings": "member-part-info",
}
ROW_COLLECTIONS = frozenset(ROW_SCREENS) | {"drive_files", "sheet_library"}
MANAGED = {"id", "created_at", "updated_at", "organization_id", "delete_phrase"}
logger = logging.getLogger(__name__)


def principal_key() -> str | None:
    principal = get_portal_principal()
    if principal is None:
        return None
    if principal.hidden_admin:
        return "system:hidden-admin"
    created = instant_or_none(principal.created_at)
    if principal.member_id is not None and created is not None:
        return f"member:{principal.member_id}:{created.astimezone(timezone.utc).isoformat(timespec='microseconds')}"
    return None


def recording_changed_names(before: list, after: list) -> list[str]:
    changed = []
    previous = {row.get("object_name"): row for row in before}
    for row in after:
        name = row.get("object_name")
        if not name:
            continue
        if name not in previous:
            changed.append(name)
            continue
        modified = instant_or_none(row.get("modified_at"))
        registered = instant_or_none(previous[name].get("updated_at"))
        if modified is not None and registered is not None and modified > registered:
            changed.append(name)
    return changed


def recording_changed(before: list, after: list) -> bool:
    return bool(recording_changed_names(before, after))


def _removed_rows(before: list, after: list) -> bool:
    remaining = iter(before)
    return len(after) < len(before) and all(any(old == row for old in remaining) for row in after)


def _performance_rows_changed(before: dict, after: dict, excluded: set) -> bool:
    for field, legacy_fields in (
        ("timeline_rows", ("timeline", "timetable")),
        ("assignments_rows", ("assignments", "duties")),
    ):
        old = [{k: v for k, v in row.items() if k != "sort_order"} for row in before.get(field) or []]
        new = [{k: v for k, v in row.items() if k != "sort_order"} for row in after.get(field) or []]
        excluded.add(field)
        if _removed_rows(old, new):
            # The editor also removes the corresponding lines from the legacy text.
            for legacy in legacy_fields:
                old_lines = (before.get(legacy) or "").splitlines()
                new_lines = (after.get(legacy) or "").splitlines()
                if _removed_rows(old_lines, new_lines):
                    excluded.add(legacy)
        elif old != new:
            return True
    return False


def row_changed(name: str, before: dict | None, after: dict) -> bool:
    if name == "schedules":
        date = after.get("date")
        if date and str(date) < jst_today().isoformat():
            return False
    if name == "members":
        if after.get("permission") == "エキストラ":
            return False
        if before is None or before.get("permission") == "エキストラ":
            return True
        return any(
            before.get(field) != after.get(field) and (field != "photo_url" or bool(after.get(field)))
            for field in FIELDS if field != "id"
        )
    if before is None:
        return True
    excluded = set(MANAGED)
    if name == "date_adjustments":
        excluded.add("candidates")

        def candidates(row: dict) -> set:
            fields = ("date", "start_time", "end_time", "note")
            return {tuple(item.get(field) or "" for field in fields) for item in row.get("candidates") or []}

        if candidates(after) - candidates(before):
            return True
    if name == "performance_day_infos" and _performance_rows_changed(before, after, excluded):
        return True
    return any(before.get(key) != after.get(key) for key in (before.keys() | after.keys()) - excluded)


def record_screen_update(conn: Any, name: str, before: Any = None, after: Any = None, row_ids: list | None = None) -> None:
    actor = principal_key()
    screen = COLLECTION_SCREENS.get(name)
    if actor is None or screen is None:
        return
    organization = get_current_tenant_id()
    try:
        # A nested psycopg transaction uses a savepoint. A rollback restores
        # SET LOCAL automatically, while success explicitly restores both limits.
        with conn.transaction(), conn.cursor() as cur:
            cur.execute("SELECT current_setting('lock_timeout'), current_setting('statement_timeout')")
            lock_timeout, statement_timeout = cur.fetchone()
            cur.execute("SET LOCAL lock_timeout = '500ms'")
            cur.execute("SET LOCAL statement_timeout = '1s'")
            changed = True
            if name in ROW_SCREENS:
                changed = row_changed(name, before, after)
            elif name == "drive_files":
                row_ids = recording_changed_names(before, after)
                changed = bool(row_ids)
            if changed and name in {"practice_instructions", "performance_day_infos"}:
                cur.execute(
                    """SELECT 1 FROM performances WHERE organization_id = %s AND id = %s
                       AND date >= (clock_timestamp() AT TIME ZONE 'Asia/Tokyo')::date""",
                    (organization, after.get("performance_id")),
                )
                changed = cur.fetchone() is not None
            if changed:
                # Share the instant so a view cannot fall between the screen and row updates.
                cur.execute("SELECT clock_timestamp()")
                stamp, = cur.fetchone()
                cur.execute(
                    """INSERT INTO portal_screen_updates VALUES (%s, %s, %s, %s)
                       ON CONFLICT (organization_id, screen_key, actor_key) DO UPDATE
                       SET updated_at = GREATEST(portal_screen_updates.updated_at, EXCLUDED.updated_at)""",
                    (organization, screen, actor, stamp),
                )
                if name in ROW_COLLECTIONS:
                    if name in ROW_SCREENS:
                        row_id = after.get("id")
                        row_ids = [row_id] if row_id is not None else []
                    if row_ids:
                        _record_rows(conn, cur, organization, name, row_ids, actor, stamp)
            cur.execute(
                "SELECT set_config('lock_timeout', %s, true), set_config('statement_timeout', %s, true)",
                (lock_timeout, statement_timeout),
            )
    except Exception as exc:
        if getattr(exc, "sqlstate", None) != "42P01":
            logger.warning("Portal update write failed (%s)", type(exc).__name__)


def _record_rows(conn, cur, organization, name, row_ids, actor, stamp):
    try:
        # Roll back only row tracking if migration 039 is absent or the write fails.
        with conn.transaction():
            cur.execute(
                """INSERT INTO portal_row_updates (organization_id, collection_name, row_id, actor_key, updated_at)
                   SELECT %s, %s, row_id, %s, %s FROM unnest(%s::text[]) AS ids(row_id)
                   WHERE true
                   ON CONFLICT (organization_id, collection_name, row_id, actor_key) DO UPDATE
                   SET updated_at = GREATEST(portal_row_updates.updated_at, EXCLUDED.updated_at)""",
                (organization, name, actor, stamp, list(dict.fromkeys(map(str, row_ids)))),
            )
    except Exception as exc:
        if getattr(exc, "sqlstate", None) != "42P01":
            logger.warning("Portal row update write failed (%s)", type(exc).__name__)


def _connection():
    return psycopg.connect(db_connection_string(), autocommit=False, connect_timeout=2)


def load_updates(principal: str) -> tuple[datetime, list, list]:
    with _connection() as conn, conn.cursor() as cur:
        cur.execute("SET LOCAL statement_timeout = '1s'")
        cur.execute(
            """WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS now), latest AS (
                   SELECT screen_key, MAX(updated_at) AS updated_at
                   FROM portal_screen_updates WHERE organization_id = %s AND actor_key <> %s
                   GROUP BY screen_key
               )
               SELECT observed.now, latest.screen_key, latest.updated_at, views.last_opened_at
               FROM observed LEFT JOIN latest ON true
               LEFT JOIN portal_screen_views AS views ON views.screen_key = latest.screen_key
                   AND views.organization_id = %s AND views.principal_key = %s
               ORDER BY latest.screen_key""",
            (get_current_tenant_id(), principal, get_current_tenant_id(), principal),
        )
        observed = cur.fetchall()
        now = observed[0][0]
        screens = [(key, updated, opened) for _, key, updated, opened in observed if key is not None]
        return now, screens, _load_rows(conn, cur, principal, now)


def _load_rows(conn, cur, principal, now):
    try:
        with conn.transaction():
            # Check existence and visibility before exposing IDs, and cap the response
            # for bulk updates. Older rows beyond the limit still affect the menu.
            cur.execute(
                """SELECT r.collection_name, r.row_id, MAX(r.updated_at) AS updated_at
                   FROM portal_row_updates AS r
                   CROSS JOIN LATERAL (
                       SELECT CASE WHEN r.row_id ~ '^[0-9]{1,18}$' THEN r.row_id::bigint END AS numeric_id
                   ) AS id
                   WHERE r.organization_id = %s AND r.actor_key <> %s
                     AND r.updated_at > %s - interval '7 days'
                     AND CASE r.collection_name
                         WHEN 'drive_files' THEN EXISTS (
                             SELECT 1 FROM drive_files t
                             WHERE t.organization_id = r.organization_id AND t.object_name = r.row_id)
                         WHEN 'members' THEN EXISTS (
                             SELECT 1 FROM members t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id
                               AND COALESCE(t.permission, '') <> 'エキストラ')
                         WHEN 'schedules' THEN EXISTS (
                             SELECT 1 FROM schedules t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         WHEN 'practice_instructions' THEN EXISTS (
                             SELECT 1 FROM practice_instructions t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         WHEN 'performance_day_infos' THEN EXISTS (
                             SELECT 1 FROM performance_day_infos t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         WHEN 'events' THEN EXISTS (
                             SELECT 1 FROM events t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         WHEN 'date_adjustments' THEN EXISTS (
                             SELECT 1 FROM date_adjustments t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         WHEN 'sheet_library' THEN EXISTS (
                             SELECT 1 FROM sheet_library t
                             WHERE t.organization_id = r.organization_id AND t.id = id.numeric_id)
                         ELSE false
                     END
                   GROUP BY r.collection_name, r.row_id
                   ORDER BY updated_at DESC
                   LIMIT 1000""",
                (get_current_tenant_id(), principal, now),
            )
            return cur.fetchall()
    except Exception as exc:
        if getattr(exc, "sqlstate", None) != "42P01":
            logger.warning("Portal row update read failed (%s)", type(exc).__name__)
        return []


def save_opened(principal: str, screen: str, opened_at: datetime) -> None:
    with _connection() as conn, conn.cursor() as cur:
        cur.execute("SET LOCAL statement_timeout = '1s'")
        cur.execute(
            """INSERT INTO portal_screen_views VALUES (%s, %s, %s, LEAST(%s, clock_timestamp()))
               ON CONFLICT (organization_id, principal_key, screen_key) DO UPDATE
               SET last_opened_at = GREATEST(portal_screen_views.last_opened_at, EXCLUDED.last_opened_at)""",
            (get_current_tenant_id(), principal, screen, opened_at),
        )
