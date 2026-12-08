"""Operator preferences and investigation annotations on the shared schema."""

from sqlalchemy import (
    JSON, CheckConstraint, Column, Float, ForeignKey, Index, Integer, String,
    Table, UniqueConstraint,
)

from backend.app.models.recordings import metadata
from backend.app.models import users as user_models  # Register referenced auth tables.


saved_layouts = Table(
    "saved_live_layouts", metadata,
    Column("id", String(36), primary_key=True),
    Column("owner_id", String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
    Column("slot", Integer, nullable=False),
    Column("name", String(120), nullable=False),
    Column("camera_ids", JSON, nullable=False),
    Column("grid_columns", Integer, nullable=False),
    Column("created_at", Float, nullable=False),
    UniqueConstraint("owner_id", "slot", name="uq_saved_live_layout_owner_slot"),
    CheckConstraint("slot >= 0 AND slot < 20", name="ck_saved_live_layout_slot"),
    CheckConstraint("grid_columns IN (1, 2, 3, 4)", name="ck_saved_live_layout_columns"),
)

bookmarks = Table(
    "recording_bookmarks", metadata,
    Column("id", String(36), primary_key=True),
    Column("video_id", String(36), ForeignKey("recording_videos.id", ondelete="CASCADE"), nullable=False),
    Column("title", String(120), nullable=False),
    Column("notes", String(2000), nullable=False, default=""),
    Column("start_seconds", Float, nullable=False),
    Column("end_seconds", Float, nullable=False),
    Column("created_by", String(36), ForeignKey("users.id", ondelete="SET NULL")),
    Column("created_at", Float, nullable=False),
    CheckConstraint("start_seconds >= 0 AND end_seconds >= start_seconds", name="ck_recording_bookmark_bounds"),
    Index("ix_recording_bookmarks_video", "video_id", "start_seconds"),
)
