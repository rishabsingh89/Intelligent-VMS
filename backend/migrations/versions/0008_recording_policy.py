"""Add independent, timezone-aware weekly recording policies."""

from alembic import op
from sqlalchemy import Column, Float, ForeignKeyConstraint, JSON, String, inspect

revision = "0008_recording_policy"
down_revision = "0007_operator_workflows"
branch_labels = None
depends_on = None


def upgrade():
    if not inspect(op.get_bind()).has_table("camera_recording_policies"):
        op.create_table(
            "camera_recording_policies",
            Column("camera_id", String(36), primary_key=True),
            Column("mode", String(20), nullable=False),
            Column("timezone", String(80), nullable=False),
            Column("windows", JSON, nullable=False),
            Column("updated_at", Float, nullable=False),
            ForeignKeyConstraint(["camera_id"], ["rtsp_cameras.id"], ondelete="CASCADE"),
        )


def downgrade():
    raise NotImplementedError("Removing schedules could silently enable continuous recording")
