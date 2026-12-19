from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

import pytest
from fastapi import HTTPException

from src.backend.core.tenant_context import get_current_tenant_id, reset_current_tenant_id, set_current_tenant_id
from src.backend.repositories import user_theme_repository as repository
from src.backend.services import auth_service
from src.backend.services.user_theme_service import save_device_theme, theme_for_device
from src.backend.utils.datetime_utils import format_instant, parse_instant

psycopg = pytest.importorskip("psycopg")
DSN = os.environ.get("PORTAL_TEST_DB_URL", "")
pytestmark = pytest.mark.skipif(not DSN, reason="Requires an isolated PostgreSQL test instance")


@pytest.fixture
def connect(monkeypatch):
    schema = f"user_theme_test_{uuid4().hex}"
    with psycopg.connect(DSN, autocommit=True) as admin:
        admin.execute(psycopg.sql.SQL("CREATE SCHEMA {}").format(psycopg.sql.Identifier(schema)))

        def connection():
            return psycopg.connect(DSN, options=f"-c search_path={schema} -c statement_timeout=5000")

        try:
            with connection() as conn:
                conn.execute(Path("db/migrations/036_user_theme_preferences.sql").read_text(encoding="utf-8"))
                conn.execute("INSERT INTO user_theme_preferences VALUES ('a', 'member:99', 'eva')")
                conn.execute(Path("db/migrations/037_user_theme_metronome_display.sql").read_text(encoding="utf-8"))
                conn.execute("""
                    CREATE TABLE members (
                        organization_id text, id bigint, permission text, system_access_until text,
                        PRIMARY KEY (organization_id, id)
                    );
                    CREATE TABLE auth_devices (
                        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                        organization_id text, device_id text, member_id bigint,
                        hidden_user boolean NOT NULL DEFAULT false,
                        authenticated_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
                    );
                    INSERT INTO members VALUES
                        ('a', 1, 'エキストラ', ''), ('a', 2, '一般', ''), ('b', 1, '一般', '');
                """)
            monkeypatch.setattr(repository, "_connection", connection)
            yield connection
        finally:
            admin.execute(psycopg.sql.SQL("DROP SCHEMA {} CASCADE").format(psycopg.sql.Identifier(schema)))


def login(connect, org, device_id, member_id, *, hidden=False):
    with connect() as conn:
        generation, = conn.execute(
            """INSERT INTO auth_devices (organization_id, device_id, member_id, hidden_user, authenticated_at)
               VALUES (%s, %s, %s, %s, clock_timestamp()) RETURNING authenticated_at""",
            (org, device_id, member_id, hidden),
        ).fetchone()
    return {"member_id": member_id, "device_id": device_id, "hidden_user": hidden,
            "authenticated_at": format_instant(generation)}


def test_upsert_shared_by_principal_across_connections_and_devices(connect, client, backend_env, monkeypatch):
    # Keep the session fixture isolated and let the real auth GET attach the
    # preference read from PostgreSQL, under the request's organization.
    def load_session(device_id):
        with connect() as conn:
            row = conn.execute(
                """SELECT member_id, hidden_user, authenticated_at FROM auth_devices
                   WHERE organization_id = %s AND device_id = %s""",
                (get_current_tenant_id(), device_id),
            ).fetchone()
        if row is None:
            return None
        member_id, hidden, generation = row
        return {"device_id": device_id, "member_id": member_id, "hidden_user": hidden,
                "authenticated_at": format_instant(generation)}

    def checked_preferences(org, device):
        response = client.get(f"/api/auth/devices/{device}", headers={
            "X-Organization-Id": org, "X-Device-Id": device,
        })
        assert response.status_code == 200
        assert response.json()["authenticated"] is True
        return {
            key: value for key, value in response.json()["device"].items()
            if key in {"theme", "metronome_display"}
        }

    def checked_theme(org, device):
        return checked_preferences(org, device)["theme"]

    monkeypatch.setattr(backend_env, "db_data_enabled", lambda: True)
    monkeypatch.setattr(backend_env, "db_load_auth_device", load_session)
    monkeypatch.setattr(backend_env, "db_load_member", lambda _: None)
    monkeypatch.setattr(backend_env, "db_touch_auth_device", lambda _, __, device: device)
    monkeypatch.setattr(auth_service, "db_data_enabled", lambda: True)
    monkeypatch.setattr(auth_service, "db_load_auth_device", load_session)
    monkeypatch.setattr(auth_service, "db_load_member", lambda _: None)
    first = login(connect, "a", "a1", 1)
    other_device = login(connect, "a", "a2", 1)
    other_member = login(connect, "a", "a3", 2)
    other_org = login(connect, "b", "a1", 1)
    hidden = login(connect, "a", "sys1", None, hidden=True)
    other_hidden = login(connect, "a", "sys2", None, hidden=True)
    token = set_current_tenant_id("a")
    try:
        assert theme_for_device(other_device, db_mode=True)["theme"] == "normal"
        headers = {"X-Organization-Id": "a", "X-Device-Id": "a1", "X-Auth-Generation": first["authenticated_at"]}
        saved = client.put("/api/auth/theme", headers=headers, json={"theme": "eva"})
        assert saved.status_code == 200
        assert saved.json() == {"theme": "eva", "metronome_display": "radar"}
        for rejected_headers, payload, status in (
            ({}, {"theme": "normal"}, 401),
            ({**headers, "X-Auth-Generation": "2000-01-01T00:00:00Z"}, {"theme": "normal"}, 409),
            (headers, {"theme": "normal", "member_id": 2}, 422),
            (headers, {"theme": "normal", "organization_id": "b"}, 422),
            (headers, {"theme": "other"}, 422),
        ):
            assert client.put("/api/auth/theme", headers=rejected_headers, json=payload).status_code == status
        assert repository.load_theme("a", "member:99") == ("eva", "radar")
        display_url = "/api/auth/theme/metronome-display"
        assert client.put(display_url, headers=headers, json={"metronome_display": "scope"}).json() == {
            "theme": "eva", "metronome_display": "scope",
        }
        assert theme_for_device(other_device, db_mode=True) == {"theme": "eva", "metronome_display": "scope"}
        assert "metronome_display" not in theme_for_device(other_member, db_mode=True)
        assert checked_preferences("a", "a2") == {"theme": "eva", "metronome_display": "scope"}
        assert checked_preferences("a", "a3") == {"theme": "normal"}
        assert checked_preferences("b", "a1") == {"theme": "normal"}
        for org, device in (("a", other_member), ("b", other_org)):
            other_headers = {
                "X-Organization-Id": org, "X-Device-Id": device["device_id"],
                "X-Auth-Generation": device["authenticated_at"],
            }
            assert client.put(display_url, headers=other_headers, json={"metronome_display": "radar"}).status_code == 409
            assert client.put("/api/auth/theme", headers=other_headers, json={"theme": "eva"}).json() == {
                "theme": "eva", "metronome_display": "radar",
            }
            assert checked_preferences(org, device["device_id"]) == {"theme": "eva", "metronome_display": "radar"}
            for target in ({"member_id": 1}, {"organization_id": "a"}):
                assert client.put(display_url, headers=other_headers, json={
                    "metronome_display": "radar", **target,
                }).status_code == 422
        assert repository.load_theme("a", "member:1") == ("eva", "scope")
        assert theme_for_device(other_member, db_mode=True) == {"theme": "eva", "metronome_display": "radar"}
        assert repository.load_theme("b", "member:1") == ("eva", "radar")
        assert save_device_theme(hidden, hidden["authenticated_at"], "eva", db_mode=True)["theme"] == "eva"
        assert theme_for_device(other_hidden, db_mode=True)["theme"] == "eva"
        assert checked_theme("a", "sys2") == "eva"
        with connect() as conn:
            conn.execute("UPDATE members SET system_access_until = '2000-01-01' WHERE organization_id = 'a' AND id = 1")
        assert client.put(display_url, headers=headers, json={"metronome_display": "radar"}).status_code == 403
        with pytest.raises(HTTPException) as expired:
            save_device_theme(first, first["authenticated_at"], "normal", db_mode=True)
        assert expired.value.status_code == 403
        assert checked_theme("a", "a2") == "eva"
        with connect() as conn:
            conn.execute("UPDATE members SET system_access_until = '' WHERE organization_id = 'a' AND id = 1")
        assert save_device_theme(other_device, other_device["authenticated_at"], "normal", db_mode=True)["theme"] == "normal"
        assert theme_for_device(first, db_mode=True) == {"theme": "normal"}
        assert client.put(display_url, headers=headers, json={"metronome_display": "radar"}).status_code == 409
        assert client.put("/api/auth/theme", headers=headers, json={"theme": "eva"}).json() == {
            "theme": "eva", "metronome_display": "scope",
        }
    finally:
        reset_current_tenant_id(token)
    token = set_current_tenant_id("b")
    try:
        assert theme_for_device(other_org, db_mode=True) == {"theme": "eva", "metronome_display": "radar"}
        assert repository.load_theme("b", "system:hidden-admin") == ("normal", "radar")
    finally:
        reset_current_tenant_id(token)


@pytest.mark.parametrize("value,error", [
    ("other", psycopg.errors.CheckViolation), (None, psycopg.errors.NotNullViolation),
])
def test_metronome_display_database_constraint(connect, value, error):
    with pytest.raises(error), connect() as conn:
        conn.execute(
            "UPDATE user_theme_preferences SET metronome_display = %s "
            "WHERE organization_id = 'a' AND principal_key = 'member:99'",
            (value,),
        )
    assert repository.load_theme("a", "member:99") == ("eva", "radar")


@pytest.mark.parametrize("value,error", [
    ("other", psycopg.errors.CheckViolation), (None, psycopg.errors.NotNullViolation),
])
def test_theme_database_constraints(connect, value, error):
    with pytest.raises(error), connect() as conn:
        conn.execute(
            "INSERT INTO user_theme_preferences (organization_id, principal_key, theme) VALUES ('a', 'member:1', %s)",
            (value,),
        )


@pytest.mark.parametrize("change", [{"theme": "normal"}, {"metronome_display": "scope"}])
def test_old_session_cannot_write_while_same_device_is_switching(connect, change):
    old = login(connect, "a", "browser", 1)
    generation = parse_instant(old["authenticated_at"])
    assert repository.save_theme("a", "member:1", old, generation, theme="eva") == ("eva", "radar")
    with ThreadPoolExecutor(max_workers=1) as pool, connect() as switch, connect() as monitor:
        switch.execute("UPDATE auth_devices SET member_id = 2, authenticated_at = clock_timestamp()")
        future = pool.submit(repository.save_theme, "a", "member:1", old, generation, **change)
        deadline = monotonic() + 3
        waiting = False
        while monotonic() < deadline:
            waiting, = monitor.execute(
                """SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                   WHERE %s = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock')""",
                (switch.info.backend_pid,),
            ).fetchone()
            monitor.commit()
            if waiting:
                break
            sleep(0.02)
        switch.commit()
        assert waiting
        with pytest.raises(repository.ThemeSessionChanged):
            future.result(timeout=5)
    assert repository.load_theme("a", "member:1") == ("eva", "radar")
    assert repository.load_theme("a", "member:2") == ("normal", "radar")
