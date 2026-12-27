"""Password recovery, with all identity checks repeated under the relevant row locks."""
from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

from ..auth_helpers import find_member_by_login_name, member_access_expired, member_display_name, member_part
from ..repositories import password_reset_repository as repo
from ..repositories.db_item_repository import ItemContext, ListRowStore, PostgresRowStore
from ..utils.datetime_utils import format_instant, instant_or_none, parse_instant
from . import notification_service
from .auth_session_fallback import fallback_auth_device
from .security_service import hash_password, is_password_placeholder, verify_password

logger = logging.getLogger(__name__)
UNAVAILABLE = "現在、管理者への依頼は使えません。システム管理者に直接ご連絡ください。"
STALE = "この再設定は使えなくなりました。もう一度『パスワードを忘れた方』を押してください。"
NEW_REQUEST = "新しい依頼が届いています。内容を確かめてください。"
ALREADY_APPROVED = "リセット済みです。依頼した端末で、新しいパスワードを決められます。"


Store = PostgresRowStore | ListRowStore


def device_id(value: str) -> str:
    value = value.strip()
    if not value:
        raise HTTPException(400, "device_id is required")
    return value


def device_type(user_agent: str) -> str:
    ua = user_agent.lower()
    for value in ("iPhone", "iPad", "Android"):
        if value.lower() in ua:
            return value
    if any(value in ua for value in ("windows", "macintosh", "linux", "cros")):
        return "PC"
    return "その他"


def _result(state: str, available: bool, member=None, version=None) -> dict[str, Any]:
    result: dict[str, Any] = {"state": state, "requests_available": available}
    if member is not None:
        result.update(member_name=member_display_name(member), member_part=member_part(member),
                      version=format_instant(version))
    return result


def _check_access(member: dict[str, Any]) -> None:
    if member_access_expired(member):
        raise HTTPException(403, "システム利用期限が終了しています")


def _match_device(session, member, key: str) -> bool:
    if not session or session["hidden_user"] or not member or fallback_auth_device(key):
        return False
    generation = session["authenticated_at"]
    created_at = instant_or_none(member.get("created_at"))
    return bool(generation and created_at and generation >= created_at
                and str(member.get("permission") or "").strip() in {"", "一般", "エキストラ"}
                and not member_access_expired(member))


def status(store, key: str) -> dict[str, Any]:
    if not isinstance(store, PostgresRowStore):
        return _result("none", False)
    with store.transaction() as ctx:
        present = repo.available(ctx)
        rows = repo.active(ctx, device_id=key) if present else []
        if rows:
            row = rows[0]
            if row["status"] == "requested":
                return _result("requested", True)
            member = store.get("members", row["member_id"], ctx=ctx)
            if member and row["requested_at"] >= parse_instant(member["created_at"]):
                return _result("approved", True, member, row["approved_at"])
        session = repo.device(ctx, key)
        if session is not None and session["member_id"] is not None:
            member = store.get("members", session["member_id"], ctx=ctx)
            if _match_device(session, member, key):
                return _result("device", present, member, session["authenticated_at"])
        return _result("none", present)


def request_reset(store: Store, key: str, name: str, part: str, ua: str) -> dict[str, Any]:
    if not isinstance(store, PostgresRowStore):
        raise HTTPException(503, UNAVAILABLE)
    with store.transaction() as ctx:
        if not repo.available(ctx):
            raise HTTPException(503, UNAVAILABLE)
        _, snapshot = find_member_by_login_name(store.list("members", ctx=ctx), name, part)
        member_id = snapshot["id"]
        member = store.get("members", member_id, ctx=ctx, lock=True)
        if not member or member["created_at"] != snapshot["created_at"]:
            raise HTTPException(404, "Member not found")
        find_member_by_login_name([member], name, part)
        _check_access(member)
        if is_password_placeholder(str(member.get("password") or "")):
            return {**_result("none", True), "needs_password_setup": True}
        repo.lock_requests(ctx, member_id)
        existing = repo.active(ctx, member_id=member_id, device_id=key)
        if existing:
            row = existing[0]
            if row["status"] == "approved":
                return _result("approved", True, member, row["approved_at"])
            return _result("requested", True)
        if len(repo.active(ctx, member_id=member_id, requested_only=True)) >= 5:
            raise HTTPException(409, "依頼が上限に達しました。システム管理者に直接ご連絡ください。")
        request_id, requested_at = repo.submit(ctx, member_id, key, device_type(ua))

    # Do not hold member or request locks while enqueueing a notification.
    try:
        if notification_service.configured():
            with store.transaction() as ctx:
                enqueue = repo.notification_allowed(ctx, member_id)
                if enqueue:
                    notification_service.emit("password_resets", {
                        "id": request_id, "member_id": member_id,
                        "member_name": member_display_name(member), "member_part": member_part(member),
                        "created_at": format_instant(requested_at),
                    }, cursor=ctx.cur)
            if enqueue:
                notification_service.schedule_retry_scan()
    except Exception as exc:
        logger.warning("password_resets %s", type(exc).__name__)
    return _result("requested", True)


def list_requests(store) -> dict[str, Any]:
    if not isinstance(store, PostgresRowStore):
        return {"available": False, "requests": []}
    with store.transaction() as ctx:
        present = repo.available(ctx)
        rows = repo.active(ctx, requested_only=True) if present else []
        return {"available": present, "requests": [
            {"id": row["id"], "member_id": row["member_id"], "device_type": row["device_type"],
             "requested_at": format_instant(row["requested_at"])} for row in rows
        ]}


def complete(store, key: str, method: str, version: str, password: str,
             device_payload: Callable[[dict[str, Any]], dict[str, Any]]) -> tuple[dict[str, Any], bool]:
    if not isinstance(store, PostgresRowStore):
        raise HTTPException(503, UNAVAILABLE)
    generation = parse_instant(version, field="version")
    on_device = method == "device"
    # The read phase holds no row locks while computing the new password hash.
    before = _device_status(store, key) if on_device else _approved_status(store, key)
    if before != generation:
        raise HTTPException(409, STALE)
    password = password.strip()
    if not password:
        raise HTTPException(400, "password is required")
    encoded = hash_password(password)

    with store.transaction() as ctx:
        session = None
        if on_device:
            session = repo.device(ctx, key, lock=True)
            if not session or session["authenticated_at"] != generation or session["member_id"] is None:
                raise HTTPException(409, STALE)
            member_id = session["member_id"]
        else:
            if not repo.available(ctx):
                raise HTTPException(409, STALE)
            rows = repo.active(ctx, device_id=key)
            if not rows or rows[0]["status"] != "approved" or rows[0]["approved_at"] != generation:
                raise HTTPException(409, STALE)
            row = rows[0]
            member_id = row["member_id"]
        member = store.get("members", member_id, ctx=ctx, lock=True)
        if not member:
            raise HTTPException(409, STALE)
        present = repo.available(ctx)
        if present:
            repo.lock_requests(ctx, member_id)
        if session is not None:
            if not _match_device(session, member, key):
                raise HTTPException(409, STALE)
        else:
            _check_access(member)
            # A shared device may have received another member's approval while waiting.
            latest = repo.active(ctx, device_id=key)
            if not latest or latest[0]["id"] != row["id"]:
                raise HTTPException(409, STALE)
            if not repo.advance(ctx, row["id"], generation, approve=False):
                raise HTTPException(409, STALE)
        if store.update_columns("members", member_id, {"password": encoded}, bump_version=False, ctx=ctx) is None:
            raise RuntimeError("Password update failed")
        if present:
            repo.cancel(ctx, member_id)
        payload = device_payload(member)
        if session is not None:
            stamp = format_instant(repo.refresh_device(ctx, session["id"], payload))
            payload.update(authenticated_at=stamp, last_seen_at=stamp)
    return payload, on_device


def _device_status(store: PostgresRowStore, key: str):
    # B can still be finished if a request appears after the B screen was opened.
    with store.transaction() as ctx:
        row = repo.device(ctx, key)
        if row is not None and row["member_id"] is not None:
            member = store.get("members", row["member_id"], ctx=ctx)
            if _match_device(row, member, key):
                return row["authenticated_at"]
        return None


def _approved_status(store: PostgresRowStore, key: str):
    with store.transaction() as ctx:
        rows = repo.active(ctx, device_id=key) if repo.available(ctx) else []
        if rows and rows[0]["status"] == "approved":
            row = rows[0]
            member = store.get("members", row["member_id"], ctx=ctx)
            if member and row["requested_at"] >= parse_instant(member["created_at"]):
                _check_access(member)
                return row["approved_at"]
        return None


def cancel_member(ctx, member_id: int) -> None:
    if ctx is not None and repo.available(ctx):
        repo.lock_requests(ctx, member_id)
        repo.cancel(ctx, member_id)


def confirm_login(get_store: Callable[[], Any], member_id: int, verified: str, password: str) -> None:
    try:
        store = get_store()
        if not isinstance(store, PostgresRowStore):
            return
        with store.transaction() as ctx:
            if not repo.available(ctx):
                return
            member = store.get("members", member_id, ctx=ctx, lock=True)
            current = str(member.get("password") or "") if member else ""
            if current != verified and (is_password_placeholder(current) or not verify_password(password, current)):
                raise HTTPException(401, "Invalid member password")
            repo.lock_requests(ctx, member_id)
            repo.cancel(ctx, member_id)
    except HTTPException as exc:
        if exc.status_code == 401:
            raise
        logger.warning("portal-login password reset %s", type(exc).__name__)
    except Exception as exc:
        logger.warning("portal-login password reset %s", type(exc).__name__)


def setup_password(store: Store, member_id: int, previous: Any, encoded: str) -> dict[str, Any] | None:
    def save(ctx: ItemContext | None) -> dict[str, Any] | None:
        saved = store.update_columns("members", member_id, {"password": encoded},
                                     where={"password": previous}, ctx=ctx)
        if saved is not None:
            cancel_member(ctx, member_id)
        return saved

    return store._run(None, save) if isinstance(store, PostgresRowStore) else save(None)


def approve_or_reset(store: Store, member_id: int, request_id: int | None, requested_at: str | None) -> dict[str, Any]:
    if (request_id is None) != (requested_at is None):
        raise HTTPException(400, "request_id and requested_at must be supplied together")
    version = parse_instant(requested_at, field="requested_at") if requested_at is not None else None

    def reset(ctx: ItemContext | None) -> dict[str, Any]:
        member = store.get("members", member_id, ctx=ctx, lock=True)
        if member is None:
            raise HTTPException(404, "Data not found")
        present = repo.available(ctx) if ctx is not None else False
        if ctx is not None and present:
            repo.lock_requests(ctx, member_id)
        if request_id is not None and version is not None:
            rows = repo.active(ctx, member_id=member_id, requested_only=True) if ctx is not None and present else []
            if not any(row["id"] == request_id and row["requested_at"] == version for row in rows):
                raise HTTPException(409, NEW_REQUEST)
            if ctx is None or not repo.advance(ctx, request_id, version, approve=True):
                raise HTTPException(409, NEW_REQUEST)
            repo.cancel(ctx, member_id, keep=request_id)
            return member
        rows = repo.active(ctx, member_id=member_id) if ctx is not None and present else []
        if rows:
            raise HTTPException(409, NEW_REQUEST if any(row["status"] == "requested" for row in rows) else ALREADY_APPROVED)
        return store.update("members", member_id, lambda current: {**current, "password": ""}, ctx=ctx)

    return store._run(None, reset) if isinstance(store, PostgresRowStore) else reset(None)
