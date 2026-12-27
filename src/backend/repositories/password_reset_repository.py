"""Tenant-scoped password reset queries. Callers own transaction boundaries."""
from __future__ import annotations

from datetime import datetime
from typing import Any, cast

from psycopg import sql

from .db_item_repository import ItemContext
from .db_row_repository import db_write_value

_VALID = """
    r.requested_at >= m.created_at AND (
        (r.status = 'requested' AND r.requested_at > clock_timestamp() - INTERVAL '7 days')
        OR (r.status = 'approved' AND r.approved_at > clock_timestamp() - INTERVAL '3 days')
    )
"""


def available(ctx: ItemContext) -> bool:
    ctx.cur.execute("SELECT to_regclass('password_reset_requests') IS NOT NULL")
    return bool(ctx.cur.fetchone()[0])


def active(ctx: ItemContext, *, member_id: int | None = None, device_id: str | None = None,
           requested_only: bool = False) -> list[dict[str, Any]]:
    filters = ["r.organization_id = %s", _VALID]
    values: list[Any] = [ctx.tenant_id]
    if member_id is not None:
        filters.append("r.member_id = %s")
        values.append(member_id)
    if device_id is not None:
        filters.append("r.device_id = %s")
        values.append(device_id)
    if requested_only:
        filters.append("r.status = 'requested'")
    ctx.cur.execute(
        "SELECT r.id, r.member_id, r.status, r.requested_at, r.approved_at, r.device_type "
        "FROM password_reset_requests r JOIN members m "
        "ON m.organization_id = r.organization_id AND m.id = r.member_id "
        "WHERE " + " AND ".join(filters)
        + " ORDER BY (r.status = 'approved') DESC, COALESCE(r.approved_at, r.requested_at) DESC, r.id DESC",
        values,
    )
    columns = ("id", "member_id", "status", "requested_at", "approved_at", "device_type")
    return [dict(zip(columns, row)) for row in ctx.cur.fetchall()]


def lock_requests(ctx: ItemContext, member_id: int) -> None:
    # The member is already locked, so no writer can add rows during this scan.
    ctx.cur.execute(
        "SELECT id FROM password_reset_requests WHERE organization_id = %s AND member_id = %s ORDER BY id FOR UPDATE",
        (ctx.tenant_id, member_id),
    )


def submit(ctx: ItemContext, member_id: int, device_id: str, device_type: str) -> tuple[int, datetime]:
    ctx.cur.execute(
        """INSERT INTO password_reset_requests (organization_id, member_id, device_id, device_type, status, requested_at)
           VALUES (%s, %s, %s, %s, 'requested', clock_timestamp())
           ON CONFLICT (organization_id, member_id, device_id) DO UPDATE SET
           device_type = EXCLUDED.device_type, status = 'requested',
           requested_at = clock_timestamp(), approved_at = NULL, used_at = NULL
           RETURNING id, requested_at""",
        (ctx.tenant_id, member_id, device_id, device_type),
    )
    row = ctx.cur.fetchone()
    return row[0], row[1]


def advance(ctx: ItemContext, request_id: int, version: datetime, *, approve: bool) -> bool:
    status, old_status = ("approved", "requested") if approve else ("used", "approved")
    new_column = sql.Identifier(f"{status}_at")
    old_column = sql.Identifier(f"{old_status}_at")
    ctx.cur.execute(sql.SQL(
        "UPDATE password_reset_requests r SET status = %s, {} = clock_timestamp() FROM members m "
        "WHERE r.organization_id = %s AND r.id = %s AND r.status = %s AND r.{} = %s "
        "AND m.organization_id = r.organization_id AND m.id = r.member_id AND (" + _VALID + ")"
    ).format(new_column, old_column), (status, ctx.tenant_id, request_id, old_status, version))
    return bool(ctx.cur.rowcount == 1)


def cancel(ctx: ItemContext, member_id: int, *, keep: int | None = None) -> None:
    ctx.cur.execute(
        """UPDATE password_reset_requests SET status = 'cancelled'
           WHERE organization_id = %s AND member_id = %s
           AND status IN ('requested', 'approved') AND id IS DISTINCT FROM %s""",
        (ctx.tenant_id, member_id, keep),
    )


def device(ctx: ItemContext, device_id: str, *, lock: bool = False) -> dict[str, Any] | None:
    ctx.cur.execute(
        """SELECT id, member_id, hidden_user, authenticated_at FROM auth_devices
           WHERE organization_id = %s AND device_id = %s ORDER BY id LIMIT 1"""
        + (" FOR UPDATE" if lock else ""),
        (ctx.tenant_id, device_id),
    )
    row = ctx.cur.fetchone()
    return dict(zip(("id", "member_id", "hidden_user", "authenticated_at"), row)) if row else None


def refresh_device(ctx: ItemContext, row_id: int, payload: dict[str, Any]) -> datetime:
    fields = (
        "member_name", "member_part", "permission", "system_access_until", "is_recording_manager",
        "is_sheet_manager", "hidden_user", "device_name", "user_agent",
    )
    ctx.cur.execute(sql.SQL(
        """UPDATE auth_devices SET {}, authenticated_at = stamp.now, last_seen_at = stamp.now,
           updated_at = GREATEST(updated_at + interval '1 microsecond', stamp.now)
           FROM (SELECT clock_timestamp() AS now) stamp
           WHERE organization_id = %s AND id = %s RETURNING authenticated_at"""
    ).format(sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(field)) for field in fields)),
        (*[db_write_value("auth_devices", field, payload[field]) for field in fields], ctx.tenant_id, row_id),
    )
    row = ctx.cur.fetchone()
    if row is None:
        raise RuntimeError("Device update failed")
    ctx.touched.add("auth_devices")
    return cast(datetime, row[0])


def notification_allowed(ctx: ItemContext, member_id: int) -> bool:
    ctx.cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                    ("password-reset-notify:" + ctx.tenant_id,))
    ctx.cur.execute(
        """SELECT count(*), count(*) FILTER (
               WHERE created_at > clock_timestamp() - INTERVAL '30 minutes'
               AND payload->'audience'->>'member_id' = %s)
           FROM notification_events WHERE organization_id = %s AND kind = 'password_resets'
           AND created_at > clock_timestamp() - INTERVAL '1 hour'""",
        (str(member_id), ctx.tenant_id),
    )
    total, same_member = ctx.cur.fetchone()
    return bool(total < 20 and same_member == 0)
