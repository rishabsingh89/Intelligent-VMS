from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
import time
import subprocess
import imageio_ffmpeg
from sqlalchemy import select
from backend.app.database.session import create_database
from backend.app.models.recordings import alerts
from services.recording_engine.probe import inspect_video

from services.recording_engine import rtsp_recorder as recorder


def test_stream_copy_progress_without_frame_counter_is_not_stalled():
    state = {"last_frame": 0, "health_dirty": False}
    process = SimpleNamespace(stdout=BytesIO(b"frame=0\nout_time_us=1000000\nprogress=continue\nframe=0\nout_time_us=2000000\nprogress=continue\n"))
    recorder.read_progress(process, state)
    assert state["last_frame"] > 0
    assert state["health_dirty"]


def test_ffmpeg_recorder_has_bounded_threads_and_network_timeout():
    command = recorder.build_rtsp_record_command("ffmpeg", "rtsp://private/secret", Path("/tmp/run"), 1800)
    assert command[command.index("-threads") + 1] == "1"
    assert command[command.index("-rw_timeout") + 1] == "15000000"
    assert command[command.index("-segment_time") + 1] == "1800"


def test_one_camera_publication_failure_does_not_block_other_recorders(tmp_path, monkeypatch):
    class Stop:
        cycles = 0
        def is_set(self): return self.cycles >= 2
        def wait(self, _): self.cycles += 1
    stop = Stop()
    monkeypatch.setattr(recorder, "running_cameras", Mock(side_effect=[{"bad"}, {"bad"}, {"bad", "new"}]))
    monkeypatch.setattr(recorder, "partition_recording_cameras", lambda _, ids: (ids, set()))
    monkeypatch.setattr(recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": True}))
    monkeypatch.setattr(recorder, "recover_completed_segments", lambda *a: None)
    monkeypatch.setattr(recorder, "upsert_worker_heartbeat", lambda *a, **k: None)
    monkeypatch.setattr(recorder, "flush_health", lambda *a: None)
    monkeypatch.setattr(recorder, "set_health", lambda *a: None)
    started = []
    def start(_, __, camera):
        started.append(camera)
        return {"process": SimpleNamespace(poll=lambda: None), "marker": Mock(), "run_dir": tmp_path,
                "last_frame": time.time(), "started_at": time.time(), "health_dirty": True}
    monkeypatch.setattr(recorder, "start_recorder", start)
    monkeypatch.setattr(recorder, "stop_recorder", lambda *a: None)
    monkeypatch.setattr(recorder, "publish_completed", Mock(side_effect=OSError("one bad recording file")))
    recorder.supervise(None, {"storage": tmp_path, "min_free_bytes": 0, "max_recorders": 0}, stop)
    assert started == ["bad", "new"]


def test_storage_full_alert_is_not_silently_queued_or_spammed(tmp_path):
    engine = create_database("sqlite:///" + (tmp_path / "alerts.db").as_posix())
    recorder.storage_full_alert(engine)
    recorder.storage_full_alert(engine)
    with engine.connect() as connection:
        rows = connection.execute(select(alerts)).mappings().all()
    assert len(rows) == 1 and rows[0]["rule"] == "storage_full"
    engine.dispose()


def test_ffmpeg_errors_are_categorized_without_storing_credentials():
    state = {"last_frame": 0, "health_dirty": False}
    recorder.read_progress(SimpleNamespace(stdout=BytesIO(b"rtsp://user:private-password@camera/live: 404 Not Found\n")), state)
    assert state["failure_reason"] == "source_missing"
    assert "private-password" not in repr(state)


def test_real_stream_copy_rotates_30_minute_clips_and_retains_partial_tail(tmp_path):
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    source = tmp_path / "one-hour-source.mp4"
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=1",
                    "-t", "3605", "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-g", "1", str(source)],
                   check=True, capture_output=True, timeout=45)
    run = tmp_path / "clips"
    run.mkdir()
    production = recorder.build_rtsp_record_command(ffmpeg, "rtsp://synthetic/source", run, 1800, "none")
    # Same production mux/rotation options; local file provides 1h of synthetic
    # media timestamps quickly, without pretending this is a real-time soak test.
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", str(source), *production[production.index("-i") + 2:]]
    subprocess.run(command, check=True, capture_output=True, timeout=30)
    clips = sorted(run.glob("segment-*.mp4"))
    assert len(clips) == 3
    durations = [inspect_video(clip)["duration_seconds"] for clip in clips]
    assert all(abs(value - 1800) <= 1 for value in durations[:2])
    assert 4 <= durations[2] <= 6


def test_storage_high_percentage_warns_without_blocking_camera_admission(tmp_path, monkeypatch):
    from backend.app.services import resource_guard

    monkeypatch.setattr(resource_guard.psutil, "cpu_percent", lambda **_: 8)
    monkeypatch.setattr(resource_guard.psutil, "virtual_memory", lambda: SimpleNamespace(percent=15))
    monkeypatch.setattr(resource_guard.psutil, "disk_usage", lambda _: SimpleNamespace(percent=92))
    monkeypatch.setattr(resource_guard.subprocess, "run", Mock(side_effect=FileNotFoundError))
    monkeypatch.setattr(Path, "read_text", Mock(side_effect=FileNotFoundError))
    snapshot = resource_guard.ResourceGuard(dict(storage=tmp_path)).snapshot()
    assert snapshot["metrics"]["storage"] == 92
    assert snapshot["storage_warning"] is True
    assert snapshot["level"] == "warn"
    assert snapshot["admit_new"] is True


def test_storage_low_alert_emitted_and_deduplicated(tmp_path):
    engine = create_database("sqlite:///" + (tmp_path / "alerts.db").as_posix())
    recorder.storage_low_alert(engine, 86.0, 20 * 1024**3)
    recorder.storage_low_alert(engine, 88.0, 15 * 1024**3)
    with engine.connect() as connection:
        rows = connection.execute(select(alerts)).mappings().all()
    assert len(rows) == 1 and rows[0]["rule"] == "storage_low"
    assert rows[0]["camera_id"] == "system-storage"
    engine.dispose()


def test_partial_segments_across_drop_assemble_into_full_clip(tmp_path):
    from uuid import uuid4
    from backend.app.models.recordings import rtsp_cameras, videos
    from backend.app.services.rtsp import cipher

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    storage = tmp_path / "storage"
    camera_id = str(uuid4())
    engine = create_database("sqlite:///" + (tmp_path / "assemble.db").as_posix())
    with engine.begin() as connection:
        connection.execute(rtsp_cameras.insert().values(
            id=camera_id, name="Main Gate", location="HQ", status="running",
            source_encrypted=cipher("test-secret-" * 4).encrypt(b"rtsp://192.168.1.10/live").decode(),
            created_at=time.time(),
        ))

    settings = {"storage": storage, "segment_seconds": 18}
    parts = []
    for idx, dur in enumerate((6, 5, 12)):
        run_dir = storage / "rtsp" / camera_id / str(uuid4())
        run_dir.mkdir(parents=True)
        seg = run_dir / "segment-00000.mp4"
        subprocess.run([
            ffmpeg, "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=5", "-t", str(dur),
            "-c:v", "libx264", "-g", "5", "-pix_fmt", "yuv420p",
            "-movflags", "+frag_keyframe+empty_moov+default_base_moof", str(seg),
        ], check=True, capture_output=True, timeout=30)
        parts.append((run_dir, seg))

    for run_dir, _ in parts[:2]:
        recorder.publish_completed(engine, settings, {"run_dir": run_dir, "published": set()}, include_latest=True)
    with engine.connect() as connection:
        assert connection.execute(select(videos)).all() == []

    recorder.publish_completed(engine, settings, {"run_dir": parts[2][0], "published": set()}, include_latest=True)
    with engine.connect() as connection:
        rows = connection.execute(select(videos)).mappings().all()
    assert len(rows) == 1
    assert rows[0]["duration_seconds"] >= 13
    assert rows[0]["error"] is None

    recorder.publish_completed(engine, settings, {"run_dir": parts[2][0], "published": set()}, include_latest=True, flush_partial=True)
    with engine.connect() as connection:
        all_rows = connection.execute(select(videos)).mappings().all()
    assert len(all_rows) == 2
    engine.dispose()


def test_audio_fallback_retries_video_only_after_repeated_failures(tmp_path, monkeypatch):
    class Stop:
        cycles = 0
        def is_set(self): return self.cycles >= 3
        def wait(self, _): self.cycles += 1

    stop = Stop()
    modes = []
    monkeypatch.setattr(recorder, "running_cameras", lambda _: {"cam-1"})
    monkeypatch.setattr(recorder, "partition_recording_cameras", lambda _, ids: (ids, set()))
    monkeypatch.setattr(recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": True}))
    monkeypatch.setattr(recorder, "recover_completed_segments", lambda *a: None)
    monkeypatch.setattr(recorder, "upsert_worker_heartbeat", lambda *a, **k: None)
    monkeypatch.setattr(recorder, "flush_health", lambda *a: None)
    monkeypatch.setattr(recorder, "set_health", lambda *a: None)
    monkeypatch.setattr(recorder, "stop_recorder", lambda *a: None)

    def start(_, cfg, cam):
        modes.append(cfg.get("record_audio_mode", "aac"))
        return {
            "process": SimpleNamespace(poll=lambda: 1),
            "marker": Mock(),
            "run_dir": tmp_path,
            "last_frame": 0.0,
            "started_at": time.time(),
            "health_dirty": False,
            "audio_mode": cfg.get("record_audio_mode", "aac"),
            "failure_reason": "audio_error" if len(modes) == 1 else "reconnecting",
        }

    monkeypatch.setattr(recorder, "start_recorder", start)
    recorder.supervise(None, {"storage": tmp_path, "min_free_bytes": 0, "max_recorders": 0}, stop)
    assert modes[0] == "aac"
    assert "none" in modes


def test_exit_code_245_and_8_are_categorized_without_false_audio_fallback(tmp_path, monkeypatch):
    class Stop:
        cycles = 0
        def is_set(self): return self.cycles >= 2
        def wait(self, _): self.cycles += 1

    stop = Stop()
    health_updates = []
    modes = []
    monkeypatch.setattr(recorder, "running_cameras", lambda _: {"cam-245", "cam-8"})
    monkeypatch.setattr(recorder, "partition_recording_cameras", lambda _, ids: (ids, set()))
    monkeypatch.setattr(recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": True}))
    monkeypatch.setattr(recorder, "recover_completed_segments", lambda *a: None)
    monkeypatch.setattr(recorder, "upsert_worker_heartbeat", lambda *a, **k: None)
    monkeypatch.setattr(recorder, "flush_health", lambda _e, updates: health_updates.extend(updates))
    monkeypatch.setattr(recorder, "set_health", lambda *a: None)
    monkeypatch.setattr(recorder, "stop_recorder", lambda *a: None)

    def start(_, cfg, cam):
        modes.append((cam, cfg.get("record_audio_mode", "aac")))
        return {
            "process": SimpleNamespace(poll=lambda: 245 if cam == "cam-245" else 8, returncode=245 if cam == "cam-245" else 8),
            "marker": Mock(),
            "run_dir": tmp_path,
            "last_frame": 0.0,
            "started_at": time.time(),
            "health_dirty": False,
            "audio_mode": cfg.get("record_audio_mode", "aac"),
        }

    monkeypatch.setattr(recorder, "start_recorder", start)
    recorder.supervise(None, {"storage": tmp_path, "min_free_bytes": 0, "max_recorders": 0}, stop)
    assert ("cam-245", "process_limited", None) in health_updates
    assert ("cam-8", "source_missing", None) in health_updates
    assert all(mode == "aac" for _, mode in modes)


def test_camera_not_marked_online_until_mp4_file_exists_and_grows(tmp_path):
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    state = {
        "run_dir": run_dir,
        "last_frame": time.time(),
        "started_at": 1.0,
        "health_dirty": False,
        "require_file_growth": True,
        "file_confirmed": False,
        "last_file_growth_at": 0.0,
    }
    recorder.read_progress(SimpleNamespace(stdout=BytesIO(b"out_time_us=1000000\n")), state)
    assert state["health_dirty"] is False
    assert recorder.recorder_stalled(state, now=35.0) is True

    seg = run_dir / "segment-00000.mp4"
    seg.write_bytes(b"")
    recorder._observe_written_bytes(state)
    assert state["file_confirmed"] is False

    seg.write_bytes(b"ftypmp42" * 16)
    recorder._observe_written_bytes(state)
    assert state["file_confirmed"] is True
    assert state["health_dirty"] is True
    assert recorder.recorder_stalled(state, now=state["last_file_growth_at"] + 5) is False


def test_mediamtx_unready_camera_skips_doomed_ffmpeg_spawn(tmp_path, monkeypatch):
    class Stop:
        cycles = 0
        def is_set(self): return self.cycles >= 4
        def wait(self, _): self.cycles += 1

    stop = Stop()
    ready_state = {"cam-1": "reconnecting"}
    started = []
    clock = [100.0]
    monkeypatch.setattr(recorder.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(recorder, "running_cameras", lambda _: {"cam-1"})
    monkeypatch.setattr(recorder, "partition_recording_cameras", lambda _, ids: (ids, set()))
    monkeypatch.setattr(recorder, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": True}))
    monkeypatch.setattr(recorder, "recover_completed_segments", lambda *a: None)
    monkeypatch.setattr(recorder, "upsert_worker_heartbeat", lambda *a, **k: None)
    monkeypatch.setattr(recorder, "flush_health", lambda *a: None)
    monkeypatch.setattr(recorder, "set_health", lambda *a: None)
    monkeypatch.setattr(recorder, "stop_recorder", lambda *a: None)
    monkeypatch.setattr(recorder, "reconcile_sources", lambda *a, **k: None)
    monkeypatch.setattr(recorder, "MediaMTXHub", lambda *a: SimpleNamespace(statuses=lambda _ids: dict(ready_state)))
    monkeypatch.setattr(recorder, "start_recorder", lambda _e, _c, cam: started.append(cam) or {
        "process": SimpleNamespace(poll=lambda: None),
        "marker": Mock(),
        "run_dir": tmp_path,
        "last_frame": time.time(),
        "started_at": time.time(),
        "health_dirty": False,
    })

    orig_sleep = time.sleep
    def wait_with_transition(_):
        stop.cycles += 1
        orig_sleep(0.05)
        clock[0] += 3.0
        if stop.cycles == 1:
            assert started == []
        if stop.cycles >= 2:
            ready_state["cam-1"] = "online"
    stop.wait = wait_with_transition

    recorder.supervise(
        None,
        {
            "storage": tmp_path, "min_free_bytes": 0, "max_recorders": 0,
            "session_secret": "s" * 40, "mediamtx_api_url": "http://mediamtx:9997",
            "mediamtx_api_user": "vms", "mediamtx_api_password": "pw",
        },
        stop,
    )
    assert started == ["cam-1"]

