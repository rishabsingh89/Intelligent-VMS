# Test Report — Intelligent-VMS 0.1.0-rc3 (2026-11-27)

## Server handoff completion (2026-12-02)

- Runtime code commit: `46f581a`; API build metadata embeds the full commit and UTC build time. Source was pushed to GitHub main. Later handoff documentation commits do not change runtime code.
- Database backup now works in Windows PowerShell 5.1 and preserves dump bytes without shell conversion. Private backups are ACL-restricted and excluded from Git/build contexts. Restore checks manifest paths/checksums before any database changes.
- Executed a real dump and isolated database restore: counts matched **2 users / 3 RTSP cameras / 4 recordings / 4 segments**. Fixture databases were removed; the original database and recordings were preserved. This verifies the database path, not a complete footage restore drill.
- Fixed the bundled PostgreSQL 18 volume target. Fresh initialization and data persistence through container removal/recreation passed, including after replacing the old Go-based privilege helper with distribution `su-exec`.
- Applied available PostgreSQL/Redis OS security updates and rebuilt their images. Redis High/Critical findings decreased **7 to 0**; PostgreSQL raw findings **42 to 35**. Scout still attributes 34 findings to the removed `gosu` binary in a base layer; its absence was verified in the final running container. Independent applicability review remains required. API remains **4 Critical / 95 High**, web **1 High**, MediaMTX **0 High/Critical**. See [all five image IDs and findings](release-evidence/server-handoff-2026-12-02.json).
- Five Compose overlays validated, including Valkey clearing the Redis build. All PowerShell deployment scripts parse. Runtime `pip check` passed. Updated local validation services passed health checks with existing data.
- Final HTTPS smoke passed on runtime build `46f581a`: verified TLS, login/session checks, active storage write/read, playback and MP4/MKV downloads, logout/revocation. Four retained recordings and three cameras remained visible; the temporary verification account was removed.
- Dated source/portable packages include storage helpers, patched infrastructure images (portable), installation instructions and current evidence; they exclude private environment/TLS/database/footage. Optional AI is absent from the portable archive.

Production hardware/camera/soak tests, complete footage restore/fault drills, remaining security findings and commercial approval are still open. These artifacts are staging candidates, not a claim of unrestricted production readiness.

## Storage connection and visible RTSP follow-up (2026-12-02)

- Backend + AI: **147 passed in 87.61 seconds**, including six storage diagnostic/permission/error cases. Tests used a fresh workspace temporary directory because the default Windows temp directory denied access.
- Frontend: TypeScript/Vite production build and all six existing Node tests passed. Both camera RTSP inputs now use visible text. VS Code reported no errors in the changed backend/config/storage and frontend files.
- Server storage helper: actual Docker bind-folder and existing named-volume write/read/cleanup checks passed as UID 10001. Switching while the validation deployment runs was correctly refused. Compose integration tests verified shared storage across all six API/migration/recorder/retention/AI/distributed services, preserved the separate AI cache, and did not add AI to a portable model. Literal dollar signs were verified in an actual disposable container mount.
- API and web Docker images rebuilt successfully; guarded validation startup passed after the tests released memory. API, web, recorder, retention, PostgreSQL and Redis health checks passed. Production storage was not switched during testing.
- Current API image: `sha256:16821c145f600df1bdbab9657791c1f5e95edccc4b6d0ae3880b05a86c36598c`; web: `sha256:5d03ca2975a0fe62d72ad1bd0ff87cee94ffa8cca03ec15cafe29c89d13065ed`.
- Post-deploy HTTPS smoke passed with certificate verification: login/session/RBAC reads, storage capacity and actual write/read test, missing write-header refusal, Range playback, MP4/MKV downloads, logout and session revocation. Three configured cameras and four retained recordings remained visible. The temporary validation administrator and its sessions were removed; existing accounts were preserved.
- Physical NFS/SMB server behavior, storage migration with real footage and destination hardware throughput remain untested. Earlier image security findings remain open; this follow-up did not rescan images or regenerate the portable archive. Updated portable packaging scripts include the storage helper on the next packaging run.

## Final backend and Docker review (2026-12-02)

**Functional verification passed locally. Production release remains blocked by unresolved image security findings and the server/hardware checks below.**

- Full backend + AI suite: **141 passed in 71.86 seconds**, including eight new regression cases. VS Code reported no backend diagnostics; local and container `pip check` passed.
- Fixed explicit-null account updates causing server errors or misleading database-conflict responses, and whitespace-only names. Invalid values now return sanitized HTTP 422 responses.
- Export limits now include transfer time; temporary files and slots are released on completion or disconnect. Remux requests check temporary-disk headroom. Nginx allows 330 seconds for the backend's 300-second preparation timeout and disables export buffering.
- Built both production Dockerfiles, including the frontend TypeScript/Vite build, and applied available Debian/Alpine updates. API build metadata now follows dependency layers to preserve their cache across ordinary rebuilds.
- Patched images run with the isolated validation configuration at `https://localhost:8443`. API, Nginx, PostgreSQL, Redis, recorder and retention health checks passed; MediaMTX and synthetic source are running. Migrations exited 0 at `0006_retention_workers` (head); Nginx syntax passed.
- HTTPS checks passed: frontend/SPA refresh, health/version, protected endpoints, request-header enforcement, secure/HttpOnly cookies, login, users/roles/cameras/recordings/metrics/audit reads, Range playback, MP4/MKV downloads, logout and session revocation. Four retained recordings and three configured cameras were visible.
- Authentication used a random temporary administrator in the isolated validation database; the account and sessions were removed afterward. Existing credentials were preserved. Environment bootstrap passwords do not match the existing administrator, so that person's current password was not verified.
- API image: `sha256:7f76e7488873b31841a216e2e781d676579df9e6df1ffcbee73a018f2831dd0c`; web image: `sha256:6917cce380b384bea36b9f22994d2cf0298a706e0dc12dd149f23494e871e3d3`. Built from the current uncommitted working tree based on `1679ba1`.
- Docker Scout 1.28.0 High/Critical scans: API **101 to 99** findings (**4 Critical, 95 High**); web **5 to 1** (**1 High**). Six findings were removed. Remaining API findings have no fixed version listed for the current Debian branch. Web finding `CVE-2026-107891` lists musl `1.2.6-r6`, while the configured Alpine 3.24 repository offers `1.2.6-r3`.
- Findings are scanner observations, not demonstrated exploits; applicability still needs review. Other service images were not scanned. See [scan evidence](release-evidence/production-review-2026-12-02.json) and [release gates](RELEASE_CHECKLIST.md).

This run used the development resource profile. Host memory pressure occurred during builds; it does not certify production capacity. Live 30-minute rotation, physical camera compatibility, long soaks and backup/restore drills remain unexecuted in this review.

## Follow-up Validation (Later on 2026-11-27)

- Full backend and AI test suite: **127 passed in 103.46 s** after adding offline admin recovery, validation-secret rewrite, and migration revision-length coverage.
- Live validation database: rotated PostgreSQL credential connected successfully; four stored RTSP camera sources decrypted with the rotated session secret after a WSL/database restart.
- RC3 Docker build: **not passed**. The guarded attempt was interrupted when host RAM reached 92.4% used. API and browser checks were not rerun; only PostgreSQL is currently running.

## Observed Test Results (`0.1.0-rc3` Source Tree)

| Check | Command | Observed Result |
| --- | --- | --- |
| Full Backend + AI Pytest Suite | `services\ai_engine\.venv\Scripts\python.exe -m pytest backend/tests services/ai_engine/tests -p no:cacheprovider -q` | **124 passed in 67.56s** (0 failed, 0 skipped; SQLite/mocked unit fixtures for isolation) |
| Frontend TypeScript + Vite Build | `npm --prefix frontend run build` | **Exit 0 in 338ms** (`index.js` `288.33 kB`, `hls.light` chunk `361.95 kB` / `115.24 kB` gzip; 0 bundle warnings) |
| Docker Compose Config Validation | `docker compose --env-file ... config --quiet` | **6 / 6 configurations exit 0** (`production`, `validation`, `bundled-db`, `ai-gpu`, `valkey`, `distributed-recorders`) |
| Validation Script CLI Checks | `rotation_test.py --help`, `progressive_load_test.py --dry-run` | **Exit 0**; progressive harness accurately detected laptop RAM pressure and blocked synthetic spawning |
| Live Validation API (`127.0.0.1:8443`) | `curl -sk https://127.0.0.1:8443/api/health` & `/api/version` | `/api/health` `200 {"status":"ok"}`; `/api/version` `404` (confirms live stack runs preserved RC1 image) |

## New Regressions Covered in `0.1.0-rc3`

- `backend/tests/test_retention.py`: `--dry-run`, `protected` legal-hold footage surviving expiry and extreme low-disk pressure, `active` marker skip, DB `audit_logs` retention cleanup record, unlink-error metadata preservation, `RETENTION_CYCLE_SECONDS` minimum validation, and `PUT /api/videos/{id}/protection` RBAC + audit tests.
- `backend/tests/test_multi_recorder.py`: deterministic camera shard balancing across workers, `recorder_workers` heartbeat & stale-owner failover checks, distributed per-camera advisory lease duplicate prevention, immediate recorder stop on dropped DB lease, `/api/system/metrics` + `/api/version` schema, and live Redis `vms:ai:worker:heartbeat` AI availability + 503 pressure blocking checks.

## Unexecuted Server / Hardware Tests (Still Pending)

- Full 60-camera progressive streaming & soak runs (`4 -> 8 -> 16 -> 32 -> 48 -> 60+`, 2h/8h/24h/72h)
- Live 30-minute (`1800s`) RTSP rotation test (`scripts/rotation_test.py --segment-seconds 1800`)
- Physical CCTV camera / ONVIF / H.265 / browser WebRTC interoperability & failure recovery drills
- Clean-server deployment build (`scripts/start.ps1 -Build`) and container CVE scan
