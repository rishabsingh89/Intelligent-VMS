# Whole-website audit — 2026-12-05

## Scope and environment

Production frontend build served to headless Microsoft Edge with the real FastAPI
application, real JWT/RBAC, a disposable SQLite database, four stopped camera
fixtures and a decoded H.264 recording spanning two clips. Customer accounts,
camera settings, databases and footage were not used as disposable fixtures.

Twelve destinations were rendered at **1440, 1024, 768 and 390 CSS pixels**:
Dashboard, Live View, Manage Cameras, Saved Videos, Camera Alerts, Smart Alerts
Setup, Server Health, Disk Storage, User Accounts, User Roles, Login History and
Settings. All 48 checks completed without document-level horizontal overflow,
invalid rendered numeric/date values or JavaScript runtime exceptions. Desktop
and mobile screenshots were inspected during the audit.

## Reproduced issues fixed

- User-create/edit/password errors now appear inside the open dialog rather than
  behind its backdrop. The user dialog has an accessible name and modal semantics.
- User and add-camera dialogs use the existing Escape/Tab focus-management hook.
  Busy dialogs cannot close or change their form fields during submission.
- Synchronous pending guards prevent rapid repeated submits from sending duplicate
  user or camera create requests. A deliberately delayed user write produced one
  request despite immediate duplicate submissions.
- Live View's tablet header no longer overflows at 768px. The clock is hidden only
  in the narrow tablet header; the user name truncates. The approved desktop wall
  and 6/9/16 camera-grid geometry are unchanged.
- Page-specific action errors clear when navigating to another page. Independent
  background refresh errors retain their own state and are not suppressed.

## Exercised workflows

| Area | Observed behavior |
| --- | --- |
| Authentication | Invalid credentials stay locked; sign-out works; fresh reload requires login; session expiry clears an open admin dialog before viewer login |
| Permissions | Viewer cannot access admin destinations or camera write controls; existing JWT/RBAC automated regressions pass |
| User accounts | Create, duplicate-name inline error, edit, password reset, deactivate/reactivate, search, pending-save controls, Tab containment and Escape |
| Cameras | Search, edit name/location, save recording schedule/window; RTSP remains plain text; invalid URL reports inline; Escape closes add dialog |
| Recordings | Search/clear, playable original clips, clip selection, lock/unlock and simulated playback error/retry |
| Storage | Status, real temporary-directory write check, setup disclosure, safe quoted folder commands and recovery after deliberately injected 503 |
| Alerts/settings | Search, acknowledge/history and extra-large control preference |
| Delivered review tools | Saved views/reload/account isolation; point/range cross-clip bookmarks; session revocation; original checksum report; alert-to-recording navigation |
| Removed Quick find | No header control or Ctrl+K popup; normal camera/recording searches still work |

Negative checks intentionally produce HTTP 400/409/401 and an injected storage
503. These are exercised recovery paths, not successful requests or hidden
failures. Camera fixtures use valid encrypted, stopped loopback sources; no
physical-camera connectivity result is inferred from them.

## Automated results

- TypeScript check and production Vite build: **passed**.
- Frontend Node suite: **18 passed**. Parallel Vite test servers emitted a
  development WebSocket-port warning on this host; no test failed and the
  production browser run had no JavaScript console/runtime errors.
- Combined backend, AI-engine and scripts suite: **380 passed, 74 subtests
  passed in 256.07 seconds**, with a unique temporary test directory and cache
  provider disabled. These counts overlap the earlier feature report and must
  not be added to those older counts.
- Real-API Edge workflow and responsive audit: **passed**.
- Separate real-API regression for delivered review tools, Quick find absence,
  mobile layout and baseline desktop wall measurements: **passed**.
- Editor diagnostics for changed application/CSS files: **clear**.

## Boundaries

This is a broad software audit, not a guarantee that no future error is possible.
It does not certify physical ONVIF/PTZ devices, every camera vendor/codec,
hardware failover, multi-recorder container stress or 100+ camera capacity.
Earlier full Docker load acceptance was blocked by the unchanged host 85% resource
guard; isolated logic tests do not replace target-hardware soak/load tests.

The original approved-design source/offline-image rollback remains preserved.
A separate pre-audit source snapshot also exists. No authentication format,
database schema, camera grid, dependency or production topology changed here.

## Docker update and rollback verification

- API image: `sha256:51a7fd707059d029dbcfb7c08dcef15747dccad7be14208b8d17a33542cd4f4c`.
- Web image: `sha256:02eca932f5585aa5562cd3aa3fa088117307aa2edf26bf9e41e0519d1cee7f70`.
- Recreated the existing local validation API, initializer, recorder, retention
  and nginx containers with `up --no-start --no-build`; volumes were retained.
- Copied JS/CSS from both actual stopped API/nginx containers and compared them
  against the tested local production build. Every SHA-256 matched:
  `index-CjWk437H.js` and `index-DTMWM7N2.css`.
- Fresh startup/health and camera-stream acceptance were not forced: after
  building, the host had approximately 93% RAM in use. This is an installed-image
  verification, not a passing fresh Docker runtime/load test. Docker was stopped
  after installation and verification, consistent with the user's preference.
- Original pre-feature API/web image identities still matched the saved
  checkpoint. Original source/offline-image archives were not overwritten; only
  the accepted current-file hashes in the guarded rollback manifest are updated.
