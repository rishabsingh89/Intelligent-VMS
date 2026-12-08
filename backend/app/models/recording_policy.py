from sqlalchemy import Column, Float, ForeignKey, JSON, String, Table

from backend.app.models.recordings import metadata


recording_policies = Table(
    "camera_recording_policies", metadata,
    Column("camera_id", String(36), ForeignKey("rtsp_cameras.id", ondelete="CASCADE"), primary_key=True),
    Column("mode", String(20), nullable=False),
    Column("timezone", String(80), nullable=False),
    Column("windows", JSON, nullable=False),
    Column("updated_at", Float, nullable=False),
)
