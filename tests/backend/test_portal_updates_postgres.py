"""Use only a disposable schema in the explicitly configured test database."""
from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI, UploadFile
from fastapi.testclient import TestClient

from src.backend.core import compat_gateway, db_runtime, tenant_context as context
from src.backend.core.db_schema import PORTAL_DB_TABLES
from src.backend.core.middleware import configure_middlewares
from src.backend.repositories import bowing_repository, db_item_repository, db_json_repository
from src.backend.repositories import portal_update_repository as repo
from src.backend.repositories import sheet_repository
from src.backend.repositories.db_row_repository import _ORG_COLUMN_CACHE
from src.backend.routers.portal_updates import router
from src.backend.services import auth_service, portal_update_service as service
from src.backend.services import recording_asset_service, sheet_library_service

psycopg = pytest.importorskip("psycopg")
DSN = os.environ.get("PORTAL_TEST_DB_URL")
pytestmark = pytest.mark.skipif(not DSN, reason="Requires PORTAL_TEST_DB_URL")
MIGRATIONS = (
    Path("db/migrations/038_portal_screen_updates.sql"),
    Path("db/migrations/039_portal_row_updates.sql"),
)


@pytest.fixture
def connect(monkeypatch):
    schema = f"portal_updates_{uuid4().hex}"
    dsn = psycopg.conninfo.make_conninfo(DSN, options=f"-c search_path={schema}")
    monkeypatch.setenv("DB_URL", dsn)
    for table in PORTAL_DB_TABLES:
        monkeypatch.setitem(_ORG_COLUMN_CACHE, table, True)
    monkeypatch.setattr(auth_service, "db_data_enabled", lambda: True)
    monkeypatch.setattr(service, "db_data_enabled", lambda: True)
    monkeypatch.setenv("DATA_BACKEND", "db")
    monkeypatch.setenv("LOCAL_JSON_FALLBACK_ENABLED", "false")
    tenant = context.set_current_tenant_id("a")
    principal = context.set_portal_principal_context()
    with psycopg.connect(DSN, autocommit=True) as admin:
        identifier = psycopg.sql.Identifier(schema)
        admin.execute(psycopg.sql.SQL("CREATE SCHEMA {}").format(identifier))
        try:
            def connection():
                return psycopg.connect(dsn)

            with connection() as conn:
                db_runtime.ensure_db_schema_compatibility(conn)
                for _ in range(2):
                    for migration in MIGRATIONS:
                        conn.execute(migration.read_text(encoding="utf8"))
                conn.execute("INSERT INTO performances (id, organization_id, date) VALUES "
                             "(1,'a',(clock_timestamp() AT TIME ZONE 'Asia/Tokyo')::date),"
                             "(2,'a','2000-01-01'),(3,'a',NULL)")
                # Minimal operation ledgers for the real finish methods.
                for table in ("sheet_operations", "bowing_operations"):
                    conn.execute(psycopg.sql.SQL("""
                        CREATE TABLE {} (organization_id text, actor_key text, operation_id text,
                        attempt_id text, state text, result_status int, result_body jsonb, updated_at timestamptz)
                    """).format(psycopg.sql.Identifier(table)))
            yield connection
        finally:
            context.reset_portal_principal_context(principal)
            context.reset_current_tenant_id(tenant)
            admin.execute(psycopg.sql.SQL("DROP SCHEMA {} CASCADE").format(identifier))


def actor(member_id, created="2026-01-01T00:00:00Z"):
    context.register_portal_principal(context.PortalPrincipal(member_id, created, False))
    return repo.principal_key()


def latest(connect):
    with connect() as conn:
        return dict(conn.execute("SELECT screen_key, MAX(updated_at) FROM portal_screen_updates GROUP BY screen_key").fetchall())


def keys():
    return {row["key"] for row in service.list_new_screens({})["screens"]}


def test_six_row_saves_and_exclusions(connect):
    actor(1)
    store = db_item_repository.PostgresRowStore()
    payloads = {
        "schedules": {"date": None, "notes": "T", "is_conductor_training": False, "is_main_performance": False},
        "practice_instructions": {"performance_id": 1, "piece": "P"},
        "performance_day_infos": {"performance_id": 1, "timeline_rows": [{"content": "A"}, {"content": "B"}]},
        "members": {
            "name": "Member", "permission": "一般", "photo_url": "photo",
            "is_founder": False, "is_recording_manager": False, "is_sheet_manager": False,
        },
        "events": {"title": "E"},
        "date_adjustments": {"title": "D", "candidates": [
            {"candidate_key": "a", "date": "2099-01-01"}, {"candidate_key": "b", "date": "2099-01-02"},
        ]},
    }
    saved = {}
    for name, payload in payloads.items():
        actor(1)
        saved[name] = store.insert(name, lambda _: payload)
        actor(2)
        assert keys() == {repo.ROW_SCREENS[collection] for collection in saved}
    actor(1)
    stamps = latest(connect)
    assert set(stamps) == set(repo.ROW_SCREENS.values())
    assert row_stamps(connect) == {
        (collection, str(row["id"])): stamps[repo.ROW_SCREENS[collection]]
        for collection, row in saved.items()
    }
    for name, field in (("schedules", "notes"), ("practice_instructions", "practice_notes"), ("events", "title")):
        store.update(name, saved[name]["id"], lambda row: {**row, field: "Changed"})
        revised = latest(connect)
        screen = repo.ROW_SCREENS[name]
        assert {key for key in revised if revised[key] != stamps[key]} == {screen}
        assert revised[screen] > stamps[screen]
        assert row_stamps(connect)[(name, str(saved[name]["id"]))] == revised[screen]
        stamps = revised
    before_exclusions = row_stamps(connect)
    for name, row in saved.items():
        store.update(name, row["id"], dict)
    store.insert("members", lambda _: {**payloads["members"], "permission": "エキストラ"})
    store.insert("schedules", lambda _: {**payloads["schedules"], "date": "2000-01-01"})
    store.update("members", saved["members"]["id"], lambda row: {**row, "photo_url": ""})
    store.update("date_adjustments", saved["date_adjustments"]["id"], lambda row: {**row, "candidates": row["candidates"][1:]})
    store.update("performance_day_infos", saved["performance_day_infos"]["id"], lambda row: {
        **row, "timeline_rows": row["timeline_rows"][1:],
    })
    for name in ("practice_instructions", "performance_day_infos"):
        for performance_id in (None, 2, 3):
            store.insert(name, lambda _, p=performance_id: {"performance_id": p})
    store.update("performances", 3, lambda row: {**row, "date": "2099-01-03"})
    store.delete("events", saved["events"]["id"], lambda _: None)
    for name, (payload, field) in {
        "absences": ({"schedule_id": saved["schedules"]["id"], "member_id": 1, "status": "present"}, "note"),
        "event_responses": ({"event_id": saved["events"]["id"], "member_id": 1, "status": "present"}, "note"),
        "date_adjustment_responses": ({
            "adjustment_id": saved["date_adjustments"]["id"], "candidate_key": "b", "member_id": 1, "status": "yes",
        }, "note"),
        "piece_infos": ({"performance_id": 1, "piece": "P"}, "description"),
    }.items():
        row = store.insert(name, lambda _: payload)
        updated = store.update(name, row["id"], lambda current: {**current, field: "Updated"})
        assert updated[field] == "Updated"
    assert latest(connect) == stamps
    assert row_stamps(connect) == before_exclusions

    actor(2)
    assert keys() == set(repo.ROW_SCREENS.values())  # A viewer with no saved opens.
    store.update("members", saved["members"]["id"], lambda row: {**row, "photo_url": "restored"})
    changes = {
        "members": {"photo_url": "", "comment": "New introduction"},
        "date_adjustments": {"title": "", "candidates": []},
        "performance_day_infos": {"timeline_rows": [], "assignments": "New assignment"},
    }
    for name, fields in changes.items():
        actor(3)
        store.update(name, saved[name]["id"], lambda row: {**row, **fields})
        screen = repo.ROW_SCREENS[name]
        revised = latest(connect)[screen]
        assert revised > stamps[screen]
        assert row_stamps(connect)[(name, str(saved[name]["id"]))] == revised


def test_recording_registration_replacement_replay_and_removal(connect, monkeypatch):
    actor(1)
    monkeypatch.setattr(compat_gateway, "mutate_json_data", db_json_repository.mutate_collection_locked)

    def unexpected_json_access(*_):
        pytest.fail("Recording save must use the locked PostgreSQL path")

    def save_json(*args):
        unexpected_json_access(*args)

    save_json.supports_locked_mutation = True
    storage = {"load_json_data": unexpected_json_access, "save_json_data": save_json}
    clock = datetime(2026, 8, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr(recording_asset_service, "utc_now", lambda: clock)

    original_object = {"object_name": "rehearsal.mp3", "source": "google_cloud_storage",
                       "size": 10, "modified_at": "2026-08-01T00:00:00Z"}
    recording_asset_service.remember_drive_file(original_object, **storage)
    original = latest(connect)
    assert set(original) == {"member-recording"}
    assert row_stamps(connect) == {("drive_files", "rehearsal.mp3"): original["member-recording"]}

    recording_asset_service.remember_drive_file(original_object, **storage)
    assert latest(connect) == original
    assert row_stamps(connect) == {("drive_files", "rehearsal.mp3"): original["member-recording"]}

    clock += timedelta(hours=2)
    replacement = {**original_object, "modified_at": "2026-08-01T02:00:00Z"}
    recording_asset_service.remember_drive_file(replacement, **storage)
    updated = latest(connect)
    assert updated["member-recording"] > original["member-recording"]
    actor(2)
    assert [(row["screen"], row["id"]) for row in service.list_new_screens({})["rows"]] == [
        ("member-recording", "rehearsal.mp3"),
    ]
    actor(1)
    recording_asset_service.remember_drive_file(replacement, **storage)
    recording_asset_service.forget_drive_file("rehearsal.mp3", **storage)
    assert latest(connect) == updated
    assert row_stamps(connect) == {("drive_files", "rehearsal.mp3"): updated["member-recording"]}
    actor(2)
    assert service.list_new_screens({})["rows"] == []
    with connect() as conn:
        assert conn.execute("SELECT count(*) FROM drive_files").fetchone() == (0,)


def test_sheet_and_bowing_finish_paths(connect):
    actor(1)
    for module, table, screen in [
        (sheet_repository, "sheet_operations", "member-sheet"),
        (bowing_repository, "bowing_operations", "member-part-info"),
    ]:
        def finish(kind, status=200, **options):
            operation = uuid4().hex
            with connect() as conn, conn.cursor() as cur:
                cur.execute(psycopg.sql.SQL("INSERT INTO {} VALUES ('a','actor',%s,'attempt','processing')").format(
                    psycopg.sql.Identifier(table)), (operation,))
                module.finish(cur, {"actor_key": "actor", "operation_id": operation,
                                    "attempt_id": "attempt", "kind": kind}, status, {}, **options)

        finish("upload", **({"row_ids": [3, 5]} if module is sheet_repository else {}))
        registered = latest(connect)[screen]
        finish("delete")
        finish("upload", 409)
        if module is sheet_repository:
            finish("part", content_changed=False)
        assert latest(connect)[screen] == registered
        finish("part" if module is sheet_repository else "replace")
        assert latest(connect)[screen] > registered
    assert set(row_stamps(connect)) == {("sheet_library", "3"), ("sheet_library", "5")}


def test_reads_identity_scope_and_delayed_open(connect):
    first = actor(1)
    store = db_item_repository.PostgresRowStore()
    event = store.insert("events", lambda _: {"title": "first"})
    assert keys() == set()
    assert service.list_new_screens({})["rows"] == []
    second = actor(2)
    store.update("events", event["id"], lambda row: {**row, "title": "second"})
    assert keys() == {"member-event"}
    opened = datetime.now(timezone.utc)
    actor(1)
    with connect() as conn:
        conn.execute("UPDATE portal_screen_updates SET updated_at = %s WHERE actor_key = %s",
                     (opened + timedelta(seconds=1), first))
        conn.execute("UPDATE portal_row_updates SET updated_at = %s WHERE actor_key = %s",
                     (opened + timedelta(seconds=1), first))
    actor(2)
    assert service.mark_opened("member-event", opened, {})
    assert keys() == {"member-event"}  # The update came after the open.
    assert [row["id"] for row in service.list_new_screens({})["rows"]] == [str(event["id"])]
    with connect() as conn:
        conn.execute("UPDATE portal_screen_updates SET updated_at = %s WHERE actor_key = %s",
                     (opened - timedelta(seconds=1), first))
        conn.execute("UPDATE portal_row_updates SET updated_at = %s WHERE actor_key = %s",
                     (opened - timedelta(seconds=1), first))
    actor(2)  # Same identity on a second device.
    assert keys() == set()
    assert service.list_new_screens({})["rows"] == []
    assert service.mark_opened("member-event", opened - timedelta(days=1), {})
    assert keys() == set()
    assert service.mark_opened("member-event", opened + timedelta(days=1), {})
    with connect() as conn:
        stamp, now = conn.execute(
            "SELECT last_opened_at, clock_timestamp() FROM portal_screen_views WHERE principal_key=%s", (second,),
        ).fetchone()
        assert opened <= stamp <= now

    actor(2, "2026-02-01T00:00:00Z")
    assert keys() == {"member-event"}
    tenant = context.set_current_tenant_id("b")
    try:
        assert keys() == set()
    finally:
        context.reset_current_tenant_id(tenant)
    with connect() as conn:
        conn.execute("UPDATE portal_screen_updates SET updated_at=clock_timestamp()-interval '168 hours'+interval '1 minute'")
        conn.execute("UPDATE portal_row_updates SET updated_at=clock_timestamp()-interval '168 hours'+interval '1 minute'")
    assert keys() == {"member-event"}
    assert [row["id"] for row in service.list_new_screens({})["rows"]] == [str(event["id"])]
    with connect() as conn:
        conn.execute("UPDATE portal_screen_updates SET updated_at=clock_timestamp()-interval '168 hours'")
        conn.execute("UPDATE portal_row_updates SET updated_at=clock_timestamp()-interval '168 hours'")
    assert keys() == set()
    assert service.list_new_screens({})["rows"] == []


def test_duplicate_device_lookup_uses_selected_member_creation(connect):
    with connect() as conn:
        conn.execute("INSERT INTO members (id,organization_id,permission,created_at) VALUES "
                     "(1,'a','一般','2026-01-01T00:00:00Z'),(2,'a','一般','2026-02-01T00:00:00Z')")
        conn.execute("INSERT INTO auth_devices (id,organization_id,device_id,member_id) VALUES "
                     "(2,'a','same',2),(1,'a','same',1),(3,'a','another',1)")
    store = db_item_repository.PostgresRowStore()
    for device in ("same", "another"):
        selected = auth_service._device_auth_record(device)
        assert selected["member_id"] == 1
        assert repo.principal_key() == "member:1:2026-01-01T00:00:00.000000+00:00"
    store.insert("events", lambda _: {"title": "Saved by the original member"})
    auth_service._device_auth_record("same")
    assert keys() == set()
    with connect() as conn:
        conn.execute("UPDATE members SET created_at='2026-03-01T00:00:00Z' WHERE id=1")
    auth_service._device_auth_record("same")
    assert keys() == {"member-event"}


def test_savepoints_restore_limits_and_business_rollback(connect):
    actor(1)
    store = db_item_repository.PostgresRowStore()

    def limits(ctx):
        ctx.cur.execute("SELECT current_setting('lock_timeout'), current_setting('statement_timeout')")
        return ctx.cur.fetchone()

    with store.transaction() as ctx:
        expected = limits(ctx)
        row = store.insert("events", lambda _: {"title": "original"}, ctx=ctx)
        assert limits(ctx) == expected
    original = latest(connect)
    original_rows = row_stamps(connect)
    with connect() as lock:
        lock.execute("SELECT * FROM portal_screen_updates FOR UPDATE")
        with store.transaction() as ctx:
            assert store.update("events", row["id"], lambda r: {**r, "title": "locked"}, ctx=ctx)["title"] == "locked"
            assert limits(ctx) == expected

    assert store.get("events", row["id"])["title"] == "locked"
    recorded = latest(connect)
    assert recorded == original
    assert row_stamps(connect) == original_rows
    with pytest.raises(RuntimeError), store.transaction() as ctx:
        store.update("events", row["id"], lambda r: {**r, "title": "rolled back"}, ctx=ctx)
        raise RuntimeError("abort business transaction")
    assert latest(connect) == recorded
    assert row_stamps(connect) == original_rows
    assert store.get("events", row["id"])["title"] == "locked"
    with store.transaction() as ctx:
        ctx.cur.execute("ALTER TABLE performances RENAME TO unavailable_performances")
        instruction = store.insert("practice_instructions", lambda _: {"performance_id": 1}, ctx=ctx)
        assert limits(ctx) == expected
    assert store.get("practice_instructions", instruction["id"])["performance_id"] == 1
    assert latest(connect) == recorded
    with store.transaction() as ctx:
        ctx.cur.execute("DROP TABLE portal_screen_updates")
        store.update("events", row["id"], lambda r: {**r, "title": "migration absent"}, ctx=ctx)
        assert limits(ctx) == expected
    assert store.get("events", row["id"])["title"] == "migration absent"
    assert service.list_new_screens({}) == {"server_time": None, "screens": [], "rows": []}


def test_retried_receipt_is_shared_by_authenticated_devices_only(connect, monkeypatch):
    with connect() as conn:
        conn.execute(
            """INSERT INTO members (id,organization_id,created_at) VALUES
               (1,'a','2026-01-01T00:00:00Z'), (2,'a','2026-01-01T00:00:00Z'),
               (3,'a','2026-01-01T00:00:00Z'), (4,'b','2026-01-01T00:00:00Z');
               INSERT INTO auth_devices (organization_id,device_id,member_id) VALUES
               ('a','phone',2), ('a','desktop',2), ('a','other',3), ('b','phone',4)"""
        )
    actor(1)
    event = db_item_repository.PostgresRowStore().insert("events", lambda _: {"title": "New event"})
    app = FastAPI()
    configure_middlewares(app, environ={})
    app.include_router(router)
    endpoint = "/api/portal-updates"

    def headers(device, organization="a"):
        return {"X-Organization-Id": organization, "X-Device-Id": device}

    with TestClient(app) as client:
        phone = client.get(endpoint, headers=headers("phone"))
        assert phone.status_code == 200
        assert [item["key"] for item in phone.json()["screens"]] == ["member-event"]
        assert [(row["screen"], row["id"]) for row in phone.json()["rows"]] == [
            ("member-event", str(event["id"])),
        ]
        assert client.get(endpoint, headers=headers("desktop")).json()["screens"] == phone.json()["screens"]
        body = {"opened_at": phone.json()["server_time"]}
        open_url = endpoint + "/member-event/open"

        def unavailable(*_):
            raise RuntimeError("temporary database failure")

        with monkeypatch.context() as patch:
            patch.setattr(repo, "save_opened", unavailable)
            assert client.post(open_url, headers=headers("phone"), json=body).json() == {"recorded": False}
        assert client.get(endpoint, headers=headers("desktop")).json()["screens"] == phone.json()["screens"]
        response = client.post(open_url, headers=headers("phone"), json=body)
        assert response.status_code == 200
        assert response.json() == {"recorded": True}
        assert client.get(endpoint, headers=headers("desktop")).json()["screens"] == []
        assert client.get(endpoint, headers=headers("desktop")).json()["rows"] == []
        assert client.get(endpoint, headers=headers("other")).json()["screens"] == phone.json()["screens"]
        assert client.get(endpoint, headers=headers("phone", "b")).json()["screens"] == []

        # Reusing a member number gives the same device a new principal.
        with connect() as conn:
            conn.execute("UPDATE members SET created_at='2026-02-01T00:00:00Z' WHERE id=2")
        assert client.get(endpoint, headers=headers("desktop")).json()["screens"] == phone.json()["screens"]


def test_sheet_service_distinguishes_same_part_and_conflict_from_change(connect):
    with connect() as conn:
        conn.execute("DROP TABLE sheet_operations")
        conn.execute(Path("db/migrations/020_sheet_library_reliability.sql").read_text(encoding="utf8"))
        conn.execute("INSERT INTO members (id,organization_id) VALUES (1,'a')")
        sheet_id, = conn.execute(
            "INSERT INTO sheet_library (organization_id, name, part) VALUES ('a','score.pdf','Violin') RETURNING id"
        ).fetchone()
    actor(1)

    def save(part, revision):
        return sheet_library_service.set_parts(
            {"part": part, "items": [{"id": sheet_id, "expected_revision": revision}]},
            {"member_id": 1}, str(uuid4()), kind="part",
        )

    status, body = save("Violin", 1)
    assert status == 200
    assert latest(connect) == {}
    revision = body["files"][0]["revision"]
    status, body = save("Viola", revision)
    assert status == 200
    assert body["files"][0]["part"] == "Viola"
    recorded = latest(connect)
    assert set(recorded) == {"member-sheet"}
    assert save("Cello", revision)[0] == 409
    assert latest(connect) == recorded


def row_stamps(connect):
    with connect() as conn:
        return {
            (name, row_id): stamp
            for name, row_id, stamp in conn.execute(
                "SELECT collection_name, row_id, MAX(updated_at) FROM portal_row_updates GROUP BY 1, 2"
            )
        }


def test_row_visibility_and_view_boundary(connect):
    store = db_item_repository.PostgresRowStore()
    actor(1)
    removed = store.insert("events", lambda _: {"title": "Deleted"})
    event = store.insert("events", lambda _: {"title": "Visible"})
    adjustment = store.insert("date_adjustments", lambda _: {"title": "Dates"})
    member = store.insert("members", lambda _: {
        "name": "Member",
        "permission": "一般",
        "is_founder": False,
        "is_recording_manager": False,
        "is_sheet_manager": False,
    })
    with connect() as conn:
        conn.execute("INSERT INTO events (id, organization_id, title) VALUES (100, 'a', 'Untracked')")
    store.delete("events", removed["id"], lambda _: None)
    store.update("members", member["id"], lambda row: {**row, "permission": "エキストラ"})
    stamp = row_stamps(connect)[("events", str(event["id"]))]
    tenant = context.set_current_tenant_id("b")
    try:
        store.insert("events", lambda _: {"title": "Another organization"})
    finally:
        context.reset_current_tenant_id(tenant)

    assert service.list_new_screens({})["rows"] == []
    actor(2)
    assert {(r["screen"], r["id"]) for r in service.list_new_screens({})["rows"]} == {
        ("member-event", str(event["id"])), ("member-date-adjustment", str(adjustment["id"])),
    }
    assert service.list_new_screens({"permission": "エキストラ"})["rows"] == []
    assert service.mark_opened("member-event", stamp, {})
    assert "member-event" not in keys()
    assert all(row["screen"] != "member-event" for row in service.list_new_screens({})["rows"])


@pytest.mark.parametrize("failure", ["missing", "locked", "pre-migration"])
def test_row_tracking_failure_and_pre_migration_history(connect, caplog, failure):
    actor(1)
    store = db_item_repository.PostgresRowStore()
    if failure != "locked":
        with connect() as conn:
            conn.execute("DROP TABLE portal_row_updates")
    row = store.insert("events", lambda _: {"title": "Saved"})
    assert store.get("events", row["id"])["title"] == "Saved"
    assert set(latest(connect)) == {"member-event"}
    if failure == "locked":
        assert row_stamps(connect) == {("events", str(row["id"])): latest(connect)["member-event"]}
    if failure == "pre-migration":
        with connect() as conn:
            conn.execute(MIGRATIONS[1].read_text(encoding="utf8"))
    actor(2)
    with connect() as lock:
        if failure == "locked":
            lock.execute("LOCK TABLE portal_row_updates IN ACCESS EXCLUSIVE MODE")
        data = service.list_new_screens({})
    assert [item["key"] for item in data["screens"]] == ["member-event"]
    assert data["rows"] == []
    if failure == "locked":
        assert "Portal row update read failed (QueryCanceled)" in caplog.text


def test_row_write_timeout_preserves_business_update_and_screen_stamp(connect):
    actor(1)
    store = db_item_repository.PostgresRowStore()
    first = store.insert("events", lambda _: {"title": "Original"})
    original = row_stamps(connect)
    with connect() as lock:
        lock.execute("SELECT * FROM portal_row_updates FOR UPDATE")
        with store.transaction() as ctx:
            limits = "SELECT current_setting('lock_timeout'), current_setting('statement_timeout')"
            expected = ctx.cur.execute(limits).fetchone()
            updated = store.update("events", first["id"], lambda row: {**row, "title": "Saved"}, ctx=ctx)
            assert updated["title"] == "Saved"
            assert ctx.cur.execute(limits).fetchone() == expected
    assert store.get("events", first["id"])["title"] == "Saved"
    assert latest(connect)["member-event"] > original[("events", str(first["id"]))]
    assert row_stamps(connect) == original


def test_sheet_upload_bulk_update_and_delete_row_tracking(connect, monkeypatch):
    with connect() as conn:
        conn.execute("DROP TABLE sheet_operations")
        conn.execute(Path("db/migrations/020_sheet_library_reliability.sql").read_text(encoding="utf8"))
        conn.execute("INSERT INTO members (id,organization_id) VALUES (1,'a')")
    actor(1)
    device = {"member_id": 1}
    storage = sheet_library_service.storage
    monkeypatch.setattr(storage, "source_kind", lambda: "google_cloud_storage")
    monkeypatch.setattr(storage, "new_object_name", lambda file_id: f"tests/{file_id}.pdf")
    monkeypatch.setattr(storage, "upload_new", lambda _name, _content: 1)

    def upload(name):
        file = UploadFile(BytesIO(b"%PDF-1.4\n"), filename=name)
        status, data = asyncio.run(sheet_library_service.upload(
            file, {"performance_id": 1, "piece": "Piece"}, device, str(uuid4()),
        ))
        assert status == 200
        return data["file"]

    def items(files):
        return [{"id": entry["id"], "expected_revision": entry["revision"]} for entry in files]

    def set_parts(files, part):
        return sheet_library_service.set_parts(
            {"part": part, "items": items(files)}, device, str(uuid4()), kind="bulk_part",
        )

    files = [upload(f"score-{index}.pdf") for index in range(3)]
    assert set(row_stamps(connect)) == {("sheet_library", str(entry["id"])) for entry in files}
    assert row_stamps(connect)[("sheet_library", str(files[-1]["id"]))] == latest(connect)["member-sheet"]

    status, result = set_parts(files[-1:], "Viola")
    assert status == 200
    files[-1] = result["files"][0]
    before = row_stamps(connect)

    status, result = set_parts(files, "Viola")
    assert status == 200
    stamp = latest(connect)["member-sheet"]
    assert row_stamps(connect) == {
        **before,
        **{("sheet_library", str(entry["id"])): stamp for entry in files[:-1]},
    }
    assert stamp > before[("sheet_library", str(files[-1]["id"]))]
    after = row_stamps(connect)

    assert set_parts(files, "Cello")[0] == 409
    status, same_part = set_parts(result["files"], "Viola")
    assert status == 200
    status, _ = sheet_library_service.delete(
        {"items": items(same_part["files"][:1])}, device, str(uuid4()),
    )
    assert status == 200
    assert row_stamps(connect) == after
    assert latest(connect)["member-sheet"] == stamp
    actor(2)
    assert {row["id"] for row in service.list_new_screens({})["rows"]} == {
        str(entry["id"]) for entry in same_part["files"][1:]
    }
