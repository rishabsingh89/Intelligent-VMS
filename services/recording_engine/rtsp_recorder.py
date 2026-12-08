"""One supervised FFmpeg stream-copy process for each assigned running RTSP camera."""

from concurrent.futures import ThreadPoolExecutor
import errno
import logging
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from threading import Event, Lock, Thread
import time
from uuid import uuid4
import zlib

import imageio_ffmpeg
from sqlalchemy import select, text, update
from sqlalchemy.exc import SQLAlchemyError

from backend.app.core.config import load_settings
from backend.app.database.session import create_database
from backend.app.models.recordings import alerts, recorder_workers, rtsp_cameras, segments, videos
from backend.app.services.recording_policy import partition_recording_cameras
from backend.app.services.resource_guard import ResourceGuard
from backend.app.services.rtsp import MediaMTXHub, reconcile_sources
from services.recording_engine.probe import inspect_video


logger = logging.getLogger(__name__)
GLOBAL_LOCK_ID = 1867087101
CAMERA_LOCK_NAMESPACE = 18670872
_STAGING_LOCKS_GUARD = Lock()
_STAGING_LOCKS = {}


def _camera_staging_lock(camera_id):
    with _STAGING_LOCKS_GUARD:
        lock = _STAGING_LOCKS.get(camera_id)
        if lock is None:
            lock = Lock()
            _STAGING_LOCKS[camera_id] = lock
        return lock


def _ffmpeg_executable():
    return os.getenv("FFMPEG_EXE") or shutil.which("ffmpeg") or imageio_ffmpeg.get_ffmpeg_exe()


def storage_full_alert(engine):
    if engine is None:
        return
    try:
        with engine.begin() as connection:
            if connection.execute(select(alerts.c.id).where(alerts.c.rule == "storage_full", alerts.c.acknowledged_at.is_(None))).first():
                return
            connection.execute(alerts.insert().values(
                id=str(uuid4()),
                camera_id="system-storage",
                rule="storage_full",
                message="Recording storage is full or below the free-space reserve. Free space or switch storage; recording retries automatically.",
                occurred_at=time.time(),
            ))
    except SQLAlchemyError:
        logger.warning("Storage-full alert could not be saved; recording remains paused safely")


def storage_low_alert(engine, used_percent, free_bytes):
    if engine is None:
        return
    try:
        with engine.begin() as connection:
            if connection.execute(
                select(alerts.c.id).where(
                    alerts.c.rule.in_(("storage_low", "storage_full")),
                    alerts.c.acknowledged_at.is_(None),
                )
            ).first():
                return
            free_gb = free_bytes / (1024 ** 3)
            connection.execute(alerts.insert().values(
                id=str(uuid4()),
                camera_id="system-storage",
                rule="storage_low",
                message=f"Recording storage is getting full ({used_percent:.0f}% used, {free_gb:.1f} GB free). Free space or connect NAS storage.",
                occurred_at=time.time(),
            ))
    except SQLAlchemyError:
        logger.warning("Low-storage alert could not be saved")


def camera_lock_objid(camera_id):
    return zlib.crc32(camera_id.encode("utf-8")) & 0x7FFFFFFF


def preferred_shard(camera_id, shard_total):
    if shard_total <= 1:
        return 0
    return zlib.crc32(camera_id.encode("utf-8")) % shard_total


def upsert_worker_heartbeat(
    engine, worker_id, mode, shard_index, shard_total, max_recorders,
    active_recorders, status="running", started_at=None,
):
    if engine is None:
        return
    now = time.time()
    started = now if started_at is None else started_at
    try:
        with engine.begin() as connection:
            updated = connection.execute(
                update(recorder_workers)
                .where(recorder_workers.c.id == worker_id)
                .values(
                    mode=mode,
                    shard_index=shard_index,
                    shard_total=shard_total,
                    max_recorders=max_recorders,
                    active_recorders=active_recorders,
                    status=status,
                    last_heartbeat_at=now,
                )
            )
            if updated.rowcount == 0:
                connection.execute(
                    recorder_workers.insert().values(
                        id=worker_id,
                        mode=mode,
                        shard_index=shard_index,
                        shard_total=shard_total,
                        max_recorders=max_recorders,
                        active_recorders=active_recorders,
                        status=status,
                        started_at=started,
                        last_heartbeat_at=now,
                    )
                )
    except SQLAlchemyError:
        logger.debug("Worker heartbeat table unavailable; continuing")


def shard_owner_healthy(engine, target_shard, takeover_seconds, now=None):
    if engine is None:
        return False
    now = time.time() if now is None else now
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                select(recorder_workers.c.last_heartbeat_at).where(
                    recorder_workers.c.status == "running",
                    recorder_workers.c.shard_index == target_shard,
                )
            ).scalars().all()
            return any(now - ts <= takeover_seconds for ts in rows)
    except SQLAlchemyError:
        return False


def acquire_camera_lease(engine, camera_id):
    """Acquire an exclusive PostgreSQL session advisory lock for one camera."""
    if engine is None or engine.dialect.name != "postgresql":
        return True
    objid = camera_lock_objid(camera_id)
    conn = engine.connect().execution_options(isolation_level="AUTOCOMMIT")
    try:
        acquired = bool(conn.execute(
            text("SELECT pg_try_advisory_lock(:ns, :obj)"),
            {"ns": CAMERA_LOCK_NAMESPACE, "obj": objid},
        ).scalar_one())
        if not acquired:
            conn.close()
            return None
        return conn
    except Exception:
        conn.close()
        return None


def release_camera_lease(lease, camera_id):
    if lease is None or lease is True:
        return
    try:
        lease.execute(
            text("SELECT pg_advisory_unlock(:ns, :obj)"),
            {"ns": CAMERA_LOCK_NAMESPACE, "obj": camera_lock_objid(camera_id)},
        )
    except Exception:
        pass
    try:
        lease.close()
    except Exception:
        pass


def verify_lease_alive(lease):
    if lease is None or lease is True:
        return True
    try:
        lease.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def set_health(engine, camera_id, health, frame_time=None):
    if engine is None:
        return
    values = {"health_status": health}
    if frame_time is not None:
        values["last_frame_at"] = frame_time
    with engine.begin() as connection:
        connection.execute(update(rtsp_cameras).where(rtsp_cameras.c.id == camera_id).values(**values))


def flush_health(engine, updates):
    if engine is None or not updates:
        return
    with engine.begin() as connection:
        for camera_id, health, frame_time in updates:
            values = {"health_status": health}
            if frame_time is not None:
                values["last_frame_at"] = frame_time
            connection.execute(update(rtsp_cameras).where(rtsp_cameras.c.id == camera_id).values(**values))


def publish_segment(engine, storage, path, segment_seconds):
    relative = path.relative_to(storage).as_posix()
    camera_id = path.parents[1].name
    with engine.connect() as connection:
        existing = connection.execute(select(segments.c.id).where(segments.c.relative_path == relative)).first()
        if existing:
            return True
        camera_row = connection.execute(
            select(rtsp_cameras.c.name).where(rtsp_cameras.c.id == camera_id)
        ).first()
    try:
        info = inspect_video(path)
        size = path.stat().st_size
    except (OSError, ValueError):
        return False
    video_id = str(uuid4())
    duration = info["duration_seconds"]
    created = path.stat().st_mtime
    prefix = (camera_row.name.strip()[:80].replace("/", "-").replace("\\", "-")
              if camera_row and camera_row.name else f"camera-{camera_id[:8]}")
    stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(created))
    filename = f"{prefix}-{stamp}-{path.stem}.mp4"[:240]
    with engine.begin() as connection:
        connection.execute(videos.insert().values(
            id=video_id, filename=filename,
            status="ready", bytes=size, created_at=created, updated_at=time.time(),
            duration_seconds=duration, segment_seconds=segment_seconds, progress=100,
            camera_id=camera_id,
            error=("Partial recording: interrupted before the configured clip duration; original footage retained."
                   if duration < segment_seconds - 5 else None),
        ))
        connection.execute(segments.insert().values(
            id=str(uuid4()), video_id=video_id, number=0, start_seconds=0,
            end_seconds=duration, duration_seconds=duration, bytes=size,
            relative_path=relative,
        ))
    return True


def _publish_single_to_run(engine, storage, path, segment_seconds):
    camera_id = path.parent.parent.name if path.parent.name == "staging" else path.parents[1].name
    if path.parent.name == "staging":
        run_dir = storage / "rtsp" / camera_id / str(uuid4())
        run_dir.mkdir(parents=True, exist_ok=True)
        dest = run_dir / "segment-00000.mp4"
        mtime = path.stat().st_mtime
        shutil.move(str(path), str(dest))
        os.utime(dest, (mtime, mtime))
        path = dest
    return publish_segment(engine, storage, path, segment_seconds)


def _concat_parts_to_segments(ffmpeg, parts, out_dir, segment_seconds):
    manifest = out_dir / "concat.txt"
    lines = ["file '" + part["path"].as_posix().replace("'", "'\\''") + "'\n" for part in parts]
    manifest.write_text("".join(lines), encoding="utf-8")
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-threads", "1", "-f", "concat", "-safe", "0", "-i", str(manifest),
        "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
        "-avoid_negative_ts", "make_zero",
        "-f", "segment", "-segment_time", str(segment_seconds),
        "-reset_timestamps", "1", "-segment_format", "mp4",
        "-segment_format_options", "movflags=+frag_keyframe+empty_moov+default_base_moof",
        str(out_dir / "assembled-%05d.mp4"),
    ]
    subprocess.run(command, check=True, timeout=300, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    return sorted(out_dir.glob("assembled-*.mp4"))


def _assemble_group(engine, storage, camera_id, staging_dir, group, segment_seconds, flush_group):
    min_complete = max(1, segment_seconds - 5)
    total_duration = sum(item["duration"] for item in group)
    oldest_age = max(0.0, time.time() - group[0]["mtime"])
    max_stage_age = max(segment_seconds * 2, 3600)
    if not flush_group and total_duration < min_complete and oldest_age < max_stage_age:
        return True
    if len(group) == 1 and (group[0]["duration"] <= segment_seconds + 30 or flush_group):
        return _publish_single_to_run(engine, storage, group[0]["path"], segment_seconds)

    assemble_dir = storage / "rtsp" / camera_id / f".assemble-{uuid4().hex[:8]}"
    assemble_dir.mkdir(parents=True, exist_ok=True)
    try:
        outputs = _concat_parts_to_segments(_ffmpeg_executable(), group, assemble_dir, segment_seconds)
        if not outputs:
            raise ValueError("No assembled clips produced")
        last_mtime = group[-1]["mtime"]
        published_any = False
        for idx, out_path in enumerate(outputs):
            try:
                info = inspect_video(out_path)
            except (OSError, ValueError):
                out_path.unlink(missing_ok=True)
                continue
            dur = info["duration_seconds"]
            if dur < 1.0 and segment_seconds >= 10:
                out_path.unlink(missing_ok=True)
                continue
            is_last = idx == len(outputs) - 1
            if not flush_group and is_last and dur < min_complete:
                carry = staging_dir / f"part-{int(last_mtime * 1000):015d}-{uuid4().hex[:8]}.mp4"
                shutil.move(str(out_path), str(carry))
                os.utime(carry, (last_mtime, last_mtime))
                continue
            run_dir = storage / "rtsp" / camera_id / str(uuid4())
            run_dir.mkdir(parents=True, exist_ok=True)
            target = run_dir / "segment-00000.mp4"
            shutil.move(str(out_path), str(target))
            os.utime(target, (last_mtime, last_mtime))
            if publish_segment(engine, storage, target, segment_seconds):
                published_any = True
        for item in group:
            item["path"].unlink(missing_ok=True)
        return published_any or flush_group or True
    except (OSError, subprocess.SubprocessError, ValueError):
        logger.warning("Clip assembly fallback for camera %s; publishing original segments", camera_id)
        for item in group:
            _publish_single_to_run(engine, storage, item["path"], segment_seconds)
        return True
    finally:
        shutil.rmtree(assemble_dir, ignore_errors=True)


def _assemble_staged_recordings(engine, storage, camera_id, segment_seconds, flush_partial=False):
    staging_dir = storage / "rtsp" / camera_id / "staging"
    if not staging_dir.exists():
        return True
    with _camera_staging_lock(camera_id):
        parts = []
        for path in sorted(staging_dir.glob("part-*.mp4")):
            try:
                if path.stat().st_size == 0:
                    path.unlink(missing_ok=True)
                    continue
                info = inspect_video(path)
                if info["duration_seconds"] < 1.0 and segment_seconds >= 10:
                    path.unlink(missing_ok=True)
                    continue
                parts.append({
                    "path": path,
                    "duration": info["duration_seconds"],
                    "sig": (info["width"], info["height"], info["has_audio"]),
                    "mtime": path.stat().st_mtime,
                })
            except (OSError, ValueError):
                continue
        if not parts:
            return True
        groups = []
        for item in parts:
            if not groups or groups[-1][0]["sig"] != item["sig"]:
                groups.append([item])
            else:
                groups[-1].append(item)
        for idx, group in enumerate(groups):
            is_last_group = idx == len(groups) - 1
            _assemble_group(
                engine, storage, camera_id, staging_dir, group,
                segment_seconds, flush_group=(flush_partial or not is_last_group),
            )
        try:
            if staging_dir.exists() and not any(staging_dir.iterdir()):
                staging_dir.rmdir()
        except OSError:
            pass
    return True


def _publish_or_stage(engine, storage, path, segment_seconds, flush_partial=False):
    camera_id = path.parents[1].name
    try:
        if path.stat().st_size == 0:
            path.unlink(missing_ok=True)
            return True
        info = inspect_video(path)
    except (OSError, ValueError):
        return False
    duration = info["duration_seconds"]
    if duration < 1.0 and segment_seconds >= 10:
        path.unlink(missing_ok=True)
        return True

    staging_dir = storage / "rtsp" / camera_id / "staging"
    has_staged = staging_dir.exists() and any(staging_dir.glob("part-*.mp4"))
    min_complete = max(1, segment_seconds - 5)
    if segment_seconds < 10 or (duration >= min_complete and not has_staged):
        return publish_segment(engine, storage, path, segment_seconds)

    staging_dir.mkdir(parents=True, exist_ok=True)
    mtime = path.stat().st_mtime
    staged = staging_dir / f"part-{int(mtime * 1000):015d}-{uuid4().hex[:8]}.mp4"
    with _camera_staging_lock(camera_id):
        shutil.move(str(path), str(staged))
        os.utime(staged, (mtime, mtime))
    return _assemble_staged_recordings(engine, storage, camera_id, segment_seconds, flush_partial=flush_partial)


def read_progress(process, state):
    last_values = {"frame": 0, "out_time_us": 0, "total_size": 0}
    while raw_line := process.stdout.readline(4096):
        line = raw_line.decode(errors="ignore").strip()
        key, _, value = line.partition("=")
        if key in last_values:
            try:
                current = int(value)
            except ValueError:
                continue
            if current > last_values[key]:
                last_values[key] = current
                state["last_frame"] = time.time()
                if not state.get("require_file_growth") or state.get("file_confirmed"):
                    state["health_dirty"] = True
        # Retain a bounded category only, never credential-bearing stderr text.
        lowered = line.lower()
        for category, needles in (
            ("storage_full", ("no space left", "disk quota exceeded")),
            ("write_denied", ("permission denied", "read-only file system")),
            ("process_limited", ("resource temporarily unavailable", "pthread_create", "cannot allocate memory")),
            ("auth_failed", ("401 unauthorized", "403 forbidden", "authorization failed")),
            ("source_missing", ("404 not found", "server returned 404", "454 session not found", "stream not found")),
            ("audio_error", (
                "error initializing output stream 0:1",
                "error while opening encoder for output stream #0:1",
                "error submitting a packet to the muxer",
                "could not find tag for codec pcm",
                "unsupported audio",
                "audio encoding failed",
                "non-monotonous dts in output stream 0:1",
                "could not write header for output file",
                "channel layout",
            )),
            ("source_timeout", ("connection timed out", "connection refused", "i/o timeout", "503 service unavailable", "500 internal server error")),
            ("codec_error", ("codec not currently supported in container", "could not find tag for codec", "non-existing pps", "invalid data found")),
        ):
            if any(needle in lowered for needle in needles):
                state["failure_reason"] = category
                break


def recorder_stalled(state, now=None):
    now = time.time() if now is None else now
    if state.get("require_file_growth"):
        reference = state.get("last_file_growth_at") or state.get("started_at", now)
    else:
        reference = state["last_frame"] or state.get("started_at", now)
    return now - reference > 30


def build_rtsp_record_command(ffmpeg, source, run_dir, segment_seconds, audio_mode="aac"):
    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostats",
        "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1",
        "-fflags", "+genpts+discardcorrupt",
        "-rw_timeout", "15000000", "-timeout", "15000000", "-rtsp_transport", "tcp", "-rtsp_flags", "filter_src", "-i", source,
        "-map", "0:v:0",
    ]
    if audio_mode == "none":
        command.extend(["-an", "-c:v", "copy"])
    elif audio_mode == "copy":
        command.extend(["-map", "0:a?", "-c:v", "copy", "-c:a", "copy"])
    else:
        command.extend(["-map", "0:a?", "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-ar", "48000"])
    command.extend([
        "-threads", "1",
        "-avoid_negative_ts", "make_zero",
        "-f", "segment", "-segment_time", str(segment_seconds),
        "-reset_timestamps", "1", "-segment_format", "mp4",
        "-segment_format_options", "movflags=+frag_keyframe+empty_moov+default_base_moof",
        "-progress", "pipe:1", "-stats_period", "2",
        str(run_dir / "segment-%05d.mp4"),
    ])
    return command


def start_recorder(engine, settings, camera_id):
    storage = settings["storage"].resolve()
    run_dir = storage / "rtsp" / camera_id / str(uuid4())
    run_dir.mkdir(parents=True, exist_ok=False)
    marker = run_dir / "active"
    marker.touch()
    ffmpeg = shutil.which("ffmpeg") or imageio_ffmpeg.get_ffmpeg_exe()
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required for RTSP recording")
    source = settings["mediamtx_rtsp_url"].rstrip("/") + "/" + camera_id
    audio_mode = settings.get("record_audio_mode", os.getenv("RTSP_RECORD_AUDIO_MODE", "aac")).strip().lower()
    if audio_mode not in {"aac", "copy", "none"}:
        audio_mode = "aac"
    command = build_rtsp_record_command(ffmpeg, source, run_dir, settings["segment_seconds"], audio_mode)
    # Drain progress and stderr through ONE bounded reader per camera. Persist
    # only fixed error categories, never raw text/URLs or credentials.
    set_health(engine, camera_id, "connecting")
    try:
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError:
        marker.unlink(missing_ok=True)
        raise
    state = {
        "process": process, "run_dir": run_dir, "marker": marker,
        "published": set(), "last_frame": 0.0, "started_at": time.time(),
        "health_dirty": False, "audio_mode": audio_mode, "last_written_bytes": 0,
        "require_file_growth": True, "file_confirmed": False, "last_file_growth_at": 0.0,
    }
    progress_thread = Thread(target=read_progress, args=(process, state), daemon=True)
    state["progress_thread"] = progress_thread
    progress_thread.start()
    return state


def publish_completed(engine, settings, state, include_latest=False, flush_partial=False):
    storage = settings["storage"].resolve()
    files = sorted(state["run_dir"].glob("segment-*.mp4"))
    if not include_latest:
        files = files[:-1]
    for path in files:
        if path.name in state["published"]:
            continue
        try:
            if _publish_or_stage(engine, storage, path, settings["segment_seconds"], flush_partial=flush_partial):
                state["published"].add(path.name)
        except (OSError, SQLAlchemyError, ValueError):
            logger.warning("Clip publication deferred for camera %s; footage retained", state["run_dir"].parent.name)
    if flush_partial:
        camera_id = state["run_dir"].parent.name
        try:
            _assemble_staged_recordings(engine, storage, camera_id, settings["segment_seconds"], flush_partial=True)
        except (OSError, SQLAlchemyError, ValueError):
            logger.warning("Partial clip flush deferred for camera %s; footage retained", camera_id)


def stop_recorder(engine, settings, camera_id, state, flush_partial=False):
    process = state["process"]
    if process.poll() is None:
        try:
            if process.stdin:
                process.stdin.write(b"q\n")
                process.stdin.flush()
            process.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
    if state.get("errors"):
        try:
            state["errors"].close()
        except OSError:
            pass
    progress_thread = state.get("progress_thread")
    if progress_thread is not None and progress_thread.is_alive():
        progress_thread.join(timeout=1.5)
    if process.returncode not in (0, None):
        logger.warning("Recorder exited (%s) for camera %s (%s)", process.returncode, camera_id, state.get("failure_reason", "unknown"))
    if process.stdin:
        try:
            process.stdin.close()
        except OSError:
            pass
    if getattr(process, "stdout", None):
        try:
            process.stdout.close()
        except OSError:
            pass
    publish_completed(engine, settings, state, include_latest=True, flush_partial=flush_partial)
    state["marker"].unlink(missing_ok=True)
    if state.get("error_log"):
        state["error_log"].unlink(missing_ok=True)
    set_health(engine, camera_id, "stopped")


def running_cameras(engine):
    with engine.connect() as connection:
        return set(connection.execute(
            select(rtsp_cameras.c.id).where(rtsp_cameras.c.status == "running")
        ).scalars())


def recover_completed_segments(engine, settings, active_dirs=()):
    root = settings["storage"].resolve() / "rtsp"
    if not root.exists():
        return
    storage = settings["storage"].resolve()
    active_set = running_cameras(engine) if engine is not None else set()
    for path in root.glob("*/*/segment-*.mp4"):
        if path.parent in active_dirs:
            continue
        marker = path.parent / "active"
        if marker.exists() and time.time() - marker.stat().st_mtime < 60:
            continue
        camera_id = path.parents[1].name
        try:
            _publish_or_stage(engine, storage, path, settings["segment_seconds"], flush_partial=(camera_id not in active_set))
        except (OSError, SQLAlchemyError, ValueError):
            logger.warning("Recovered clip publication deferred; footage retained")
    for staging in root.glob("*/staging"):
        if not staging.is_dir():
            continue
        camera_id = staging.parent.name
        try:
            _assemble_staged_recordings(
                engine, storage, camera_id, settings["segment_seconds"],
                flush_partial=(camera_id not in active_set),
            )
        except (OSError, SQLAlchemyError, ValueError):
            logger.warning("Staged clip recovery deferred; footage retained")


def _observe_written_bytes(state):
    try:
        files = sorted(state["run_dir"].glob("segment-*.mp4"))
        if not files:
            return
        latest = files[-1]
        size = latest.stat().st_size
    except OSError:
        return
    if size <= 0:
        return
    current = (latest.name, size)
    previous = state.get("last_segment_progress")
    if previous is None or current[0] != previous[0] or current[1] > previous[1]:
        now = time.time()
        state["last_segment_progress"] = current
        state["file_confirmed"] = True
        state["last_file_growth_at"] = now
        state["last_frame"] = now
        state["health_dirty"] = True


def _clear_stale_online_health(engine):
    if engine is None:
        return
    try:
        with engine.begin() as connection:
            connection.execute(
                update(rtsp_cameras)
                .where(rtsp_cameras.c.health_status.in_(("online", "online_video_only", "connecting")))
                .values(health_status="stopped")
            )
    except SQLAlchemyError:
        logger.debug("Could not reset stale camera health on startup")


def supervise(engine, settings, stopping, lease=None):
    processes = {}
    camera_leases = {}
    stopping_futures = {}
    stop_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="rec-stop")
    guard = ResourceGuard(settings)
    if settings.get("recorder_mode", "single") == "single":
        _clear_stale_online_health(engine)
    admitted, _ = partition_recording_cameras(engine, running_cameras(engine))
    failures = {}
    non_network_failures = {}
    audio_fallback = set()
    storage_was_full = False
    storage_was_warned = False
    recorder_id = settings.get("recorder_id", "primary")
    recorder_mode = settings.get("recorder_mode", "single")
    shard_index = settings.get("recorder_shard_index", 0)
    shard_total = settings.get("recorder_shard_total", 1)
    takeover_seconds = settings.get("recorder_takeover_seconds", 30)
    max_recorders = settings.get("max_recorders", 16)
    started_at = time.time()

    hub = (MediaMTXHub(engine, settings["session_secret"], settings["mediamtx_api_url"],
                       settings["mediamtx_api_user"], settings["mediamtx_api_password"])
           if settings.get("mediamtx_api_url") else None)
    last_recovery = 0.0
    last_reconcile = 0.0
    last_media_poll = 0.0
    reconcile_thread = None
    media_poll_thread = None
    recovery_thread = None
    mediamtx_status_cache = {"at": 0.0, "statuses": {}}
    recover_completed_segments(engine, settings)

    def _finish_stop(cam_id, cam_state, cam_lease, flush_partial):
        try:
            stop_recorder(engine, settings, cam_id, cam_state)
            if flush_partial and engine is not None:
                _assemble_staged_recordings(
                    engine, settings["storage"].resolve(), cam_id,
                    settings["segment_seconds"], flush_partial=True,
                )
        except Exception:
            logger.error("Recorder cleanup failed for camera %s; footage preserved", cam_id)
        finally:
            release_camera_lease(cam_lease, cam_id)

    try:
        while not stopping.is_set():
            try:
                if lease is not None:
                    try:
                        lease.execute(text("SELECT 1"))
                    except Exception:
                        # Ownership cannot be proven after losing the lock connection.
                        stopping.set()
                        break

                for cam_id, fut in list(stopping_futures.items()):
                    if fut.done():
                        stopping_futures.pop(cam_id, None)

                pressure = guard.snapshot()
                if hub and (recorder_mode == "single" or shard_index == 0) and time.monotonic() - last_reconcile > 15:
                    if reconcile_thread is None or not reconcile_thread.is_alive():
                        admit_flag = pressure["admit_new"]

                        def _run_reconcile(admit_new=admit_flag):
                            try:
                                reconcile_sources(engine, settings, hub, admit_new=admit_new)
                            except Exception as err:
                                logger.warning("Media source reconciliation deferred (%s)", type(err).__name__)

                        reconcile_thread = Thread(target=_run_reconcile, daemon=True)
                        reconcile_thread.start()
                        last_reconcile = time.monotonic()

                # The camera remains running for live view; only its recorder follows
                # the weekly policy. Never persist a stop at a schedule boundary.
                wanted, scheduled_idle = partition_recording_cameras(engine, running_cameras(engine))
                admitted.intersection_update(wanted)

                if hub and wanted and time.monotonic() - last_media_poll > 2:
                    if media_poll_thread is None or not media_poll_thread.is_alive():
                        wanted_ids = list(wanted)

                        def _poll_media(ids=wanted_ids):
                            try:
                                statuses = hub.statuses(ids)
                                if isinstance(statuses, dict):
                                    mediamtx_status_cache["statuses"] = statuses
                                    mediamtx_status_cache["at"] = time.monotonic()
                            except Exception:
                                pass

                        media_poll_thread = Thread(target=_poll_media, daemon=True)
                        media_poll_thread.start()
                        last_media_poll = time.monotonic()

                if time.monotonic() - last_recovery > 60 and (recovery_thread is None or not recovery_thread.is_alive()):
                    active_snapshot = {state["run_dir"] for state in processes.values()}

                    def _run_recovery(dirs=active_snapshot):
                        try:
                            recover_completed_segments(engine, settings, dirs)
                        except Exception as err:
                            logger.warning("Recovery cycle deferred (%s)", type(err).__name__)

                    recovery_thread = Thread(target=_run_recovery, daemon=True)
                    recovery_thread.start()
                    last_recovery = time.monotonic()

                usage = shutil.disk_usage(settings["storage"])
                low_free = settings["min_free_bytes"]
                low_storage = usage.free < low_free
                if low_storage and not storage_was_full:
                    storage_full_alert(engine)
                storage_was_full = low_storage
                if not low_storage:
                    total_bytes = getattr(usage, "total", 0)
                    used_bytes = getattr(usage, "used", 0)
                    used_pct = (used_bytes / total_bytes * 100) if total_bytes > 0 else 0.0
                    warn_pct = settings.get("resource_thresholds", (75, 80, 85))[0]
                    high_free = settings.get("retention_free_high_bytes", 0)
                    approaching_full = (
                        (total_bytes > 0 and used_pct >= warn_pct)
                        or (low_free > 0 and usage.free < max(low_free * 5, high_free))
                    )
                    if approaching_full and not storage_was_warned:
                        storage_low_alert(engine, used_pct, usage.free)
                    storage_was_warned = approaching_full
                else:
                    storage_was_warned = False

                health_batch = [(camera_id, "scheduled_idle", None) for camera_id in scheduled_idle]
                for camera_id, state in list(processes.items()):
                    try:
                        process = state["process"]
                        state["marker"].touch()
                        _observe_written_bytes(state)
                        lease_lost = recorder_mode == "distributed" and not verify_lease_alive(camera_leases.get(camera_id))
                        rc = process.poll()
                        if low_storage or lease_lost or camera_id not in wanted or rc is not None:
                            del processes[camera_id]
                            cam_lease = camera_leases.pop(camera_id, None)
                            if rc is not None:
                                pt = state.get("progress_thread")
                                if pt is not None and pt.is_alive():
                                    pt.join(timeout=0.5)
                            if low_storage:
                                health_batch.append((camera_id, "storage_full", None))
                            elif lease_lost:
                                logger.warning("Lost database lease for camera %s; stopped recorder", camera_id)
                                health_batch.append((camera_id, "reconnecting", None))
                            elif camera_id in wanted:
                                reason = state.get("failure_reason")
                                if not reason or reason == "reconnecting":
                                    if rc in (245, -11, 244, -12):
                                        reason = "process_limited"
                                    elif rc == 8:
                                        reason = "source_missing"
                                    else:
                                        reason = "reconnecting"
                                if (
                                    state.get("audio_mode", "aac") != "none"
                                    and reason in {"audio_error", "codec_error", "reconnecting"}
                                ):
                                    non_network_failures[camera_id] = non_network_failures.get(camera_id, 0) + 1
                                    if reason == "audio_error" or non_network_failures[camera_id] >= 2:
                                        audio_fallback.add(camera_id)
                                        reason = "audio_error"
                                        failures.pop(camera_id, None)
                                    else:
                                        failures[camera_id] = (failures.get(camera_id, (0, 0))[0] + 1, time.time())
                                else:
                                    failures[camera_id] = (failures.get(camera_id, (0, 0))[0] + 1, time.time())
                                if reason == "storage_full":
                                    storage_full_alert(engine)
                                health_batch.append((camera_id, reason, None))
                            stopping_futures[camera_id] = stop_pool.submit(
                                _finish_stop, camera_id, state, cam_lease, camera_id not in wanted,
                            )
                            continue
                        if recorder_stalled(state):
                            del processes[camera_id]
                            cam_lease = camera_leases.pop(camera_id, None)
                            if state.get("audio_mode", "aac") != "none" and not state.get("last_frame"):
                                non_network_failures[camera_id] = non_network_failures.get(camera_id, 0) + 1
                                if non_network_failures[camera_id] >= 2:
                                    audio_fallback.add(camera_id)
                                    failures.pop(camera_id, None)
                                else:
                                    failures[camera_id] = (failures.get(camera_id, (0, 0))[0] + 1, time.time())
                            else:
                                failures[camera_id] = (failures.get(camera_id, (0, 0))[0] + 1, time.time())
                            health_batch.append((camera_id, "reconnecting", None))
                            stopping_futures[camera_id] = stop_pool.submit(
                                _finish_stop, camera_id, state, cam_lease, False,
                            )
                            continue
                        if state.get("health_dirty") and (not state.get("require_file_growth") or state.get("file_confirmed")):
                            state["health_dirty"] = False
                            health_batch.append((
                                camera_id,
                                "online_video_only" if camera_id in audio_fallback else "online",
                                state["last_frame"],
                            ))
                        try:
                            publish_completed(engine, settings, state)
                        except (OSError, SQLAlchemyError, ValueError):
                            logger.warning("Clip publication failed for camera %s; continuing other recorders", camera_id)
                        if state["last_frame"] and time.time() - state.get("started_at", 0) > 30:
                            failures.pop(camera_id, None)
                            non_network_failures.pop(camera_id, None)
                    except Exception as error:
                        logger.error("Recorder camera %s cycle failed (%s); other cameras continue", camera_id, type(error).__name__)

                media_fresh = hub is not None and (time.monotonic() - mediamtx_status_cache["at"] <= 20)
                media_statuses = mediamtx_status_cache["statuses"] if media_fresh else {}

                for camera_id in sorted(wanted - processes.keys() - stopping_futures.keys()):
                    if recorder_mode == "distributed" and shard_total > 1:
                        target = preferred_shard(camera_id, shard_total)
                        if target != shard_index and shard_owner_healthy(engine, target, takeover_seconds):
                            continue
                    if camera_id not in admitted and not pressure["admit_new"]:
                        health_batch.append((camera_id, "resource_limited", None))
                        continue
                    if max_recorders > 0 and len(processes) >= max_recorders:
                        if recorder_mode == "single":
                            health_batch.append((camera_id, "capacity_limited", None))
                        continue
                    if media_fresh and camera_id in media_statuses and media_statuses[camera_id] != "online":
                        health_batch.append((camera_id, media_statuses[camera_id], None))
                        continue
                    count, failed_at = failures.get(camera_id, (0, 0))
                    if time.time() - failed_at < min(2 ** count, 60):
                        continue
                    if low_storage:
                        health_batch.append((camera_id, "storage_full", None))
                        continue
                    if camera_id in processes or camera_id in stopping_futures:
                        continue
                    cam_lease = True
                    if recorder_mode == "distributed":
                        cam_lease = acquire_camera_lease(engine, camera_id)
                        if cam_lease is None:
                            continue
                    try:
                        per_camera = {**settings, "record_audio_mode": "none"} if camera_id in audio_fallback else settings
                        processes[camera_id] = start_recorder(engine, per_camera, camera_id)
                        if recorder_mode == "distributed":
                            camera_leases[camera_id] = cam_lease
                        admitted.add(camera_id)
                    except (OSError, RuntimeError) as error:
                        release_camera_lease(cam_lease, camera_id)
                        failures[camera_id] = (count + 1, time.time())
                        health = "process_limited" if isinstance(error, OSError) and error.errno in {errno.EAGAIN, errno.ENOMEM} else "write_denied" if isinstance(error, PermissionError) else "offline"
                        health_batch.append((camera_id, health, None))
                if health_batch:
                    flush_health(engine, health_batch)
                upsert_worker_heartbeat(
                    engine, recorder_id, recorder_mode, shard_index, shard_total,
                    max_recorders, len(processes), status="running", started_at=started_at,
                )
                (Path(tempfile.gettempdir()) / "vms-recorder.heartbeat").touch()
                stopping.wait(2)
            except Exception as error:
                logger.error("Recorder supervisor cycle failed (%s)", type(error).__name__)
                stopping.wait(2)
        for camera_id, state in processes.items():
            cam_lease = camera_leases.pop(camera_id, None)
            stopping_futures[camera_id] = stop_pool.submit(_finish_stop, camera_id, state, cam_lease, False)
    finally:
        stop_pool.shutdown(wait=True)
        upsert_worker_heartbeat(
            engine, recorder_id, recorder_mode, shard_index, shard_total,
            max_recorders, 0, status="stopped", started_at=started_at,
        )


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    settings = load_settings()
    recorder_id = settings.get("recorder_id", "primary")
    recorder_mode = settings.get("recorder_mode", "single")
    logger.info("RTSP recorder '%s' starting in %s mode (shard %s/%s)",
                recorder_id, recorder_mode, settings.get("recorder_shard_index", 0), settings.get("recorder_shard_total", 1))
    engine = create_database(settings["database_url"])
    stopping = Event()
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    try:
        if engine.dialect.name == "postgresql" and recorder_mode == "single":
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lease:
                if not lease.execute(text(f"SELECT pg_try_advisory_lock({GLOBAL_LOCK_ID})")).scalar_one():
                    raise RuntimeError("Another recorder owns this database; refusing duplicate recording")
                try:
                    supervise(engine, settings, stopping, lease)
                finally:
                    lease.execute(text(f"SELECT pg_advisory_unlock({GLOBAL_LOCK_ID})"))
        else:
            supervise(engine, settings, stopping)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
