"""Progressive camera load & soak orchestrator: 4 -> 8 -> 16 -> 32 -> 48 -> 60+ cameras.

Executes bounded synthetic tiers using scripts/validate_streams.py while checking
configurable 75/80/85 resource policies between tiers. Intended for dedicated
high-performance staging/production servers, not low-headroom laptops.
"""

import argparse
import getpass
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.app.services.resource_guard import ResourceGuard

DEFAULT_TIERS = [4, 8, 16, 32, 48, 60]
SOAK_PROFILES = {
    "smoke": 1860,
    "integration": 7200,
    "operational": 28800,
    "day": 86400,
    "stability": 259200,
}


def report_failures(report, run_id, tier, duration, viewers, max_p95):
    """Require complete evidence for this invocation, never the newest nearby file."""
    reported_failures = report.get("failures")
    failures = (list(reported_failures) if isinstance(reported_failures, list)
                else ["Child report failure list is missing or invalid"])
    if (report.get("run_id") != run_id or report.get("count") != tier
            or report.get("requested_duration") != duration or report.get("playlist_pollers") != viewers):
        failures.append("Child report does not match the requested run/workload")
    elapsed = report.get("elapsed_seconds")
    if (report.get("passed") is not True or report.get("completed_measurement") is not True
            or not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed) or elapsed < duration):
        failures.append("Child report does not prove a completed successful measurement")
    samples = report.get("samples")
    if (not isinstance(samples, list) or len(samples) < 2
            or any(not isinstance(s, dict) or s.get("online") != tier or s.get("recording") != tier for s in samples)):
        failures.append("Child report lacks sustained healthy stream samples")
    p95 = report.get("api_p95_ms")
    if not isinstance(p95, (int, float)) or not math.isfinite(p95) or not 0 <= p95 <= max_p95:
        failures.append("API p95 latency is missing, invalid, or over the limit")
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tiers", default=",".join(map(str, DEFAULT_TIERS)),
                        help="Comma-separated camera tiers (default: 4,8,16,32,48,60)")
    parser.add_argument("--duration", type=int, default=120,
                        help="Seconds per tier (default: 120; ignored if --soak is used)")
    parser.add_argument("--soak", choices=sorted(SOAK_PROFILES), default="",
                        help="Run a single sustained soak profile (smoke=31m, integration=2h, operational=8h, day=24h, stability=72h)")
    parser.add_argument("--viewers", type=int, default=0, help="Concurrent playlist viewer pollers (0-4)")
    parser.add_argument("--warn", type=float, default=75)
    parser.add_argument("--reduce", type=float, default=80)
    parser.add_argument("--block", type=float, default=85)
    parser.add_argument("--max-p95-ms", type=float, default=500.0, help="Fail tier if API p95 latency exceeds ms")
    parser.add_argument("--network-interface", default="")
    parser.add_argument("--network-mbps", type=float, default=0)
    parser.add_argument("--dry-run", action="store_true", help="Inspect telemetry and print execution plan without starting cameras")
    parser.add_argument("--prompt-password", action="store_true", help="Prompt once for the current validation administrator password")
    args = parser.parse_args()

    try:
        tiers = [int(item.strip()) for item in args.tiers.split(",")]
    except ValueError:
        parser.error("Supply comma-separated positive increasing camera tiers")
    if not tiers or any(t < 1 for t in tiers) or any(a >= b for a, b in zip(tiers, tiers[1:])):
        parser.error("Supply positive strictly increasing camera tiers (60 is not a cap)")
    duration = SOAK_PROFILES[args.soak] if args.soak else args.duration
    if (not 30 <= duration <= 259200 or not 0 <= args.viewers <= 4
            or not 0 < args.warn < args.reduce < args.block <= 100
            or not math.isfinite(args.max_p95_ms) or args.max_p95_ms <= 0
            or not math.isfinite(args.network_mbps) or args.network_mbps < 0
            or bool(args.network_interface) != (args.network_mbps > 0)):
        parser.error("Invalid duration, viewers, thresholds, latency limit, or network interface/capacity pair")
    if args.soak:
        tiers = [tiers[-1]]

    guard = ResourceGuard({
        "storage": ROOT,
        "resource_thresholds": (args.warn, args.reduce, args.block),
        "resource_network_interface": args.network_interface,
        "resource_network_mbps": args.network_mbps,
    })

    baseline = guard.snapshot()
    print(f"Baseline telemetry: level={baseline['level']} admit_new={baseline['admit_new']} metrics={baseline['metrics']}")
    if args.dry_run:
        print(json.dumps({
            "mode": "dry_run",
            "tiers": tiers,
            "duration_seconds": duration,
            "thresholds": [args.warn, args.reduce, args.block],
            "pass_criteria": {
                "all_measured_samples_online_with_advancing_recording_heartbeats": True,
                "zero_harness_failures": True,
                "api_p95_ms_max": args.max_p95_ms,
                "max_resource_level": "reduce_before_block",
            },
            "baseline": baseline,
        }, indent=2))
        return

    out_dir = ROOT / "storage/deployment-validation"
    out_dir.mkdir(parents=True, exist_ok=True)
    child_env = os.environ.copy()
    if args.prompt_password:
        child_env["VMS_VALIDATION_PASSWORD"] = getpass.getpass("Current administrator password: ")
    tier_results = []
    for tier in tiers:
        guard.last_sample = 0
        snap = guard.snapshot()
        if not snap["admit_new"]:
            print(f"Tier {tier} skipped safely: resource pressure level={snap['level']} metrics={snap['metrics']}")
            tier_results.append({"tier": tier, "status": "blocked_by_resource_guard", "telemetry": snap})
            break

        run_id = uuid4().hex
        report_file = out_dir / f"streams-{run_id}.json"
        cmd = [
            sys.executable, str(ROOT / "scripts/validate_streams.py"),
            "--count", str(tier),
            "--duration", str(duration),
            "--viewers", str(args.viewers),
            "--warn", str(args.warn),
            "--reduce", str(args.reduce),
            "--block", str(args.block),
            "--run-id", run_id, "--report", str(report_file),
        ]
        if args.network_interface:
            cmd += ["--network-interface", args.network_interface, "--network-mbps", str(args.network_mbps)]
        print(f"\n=== Running Tier {tier} cameras ({duration}s) ===")
        child_failures = []
        returncode = None
        try:
            proc = subprocess.run(cmd, cwd=str(ROOT), env=child_env, check=False)
            returncode = proc.returncode
        except OSError as error:
            child_failures.append(f"Child launch failed: {type(error).__name__}")
        try:
            report_data = json.loads(report_file.read_text(encoding="utf-8"))
            if not isinstance(report_data, dict):
                raise ValueError("Expected report object")
            child_failures.extend(report_failures(report_data, run_id, tier, duration, args.viewers, args.max_p95_ms))
        except (OSError, ValueError, TypeError):
            report_data = {}
            child_failures.append("Child evidence report is missing or invalid")
        if returncode != 0:
            child_failures.append(f"Child exited unsuccessfully: {returncode}")
        p95 = report_data.get("api_p95_ms")
        passed = not child_failures
        tier_results.append({
            "tier": tier,
            "status": "passed" if passed else "failed",
            "returncode": returncode,
            "api_p50_ms": report_data.get("api_p50_ms"),
            "api_p95_ms": p95,
            "failures": child_failures,
            "evidence_file": report_file.name if report_file.exists() else None,
        })
        if not passed:
            print(f"Stopping progression after tier {tier} did not pass.")
            break

    passed = len(tier_results) == len(tiers) and all(item["status"] == "passed" for item in tier_results)
    summary_path = out_dir / f"progressive-load-{uuid4().hex}.json"
    summary = {
        "generated_at": time.time(),
        "requested_tiers": tiers,
        "duration_seconds": duration,
        "pass_criteria": {"max_api_p95_ms": args.max_p95_ms, "require_zero_failures": True},
        "results": tier_results,
        "passed": passed,
        "evidence_scope": "Synthetic status/heartbeat load only; not production camera capacity, decoded continuity, or rotation certification",
    }
    summary_path.write_text(json.dumps(summary, indent=2))
    print(f"\nSummary written: {summary_path}")
    if not passed:
        sys.exit(1)


if __name__ == "__main__":
    main()
