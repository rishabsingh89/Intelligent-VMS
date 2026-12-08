"""Schedule boundaries, permissions, durable policies and recorder transitions."""

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError
from sqlalchemy import select, update

from backend.app.models.recording_policy import recording_policies
from backend.app.models.recordings import rtsp_cameras
from backend.app.models.users import users
from backend.app.services.recording_policy import RecordingPolicy, policy_is_active, partition_recording_cameras
from backend.tests.test_recordings import client, settings, sign_in
from services.recording_engine import rtsp_recorder


HEADERS = {"X-VMS-Request": "1"}


def timestamp(value):
    return datetime.fromisoformat(value).timestamp()


def scheduled(zone="UTC", days=None, start=540, end=1020):
    return {"mode": "scheduled", "timezone": zone,
            "windows": [{"days": [0] if days is None else days, "start_minute": start, "end_minute": end}]}


@pytest.mark.parametrize("instant,expected", [
    ("2026-11-30T08:59:59+00:00", False),
    ("2026-11-30T09:00:00+00:00", True),
    ("2026-11-30T16:59:59+00:00", True),
    ("2026-11-30T17:00:00+00:00", False),
    ("2026-12-01T10:00:00+00:00", False),
])
def test_schedule_start_inclusive_end_exclusive(instant, expected):
    assert policy_is_active(scheduled(), timestamp(instant)) is expected


def test_timezone_and_dst_use_local_wall_time():
    assert policy_is_active(scheduled("Asia/Kolkata"), timestamp("2026-11-30T03:30:00+00:00"))
    policy = scheduled("America/New_York", days=[6], start=60, end=120)
    # Both occurrences of 01:30 during autumn fallback are inside the window.
    assert policy_is_active(policy, timestamp("2026-11-01T05:30:00+00:00"))
    assert policy_is_active(policy, timestamp("2026-11-01T06:30:00+00:00"))
    assert not policy_is_active(policy, timestamp("2026-11-01T07:00:00+00:00"))
    # A skipped spring wall-clock interval never activates.
    missing = scheduled("America/New_York", days=[6], start=120, end=180)
    assert not policy_is_active(missing, timestamp("2026-03-08T07:30:00+00:00"))


@pytest.mark.parametrize("policy", [
    scheduled("not/a/timezone"), scheduled(days=[7]), scheduled(days=[True]),
    scheduled(days=[0, 0]), scheduled(start=900, end=600), scheduled(start=0, end=0),
    scheduled(start=0, end=1441), {"mode": "motion"},
    {**scheduled(), "windows": scheduled()["windows"] * 2},
])
def test_invalid_policies_rejected(policy):
    with pytest.raises(ValidationError):
        RecordingPolicy.model_validate(policy)


def new_camera(client):
    return client.post("/api/cameras/rtsp", headers=HEADERS,
                       json={"name": "Scheduled gate", "url": "rtsp://192.168.1.9/live"}).json()["id"]


def test_policy_api_persists_without_stopping_live_camera(client):
    sign_in(client)
    camera_id = new_camera(client)
    endpoint = f"/api/cameras/{camera_id}/recording-policy"
    assert client.get(endpoint).json()["mode"] == "continuous"
    engine = client.app.state.engine
    with engine.begin() as connection:
        connection.execute(update(rtsp_cameras).where(rtsp_cameras.c.id == camera_id).values(status="running"))
    policy = {"mode": "scheduled", "timezone": "UTC", "windows": []}
    assert client.put(endpoint, json=policy).status_code == 403
    saved = client.put(endpoint, headers=HEADERS, json=policy)
    assert saved.status_code == 200 and saved.json()["active_now"] is False
    assert client.get(endpoint).json()["windows"] == []
    camera = client.get("/api/cameras").json()[0]
    assert camera["status"] == "running" and camera["recording_status"] == "scheduled_idle"
    assert client.get("/api/stream-access", headers={"X-Original-URI": f"/live/{camera_id}/segment.mp4"}).status_code == 204
    assert partition_recording_cameras(engine, {camera_id}) == (set(), {camera_id})
    assert client.put(endpoint, headers=HEADERS, json={"mode": "continuous"}).json()["active_now"] is True
    assert partition_recording_cameras(engine, {camera_id}) == ({camera_id}, set())
    assert client.delete(f"/api/cameras/{camera_id}", headers=HEADERS).status_code == 200
    with engine.connect() as connection:
        assert connection.execute(select(recording_policies)).first() is None


def test_policy_rbac_and_validation(client):
    assert client.get("/api/cameras/missing/recording-policy").status_code == 401
    sign_in(client)
    camera_id = new_camera(client)
    endpoint = f"/api/cameras/{camera_id}/recording-policy"
    assert client.put(endpoint, headers=HEADERS, json=scheduled(start=900, end=600)).status_code == 422
    assert client.get("/api/cameras/missing/recording-policy").status_code == 404
    with client.app.state.engine.begin() as connection:
        connection.execute(update(users).where(users.c.username == "admin").values(role_id="viewer"))
    assert client.get(endpoint).status_code == 200
    assert client.put(endpoint, headers=HEADERS, json=scheduled()).status_code == 403


def test_supervisor_closes_segment_then_resumes_at_next_window(client, tmp_path, monkeypatch):
    sign_in(client)
    camera_id = new_camera(client)
    engine = client.app.state.engine
    with engine.begin() as connection:
        connection.execute(update(rtsp_cameras).where(rtsp_cameras.c.id == camera_id).values(status="running"))
        connection.execute(recording_policies.insert().values(camera_id=camera_id, updated_at=0,
            **scheduled(start=540, end=541)))

    class Clock:
        cycles = 0
        def is_set(self): return self.cycles >= 3
        def wait(self, _): self.cycles += 1

    clock = Clock()
    partition = partition_recording_cameras
    instants = ["2026-11-30T09:00:00+00:00", "2026-11-30T09:01:00+00:00", "2026-12-07T09:00:00+00:00"]
    monkeypatch.setattr(rtsp_recorder, "partition_recording_cameras", lambda e, ids: partition(e, ids, timestamp(instants[clock.cycles])))
    monkeypatch.setattr(rtsp_recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": True}))
    monkeypatch.setattr(rtsp_recorder, "recover_completed_segments", lambda *args: None)
    monkeypatch.setattr(rtsp_recorder, "publish_completed", lambda *args: None)
    starts, stops = [], []

    def start(*args):
        starts.append(clock.cycles)
        return {"process": SimpleNamespace(poll=lambda: None), "marker": Mock(), "run_dir": tmp_path,
                "last_frame": 0, "started_at": rtsp_recorder.time.time(), "health_dirty": False}

    monkeypatch.setattr(rtsp_recorder, "start_recorder", start)
    monkeypatch.setattr(rtsp_recorder, "stop_recorder", lambda *args: stops.append(clock.cycles))
    rtsp_recorder.supervise(engine, {"storage": tmp_path, "min_free_bytes": 0}, clock)
    assert starts == [0, 2]
    assert stops == [1, 3]  # Boundary flush/stop, then normal shutdown.
    with engine.connect() as connection:
        assert connection.execute(select(rtsp_cameras.c.status)).scalar_one() == "running"
