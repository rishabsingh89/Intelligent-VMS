"""Inspect only the configured recording root; never accept arbitrary web paths."""

import os
from pathlib import Path
import shutil
from tempfile import TemporaryFile

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError


def database_status(settings, engine=None):
    raw_url = settings.get("database_url", "")
    info = {"backend": "unknown", "host": None, "port": None, "name": None, "bundled": False, "status": "unknown"}
    if raw_url:
        try:
            url = make_url(raw_url)
            backend = url.get_backend_name()
            info["backend"] = backend
            if backend == "sqlite":
                db_path = url.database or ":memory:"
                info["host"] = "local"
                info["name"] = Path(db_path).name if db_path != ":memory:" else ":memory:"
            else:
                info["host"] = url.host
                info["port"] = url.port or 5432
                info["name"] = url.database
                info["bundled"] = url.host == "postgres"
        except Exception:
            pass
    if engine is not None:
        try:
            with engine.connect() as connection:
                connection.execute(select(1))
            info["status"] = "connected"
        except SQLAlchemyError:
            info["status"] = "unavailable"
    return info


def recording_storage_status(settings, check_write=False, engine=None):
    root = settings["storage"]
    try:
        usage = shutil.disk_usage(root)
        if check_write:
            with TemporaryFile(dir=root, prefix=".vms-storage-check-") as probe:
                probe.write(b"vms-storage-check")
                probe.flush()
                os.fsync(probe.fileno())
                probe.seek(0)
                if probe.read() != b"vms-storage-check":
                    raise OSError("Storage verification failed")
    except OSError:
        raise HTTPException(503, "Recording storage is unavailable or not writable. Check the server mount and permissions.") from None
    minimum = settings.get("min_free_bytes", 0)
    warn_percent = settings.get("resource_thresholds", (75, 80, 85))[0]
    used_percent = round(usage.used / usage.total * 100, 1) if usage.total > 0 else 0.0
    high_free = settings.get("retention_free_high_bytes", 0)
    low_space_warning = (usage.free <= minimum) or (high_free > 0 and usage.free <= high_free) or (used_percent >= warn_percent)
    return {
        "label": settings.get("storage_label", "Default recording storage"),
        "kind": settings.get("storage_kind", "configured"),
        "recording_path": str(root),
        "total_bytes": usage.total,
        "used_bytes": usage.used,
        "free_bytes": usage.free,
        "used_percent": used_percent,
        "minimum_free_bytes": minimum,
        "space_available": usage.free > minimum,
        "low_space_warning": low_space_warning,
        "write_verified": True if check_write else None,
        "retention_days": settings.get("retention_days", 30),
        "database": database_status(settings, engine=engine),
    }
