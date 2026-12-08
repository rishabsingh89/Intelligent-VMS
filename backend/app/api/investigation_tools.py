"""Additive investigation/account tools using existing auth, schema and audit records."""

import time
from uuid import UUID

from fastapi import Depends, HTTPException, Query, Request
from sqlalchemy import delete, select

from backend.app.models.recordings import rtsp_cameras, segments, videos
from backend.app.models.users import user_sessions
from backend.app.services.integrity import MAX_SEGMENTS, original_checksums
from backend.app.services.users import add_audit


def _audit(connection, request, action):
    add_audit(connection, action, actor_user_id=request.state.user["id"],
              target_user_id=request.state.user["id"],
              remote_address=request.client.host[:64] if request.client else None)


def register_investigation_tools(app, require_operator, require_permission, require_write_header):
    @app.get("/api/auth/sessions", dependencies=[Depends(require_operator)])
    def own_sessions(request: Request, limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0, le=10000)):
        with request.app.state.engine.connect() as connection:
            rows = connection.execute(select(user_sessions.c.id, user_sessions.c.created_at, user_sessions.c.expires_at).where(
                user_sessions.c.user_id == request.state.user["id"], user_sessions.c.expires_at > time.time(),
            ).order_by(user_sessions.c.created_at.desc(), user_sessions.c.id).limit(limit + 1).offset(offset)).mappings().all()
        return {"items": [{**dict(row), "current": row["id"] == request.state.session_id} for row in rows[:limit]],
                "has_more": len(rows) > limit}

    @app.post("/api/auth/sessions/revoke-others", dependencies=[Depends(require_operator), Depends(require_write_header)])
    def revoke_other_sessions(request: Request):
        with request.app.state.engine.begin() as connection:
            removed = connection.execute(delete(user_sessions).where(
                user_sessions.c.user_id == request.state.user["id"],
                user_sessions.c.id != request.state.session_id,
                user_sessions.c.expires_at > time.time(),
            ))
            _audit(connection, request, "other_sessions_revoked")
        return {"revoked": removed.rowcount}

    @app.delete("/api/auth/sessions/{session_id}", dependencies=[Depends(require_operator), Depends(require_write_header)])
    def revoke_session(session_id: UUID, request: Request):
        if str(session_id) == request.state.session_id:
            raise HTTPException(409, "Use Sign out to end this session")
        with request.app.state.engine.begin() as connection:
            removed = connection.execute(delete(user_sessions).where(
                user_sessions.c.id == str(session_id), user_sessions.c.user_id == request.state.user["id"],
                user_sessions.c.expires_at > time.time(),
            ))
            if removed.rowcount != 1:
                raise HTTPException(404, "Session not found")
            _audit(connection, request, f"session_revoked:{session_id}")
        return {"revoked": True}

    @app.post("/api/videos/{video_id}/integrity", dependencies=[
        Depends(require_permission("recording.read")), Depends(require_permission("recording.manage")), Depends(require_write_header),
    ])
    def check_recording(video_id: UUID, request: Request):
        state = request.app.state
        if not state.resource_guard.snapshot().get("optional_processing", False):
            raise HTTPException(503, "File checks are paused to protect recording. Try again when system usage is lower.",
                                headers={"Retry-After": "30"})
        with state.engine.connect() as connection:
            recording = connection.execute(select(
                videos.c.id, videos.c.filename, videos.c.camera_id, videos.c.created_at,
                videos.c.status, videos.c.duration_seconds, rtsp_cameras.c.name.label("camera_name"),
            ).outerjoin(rtsp_cameras, rtsp_cameras.c.id == videos.c.camera_id).where(videos.c.id == str(video_id))).mappings().first()
            if recording is None:
                raise HTTPException(404, "Recording not found")
            if recording["status"] != "ready":
                raise HTTPException(409, "Wait until the recording is ready before checking its files")
            rows = connection.execute(select(segments).where(segments.c.video_id == str(video_id))
                                      .order_by(segments.c.number).limit(MAX_SEGMENTS + 1)).mappings().all()
        try:
            checked = original_checksums(state.settings["storage"], rows)
        except HTTPException:
            with state.engine.begin() as connection:
                _audit(connection, request, f"recording_check_failed:{video_id}")
            raise
        # Retention/metadata changes must not turn an expired recording into a success.
        with state.engine.begin() as connection:
            status = connection.execute(select(videos.c.status).where(videos.c.id == str(video_id))).scalar()
            current = connection.execute(select(segments).where(segments.c.video_id == str(video_id))
                                         .order_by(segments.c.number).limit(MAX_SEGMENTS + 1)).mappings().all()
            changed = status != "ready" or [dict(row) for row in current] != [dict(row) for row in rows]
            _audit(connection, request, f"recording_check_failed:{video_id}" if changed else f"recording_files_checked:{video_id}")
        if changed:
            raise HTTPException(409, "Recording metadata changed. Run the check again.")
        return {"schema_version": 1, "algorithm": "SHA-256", "checked_at": time.time(),
                "recording": {key: recording[key] for key in ("id", "filename", "camera_id", "camera_name", "created_at", "duration_seconds")},
                "segments": checked, "total_bytes": sum(item["bytes"] for item in checked),
                "scope": "Current original clip files only; not a digital signature or proof of capture authenticity.",
                "export_note": "Compare with original single-clip MP4 downloads. Combined or MKV remux exports have different bytes."}
