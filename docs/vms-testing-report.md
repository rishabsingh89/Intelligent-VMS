# VMS feature testing report

Run date: 2026-12-05. Results below distinguish isolated software tests, Docker
validation and physical-camera qualification. Update after each completed phase.

## Latest follow-up: whole-website audit

The subsequent [whole-website audit](vms-website-audit.md) covers all twelve
destinations at four viewport widths, real-API workflow/recovery checks and fixes
for dialog accessibility/error visibility/pending saves, stale page errors and a
tablet header overflow. Current build and 18 frontend tests pass. The combined
backend/AI/scripts rerun passed **380 tests and 74 subtests in 256.07 seconds**.
These reruns overlap the historical results below; counts are not additive.
The original rollback archives are preserved. Docker verification is recorded
in the audit's deployment section when complete.

## Earlier follow-up: Quick find removed

At the user's request, the App no longer imports, builds items for, displays or
mounts Quick find, and no longer intercepts Ctrl/Cmd+K. Feature-only CSS and
irrelevant palette assertions were removed. The historical phase-1 results below
describe the earlier build; this section takes precedence for current behavior.

- Current frontend build passed; all **18 frontend tests passed** after removal.
- Real API/headless Edge verified absence of the control and Ctrl+K popup; saved
  views/reload/isolation, cross-clip/point bookmarks, session revocation, checksum
  report, alert-to-recording search and mobile layout continued to work.
- Current 6/9/16 camera-wall workspace/grid/tile measurements remained identical
  to the pre-feature baseline. Editor diagnostics for the removal were clear.
- Full Docker acceptance was attempted again without changing its safety guard,
  but the host 85% CPU/RAM preflight refused startup. One observed sample was
  88.7% host RAM. After stopping only disposable QA processes and Docker, native
  tests/browser checks could continue; unrelated user applications were not closed.
  This is a still-blocked load qualification, not a passing stress test.
- Combined run completed: **380 tests, 74 subtests passed in 192.62 seconds**:
  `pytest backend/tests services/ai_engine/tests scripts/tests -q -p no:cacheprovider`
  with a fresh `--basetemp`. This closes the previously uncombined regression
  result and includes multi-recorder shard/lease/failover logic, media failures,
  authentication, SQL migrations, storage, AI and validation/packaging harnesses.
  Mocked/isolated failover logic is not container failover or camera qualification.
- Final API image after removal:
  `sha256:a0ea0bc7a016434ada4790f3e888a51d99eddfa7cf5958da5b43ef82b8a527ed`.
  Final web image:
  `sha256:0b68c059a0b1993d8beaa463537838aec0572d872a45984625b57d13d4c1bf8e`.
  Both were installed in the existing local validation containers using
  `up --no-start --no-build` without changing volumes. Actual container JS
  `index-Cj7BeaTb.js` and CSS `index-C343I--y.css` matched the local build SHA-256.
- Under current memory pressure, the new containers were **not** force-started or
  claimed to have passed fresh runtime health/RTSP acceptance. The earlier
  phase-smoke result below remains historical. Both attempts at full acceptance
  in this follow-up were refused by the unchanged 85% preflight safeguard.
- All no-finder UI/browser regression checks passed with a temporary real API/DB;
  no customer accounts/data were reset. No additional roadmap features are
  represented as delivered by removing Quick find. Original rollback archives
  remain intact with a refreshed changed-file hash manifest.

## Baseline / environment

- Python: existing `.venv` reports Python 3.14.4; the separate `.venv-1` lacks
  pytest and is not the test interpreter. Docker runtime remains its existing
  pinned Python version. No runtime-support promise is changed by this work.
- Default pytest temporary-directory allocation failed on an existing Windows
  temp root before tests entered application fixtures. Rerun with a unique
  `--basetemp` and `-p no:cacheprovider`; do not patch product code for this.
- No customer database, recording folder, camera configuration or password is
  a fixture. New API tests use temporary DBs/files and real JWT/RBAC dependencies.
- Source/archive checkpoint completed before feature edits. No source snapshot
  of Python environments/node_modules or footage is required for code rollback.

## Automated results

1. Baseline authentication/operator-workflow tests: **77 passed in 38.56 s**.
2. Backend suite after feature implementation: **276 passed in 191.81 s**.
   A subsequent additional read-permission regression is included in the final
   focused investigation run: **24 passed in 17.74 s**. These counts overlap;
   they are not 300 distinct tests. No claim of a 277-test full rerun.
3. Frontend: **18 passed**, including cross-segment/gap plans, bounded seeking,
   125-camera quick-find coverage, saved-view order, existing stream recovery,
   fullscreen, downloads, polling and workflow permission tests.
4. TypeScript `tsc --noEmit` + Vite production build: **passed**. No new packages.
5. Acceptance redirect/validation-harness regressions: **34 passed, 17 subtests**.
6. Editor diagnostics for all changed product/test modules: **no errors**.

Commands (PowerShell; use a fresh temp directory for each pytest run):

```powershell
$runTemp = Join-Path $env:TEMP ('vms-tests-' + [guid]::NewGuid().ToString('N'))
& ./.venv/Scripts/python.exe -m pytest backend/tests -q -p no:cacheprovider --basetemp $runTemp --tb=short
node --test frontend/tests/*.test.mjs
npm.cmd --prefix frontend run build
```

## Real API/browser integration

Disposable loopback FastAPI + SQLite database with real JWT/RBAC, current compiled
App, four stopped camera metadata fixtures and an actual H.264 test video split
into two 6-second playback intervals. No customer data or physical camera access.
Test orchestration used headless Edge/CDP; fixture scripts are not shipped in the
application.

- Saved HQ view persisted via API and across login-first page reload; clearing it
  and clicking All Cameras restored the full list; another account saw no private
  layouts. Existing 6/9/16 workspace/grid/tile x/y/width/height and column values
  matched the pre-feature Docker frontend **exactly at 1440×1000**.
- Bookmark range 2–9 seconds advanced to clip 2 even with normal auto-next off,
  then paused at clip-2 offset 3. Point bookmark at 8 paused at clip-2 offset 2.
  Manual Play after completion cleared bookmark mode. This is not frame stepping.
- Digital crop zoom 2× changed video content without transforming native controls;
  reset and bounded Back 10 seconds paused at zero. Crop support was detected in
  the tested Edge build; unsupported-browser path retains native playback.
- A downloaded JSON checksum report matched SHA-256 computed independently from
  the real original MP4 file. Manager-only control/API were hidden/denied to a
  viewer, while the pre-existing recording.read export policy remained intact.
- End one other login, cancel confirmation, then End other sessions left the
  current login active. Backend tests additionally replay revoked JWTs and check
  cross-user isolation, current-session refusal and 250-row bounded pagination.
- Alert handed off to real camera/date recording search; Ctrl+K selected Reception.
  Mobile 390×844 showed no horizontal overflow; dialog keyboard/focus/Close/Escape
  paths worked. **No JavaScript runtime exceptions.**

## Integrity/security/performance evidence

- F05 tests cover missing/wrong-size/path-escape/nonregular files, changed content,
  incomplete recordings, failed retention races, busy slots, byte/time limits,
  missing write header, unauthenticated/read-only/manage-without-read denial,
  sanitized output and audit events.
- Windows reproduced a genuine `stat` versus `fstat` legacy ctime difference on
  copied video files. The check now compares each API's complete fingerprint to
  itself and compares shared identity/size/mtime across them. A regression uses
  distinct creation/modified times; mutation-during-hash still fails closed.
- Hashing an **8 MiB** fixture stayed below **4 MiB traced peak allocation**;
  reads are chunked. There is one job/process, no background check polling and no
  database connection held through file hashing. This is not a disk throughput
  or 100-camera streaming benchmark.
- Existing JWT/cookie/write-header/network admission/recording safeguards remain
  active. No new dependencies or biometric features. Checksums are unsigned
  current-byte measurements, not a capture-authenticity or custody certification.

## Docker validation

The initial full-harness fixture put its synthetic camera on the protected control
network. Production source admission correctly rejected it. The **test harness**
now uses separate internal camera/control networks and verifies both loopback and
control-plane source denial; application admission rules were not relaxed.
The old harness also expected JWTs to survive an API restart, conflicting with the
existing intentional restart-revocation policy. It now checks 401 and reauthenticates.

The full dual-recorder run reached synthetic RTSP online, authenticated HLS, two
completed 10-second clips, range playback and protection checks, then stopped at
the **host RAM 85% safety guard**. No guard bypass and no customer services/data
were used. Full failover/restart/backup-restore qualification remains incomplete
on this host. Failed reports remain distinguishable from successful reduced scope.

A deliberately smaller `--feature-smoke` run uses one recorder and does **not**
claim full reliability/capacity certification. It passed seven groups, including
PostgreSQL migrations/TLS/login, RTSP/HLS, completed clips/byte ranges/protection,
layouts/bookmarks/search, original-file hash versus exported MP4 bytes, own-session
JWT replay revocation, export/check audit and logout. First successful report:
`storage/deployment-validation/vms-accept-2482e2fc1b7a/report.json`.

```powershell
& ./.venv/Scripts/python.exe scripts/local_acceptance.py --image intelligent-vms-api:0.1.0 --web-image intelligent-vms-web:0.1.0 --segment-seconds 10 --port 18443 --feature-smoke
```

Final candidate images:

- API: `sha256:af8e763335139ac992caef837bf9355fb4d9128f181f7bdabcd828281bbc0c67`
- Web: `sha256:08bc0f402a25ae740ec864af03d1342bddf23e5f9f3442477f27c215c7094781`

The exact final-image feature-smoke repeat passed clean production install,
migrations/TLS/auth/cookie/docs/network-denial checks, then stopped at host RAM
85%, before repeating the complete streaming/feature sequence. Its failed status
is retained in `storage/deployment-validation/vms-accept-5705dfa59a9c/report.json`;
it is **not** counted as a full final-image acceptance pass. The preceding successful
phase smoke above used the same integrity service, with subsequent stricter
read+manage gating and final UI refinements covered by focused/API/browser tests.

The final existing local `intelligent-vms-validation` stack was actually recreated
on the final images with its original database/recording volumes, not just retagged.
API, web, recorder, retention, database and Redis health checks passed. Served JS
`index-CeESmAM7.js` and CSS `index-IPBW1fmY.css` matched the local production build
byte-for-byte. Both `/api/auth/session` and the new `/api/auth/sessions` returned
401 anonymously. Current user credentials were not reset to obtain a test login.

Checkpoint validation uses original archive/image hashes, a 322-file baseline,
per-change before/after hashes and a read-only restore `-CheckOnly` command. The
restore parser and actual original-file extraction are checked; no rollback of the
installed version/database is performed merely to test the restore option. Keep
this distinction from a full disaster-recovery rehearsal.

One non-failing existing Vite test fixture warning reported HMR port 24678 already
in use during parallel tests; all 18 tests passed. No production browser exception
was observed. Physical-device/load and full reliability limits below still apply.

## Coverage matrix

| Area | Evidence / result |
| --- | --- |
| Existing backend/auth/recording/storage | Existing regression suite, no weakened dependencies |
| Sessions | Unauthenticated/cross-owner refusal, write-header checks, pagination, current-session protection, real revoked-token replay |
| Integrity | Known SHA-256, authorization, missing/outside/changed/nonregular files, incomplete status, resource/busy/size/time limits, sanitized JSON/audit |
| UI | Existing Node suite + focused integration helpers, TS/Vite build, loading/error/permission states |
| Browser | Real App with controlled API/media plus real isolated API where practical; saved views, bookmark seek/range, quick find, sessions, checksum, review tools, alert handoff |
| Live regression | Same 6/9/16 geometry; existing autoplay/recovery/drag/fullscreen tests; controlled synthetic source where available |
| DB compatibility | Existing migration tests + no new schema/migrations required in phase 1 |
| Performance/security | Bounded requests/jobs/memory; no export of secrets; ownership/role/write-header checks; no new dependencies |
| Docker | Build current images, health checks, serving exact compiled assets, unauthenticated 401; stop Docker after checks |
| Rollback | Source/image archive hashes, exact per-file before/after manifest, guarded restore syntax/check mode; no destructive full data-restore rehearsal |

## Qualification limits

Physical PTZ/ONVIF, true camera-signed video, synchronized 100-camera playback,
target-host 100+ camera load/soak, GPU hardware and redundant storage/failover are
not verified. A synthetic test or healthy container does not remove those gates.
Existing security-scan findings in production documentation are historical, not
new scans; do not label this delivery government-certified or production-approved.
