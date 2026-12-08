import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest

spec = importlib.util.spec_from_file_location("vms_storage_migrate", Path(__file__).parents[2] / "deployment/portable/storage-migrate.py")
storage_migrate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage_migrate)


def roots(tmp_path):
    old, new = tmp_path / "old", tmp_path / "new"
    (old / "recordings/rtsp/gate/session").mkdir(parents=True)
    (new / "recordings").mkdir(parents=True)
    (old / "recordings/rtsp/gate/session/segment-0001.mp4").write_bytes(b"retained footage")
    (old / "recordings.db").write_bytes(b"retained database")
    return old, new


def test_drive_copy_preserves_old_recordings_relative_paths_and_resume(tmp_path):
    old, new = roots(tmp_path)
    storage_migrate.migrate(old, new)
    storage_migrate.migrate(old, new)
    for original in old.rglob("*"):
        if original.is_file():
            assert original.read_bytes() == (new / original.relative_to(old)).read_bytes()


def test_conflicting_existing_footage_is_not_overwritten(tmp_path):
    old, new = roots(tmp_path)
    (new / "recordings.db").write_bytes(b"other data")
    with pytest.raises(ValueError, match="conflicting"):
        storage_migrate.migrate(old, new)
    assert (new / "recordings.db").read_bytes() == b"other data"
    assert (old / "recordings.db").read_bytes() == b"retained database"


def test_insufficient_space_does_not_start_copy(tmp_path, monkeypatch):
    old, new = roots(tmp_path)
    monkeypatch.setattr(storage_migrate.shutil, "disk_usage", lambda _: SimpleNamespace(free=10))
    with pytest.raises(ValueError, match="free space"):
        storage_migrate.migrate(old, new, 100)
    assert not (new / "recordings.db").exists()


def test_failed_copy_cleans_only_its_partial_file(tmp_path, monkeypatch):
    old, new = roots(tmp_path)
    def fail(source, target):
        target.write_bytes(b"partial")
        raise OSError("disk write failure")
    monkeypatch.setattr(storage_migrate.shutil, "copy2", fail)
    with pytest.raises(OSError):
        storage_migrate.migrate(old, new)
    assert not list(new.rglob("*.vms-migrating"))
    assert (old / "recordings.db").exists()


def test_nested_storage_is_rejected(tmp_path):
    old, _ = roots(tmp_path)
    new = old / "nested"
    new.mkdir()
    with pytest.raises(ValueError, match="overlapping"):
        storage_migrate.migrate(old, new)
