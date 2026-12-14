"""Publish bowing files only after all immutable objects have been stored."""
import hashlib
import logging
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException

from ..auth_helpers import compact_member_part, member_access_expired, member_is_extra
from ..repositories import bowing_repository as repo
from . import bowing_cleanup_service as cleanup
from . import bowing_image_service, sheet_storage_service as storage
from .bowing_storage_paths import object_names
from .file_service import safe_upload_name
from .json_collection_service import load_local_json_data
from .sheet_library_service import MAX_PDF_BYTES, digest, operation_key
from .storage_service import load_json_data

PART_MAP = {"violin": ("1st Violin", "2nd Violin"), "viola": ("Viola",),
            "cello": ("Cello",), "contrabass": ("Contrabass",)}
PARTS = tuple(part for group in PART_MAP.values() for part in group)
PUBLIC = ("id", "performance_id", "performance_title", "piece", "part", "heading", "sort_order",
          "kind", "name", "mime_type", "size_bytes", "revision", "created_at", "updated_at")


def require_viewer(device, cur=None):
    member_id = device.get("member_id")
    if member_id in (None, ""):
        raise HTTPException(403, detail="Registered member required")
    try:
        if repo.local_json_fallback_enabled():
            from ..core.compat_gateway import get_runtime_data_paths
            # Local data can change outside this process. Authorization never uses
            # the collection cache, and legacy records belong to the default tenant.
            members = load_local_json_data("members", data_dir=get_runtime_data_paths()[0],
                                           logger=logging.getLogger(__name__))
            member = next((m for m in members if str(m["id"]) == str(member_id)
                           and (m.get("organization_id") or "default") == repo.tenant()), None)
            if (device.get("organization_id") or "default") != repo.tenant():
                member = None
        elif cur is None:
            with repo.transaction(read_only_snapshot=True) as reader:
                return require_viewer(device, reader)
        else:
            cur.execute("SELECT id,part,permission,system_access_until,created_at FROM members "
                        "WHERE organization_id=%s AND id=%s", (repo.tenant(), member_id))
            member = cur.fetchone()
    except HTTPException as exc:
        if exc.status_code < 500:
            raise
        raise HTTPException(503, detail="Member information unavailable") from exc
    except Exception as exc:
        raise HTTPException(503, detail="Member information unavailable") from exc
    if not member or member_access_expired(member):
        raise HTTPException(403, detail="Registered member required")
    return member


def _parts(member):
    return () if member_is_extra(member) else PART_MAP.get(compact_member_part(member.get("part")), ())


def editable_parts(device):
    return _parts(require_viewer(device))


def _actor(member):
    return f"member:{member['id']}:{member.get('created_at') or ''}"


def public(row):
    return {k: row[k].isoformat() if hasattr(row[k], "isoformat") else row[k] for k in PUBLIC}


def listing(device, performance_id, piece, part):
    with repo.transaction(read_only_snapshot=True) as cur:
        member = require_viewer(device, cur)
        filters = {"performance_id": performance_id, "piece": piece, "part": part}
        where = ["organization_id=%s"]
        params = [repo.tenant()]
        for column, value in filters.items():
            if value is not None:
                where.append(column + "=%s")
                params.append(value)
        cur.execute("SELECT * FROM bowings WHERE " + " AND ".join(where) +
                    " ORDER BY performance_id,piece,part,sort_order,id", params)
        return {"files": [public(r) for r in cur.fetchall()], "parts": PARTS, "editable_parts": _parts(member)}


def read_file(device, row_id, thumbnail):
    with repo.transaction(read_only_snapshot=True) as cur:
        require_viewer(device, cur)
        row = repo.row(cur, row_id)
    if not row or (thumbnail and not row["thumb_object_name"]):
        raise HTTPException(404, detail="File not found")
    try:
        reader = storage.open_reader(row["source"], row["thumb_object_name" if thumbnail else "object_name"])
    except storage.StorageMissing as exc:
        raise HTTPException(404, detail="File not found") from exc
    except Exception as exc:
        raise HTTPException(503, detail="File storage unavailable") from exc
    return reader, "image/webp" if thumbnail else row["mime_type"], row["name"]


def _result(op):
    with repo.transaction(read_only_snapshot=True) as cur:
        remains = cleanup.pending(cur, op["actor_key"], str(op["operation_id"]))
    return {"cleanup": "pending" if remains else "completed"}


def status(device, operation_id):
    with repo.transaction(read_only_snapshot=True) as cur:
        member = require_viewer(device, cur)
        key, _ = operation_key(operation_id)
        op = repo.operation(cur, _actor(member), key, lock=False)
    if not op:
        raise HTTPException(404, detail="Unknown operation")
    if op["state"] == "processing":
        return 202, {"state": "processing", "cleanup": "pending"}
    return 200, {"state": op["state"], "result_body": op["result_body"], "result_status": op["result_status"], **_result(op)}


def _checked(cur, device, fields, row_id, revision):
    row = repo.row(cur, row_id, lock=True) if row_id is not None else None
    parts = _parts(require_viewer(device, cur))
    if row_id is None:
        if fields["part"] not in parts:
            raise HTTPException(403, detail="Part is read-only")
        performance = fields["performance_id"]
        if repo.local_json_fallback_enabled():
            exists = any(str(p["id"]) == str(performance) and (p.get("organization_id") or "default") == repo.tenant()
                         for p in load_json_data("performances"))
        else:
            # Serialize default ordering within one performance, including an empty group.
            cur.execute("SELECT id FROM performances WHERE organization_id=%s AND id=%s FOR UPDATE",
                        (repo.tenant(), performance))
            exists = cur.fetchone()
        if not exists:
            raise HTTPException(404, detail="Performance not found")
        return None
    if not row:
        raise HTTPException(404, detail="File not found")
    if row["part"] not in parts:
        raise HTTPException(403, detail="Part is read-only")
    if row["revision"] != revision:
        raise HTTPException(409, detail="Revision changed")
    return row


def _storage_source():
    source = storage.source_kind()
    if source == "local" and not repo.local_json_fallback_enabled():
        raise HTTPException(503, detail="Cloud storage unavailable")
    return source


def _store_new(op, source, content, name, saved):
    pdf = content[:1024].lstrip().startswith(b"%PDF-")
    try:
        main, thumb = (content, None) if pdf else bowing_image_service.normalize(content)
    except HTTPException as exc:
        if exc.status_code == 422 and name.lower().endswith(".pdf"):
            raise HTTPException(415, detail="Invalid PDF") from exc
        raise
    file_id = uuid4()
    original, preview = object_names(storage.org_hash(), file_id, not pdf)
    mime = "application/pdf" if pdf else "image/webp"
    file_values = dict(kind="pdf" if pdf else "image", source=source, file_id=str(file_id),
                       name=Path(name).stem + (".pdf" if pdf else ".webp"), mime_type=mime,
                       size_bytes=len(main), object_name=original, thumb_object_name=preview)
    with repo.transaction() as cur:
        repo.require_attempt(cur, op)
        repo.stage(cur, op, source, (original, preview))
    for path, data in ((original, main), (preview, thumb)):
        if path and data is not None:
            if _storage_source() != source:
                raise HTTPException(503, detail="Storage configuration changed")
            storage.upload_new(path, data, mime)
            saved.append(path)
    return file_values


def mutate(kind, device, operation_id, fields, upload=None, row_id=None, revision=None):
    member = require_viewer(device)
    actor = _actor(member)
    key, _ = operation_key(operation_id)
    if row_id is not None and revision is None:
        raise HTTPException(428, detail="expected_revision required")
    if kind == "create" and fields["part"] not in PARTS:
        raise HTTPException(422, detail="Invalid part")
    if not _parts(member) or (kind == "create" and fields["part"] not in _parts(member)):
        raise HTTPException(403, detail="Part is read-only")
    content = b""
    name = ""
    source = ""
    if kind != "delete":
        source = _storage_source()
        if upload is None:
            raise HTTPException(422, detail="File required")
        name = safe_upload_name(upload.filename or "bowing")
        content = upload.file.read(MAX_PDF_BYTES + 1)
        if len(content) > MAX_PDF_BYTES:
            raise HTTPException(413, detail="File exceeds 30 MiB")
        if not content:
            raise HTTPException(422, detail="Empty file")
    request_hash = digest(kind, fields, row_id, revision, name, hashlib.sha256(content).hexdigest())

    authorized_part = None

    def validate(cur):
        nonlocal authorized_part
        checked = _checked(cur, device, fields, row_id, revision)
        authorized_part = checked["part"] if checked else fields["part"]

    op, claimed, conflict = repo.reserve(actor, key, kind, request_hash, validate)
    if conflict:
        raise HTTPException(409, detail="Idempotency key already used")
    if not claimed:
        if op["state"] == "processing":
            return 202, {"state": "processing", "cleanup": "pending"}
        if op["result_body"].get("part") not in _parts(member):
            raise HTTPException(403, detail="Part is read-only")
        cleanup.run(execute=True, actor=actor, key=key)
        return op["result_status"], {**op["result_body"], **_result(op)}
    saved = []
    try:
        file_values = _store_new(op, source, content, name, saved) if kind != "delete" else {}
        with repo.transaction() as cur:
            repo.require_attempt(cur, op)
            old = _checked(cur, device, fields, row_id, revision)
            body = _publish(cur, op, old, fields, file_values)
            repo.finish(cur, op, 200, body)
    except Exception as exc:
        # A lost commit acknowledgement must never retire published objects.
        rejected = None
        with repo.transaction() as cur:
            current = repo.operation(cur, actor, key)
            if current and current["state"] == "processing" and current["attempt_id"] == op["attempt_id"]:
                for path in saved:
                    repo.retire(cur, op, source, path)
                if authorized_part and isinstance(exc, HTTPException) and exc.status_code < 500:
                    rejected = {"detail": exc.detail, "part": authorized_part}
                    repo.finish(cur, op, exc.status_code, rejected)
                else:
                    cur.execute("UPDATE bowing_operations SET lease_until=clock_timestamp() WHERE organization_id=%s "
                                "AND actor_key=%s AND operation_id=%s", (repo.tenant(), actor, key))
        cleanup.run(execute=True, actor=actor, key=key)
        if current and current["state"] == "succeeded":
            return 200, {**current["result_body"], **_result(current)}
        if isinstance(exc, HTTPException):
            if rejected:
                return exc.status_code, {**rejected, **_result(op)}
            raise
        raise HTTPException(503, detail="Retry with the same operation key") from exc
    cleanup.run(execute=True, actor=actor, key=key)
    return 200, {**body, **_result(op)}


def _publish(cur, op, old, fields, values):
    org = repo.tenant()
    key = str(op["operation_id"])
    body = {"operation_id": key, "part": old["part"] if old else fields["part"]}
    if old:
        for path in (old["object_name"], old["thumb_object_name"]):
            if path:
                repo.retire(cur, op, old["source"], path)
    if op["kind"] == "delete":
        cur.execute("DELETE FROM bowings WHERE organization_id=%s AND id=%s", (org, old["id"]))
        return body
    cur.execute("UPDATE bowing_objects SET state='active',next_attempt_at=NULL WHERE organization_id=%s "
                "AND actor_key=%s AND operation_id=%s AND attempt_id=%s AND state='staged'",
                (org, op["actor_key"], key, str(op["attempt_id"])))
    if cur.rowcount != (2 if values["thumb_object_name"] else 1):
        raise repo.LostAttempt()
    if old:
        changes = {**values, **{k: v for k, v in fields.items() if v is not None}}
        assignments = ",".join(k + "=%s" for k in changes)
        cur.execute("UPDATE bowings SET " + assignments + ",revision=revision+1,updated_at=clock_timestamp() "
                    "WHERE organization_id=%s AND id=%s RETURNING *", (*changes.values(), org, old["id"]))
    else:
        now = repo.db_now(cur)
        changes = {**fields, **values, "organization_id": org, "created_at": now, "updated_at": now}
        if changes["sort_order"] is None:
            cur.execute("SELECT COALESCE(MAX(sort_order),-1) AS n FROM bowings WHERE organization_id=%s "
                        "AND performance_id=%s AND piece=%s AND part=%s",
                        (org, fields["performance_id"], fields["piece"], fields["part"]))
            changes["sort_order"] = cur.fetchone()["n"] + 1
            if changes["sort_order"] > 2147483647:
                raise HTTPException(422, detail="Specify a sort order within the integer range")
        cur.execute("INSERT INTO bowings (" + ",".join(changes) + ") VALUES (" +
                    ",".join(["%s"] * len(changes)) + ") RETURNING *", tuple(changes.values()))
    return {**body, "file": public(cur.fetchone())}
