"""Inspect only the configured recording root; never accept arbitrary web paths."""

import os
import shutil
from tempfile import TemporaryFile

from fastapi import HTTPException


def recording_storage_status(settings, check_write=False):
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
    return {
        "label": settings.get("storage_label", "Default recording storage"),
        "kind": settings.get("storage_kind", "configured"),
        "recording_path": str(root),
        "total_bytes": usage.total,
        "used_bytes": usage.used,
        "free_bytes": usage.free,
        "minimum_free_bytes": minimum,
        "space_available": usage.free > minimum,
        "write_verified": True if check_write else None,
        "retention_days": settings.get("retention_days", 30),
    }
