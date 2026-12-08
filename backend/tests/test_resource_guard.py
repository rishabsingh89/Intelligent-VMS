import time
from types import SimpleNamespace
from unittest.mock import Mock
from pathlib import Path

import pytest

from backend.app.services.resource_guard import ResourceGuard, pressure_level
from backend.tests.test_product_boundary import product
from services.recording_engine import rtsp_recorder


@pytest.mark.parametrize("value,expected", [(74.9,"normal"),(75,"warn"),(79.9,"warn"),(80,"reduce"),(84.9,"reduce"),(85,"block")])
def test_threshold_boundaries(value, expected):
    assert pressure_level({"ram": value, "gpu": None}) == expected


def test_production_thresholds_are_configurable():
    assert pressure_level({"ram": 85}, (88, 92, 95)) == "normal"
    assert pressure_level({"network": 95}, (88, 92, 95)) == "block"


@pytest.mark.parametrize("inactive_file,expected_ram,admit", [(700, 40, True), (0, 90, False), (None, 90, False)])
def test_cgroup_reclaimable_recording_cache_is_not_memory_pressure(tmp_path, monkeypatch, inactive_file, expected_ram, admit):
    from backend.app.services import resource_guard

    original_read = Path.read_text
    values = {"/sys/fs/cgroup/memory.max": "1000", "/sys/fs/cgroup/memory.current": "900",
              "/sys/fs/cgroup/cpu.max": "max 100000"}
    if inactive_file is not None:
        values["/sys/fs/cgroup/memory.stat"] = f"anon 200\ninactive_file {inactive_file}\nactive_file 0\n"

    def read(path, *args, **kwargs):
        name = path.as_posix()
        if name.startswith("/sys/fs/cgroup/"):
            if name not in values:
                raise FileNotFoundError(name)
            return values[name]
        return original_read(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read)
    monkeypatch.setattr(resource_guard.psutil, "cpu_percent", lambda **_: 10)
    monkeypatch.setattr(resource_guard.psutil, "virtual_memory", lambda: SimpleNamespace(percent=40))
    monkeypatch.setattr(resource_guard.psutil, "disk_usage", lambda _: SimpleNamespace(percent=25))
    monkeypatch.setattr(resource_guard.subprocess, "run", Mock(side_effect=FileNotFoundError))
    snapshot = ResourceGuard(dict(storage=tmp_path)).snapshot()
    assert snapshot["metrics"]["ram"] == expected_ram
    assert snapshot["container_limits"]["memory_limit_bytes"] == 1000
    assert snapshot["container_limits"]["memory_working_set_bytes"] == (900 - (inactive_file or 0))
    assert snapshot["host_metrics"]["ram"] == 40
    assert snapshot["admit_new"] is admit


def test_camera_admission_is_bounded_but_existing_camera_can_recover(product, monkeypatch):
    from backend.app.services.rtsp import reconcile_sources, update_rtsp_camera

    state = product.app.state
    state.settings["max_admitted_cameras"] = 1
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": True})
    started = []
    monkeypatch.setattr(state.stream_hub, "start", started.append)
    headers = {"X-VMS-Request": "1"}
    cameras = [product.post("/api/cameras/rtsp", json={"name": str(i), "url": "rtsp://192.168.50.10/live"},
                            headers=headers).json() for i in range(2)]
    first, second = cameras
    assert [first["status"], second["status"]] == ["running", "pending"]
    queued = next(camera for camera in product.get("/api/cameras").json() if camera["id"] == second["id"])
    assert "camera limit reached (1/1)" in queued["admission_reason"]
    reconcile_sources(state.engine, state.settings, state.stream_hub)
    assert started == [first["id"], first["id"]]
    update_rtsp_camera(state.engine, first["id"])
    reconcile_sources(state.engine, state.settings, state.stream_hub)
    assert started[-1] == second["id"]


def test_missing_host_telemetry_blocks_new_work(tmp_path):
    guard = ResourceGuard(dict(storage=tmp_path, resource_host_file=str(tmp_path / "missing.json")))
    snapshot = guard.snapshot()
    assert snapshot["host_telemetry_stale"]
    assert not snapshot["admit_new"] and not snapshot["optional_processing"]


def test_required_unconfigured_network_is_not_assumed_safe(tmp_path):
    snapshot = ResourceGuard(dict(storage=tmp_path, resource_required_metrics=["network"])).snapshot()
    assert snapshot["metrics"]["network"] is None
    assert snapshot["missing_required"] == ["network"]
    assert not snapshot["admit_new"]


@pytest.mark.parametrize("limit", [0, 16])
def test_api_pressure_denies_new_start_but_keeps_existing_recording(product, limit):
    from backend.app.services.rtsp import get_rtsp_camera, reconcile_sources
    headers = {"X-VMS-Request": "1"}
    product.app.state.settings["max_admitted_cameras"] = limit
    state = product.app.state
    started = []
    state.stream_hub = SimpleNamespace(start=started.append, status=lambda _: "online", close=lambda: None)
    state.resource_guard = SimpleNamespace(snapshot=lambda: {"admit_new": True})
    existing = product.post("/api/cameras/rtsp", json={"name": "Gate", "url": "rtsp://192.168.50.10/live"}, headers=headers).json()
    state.resource_guard = SimpleNamespace(snapshot=lambda: {"admit_new": False, "optional_processing": False, "level": "block"})
    waiting = product.post("/api/cameras/rtsp", json={"name": "Yard", "url": "rtsp://192.168.50.11/live"}, headers=headers).json()
    reconcile_sources(state.engine, state.settings, state.stream_hub, admit_new=False)
    assert started == [existing["id"], existing["id"]]
    assert get_rtsp_camera(state.engine, waiting["id"])["status"] == "pending"
    assert product.get("/api/resource-status").json()["level"] == "block"


def test_zero_count_cap_admits_more_than_sixty_cameras(product):
    from backend.app.services.rtsp import admit_rtsp_camera, create_rtsp_camera

    engine = product.app.state.engine
    ids = [create_rtsp_camera(engine, product.app.state.settings["session_secret"],
                              str(i), "", "rtsp://192.168.50.10/live") for i in range(65)]
    for camera_id in ids[:-1]:
        assert admit_rtsp_camera(engine, camera_id, 0)
    assert not admit_rtsp_camera(engine, ids[-1], 60)
    assert not admit_rtsp_camera(engine, "missing", 0)
    with pytest.raises(ValueError):
        admit_rtsp_camera(engine, ids[-1], -1)
    assert admit_rtsp_camera(engine, ids[-1], 0)


def test_low_host_usage_does_not_hide_legacy_camera_cap(product, monkeypatch):
    import backend.app.main as main
    from backend.app.services.rtsp import admit_rtsp_camera, create_rtsp_camera

    state = product.app.state
    state.settings.update(max_admitted_cameras=16, max_recorders=16)
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": True, "level": "normal"})
    monkeypatch.setattr(state.stream_hub, "status", lambda _: "online")
    monkeypatch.setattr(main, "read_system_metrics", lambda _: {"cpu": {"percent": 1.2}, "memory": {"percent": 5.6}})
    ids = [create_rtsp_camera(state.engine, state.settings["session_secret"], str(i), "City", "rtsp://192.168.50.10/live") for i in range(17)]
    for camera_id in ids[:16]:
        assert admit_rtsp_camera(state.engine, camera_id, 16)
    assert not admit_rtsp_camera(state.engine, ids[16], 16)
    metrics = product.get("/api/system/metrics").json()
    assert metrics["resource_policy"]["level"] == "normal"
    assert metrics["camera_capacity"] == {"running": 16, "pending": 1, "admission_limit": 16, "recorder_limit": 16}
    queued = next(camera for camera in product.get("/api/cameras").json() if camera["id"] == ids[16])
    assert "camera limit reached (16/16)" in queued["admission_reason"]
    # The updater's 16 -> 0 migration removes only the arbitrary count barrier.
    assert admit_rtsp_camera(state.engine, ids[16], 0)


@pytest.mark.parametrize("limit,pressure,low_storage,expected", [
    (0, False, False, 65), (60, False, False, 60),
    (0, True, False, 0), (0, False, True, 0),
])
def test_recorder_optional_count_cap_preserves_resource_guards(monkeypatch, tmp_path, limit, pressure, low_storage, expected):
    class Stop:
        done = False
        def is_set(self): return self.done
        def wait(self, _): self.done = True

    wanted = {f"camera-{i}" for i in range(65)}
    monkeypatch.setattr(rtsp_recorder, "running_cameras", Mock(side_effect=[set(), wanted]))
    monkeypatch.setattr(rtsp_recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": not pressure}))
    monkeypatch.setattr(rtsp_recorder, "recover_completed_segments", lambda *a: None)
    monkeypatch.setattr(rtsp_recorder, "set_health", lambda *a: None)
    monkeypatch.setattr(rtsp_recorder.shutil, "disk_usage", lambda _: SimpleNamespace(free=0 if low_storage else 100))
    start = Mock(return_value={})
    monkeypatch.setattr(rtsp_recorder, "start_recorder", start)
    stop = Mock()
    monkeypatch.setattr(rtsp_recorder, "stop_recorder", stop)
    rtsp_recorder.supervise(None, dict(storage=tmp_path, min_free_bytes=1, max_recorders=limit), Stop())
    assert start.call_count == stop.call_count == expected


def test_pressure_does_not_stop_existing_recorder(monkeypatch, tmp_path):
    class Stop:
        cycles = 0
        def is_set(self): return self.cycles >= 2
        def wait(self, _): self.cycles += 1
    stopping = Stop()
    monkeypatch.setattr(rtsp_recorder, "ResourceGuard", lambda _:SimpleNamespace(snapshot=lambda:{"admit_new":False}))
    monkeypatch.setattr(rtsp_recorder, "running_cameras", lambda _: {"existing"})
    monkeypatch.setattr(rtsp_recorder, "recover_completed_segments", lambda *args:None)
    monkeypatch.setattr(rtsp_recorder, "publish_completed", lambda *args:None)
    state = dict(process=SimpleNamespace(poll=lambda:None),marker=Mock(),run_dir=tmp_path,
                 last_frame=time.time(),started_at=time.time(),health_dirty=False)
    start = Mock(return_value=state)
    monkeypatch.setattr(rtsp_recorder,"start_recorder",start)
    stopped_at = []
    monkeypatch.setattr(rtsp_recorder,"stop_recorder",lambda *args:stopped_at.append(stopping.cycles))
    rtsp_recorder.supervise(None,dict(storage=tmp_path,min_free_bytes=0),stopping)
    assert start.call_count == 1  # Previously running camera is recovered despite pressure.
    assert stopped_at == [2]  # Only normal supervisor shutdown, never pressure shedding.
