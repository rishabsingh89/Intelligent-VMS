# Implementation plan

## Scope and baseline

Keep the approved design, branding and live-wall geometry. Work in the existing
stack, do not introduce services/dependencies or database migrations in phase 1.
Preserve the existing download authorization policy; record separate export/camera
permissions as future explicit policy changes, not silent grants/removals.

Follow-up instruction (2026-12-05): remove F03 Quick find from the active
application and finish remaining software verification. References below to its
earlier integration phase are historical, not a plan to reintroduce the feature.

Checkpoint: `backups/before-vms-features-20261205/`, containing the exact source
baseline and offline API/web Docker images. Rollback must restore changed files
only, refuse later edits and preserve all database/recording volumes. Old session
revocations/audit events are not undone. Never use `git reset` or `down -v`.

## Ordered phases

1. **Baseline/research:** inventory the live code, identify orphaned workflows,
   review eight platforms, capture baseline tests and checkpoint.
2. **F01–F03 integration:** reconnect account-owned views, annotation playback and
   quick navigation. Unit-test filtering/order/segment edge cases and check the
   fixed 6/9/16 layouts against the baseline. No database producer rewrites.
3. **F04 sessions:** additive own-session API, permission-independent authenticated
   account ownership, pagination, cross-user isolation, current-session protection,
   audit, real JWT replay revocation tests, Settings UI.
4. **F05 integrity/activity:** bounded chunked hash service, ready-file validation,
   stable-file detection, sanitized reports, optional-work guard, audit existing
   export requests and explicit checksum action. Test missing/changed/path-escape
   files, busy jobs, limits, authorization and request-header enforcement.
5. **F06–F07 review:** decoded-video zoom/jump controls and permission-aware
   alert-to-recording search handoff. Preserve native controls and segmentation.
6. **Release validation:** frontend build/tests/browser checks, backend regression,
   isolated DB/API tests, controlled synthetic media, Docker build/health/assets,
   checkpoint/rollback integrity checks and accurate testing/progress records.
   Leave Docker off after validation, as previously requested.

Do not advance past a failing dependency. Public production systems and physical
camera settings are not deployment targets for this work.

## Later phases (not delivered by this phase)

- Camera-scoped permissions, export-specific policy, audit schema/retention and
  an incident/custody model: require coordinated authorization/migration design.
- Availability index and synchronized multi-camera playback: require measured
  source timestamps, gaps/schedules, query/index planning and recorder compatibility.
- ONVIF/PTZ/device discovery, signatures, hardware health and failover: require
  approved representative devices and infrastructure; no placeholder controls.
- Arbitrary clipping, snapshots with evidence context, export redaction and patrol:
  evaluate permission/audit/privacy needs and encoder/decoder budgets first.
- 100+ camera certification: target hardware/network/storage sizing, concurrent
  operators, codec matrix, sustained recording, load and soak tests, not a synthetic
  API timing result alone. Existing production/security gates remain in force.
