# Production hardening — 2026-12-02

Status: application hardening verified locally; deployment verification in progress.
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
  Creating the workflow is not evidence that a hosted run passed.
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

## Security and qualification gates

Docker Scout 1.28.0 scans of the pre-rebuild candidate tags:

| Image | High/Critical findings | Disposition |
| --- | --- | --- |
| API `2fe92401c226` | 4 High, 0 Critical | expat (3), speex (1); scanner lists no fixed Debian 13 version |
| Web `45e17e2e63ae` | 0 | Rescan final built image |
| PostgreSQL `8c59dd898f44` | 34 | Go stdlib from base-layer gosu; runtime binary is removed; independent applicability review still required |

No findings are suppressed, and removal in a later image layer is not presented as
independent security clearance. Exact final image IDs and deploy results will be
recorded after rebuilding. Optional AI/GPU/Valkey images are outside this update's
deployment scope.

Still required: physical CCTV compatibility, actual 30-minute recording rotation,
target-capacity and long soak tests, full footage restore/fault-injection/failover
drills, deployment-specific TLS/network isolation, and commercial licensing review.
See [release checklist](RELEASE_CHECKLIST.md) for the procedures. No capacity claim
or customer deployment approval follows from unit tests or service health alone.
