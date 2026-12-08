# Feature delivery progress

Started: 2026-12-05. This is an incremental delivery, not a statement that every
industry capability or 100+ physical-camera qualification is complete.

| Work | Status | Evidence / next step |
| --- | --- | --- |
| Approved source + offline Docker checkpoint | Verified | 322 source paths; previous API/web images retained offline; changed-file manifest and guarded restore; see checkpoint instructions |
| Eight-platform research and baseline inventory | Analyzed | See industry research and gap analysis |
| Baseline authentication/operator regression | Tested | 77 passed using a unique pytest temp directory |
| F01 saved-view integration | Verified | Real API/browser save, reload persistence, clear view/All Cameras, per-account isolation and unchanged wall geometry |
| F02 bookmark playback integration | Verified | Real API/browser range 2–9 seconds crossed the 6-second segment boundary and paused at 9; point 8 paused in clip 2; manual Play exits completed review |
| F03 quick-find integration | Not Applicable | Removed from the application at the user's request on 2026-12-05: no header button, Ctrl/Cmd+K handler or mounted palette. Existing normal camera/recording search stays available. |
| F04 own-session management | Verified | Real API/browser end-one/end-others; JWT replay/cross-owner/current-session tests; PostgreSQL smoke |
| F05 integrity report and export-request audit | Verified | Known digests, saved JSON compared with original bytes, Windows ctime regression, retention race, read+manage checks, memory limits; PostgreSQL smoke |
| F06 playback review controls | Verified | Real decoded H.264 browser seek/pause and 2× crop; capability fallback for unsupported browsers |
| F07 alert-to-recording navigation | Verified | Real API/browser camera/time-filter handoff to Saved Videos |
| Frontend build / automated regression | Tested | Latest website-audit TS/Vite build + 18 frontend tests pass. Combined backend, AI and scripts rerun: 380 tests and 74 subtests pass in 256.07 seconds. Includes earlier focused checks; counts are not additive. |
| Whole-website responsive/workflow audit | Verified | 12 destinations at 4 widths; real-API user/camera/recording/storage/auth flows, error recovery, delivered review tools and unchanged desktop wall. See website audit for fixes, evidence and hardware/load boundaries. |
| Docker phase-1 integration | Tested | Reduced-scope RTSP/HLS/rotation/checksum/session/audit smoke passed. Final-image rerun stopped at the host RAM guard after production startup checks; final installed stack nevertheless passed health, exact asset hashes and unauthenticated session checks. See testing report for image IDs/scope. |
| Full multi-recorder acceptance / 100+ camera qualification | Blocked | Full run stopped at host RAM 85% guard; no guard bypass. Target hardware/load/soak and physical camera tests remain required |
| ONVIF/PTZ, device signing, hardware failover | Blocked | Representative approved hardware/infrastructure unavailable |
| Incident cases, camera-scoped access, availability index, synchronized playback | Analyzed | Separate coordinated authorization/schema/time-index work required |
| Biometrics / sensitive profiling | Not Applicable | Explicitly outside scope |

Allowed lifecycle labels: Discovered, Analyzed, Planned, In Progress, Implemented,
Tested, Verified, Blocked, Not Applicable. Do not turn a planned row into a claim
of completed functionality without implementation and test evidence.

No schema, authentication-token format, recording segmentation, production Compose,
streaming protocol, detection model or third-party dependency changed. The only
infrastructure-related edit is the isolated acceptance harness: separate synthetic
camera/control networks, correct re-login after API restart, and an explicit
single-recorder feature-smoke scope. This is not a production topology rewrite.

## Follow-up: Quick find removal and remaining verification

The user requested removing Quick find and completing pending work. Removal
includes the header control, keyboard interception, command-list construction,
mounted dialog and feature-only CSS. The original unmounted command-palette
source is retained for baseline compatibility; it is not imported into App or
included in its JS bundle. Tests for features that remain have been preserved.

The completed follow-up addresses the previously outstanding software verification
checks. It does not silently declare hardware-gated features or the separate
next-phase roadmap complete. All original code/Docker rollback archives remain
intact. A small additional source snapshot captures the pre-removal phase-1 files.

- Real API/browser removal regression passed, including the normal camera/recording
  workflows, views, bookmarks, sessions, checksum reports, alert search and mobile.
- Combined backend/AI/deployment regression passed: **380 tests, 74 subtests**.
  The failover/shard/lease-drop, media outage, auth, migrations, retention and query
  regression tests are included, but are not a physical 100-camera load test.
- Final API/web images rebuilt and installed in the existing local containers
  using `up --no-start --no-build`; no data volumes were removed. JS/CSS copied
  from the actual new web container matched the local build exactly.
- These post-removal containers remain stopped/created because full acceptance
  preflight refused host resource usage at or above 85%. They were not force-started
  or described as newly runtime-health-qualified. See latest testing section.
- Full target-host stress/soak, hardware tests and the separate next-phase feature
  roadmap remain explicitly pending rather than being labelled complete.

## Documents and rollback

- [Industry research and source URLs](vms-industry-research.md)
- [Complete baseline inventory and gap matrix](vms-feature-gap-analysis.md)
- [Phase plan and later work](vms-feature-implementation-plan.md)
- [Operator workflows and API contracts](vms-feature-workflows.md)
- [Testing results and qualification limits](vms-testing-report.md)
- [Rollback instructions](../backups/before-vms-features-20261205/RESTORE.txt)

The complete phase-1 selection is implemented; the larger enterprise roadmap is
not declared complete. Later incident/custody, camera-scoped permission,
availability-index, arbitrary clipping and hardware features remain explicitly
outside this verified delivery. No customer footage or accounts were deleted.
