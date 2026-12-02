# Production hardening — 2026-12-02

Status: application hardening, GitHub CI and the existing local Docker validation
deployment verified at application revision `abd202c` (`0.1.0-rc3`).
Customer production approval remains blocked by the explicit gates below.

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
