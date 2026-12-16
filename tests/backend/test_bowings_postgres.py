"""Bowing publication and recovery on a disposable schema and an in-memory bucket."""
import io
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb
from starlette.datastructures import UploadFile

from src.backend.core.tenant_context import reset_current_tenant_id, set_current_tenant_id
from src.backend.repositories import bowing_repository as repo
from src.backend.repositories import notification_repository
from src.backend.routers import bowings
from src.backend.services import bowing_notification_service as grouping
from src.backend.services import notification_service as push
from src.backend.services import bowing_cleanup_service as cleanup
from src.backend.services import bowing_service as service
from src.backend.services import sheet_storage_service as storage

DEVICE = {"member_id": 1}
FIELDS = dict(performance_id=1, performance_title="Concert", piece="Sym", part="Viola", heading="", sort_order=None)


@pytest.fixture
def pg(monkeypatch, backend_env, request):
    dsn = os.environ.get("SHEET_TEST_DB_URL")
    if not dsn:
        pytest.skip("SHEET_TEST_DB_URL required")
    schema = "bowing_test_" + uuid4().hex
    scoped = make_conninfo(dsn, options=f"-c search_path={schema}")
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
    try:
        with psycopg.connect(scoped) as conn:
            conn.execute("CREATE TABLE performances(id bigint PRIMARY KEY,organization_id text);"
                         "INSERT INTO performances VALUES (1,'default'),(2,'other');"
                         "CREATE TABLE members(id bigint,organization_id text,part text,permission text,"
                         "system_access_until date,created_at timestamptz);"
                         "INSERT INTO members VALUES (1,'default','Viola','member',NULL,CURRENT_TIMESTAMP)")
            conn.execute("CREATE TABLE auth_devices (organization_id text, member_id bigint,"
                         "device_id text, authenticated_at timestamptz)")
            for migration in ("015_web_push_notifications.sql", "034_bowing_files.sql"):
                conn.execute(migration_sql(migration))
            if getattr(request, "param", None) != "before_035":
                conn.execute(migration_sql("035_bowing_creator_and_notifications.sql"))
        monkeypatch.setattr(repo, "local_json_fallback_enabled", lambda: False)
        monkeypatch.setattr(repo, "db_connection_string", lambda: scoped)
        monkeypatch.setattr(notification_repository, "db_connection_string", lambda: scoped)
        monkeypatch.setattr(storage, "source_kind", lambda: "google_cloud_storage")
        objects = {}

        def upload(name, data, mime):
            assert name not in objects
            objects[name] = data

        def remove(name):
            objects.pop(name, None)
            return True

        monkeypatch.setattr(storage, "upload_new", upload)
        monkeypatch.setattr(storage, "delete_quietly", remove)
        monkeypatch.setattr(storage, "open_reader", lambda source, name: io.BytesIO(objects[name]))
        yield objects
    finally:
        with psycopg.connect(dsn, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def migration_sql(name):
    return (Path(__file__).resolve().parents[2] / "db/migrations" / name).read_text(encoding="utf-8")


def mutate(kind="create", key=None, row=None, revision=None, image=False, **overrides):
    if image:
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (72, 48), "red").save(buf, "PNG")
        buf.seek(0)
        file = UploadFile(buf, filename="test.png")
    else:
        file = UploadFile(io.BytesIO(b"%PDF-1.4 sample"), filename="test.pdf")
    fields = {**FIELDS, **overrides} if kind == "create" else {}
    return service.mutate(kind, DEVICE, key or str(uuid4()), fields, file, row, revision)


def read_rows(query, params=()):
    with repo.transaction() as cur:
        cur.execute(query, params)
        return cur.fetchall()


def test_concurrent_publication_and_constraints(pg, monkeypatch):
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: mutate(), range(4)))
    assert sorted(body["file"]["sort_order"] for _, body in results) == [0, 1, 2, 3]
    key = str(uuid4())
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: mutate(key=key), range(4)))
    assert {code for code, _ in results} <= {200, 202}
    row = mutate(key=key)[1]["file"]
    assert len(pg) == 5
    assert read_rows("SELECT count(*) AS n FROM bowings") == [{"n": 5}]
    assert read_rows("SELECT count(*) AS n FROM bowing_operations WHERE operation_id=%s", (key,)) == [{"n": 1}]
    for field, value in [("part", "Violin"), ("sort_order", -1), ("piece", " "), ("kind", "invalid")]:
        with pytest.raises(psycopg.errors.CheckViolation), repo.transaction() as cur:
            cur.execute(sql.SQL("UPDATE bowings SET {}=%s WHERE id=%s").format(sql.Identifier(field)),
                        (value, row["id"]))
    with pytest.raises(psycopg.errors.UniqueViolation), repo.transaction() as cur:
        cur.execute("UPDATE bowings SET file_id=(SELECT file_id FROM bowings WHERE id=%s) WHERE id<>%s",
                    (row["id"], row["id"]))

    # Both attempts finish the initial revision check before either can publish.
    upload = storage.upload_new
    ready = Barrier(2, timeout=10)

    def synchronized_upload(*args):
        upload(*args)
        ready.wait()

    monkeypatch.setattr(storage, "upload_new", synchronized_upload)

    def replace():
        try:
            return mutate("replace", row=row["id"], revision=1)[0]
        except HTTPException as exc:
            return exc.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _: replace(), range(2))) == [200, 409]
    assert read_rows("SELECT revision FROM bowings WHERE id=%s", (row["id"],)) == [{"revision": 2}]
    assert len(pg) == 5
    with repo.transaction() as cur:
        cur.execute("DELETE FROM performances WHERE id=1")
    assert read_rows("SELECT performance_id FROM bowings") == [{"performance_id": None}] * 5
    with service.read_file(DEVICE, row["id"], False)[0] as reader:
        assert reader.read() == b"%PDF-1.4 sample"


@pytest.mark.parametrize("ledger", ["missing", "deleted", "delete_pending"])
@pytest.mark.parametrize("kind", ["delete", "replace"])
def test_synchronized_image_can_be_recovered_and_retired(pg, ledger, kind):
    row = mutate(image=True)[1]["file"]
    original = pg.copy()
    with repo.transaction() as cur:
        cur.execute("SELECT * FROM bowings WHERE id=%s", (row["id"],))
        business = cur.fetchone()
    mutate("delete", row=row["id"], revision=1)
    assert not pg
    # Sync restores the same immutable names with a new storage generation.
    pg.update(original)
    with repo.transaction() as cur:
        columns = ",".join(business)
        cur.execute(f"INSERT INTO bowings ({columns}) VALUES (" + ",".join(["%s"] * len(business)) + ")",
                    tuple(business.values()))
        if ledger == "missing":
            cur.execute("DELETE FROM bowing_objects")
        else:
            cur.execute("UPDATE bowing_objects SET state=%s,next_attempt_at=NULL,retry_count=3", (ledger,))
    query = "SELECT * FROM bowing_objects ORDER BY object_name"
    before = read_rows(query)
    cleanup.run(execute=False)
    assert read_rows(query) == before and pg == original
    cleanup.run(execute=True)
    assert pg == original
    for thumb, field in [(False, "object_name"), (True, "thumb_object_name")]:
        with service.read_file(DEVICE, row["id"], thumb)[0] as reader:
            assert reader.read() == original[business[field]]
    assert mutate(kind, row=row["id"], revision=1)[1]["cleanup"] == "completed"
    assert not original.keys() & pg.keys()


def test_cloud_disabled_before_reservation(pg, backend_env, monkeypatch):
    row = mutate()[1]["file"]
    original = pg.copy()
    before = read_rows("SELECT operation_id FROM bowing_operations")
    monkeypatch.setattr(storage, "source_kind", lambda: "local")
    for kind in ("create", "replace"):
        with pytest.raises(HTTPException) as caught:
            mutate(kind, row=None if kind == "create" else row["id"], revision=1)
        assert caught.value.status_code == 503
    assert read_rows("SELECT revision FROM bowings") == [{"revision": 1}]
    assert read_rows("SELECT operation_id FROM bowing_operations") == before
    assert pg == original and not list((backend_env.UPLOAD_DIR / "sheets").rglob("*"))


def test_mismatched_source_stays_pending_until_replay(pg, monkeypatch):
    row = mutate(image=True)[1]["file"]
    key = str(uuid4())
    with monkeypatch.context() as patch:
        patch.setattr(storage, "source_kind", lambda: "local")
        assert mutate("delete", key, row["id"], 1)[1]["cleanup"] == "pending"
    assert len(pg) == 2
    retries = read_rows("SELECT state,retry_count,next_attempt_at FROM bowing_objects")
    assert all(r["state"] == "delete_pending" and r["retry_count"] == 1 and r["next_attempt_at"] for r in retries)
    assert mutate("delete", key, row["id"], 1)[1]["cleanup"] == "completed"
    assert not pg


def test_other_organizations_live_reference_survives_cleanup(pg):
    row = mutate(image=True)[1]["file"]
    with repo.transaction() as cur:
        cur.execute("UPDATE bowing_objects SET state='delete_pending',next_attempt_at=NULL")
        cur.execute("UPDATE bowings SET organization_id='other' WHERE id=%s", (row["id"],))
    cleanup.run(execute=True)
    assert len(pg) == 2
    assert read_rows("SELECT state FROM bowing_objects") == [{"state": "active"}] * 2
    with repo.transaction() as cur:
        cur.execute("UPDATE bowing_operations SET updated_at='2000-01-01'")
    cleanup.run(execute=False)
    assert read_rows("SELECT count(*) AS n FROM bowing_operations") == [{"n": 1}]
    cleanup.run(execute=True)
    assert read_rows("SELECT count(*) AS n FROM bowing_operations") == [{"n": 0}]


@pytest.fixture
def push_enabled(pg, monkeypatch):
    monkeypatch.setenv("WEB_PUSH_ENABLED", "true")
    for name in ("VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"):
        monkeypatch.setenv(name, "test-only")


def age_operations(ages):
    with repo.transaction() as cur:
        now = repo.db_now(cur)
        for key, seconds in ages.items():
            cur.execute("UPDATE bowing_operations SET updated_at=%s WHERE operation_id=%s",
                        (now - timedelta(seconds=seconds), key))
    return now


def events():
    return read_rows("SELECT organization_id,kind,payload FROM notification_events ORDER BY id")


@pytest.mark.parametrize("pg", ["before_035"], indirect=True)
def test_migration_marks_completed_operations_but_preserves_in_flight_success(pg, push_enabled):
    actor = service._actor(service.require_viewer(DEVICE))
    operations = [
        repo.reserve(actor, str(uuid4()), "create", "a" * 64, lambda cur: None)[0]
        for _ in range(2)
    ]
    completed, in_flight = operations
    with repo.transaction() as cur:
        repo.finish(cur, completed, 200, {"part": "Viola"})
        cur.execute(migration_sql("035_bowing_creator_and_notifications.sql"))
    marks = {row["state"]: row["notified_at"] for row in read_rows("SELECT state,notified_at FROM bowing_operations")}
    assert marks["succeeded"] is not None
    assert marks["processing"] is None

    fresh = mutate()[1]
    with repo.transaction() as cur:
        cur.execute("DELETE FROM bowing_operations WHERE operation_id=%s", (fresh["operation_id"],))
        repo.finish(cur, in_flight, 200, {"file": fresh["file"]})
    key = str(in_flight["operation_id"])
    assert read_rows("SELECT notified_at FROM bowing_operations WHERE operation_id=%s", (key,)) == [{"notified_at": None}]
    age_operations({key: 161})
    grouping.scan("default")
    assert [event["payload"]["body"] for event in events()] == ["Sym（Viola）にボウイングが1件追加されました"]
    assert read_rows("SELECT notified_at FROM bowing_operations WHERE operation_id=%s",
                     (str(completed["operation_id"]),)) == [{"notified_at": marks["succeeded"]}]


@pytest.mark.parametrize("gap,counts", [(150, [3]), (151, [1, 2])])
def test_group_uses_success_gap_and_last_success_boundary(push_enabled, monkeypatch, gap, counts):
    keys = [mutate()[1]["operation_id"] for _ in range(3)]
    # Use one DB time anchor for every operation, including the exact 150-second gap.
    now = age_operations(dict(zip(keys, [159 + gap + 1, 159 + gap, 159], strict=True)))
    monkeypatch.setattr(repo, "db_now", lambda cur: now)
    grouping.scan("default")
    before = [event["payload"]["body"] for event in events()]
    assert before == ([] if gap == 150 else ["Sym（Viola）にボウイングが2件追加されました"])
    now += timedelta(seconds=1)
    grouping.scan("default")
    assert sorted(event["payload"]["body"] for event in events()) == [
        f"Sym（Viola）にボウイングが{count}件追加されました" for count in counts
    ]
    assert read_rows("SELECT count(*) AS n FROM bowing_operations WHERE notified_at IS NOT NULL") == [{"n": 3}]


def test_count_only_surviving_files_once_and_never_notify_deletion_or_expired_group(push_enabled):
    created = mutate()[1]
    replaced = mutate("replace", row=created["file"]["id"], revision=1)[1]
    removed = mutate(piece="Deleted before dispatch")[1]
    deleted = mutate("delete", row=removed["file"]["id"], revision=1)[1]
    expired = mutate(piece="Expired")[1]
    age_operations({created["operation_id"]: 164, replaced["operation_id"]: 163,
                    removed["operation_id"]: 162, deleted["operation_id"]: 161, expired["operation_id"]: 86401})
    grouping.scan("default")
    assert [event["payload"]["body"] for event in events()] == ["Sym（Viola）にボウイングが1件追加されました"]
    for body, notified in [(removed, True), (deleted, False), (expired, False)]:
        assert read_rows("SELECT notified_at IS NOT NULL AS marked FROM bowing_operations WHERE operation_id=%s",
                         (body["operation_id"],)) == [{"marked": notified}]


def test_scan_isolates_tenant_operations_and_files(push_enabled):
    first = mutate()[1]
    with repo.transaction() as cur:
        cur.execute("INSERT INTO members VALUES (1,'other','Viola','一般',NULL,CURRENT_TIMESTAMP)")
    token = set_current_tenant_id("other")
    try:
        second = mutate(performance_id=2)[1]
        with repo.transaction() as cur:
            # A default ledger entry must not count a file now owned by another tenant.
            cur.execute("UPDATE bowings SET organization_id='other' WHERE id=%s", (first["file"]["id"],))
        age_operations({first["operation_id"]: 161, second["operation_id"]: 161})
        grouping.scan("default")
        assert repo.tenant() == "other"
        assert not events()
        assert read_rows("SELECT notified_at FROM bowing_operations WHERE organization_id='other'") == [
            {"notified_at": None}
        ]
        grouping.scan("other")
        assert [event["organization_id"] for event in events()] == ["other"]
    finally:
        reset_current_tenant_id(token)


@pytest.mark.parametrize("trigger", ["finalize", "list"])
def test_request_dispatches_to_sql_recipients(push_enabled, monkeypatch, trigger):
    with repo.transaction() as cur:
        for member_id, part, permission in [
            (1, "Violin", "一般"), (2, "Violin", "一般"), (3, "1st Violin", "一般"),
            (4, "Violin", "エキストラ"), (5, "Violin", "一般"), (6, "Cello", "一般"),
        ]:
            if member_id == 1:
                cur.execute("UPDATE members SET part=%s WHERE id=1", (part,))
            else:
                cur.execute("INSERT INTO members VALUES (%s,'default',%s,%s,'2099-01-01',CURRENT_TIMESTAMP)",
                            (member_id, part, permission))
            label = str(member_id)
            cur.execute("INSERT INTO auth_devices VALUES ('default',%s,%s,CURRENT_TIMESTAMP)", (member_id, label))
            cur.execute("INSERT INTO push_subscriptions (id,organization_id,member_id,device_id,endpoint,p256dh,auth)"
                        " VALUES (%s,'default',%s,%s,%s,'test','test')", (label, member_id, label, f"test:{label}"))
        cur.execute("INSERT INTO notification_preferences (organization_id,member_id,preferences)"
                    " VALUES ('default',5,%s),('default',2,%s)",
                    (Jsonb({"bowings": False}), Jsonb({"notices": False})))
    items = [mutate(part=part)[1] for part in ("1st Violin", "1st Violin", "1st Violin", "2nd Violin")]
    ages = {item["operation_id"]: 161 for item in items}
    delivered = []
    waits = []

    def send(subscription, payload):
        delivered.append((subscription["endpoint"], payload))
        return 201

    async def advance(delay):
        waits.append(delay)
        assert 0 < delay <= 161
        assert not events()
        age_operations(ages)

    monkeypatch.setattr(push, "send_push", send)
    monkeypatch.setattr(bowings, "asyncio", SimpleNamespace(sleep=advance))
    app = FastAPI()
    app.include_router(bowings.router)
    app.dependency_overrides[bowings.authenticated] = lambda: DEVICE
    push.install_notification_middleware(app)
    age_operations(dict.fromkeys(ages, 120) if trigger == "finalize" else ages)
    with TestClient(app) as client:
        if trigger == "finalize":
            response = client.post("/api/bowings/notifications")
            assert response.status_code == 202
            assert len(waits) == 1
        else:
            response = client.get("/api/bowings")
            assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert sorted((endpoint, payload["filters"]["part"]) for endpoint, payload in delivered) == [
            ("test:2", "1st Violin"), ("test:2", "2nd Violin"), ("test:3", "1st Violin"),
        ]
        for _, payload in delivered:
            assert set(payload) == {"title", "body", "target", "tag", "filters"}
            count = 3 if payload["filters"]["part"] == "1st Violin" else 1
            assert f"{count}件追加されました" in payload["body"]
        assert len(events()) == 2
        assert client.get("/api/bowings").status_code == 200
        assert len(events()) == 2 and len(delivered) == 3


def test_finalize_and_concurrent_scan_commit_one_group(push_enabled, monkeypatch):
    keys = [mutate()[1]["operation_id"] for _ in range(3)]
    age_operations(dict(zip(keys, [461, 311, 161], strict=True)))
    at_record = Barrier(2, timeout=10)
    record = grouping._record

    def overlap(*args):
        at_record.wait()
        record(*args)

    monkeypatch.setattr(grouping, "_record", overlap)
    app = FastAPI()
    app.include_router(bowings.router)
    app.dependency_overrides[bowings.authenticated] = lambda: DEVICE
    push.install_notification_middleware(app)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as pool:
        direct = pool.submit(grouping.scan, "default")
        request = pool.submit(client.post, "/api/bowings/notifications")
        assert request.result(timeout=20).status_code == 202
        direct.result(timeout=20)

    assert not at_record.broken
    assert [event["payload"]["body"] for event in events()] == ["Sym（Viola）にボウイングが3件追加されました"]
    assert read_rows("SELECT count(*) AS n FROM bowing_operations WHERE notified_at IS NOT NULL") == [{"n": 3}]
