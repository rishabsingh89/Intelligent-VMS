# Operator workflow follow-up — 2026-12-03

Source implementation is complete for the four bounded workflows below. This is
not parity with every commercial VMS, ONVIF certification, or production approval.
The older milestones below remain historical; their missing-feature lists are
superseded only where this section explicitly records an implementation.

## Research translated into this implementation

- [AXIS Camera Station Pro feature guide](https://help.axis.com/en-us/axis-camera-station-pro-feature-guide)
  describes live views, recorded-video investigation and recording configuration.
  We implemented personal saved camera layouts and weekly recording policies.
- [Milestone bookmark guide](https://doc.milestonesys.com/xprotect/xprotect-smart-client/2026r1/en/add-or-edit-bookmarks)
  informed named, annotated time-range bookmarks. Our bookmarks are metadata, not
  evidence retention holds; the existing Lock Video control remains separate.
- [Milestone web-client recording guide](https://doc.milestonesys.com/xprotect/xprotect-web-client/2026r1/en/managing-camera-recordings)
  informed recording investigation controls. Our date, status, camera and filename
  filters now execute server-side before pagination, not only on the current page.
- [Nx Witness FAQ](https://www.networkoptix.com/nx-witness/faq) describes flexible
  layouts and recording schedules. Our independent implementation saves ordered
  camera IDs and uses explicit IANA timezone, weekday and time-window policies.
- [ONVIF Profile T](https://www.onvif.org/profiles/profile-t/) includes streaming,
  events and other interoperability capabilities. RTSP codec tests do not establish
  Profile T conformance; discovery/PTZ/event integration remains separate work.

## Operator behavior and boundaries

1. Live Cameras: choose 1–4 grid columns, filter the desired cameras, then save a
   named layout. Up to 20 layouts per user and 64 ordered camera entries per layout;
   another user, including an administrator, cannot read/delete your layouts.
   Deleted/unavailable cameras are skipped when applying a saved layout.
2. Saved Videos: search stored creation timestamps using local-time inputs converted
   to Unix seconds; bounds are inclusive. `processing` is exact, not a group of
   queued/uploading states. All omits the status query parameter. Results remain
   paginated. These timestamps are not reinterpreted as camera capture timestamps.
3. Ready recordings: add a title, notes and finite time bounds within duration.
   Range bookmarks drive segment playback; point bookmarks seek and pause.
   Recording-management permission is required for mutations. Deleting footage
   cascades its bookmarks; bookmarks alone never prevent retention deletion.
4. Manage Cameras: select a camera, choose continuous or scheduled recording and
   save the timezone/windows. Monday=0 through Sunday=6; windows are start-inclusive
   and end-exclusive. Split overnight windows at midnight. At most 64 windows;
   overlaps on a weekday are rejected. An empty scheduled policy records nothing.
   Existing cameras without a policy remain continuous. A stopped camera stays
   stopped; a started camera retains live access outside recording windows.
   The recorder reconciles approximately every five seconds; process startup,
   shutdown and source keyframes mean boundaries are not frame-exact. DST follows
   local wall time: repeated times can run twice, skipped times do not run.

## Verification and remaining scope

- Combined Python suite: 310 tests and 61 subtests passed; frontend suite: 16 Node
  test entries passed. TypeScript/Vite production build passed. Temporary SQLite
  fresh-install and 0006→0008 upgrade/idempotence tests preserve evidence metadata.
- Browser smoke against the real API and temporary SQLite verified login, schedule
  save, bookmark creation, layout save, persistence after reload, and exact status
  filtering. This used stopped synthetic cameras and metadata-only recordings:
  it does not qualify real live feeds or bookmarked media playback in browsers.
- Isolated PostgreSQL 18 validation subsequently passed: fresh install, 0006→0008
  upgrade, idempotence, protected evidence preservation, schedule/bookmark/search
  routes and the concurrent max-20 layout constraint. Its disposable tmpfs-backed
  container was removed; no customer database or volume was accessed.
- Still outstanding: target-camera compatibility, ONVIF discovery/PTZ/events,
  motion-triggered pre/post recording, edge retrieval, fine-grained per-camera
  authorization, federation and sustained capacity. Synthetic Docker takeover,
  service restart and backup/restore checks passed; target-server disaster recovery
  still needs separate validation.
  These are not silently approximated by the four workflows above.
- The `review-20261203` API and web Docker images now include these workflows;
  the earlier codec-check image does not. See
  [production readiness](PRODUCTION_READINESS.md) for exact identities, scan
  findings and acceptance scope. No customer deployment or footage was modified.

---

# Current update — 2026-11-27

**Internal release candidate; customer rollout remains blocked.** Actual Docker
builds/startup, HTTPS/authentication, saved recording range playback, external
PostgreSQL read-only access and duplicate-recorder rejection are verified.
The four-camera run hit the 90% RAM cutoff. No sustained capacity or 30-minute
rotation pass is claimed. Updated Python/frontend dependency audits report zero
advisories after Cryptography/Pillow upgrades; complete security and licensing
clearance remain open.

See [current measured evidence](DEPLOYMENT_EVIDENCE.md) and
[current installation instructions](DOCKER_DEPLOYMENT.md).
Use scripts/setup.ps1 then scripts/start.ps1 -Build for customer staging;
use scripts/start.ps1 -Validation for the existing isolated developer stack.
These replace the earlier Docker-unavailable, no-package and old Compose startup
instructions below. Recovery paths still require fault-injection validation.

---

## Earlier milestone record (historical; not current installation instructions)

# Product research — 2026-11-26

This is an initial evidence-based architecture review, not a completed comparative
certification. Official pages below were retrieved during this pass. No vendor
source, branding, assets or UI designs were copied.

| Capability / official source | Observed approach and why it matters | Intelligent-VMS decision, gaps and implications |
| --- | --- | --- |
| [Milestone system architecture](https://doc.milestonesys.com/xprotect/system-architecture-guide-for-it-professionals/v/en/overall-system-architecture) | Components can share one capable server or span servers; failover recorders are optional. | Keep management, recording, media and optional AI as logical workers. Existing processes support one server; node ownership/failover is missing. Multiple recorder replicas are unsafe until leases are implemented. Avoid unnecessary orchestration. |
| [Nx Witness FAQ](https://www.networkoptix.com/nx-witness/faq) | Server/camera expansion, recording schedules, permissions, customizable layouts and network planning are explicit deployment concerns. | Existing paged grids, roles and substreams are useful. Saved layouts, schedules and measured sizing remain absent. Vendor hardware claims do not transfer to our software. Nx commercial licenses are not included or required for this independent implementation. |
| [AXIS feature guide](https://help.axis.com/en-us/axis-camera-station-pro-feature-guide) | Server handles camera communication, clients consume live/recorded video. Stream quality options, installation verifier and system health tooling matter; grid capacity depends on hardware. | Use shared MediaMTX pulls and main/substream viewing; retain independent recorder. Add honest recording status. Installation verification, physical compatibility matrix and browser codec validation remain release gates. Axis integration or certification is not claimed. |
| [Genetec Omnicast](https://www.genetec.com/products/unified-security/omnicast) | Retrieval returned a JavaScript-only shell. | Archiver, redundancy, permissions and sizing research is still pending; no detailed claims derived from this inaccessible page. |
| [ONVIF profiles](https://www.onvif.org/profiles/) | Profiles describe interoperable feature groups; conformance is separate from merely consuming network video. | Discovery, Profile T/G/M behavior, legacy Profile S guidance and formal conformance remain unimplemented/unverified. Do not label RTSP support as ONVIF certification. Discovery must be restricted to approved networks. |
| [MediaMTX authentication](https://mediamtx.org/docs/usage/authentication) | Internal credentials, HTTP authorization and JWT options; permissions include read, publish, playback, API and metrics. | Current Nginx session check protects public media HTTP paths. Control API has credentials. Internal anonymous reads are still a trust-boundary limitation; production benchmark publishing has been removed. Need end-to-end media authorization/revocation tests and isolated networks. |
| [FFmpeg formats](https://ffmpeg.org/ffmpeg-formats.html) | Segment muxer is relevant to copy-based recording. | Preserve 1800-second target and fragmented MP4 recovery strategy. Exact boundaries depend on source keyframes; measure durations and recovery, do not assume 1800 precisely. Codec/build licensing must be reviewed for the actual redistributed binaries. |
| [PostgreSQL backup](https://www.postgresql.org/docs/current/backup.html) | Official backup documentation is the basis for backup/recovery procedures. | Use migrations and backup both metadata and footage. An untested dump is not proof of recovery. Restore drill on isolated infrastructure is outstanding. |
| [FastAPI deployment concepts](https://fastapi.tiangolo.com/deployment/concepts/) | HTTPS, startup, restart, worker replication and memory need deliberate deployment choices. | Multiple API workers must not spawn per-viewer decoders. Production media is shared; local MJPEG remains single-process only. Shared rate limiter is needed across API workers. |
| [Docker Compose production](https://docs.docker.com/compose/how-tos/production/) | Built application images, restart policies and production-specific configuration are recommended. | Nginx image now builds the frontend, removing the host dist dependency. Docker CLI/engine unavailable here; image build, TLS, volumes and restart behavior remain untested. Pin verified image digests before release. |

Performance principles: stream-copy where compatible, use substreams for walls,
bound AI sampling, measure disk/network before promising capacity. Security
principles: deny unknown camera networks, protect media independently of UI,
preserve unindexed footage, and keep credentials out of responses.

Licensing: vendor documentation is reference material, not permission to copy
software. Review MediaMTX license, every dependency notice, model weight terms,
FFmpeg build flags, codecs and container distribution before any customer bundle.
See [third-party review](../THIRD_PARTY_NOTICES.md).
