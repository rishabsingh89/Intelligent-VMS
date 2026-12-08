"""Regression coverage for production request validation and export lifetime."""

from pathlib import Path
from threading import BoundedSemaphore
from types import SimpleNamespace

import anyio
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.services import downloads
from backend.tests.test_recordings import client, settings, sign_in


@pytest.mark.parametrize("field", ["full_name", "email", "role_id", "is_active"])
def test_user_patch_rejects_explicit_null(client, field):
    sign_in(client)
    headers = {"X-VMS-Request": "1"}
    created = client.post("/api/users", headers=headers, json={
        "full_name": "Test Viewer", "username": "testviewer", "email": "viewer@example.com",
        "password": "long-test-password", "role_id": "viewer",
    })
    assert created.status_code == 201
    user = created.json()
    response = client.patch(f"/api/users/{user['id']}", headers=headers, json={field: None})
    assert response.status_code == 422
    saved = next(item for item in client.get("/api/users").json() if item["id"] == user["id"])
    assert saved[field] == user[field]


def test_production_logout_clears_the_secure_session_cookie(settings):
    settings.update(internal_test_tools=False, secure_cookie=True)
    with TestClient(create_app(settings), base_url="https://testserver") as connection:
        connection.app.state.resource_guard = SimpleNamespace(snapshot=lambda: {
            "admit_new": True, "optional_processing": True, "level": "normal",
            "thresholds": [75, 80, 85], "unknown": [], "host_telemetry_stale": False})
        login = connection.post("/api/auth/login", json={
            "username": "admin", "password": "test-operator-password",
        }, headers={"X-VMS-Request": "1"})
        assert login.status_code == 200
        issued = login.headers["set-cookie"].lower()
        assert "httponly" in issued and "secure" in issued and "samesite=strict" in issued
        logout = connection.post("/api/auth/logout", headers={"X-VMS-Request": "1"})
        assert logout.status_code == 200
        cleared = logout.headers["set-cookie"].lower()
        assert "max-age=0" in cleared
        assert "httponly" in cleared and "secure" in cleared and "samesite=strict" in cleared
        assert connection.get("/api/auth/session").status_code == 401


def test_user_names_cannot_be_whitespace(client):
    sign_in(client)
    headers = {"X-VMS-Request": "1"}
    response = client.post("/api/users", headers=headers, json={
        "full_name": "   ", "username": "testviewer", "email": "viewer@example.com",
        "password": "long-test-password", "role_id": "viewer",
    })
    assert response.status_code == 422
    user = client.get("/api/auth/session").json()
    assert client.patch(f"/api/users/{user['id']}", headers=headers,
                        json={"full_name": " \t "}).status_code == 422


@pytest.fixture
def export_source(tmp_path, monkeypatch):
    source = tmp_path / "clip.mp4"
    source.write_bytes(b"test source")
    monkeypatch.setattr(downloads, "EXPORT_SLOTS", BoundedSemaphore(1))
    def remux(command, **kwargs):
        Path(command[-1]).write_bytes(b"test export")
    monkeypatch.setattr(downloads.subprocess, "run", remux)
    return tmp_path, [{"relative_path": source.name}]


@pytest.mark.parametrize("disconnect", [False, True])
def test_export_slot_and_tempfile_live_until_response_finishes(export_source, disconnect):
    root, rows = export_source
    response = downloads.recording_download(root, rows, "test", "mkv")
    output = Path(response.path)
    async def serve():
        async def receive():
            return {"type": "http.disconnect"}
        async def send(message):
            if disconnect:
                raise OSError("client disconnected")
        await response({"type": "http", "method": "GET", "headers": []}, receive, send)
    try:
        with pytest.raises(HTTPException) as busy:
            downloads.recording_download(root, rows, "second", "mkv")
        assert busy.value.status_code == 503
    finally:
        if disconnect:
            with pytest.raises(OSError):
                anyio.run(serve)
        else:
            anyio.run(serve)
    assert not output.exists()
    assert downloads.EXPORT_SLOTS.acquire(blocking=False)
    downloads.EXPORT_SLOTS.release()


def test_export_rejects_insufficient_temp_space(export_source, monkeypatch):
    root, rows = export_source
    monkeypatch.setattr(downloads.shutil, "disk_usage", lambda _: SimpleNamespace(free=0))
    with pytest.raises(HTTPException) as failure:
        downloads.recording_download(root, rows, "test", "mkv")
    assert failure.value.status_code == 507
    assert downloads.EXPORT_SLOTS.acquire(blocking=False)
    downloads.EXPORT_SLOTS.release()
