from __future__ import annotations

from contextvars import copy_context
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from src.backend.core.auth_dependencies import get_device_auth
from src.backend.core.middleware import configure_middlewares
from src.backend.core.tenant_context import (
    PortalPrincipal,
    get_portal_principal,
    register_portal_principal,
    reset_portal_principal_context,
    set_portal_principal_context,
)
from src.backend.repositories import portal_update_repository as repo
from src.backend.routers.portal_updates import router
from src.backend.services import auth_service, portal_update_service as service


@pytest.fixture
def principal():
    token = set_portal_principal_context()
    try:
        yield
    finally:
        reset_portal_principal_context(token)


@pytest.mark.parametrize(("collection", "before", "after", "expected"), [
    ("schedules", None, {"date": ""}, True),
    ("schedules", None, {"date": "2000-01-01"}, False),
    ("events", {"title": "A"}, {"title": "", "updated_at": "new"}, True),
    ("events", {"title": "A"}, {"title": "A", "updated_at": "new"}, False),
    ("members", {"photo_url": "photo"}, {"photo_url": "", "password_hash": "ignored"}, False),
    ("members", {"photo_url": "photo"}, {"photo_url": "", "comment": "New"}, True),
    ("members", {"permission": "エキストラ"}, {"permission": "一般"}, True),
    ("members", None, {"permission": "エキストラ"}, False),
    ("members", None, {"permission": "一般"}, True),
    ("members", {"photo_url": "old"}, {"photo_url": "new"}, True),
    ("members", {"permission": "一般", "name": "A"},
     {"permission": "管理者", "name": "A", "password_hash": "changed"}, False),
    ("date_adjustments", {"candidates": [{"date": "a"}, {"date": "b"}]}, {"candidates": [{"date": "b"}]}, False),
    ("date_adjustments", {"candidates": [{"date": "a"}]}, {"candidates": [{"date": "a", "note": "New"}]}, True),
    ("performance_day_infos", {"timeline_rows": [{"content": "a"}, {"content": "b"}], "timeline": "a\nb"},
     {"timeline_rows": [{"content": "b", "sort_order": 1}], "timeline": "b"}, False),
    ("performance_day_infos", {"assignments_rows": [{"role": "a"}, {"role": "b"}]},
     {"assignments_rows": [{"role": "b"}, {"role": "a"}]}, True),
])
def test_visible_content_diff(collection, before, after, expected):
    assert repo.row_changed(collection, before, after) is expected


def test_recording_replacement_uses_storage_time():
    old = [{"object_name": "track", "updated_at": "2026-08-01T01:00:00Z"}]
    assert repo.recording_changed(old, [{"object_name": "new"}])
    assert repo.recording_changed(old, [{"object_name": "track", "modified_at": "2026-08-01T02:00:00Z"}])
    assert not repo.recording_changed(old, [{"object_name": "track", "modified_at": "2026-08-01T01:00:00Z"}])
    assert not repo.recording_changed(old, [{"object_name": "track", "modified_at": "bad"}])
    assert not repo.recording_changed(old, [])


def test_new_expires_at_168_hours_and_requires_a_newer_update(monkeypatch):
    now = datetime(2026, 8, 8, tzinfo=timezone.utc)
    just_inside = now - timedelta(hours=168) + timedelta(microseconds=1)
    boundary = now - timedelta(hours=168)
    monkeypatch.setattr(service, "db_data_enabled", lambda: True)
    monkeypatch.setattr(repo, "principal_key", lambda: "viewer")
    monkeypatch.setattr(repo, "load_updates", lambda _: (now, [
        ("member-event", just_inside, None),
        ("member-schedule", boundary, None),
        ("member-recording", now, now),
        ("member-sheet", now, now - timedelta(microseconds=1)),
    ]))
    badges = service.list_new_screens({})["screens"]
    assert [badge["key"] for badge in badges] == ["member-event", "member-sheet"]
    assert datetime.fromisoformat(badges[0]["expires_at"]) == now + timedelta(microseconds=1)


def test_worker_context_and_auth_result(principal, monkeypatch):
    monkeypatch.setattr(auth_service, "db_data_enabled", lambda: True)
    device_lookup = Mock(return_value={"member_id": 1})
    member_lookup = Mock(return_value={
        "id": 1, "created_at": "2026-08-01T09:00:00+09:00", "permission": "一般",
    })
    monkeypatch.setattr(auth_service, "db_load_auth_device", device_lookup)
    monkeypatch.setattr(auth_service, "db_load_member", member_lookup)
    result = copy_context().run(auth_service._device_auth_record, "device")
    assert result["member_id"] == 1
    device_lookup.assert_called_once_with("device")
    member_lookup.assert_called_once_with(1)
    assert repo.principal_key() == "member:1:2026-08-01T00:00:00.000000+00:00"
    token = set_portal_principal_context()
    try:
        device_lookup.side_effect = RuntimeError("database unavailable")
        monkeypatch.setattr(auth_service, "fallback_auth_device", lambda _: result)
        assert auth_service._device_auth_record("device") is result
        assert get_portal_principal() is None
    finally:
        reset_portal_principal_context(token)
    assert get_portal_principal().member_id == 1


def test_api_auth_errors_visibility_and_db_fallback(monkeypatch):
    app = FastAPI()
    configure_middlewares(app, environ={})
    app.include_router(router)
    client = TestClient(app)
    endpoint = "/api/portal-updates"
    response = client.get(endpoint)
    assert response.status_code == 401
    assert response.headers["Cache-Control"] == "no-store"
    response = client.post(endpoint + "/member-intro/open", json={"opened_at": "2026-08-01T00:00:00Z"})
    assert response.status_code == 401
    assert response.headers["Cache-Control"] == "no-store"

    def authenticated():
        assert get_portal_principal() is None
        register_portal_principal(PortalPrincipal(1, "2026-08-01T00:00:00Z", False))
        return {"permission": "エキストラ", "member_name": "private"}

    app.dependency_overrides[get_device_auth] = authenticated
    opened = {"opened_at": "2026-08-01T00:00:00Z"}
    assert client.post(endpoint + "/unknown/open", json=opened).status_code == 404
    for value in ["2026-08-01T00:00:00", "bad"]:
        assert client.post(endpoint + "/member-intro/open", json={"opened_at": value}).status_code == 422
    monkeypatch.setattr(service, "db_data_enabled", lambda: False)
    assert client.get(endpoint).json() == {"server_time": None, "screens": []}
    assert client.post(endpoint + "/member-intro/open", json=opened).json() == {"recorded": False}

    monkeypatch.setattr(service, "db_data_enabled", lambda: True)
    now = datetime(2026, 8, 2, tzinfo=timezone.utc)
    monkeypatch.setattr(repo, "load_updates", lambda _: (now, [
        ("member-event", now, None), ("member-date-adjustment", now, None),
        ("member-intro", now - timedelta(days=1), None), ("member-sheet", now - timedelta(days=7), None),
    ]))
    data = client.get(endpoint).json()
    assert set(data) == {"server_time", "screens"}
    assert len(data["screens"]) == 1
    assert data["screens"][0]["key"] == "member-intro"
    assert set(data["screens"][0]) == {"key", "updated_at", "expires_at"}
    assert client.post(endpoint + "/member-event/open", json=opened).json() == {"recorded": False}

    def failed(*_):
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(repo, "load_updates", failed)
    monkeypatch.setattr(repo, "save_opened", failed)
    assert client.get(endpoint).json() == {"server_time": None, "screens": []}
    assert client.post(endpoint + "/member-intro/open", json=opened).json() == {"recorded": False}

    def expired():
        raise HTTPException(403)

    app.dependency_overrides[get_device_auth] = expired
    assert client.post(endpoint + "/member-intro/open", json=opened).status_code == 403
