# Feature inventory and gap analysis

Baseline: 2026-12-05 approved local redesign, captured in the feature checkpoint.
Status here describes the **baseline**; current delivery status is maintained in
[progress](vms-feature-progress.md). Source key: M=Milestone, G=Genetec, A=AXIS,
H=HikCentral, V=Avigilon, N=Nx, W=WAVE, B=Bosch. Links and edition qualifications:
[industry research](vms-industry-research.md). A platform reference indicates a
documented example, not that every edition supports every variant.

Follow-up: F03 Quick find was removed from the active application at the user's
request. Its baseline industry comparison remains historical; normal page,
camera and recording search is preserved. See progress for current status.

## Existing architecture inventory

- React/TypeScript/Vite SPA; explicit page state, permission-filtered navigation;
  login-first on every fresh page, approved MP Police login/Eyroviz workspace.
- FastAPI + SQLAlchemy Core; PostgreSQL for managed deployment, SQLite for local
  tests; Alembic 0001–0009. Sessions, roles, cameras, segments, alerts, personal
  layouts, bookmarks, schedules and source approvals already have real tables.
- JWT issuer/audience/expiry checks, server-side revocation, Argon2 passwords,
  secure same-site HttpOnly cookies, write-header protection, login throttling,
  secret-encrypted RTSP sources, approved camera-network/source restrictions.
- RTSP main/substream through MediaMTX/HLS with recovery; MJPEG alternative;
  recorder workers segment continuously or follow timezone-aware schedules.
- Optional detection/tracking worker with existing rules and per-camera AI control;
  absent/stale analytics is shown as unavailable. No new analytics in this phase.
- Recordings are separate from analytics; real native browser playback, server
  search by stored timestamp/status/camera/text, processing progress, segment
  paging, next-clip playback, speed selection, locks, MP4/MKV exports.
- Alerts list/search/acknowledgment and live-camera navigation; users/roles/audit
  UI; resource telemetry and policy; storage capacity/write check/retention.
- Compose includes web/API/recorder/retention/database/Redis/MediaMTX and optional
  AI/host monitoring/distributed recorder configurations. Existing CI and codec,
  migration, authentication, recording and packaging tests remain applicable.

## Capability comparison

| Category / capability | Documented examples | Existing implementation / gap | Priority | Decision |
| --- | --- | --- | --- | --- |
| Location groups, camera search | M G A H V N W B | Present in camera tree and directory | High | Preserve |
| Personal saved views | M A V N W B | DB/API/components present, current App does not mount them | High | F01 reconnect end to end |
| Separate favorites | V N B | Missing; personal layouts already cover named camera sets | Medium | Avoid duplicate favorites storage |
| 6/9/16 grids, fullscreen, drag/drop | M G A H V N W B | Present, including nested fullscreen recovery | High | Geometry must not change |
| Live reconnection and substream fallback | M A H N W | Present | Critical | Regression-test, do not add stream consumers |
| Digital zoom | M A H V N W B | Missing custom controls | Medium | F06 recorded-video review first |
| Live snapshots | A M N W | Not wired/audited | Medium | Analyzed, defer until export policy is explicit |
| Stream quality selection | M A H N | Automatic sub/main switching present; manual selection absent | Medium | Defer hardware/bitrate qualification |
| Camera sequences/patrol | M H N W | Missing | Medium | Defer; respect decoder budgets before adding rotation |
| Multi-monitor coordination | M G V N B | Independent browser windows possible; no synchronized coordinator | Optional | Do not claim coordinated support |
| ONVIF discovery/PTZ | A H V N W B | RTSP connection presets present, device-control integration absent | High | Blocked on approved devices/network qualification |
| Recording date/time search | M G A H V N W B | Present; filters **stored created_at**, not a coverage timeline | High | Preserve semantics; document boundary |
| Time-range bookmarks/notes | M G A V N W B | DB/API/components present, inaccessible from current App | High | F02 reconnect, handle segment boundaries |
| Evidence retention locks | M A V B | Present recording protection flag and retention exclusion | Critical | Keep distinct from bookmarks |
| Playback speeds and next segment | M G A H V N W B | Present 1/1.5/2x and native controls | High | Preserve; F06 add small review controls |
| Precise frame stepping | M A V N W | No verified source frame-rate/timestamp indexing | Medium | Do not fake frame accuracy with a fixed 25-fps assumption |
| Interactive review timeline | M G A H V N W B | Native per-clip seek bar; no multi-camera availability timeline | High | Keep native seek; separate coverage-index project |
| Synchronized multi-camera playback | M G A V N W B | Missing synchronization/time index | High | Planned later, needs time-aligned availability model |
| Event markers / alert-to-video | M G A H V N W B | Alert-to-live present; no alert-to-recording search shortcut | High | F07 camera/time search handoff |
| Arbitrary video trimming | M G A H V N W B | Whole recording/segment download only | Medium | Defer; do not label segment export as exact-range clipping |
| MP4/MKV original-quality export | A H N W B | Present stream copy/remux, bounded remux slots | High | Preserve, add request audit |
| Integrity/checksum report | A M G B | No original-file digest report | High | F05 on-demand bounded SHA-256 manifest |
| Camera-signed authenticity | A B | No signed-at-capture trust chain | High | Hardware/infrastructure dependency; ordinary SHA is not equivalent |
| Missing recording detection | M G A H V | Some stream/recorder health signals; no historical availability index | High | Planned; avoid false schedule-gap alarms |
| Camera connection test | A H N W | Save/start performs real connection; separate pre-save probe absent | Medium | Defer network admission/capacity work |
| Bulk camera start | M H N W | Existing bounded command helper/API; no complete general bulk editor | Medium | Keep existing controls, no new bulk destructive action |
| Last frame / recording health | A M N W | RTSP last_frame_at and worker heartbeat; basic online status | High | Preserve; diagnostic history remains a gap |
| Config backup/inventory export | M G A H N | Code/deployment backups exist; sanitized device inventory export absent | Medium | Plan separately, never export encrypted/source credentials |
| Central events/search/ack | M G A H V N W B | Present | High | Preserve |
| Severity and suppression rules | M G A H V N W B | Basic rules/messages; not a complete severity/suppression engine | Medium | Defer; no invented event signals |
| Incident cases/reports | M G A H B | Notes in bookmarks only, no case ownership/retention model | High | Planned; requires scoped evidence permissions and schema design |
| Evidence custody ledger | G A M B | Generic audit exists; no immutable signed custody ledger | Critical | Not claimed; F05 records check requests/results only |
| Recording/export request activity | M G A H B | Login/admin audit exists; export request audit incomplete | High | F05 instrument existing authorized export requests |
| Storage capacity, retention/cleanup | M G A H V N W B | Present | Critical | Preserve; no cleanup-policy changes |
| Storage per camera / capacity estimate | A M H N W | Missing measured bitrate/history aggregation | Medium | Defer; do not invent remaining days |
| Disk SMART / redundant archive | A H B | Filesystem usage only; hardware/failover absent | High | Infrastructure/device dependency |
| RBAC and JWT revocation | M G A H V N W B | Present | Critical | Preserve |
| Own active-session management | G N enterprise administration patterns | Session rows exist; operator cannot inspect/revoke other own logins | High | F04 bounded list + revoke other sessions |
| Camera-level authorization | M G A H V N W B | camera.read currently means all cameras | Critical | Plan explicitly; new APIs must not imply scoped access already exists |
| Separate export permission | M A G V | Existing download policy uses recording.read | Critical | Preserve existing grants; new manifest restricted to recording.manage |
| Password reset/deactivation/login history | M G A H V N W B | Present admin workflows, session expiry on changes | Critical | Regression-test |
| CPU/RAM/disk/resource pressure | M G A H N W | Real host/container metrics and admission control present | High | Preserve |
| GPU/network/historical telemetry | A H N W | Optional readings may be unavailable; UI history is bounded/in-session | Medium | Document unavailable, do not fabricate values |
| Automatic service/recording recovery | M A H N W | Compose health/restart + recorder/worker recovery present | Critical | Preserve; no promise of redundant failover |
| Global quick navigation | M V N W | CommandPalette component exists but is not mounted | High | F03 permission-aware camera/page/recent-recording finder |
| Saved display preferences/context help | A H V N W | Present | Medium | Preserve |
| 100+ cameras | Enterprise products, deployment-dependent | Capacity/configuration groundwork exists; no new target-host qualification | Critical | A load/soak gate, not a feature checkbox |
| Biometric/sensitive profiling | Not evaluated | Outside authorized product scope | Not applicable | Do not implement |

## Selected-feature impact matrix

| ID | Frontend | Backend / DB | Infrastructure | Performance / concurrency | Security / privacy |
| --- | --- | --- | --- | --- | --- |
| F01 | Saved-view dialog and active-view indicator; existing wall rendering | Existing per-user layouts API/table; no migration | None | At most 20 views, 64 cameras/view; no new video connections | Existing owner isolation and camera.read; stale IDs disappear safely |
| F02 | Bookmark section and boundary-aware playback controller | Existing bookmark routes/table; no migration | None | Indexed per-video query; no new encoder | Existing read/manage grants; bookmark does not lock/delete footage |
| F03 | Quick-find dialog, Ctrl/Cmd+K, clear search scope | Existing loaded camera/recording data | None | Search bounded loaded metadata; no per-camera network loop | Permission-filtered destinations; no credentials in suggestions |
| F04 | Settings disclosure with loading/errors, pagination and confirmation | Own-session routes on existing user_sessions/audit tables | None | Bounded pages; transactionally revoke only owned rows | Authenticated user only, write header, exclude current session, no raw JWTs |
| F05 | Explicit checksum action and downloadable JSON report | New bounded original-file hash service; existing audit log | None | One hash job/process, chunked reads, byte/time/segment limits; resource guard | recording.read **and** recording.manage; no server paths/keys; no unsigned-authenticity claim |
| F06 | Small playback review controls, resettable digital zoom | Browser decoded video only | None | No additional decoder, encoding or stream | No snapshot/export or new data access; zoom is not optical PTZ |
| F07 | Find saved video from alert with camera/time filters | Existing indexed recording-search API | None | One normal bounded search | recording.read required; approximate search window honestly labelled |

All later features remain **Analyzed/Planned/Blocked**, not implemented, until the
progress log records actual delivery and test evidence.
