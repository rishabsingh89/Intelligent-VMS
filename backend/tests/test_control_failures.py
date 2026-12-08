"""Fault/race regressions for camera control and privileged account changes."""

from contextlib import contextmanager
import pytest
from sqlalchemy import select, update

from backend.app.models.recordings import rtsp_cameras
from backend.app.models.users import users
from backend.tests.test_recordings import client, settings, sign_in


HEADERS = {"X-VMS-Request": "1"}


def unavailable(_camera_id):
    raise RuntimeError("private media-server details")


def test_media_outage_on_connection_edit_preserves_existing_recording_intent(client, monkeypatch):
    sign_in(client)
    camera = client.post("/api/cameras/rtsp", headers=HEADERS,
                         json={"name": "Gate", "url": "rtsp://192.168.1.9/live"}).json()
    engine = client.app.state.engine
    monkeypatch.setattr(client.app.state.stream_hub, "restart", unavailable)
    result = client.put(f"/api/cameras/{camera['id']}/address", headers=HEADERS, json={"address": "192.168.1.10"})
    assert result.status_code == 200
    assert "reconnection is pending" in result.json()["warning"]
    assert "private" not in result.text
    with engine.connect() as connection:
        assert connection.execute(select(rtsp_cameras.c.status)).scalar_one() == "running"


def test_failed_media_delete_is_retryable(client, monkeypatch):
    sign_in(client)
    camera = client.post("/api/cameras/rtsp", headers=HEADERS,
                         json={"name": "Gate", "url": "rtsp://192.168.1.9/live"}).json()
    endpoint = f"/api/cameras/{camera['id']}"
    monkeypatch.setattr(client.app.state.stream_hub, "stop", unavailable)
    result = client.delete(endpoint, headers=HEADERS)
    assert result.status_code == 503
    assert "private" not in result.text
    with client.app.state.engine.connect() as connection:
        assert connection.execute(select(rtsp_cameras.c.status)).scalar_one() == "deleting"
    assert client.put(endpoint + "/address", headers=HEADERS, json={"address": "192.168.1.10"}).status_code == 409
    monkeypatch.setattr(client.app.state.stream_hub, "stop", lambda _: None)
    assert client.delete(endpoint, headers=HEADERS).status_code == 200
    with client.app.state.engine.connect() as connection:
        assert connection.execute(select(rtsp_cameras)).first() is None


@pytest.mark.parametrize("operation", ["password", "update"])
def test_target_promotion_invalidates_pending_admin_write(client, monkeypatch, operation):
    sign_in(client)
    target = client.post("/api/users", headers=HEADERS, json={
        "full_name": "Target", "username": "target", "email": "target@example.com",
        "password": "original-target-password", "role_id": "viewer",
    }).json()
    engine = client.app.state.engine
    with engine.begin() as connection:
        connection.execute(update(users).where(users.c.username == "admin").values(role_id="administrator"))
        original_hash = connection.execute(select(users.c.password_hash).where(users.c.id == target["id"])).scalar_one()
    begin = engine.begin
    promoted = False

    @contextmanager
    def promote_before_write():
        nonlocal promoted
        if not promoted:
            promoted = True
            with begin() as connection:
                connection.execute(update(users).where(users.c.id == target["id"]).values(role_id="super_administrator"))
        with begin() as connection:
            yield connection

    monkeypatch.setattr(engine, "begin", promote_before_write)
    endpoint = f"/api/users/{target['id']}"
    if operation == "password":
        response = client.post(endpoint + "/password", headers=HEADERS, json={"password": "attacker-new-password"})
    else:
        response = client.patch(endpoint, headers=HEADERS, json={"full_name": "Unauthorized edit"})
    assert response.status_code == 409
    with engine.connect() as connection:
        saved = connection.execute(select(users).where(users.c.id == target["id"])).mappings().one()
        assert saved["role_id"] == "super_administrator"
        assert saved["full_name"] == "Target"
        assert saved["password_hash"] == original_hash
