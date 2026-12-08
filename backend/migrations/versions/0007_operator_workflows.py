"""Add per-user saved live layouts and recording investigation bookmarks."""

from alembic import op
import sqlalchemy as sa


revision = "0007_operator_workflows"
down_revision = "0006_retention_workers"
branch_labels = None
depends_on = None


def upgrade():
    # Explicit historical definitions keep this revision independent of future
    # model changes. checkfirst also supports databases bootstrapped by create_all.
    metadata = sa.MetaData()
    sa.Table("users", metadata, sa.Column("id", sa.String(36), primary_key=True))
    sa.Table("recording_videos", metadata, sa.Column("id", sa.String(36), primary_key=True))
    layouts = sa.Table(
        "saved_live_layouts", metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("slot", sa.Integer, nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("camera_ids", sa.JSON, nullable=False),
        sa.Column("grid_columns", sa.Integer, nullable=False),
        sa.Column("created_at", sa.Float, nullable=False),
        sa.UniqueConstraint("owner_id", "slot", name="uq_saved_live_layout_owner_slot"),
        sa.CheckConstraint("slot >= 0 AND slot < 20", name="ck_saved_live_layout_slot"),
        sa.CheckConstraint("grid_columns IN (1, 2, 3, 4)", name="ck_saved_live_layout_columns"),
    )
    annotations = sa.Table(
        "recording_bookmarks", metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("video_id", sa.String(36), sa.ForeignKey("recording_videos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("notes", sa.String(2000), nullable=False),
        sa.Column("start_seconds", sa.Float, nullable=False),
        sa.Column("end_seconds", sa.Float, nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.Float, nullable=False),
        sa.CheckConstraint("start_seconds >= 0 AND end_seconds >= start_seconds", name="ck_recording_bookmark_bounds"),
        sa.Index("ix_recording_bookmarks_video", "video_id", "start_seconds"),
    )
    layouts.create(op.get_bind(), checkfirst=True)
    annotations.create(op.get_bind(), checkfirst=True)


def downgrade():
    op.drop_table("recording_bookmarks")
    op.drop_table("saved_live_layouts")
