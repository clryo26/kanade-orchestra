"""Opt-in PostgreSQL tests: session writes never rewind a newer login (JST spec R08, N03; T13)."""
from __future__ import annotations

import asyncio
import os
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

psycopg = pytest.importorskip("psycopg")

from src.backend import auth_api  # noqa: E402
from src.backend.auth_api import login_device_payload  # noqa: E402
from src.backend.core.db_schema import PORTAL_DB_TABLES  # noqa: E402
from src.backend.models.schemas import Member  # noqa: E402
from src.backend.repositories import password_reset_repository as reset_repo  # noqa: E402
from src.backend.repositories.db_item_repository import PostgresRowStore  # noqa: E402
from src.backend.routers import members  # noqa: E402
from src.backend.services import member_service, notification_service, password_reset_service as reset  # noqa: E402
from src.backend.services.auth_session_fallback import forget_auth_device, remember_auth_device  # noqa: E402
from src.backend.services.security_service import hash_password, verify_password  # noqa: E402

from src.backend.core import db_runtime, tenant_context  # noqa: E402
from src.backend.core.tenant_context import reset_current_tenant_id, set_current_tenant_id  # noqa: E402
from src.backend.repositories import db_json_repository as repo  # noqa: E402
from src.backend.repositories.db_row_repository import _ORG_COLUMN_CACHE  # noqa: E402
from src.backend.utils.datetime_utils import parse_instant  # noqa: E402

DSN = os.environ.get("PORTAL_TEST_DB_URL", "")
pytestmark = pytest.mark.skipif(not DSN, reason="Set PORTAL_TEST_DB_URL to an isolated PostgreSQL test instance")


@pytest.fixture
def db(monkeypatch):
    monkeypatch.setenv("DB_URL", DSN)
    _ORG_COLUMN_CACHE.clear()
    with psycopg.connect(DSN, autocommit=True) as conn:
        conn.execute('DROP TABLE IF EXISTS "auth_devices" CASCADE')
        db_runtime.ensure_db_schema_compatibility(conn)
    token = set_current_tenant_id("tenant-a")
    try:
        yield
    finally:
        reset_current_tenant_id(token)


def _device(member_id, name, permission="一般"):
    # Same keys as the portal_login payload.
    return {
        "device_id": "browser-1", "device_name": "B", "member_id": member_id, "member_name": name,
        "member_part": "Vn", "permission": permission, "system_access_until": "",
        "is_recording_manager": False, "is_sheet_manager": False, "hidden_user": False, "user_agent": "ua",
    }


def test_login_is_stamped_from_the_db_clock(db):
    saved = repo.record_login(_device(1, "A"))
    assert saved["authenticated_at"].endswith("+09:00") and saved["authenticated_at"] == saved["last_seen_at"]


def test_stale_session_check_cannot_rewind_a_newer_login_for_another_member(db):
    repo.record_login(_device(1, "A"))
    # Member B logs in on the same browser after A's session check read the row.
    newer = repo.record_login(_device(2, "B", "管理者"))
    touched = repo.touch_auth_device("browser-1", 1, {"member_name": "A", "permission": "一般"})
    assert touched is None
    with psycopg.connect(DSN) as conn:
        member_id, name, permission, authenticated_at = conn.execute(
            "SELECT member_id, member_name, permission, authenticated_at FROM auth_devices WHERE device_id='browser-1'"
        ).fetchone()
    assert (member_id, name, permission) == (2, "B", "管理者")
    assert authenticated_at == parse_instant(newer["authenticated_at"])


def test_session_check_updates_only_last_seen_and_member_fields(db):
    login = repo.record_login(_device(1, "A"))
    touched = repo.touch_auth_device("browser-1", 1, {"member_name": "A2", "permission": "管理者", "authenticated_at": login["authenticated_at"], "created_at": "2000-01-01T00:00:00Z"})
    assert touched["member_name"] == "A2" and touched["permission"] == "管理者"
    assert touched["authenticated_at"] == login["authenticated_at"]  # never rewritten (session generation)
    assert parse_instant(touched["last_seen_at"]) >= parse_instant(login["last_seen_at"])


def test_session_check_after_logout_does_not_resurrect_the_row(db):
    repo.record_login(_device(1, "A"))
    repo.delete_auth_device("browser-1")
    assert repo.touch_auth_device("browser-1", 1, {"member_name": "A"}) is None
    with psycopg.connect(DSN) as conn:
        assert conn.execute("SELECT count(*) FROM auth_devices").fetchone()[0] == 0


def test_same_member_relogin_cannot_be_rewound_by_old_check(db):
    older = repo.record_login(_device(1, "A", "一般"))
    newer = repo.record_login(_device(1, "A-new", "管理者"))
    assert older["authenticated_at"] != newer["authenticated_at"]
    assert repo.touch_auth_device("browser-1", 1, older) is None
    with psycopg.connect(DSN) as conn:
        name, permission, authenticated_at = conn.execute(
            "SELECT member_name, permission, authenticated_at FROM auth_devices WHERE device_id='browser-1'"
        ).fetchone()
    assert (name, permission) == ("A-new", "管理者")
    assert authenticated_at == parse_instant(newer["authenticated_at"])


@pytest.fixture
def recovery_db(monkeypatch, request):
    schema = f"password_reset_{uuid4().hex}"
    dsn = psycopg.conninfo.make_conninfo(DSN, options=f"-c search_path={schema}")
    monkeypatch.setenv("DB_URL", dsn)
    for table in PORTAL_DB_TABLES:
        monkeypatch.setitem(_ORG_COLUMN_CACHE, table, True)
    monkeypatch.setattr(notification_service, "configured", lambda: False)
    monkeypatch.setattr(notification_service, "send_push", lambda *_: pytest.fail("Unexpected real push"))
    tenant = set_current_tenant_id("tenant-reset")
    principal = tenant_context.set_portal_principal_context()

    def connect():
        return psycopg.connect(dsn)

    with psycopg.connect(DSN, autocommit=True) as admin:
        identifier = psycopg.sql.Identifier(schema)
        admin.execute(psycopg.sql.SQL("CREATE SCHEMA {}").format(identifier))
        try:
            with connect() as conn:
                db_runtime.ensure_db_schema_compatibility(conn)
                migrations = Path("db/migrations")
                for prefix in ("015", "038", "039"):
                    conn.execute(next(migrations.glob(f"{prefix}_*.sql")).read_text(encoding="utf-8"))
                if getattr(request, "param", True):
                    migration = (migrations / "040_password_reset_requests.sql").read_text(encoding="utf-8")
                    conn.execute(migration)
                    conn.execute(migration)
            store = PostgresRowStore()
            monkeypatch.setattr(member_service, "_store", lambda: store)
            yield store, connect
        finally:
            tenant_context.reset_portal_principal_context(principal)
            reset_current_tenant_id(tenant)
            admin.execute(psycopg.sql.SQL("DROP SCHEMA {} CASCADE").format(identifier))


def _add_member(store, name="A", **fields):
    payload = _member_payload(name, **{"password": hash_password("old"), **fields})
    return store.insert("members", lambda _: payload)


def _member_payload(name="A", **fields):
    return Member.model_validate({
        "name": name, "part": "Vn", "permission": "一般", **fields,
    }).model_dump()


def _submit(store, key="fresh-device", name="A"):
    return reset.request_reset(store, key, name, "Vn", "iPhone")


def _approve(store, row):
    return reset.approve_or_reset(store, row["member_id"], row["id"], row["requested_at"])


def _complete(store, key, method, version):
    return reset.complete(store, key, method, version, " new ", lambda member: login_device_payload(member, key, "", ""))


def _assert_conflict(action):
    with pytest.raises(HTTPException) as exc:
        action()
    assert exc.value.status_code == 409


def _password(store, member):
    return store.get("members", member["id"])["password"]


def _new_records(conn):
    return (
        conn.execute("SELECT to_jsonb(r) FROM portal_screen_updates r ORDER BY to_jsonb(r)::text").fetchall(),
        conn.execute("SELECT to_jsonb(r) FROM portal_row_updates r ORDER BY to_jsonb(r)::text").fetchall(),
    )


def _track_member_introduction(store, member):
    tenant_context.register_portal_principal(tenant_context.PortalPrincipal(
        member["id"], member["created_at"], False,
    ))
    store.update("members", member["id"], lambda current: {**current, "name": "A updated"})


@pytest.fixture
def recovery_client(recovery_db, monkeypatch):
    store, _ = recovery_db
    gateway = SimpleNamespace(
        row_store=lambda: store,
        db_data_enabled=lambda: True,
        db_load_json_data=store.list,
        db_record_login=repo.record_login,
    )
    monkeypatch.setattr(auth_api, "persistence_api", lambda: gateway)
    monkeypatch.setattr(auth_api, "is_hidden_system_admin_login", lambda _: False)
    app = FastAPI()
    app.include_router(auth_api.router)
    app.include_router(members.router)
    app.dependency_overrides[auth_api.get_admin_device_auth] = lambda: {"permission": "管理者"}
    # Each call gets its own ASGI portal, including the two requests racing in separate threads.
    return TestClient(app)


def _login(client, key, password="old", name="A"):
    return client.post("/api/auth/portal-login", json={
        "device_id": key, "name": name, "part": "Vn", "password": password,
    })


@pytest.mark.parametrize("recovery_db", [False, True], indirect=True)
def test_b_http_uses_last_login_and_ignores_supplied_identity(recovery_db, recovery_client):
    store, _ = recovery_db
    first = _add_member(store)
    last = _add_member(store, "B")
    for name in ("A", "B"):
        login = _login(recovery_client, "shared", name=name)
        assert login.status_code == 200 and login.json()["authenticated"]

    status = recovery_client.post("/api/auth/password-reset/status", json={"device_id": "shared"})
    assert status.status_code == 200 and status.headers["cache-control"] == "no-store"
    data = status.json()
    assert (data["state"], data["member_name"], data["member_part"]) == ("device", "B", "Vn")
    response = recovery_client.post("/api/auth/password-reset/complete", json={
        "device_id": "shared", "method": "device", "version": data["version"],
        "password": " new ", "member_id": first["id"], "name": "A",
    })
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json()["authenticated"] is True
    assert response.json()["member_id"] == last["id"]
    assert _password(store, first) == first["password"]
    assert _login(recovery_client, "different", name="B").status_code == 401
    assert _login(recovery_client, "different", "new", name="B").json()["authenticated"] is True


@pytest.mark.parametrize("recovery_db", [False, True], indirect=True)
def test_b_is_atomic_and_keeps_other_devices_and_member_version(recovery_db):
    store, connect = recovery_db
    member = _add_member(store)
    _track_member_introduction(store, member)
    repo.record_login(_device(member["id"], "A"))
    repo.record_login({**_device(member["id"], "A"), "device_id": "other-browser"})
    other = repo.load_auth_device_by_device_id("other-browser")
    previous = reset.status(store, "browser-1")
    assert previous["state"] == "device"
    before = store.get("members", member["id"])
    with connect() as conn:
        changes = _new_records(conn)
    assert all(changes)
    payload, saved = _complete(store, "browser-1", "device", previous["version"])
    assert saved and payload["member_id"] == member["id"]
    assert payload["authenticated_at"] != previous["version"]
    assert verify_password("new", _password(store, member))
    assert not verify_password("old", _password(store, member))
    assert store.get("members", member["id"])["updated_at"] == before["updated_at"]
    assert repo.load_auth_device_by_device_id("other-browser") == other
    with connect() as conn:
        assert _new_records(conn) == changes


@pytest.mark.parametrize("change", ["another-login", "delete", "save-error"])
def test_b_uses_the_original_device_row(recovery_db, recovery_client, monkeypatch, change):
    store, _ = recovery_db
    member = _add_member(store)
    other = _add_member(store, "B")
    repo.record_login(_device(member["id"], "A"))
    version = reset.status(store, "browser-1")["version"]
    if change == "another-login":
        repo.record_login(_device(other["id"], "B"))
    elif change == "delete":
        repo.delete_auth_device("browser-1")
    else:
        _submit(store, "pending-device")

        def fail(*args):
            raise RuntimeError("stamped device update failed")

        monkeypatch.setattr(reset_repo, "refresh_device", fail)
    response = recovery_client.post("/api/auth/password-reset/complete", json={
        "device_id": "browser-1", "method": "device", "version": version, "password": "new",
    })
    assert response.status_code == (503 if change == "save-error" else 409)
    assert response.headers["cache-control"] == "no-store"
    assert _password(store, member) == member["password"]
    assert _password(store, other) == other["password"]
    if change == "delete":
        assert repo.load_auth_device_by_device_id("browser-1") is None
    if change == "save-error":
        assert repo.load_auth_device_by_device_id("browser-1")["authenticated_at"] == version
        assert reset.status(store, "browser-1")["state"] == "device"
        assert reset.status(store, "pending-device")["state"] == "requested"


@pytest.mark.parametrize("condition", [
    "admin", "system", "hidden", "expired", "new-row", "missing", "fallback-only", "fallback-with-row",
])
def test_b_rejects_ineligible_owners(recovery_db, condition):
    store, connect = recovery_db
    fields = {
        "admin": {"permission": "管理者"}, "system": {"permission": "システム管理者"},
        "expired": {"permission": "エキストラ", "system_access_until": "2000-01-01"},
    }.get(condition, {})
    member = _add_member(store, **fields)
    if condition not in {"missing", "fallback-only"}:
        # The recorded permission is deliberately general even for a promoted member.
        repo.record_login({**_device(member["id"], "A"), "hidden_user": condition == "hidden"})
    if condition == "new-row":
        with connect() as conn:
            conn.execute("UPDATE members SET created_at = clock_timestamp() + INTERVAL '1 second' WHERE id = %s",
                         (member["id"],))
    if condition.startswith("fallback"):
        remember_auth_device(_device(member["id"], "A"))
    try:
        assert reset.status(store, "browser-1")["state"] == "none"
    finally:
        forget_auth_device("browser-1")


def test_c_request_approval_completion_and_other_devices(recovery_db, recovery_client):
    store, connect = recovery_db
    member = _add_member(store)
    repo.record_login({**_device(member["id"], "A"), "device_id": "other-browser"})
    other = repo.load_auth_device_by_device_id("other-browser")
    assert _submit(store)["state"] == "requested"
    first = reset.list_requests(store)["requests"][0]
    assert set(first) == {"id", "member_id", "requested_at", "device_type"}
    assert first["device_type"] == "iPhone" and first["requested_at"].endswith("+09:00")
    assert _submit(store)["state"] == "requested"
    assert reset.list_requests(store)["requests"] == [first]
    _submit(store, "second")
    _assert_conflict(lambda: reset.approve_or_reset(store, member["id"], None, None))
    _approve(store, first)
    assert _password(store, member) == member["password"]
    _assert_conflict(lambda: reset.approve_or_reset(store, member["id"], None, None))
    assert reset.list_requests(store)["requests"] == []
    approved = reset.status(store, "fresh-device")
    submitted = recovery_client.post("/api/auth/password-reset/requests", json={
        "device_id": "fresh-device", "name": "A", "part": "Vn",
    })
    assert submitted.status_code == 200
    assert submitted.json() == approved
    assert (approved["state"], approved["member_name"], approved["member_part"]) == ("approved", "A", "Vn")
    _assert_conflict(lambda: _complete(store, "second", "request", approved["version"]))
    _track_member_introduction(store, member)
    before = store.get("members", member["id"])
    with connect() as conn:
        changes = _new_records(conn)
    assert all(changes)
    completed = recovery_client.post("/api/auth/password-reset/complete", json={
        "device_id": "fresh-device", "method": "request", "version": approved["version"], "password": "new",
    })
    assert completed.status_code == 200
    assert completed.headers["cache-control"] == "no-store"
    assert completed.json()["authenticated"] is True
    assert completed.json()["auth_device_fallback"] is False
    assert repo.load_auth_device_by_device_id("fresh-device")["member_id"] == member["id"]
    assert verify_password("new", _password(store, member))
    assert store.get("members", member["id"])["updated_at"] == before["updated_at"]
    assert repo.load_auth_device_by_device_id("other-browser") == other
    with connect() as conn:
        assert _new_records(conn) == changes
        assert conn.execute("SELECT status FROM password_reset_requests ORDER BY id").fetchall() == [
            ("used",), ("cancelled",),
        ]
    _assert_conflict(lambda: _complete(store, "fresh-device", "request", approved["version"]))


def test_c_expiration_and_stale_approval(recovery_db, recovery_client):
    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    first = reset.list_requests(store)["requests"][0]
    with connect() as conn:
        conn.execute("UPDATE members SET created_at = clock_timestamp() - INTERVAL '30 days'")
        conn.execute("UPDATE password_reset_requests SET requested_at = clock_timestamp() - INTERVAL '7 days'")
    assert reset.status(store, "fresh-device")["state"] == "none"
    _submit(store)
    second = reset.list_requests(store)["requests"][0]
    assert second["id"] == first["id"] and second["requested_at"] != first["requested_at"]
    stale = recovery_client.post(f"/api/members/{member['id']}/reset-password", json={
        "request_id": first["id"], "requested_at": first["requested_at"],
    })
    assert stale.status_code == 409
    assert stale.headers["cache-control"] == "no-store"
    assert reset.list_requests(store)["requests"] == [second]
    assert _password(store, member) == member["password"]
    _approve(store, second)
    version = reset.status(store, "fresh-device")["version"]
    with connect() as conn:
        conn.execute("UPDATE password_reset_requests SET approved_at = clock_timestamp() - INTERVAL '3 days'")
    _assert_conflict(lambda: _complete(store, "fresh-device", "request", version))


def test_c_limits_requests_and_skips_unset_password(recovery_db):
    store, _ = recovery_db
    _add_member(store)
    _add_member(store, "B", password="")
    for index in range(5):
        _submit(store, str(index))
    _assert_conflict(lambda: _submit(store, "sixth"))
    assert _submit(store, "0")["state"] == "requested"
    assert _submit(store, "sixth", "B")["needs_password_setup"] is True
    assert len(reset.list_requests(store)["requests"]) == 5


def test_legacy_reset_without_a_body_ignores_expired_requests(recovery_db, recovery_client):
    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    with connect() as conn:
        conn.execute("UPDATE members SET created_at = clock_timestamp() - INTERVAL '30 days'")
        conn.execute("UPDATE password_reset_requests SET requested_at = clock_timestamp() - INTERVAL '8 days'")

    response = recovery_client.post(f"/api/members/{member['id']}/reset-password")

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["password_set"] is False
    assert _password(store, member) == ""


def test_c_request_api_matches_login_errors_and_initial_registration(recovery_db, recovery_client):
    store, _ = recovery_db
    expired = _add_member(store, "Expired", permission="エキストラ", system_access_until="2000-01-01")
    unset = _add_member(store, "Unset", password="")
    for name, expected in (("Missing", 404), (expired["name"], 403)):
        response = recovery_client.post("/api/auth/password-reset/requests", json={
            "device_id": "new-device", "name": name, "part": "Vn",
        })
        login = _login(recovery_client, "new-device", name=name)
        assert response.status_code == login.status_code == expected
        assert response.json() == login.json()
        assert response.headers["cache-control"] == "no-store"
    response = recovery_client.post("/api/auth/password-reset/requests", json={
        "device_id": "new-device", "name": unset["name"], "part": "Vn",
    })
    assert response.status_code == 200
    assert response.json()["needs_password_setup"] is True
    assert reset.list_requests(store)["requests"] == []


def test_status_prioritizes_the_latest_approval_over_requests_and_device_login(recovery_db):
    store, _ = recovery_db
    _add_member(store, "A")
    _add_member(store, "B")
    device_owner = _add_member(store, "C")
    repo.record_login(_device(device_owner["id"], "C"))
    assert reset.status(store, "browser-1")["state"] == "device"
    _submit(store, "browser-1", "A")
    assert reset.status(store, "browser-1") == {"state": "requested", "requests_available": True}
    _approve(store, reset.list_requests(store)["requests"][0])
    _submit(store, "browser-1", "B")
    assert reset.status(store, "browser-1")["member_name"] == "A"
    _approve(store, reset.list_requests(store)["requests"][0])
    assert reset.status(store, "browser-1")["member_name"] == "B"


@pytest.mark.parametrize("first", ["login", "completion", "duplicate"])
def test_c_and_login_serialize_under_member_lock(recovery_db, recovery_client, monkeypatch, first):
    store, _ = recovery_db
    _add_member(store)
    _submit(store)
    _approve(store, reset.list_requests(store)["requests"][0])
    version = reset.status(store, "fresh-device")["version"]
    entered, competing, proceed = Event(), Event(), Event()
    lock = reset_repo.lock_requests
    get = store.get

    def hold_first(ctx, member_id):
        if not entered.is_set():
            entered.set()
            assert proceed.wait(8)
        return lock(ctx, member_id)

    def signal_second(name, item_id, *, ctx=None, lock=False):
        if lock and entered.is_set():
            competing.set()
        return get(name, item_id, ctx=ctx, lock=lock)

    monkeypatch.setattr(reset_repo, "lock_requests", hold_first)
    monkeypatch.setattr(store, "get", signal_second)

    def complete():
        return recovery_client.post("/api/auth/password-reset/complete", json={
            "device_id": "fresh-device", "method": "request", "version": version, "password": "new",
        })

    def login():
        return _login(recovery_client, "other-device")

    first_call = login if first == "login" else complete
    second_call = login if first == "completion" else complete
    with ThreadPoolExecutor(max_workers=2) as pool:
        winner = pool.submit(copy_context().run, first_call)
        try:
            assert entered.wait(8)
            loser = pool.submit(copy_context().run, second_call)
            assert competing.wait(8)
        finally:
            proceed.set()
        won = winner.result(timeout=8)
        lost = loser.result(timeout=8)
    assert won.status_code == 200 and won.json()["authenticated"] is True
    assert lost.status_code == (401 if first == "completion" else 409)


@pytest.mark.parametrize("action", ["same-password", "new-password", "delete"])
def test_member_edits_invalidate_only_on_change_or_delete(recovery_db, monkeypatch, action):
    store, _ = recovery_db
    member = _add_member(store)
    _submit(store)
    _approve(store, reset.list_requests(store)["requests"][0])
    _submit(store, "other-device")
    if action == "delete":
        from src.backend.services import tuner_service

        monkeypatch.setattr(member_service, "requires_file_operation_for_delete", lambda *_: False)
        monkeypatch.setattr(tuner_service, "revoke_member", lambda _: None)
        asyncio.run(member_service.delete_member(member["id"]))
    else:
        fields = {"password": "changed"} if action == "new-password" else {"comment": "updated profile"}
        payload = _member_payload(**fields)
        if action == "same-password":
            payload.pop("password")
        asyncio.run(member_service.update_member(member["id"], payload))
    expected = action == "same-password"
    assert (reset.status(store, "fresh-device")["state"] == "approved") is expected
    assert bool(reset.list_requests(store)["requests"]) is expected


@pytest.mark.parametrize("recovery_db", [False], indirect=True)
def test_before_migration_c_is_unavailable_and_member_operations_still_work(
    recovery_db, recovery_client, monkeypatch,
):
    store, _ = recovery_db
    member = _add_member(store)
    repo.record_login(_device(member["id"], "A"))
    assert reset.status(store, "browser-1")["requests_available"] is False
    assert reset.list_requests(store) == {"available": False, "requests": []}
    with pytest.raises(HTTPException) as exc:
        _submit(store)
    assert exc.value.detail == reset.UNAVAILABLE
    assert _login(recovery_client, "browser-1").json()["authenticated"] is True
    asyncio.run(member_service.update_member(member["id"], _member_payload()))
    reset.approve_or_reset(store, member["id"], None, None)
    assert _password(store, member) == ""
    status = reset.status(store, "browser-1")
    assert status["state"] == "device"
    _complete(store, "browser-1", "device", status["version"])
    assert _login(recovery_client, "other-browser", "new").json()["authenticated"] is True
    from src.backend.services import tuner_service

    monkeypatch.setattr(member_service, "requires_file_operation_for_delete", lambda *_: False)
    monkeypatch.setattr(tuner_service, "revoke_member", lambda _: None)
    asyncio.run(member_service.delete_member(member["id"]))
    assert store.get("members", member["id"]) is None


def test_login_continues_if_request_cancellation_fails(recovery_db, recovery_client, monkeypatch, caplog):
    store, _ = recovery_db
    member = _add_member(store)
    _submit(store)

    def fail(*args):
        raise RuntimeError("hidden database detail")

    monkeypatch.setattr(reset_repo, "cancel", fail)
    response = _login(recovery_client, "browser-1")
    assert response.status_code == 200
    assert response.json()["authenticated"] is True
    assert repo.load_auth_device_by_device_id("browser-1")["member_id"] == member["id"]
    assert reset.list_requests(store)["requests"]
    assert "RuntimeError" in caplog.text and "hidden database detail" not in caplog.text


def test_notification_cooldown_and_org_limit(recovery_db, monkeypatch):
    store, connect = recovery_db
    monkeypatch.setattr(notification_service, "configured", lambda: True)
    scans = []
    monkeypatch.setattr(notification_service, "schedule_retry_scan", lambda: scans.append(True))
    for index in range(21):
        _add_member(store, str(index))
        _submit(store, "fresh-device", str(index))
        if index == 0:
            _submit(store, "second", "0")
            with connect() as conn:
                assert conn.execute("SELECT count(*) FROM notification_events").fetchone() == (1,)
    with connect() as conn:
        assert conn.execute("SELECT count(*) FROM notification_events").fetchone() == (20,)
        conn.execute("UPDATE notification_events SET created_at = clock_timestamp() - INTERVAL '1 hour'")
    assert len(scans) == 20 and len(reset.list_requests(store)["requests"]) == 22
    _submit(store, "third", "0")
    assert len(scans) == 21


def test_notification_allows_a_new_event_for_reapplication_after_thirty_minutes(recovery_db, monkeypatch):
    store, connect = recovery_db
    _add_member(store)
    monkeypatch.setattr(notification_service, "configured", lambda: True)
    scans = []
    monkeypatch.setattr(notification_service, "schedule_retry_scan", lambda: scans.append(True))
    _submit(store)
    first, = reset.list_requests(store)["requests"]
    assert _submit(store)["state"] == "requested"
    with connect() as conn:
        assert conn.execute("SELECT count(*) FROM notification_events").fetchone() == (1,)
        conn.execute("UPDATE notification_events SET created_at = clock_timestamp() - INTERVAL '31 minutes'")
        conn.execute("UPDATE password_reset_requests SET status = 'cancelled'")
    _submit(store)
    second, = reset.list_requests(store)["requests"]
    assert first["id"] == second["id"]
    assert first["requested_at"] != second["requested_at"]
    with connect() as conn:
        assert conn.execute("SELECT count(*) FROM notification_events").fetchone() == (2,)
    assert len(scans) == 2


def test_c_http_approval_keeps_old_password_and_login_cancels_pending_and_approved(
    recovery_db, recovery_client,
):
    store, connect = recovery_db
    member = _add_member(store)
    requests = "/api/auth/password-reset/requests"
    submit = recovery_client.post(requests, json={"device_id": "new-device", "name": "A", "part": "Vn"})
    assert submit.status_code == 200 and submit.headers["cache-control"] == "no-store"
    assert submit.json()["state"] == "requested"
    listing = recovery_client.get(requests)
    assert listing.status_code == 200 and listing.headers["cache-control"] == "no-store"
    row, = listing.json()["requests"]
    assert set(row) == {"id", "member_id", "requested_at", "device_type"}
    approval = recovery_client.post(f"/api/members/{member['id']}/reset-password", json={
        "request_id": row["id"], "requested_at": row["requested_at"],
    })
    assert approval.status_code == 200 and approval.headers["cache-control"] == "no-store"
    assert _password(store, member) == member["password"]
    _submit(store, "not-yet-approved")
    assert _login(recovery_client, "different").json()["authenticated"] is True
    with connect() as conn:
        assert conn.execute("SELECT status FROM password_reset_requests ORDER BY id").fetchall() == [
            ("cancelled",), ("cancelled",),
        ]


@pytest.mark.parametrize("mutation", ["another-login", "delete"])
@pytest.mark.parametrize("b_first", [True, False])
def test_b_and_device_change_serialize_on_same_row(recovery_db, monkeypatch, mutation, b_first):
    store, connect = recovery_db
    member = _add_member(store)
    other = _add_member(store, "B")
    repo.record_login(_device(member["id"], "A"))
    version = reset.status(store, "browser-1")["version"]
    locked, competing, proceed = Event(), Event(), Event()
    read_device = reset_repo.device

    def change_device():
        with connect() as conn:
            if b_first:
                competing.set()
            conn.execute("SELECT id FROM auth_devices WHERE device_id = 'browser-1' FOR UPDATE")
            if not b_first:
                locked.set()
                assert proceed.wait(4)
            if mutation == "delete":
                conn.execute("DELETE FROM auth_devices WHERE device_id = 'browser-1'")
            else:
                conn.execute(
                    "UPDATE auth_devices SET member_id = %s, member_name = 'B', authenticated_at = clock_timestamp() "
                    "WHERE device_id = 'browser-1'", (other["id"],),
                )

    def read(ctx, key, *, lock=False):
        if lock and not b_first:
            competing.set()
        result = read_device(ctx, key, lock=lock)
        if lock and b_first:
            locked.set()
            assert proceed.wait(4)
        return result

    monkeypatch.setattr(reset_repo, "device", read)

    def complete_b():
        return _complete(store, "browser-1", "device", version)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(copy_context().run, complete_b if b_first else change_device)
        try:
            assert locked.wait(4)
            second = pool.submit(copy_context().run, change_device if b_first else complete_b)
            assert competing.wait(4)
        finally:
            proceed.set()
        first.result(timeout=8)
        if b_first:
            second.result(timeout=8)
        else:
            _assert_conflict(lambda: second.result(timeout=8))
    assert _password(store, other) == other["password"]
    assert verify_password("new" if b_first else "old", _password(store, member))
    final_device = repo.load_auth_device_by_device_id("browser-1")
    if mutation == "delete":
        assert final_device is None
    else:
        assert final_device["member_id"] == other["id"]


def test_notification_failure_preserves_committed_request(recovery_db, monkeypatch, caplog):
    store, _ = recovery_db
    _add_member(store)
    monkeypatch.setattr(notification_service, "configured", lambda: True)

    def failed_notification(*args, **kwargs):
        raise RuntimeError("hidden notification detail")

    monkeypatch.setattr(notification_service, "emit", failed_notification)
    assert _submit(store)["state"] == "requested"
    assert len(reset.list_requests(store)["requests"]) == 1
    assert "RuntimeError" in caplog.text and "hidden notification detail" not in caplog.text


def test_recreated_member_cannot_use_old_approval(recovery_db):
    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    _approve(store, reset.list_requests(store)["requests"][0])
    version = reset.status(store, "fresh-device")["version"]
    with connect() as conn:
        conn.execute("DELETE FROM members WHERE id = %s", (member["id"],))
    replacement = _add_member(store)
    assert replacement["id"] == member["id"]
    assert reset.status(store, "fresh-device")["state"] == "none"
    _assert_conflict(lambda: _complete(store, "fresh-device", "request", version))


def test_c_fallback_login_keeps_used_approval_and_new_password(recovery_db, recovery_client, monkeypatch):
    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    _approve(store, reset.list_requests(store)["requests"][0])
    version = reset.status(store, "fresh-device")["version"]

    def fail(*args, **kwargs):
        raise RuntimeError("device storage unavailable")

    try:
        with monkeypatch.context() as patch:
            patch.setattr(auth_api, "save_auth_device", fail)
            payload = {"device_id": "fresh-device", "method": "request", "version": version, "password": "new"}
            response = recovery_client.post("/api/auth/password-reset/complete", json=payload)
            assert response.status_code == 200
            assert response.json()["authenticated"] is True
            assert response.json()["auth_device_fallback"] is True
            assert response.json()["member_id"] == member["id"]
            assert recovery_client.post("/api/auth/password-reset/complete", json=payload).status_code == 409
        assert verify_password("new", _password(store, member))
        with connect() as conn:
            assert conn.execute("SELECT status FROM password_reset_requests").fetchone() == ("used",)
    finally:
        forget_auth_device("fresh-device")
    assert _login(recovery_client, "fresh-device").status_code == 401
    assert _login(recovery_client, "fresh-device", "new").json()["authenticated"] is True


@pytest.mark.parametrize("action", ["update", "delete"])
def test_photo_operation_transaction_invalidates_requests(recovery_db, monkeypatch, action):
    from src.backend.services import tuner_service

    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    _approve(store, reset.list_requests(store)["requests"][0])
    _submit(store, "other-device")

    async def run_in_transaction(operation, device, key):
        with store.transaction() as ctx:
            tx = SimpleNamespace(ctx=ctx)
            operation.validate(tx)
            return operation.apply(tx, SimpleNamespace(retire_reference=lambda *_: None))

    monkeypatch.setattr(member_service.file_assets, "run", run_in_transaction)
    if action == "update":
        asyncio.run(member_service.update_member(
            member["id"], _member_payload(password="change", photo_url=""), idempotency_key="fixture",
        ))
    else:
        monkeypatch.setattr(tuner_service, "revoke_member", lambda _: None)
        asyncio.run(member_service.delete_member(member["id"], idempotency_key="fixture"))
    with connect() as conn:
        assert conn.execute("SELECT DISTINCT status FROM password_reset_requests").fetchall() == [("cancelled",)]


def test_initial_setup_cancels_requests_in_same_transaction(recovery_db):
    store, connect = recovery_db
    member = _add_member(store)
    _submit(store)
    with connect() as conn:
        conn.execute("UPDATE members SET password = '' WHERE id = %s", (member["id"],))
    assert reset.setup_password(store, member["id"], "", hash_password("new"))
    assert verify_password("new", _password(store, member))
    assert not reset.list_requests(store)["requests"]
