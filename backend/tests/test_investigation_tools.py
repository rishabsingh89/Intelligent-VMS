import hashlib
import os
from pathlib import Path
from types import SimpleNamespace
import time
import tracemalloc
from uuid import uuid4

from fastapi import HTTPException
import pytest
from sqlalchemy import delete, select, update

from backend.app.models.recordings import segments, videos
from backend.app.models.users import audit_logs, role_permissions, roles, user_sessions, users
from backend.app.services.authentication import issue_token, read_token
from backend.app.services import integrity
from backend.tests.test_operator_workflows import env, WRITE


def extra_session(env, owner="admin", **changes):
    row = {"id": str(uuid4()), "user_id": env.ids[owner], "created_at": time.time(), "expires_at": time.time() + 3600, **changes}
    with env.engine.begin() as connection:
        connection.execute(user_sessions.insert().values(**row))
    return row, issue_token(env.client.app.state.settings["session_secret"], row["user_id"], row["id"])


@pytest.mark.parametrize("identity", ["admin", "viewer", "denied"])
def test_sessions_are_own_account_tools_not_admin_only(env, identity):
    other, _ = extra_session(env, identity)
    extra_session(env, "other")
    response = env.as_user(identity).get("/api/auth/sessions?limit=1")
    assert response.status_code == 200
    assert response.json()["has_more"] is True
    rows = response.json()["items"] + env.client.get("/api/auth/sessions?limit=1&offset=1").json()["items"]
    assert len(rows) == 2 and sum(row["current"] for row in rows) == 1
    assert other["id"] in [row["id"] for row in rows]
    assert set(rows[0]) == {"id", "created_at", "expires_at", "current"}
    assert "token" not in response.text and "user_id" not in response.text


def test_session_access_validation_and_expiry(env):
    assert env.as_user(None).get("/api/auth/sessions").status_code == 401
    expired, _ = extra_session(env, expires_at=1)
    env.as_user("admin")
    assert expired["id"] not in str(env.client.get("/api/auth/sessions").json())
    for query in ("limit=0", "limit=101", "offset=-1", "offset=10001", "limit=invalid"):
        assert env.client.get("/api/auth/sessions?" + query).status_code == 422


def test_revoke_one_requires_header_and_owner_and_revokes_real_jwt(env):
    row, token = extra_session(env)
    alien, _ = extra_session(env, "other")
    env.as_user("admin")
    assert env.client.delete(f"/api/auth/sessions/{row['id']}").status_code == 403
    assert env.client.delete(f"/api/auth/sessions/{alien['id']}", headers=WRITE).status_code == 404
    current = read_token(env.client.app.state.settings["session_secret"], env.cookies["admin"])["jti"]
    assert env.client.delete(f"/api/auth/sessions/{current}", headers=WRITE).status_code == 409
    assert env.client.delete(f"/api/auth/sessions/{row['id']}", headers=WRITE).status_code == 200
    assert env.client.get("/api/auth/session").status_code == 200
    env.client.cookies.clear()
    env.client.cookies.set("vms_session", token)
    assert env.client.get("/api/auth/session").status_code == 401
    with env.engine.connect() as connection:
        assert connection.execute(select(user_sessions.c.id).where(user_sessions.c.id == alien["id"])).scalar()
        assert connection.execute(select(audit_logs.c.action).where(audit_logs.c.action.like("session_revoked:%"))).scalar()


def test_revoke_others_is_owned_idempotent_and_keeps_current(env):
    extra_session(env); extra_session(env)
    alien, _ = extra_session(env, "other")
    assert env.client.post("/api/auth/sessions/revoke-others").status_code == 403
    assert env.client.post("/api/auth/sessions/revoke-others", headers=WRITE).json() == {"revoked": 2}
    assert env.client.post("/api/auth/sessions/revoke-others", headers=WRITE).json() == {"revoked": 0}
    assert env.client.get("/api/auth/session").status_code == 200
    with env.engine.connect() as connection:
        assert connection.execute(select(user_sessions.c.id).where(user_sessions.c.id == alien["id"])).scalar()


@pytest.fixture
def files(env):
    root = env.client.app.state.settings["storage"]
    data = [b"known first original clip", b"known second original clip"]
    rows = [dict(id=str(uuid4()), video_id=env.video, number=i + 1, start_seconds=i * 30,
                 end_seconds=(i + 1) * 30, duration_seconds=30, bytes=len(content),
                 relative_path=f"clip-{i}.mp4") for i, content in enumerate(data)]
    for row, content in zip(rows, data):
        (root / row["relative_path"]).write_bytes(content)
    with env.engine.begin() as connection:
        connection.execute(segments.insert(), rows)
    env.client.app.state.resource_guard = SimpleNamespace(snapshot=lambda: {"optional_processing": True})
    return root, rows, data


def test_integrity_exact_hashes_metadata_audit_and_no_sensitive_paths(env, files):
    root, rows, data = files
    result = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
    assert result.status_code == 200, result.text
    report = result.json()
    assert report["algorithm"] == "SHA-256" and report["total_bytes"] == sum(map(len, data))
    assert [row["sha256"] for row in report["segments"]] == [hashlib.sha256(value).hexdigest() for value in data]
    assert report["segments"][0]["download_name"] == f"clip-{rows[0]['id']}.mp4"
    assert report["recording"]["id"] == env.video
    assert "relative_path" not in result.text and "source_encrypted" not in result.text and str(root) not in result.text
    assert "not a digital signature" in report["scope"]
    with env.engine.connect() as connection:
        assert connection.execute(select(audit_logs.c.action).where(audit_logs.c.action == f"recording_files_checked:{env.video}")).scalar()


@pytest.mark.parametrize("identity,headers,code", [(None, WRITE, 401), ("viewer", WRITE, 403), ("denied", WRITE, 403), ("admin", {}, 403)])
def test_integrity_authorization(env, files, identity, headers, code):
    assert env.as_user(identity).post(f"/api/videos/{env.video}/integrity", headers=headers).status_code == code


def test_integrity_management_does_not_bypass_recording_read(env, files):
    with env.engine.begin() as connection:
        connection.execute(roles.insert().values(id="manage_without_read", display_name="Manage without footage access"))
        connection.execute(role_permissions.insert().values(role_id="manage_without_read", permission_id="recording.manage"))
        connection.execute(update(users).where(users.c.id == env.ids["admin"]).values(role_id="manage_without_read"))
    assert env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE).status_code == 403


@pytest.mark.parametrize("status", ["processing", "queued", "failed"])
def test_integrity_requires_completed_recording(env, files, status):
    with env.engine.begin() as connection:
        connection.execute(update(videos).where(videos.c.id == env.video).values(status=status))
    assert env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE).status_code == 409


def test_integrity_missing_file_and_changed_size_no_partial_report(env, files):
    root, rows, _ = files
    (root / rows[1]["relative_path"]).unlink()
    result = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
    assert result.status_code == 404 and "sha256" not in result.text, result.text
    (root / rows[1]["relative_path"]).write_bytes(b"changed")
    result = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
    assert result.status_code == 409 and "sha256" not in result.text
    assert integrity.CHECK_SLOTS.acquire(False)
    integrity.CHECK_SLOTS.release()


def test_integrity_blocks_escape_nonregular_and_resource_pressure(env, files):
    root, rows, _ = files
    with pytest.raises(HTTPException) as outside:
        integrity.original_checksums(root, [{**rows[0], "relative_path": str(root.parent)}])
    assert outside.value.status_code == 404
    with pytest.raises(HTTPException):
        integrity.original_checksums(root, [{**rows[0], "relative_path": "."}])
    env.client.app.state.resource_guard = SimpleNamespace(snapshot=lambda: {"optional_processing": False})
    response = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
    assert response.status_code == 503 and response.headers["retry-after"] == "30"


def test_integrity_busy_limits_and_deadline(env, files, monkeypatch):
    root, rows, _ = files
    assert integrity.CHECK_SLOTS.acquire(False)
    try:
        response = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
        assert response.status_code == 503 and response.headers["retry-after"] == "10"
    finally:
        integrity.CHECK_SLOTS.release()
    monkeypatch.setattr(integrity, "MAX_BYTES", 1)
    with pytest.raises(HTTPException) as large:
        integrity.original_checksums(root, rows)
    assert large.value.status_code == 413
    monkeypatch.setattr(integrity, "MAX_BYTES", 1000)
    monkeypatch.setattr(integrity, "MAX_SECONDS", -1)
    with pytest.raises(HTTPException) as deadline:
        integrity.original_checksums(root, rows)
    assert deadline.value.status_code == 503


def test_integrity_detects_mutation_during_hash(env, files, monkeypatch):
    root, rows, _ = files
    original_sha = integrity.hashlib.sha256
    class ChangingDigest:
        def __init__(self): self.digest = original_sha()
        def update(self, data):
            (root / rows[0]["relative_path"]).write_bytes(b"a changed file during read")
            self.digest.update(data)
        def hexdigest(self): return self.digest.hexdigest()
    monkeypatch.setattr(integrity.hashlib, "sha256", ChangingDigest)
    with pytest.raises(HTTPException) as changed:
        integrity.original_checksums(root, rows)
    assert changed.value.status_code == 409


def test_integrity_accepts_unchanged_file_with_distinct_creation_and_modified_times(env, files):
    root, rows, data = files
    for row in rows:
        path = root / row["relative_path"]
        os.utime(path, (time.time() - 1000, time.time() - 1000))
    report = integrity.original_checksums(root, rows)
    assert report[0]["sha256"] == hashlib.sha256(data[0]).hexdigest()


def test_export_request_audits_preserve_existing_read_permission(env, files):
    _, rows, _ = files
    assert env.as_user("viewer").get(f"/api/segments/{rows[0]['id']}/download").status_code == 200
    with env.engine.connect() as connection:
        assert connection.execute(select(audit_logs.c.actor_user_id).where(
            audit_logs.c.action == f"clip_export_requested:{rows[0]['id']}:mp4")).scalar() == env.ids["viewer"]


def test_many_sessions_return_bounded_deterministic_pages(env):
    now = time.time()
    with env.engine.begin() as connection:
        connection.execute(user_sessions.insert(), [{"id": str(uuid4()), "user_id": env.ids["admin"],
            "created_at": now + i, "expires_at": now + 3600} for i in range(250)])
    first = env.client.get("/api/auth/sessions?limit=25").json()
    second = env.client.get("/api/auth/sessions?limit=25&offset=25").json()
    assert len(first["items"]) == len(second["items"]) == 25
    assert first["has_more"] and not ({row["id"] for row in first["items"]} & {row["id"] for row in second["items"]})
    last = env.client.get("/api/auth/sessions?limit=25&offset=250").json()
    assert len(last["items"]) == 1 and last["has_more"] is False


def test_integrity_streams_without_loading_whole_clip(env, files):
    root, rows, _ = files
    block = b"x" * 1024**2
    path = root / "large-original.mp4"
    with path.open("wb") as target:
        for _ in range(8): target.write(block)
    row = {**rows[0], "relative_path": path.name, "bytes": path.stat().st_size}
    tracemalloc.start()
    try:
        report = integrity.original_checksums(root, [row])
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert report[0]["bytes"] == 8 * 1024**2
    assert peak < 4 * 1024**2, f"Unexpected whole-file allocation: {peak} bytes"


def test_integrity_rejects_retention_race_and_audits_failure(env, files, monkeypatch):
    from backend.app.api import investigation_tools
    original = investigation_tools.original_checksums
    def expire(root, rows):
        result = original(root, rows)
        with env.engine.begin() as connection:
            connection.execute(delete(videos).where(videos.c.id == env.video))
        return result
    monkeypatch.setattr(investigation_tools, "original_checksums", expire)
    response = env.client.post(f"/api/videos/{env.video}/integrity", headers=WRITE)
    assert response.status_code == 409 and "sha256" not in response.text
    with env.engine.connect() as connection:
        assert connection.execute(select(audit_logs.c.action).where(
            audit_logs.c.action == f"recording_check_failed:{env.video}")).scalar()
