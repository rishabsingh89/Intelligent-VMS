"""Isolated synthetic RTSP validation with bounded load and no footage deletion."""
import argparse
import getpass
import http.cookiejar
import json
import math
import os
import shutil
import ssl
import statistics
import subprocess
import time
import sys
import urllib.error
import urllib.request
from pathlib import Path
from uuid import uuid4
import psutil
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.app.services.resource_guard import ResourceGuard


class ValidationFailure(RuntimeError):
    """Safe, harness-generated reason that can be included in evidence."""


def percentile95(values):
    """Nearest-rank p95; small samples must not discard the slowest request."""
    return sorted(values)[math.ceil(len(values) * 0.95) - 1] if values else None


def list_cameras(request):
    rows = []
    while True:
        page = request(f"/api/cameras?limit=500&offset={len(rows)}")
        rows.extend(page)
        if len(page) < 500:
            return rows


def recording_healthy(rows, camera_ids, now):
    if len(rows) != len(camera_ids) or {row["id"] for row in rows} != set(camera_ids):
        return False
    return all(row.get("connection_status") == "online" and row.get("recording_status") == "online"
               and isinstance(row.get("last_recording_frame_at"), (int, float))
               and 0 <= now - row["last_recording_frame_at"] <= 30 for row in rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=4)
    parser.add_argument("--warn", type=float, default=75)
    parser.add_argument("--reduce", type=float, default=80)
    parser.add_argument("--block", type=float, default=85)
    parser.add_argument("--network-interface", default="")
    parser.add_argument("--network-mbps", type=float, default=0)
    parser.add_argument("--duration", type=int, default=120)
    parser.add_argument("--viewers", type=int, default=0)
    parser.add_argument("--startup-timeout", type=int, default=60, help="Seconds to wait for all recording heartbeats before measurement")
    parser.add_argument("--report", type=Path, help="Exact evidence path for this run")
    parser.add_argument("--run-id", default="", help="Evidence correlation ID supplied by the tier runner")
    parser.add_argument("--keep", action="store_true", help="Keep this run's streams running after measurement")
    parser.add_argument("--prompt-password", action="store_true", help="Prompt privately for the current administrator password")
    args = parser.parse_args()
    if args.count < 1 or not 0 < args.warn < args.reduce < args.block <= 100:
        parser.error("Positive camera count and 0 < warning < reduction < block <= 100 required")
    if (not math.isfinite(args.network_mbps) or args.network_mbps < 0
            or bool(args.network_interface) != (args.network_mbps > 0) or args.startup_timeout < 1):
        parser.error("Use positive startup timeout and configure both network interface and finite positive Mbps, or neither")
    guard = ResourceGuard(dict(storage=ROOT, resource_thresholds=(args.warn, args.reduce, args.block),
                               resource_network_interface=args.network_interface, resource_network_mbps=args.network_mbps))
    if args.duration < 30 or args.duration > 259200 or not 0 <= args.viewers <= 4:
        parser.error("Use 30..259200 seconds and 0..4 viewers")
    if not guard.snapshot()["admit_new"]:
        raise SystemExit("Resource admission blocked before testing; free resources or use a suitably sized server")
    config = dotenv_values(ROOT / "storage/deployment-validation/validation.env")
    docker = shutil.which("docker") or str(Path(os.getenv("LOCALAPPDATA", "")) / "Programs/DockerDesktop/resources/bin/docker.exe")
    if not Path(docker).is_file():
        raise SystemExit("Docker CLI not found")
    if config.get("COMPOSE_PROJECT_NAME") != "intelligent-vms-validation":
        raise SystemExit("Only the isolated intelligent-vms-validation project is allowed")
    base = "https://localhost:" + config["VMS_HTTPS_PORT"]
    context = ssl.create_default_context(cafile=str(ROOT / "storage/deployment-validation/tls/fullchain.pem"))
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=context), urllib.request.HTTPCookieProcessor(jar))
    def request(path, payload=None, method=None):
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(base + path, data=data, method=method,
            headers={"X-VMS-Request": "1", "Content-Type": "application/json"})
        with opener.open(req, timeout=10) as response:
            body = response.read()
            return json.loads(body) if response.headers.get_content_type() == "application/json" else body
    password = (os.getenv("VMS_VALIDATION_PASSWORD") or
                (getpass.getpass("Current administrator password: ") if args.prompt_password
                 else config["VMS_OPERATOR_PASSWORD"]))
    request("/api/auth/login", {"username": config["VMS_OPERATOR_USERNAME"], "password": password})
    existing = list_cameras(request)
    if any(c["status"] in {"running", "pending"} for c in existing):
        raise RuntimeError("Remove the previous synthetic validation cameras before a new isolated run")
    run = uuid4().hex
    report_path = args.report or ROOT / "storage/deployment-validation" / ("streams-" + run + ".json")
    # Never overwrite another run's evidence.
    if report_path.exists():
        raise SystemExit("Report path already exists; choose a new path")
    cameras, containers, samples, latencies, failures = [], [], [], [], []
    expected_denials = {}
    started = None
    measured_seconds = 0.0
    completed_measurement = False
    last_frames = {}
    resource_stops = []

    def pressure_snapshot():
        guard.last_sample = 0
        local = guard.snapshot()
        remote = request("/api/resource-status")
        reason = None
        if not local.get("admit_new") or not remote.get("admit_new"):
            reason = "Resource admission blocked"
        network = local.get("metrics", {}).get("network")
        if args.network_interface and (not isinstance(network, (int, float))
                                       or not math.isfinite(network) or network < 0):
            reason = "Configured network telemetry unavailable"
        if args.viewers and (not local.get("optional_processing") or not remote.get("optional_processing")):
            reason = "Requested viewer load curtailed by resource policy"
        if reason:
            resource_stops.append(dict(reason=reason, local=local, server=remote))
            raise ValidationFailure(reason)
        return local, remote

    try:
        for path in ("/api/cameras", "/live/00000000-0000-0000-0000-000000000000/index.m3u8"):
            try:
                with urllib.request.urlopen(base + path, context=context, timeout=5):
                    expected_denials[path] = "UNEXPECTED_SUCCESS"
            except urllib.error.HTTPError as error:
                expected_denials[path] = error.code
            if expected_denials[path] not in (401, 403):
                failures.append(f"Anonymous access did not return 401/403: {path}")
        for number in range(args.count):
            if failures:
                break
            pressure_snapshot()  # Local AND server guard before every publisher.
            name = f"vms-validation-publisher-{run}-{number}"
            containers.append(name)  # Also recover an ambiguous Docker CLI timeout.
            subprocess.run([docker, "run", "-d", "--name", name,
                "--label", f"vms.validation.run={run}",
                "--network", "intelligent-vms-validation_synthetic", "--memory", "128m", "--cpus", "0.5",
                "--pids-limit", "32", "--log-driver", "local", "--log-opt", "max-size=1m",
                "intelligent-vms-api:0.1.0", "ffmpeg", "-hide_banner", "-loglevel", "error", "-re",
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=5", "-threads", "1",
                "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "10",
                "-pix_fmt", "yuv420p", "-b:v", "256k", "-f", "rtsp", "-rtsp_transport", "tcp",
                f"rtsp://172.30.86.10:8554/synthetic-{run}-{number}"], capture_output=True, text=True, check=True, timeout=60)
            camera = request("/api/cameras/rtsp", {"name": f"Synthetic {run}-{number}", "location": "ISOLATED VALIDATION",
                "url": f"rtsp://172.30.86.10:8554/synthetic-{run}-{number}"})
            cameras.append(camera["id"])
        startup_started = time.monotonic()
        while not failures:
            pressure_snapshot()
            rows = [c for c in list_cameras(request) if c["id"] in cameras]
            if recording_healthy(rows, cameras, time.time()):
                break
            if time.monotonic() - startup_started >= args.startup_timeout:
                failures.append("Not all streams reached online recording state before startup timeout")
                break
            time.sleep(5)
        started = time.monotonic()
        while not failures:
            try:
                pressure, server_pressure = pressure_snapshot()
                before = time.perf_counter()
                rows = [c for c in list_cameras(request) if c["id"] in cameras]
                latencies.append((time.perf_counter() - before) * 1000)
                online = sum(c["connection_status"] == "online" for c in rows)
                recording = sum(c.get("recording_status") == "online" for c in rows)
                if not recording_healthy(rows, cameras, time.time()):
                    failures.append("A stream lost online recording state or its recording heartbeat became stale")
                for row in rows:
                    stamp = row.get("last_recording_frame_at")
                    if stamp is not None and row["id"] in last_frames and stamp <= last_frames[row["id"]]:
                        failures.append(f"Recording heartbeat did not advance: {row['id']}")
                    last_frames[row["id"]] = stamp
                if args.viewers:
                    for _ in range(args.viewers):
                        for camera in cameras:
                            playlist = request(f"/live/{camera}/index.m3u8")
                            if not isinstance(playlist, bytes) or not playlist.startswith(b"#EXTM3U"):
                                raise ValidationFailure("Invalid live playlist")
                resources = subprocess.run([docker, "stats", "--no-stream", "--format", "{{json .}}", *containers],
                    capture_output=True, text=True, timeout=20, check=True)
                stats = [json.loads(line) for line in resources.stdout.splitlines() if line]
                stats = [s for s in stats if "vms" in s.get("Name", "")]
                sample = dict(elapsed_seconds=round(time.monotonic()-started, 1), online=online, recording=recording,
                    resource_policy=pressure, server_resource_policy=server_pressure,
                    recording_frame_times={row["id"]: row.get("last_recording_frame_at") for row in rows},
                    host_cpu=psutil.cpu_percent(interval=0.2), host_ram_percent=psutil.virtual_memory().percent,
                    containers=stats)
                samples.append(sample)
                print(json.dumps({k:v for k,v in sample.items() if k != "containers"}), flush=True)
            except Exception as error:
                failures.append(str(error) if isinstance(error, ValidationFailure) else type(error).__name__)
                print("Validation sample failed:", type(error).__name__, flush=True)
            if time.monotonic() - started >= args.duration:
                break
            if not failures:
                time.sleep(min(10, max(0, args.duration - (time.monotonic() - started))))
        measured_seconds = time.monotonic() - started
        completed_measurement = not failures and measured_seconds >= args.duration
    except (Exception, KeyboardInterrupt) as error:
        # Do not include raw errors/commands that may expose credentials.
        failures.append(str(error) if isinstance(error, ValidationFailure) else f"Validation aborted: {type(error).__name__}")
    finally:
        if started is not None:
            measured_seconds = time.monotonic() - started
        if not completed_measurement or len(samples) < 2:
            failures.append("Full requested measurement with at least two healthy samples was not completed")
        if not args.keep or failures:
            for camera in cameras:
                try:
                    request(f"/api/cameras/{camera}", method="DELETE")
                except Exception:
                    failures.append("Synthetic camera removal failed")
            for name in containers:
                try:
                    owner = subprocess.run([docker, "inspect", "--format", '{{ index .Config.Labels "vms.validation.run" }}', name],
                                           capture_output=True, text=True, timeout=10, check=True)
                    if owner.stdout.strip() != run:
                        failures.append(f"Publisher ownership not verified; not stopped: {name}")
                        continue
                    subprocess.run([docker, "stop", "-t", "5", name], capture_output=True, timeout=15, check=True)
                except Exception as error:
                    failures.append(f"Publisher cleanup failed ({type(error).__name__}): {name}")
        # Keep test recordings, the report and stopped publishers for evidence.
        report = dict(run_id=args.run_id or run, camera_ids=cameras, publishers=containers, count=args.count, requested_duration=args.duration,
            elapsed_seconds=round(measured_seconds, 1), completed_measurement=completed_measurement,
            passed=not failures, codec="H.264", resolution="320x180", fps=5,
            target_bitrate_kbps=256, gop_frames=10, ai_enabled=None, playlist_pollers=args.viewers,
            viewer_limit="Sequential playlist polling, not concurrent browser decoding or end-to-end viewer latency",
            ai_configuration_verified=False, resource_stops=resource_stops,
            evidence_scope="Sampled status and advancing recording heartbeats, not decoded recordings or segment rotation",
            recording_continuity_verified=False, rotation_verified=False,
            expected_denials=expected_denials, failures=failures, samples=samples,
            api_p50_ms=statistics.median(latencies) if latencies else None,
            api_p95_ms=percentile95(latencies))
        with report_path.open("x", encoding="utf-8") as output:
            json.dump(report, output, indent=2)
        print("Evidence:", report_path)
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
