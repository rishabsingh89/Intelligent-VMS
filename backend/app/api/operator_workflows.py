"""Register operator workflows without importing the application factory."""

import math
import time
from typing import Literal
from uuid import UUID, uuid4

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, select, update

from backend.app.models.operator_workflows import bookmarks, saved_layouts
from backend.app.models.recordings import rtsp_cameras, videos
from backend.app.models.users import users
from backend.app.services.recordings import public_video, recording_query
from backend.app.services.users import add_audit


class CameraDetailsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(default="", min_length=1, max_length=120)
    location: str = Field(default="", max_length=200)


class LayoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    camera_ids: list[UUID] = Field(max_length=64)
    grid_columns: int = Field(strict=True, ge=1, le=4)

    @field_validator("name")
    @classmethod
    def nonempty_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Name must not be blank")
        return value.strip()


class BookmarkRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=120)
    notes: str = Field(default="", max_length=2000)
    # Validate finiteness in the endpoint so even JSON NaN/Infinity produces a
    # JSON-safe error (validation errors can otherwise echo nonfinite input).
    start_seconds: float = Field(strict=True)
    end_seconds: float = Field(strict=True)

    @field_validator("title")
    @classmethod
    def nonempty_title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Title must not be blank")
        return value.strip()


def _finite(value: float | None, name: str) -> float | None:
    if value is not None and not math.isfinite(value):
        raise HTTPException(400, f"{name} must be finite")
    return value


def _layout(row):
    return {key: row[key] for key in ("id", "name", "camera_ids", "grid_columns")}


def _audit(connection, request: Request, action: str):
    add_audit(connection, action, actor_user_id=request.state.user["id"],
              remote_address=request.client.host[:64] if request.client else None)


def register_operator_workflows(app, require_permission, require_write_header):
    """Call after defining the application's auth dependencies, before serving."""

    @app.patch("/api/cameras/{camera_id}/details", dependencies=[
        Depends(require_permission("camera.manage")), Depends(require_write_header),
    ])
    def update_camera_details(camera_id: UUID, body: CameraDetailsRequest, request: Request):
        changes = body.model_dump(exclude_unset=True)
        if not changes:
            raise HTTPException(422, "Provide a name or location")
        with request.app.state.engine.begin() as connection:
            changed = connection.execute(update(rtsp_cameras).where(
                rtsp_cameras.c.id == str(camera_id)
            ).values(**changes))
            if changed.rowcount != 1:
                raise HTTPException(404, "Camera not found")
            row = connection.execute(select(
                rtsp_cameras.c.id, rtsp_cameras.c.name, rtsp_cameras.c.location,
            ).where(rtsp_cameras.c.id == str(camera_id))).mappings().one()
            result = dict(row)
            _audit(connection, request, "camera_details_updated")
        return result

    @app.get("/api/layouts", dependencies=[Depends(require_permission("camera.read"))])
    def list_layouts(request: Request):
        with request.app.state.engine.connect() as connection:
            rows = connection.execute(select(saved_layouts).where(
                saved_layouts.c.owner_id == request.state.user["id"]
            ).order_by(saved_layouts.c.created_at, saved_layouts.c.id)).mappings()
            return [_layout(row) for row in rows]

    @app.post("/api/layouts", status_code=201, dependencies=[
        Depends(require_permission("camera.read")), Depends(require_write_header),
    ])
    def create_layout(body: LayoutRequest, request: Request):
        owner_id = request.state.user["id"]
        camera_ids = [str(camera_id) for camera_id in body.camera_ids]
        with request.app.state.engine.begin() as connection:
            # A no-op UPDATE obtains a cross-process owner row lock on Postgres
            # and a write lock on SQLite *before* reading slots. No lost counts.
            locked = connection.execute(update(users).where(users.c.id == owner_id).values(id=owner_id))
            if locked.rowcount != 1:
                raise HTTPException(401, "Please sign in")
            # camera.read currently grants access to every RTSP camera. Never
            # accept a virtual camera or an arbitrary/stale UUID as a source.
            existing = set(connection.execute(select(rtsp_cameras.c.id).where(
                rtsp_cameras.c.id.in_(camera_ids)
            )).scalars())
            if set(camera_ids) - existing:
                raise HTTPException(400, "Layout cameras must be existing RTSP cameras")
            used = set(connection.execute(select(saved_layouts.c.slot).where(
                saved_layouts.c.owner_id == owner_id
            )).scalars())
            slot = next((slot for slot in range(20) if slot not in used), None)
            if slot is None:
                raise HTTPException(409, "A user can save at most 20 layouts")
            row = dict(id=str(uuid4()), owner_id=owner_id, slot=slot,
                       name=body.name, camera_ids=camera_ids,
                       grid_columns=body.grid_columns, created_at=time.time())
            connection.execute(saved_layouts.insert().values(**row))
            _audit(connection, request, "live_layout_created")
        return _layout(row)

    @app.delete("/api/layouts/{layout_id}", dependencies=[
        Depends(require_permission("camera.read")), Depends(require_write_header),
    ])
    def delete_layout(layout_id: UUID, request: Request):
        with request.app.state.engine.begin() as connection:
            removed = connection.execute(delete(saved_layouts).where(
                saved_layouts.c.id == str(layout_id),
                saved_layouts.c.owner_id == request.state.user["id"],
            ))
            if removed.rowcount != 1:
                raise HTTPException(404, "Layout not found")
            _audit(connection, request, "live_layout_deleted")
        return {"deleted": True}

    @app.get("/api/videos/{video_id}/bookmarks", dependencies=[
        Depends(require_permission("recording.read")),
    ])
    def list_bookmarks(video_id: str, request: Request):
        with request.app.state.engine.connect() as connection:
            if connection.execute(select(videos.c.id).where(videos.c.id == video_id)).first() is None:
                raise HTTPException(404, "Recording not found")
            return [dict(row) for row in connection.execute(select(bookmarks).where(
                bookmarks.c.video_id == video_id
            ).order_by(bookmarks.c.start_seconds, bookmarks.c.created_at, bookmarks.c.id)).mappings()]

    @app.post("/api/videos/{video_id}/bookmarks", status_code=201, dependencies=[
        Depends(require_permission("recording.manage")), Depends(require_write_header),
    ])
    def create_bookmark(video_id: str, body: BookmarkRequest, request: Request):
        _finite(body.start_seconds, "start_seconds")
        _finite(body.end_seconds, "end_seconds")
        if body.start_seconds < 0 or body.end_seconds < body.start_seconds:
            raise HTTPException(400, "Bookmark bounds must satisfy 0 <= start_seconds <= end_seconds")
        with request.app.state.engine.begin() as connection:
            # Serialize with footage deletion/status changes on both supported
            # databases; never mutate protection, timestamps, or worker leases.
            locked = connection.execute(update(videos).where(videos.c.id == video_id).values(id=video_id))
            if locked.rowcount != 1:
                raise HTTPException(404, "Recording not found")
            recording = connection.execute(select(videos).where(videos.c.id == video_id)).mappings().one()
            duration = recording["duration_seconds"]
            if recording["status"] != "ready" or duration is None or not math.isfinite(duration) or duration <= 0:
                raise HTTPException(409, "Bookmarks require a ready recording with a positive finite duration")
            if body.end_seconds > duration:
                raise HTTPException(400, "Bookmark bounds exceed recording duration")
            row = dict(id=str(uuid4()), video_id=video_id, title=body.title,
                       notes=body.notes, start_seconds=body.start_seconds, end_seconds=body.end_seconds,
                       created_by=request.state.user["id"], created_at=time.time())
            connection.execute(bookmarks.insert().values(**row))
            _audit(connection, request, "recording_bookmark_created")
        return row

    @app.delete("/api/bookmarks/{bookmark_id}", dependencies=[
        Depends(require_permission("recording.manage")), Depends(require_write_header),
    ])
    def delete_bookmark(bookmark_id: UUID, request: Request):
        with request.app.state.engine.begin() as connection:
            removed = connection.execute(delete(bookmarks).where(bookmarks.c.id == str(bookmark_id)))
            if removed.rowcount != 1:
                raise HTTPException(404, "Bookmark not found")
            _audit(connection, request, "recording_bookmark_deleted")
        return {"deleted": True}

    @app.get("/api/recording-search", dependencies=[Depends(require_permission("recording.read"))])
    def search_recordings(
        request: Request, from_time: float | None = None, to_time: float | None = None,
        status: Literal["uploading", "queued", "processing", "ready", "failed"] | None = None,
        camera_id: str | None = None, q: str | None = None, limit: int = 100, offset: int = 0,
    ):
        """Inclusive Unix-second filters on stored created_at, without reinterpretation."""
        from_time = _finite(from_time, "from_time")
        to_time = _finite(to_time, "to_time")
        if from_time is not None and to_time is not None and from_time > to_time:
            raise HTTPException(400, "from_time must not exceed to_time")
        if not 1 <= limit <= 100 or offset < 0:
            raise HTTPException(400, "Invalid pagination")
        if q is not None and len(q) > 240:
            raise HTTPException(400, "Search text must be at most 240 characters")
        query = recording_query()
        if from_time is not None:
            query = query.where(videos.c.created_at >= from_time)
        if to_time is not None:
            query = query.where(videos.c.created_at <= to_time)
        if status is not None:
            query = query.where(videos.c.status == status)
        if camera_id:
            query = query.where(videos.c.camera_id == camera_id)
        if q and q.strip():
            term = q.strip()
            query = query.where(videos.c.filename.icontains(term, autoescape=True)
                                | rtsp_cameras.c.name.icontains(term, autoescape=True))
        with request.app.state.engine.connect() as connection:
            rows = connection.execute(query.order_by(videos.c.created_at.desc(), videos.c.id)
                                      .limit(limit).offset(offset)).mappings()
            return [public_video(dict(row)) for row in rows]
