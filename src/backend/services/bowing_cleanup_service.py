"""Recover immutable bowing objects. Retirements remain durable across restarts."""
from datetime import timedelta

from ..core.tenant_context import reset_current_tenant_id, set_current_tenant_id
from ..repositories import bowing_repository as repo
from . import sheet_storage_service as storage
from .bowing_storage_paths import protected_name


def pending(cur, actor=None, key=None):
    where = "organization_id=%s AND state IN ('staged','retired','delete_pending')"
    params = [repo.tenant()]
    if actor is not None:
        where = "organization_id=%s AND retired_by_actor=%s AND retired_by_operation=%s AND state<>'deleted'"
        params.extend([actor, key])
    cur.execute("SELECT COUNT(*) AS n FROM bowing_objects WHERE " + where, params)
    return int(cur.fetchone()["n"])


def _delete(obj):
    # Configuration lookup and storage access can both fail during an outage.
    try:
        return (obj["source"] == storage.source_kind() and protected_name(obj["object_name"])
                and storage.delete_quietly(obj["object_name"]))
    except Exception:
        return False


def run(limit=100, execute=False, *, actor=None, key=None):
    if not execute and repo.local_json_fallback_enabled() and not repo.local_schema_exists():
        return {"candidates": 0, "pending": 0}
    with repo.transaction(read_only_snapshot=True) as cur:
        now = repo.db_now(cur)
        where = "organization_id=%s AND state IN ('retired','staged','delete_pending')"
        params = [repo.tenant()]
        if actor is None:
            where += " AND (next_attempt_at IS NULL OR next_attempt_at<=%s)"
            params.append(now)
        else:
            where += " AND retired_by_actor=%s AND retired_by_operation=%s"
            params.extend([actor, key])
        cur.execute("SELECT source,object_name FROM bowing_objects WHERE " + where +
                    " ORDER BY COALESCE(next_attempt_at,created_at),object_name LIMIT %s", (*params, limit))
        rows = cur.fetchall()
    for candidate in rows:
        with repo.transaction(read_only_snapshot=not execute) as cur:
            identity = (repo.tenant(), candidate["source"], candidate["object_name"])
            target = " WHERE organization_id=%s AND source=%s AND object_name=%s"
            cur.execute("SELECT * FROM bowing_objects" + target + (" FOR UPDATE" if execute else ""), identity)
            obj = cur.fetchone()
            if not obj or obj["state"] not in {"retired", "staged", "delete_pending"}:
                continue
            if not execute:
                continue
            now = repo.db_now(cur)
            if actor is not None and (obj["retired_by_actor"], str(obj["retired_by_operation"])) != (actor, key):
                continue
            if actor is None and obj["next_attempt_at"] and repo.as_datetime(obj["next_attempt_at"]) > now:
                continue
            if obj["state"] == "staged":
                op = repo.operation(cur, obj["actor_key"], str(obj["operation_id"]), lock=False)
                if repo.as_datetime(obj["created_at"]) + timedelta(days=1) > now:
                    continue
                if op and op["state"] == "processing" and repo.as_datetime(op["lease_until"]) > now:
                    cur.execute("UPDATE bowing_objects SET next_attempt_at=%s" + target, (op["lease_until"], *identity))
                    continue
            # Hold the ledger lock through the bounded delete. A replay or retry cannot
            # overwrite the outcome of a later retirement of a restored object.
            cur.execute("SELECT 1 FROM bowings WHERE source=%s AND (object_name=%s OR thumb_object_name=%s) LIMIT 1",
                        (obj["source"], obj["object_name"], obj["object_name"]))
            if cur.fetchone():
                cur.execute("UPDATE bowing_objects SET state='active',next_attempt_at=NULL" + target, identity)
            elif _delete(obj):
                cur.execute("UPDATE bowing_objects SET state='deleted',next_attempt_at=NULL" + target, identity)
            else:
                delay = min(86400, 60 * 2 ** min(obj["retry_count"], 11))
                cur.execute("UPDATE bowing_objects SET state='delete_pending',retry_count=retry_count+1,"
                            "next_attempt_at=%s" + target, (now + timedelta(seconds=delay), *identity))
    with repo.transaction(read_only_snapshot=not execute) as cur:
        if execute and actor is None:
            cur.execute("DELETE FROM bowing_operations WHERE organization_id=%s AND state<>'processing' AND updated_at<=%s",
                        (repo.tenant(), repo.db_now(cur) - timedelta(days=30)))
        return {"candidates": len(rows), "pending": pending(cur, actor, key)}


def background(organization_id):
    token = set_current_tenant_id(organization_id)
    try:
        run(4, execute=True)
    finally:
        reset_current_tenant_id(token)
