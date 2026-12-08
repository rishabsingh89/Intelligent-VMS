"""Bounded, isolated Docker acceptance; never targets installed/customer databases.

Requires existing release images and the localhost validation TLS certificate.
Uses random project/volume names and a fixed, isolated test subnet; refuses overlap.
Default 30-second segments exercise rotation mechanics, NOT a 30-minute soak.
Only fixture containers/networks are removed. Fixture volumes/backups are retained.
"""
import argparse
import base64
import hashlib
import http.cookiejar
import ipaddress
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import ssl
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib

import psutil

ROOT = Path(__file__).resolve().parents[1]


class FeatureSmokeComplete(Exception):
    """End the explicitly reduced fixture scope through the normal cleanup path."""


class SameOriginRedirect(urllib.request.HTTPRedirectHandler):
    """Never forward the authenticated fixture to another scheme, host or port."""

    def __init__(self, port):
        super().__init__()
        self.port = port

    def redirect_request(self, req, fp, code, msg, response_headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if (target.scheme, target.hostname, target.port or 443) != ("https", "localhost", self.port):
            raise RuntimeError("Acceptance refused a cross-origin redirect")
        return super().redirect_request(req, fp, code, msg, response_headers, newurl)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default="intelligent-vms-api:acceptance")
    parser.add_argument("--web-image", help="Exact web candidate; omit to use Compose's existing image")
    parser.add_argument("--segment-seconds", type=int, default=30)
    parser.add_argument("--port", type=int, default=18443)
    parser.add_argument("--feature-smoke", action="store_true", help="One recorder; verify phase-1 features and streaming, without failover/restart/restore qualification")
    args = parser.parse_args()
    if not 10 <= args.segment_seconds <= 1800 or not 1024 <= args.port <= 65535:
        parser.error("Use 10..1800 segment seconds and port 1024..65535")
    if psutil.virtual_memory().percent >= 85 or psutil.cpu_percent(interval=1) >= 85:
        raise SystemExit("Host 85% resource guard blocks acceptance startup")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", args.port))
    docker = shutil.which("docker") or str(Path(os.getenv("LOCALAPPDATA", "")) / "Programs/DockerDesktop/resources/bin/docker.exe")
    project = "vms-accept-" + uuid.uuid4().hex[:12]
    evidence = ROOT / "storage/deployment-validation" / project
    evidence.mkdir()
    if os.name == "nt":
        subprocess.run(["icacls", str(evidence), "/inheritance:r", "/grant:r", f"{os.environ['USERNAME']}:(OI)(CI)F"], check=True, capture_output=True)
    else:
        evidence.chmod(0o700)
    report = {"project": project, "segment_seconds": args.segment_seconds,
              "scope": "phase-1-feature-smoke" if args.feature_smoke else "full-acceptance",
              "capacity_certified": False, "passed": False, "checks": [], "failures": []}
    report_path = evidence / "report.json"
    env = os.environ.copy()
    for key in list(env):
        if key.startswith(("VMS_", "POSTGRES_", "MEDIAMTX_", "COMPOSE_", "RECORDING_", "RETENTION_")):
            env.pop(key)
    media_password = secrets.token_hex(24)
    tls = ROOT / "storage/deployment-validation/tls"
    env.update({
        "COMPOSE_PROJECT_NAME": project, "POSTGRES_HOST": "postgres", "POSTGRES_USER": "vmsaccept",
        "POSTGRES_PASSWORD": secrets.token_hex(24), "POSTGRES_DB": "vms_accept",
        "VMS_OPERATOR_USERNAME": "accept-admin", "VMS_OPERATOR_PASSWORD": secrets.token_hex(24),
        "VMS_SESSION_SECRET": secrets.token_hex(48), "MEDIAMTX_API_PASSWORD": secrets.token_hex(24),
        "MEDIAMTX_MEDIA_PASSWORD": media_password,
        "VMS_MEDIA_AUTH": base64.b64encode(("vms-media:" + media_password).encode()).decode(),
        "VMS_CAMERA_NETWORKS": "172.30.186.10/32", "VMS_CONTROL_SUBNET": "172.30.185.0/24",
        "VMS_TLS_DIRECTORY": str(tls), "VMS_HTTPS_PORT": str(args.port), "VMS_BIND_ADDRESS": "127.0.0.1",
        "VMS_RECORDING_VOLUME": project + "-recordings", "VMS_REDIS_VOLUME": project + "-redis",
        "VMS_POSTGRES_VOLUME": project + "-postgres", "VMS_AI_CACHE_VOLUME": project + "-ai",
        "VMS_MAX_RECORDERS": "0", "VMS_MAX_ADMITTED_CAMERAS": "0", "VMS_API_WORKERS": "1",
        "VMS_API_MEMORY": "512m", "VMS_RECORDER_MEMORY": "512m", "VMS_RECORDER_CPUS": "1",
        "VMS_MEDIA_MEMORY": "256m", "VMS_DB_MEMORY": "256m", "VMS_RESOURCE_WARN": "75",
        "VMS_RESOURCE_REDUCE": "80", "VMS_RESOURCE_BLOCK": "85", "RECORDER_TAKEOVER_SECONDS": "10",
        "RECORDING_SEGMENT_SECONDS": str(args.segment_seconds), "MIN_FREE_BYTES": "2147483648",
    })

    def d(*command, stdin=None, timeout=120):
        result = subprocess.run([docker, *command], input=stdin, env=env, cwd=ROOT,
                                text=True, capture_output=True, timeout=timeout)
        if result.returncode:
            # Do not leak rendered Compose secrets, DB exceptions or camera URLs.
            raise RuntimeError(f"Docker {command[0]} failed (exit {result.returncode})")
        return result.stdout.strip()

    existing_networks = d("network", "ls", "-q").splitlines()
    if existing_networks:
        networks = json.loads(d("network", "inspect", *existing_networks))
        for network in networks:
            for item in network.get("IPAM", {}).get("Config") or []:
                subnet = item.get("Subnet")
                if subnet and ipaddress.ip_network(subnet).version == 4 and any(
                    ipaddress.ip_network(subnet).overlaps(ipaddress.ip_network(candidate))
                    for candidate in (env["VMS_CONTROL_SUBNET"], "172.30.186.0/24")
                ):
                    raise RuntimeError("Acceptance subnet overlaps an existing network; no services changed")
    rendered = d("compose", "--env-file", ".env.example", "-f", "compose.production.yml", "-f", "compose.bundled-db.yml",
                 "-f", "compose.distributed-recorders.yml", "config", "--format", "json")
    model = json.loads(rendered)
    model.pop("x-environment", None)
    model.pop("x-service", None)
    model["services"].pop("ai-worker", None)
    for service in model["services"].values():
        service.pop("build", None)
        if service.get("image") == "intelligent-vms-api:0.1.0":
            service["image"] = args.image
    if args.web_image:
        model["services"]["nginx"]["image"] = args.web_image
    if args.feature_smoke:
        model["services"].pop("rtsp-recorder-2", None)
        model["services"]["rtsp-recorder"]["environment"].update(RECORDER_SHARD_TOTAL="1", RECORDER_SHARD_INDEX="0")
    model["services"]["mediamtx"].pop("ports", None)
    # A synthetic camera is not a control-plane service. Keep the application's
    # SSRF/control-network restriction intact by placing fixtures on a separate
    # internal camera network, already attached to the API/media/recorders.
    model["networks"]["egress"]["internal"] = True
    model["networks"]["egress"]["ipam"] = {"config": [{"subnet": "172.30.186.0/24"}]}
    model["services"]["source"] = {
        "image": model["services"]["mediamtx"]["image"], "mem_limit": "128m",
        "volumes": [{"type": "bind", "source": str(ROOT / "infrastructure/mediamtx/synthetic.yml"), "target": "/mediamtx.yml", "read_only": True}],
        "networks": {"egress": {"ipv4_address": "172.30.186.10"}},
    }
    model["services"]["publisher"] = {
        "image": args.image, "mem_limit": "128m", "cpus": 0.5, "pids_limit": 32,
        "networks": {"egress": {}}, "depends_on": {"source": {"condition": "service_started"}},
        "command": ["ffmpeg", "-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=10",
                    "-threads", "1", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "20",
                    "-pix_fmt", "yuv420p", "-b:v", "512k", "-f", "rtsp", "-rtsp_transport", "tcp", "rtsp://source:8554/acceptance"],
    }

    def compose(*command, timeout=180):
        return d("compose", "-p", project, "-f", "-", *command, stdin=json.dumps(model), timeout=timeout)

    def cid(service):
        return compose("ps", "-q", service)

    def save():
        report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    def passed(name, **details):
        report["checks"].append({"name": name, **details})
        save()
        print("PASS:", name, flush=True)

    def wait_for(check, timeout=90):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            if psutil.virtual_memory().percent >= 85:
                raise RuntimeError("Host RAM safety stop at 85 percent")
            try:
                value = check()
                if value:
                    return value
            except (urllib.error.URLError, TimeoutError, ConnectionError, AssertionError) as error:
                last = (str(error) if isinstance(error, AssertionError) else
                        f"{type(error).__name__}/{type(getattr(error, 'reason', error)).__name__}")
            time.sleep(3)
        raise RuntimeError("Acceptance check timed out" + (f" ({last})" if last else ""))

    context = ssl.create_default_context(cafile=str(tls / "fullchain.pem"))
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=context), urllib.request.HTTPCookieProcessor(jar), SameOriginRedirect(args.port))
    anonymous_opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=context), SameOriginRedirect(args.port))
    base = f"https://localhost:{args.port}"

    def api(path, payload=None, method=None, expected=200, headers=None, anonymous=False):
        req = urllib.request.Request(base + path, data=None if payload is None else json.dumps(payload).encode(),
                                     method=method, headers={"Content-Type": "application/json", "X-VMS-Request": "1", **(headers or {})})
        try:
            response = (anonymous_opener if anonymous else opener).open(req, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if 300 <= response.status < 400:
                location = urllib.parse.urlsplit(response.headers.get("Location", ""))
                raise RuntimeError(f"{path}: unexpected HTTP {response.status} redirect to {location.scheme}://{location.hostname}:{location.port}")
            assert response.status == expected, f"{path}: expected {expected}, got {response.status}"
            body = response.read()
            return json.loads(body) if response.headers.get_content_type() == "application/json" else body

    try:
        report["image_id"] = d("image", "inspect", args.image, "--format", "{{.Id}}")
        report["web_image_id"] = d("image", "inspect", model["services"]["nginx"]["image"], "--format", "{{.Id}}")
        services = ["nginx", "rtsp-recorder", "storage-retention", "source"]
        if not args.feature_smoke:
            services.append("rtsp-recorder-2")
        compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "150", *services)
        assert api("/api/health")
        assert api("/api/version")["version"]
        api("/api/cameras", expected=401, anonymous=True)
        api("/api/auth/login", {"username": env["VMS_OPERATOR_USERNAME"], "password": env["VMS_OPERATOR_PASSWORD"]})
        assert jar and all(cookie.secure and cookie.has_nonstandard_attr("HttpOnly") for cookie in jar)
        api("/docs", expected=404)
        api("/openapi.json", expected=404)
        api("/api/cameras/rtsp", {"name": "Blocked", "url": "rtsp://127.0.0.1/private"}, expected=400)
        api("/api/cameras/rtsp", {"name": "Blocked control plane", "url": "rtsp://172.30.185.10:8554/private"}, expected=400)
        assert api("/api/cameras") == []
        passed("clean production install, migrations, TLS, login, cookies, docs disabled, camera CIDR denial")
        camera = api("/api/cameras/rtsp", {"name": "Acceptance synthetic", "url": "rtsp://172.30.186.10:8554/acceptance"}, expected=201)
        camera_id = camera["id"]
        assert camera["status"] == "running" and camera["connection_status"] != "online"
        for action in ("start", "stop", "restart"):
            api(f"/api/cameras/{camera_id}/{action}", {}, "POST", expected=404)
        compose("up", "-d", "--no-deps", "--no-build", "publisher")

        def online(after=0):
            rows = api("/api/cameras")
            return (rows and rows[0].get("recording_status") == "online"
                    and (rows[0].get("last_recording_frame_at") or 0) > after)

        wait_for(online)
        passed("saved camera recovered automatically from initial RTSP outage; no manual camera actions")
        wait_for(lambda: b"#EXTM3U" in api(f"/live/{camera_id}/index.m3u8"))
        api(f"/live/{camera_id}/index.m3u8", expected=401, anonymous=True)
        passed("real synthetic RTSP recording and authenticated HLS")
        videos = wait_for(lambda: (items if len(items := api(f"/api/videos?camera_id={camera_id}")) >= 2 else None), args.segment_seconds * 3 + 60)
        for video in videos[:2]:
            assert abs(video["duration_seconds"] - args.segment_seconds) <= 3
            detail = api(f"/api/videos/{video['id']}")
            path = detail["segments"][0]["playback_url"]
            assert len(api(path, expected=206, headers={"Range": "bytes=0-1023"})) == 1024
            api(path, expected=401, anonymous=True)
        protected = videos[0]["id"]
        api(f"/api/videos/{protected}/protection", {"protected": True}, "PUT")
        assert api(f"/api/videos/{protected}")["protected"] is True
        passed("two completed segments, duration, protected flag and authorized byte-range playback", segment_seconds=args.segment_seconds)
        layout = api("/api/layouts", {"name": "Acceptance layout", "camera_ids": [camera_id], "grid_columns": 2}, "POST", expected=201)
        assert layout in api("/api/layouts")
        bookmark = api(f"/api/videos/{protected}/bookmarks", {"title": "Acceptance marker", "start_seconds": 0, "end_seconds": 1}, "POST", expected=201)
        assert bookmark in api(f"/api/videos/{protected}/bookmarks")
        found = api(f"/api/recording-search?camera_id={camera_id}&status=ready")
        assert any(item["id"] == protected for item in found)
        assert api(f"/api/recording-search?camera_id={camera_id}&status=processing") == []
        passed("saved layouts, bookmarks and exact recording-search filters")
        manifest = api(f"/api/videos/{protected}/integrity", {}, "POST")
        original_clip = manifest["segments"][0]
        exported = api(f"/api/segments/{original_clip['segment_id']}/download?format=mp4")
        assert hashlib.sha256(exported).hexdigest() == original_clip["sha256"]
        old_session = next(item["id"] for item in api("/api/auth/sessions")["items"] if item["current"])
        old_cookie = "; ".join(cookie.name + "=" + cookie.value for cookie in jar)
        api("/api/auth/login", {"username": env["VMS_OPERATOR_USERNAME"], "password": env["VMS_OPERATOR_PASSWORD"]})
        assert api(f"/api/auth/sessions/{old_session}", {}, "DELETE")["revoked"]
        api("/api/auth/session", expected=401, headers={"Cookie": old_cookie})
        assert api("/api/auth/session")["authenticated"]
        assert api("/api/auth/sessions/revoke-others", {}, "POST")["revoked"] == 0
        events = api("/api/audit-logs?limit=100")
        assert any(item["action"] == f"recording_files_checked:{protected}" for item in events)
        assert any(item["action"].startswith("clip_export_requested:") for item in events)
        passed("original-file checksum matches exported clip; PostgreSQL session ownership/replay revocation and export/check audit")
        if args.feature_smoke:
            compose("stop", "publisher")
            wait_for(lambda: api("/api/cameras")[0]["connection_status"] != "online")
            recovery_started = time.time()
            compose("start", "publisher")
            wait_for(lambda: online(recovery_started))
            passed("active camera reconnected and resumed recording after synthetic publisher outage")
            api("/api/auth/logout", {}, "POST")
            api("/api/cameras", expected=401)
            passed("logout session revoked; reduced-scope smoke only, not failover/restore/capacity certification")
            raise FeatureSmokeComplete
        idle = {"mode": "scheduled", "timezone": "Asia/Kolkata", "windows": []}
        assert api(f"/api/cameras/{camera_id}/recording-policy", idle, "PUT")["active_now"] is False
        wait_for(lambda: (workers := api("/api/system/metrics")["recorder_workers"]) and all(worker["active_recorders"] == 0 for worker in workers))
        current = api("/api/cameras")[0]
        assert current["status"] == "running" and current["recording_status"] == "scheduled_idle"
        assert b"#EXTM3U" in api(f"/live/{camera_id}/index.m3u8")
        resume_at = time.time()
        api(f"/api/cameras/{camera_id}/recording-policy", {"mode": "continuous", "timezone": "UTC", "windows": []}, "PUT")
        wait_for(lambda: online(resume_at))
        passed("schedule stop/resume with live HLS preserved")
        owner = "rtsp-recorder" if zlib.crc32(camera_id.encode()) % 2 == 0 else "rtsp-recorder-2"
        # Stop both desired owner and any transient non-owner takeover; restart the
        # preferred worker first so the failover starting condition is deterministic.
        compose("stop", "rtsp-recorder", "rtsp-recorder-2")
        owner_start = time.time()
        compose("start", owner)
        wait_for(lambda: online(owner_start))
        other = "rtsp-recorder-2" if owner == "rtsp-recorder" else "rtsp-recorder"
        compose("start", other)
        time.sleep(6)
        compose("stop", owner)
        failure_time = time.time()
        wait_for(lambda: online(failure_time) and any(w["active_recorders"] == 1 and w["id"] == ("recorder-1" if other.endswith("-2") else "recorder-0")
                                         for w in api("/api/system/metrics")["recorder_workers"]))
        passed("distributed recorder takeover after owner stop", recovery_seconds=round(time.time() - failure_time, 1))
        compose("start", owner)
        for service in ("publisher", "mediamtx", "postgres", "recording-api"):
            compose("restart", service)
            restart_time = time.time()
            time.sleep(6)
            if service == "recording-api":
                wait_for(lambda: api("/api/health"))
                # Restart intentionally revokes pre-start JWT sessions. Verify
                # that boundary, then authenticate again for subsequent checks.
                api("/api/auth/session", expected=401)
                api("/api/auth/login", {"username": env["VMS_OPERATOR_USERNAME"], "password": env["VMS_OPERATOR_PASSWORD"]})
            wait_for(lambda: online(restart_time))
            # The encrypted camera URL survives; API restart requires fresh login.
            passed(service + " restart recovery")
        wait_for(lambda: b"#EXTM3U" in api(f"/live/{camera_id}/index.m3u8"))
        compose("stop", "rtsp-recorder", "rtsp-recorder-2", "storage-retention")
        db = cid("postgres")
        d("exec", db, "pg_dump", "-U", "vmsaccept", "-d", "vms_accept", "-Fc", "-f", "/tmp/acceptance.dump")
        d("cp", db + ":/tmp/acceptance.dump", str(evidence / "database.dump"))
        d("exec", db, "createdb", "-U", "vmsaccept", "vms_restore")
        d("exec", db, "pg_restore", "--exit-on-error", "-U", "vmsaccept", "-d", "vms_restore", "/tmp/acceptance.dump")
        restored_volume = project + "-restored-recordings"
        d("volume", "create", "--label", "vms.acceptance=" + project, restored_volume)
        d("run", "--rm", "--network", "none", "--user", "0", "--memory", "128m",
          "--mount", f"type=volume,source={env['VMS_RECORDING_VOLUME']},target=/source,readonly",
          "--mount", f"type=volume,source={restored_volume},target=/restore",
          "--mount", f"type=bind,source={evidence},target=/backup", args.image,
          "sh", "-ec", "tar -cf /backup/recordings.tar -C /source .; tar -xf /backup/recordings.tar -C /restore")
        verify = (
            "from backend.app.core.config import load_settings; from backend.app.database.session import create_database; "
            "from backend.app.models.recordings import videos,segments,rtsp_cameras; from backend.app.services.rtsp import cipher; "
            "from sqlalchemy import select; from pathlib import Path; import hashlib,json,subprocess; "
            "s=load_settings(); e=create_database(s['database_url']); c=e.connect(); "
            "vv=c.execute(select(videos)).mappings().all(); ss=c.execute(select(segments)).mappings().all(); "
            "cc=c.execute(select(rtsp_cameras)).mappings().all(); assert len(cc)==1 and len(ss)>=2; "
            "assert any(v['protected'] for v in vv); "
            "assert cipher(s['session_secret']).decrypt(cc[0]['source_encrypted'].encode()).decode()=='rtsp://172.30.186.10:8554/acceptance'; "
            "paths=[s['storage']/x['relative_path'] for x in ss]; "
            "assert all(p.is_file() for p in paths); "
            "assert all(subprocess.run(['ffprobe','-v','error',str(p)],capture_output=True).returncode==0 for p in paths); "
            "print(json.dumps({'videos':len(vv),'segments':len(ss),'hashes':sorted(hashlib.sha256(p.read_bytes()).hexdigest() for p in paths)}))"
        )
        original = json.loads(d("exec", cid("recording-api"), "python", "-c", verify))
        restored = json.loads(compose("run", "--rm", "--no-deps", "-T", "-e", "POSTGRES_DB=vms_restore",
                                      "-v", restored_volume + ":/app/storage", "recording-api", "python", "-c", verify))
        assert original == restored
        report["backup_sha256"] = {name: hashlib.sha256((evidence / name).read_bytes()).hexdigest()
                                   for name in ("database.dump", "recordings.tar")}
        report["retained_volumes"] = [env[k] for k in ("VMS_RECORDING_VOLUME", "VMS_POSTGRES_VOLUME", "VMS_REDIS_VOLUME")] + [restored_volume]
        passed("isolated DB + footage backup/restore: counts, hashes, decryptability, protection, ffprobe", recordings=original["videos"])
        api("/api/auth/logout", {}, "POST")
        api("/api/cameras", expected=401)
        passed("logout session revoked")
        report["passed"] = True
    except FeatureSmokeComplete:
        report["passed"] = True
    except Exception as error:
        # All assertion messages above are sanitized, never include payloads.
        report["failures"].append(type(error).__name__ + ": " + str(error) if isinstance(error, (AssertionError, RuntimeError)) else type(error).__name__)
        print("FAIL:", report["failures"][-1], flush=True)
    finally:
        try:
            # No --volumes: evidence and synthetic footage remain recoverable.
            compose("down", "--timeout", "20")
        except Exception as error:
            report["failures"].append("Fixture cleanup: " + type(error).__name__)
            report["passed"] = False
        save()
        print("Evidence:", report_path, flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
