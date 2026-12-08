"""Fast harness regressions: no Docker, network, decoder, or real resource sampling."""
import io
import json
import tempfile
import unittest
from contextlib import ExitStack, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from scripts import progressive_load_test as progressive
from scripts import rotation_test as rotation
from scripts import validate_streams as streams


class Clock:
    def __init__(self):
        self.value = 10000.0

    def now(self):
        return self.value

    def sleep(self, seconds):
        self.value += seconds


def invoke(main):
    with redirect_stdout(io.StringIO()):
        try:
            main()
        except SystemExit as error:
            return error.code
    return 0


class HarnessTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        (self.root / "storage/deployment-validation").mkdir(parents=True)
        self.clock = Clock()
        for name in ("time", "monotonic", "perf_counter"):
            self.stack.enter_context(patch("time." + name, self.clock.now))
        self.stack.enter_context(patch("time.sleep", self.clock.sleep))

    def rotation_run(self, duration=1800, live=True, configured=1800, **options):
        report = self.root / "rotation.json"
        items = [dict(id=str(i), filename=f"segment-{i}.mp4", camera_id="camera", status="ready",
                      created_at=10000 + (i + 1) * duration, duration_seconds=duration,
                      segment_seconds=configured, bytes=4096) for i in range(2)]
        calls = 0

        def request(path, *args, **kwargs):
            nonlocal calls
            if path.startswith("/api/videos?"):
                calls += 1
                if options.get("existing"):
                    return 200, items
                if options.get("poll_error") and calls > 1:
                    raise OSError("API unavailable")
                return 200, [] if calls == 1 else [item for item in items if item["created_at"] <= self.clock.now()]
            if path.startswith("/api/videos/"):
                return 200, dict(segments=[dict(playback_url="/api/segments/s/content", bytes=4096)])
            if path.startswith("/live/"):
                return 200, b"#EXTM3U" if live else b"broken"
            if path.startswith("/api/segments/"):
                if options.get("playback_error"):
                    raise OSError("Playback unavailable")
                return 206, b"x" * options.get("range_bytes", 1024)
            return 200, {}

        with patch.object(rotation, "ApiClient", return_value=SimpleNamespace(request=request)), patch(
            "sys.argv", ["rotation", "--username", "test", "--password", "test", "--camera-id", "camera",
                         "--report", str(report)] + options.get("args", [])
        ):
            code = invoke(rotation.main)
        return code, json.loads(report.read_text())

    def test_short_segments_cannot_certify_1800_second_rotation(self):
        code, report = self.rotation_run(duration=2)
        self.assertEqual(code, 1)
        self.assertFalse(report["passed"])

    def test_failed_live_checks_fail_rotation(self):
        code, report = self.rotation_run(live=False)
        self.assertEqual(code, 1)
        self.assertFalse(report["passed"])

    def test_configured_segment_duration_must_match_requested(self):
        code, report = self.rotation_run(configured=60)
        self.assertEqual(code, 1)
        self.assertFalse(report["passed"])

    def test_rotation_success_is_explicitly_limited_to_metadata_and_http(self):
        code, report = self.rotation_run()
        self.assertEqual(code, 0)
        self.assertTrue(report["production_1800s_checks_passed"])
        self.assertEqual(report["segments_verified"], 2)
        self.assertEqual(len(report["playback_checks"]), 4)
        self.assertFalse(report["frame_continuity_verified"])
        self.assertFalse(report["playback_decoded"])

    def test_quick_rotation_can_pass_without_production_claim(self):
        code, report = self.rotation_run(duration=60, configured=60, args=["--quick"])
        self.assertEqual(code, 0)
        self.assertTrue(report["passed"])
        self.assertFalse(report["production_1800s_checks_passed"])

    def test_longer_interval_is_not_labeled_1800_second_rotation(self):
        code, report = self.rotation_run(duration=3600, configured=3600, args=["--segment-seconds", "3600"])
        self.assertEqual(code, 0)
        self.assertEqual(report["mode"], "non_production_interval")
        self.assertFalse(report["production_1800s_checks_passed"])

    def test_existing_recordings_cannot_pass_rotation(self):
        code, report = self.rotation_run(existing=True)
        self.assertEqual(code, 1)
        self.assertEqual(report["segments_observed"], 0)

    def test_rotation_poll_failure_still_writes_report(self):
        code, report = self.rotation_run(poll_error=True)
        self.assertEqual(code, 1)
        self.assertIn("Recording poll failed", " ".join(report["failures"]))

    def test_rotation_playback_failure_still_writes_report(self):
        code, report = self.rotation_run(playback_error=True)
        self.assertEqual(code, 1)
        self.assertIn("Playback check failed", " ".join(report["failures"]))

    def test_truncated_range_response_fails_rotation(self):
        code, report = self.rotation_run(range_bytes=1)
        self.assertEqual(code, 1)
        self.assertEqual(report["segments_verified"], 0)

    def test_range_check_does_not_download_entire_file_when_server_ignores_range(self):
        response = io.BytesIO(b"x" * 4096)
        response.status = 200
        client = rotation.ApiClient.__new__(rotation.ApiClient)
        client.base_url = "https://unused.invalid"
        client.opener = SimpleNamespace(open=Mock(return_value=response))
        status, body = client.request("/api/segments/s/content", headers={"Range": "bytes=0-1023"}, expect_json=False)
        self.assertEqual(status, 200)
        self.assertEqual(len(body), 1025)

    def test_progression_requires_its_child_report(self):
        guard = SimpleNamespace(snapshot=lambda: dict(level="normal", admit_new=True, metrics={}))
        with patch.object(progressive, "ROOT", self.root), patch.object(progressive, "ResourceGuard", return_value=guard), patch.object(
            progressive.subprocess, "run", return_value=SimpleNamespace(returncode=0)
        ), patch("sys.argv", ["progressive", "--tiers", "4", "--duration", "30"]):
            self.assertEqual(invoke(progressive.main), 1)

    def stream_run(self, unhealthy=False, unauthorized=False, stop_error=False, start_error=False, keep=False,
                   frozen=False, wrong_owner=False, server_block=False, reduce=False, viewers=0,
                   count=1, publisher_error=False, extra_args=(), network_value=None, interrupt=False):
        docker = self.root / "docker.exe"
        docker.touch()
        pressure = dict(level="normal", admit_new=True, optional_processing=True, metrics={"network": network_value})
        guard = SimpleNamespace(snapshot=lambda: pressure.copy())
        sampling = 0
        stopped = []
        camera_ids = []
        commands = []

        class Response:
            def __init__(self, value):
                self.value = value
                self.headers = SimpleNamespace(get_content_type=lambda: "application/json")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def read(self):
                return json.dumps(self.value).encode()

        def open_request(req, **kwargs):
            nonlocal sampling
            path = req.full_url.split("8443")[-1]
            if path.startswith("/api/cameras?"):
                sampling += 1
                if sampling == 1:
                    return Response([])
                if interrupt:
                    raise KeyboardInterrupt()
                health = "offline" if start_error or (unhealthy and sampling > 3) else "online"
                return Response([dict(id=camera, connection_status=health, recording_status=health,
                                      last_recording_frame_at=10000 if frozen else self.clock.now(), status="running")
                                 for camera in camera_ids])
            if path == "/api/cameras/rtsp":
                camera_ids.append(f"owned-camera-{len(camera_ids)}")
                return Response(dict(id=camera_ids[-1]))
            if path == "/api/resource-status":
                if sampling > 3 and (server_block or reduce):
                    return Response(dict(pressure, admit_new=not server_block, optional_processing=False,
                                         level="block" if server_block else "reduce"))
                return Response(pressure)
            if path.startswith("/live/"):
                response = Response({})
                response.read = lambda: b"#EXTM3U"
                response.headers = SimpleNamespace(get_content_type=lambda: "application/vnd.apple.mpegurl")
                return response
            if req.get_method() == "DELETE" and path.startswith("/api/cameras/owned-camera-"):
                stopped.append(path)
            return Response({})

        def docker_run(cmd, **kwargs):
            commands.append(cmd)
            if cmd[1] == "run" and publisher_error:
                raise streams.subprocess.TimeoutExpired(cmd, 60)
            if cmd[1] == "inspect":
                return SimpleNamespace(returncode=0, stdout="foreign-run" if wrong_owner else cmd[-1].split("-")[-2], stderr="")
            if cmd[1] == "stop":
                stopped.append(cmd[-1])
                if stop_error:
                    raise streams.subprocess.TimeoutExpired(cmd, 15)
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        denied = Mock(return_value=Response({})) if unauthorized else Mock(
            side_effect=HTTPError("test", 401, "denied", {}, None))
        config = dict(COMPOSE_PROJECT_NAME="intelligent-vms-validation", VMS_HTTPS_PORT="8443",
                      VMS_OPERATOR_USERNAME="test", VMS_OPERATOR_PASSWORD="test")
        with ExitStack() as stack:
            for target, name, value in [
                (streams, "ROOT", self.root), (streams, "dotenv_values", Mock(return_value=config)),
                (streams, "ResourceGuard", Mock(return_value=guard)),
                (streams.shutil, "which", Mock(return_value=str(docker))),
                (streams.ssl, "create_default_context", Mock()),
                (streams.urllib.request, "build_opener", Mock(return_value=SimpleNamespace(open=open_request))),
                (streams.urllib.request, "urlopen", denied),
                (streams.subprocess, "run", Mock(side_effect=docker_run)),
                (streams.psutil, "cpu_percent", Mock(return_value=5)),
                (streams.psutil, "virtual_memory", Mock(return_value=SimpleNamespace(percent=5))),
            ]:
                stack.enter_context(patch.object(target, name, value))
            stack.enter_context(patch("sys.argv", ["streams", "--count", str(count), "--duration", "30", "--viewers", str(viewers)]
                                     + (["--keep"] if keep else []) + list(extra_args)))
            code = invoke(streams.main)
        self.commands = commands
        reports = list((self.root / "storage/deployment-validation").glob("streams-*.json"))
        return code, json.loads(reports[0].read_text()), stopped

    def test_later_recording_outage_is_not_hidden_by_one_healthy_sample(self):
        code, report, _ = self.stream_run(unhealthy=True)
        self.assertEqual(code, 1)
        self.assertTrue(report["failures"])

    def test_unauthenticated_success_is_a_failure(self):
        code, report, _ = self.stream_run(unauthorized=True)
        self.assertEqual(code, 1)
        self.assertTrue(report["failures"])

    def test_cleanup_timeout_still_writes_failure_report(self):
        code, report, stopped = self.stream_run(stop_error=True)
        self.assertEqual(code, 1)
        self.assertTrue(report["failures"])
        self.assertTrue(stopped)

    def test_start_failure_overrides_keep_and_writes_failure_report(self):
        code, report, stopped = self.stream_run(start_error=True, keep=True)
        self.assertEqual(code, 1)
        self.assertTrue(report["failures"])
        self.assertTrue(stopped)

    def test_interrupt_overrides_keep_and_writes_failure_report(self):
        code, report, stopped = self.stream_run(interrupt=True, keep=True)
        self.assertEqual(code, 1)
        self.assertIn("KeyboardInterrupt", " ".join(report["failures"]))
        self.assertEqual(len(stopped), 2)

    def test_successful_measurement_covers_duration_and_cleans_up(self):
        code, report, stopped = self.stream_run()
        self.assertEqual(code, 0)
        self.assertTrue(report["passed"])
        self.assertTrue(report["completed_measurement"])
        self.assertEqual(report["elapsed_seconds"], 30)
        self.assertEqual(report["samples"][-1]["elapsed_seconds"], 30)
        self.assertEqual(len(stopped), 2)
        self.assertFalse(report["recording_continuity_verified"])
        self.assertFalse(report["rotation_verified"])

    def test_successful_keep_preserves_only_owned_workload(self):
        code, report, stopped = self.stream_run(keep=True)
        self.assertEqual(code, 0)
        self.assertTrue(report["passed"])
        self.assertEqual(stopped, [])

    def test_frozen_recording_heartbeat_fails_even_with_online_status(self):
        code, report, stopped = self.stream_run(frozen=True, keep=True)
        self.assertEqual(code, 1)
        self.assertIn("heartbeat did not advance", " ".join(report["failures"]))
        self.assertEqual(len(stopped), 2)

    def test_cleanup_continues_after_each_publisher_failure(self):
        code, report, stopped = self.stream_run(count=2, stop_error=True)
        self.assertEqual(code, 1)
        self.assertEqual(len(stopped), 4)
        self.assertEqual(sum("Publisher cleanup failed" in failure for failure in report["failures"]), 2)

    def test_cleanup_will_not_stop_publisher_with_foreign_ownership_label(self):
        code, report, stopped = self.stream_run(wrong_owner=True)
        self.assertEqual(code, 1)
        self.assertEqual(stopped, ["/api/cameras/owned-camera-0"])
        self.assertIn("ownership not verified", " ".join(report["failures"]))

    def test_ambiguous_publisher_timeout_still_cleans_up_owned_container(self):
        code, report, stopped = self.stream_run(publisher_error=True, keep=True)
        self.assertEqual(code, 1)
        self.assertEqual(len(stopped), 1)
        self.assertEqual(report["camera_ids"], [])

    def test_server_pressure_stops_load_even_when_local_guard_is_normal(self):
        code, report, stopped = self.stream_run(server_block=True, keep=True)
        self.assertEqual(code, 1)
        self.assertEqual(report["resource_stops"][0]["server"]["level"], "block")
        self.assertEqual(len(stopped), 2)

    def test_reduced_viewer_load_cannot_be_reported_as_requested_load(self):
        code, report, stopped = self.stream_run(reduce=True, viewers=1, keep=True)
        self.assertEqual(code, 1)
        self.assertIn("viewer load curtailed", " ".join(report["failures"]))
        self.assertEqual(len(stopped), 2)

    def test_missing_configured_network_measurement_fails_before_launch(self):
        code, report, stopped = self.stream_run(extra_args=["--network-interface", "missing", "--network-mbps", "1000"])
        self.assertEqual(code, 1)
        self.assertIn("network telemetry unavailable", " ".join(report["failures"]))
        self.assertFalse(self.commands)
        self.assertFalse(stopped)

    def test_p95_with_two_samples_keeps_the_slow_sample(self):
        self.assertEqual(streams.percentile95([10, 1000]), 1000)

    def test_nonfinite_configured_network_measurement_fails_before_launch(self):
        code, report, _ = self.stream_run(network_value=float("nan"),
                                         extra_args=["--network-interface", "ethernet", "--network-mbps", "1000"])
        self.assertEqual(code, 1)
        self.assertIn("network telemetry unavailable", " ".join(report["failures"]))
        self.assertFalse(self.commands)

    def test_camera_inventory_is_paginated_beyond_500(self):
        request = Mock(side_effect=[[dict(id=str(i)) for i in range(500)], [dict(id="last")]])
        self.assertEqual(len(streams.list_cameras(request)), 501)
        self.assertEqual(request.call_args.args, ("/api/cameras?limit=500&offset=500",))

    def test_report_validator_rejects_incomplete_or_wrong_evidence(self):
        valid = dict(run_id="run", count=64, requested_duration=30, playlist_pollers=0,
                     passed=True, completed_measurement=True, elapsed_seconds=30,
                     samples=[dict(online=64, recording=64)] * 2, api_p95_ms=100, failures=[])
        self.assertEqual(progressive.report_failures(valid, "run", 64, 30, 0, 500), [])
        for bad in [dict(run_id="other"), dict(count=4), dict(playlist_pollers=1), dict(elapsed_seconds=29),
                    dict(passed=False), dict(api_p95_ms=None), dict(api_p95_ms=float("nan")),
                    dict(api_p95_ms=501), dict(samples=[]), dict(completed_measurement=False),
                    dict(failures=None), dict(failures=""), dict(failures={})]:
            with self.subTest(bad=bad):
                self.assertTrue(progressive.report_failures(dict(valid, **bad), "run", 64, 30, 0, 500))
        del valid["failures"]
        self.assertTrue(progressive.report_failures(valid, "run", 64, 30, 0, 500))

    def test_progression_can_qualify_a_tier_above_sixty_with_matching_evidence(self):
        guard = SimpleNamespace(snapshot=lambda: dict(level="normal", admit_new=True, metrics={}))

        def child(cmd, **kwargs):
            report = dict(run_id=cmd[cmd.index("--run-id") + 1], count=64, requested_duration=30, playlist_pollers=0,
                          passed=True, completed_measurement=True, elapsed_seconds=30,
                          samples=[dict(online=64, recording=64)] * 2, api_p95_ms=100, failures=[])
            Path(cmd[cmd.index("--report") + 1]).write_text(json.dumps(report))
            return SimpleNamespace(returncode=0)

        with patch.object(progressive, "ROOT", self.root), patch.object(progressive, "ResourceGuard", return_value=guard), patch.object(
            progressive.subprocess, "run", side_effect=child
        ), patch("sys.argv", ["progressive", "--tiers", "64", "--duration", "30"]):
            self.assertEqual(invoke(progressive.main), 0)
        summary = next((self.root / "storage/deployment-validation").glob("progressive-load-*.json"))
        self.assertTrue(json.loads(summary.read_text())["passed"])


if __name__ == "__main__":
    unittest.main()
