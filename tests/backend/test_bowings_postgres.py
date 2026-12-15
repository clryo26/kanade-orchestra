"""Bowing publication and recovery on a disposable schema and an in-memory bucket."""
import io
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from uuid import uuid4

import psycopg
import pytest
from fastapi import HTTPException
from psycopg import sql
from psycopg.conninfo import make_conninfo
from starlette.datastructures import UploadFile

from src.backend.repositories import bowing_repository as repo
from src.backend.services import bowing_cleanup_service as cleanup
from src.backend.services import bowing_service as service
from src.backend.services import sheet_storage_service as storage

DEVICE = {"member_id": 1}
FIELDS = dict(performance_id=1, performance_title="Concert", piece="Sym", part="Viola", heading="", sort_order=None)


@pytest.fixture
def pg(monkeypatch, backend_env):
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
                         "INSERT INTO performances VALUES (1,'default');"
                         "CREATE TABLE members(id bigint,organization_id text,part text,permission text,"
                         "system_access_until date,created_at timestamptz);"
                         "INSERT INTO members VALUES (1,'default','Viola','member',NULL,CURRENT_TIMESTAMP)")
            migration = Path(__file__).resolve().parents[2] / "db/migrations/034_bowing_files.sql"
            conn.execute(migration.read_text(encoding="utf-8"))
        monkeypatch.setattr(repo, "local_json_fallback_enabled", lambda: False)
        monkeypatch.setattr(repo, "db_connection_string", lambda: scoped)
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


def mutate(kind="create", key=None, row=None, revision=None, image=False):
    if image:
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (72, 48), "red").save(buf, "PNG")
        buf.seek(0)
        file = UploadFile(buf, filename="test.png")
    else:
        file = UploadFile(io.BytesIO(b"%PDF-1.4 sample"), filename="test.pdf")
    fields = FIELDS.copy() if kind == "create" else {}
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
