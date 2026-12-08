# Production hardening — 2026-12-02

Status: application hardening, GitHub CI and the existing local Docker validation
deployment verified at application revision `abd202c` (`0.1.0-rc3`).
Customer production approval remains blocked by the explicit gates below.

## Codec and API follow-up (2026-12-02 working tree)

### Subsequent operator workflows (2026-12-03; review Docker candidate)

Saved per-user layouts, recording bookmarks, server-side recording search and
timezone-aware weekly recording policies are now integrated in API, recorder and
frontend. See [research, operator instructions and limitations](PRODUCT_RESEARCH.md).
Production uploads remain disabled. Bookmarks are not automatic retention holds.

- Migration chain: `0006_retention_workers` → `0007_operator_workflows` →
  `0008_recording_policy`. Both models register in shared metadata before database
  initialization and in Alembic's environment. Apply migrations with the existing
  initialization workflow before starting updated API/recorder workers.
- Fresh SQLite installation and an existing 0006 schema both upgrade successfully;
  rerunning upgrade is idempotent and protected evidence metadata is preserved.
  The 0008 downgrade deliberately refuses: dropping schedules could unexpectedly
  resume continuous recording. Plan rollback with a tested backup/restore procedure,
  not an automatic downgrade or version-table edit.
- Final combined command:
  `python -m pytest backend/tests services/ai_engine/tests scripts/tests -q -p no:cacheprovider`
  using Python 3.12: **310 passed, 61 subtests passed** in 113.41 seconds.
  This includes the 48 operator-workflow tests; counts are not additive.
- After final OCI archive/attestation and PowerShell 5.1 importer fixes, the focused
  packager suite passed **23 tests and 57 subtests**; these overlap the combined
  suite. Real PowerShell stub tests verify matching IDs, pre-load conflict refusal
  and rejection of an identity mismatch after loading.
- `node --test frontend/tests/*.test.mjs`: **16 passed**. Final TypeScript/Vite
  production build passed. Checked backend/editor diagnostics and diff whitespace
  checks were clear.
  Including the four PostgreSQL launcher regression tests: **20 Node tests pass**.
- Isolated real-API/browser checks passed for login, layout creation, bookmark
  creation, schedule save, reload persistence and exact processing/all semantics.
  Synthetic cameras stayed stopped; no footage playback or physical-camera claim.
- PostgreSQL 18 smoke initially stopped at the RAM guard, then passed after memory
  became available: fresh install, 0006→0008 upgrade, idempotence, preserved evidence,
  schedule/bookmark/search APIs and concurrent layout admission (cap 19 plus four
  competing inserts returned exactly 201/409/409/409). The disposable container
  used tmpfs, no customer volumes, and was removed after verification.
- New API/recorder image: `intelligent-vms-api:review-20261203`, ID
  `sha256:594c72490baed2f315ffd50b8f834be39b790ea8e5e3629ddff287ac9a43665e`.
  Web: `intelligent-vms-web:review-20261203`, ID
  `sha256:9a3218a5f70dd21fa8f9ce4b5af3e6ab7ac1fb1532865e83bd41c8656ce44d0d`.
  Both contain the new workflows; the historical image below does not.
- Six generated codec build fixtures passed, including H.264, HEVC 8/10-bit,
  ProRes 422 HQ/4444 and containerized rawvideo. Exact-image synthetic RTSP
  H.264 and HEVC recording/decode tests also passed. Format boundaries below
  still apply: this does not enable production file uploads or proprietary RAW.
- Exact review-image security scans: API **4 High / 0 Critical**, PostgreSQL
  **34 High** inherited-layer findings associated with removed `gosu`; web,
  Redis and MediaMTX **0 High / 0 Critical**. Removing the runtime binary does
  not erase inherited layers or resolve their findings. No findings waived.
- Isolated Docker acceptance reproduced a live HLS redirect losing a mapped TLS
  port. The web proxy now emits relative redirects (`absolute_redirect off`),
  preserving the caller's origin; the acceptance client rejects cross-origin
  redirects. Live HLS passes after rebuilding. See
  [nginx redirect semantics](https://nginx.org/en/docs/http/ngx_http_core_module.html#absolute_redirect).
- Full isolated Docker acceptance passed with these exact image IDs: fresh
  PostgreSQL/migrations, hostname-verified localhost TLS, login/secure cookies,
  disabled docs, camera CIDR denial, authenticated HLS, two completed 10-second
  segments, protected recordings and authorized byte ranges; layout/bookmark/
  exact search APIs; schedule stop/resume preserving live HLS; recorder takeover;
  publisher/MediaMTX/PostgreSQL/API restart recovery; database and footage restore
  with matching counts/hashes, camera decryptability, protection and ffprobe;
  logout revocation. Fixture containers were removed; synthetic volumes/backups
  remain recoverable. No customer database, footage or deployment was touched.
  Local evidence: `storage/deployment-validation/vms-accept-c207437d1e71/report.json`.
- This is an internal review candidate, **not production approved**. The bounded
  synthetic test is not physical-camera/browser-video qualification, real
  1800-second rotation, capacity/long soak, security or commercial licensing sign-off.

### Earlier codec candidate evidence

This follow-up is a separate engineering candidate, not the previously deployed
revision above. It does not enable production uploads or virtual cameras.

- Reproduced five failing cases and fixed three API defects: existing recording
  intent survives transient media-control failures; failed camera deletion retains
  a stopped, retryable row until both media paths are removed; account updates and
  password resets reject a target role changed after authorization (HTTP 409).
- Added an offline build gate in `backend/Dockerfile`, running
  `python -m services.recording_engine.codec_check` as the non-root runtime user.
  It generates actual media, checks PyAV decoding, runs the existing segmentation
  command, decodes output frames and verifies H.264/HEVC MP4/MKV stream-copy.
- Baseline: 213 Python tests plus 13 subtests passed; 15 frontend test entries
  passed. After fixes: 53 focused API tests passed, followed by 29 codec, control,
  hardening and production-boundary tests. Frontend production dependency audit
  reported zero vulnerabilities. These overlapping runs are not additive counts.

| Input | Verified file-engine behavior | Production boundary |
| --- | --- | --- |
| H.264 MP4 | Decode, H.264 normalization, MP4/MKV copy | RTSP camera path exists |
| H.265/HEVC MP4, 8/10-bit | Decode, H.264 normalization, MP4/MKV copy | Browser playback depends on client decoder support |
| ProRes 422 HQ / 4444 MOV | Decode and H.264 normalization | File import is disabled in production; not a supported live CCTV source |
| Uncompressed `rawvideo` BGR24 AVI | Decode and H.264 normalization | File import is disabled in production |
| Headerless RAW, BRAW, ProRes RAW, RED R3D | Not qualified | No support claim; requires explicit format/workflow selection |

Normalization is lossy 8-bit YUV420 H.264, not archival preservation of RAW,
10-bit color, alpha, HDR metadata or ProRes. The raw-video fixture is a container
with width/height/timing metadata, not a generic `.raw` file. See
[FFmpeg rawvideo requirements](https://ffmpeg.org/ffmpeg-formats.html#rawvideo)
and [MediaMTX browser codec limitations](https://mediamtx.org/docs/read/web-browsers).
Decoder availability alone does not establish an enabled customer workflow.

Reproducible isolated RTSP qualification is provided by
`python scripts/verify_codec_rtsp.py --image intelligent-vms-api:codec-check-20261202`.
It uses generated H.264/HEVC, the production recorder command and MediaMTX, with
no host ports or customer volumes. Physical cameras and capacity/soak qualification
remain separate release gates.

### Historical codec-only candidate result (December 2)

- Image: `intelligent-vms-api:codec-check-20261202`, Linux/amd64, user `recorder`.
- Image ID: `sha256:543b8ce264d59aad4d94583dc4e16c693b0076330083b226a87b622cf0142a36`.
- Built with `--no-cache-filter runtime`; OS packages were fetched and upgraded
  afresh, not inherited from an old cached apt-install layer. `pip check` passed.
- Image-build codec gate: all six fixtures passed. Isolated RTSP/TCP smoke passed:
  H.264 produced 3 decoded MP4 segments / 79 frames; HEVC produced 3 / 85 frames.
  The receiver runs for 8 seconds to accommodate initial probing/keyframe wait.
  This is not a frame-loss, physical-camera or 30-minute rotation certification.
- Docker Scout 1.28.0: **4 High, 0 Critical** in 539 indexed packages, unchanged
  after the fresh rebuild: `CVE-2026-117610`, `CVE-2026-118370`,
  `CVE-2026-137992` (expat) and `CVE-2026-116741` (speex). The scanner reports
  no fixed Debian 13 package version. No finding was suppressed.
- Full isolated deployment acceptance was attempted but refused to start at the
  harness's 85% host-resource guard; a subsequent RAM measurement was 95%.
  No guard was bypassed. That codec-only candidate's acceptance was unverified;
  the new December 3 review images have now passed the acceptance detailed above.
  No existing deployment or customer footage was changed.
- **Do not ship as a production-approved image.** Resolve/disposition the scan
  findings, rerun deployment acceptance with sufficient host resources, complete
  target-camera/load/soak qualification, and decide the ProRes/RAW import workflow
  and exact RAW variants. Production file import remains deliberately disabled.

## Changes

- Production Compose sets `VMS_ENVIRONMENT=production`. Startup rejects insecure
  cookies, SQLite, unmanaged migrations, enabled API docs, empty/unrestricted camera
  networks, invalid booleans/proxy CIDRs and invalid capacity settings. The isolated
  validation API explicitly selects `validation` and may expose documentation.
- Login performs a conditional account update in the session-creation transaction,
  rejecting credentials invalidated by a concurrent password reset/deactivation.
  Database failures produce sanitized JSON responses; managed SQLite connections
  retain foreign-key enforcement.
- Retention acquires a database write lock on each eligible recording before
  unlinking. Acknowledged protection wins; protection arriving during deletion waits
  and returns not-found instead of falsely reporting success. Changed paths,
  multi-segment metadata and active recordings are preserved. No existing footage
  is deleted by the regression tests; they use isolated temporary fixtures.
- Control Room preserves paging, camera identity, filtering and error visibility;
  supports nested camera fullscreen, in-tab fallback, Escape, session expiry and
  responsive layouts. The controller is cleaned up on navigation/sign-out.
- GitHub Actions runs backend/AI tests, frontend build/tests, package advisory
  checks, container builds, dependency consistency and PostgreSQL persistence checks.
  Both jobs passed in [the hosted run](https://github.com/mayanksrivastava963-lang/Intelligent-VMS/actions/runs/46813423400).
- Existing candidate base-image updates are retained: Python Debian Trixie,
  Nginx Alpine 3.23 and PostgreSQL Alpine 3.23, with pinned digests.

## Local verification

- Python 3.14.4: **173 passed** across `backend/tests` and
  `services/ai_engine/tests`, including both retention/protection race directions.
  Local AI packages: torch 2.15.0 / torchvision 0.29.2; Docker's optional AI runtime
  has a different pinned pair and is not certified by this run.
- Frontend: production TypeScript/Vite build passed; **15 Node test entries passed**.
  Browser checks used mocked camera data at five viewport sizes, including final
  page, nested fullscreen, fallback Escape, filters and session expiry.
- Locked backend package audit: no known vulnerabilities. Frontend production
  dependency audit: zero vulnerabilities. These are not container/OS scan results.
- Production validation Compose resolves; editor diagnostics and `git diff --check`
  passed for the changed code.
- GitHub's fresh Linux/Python 3.12 job installed the locked backend packages and
  torch 2.11.0 / torchvision 0.26.0, then passed backend/AI tests, frontend build/tests
  and advisory checks. The container job built all three images and passed the
  non-root/dependency and PostgreSQL persistence checks.

## Deployed verification

- Rebuilt API, web, PostgreSQL and cache images through the supported start script.
  Incremental cached builds used `COMPOSE_PARALLEL_LIMIT=1`, a deliberate 4 GiB
  free-memory floor, and the unchanged 85% CPU/RAM admission cutoff. These settings
  are local build accommodations, not production hardware sizing.
- Existing local validation services are running; all configured health checks
  passed. HTTPS `/api/version` returns build `abd202c`, version `0.1.0-rc3`.
- Verified frontend/SPA routes, anonymous access denial, write-header enforcement,
  login, Secure/HttpOnly cookies, authenticated routes, active-storage write/read,
  byte-range playback, MP4/MKV downloads, logout and session revocation.
- Existing data remains: 3 cameras and 4 recordings. The administrator's current
  password differs from its bootstrap environment value; it was **not reset**.
  Authenticated smoke checks used a random temporary validation account, then
  removed it and its sessions. Existing accounts were preserved.
- An isolated PostgreSQL fixture passed fresh initialization and persistence across
  recreation. Storage-overlay tests passed bind/named-volume mapping for all six
  services and preserved the AI model-cache mount. Fixture containers and volumes
  were removed; the live database/recording volumes were not removed.
- Pre-update rollback image tags are retained as `pre-hardening-20261202` for API,
  web and PostgreSQL. Private database/config/TLS backup is retained locally at
  `backups/vms-backup-20261202-102444` (excluded from GitHub). This is not a full
  footage backup or a completed disaster-recovery drill.

Final image IDs (manifest lists):

| Image | SHA-256 |
| --- | --- |
| API | `a9d6f4fe25430cea22c2af4a06579dc94e1f1ebd37824eb30f85f16e2a5019d2` |
| Web | `6d48a1e5fb9a1e5abd4a0d3fb24ab652bb8b22690db2969ef8341c232e72e901` |
| PostgreSQL | `d0cf669eaa700efd4574606fe03f42558bb80f9323454d8fd881792cee20ec60` |

## Security and qualification gates

Docker Scout 1.28.0 scans of the final rebuilt tags:

| Image | High/Critical findings | Disposition |
| --- | --- | --- |
| API | 4 High, 0 Critical | expat (3), speex (1); scanner lists no fixed Debian 13 version |
| Web | 0 | Final image scanned |
| PostgreSQL | 34 | Go stdlib from base-layer gosu; runtime binary is removed; independent applicability review still required |

No findings are suppressed, and removal in a later image layer is not presented as
independent security clearance. Runtime checks confirmed `gosu` absent, `su-exec`
present and API `pip check` clean. Optional AI/GPU/Valkey images are outside this update's
deployment scope.

Still required: physical CCTV compatibility, actual 30-minute recording rotation,
target-capacity and long soak tests, full footage restore/fault-injection/failover
drills, deployment-specific TLS/network isolation, and commercial licensing review.
See [release checklist](RELEASE_CHECKLIST.md) for the procedures. No capacity claim
or customer deployment approval follows from unit tests or service health alone.
