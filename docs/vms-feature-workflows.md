# Operator workflows and contracts

These are phase-1 requirements; delivery/test status is in
[progress](vms-feature-progress.md). Existing features are reused rather than
duplicated. Advanced tools remain in dialogs/disclosures.

## F01 — My saved camera views

Filter cameras by location/name, open My views, enter a name and save. Existing
`POST /api/layouts` stores ordered RTSP camera IDs and a grid preference against
the authenticated owner. Choose a view to filter/order the existing wall; clear it
to restore all cameras. Search/paging still work. Choosing All Cameras, a location,
or an individual camera exits the saved-view restriction so the requested cameras
are not silently hidden. Deleted cameras do not
reappear. Account boundaries, the 20-view cap and 64-camera cap are enforced by
the existing API. UI uses only the existing 6/9/16 wall configurations; legacy
1/2-column preferences do not create a new grid type; three columns cannot encode
the distinction between 6/page and 9/page, so a compatible current choice is kept.
Saving annotations/views
must not change a camera's connection, recording policy or status.

## F02 — Bookmark footage and revisit an incident

Open a ready saved recording, expand Bookmarks, set a title/notes and start/end
seconds within its total duration. Managers can create/delete; readers can play.
Selecting a point pauses at that timestamp. Selecting a range seeks into the
correct segment, crosses subsequent segments when needed and pauses at the range
end even if normal auto-next is off. Manual clip selection or a different video
cancels the active range. A deleted recording cascades its bookmark metadata;
stale/unavailable intervals show an error. Use the separate Lock Video action to
prevent retention deletion. Existing bookmark routes/table/validation remain the
source of truth, not browser-only bookmark storage.

## F03 — Quick find

**Removed by user request on 2026-12-05.** There is no Quick find button or
Ctrl/Cmd+K app shortcut. Use the normal navigation, camera name/location search,
and Saved Videos' full-history filters. Other investigation tools are unaffected.

## F04 — Other signed-in sessions

Settings → Account sessions lists your own unexpired logins with sign-in/expiry
times, indicates This session, and pages through the result. No invented device
name/location/IP information: it is not recorded in the current session schema.
End one other session or confirm End other sessions. The server deletes only
matching owned rows in a transaction and records the action. The current login
remains valid; old JWTs from ended sessions are rejected on their next request.
Use Sign out for the current session. GET is read-only, mutations require the
existing write header. Session IDs are identifiers, never access tokens.

API: `GET /api/auth/sessions?limit=25&offset=0` returns `{items, has_more}`;
limit is 1–100 and offset 0–10000. `DELETE /api/auth/sessions/{id}` ends one other
owned active session; `POST /api/auth/sessions/revoke-others` returns the revoked
count. Missing authentication is 401, a missing write header 403, another user's
session 404, and attempting to end the current session through DELETE is 409.

## F05 — Check original recording files

A user with both recording.read and recording.manage opens a ready recording, requests Check original files,
waits for SHA-256 verification, and downloads the resulting JSON report if needed.
Every segment must exist inside the configured recording root, be a regular
completed file of its recorded size, and remain unchanged throughout hashing.
Limits protect recording I/O: one job per API process, bounded segment/byte/time
budgets, 1 MiB chunks, no background polling and no connection held during disk
reads. Busy/resource-pressure responses explain retrying. Missing/changing files
fail the whole report rather than presenting partial verification as success.

The report associates recording/camera metadata, original segment IDs, expected
download names, times, sizes, SHA-256 digests and check time. It contains no internal
storage paths, source URLs or credentials. A successful check is audited against
the actor/recording. It is an **unsigned current-file checksum report**, not a
camera-signed authenticity certificate, immutable custody ledger or proof that a
file never changed before this check. `POST /api/videos/{id}/integrity`, with the
existing write header, returns the report; no query/body can specify a server file
path. Incomplete/changed metadata is 409, unavailable files 404, excessive bytes
413, busy/pressure/deadline conditions 503, and insufficient permission 403.
The interactive limits are 4096 clips, 16 GiB total, 30 seconds and 1 MiB read
chunks. These are admission limits, not a throughput promise.
Combined MP4/MKV remux exports have different
bytes; compare the report with original single-clip MP4 downloads only. Existing
video/clip export requests are audited as requests, not successful transfer receipts.

## F06 — Review a decoded clip

Keep native play/pause/seek and existing speeds/auto-next. Additional review tools
allow bounded forward/backward time jumps and digital zoom/reset within the
currently selected clip. Zoom does not change source footage or contact a camera.
Digital crop zoom is capability-detected (`object-view-box`); unsupported browsers
retain native controls and time jumps and show an explanatory message instead.
Jumping pauses for inspection. It is not frame-accurate decoding, optical zoom,
live PTZ or a new export pipeline. Switching clips resets display zoom.

## F07 — Alert to saved video

An officer with recording.read selects Find saved video on an alert. Saved Videos
opens with that camera and a time window around the alert, accounting for the
configured clip length. Clear filters or adjust the date range to broaden it.
Search uses the existing stored created_at semantics (RTSP clips are normally
published at completion); this is a candidate-clip search, not a guaranteed exact
event/capture-time match. No recording/schedule or alert acknowledgment changes.
