"""Persist camera-manager approval of exact RTSP sources across services."""
from alembic import op
import sqlalchemy as sa

revision = "0009_camera_source_approvals"
down_revision = "0008_recording_policy"
branch_labels = None
depends_on = None


def upgrade():
    # Initial migration uses current metadata; local development may also have
    # created this table before Alembic is first run.
    if sa.inspect(op.get_bind()).has_table("camera_source_approvals"):
        return
    op.create_table(
        "camera_source_approvals",
        sa.Column("camera_id", sa.String(36), primary_key=True),
        sa.Column("source_digest", sa.String(64), primary_key=True),
        sa.Column("approved_by", sa.String(36), nullable=False),
        sa.Column("approved_at", sa.Float, nullable=False),
        sa.ForeignKeyConstraint(["camera_id"], ["rtsp_cameras.id"], ondelete="CASCADE"),
    )


def downgrade():
    op.drop_table("camera_source_approvals")
