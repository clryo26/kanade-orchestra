"""Turn successful bowing operations into durable, grouped push events."""
import json
import logging
from collections import defaultdict
from datetime import timedelta, timezone

from ..core.tenant_context import reset_current_tenant_id, set_current_tenant_id
from ..repositories import bowing_repository as repo
from . import bowing_service, notification_service

logger = logging.getLogger(__name__)

# A 150-second gap covers the client's 120-second per-file timeout.
# Waiting another 10 seconds gives the success transaction time to commit.
GROUP_GAP = timedelta(seconds=150)
READY_AFTER = timedelta(seconds=160)
MAX_AGE = timedelta(hours=24)
PENDING = "state='succeeded' AND kind IN ('create','replace') AND notified_at IS NULL"


def seconds_until_ready(device) -> float | None:
    if not notification_service.configured() or repo.local_json_fallback_enabled():
        bowing_service.require_viewer(device)
        return None
    with repo.transaction(read_only_snapshot=True) as cur:
        member = bowing_service.require_viewer(device, cur)
        cur.execute("SELECT MAX(updated_at) AS last_success FROM bowing_operations "
                    "WHERE organization_id=%s AND actor_key=%s AND " + PENDING,
                    (repo.tenant(), bowing_service._actor(member)))
        last_success = cur.fetchone()["last_success"]
        if last_success is None:
            return None
        elapsed = repo.db_now(cur).astimezone(timezone.utc) - last_success.astimezone(timezone.utc)
        remaining = (READY_AFTER - elapsed).total_seconds()
        return remaining + 1 if remaining > 0 else 0


def _groups(rows):
    by_target = defaultdict(list)
    for row in rows:
        file = row["result_body"]["file"]
        target = (row["actor_key"], file["performance_id"], file["piece"], file["part"])
        groups = by_target[target]
        success = row["updated_at"].astimezone(timezone.utc)
        if not groups or success - groups[-1][-1]["updated_at"].astimezone(timezone.utc) > GROUP_GAP:
            groups.append([])
        groups[-1].append(row)
    for target, groups in by_target.items():
        for group in groups:
            yield target, group


def _record(target, group):
    actor, performance_id, piece, part = target
    operation_ids = [row["operation_id"] for row in group]
    with repo.transaction() as cur:
        # Match mutation lock order: ledger first, then file. Hold matching files
        # through event creation so a concurrent delete cannot change the count.
        cur.execute("SELECT notified_at FROM bowing_operations WHERE organization_id=%s AND actor_key=%s "
                    "AND operation_id=ANY(%s) ORDER BY operation_id FOR UPDATE",
                    (repo.tenant(), actor, operation_ids))
        locked = cur.fetchall()
        if len(locked) != len(group) or any(row["notified_at"] is not None for row in locked):
            return
        file_ids = sorted({row["result_body"]["file"]["id"] for row in group})
        cur.execute("SELECT id,created_at FROM bowings WHERE organization_id=%s AND id=ANY(%s) ORDER BY id FOR SHARE",
                    (repo.tenant(), file_ids))
        existing = {row["id"]: row["created_at"].astimezone(timezone.utc) for row in cur.fetchall()}
        added, replaced = set(), set()
        for operation in group:
            file = operation["result_body"]["file"]
            created = repo.as_datetime(file["created_at"]).astimezone(timezone.utc)
            # Production-to-test sync can reuse a file ID without restoring its ledger.
            if existing.get(file["id"]) == created:
                (added if operation["kind"] == "create" else replaced).add(file["id"])
        now = repo.db_now(cur).astimezone(timezone.utc)
        if now - group[-1]["updated_at"].astimezone(timezone.utc) > MAX_AGE:
            return
        if added or replaced:
            notification_service.emit("bowings", {
                "id": json.dumps([actor, sorted(map(str, operation_ids))]),
                "performance_id": performance_id, "piece": piece, "part": part,
                "excluded_member_id": actor.split(":", 2)[1],
                "added": len(added), "replaced": len(replaced - added),
            }, cursor=cur)
        cur.execute("UPDATE bowing_operations SET notified_at=%s WHERE organization_id=%s AND actor_key=%s "
                    "AND operation_id=ANY(%s)", (now, repo.tenant(), actor, operation_ids))


def scan(org):
    token = set_current_tenant_id(org)
    try:
        if repo.local_json_fallback_enabled():
            return
        with repo.transaction(read_only_snapshot=True) as cur:
            now = repo.db_now(cur).astimezone(timezone.utc)
            # Apply the expiry to the group's last success so older files in a
            # still-valid group are included in its count.
            cur.execute("SELECT actor_key,operation_id,kind,result_body,updated_at FROM bowing_operations "
                        "WHERE organization_id=%s AND " + PENDING + " ORDER BY updated_at,operation_id", (repo.tenant(),))
            rows = cur.fetchall()
        for target, group in _groups(rows):
            age = now - group[-1]["updated_at"].astimezone(timezone.utc)
            if READY_AFTER <= age <= MAX_AGE:
                try:
                    _record(target, group)
                except Exception as exc:
                    logger.warning("Push group failed kind=bowings error=%s", type(exc).__name__)
    finally:
        reset_current_tenant_id(token)
