from __future__ import annotations

import pytest
from fastapi import HTTPException

from src.backend import auth_api
from src.backend.services import user_theme_service as service

GENERATION = "2026-12-16T12:00:00.000000+09:00"
DEVICE = {"device_id": "theme-browser", "member_id": 7, "authenticated_at": GENERATION}
HEADERS = {"X-Device-Id": DEVICE["device_id"], "X-Auth-Generation": GENERATION}


@pytest.fixture
def theme_db(backend_env, monkeypatch):
    monkeypatch.setattr(backend_env, "db_data_enabled", lambda: True)
    monkeypatch.setattr(backend_env, "db_load_auth_device", lambda _: dict(DEVICE))
    monkeypatch.setattr(backend_env, "db_load_member", lambda _: None)
    monkeypatch.setattr(backend_env, "db_touch_auth_device", lambda *_: dict(DEVICE))
    monkeypatch.setattr(auth_api, "get_device_auth", lambda _: dict(DEVICE))
    themes = {}
    monkeypatch.setattr(service.repository, "load_theme", lambda org, key: themes.get((org, key), ("normal", "radar")))

    def save(org, key, device, generation, *, theme=None, metronome_display=None):
        assert device == DEVICE
        assert generation == service.instant_or_none(GENERATION)
        old_theme, old_display = themes.get((org, key), ("normal", "radar"))
        if metronome_display is not None and old_theme != "eva":
            raise service.repository.ThemeNotEva
        themes[org, key] = (theme or old_theme, metronome_display or old_display)
        return themes[org, key]

    monkeypatch.setattr(service.repository, "save_theme", save)
    return themes


def test_theme_is_private_and_revalidated(client, theme_db):
    path = "/api/auth/devices/theme-browser"
    for headers in ({}, {"X-Device-Id": "another-browser"}):
        assert "theme" not in client.get(path, headers=headers).json()["device"]
    assert client.get(path, headers=HEADERS).json()["device"]["theme"] == "normal"
    saved = client.put("/api/auth/theme", headers=HEADERS, json={"theme": "eva"})
    assert saved.json() == {"theme": "eva", "metronome_display": "radar"}
    assert saved.headers["cache-control"] == "no-store"
    rechecked = client.get(path, headers={**HEADERS, "If-None-Match": '"old"'})
    assert rechecked.status_code == 200
    assert rechecked.headers["cache-control"] == "no-store"
    assert rechecked.json()["device"]["theme"] == "eva"
    assert theme_db


@pytest.mark.parametrize("payload", [
    {}, {"theme": "EVA"}, {"theme": None}, {"theme": "eva", "member_id": 8},
    {"theme": "eva", "organization_id": "other"},
])
def test_rejects_invalid_theme_input(client, theme_db, payload):
    result = client.put("/api/auth/theme", headers=HEADERS, json=payload)
    assert result.status_code == 422
    assert not theme_db


def test_rejects_unauthenticated_terminal(client):
    result = client.put("/api/auth/theme", json={"theme": "eva"})
    assert result.status_code == 401
    assert result.headers["cache-control"] == "no-store"


def test_metronome_display_requires_current_eva_session(client, theme_db, monkeypatch):
    path = "/api/auth/theme/metronome-display"
    scope = {"metronome_display": "scope"}
    assert client.put(path, json=scope).status_code == 401
    assert client.put(path, headers=HEADERS, json=scope).status_code == 409
    assert client.put(path, headers=HEADERS, json={"metronome_display": "other"}).status_code == 422
    assert client.put(path, headers=HEADERS, json={**scope, "member_id": 8}).status_code == 422
    assert client.put("/api/auth/theme", headers=HEADERS, json={"theme": "eva"}).status_code == 200
    assert client.put(path, headers={**HEADERS, "X-Auth-Generation": "old"}, json=scope).status_code == 409
    assert client.put(path, headers=HEADERS, json=scope).json() == {"theme": "eva", **scope}
    assert client.get("/api/auth/devices/theme-browser", headers=HEADERS).json()["device"]["metronome_display"] == "scope"
    assert "metronome_display" not in client.get("/api/auth/devices/theme-browser").json()["device"]

    def unavailable(*args, **kwargs):
        raise RuntimeError("test write failure")

    monkeypatch.setattr(service.repository, "save_theme", unavailable)
    assert client.put(path, headers=HEADERS, json={"metronome_display": "radar"}).status_code == 503
    assert theme_db["default", "member:7"] == ("eva", "scope")


def test_theme_is_absent_from_password_setup_and_device_list(client, backend_env, seed_device_fn):
    backend_env.save_json_data("members", [
        {"id": 7, "name": "Theme User", "part": "Vn", "password": "", "permission": "一般"},
    ])
    setup = client.post("/api/auth/portal-login", json={
        "name": "Theme User", "part": "Vn", "password": "theme-test-password", "device_id": "new-browser",
    })
    assert setup.status_code == 200
    assert setup.json()["needs_password_setup"] is True
    assert "theme" not in setup.json()
    assert "metronome_display" not in setup.json()
    missing = client.get("/api/auth/devices/new-browser", headers={"X-Device-Id": "new-browser"})
    assert missing.json() == {"authenticated": False}

    seed_device_fn(device_id="theme-admin", permission="管理者")
    seed_device_fn(device_id="known-browser", permission="一般", member_id=7)
    headers = {"X-Device-Id": "known-browser"}
    assert client.get("/api/auth/devices/known-browser", headers=headers).json()["device"]["theme"] == "normal"
    listing = client.get("/api/auth/devices", headers={"X-Device-Id": "theme-admin"})
    assert listing.status_code == 200
    assert "known-browser" in {device["device_id"] for device in listing.json()}
    assert all("theme" not in device for device in listing.json())
    assert all("metronome_display" not in device for device in listing.json())


def test_expired_and_old_generations_are_rejected(client, theme_db, monkeypatch):
    assert client.put("/api/auth/theme", headers=HEADERS, json={"theme": "eva"}).status_code == 200
    stale = {**HEADERS, "X-Auth-Generation": "2026-12-16T00:00:00Z"}
    assert client.put("/api/auth/theme", headers=stale, json={"theme": "normal"}).status_code == 409

    def expired(_):
        raise HTTPException(status_code=403, detail="Member access expired")

    monkeypatch.setattr(auth_api, "get_device_auth", expired)
    assert client.put("/api/auth/theme", headers=HEADERS, json={"theme": "normal"}).status_code == 403
    assert list(theme_db.values()) == [("eva", "radar")]


def test_successful_check_with_theme_database_unavailable(client, theme_db, monkeypatch):
    def unavailable(*_):
        raise RuntimeError("test storage failure")

    monkeypatch.setattr(service.repository, "load_theme", unavailable)
    check = client.get("/api/auth/devices/theme-browser", headers=HEADERS)
    assert check.status_code == 200
    assert check.json()["authenticated"] is True
    assert check.json()["device"]["theme"] is None
    assert "metronome_display" not in check.json()["device"]


def test_login_returns_latest_theme_and_fallback_preserves_auth(client, backend_env, theme_db, monkeypatch):
    member = {"id": DEVICE["member_id"], "name": "Theme User", "part": "Vn",
              "password": backend_env.hash_password("theme-test-password"), "permission": "一般"}
    monkeypatch.setattr(backend_env, "db_load_json_data", lambda _: [member])
    monkeypatch.setattr(backend_env, "db_record_login", lambda payload: {**payload, "authenticated_at": GENERATION})
    theme_db["default", "member:7"] = ("eva", "scope")
    credentials = {"name": member["name"], "part": member["part"], "password": "theme-test-password",
                   "device_id": DEVICE["device_id"]}
    login = client.post("/api/auth/portal-login", json=credentials)
    assert login.status_code == 200
    assert login.headers["cache-control"] == "no-store"
    assert login.json()["authenticated_at"] == GENERATION
    assert login.json()["theme"] == "eva"
    assert login.json()["metronome_display"] == "scope"

    def unavailable(*_):
        raise RuntimeError("test session failure")

    monkeypatch.setattr(backend_env, "db_record_login", unavailable)
    monkeypatch.setattr(auth_api, "remember_auth_device", lambda _: None)
    login = client.post("/api/auth/portal-login", json=credentials)
    assert login.json()["authenticated"] is True
    assert login.json()["auth_device_fallback"] is True
    assert "metronome_display" not in login.json()
    assert login.json()["theme"] is None


def test_fallback_and_changed_session_use_final_response(client, backend_env, theme_db, monkeypatch):
    checks = iter([dict(DEVICE), {**DEVICE, "member_id": 8}])
    monkeypatch.setattr(backend_env, "db_load_auth_device", lambda _: next(checks))
    monkeypatch.setattr(backend_env, "db_touch_auth_device", lambda *_: None)
    theme_db["default", "member:8"] = ("eva", "scope")
    check = client.get("/api/auth/devices/theme-browser", headers=HEADERS).json()
    assert check["device"]["member_id"] == 8
    assert check["device"]["theme"] == "eva"

    def unavailable(*_):
        raise RuntimeError("test session failure")

    monkeypatch.setattr(backend_env, "db_load_auth_device", lambda _: dict(DEVICE))
    monkeypatch.setattr(backend_env, "db_touch_auth_device", unavailable)
    monkeypatch.setattr(auth_api, "remember_auth_device", lambda _: None)
    check = client.get("/api/auth/devices/theme-browser", headers=HEADERS).json()
    assert check["authenticated"] is True
    assert check["device"]["theme"] is None


def test_session_read_failure_keeps_fallback_authentication(client, backend_env, theme_db, monkeypatch):
    def unavailable(_):
        raise RuntimeError("test session read failure")

    monkeypatch.setattr(backend_env, "db_load_auth_device", unavailable)
    monkeypatch.setattr(
        auth_api, "fallback_auth_device",
        lambda device_id: dict(DEVICE) if device_id == DEVICE["device_id"] else None,
    )
    theme_db["default", "member:7"] = ("eva", "scope")
    path = f"/api/auth/devices/{DEVICE['device_id']}"

    owner = client.get(path, headers=HEADERS)
    assert owner.status_code == 200
    assert owner.headers["cache-control"] == "no-store"
    assert owner.json() == {"authenticated": True, "device": {**DEVICE, "theme": None}}

    other = client.get(path, headers={"X-Device-Id": "another-browser"})
    assert other.status_code == 200
    assert other.json() == {"authenticated": True, "device": DEVICE}


def test_new_login_extra_local_mode_and_hidden_principal(client, backend_env):
    backend_env.save_json_data("members", [{
        "id": 7, "name": "Theme Extra", "part": "Vn", "permission": "エキストラ",
        "password": backend_env.hash_password("theme-test-password"),
    }])
    login = client.post("/api/auth/portal-login", json={
        "name": "Theme Extra", "part": "Vn", "password": "theme-test-password", "device_id": "extra-theme",
    })
    assert login.status_code == 200
    payload = login.json()
    assert payload["permission"] == "エキストラ"
    assert payload["theme"] == "normal"
    assert "metronome_display" not in payload
    assert client.put("/api/auth/theme/metronome-display", headers={
        "X-Device-Id": "extra-theme", "X-Auth-Generation": payload["authenticated_at"],
    }, json={"metronome_display": "scope"}).status_code == 503
    result = client.put("/api/auth/theme", headers={
        "X-Device-Id": "extra-theme", "X-Auth-Generation": payload["authenticated_at"],
    }, json={"theme": "eva"})
    assert result.status_code == 503
    assert "PostgreSQL" in result.json()["detail"]
    assert service.principal_key({"hidden_user": True, "device_id": "a"}) == service.principal_key(
        {"hidden_user": True, "device_id": "b"},
    ) == "system:hidden-admin"
