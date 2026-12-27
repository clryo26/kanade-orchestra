from __future__ import annotations

import pytest
from fastapi import HTTPException

from src.backend import auth_api
from src.backend.core.auth_dependencies import get_admin_device_auth
from src.backend.services import password_reset_service as service
from src.backend.services.security_service import hash_password


BASE = "/api/auth/password-reset"
PRIVATE_INPUT = "test-input-must-not-be-returned"


@pytest.mark.parametrize("path,payload", [
    ("/status", {"device_id": {"value": PRIVATE_INPUT}}),
    ("/requests", {"device_id": "browser", "name": [PRIVATE_INPUT]}),
    ("/complete", {"device_id": "browser", "method": PRIVATE_INPUT,
                   "version": "bad", "password": PRIVATE_INPUT}),
])
def test_reset_validation_is_private(client, caplog, path, payload):
    response = client.post(BASE + path, json=payload)
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert PRIVATE_INPUT not in response.text
    assert PRIVATE_INPUT not in caplog.text


@pytest.mark.parametrize("url,method", [
    (BASE + "/requests", "GET"), ("/api/members/1/reset-password", "POST"),
])
@pytest.mark.parametrize("status", [401, 403, 503])
def test_manager_dependency_errors_are_private(client, monkeypatch, caplog, url, method, status):
    def fail():
        if status != 503:
            raise HTTPException(status, "Denied")
        raise RuntimeError(PRIVATE_INPUT)

    monkeypatch.setitem(client.app.dependency_overrides, get_admin_device_auth, fail)
    response = client.request(method, url)
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    assert PRIVATE_INPUT not in response.text
    assert PRIVATE_INPUT not in caplog.text


def test_json_mode_has_no_reset_requests(client):
    response = client.post(BASE + "/status", json={"device_id": "browser"})
    assert response.json() == {"state": "none", "requests_available": False}
    assert response.headers["cache-control"] == "no-store"
    response = client.post(BASE + "/requests", json={"device_id": "browser", "name": "Member"})
    assert response.status_code == 503
    assert response.json() == {"detail": service.UNAVAILABLE}


def test_reset_does_not_echo_db_error(client, monkeypatch, caplog):
    def fail(*args):
        raise RuntimeError(PRIVATE_INPUT)

    monkeypatch.setattr(service, "status", fail)
    response = client.post(BASE + "/status", json={"device_id": "browser"})
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert PRIVATE_INPUT not in response.text
    assert PRIVATE_INPUT not in caplog.text
    assert "RuntimeError" in caplog.text


@pytest.mark.parametrize(("ua", "expected"), [
    ("Mozilla/5.0 (iPhone; CPU iPhone OS)", "iPhone"),
    ("Mozilla/5.0 (iPad; CPU OS)", "iPad"),
    ("Mozilla/5.0 (Linux; Android 14)", "Android"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X)", "PC"),
    ("unknown", "その他"),
])
def test_device_type(ua, expected):
    assert service.device_type(ua) == expected


def test_c_completion_uses_existing_session_fallback(client, monkeypatch):
    member = {"id": 1, "name": "団員", "permission": "一般"}
    remembered = []
    monkeypatch.setattr(service, "complete", lambda store, key, method, version, pw, build: (build(member), False))

    def fail(*args, **kwargs):
        raise RuntimeError("device storage failure")

    monkeypatch.setattr(auth_api, "save_auth_device", fail)
    monkeypatch.setattr(auth_api, "remember_auth_device", remembered.append)
    response = client.post(BASE + "/complete", json={
        "device_id": "browser", "method": "request", "version": "fixture",
        "password": "new", "member_id": 999, "name": "untrusted",
    })
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["auth_device_fallback"] is True
    assert response.json()["member_id"] == 1
    assert remembered[0]["device_id"] == "browser"


@pytest.mark.parametrize("body", [
    {"request_id": 1}, {"requested_at": "2026-12-27T12:00:00+09:00"},
])
def test_admin_approval_requires_both_fields(client, seed_device_fn, admin_headers_fixture, body):
    seed_device_fn(device_id="dev-admin", permission="管理者")
    response = client.post("/api/members/1/reset-password", headers=admin_headers_fixture, json=body)
    assert response.status_code == 400
    assert response.headers["cache-control"] == "no-store"


def test_regular_member_cannot_list_or_approve(client, seed_device_fn):
    seed_device_fn(device_id="general", permission="一般")
    headers = {"X-Device-Id": "general"}
    for response in [
        client.get(BASE + "/requests", headers=headers),
        client.post("/api/members/1/reset-password", headers=headers),
    ]:
        assert response.status_code == 403
        assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("method,url", [
    ("GET", BASE + "/requests"), ("POST", "/api/members/1/reset-password"),
])
def test_unauthenticated_request_cannot_list_or_approve(client, method, url):
    response = client.request(method, url)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


def test_approval_validation_redacts_input(client, seed_device_fn, admin_headers_fixture, caplog):
    seed_device_fn(device_id="dev-admin", permission="管理者")
    response = client.post("/api/members/1/reset-password", headers=admin_headers_fixture, json={
        "request_id": PRIVATE_INPUT, "requested_at": PRIVATE_INPUT,
    })
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert PRIVATE_INPUT not in response.text
    assert PRIVATE_INPUT not in caplog.text


def test_approval_rejects_invalid_timestamp_without_echoing_it(client, seed_device_fn, admin_headers_fixture, caplog):
    seed_device_fn(device_id="dev-admin", permission="管理者")
    response = client.post("/api/members/1/reset-password", headers=admin_headers_fixture, json={
        "request_id": 1, "requested_at": PRIVATE_INPUT,
    })
    assert response.status_code == 422
    assert response.json() == {"detail": "requested_at: invalid datetime format"}
    assert response.headers["cache-control"] == "no-store"
    assert PRIVATE_INPUT not in caplog.text


def test_login_continues_when_cancellation_cannot_open_its_transaction(client, backend_env, monkeypatch, caplog):
    backend_env.save_json_data("members", [{
        "id": 1, "name": "Member", "part": "Vn", "permission": "一般", "password": hash_password("old"),
    }])
    store = service.PostgresRowStore()

    def unavailable():
        raise RuntimeError(PRIVATE_INPUT)

    monkeypatch.setattr(store, "transaction", unavailable)
    monkeypatch.setattr(backend_env, "row_store", lambda: store)
    response = client.post("/api/auth/portal-login", json={
        "device_id": "browser", "name": "Member", "part": "Vn", "password": " old ",
    })
    assert response.status_code == 200
    assert response.json()["authenticated"] is True
    assert response.json()["auth_device_fallback"] is False
    assert "portal-login password reset RuntimeError" in caplog.text
    assert PRIVATE_INPUT not in caplog.text


@pytest.mark.parametrize("kind,operation,body", [
    ("requests", "request_reset", {"device_id": "private-device", "name": "private-name"}),
    ("complete", "complete", {
        "device_id": "private-device", "method": "request",
        "version": "2026-12-27T12:00:00+09:00", "password": "private-password",
    }),
])
def test_post_reset_db_errors_redact_all_inputs(client, monkeypatch, caplog, kind, operation, body):
    class DatabaseUnavailable(Exception):
        pass

    private_values = [value for value in body.values() if value.startswith("private-")]

    def fail(*args):
        raise DatabaseUnavailable(" ".join(private_values))

    monkeypatch.setattr(service, operation, fail)
    response = client.post(f"{BASE}/{kind}", json=body)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "DatabaseUnavailable" in caplog.text
    for value in private_values:
        assert value not in response.text
        assert value not in caplog.text
