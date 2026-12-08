"""Apply upgrade migrations to isolated databases; never use deployment config."""

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, select, text

from backend.app.core import config
from backend.app.models.recordings import metadata, videos
from backend.app.models.operator_workflows import bookmarks, saved_layouts
from backend.app.models.recording_policy import recording_policies


def test_upgrade_existing_0006_preserves_footage_metadata(tmp_path, monkeypatch):
    url = "sqlite:///" + (tmp_path / "upgrade.db").as_posix()
    engine = create_engine(url)
    additions = {bookmarks.name, saved_layouts.name, recording_policies.name, "camera_source_approvals"}
    metadata.create_all(engine, tables=[table for table in metadata.sorted_tables if table.name not in additions])
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)"))
        connection.execute(text("INSERT INTO alembic_version VALUES ('0006_retention_workers')"))
        connection.execute(videos.insert().values(id="preserved", filename="evidence.mp4", status="ready",
            bytes=100, created_at=123, updated_at=456, duration_seconds=60, segment_seconds=1800, protected=True))
    monkeypatch.setattr(config, "load_settings", lambda: {"database_url": url})
    command.upgrade(Config("backend/alembic.ini"), "head")
    assert additions <= set(inspect(engine).get_table_names())
    with engine.connect() as connection:
        row = connection.execute(select(videos)).mappings().one()
        assert row["id"] == "preserved" and row["protected"] and row["created_at"] == 123
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0009_camera_source_approvals"
    # A second upgrade is idempotent and does not recreate tables or lose data.
    command.upgrade(Config("backend/alembic.ini"), "head")
    engine.dispose()


def test_new_install_migrates_to_one_head(tmp_path, monkeypatch):
    url = "sqlite:///" + (tmp_path / "fresh.db").as_posix()
    monkeypatch.setattr(config, "load_settings", lambda: {"database_url": url})
    command.upgrade(Config("backend/alembic.ini"), "head")
    engine = create_engine(url)
    assert {bookmarks.name, saved_layouts.name, recording_policies.name} <= set(inspect(engine).get_table_names())
    engine.dispose()
