"""Bounded, on-demand checksums of completed original clips, not authenticity signatures."""

import hashlib
import os
from pathlib import Path
import re
import stat
from threading import BoundedSemaphore
import time

from fastapi import HTTPException

CHECK_SLOTS = BoundedSemaphore(1)
MAX_SEGMENTS = 4096
MAX_BYTES = 16 * 1024**3
MAX_SECONDS = 30
CHUNK_BYTES = 1024**2


def _fingerprint(value):
    return value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns


def original_checksums(root: Path, rows):
    """Read without keeping a DB transaction/whole file in memory. Fail atomically."""
    if not rows or len(rows) > MAX_SEGMENTS:
        raise HTTPException(409, "Recording must have 1–4096 completed clips")
    if any(row["bytes"] <= 0 for row in rows) or sum(row["bytes"] for row in rows) > MAX_BYTES:
        raise HTTPException(413, "Recording is too large for an interactive checksum check")
    if not CHECK_SLOTS.acquire(blocking=False):
        raise HTTPException(503, "Another file check is running. Try again shortly.", headers={"Retry-After": "10"})
    try:
        root = root.resolve(strict=True)
        deadline = time.monotonic() + MAX_SECONDS
        results = []
        for row in rows:
            path = (root / row["relative_path"]).resolve(strict=True)
            if not path.is_relative_to(root):
                raise HTTPException(404, "Original recording file is unavailable")
            path_before = path.stat()
            # Use a nonblocking descriptor: a substituted FIFO must not hang a worker.
            flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(path, flags)
            with os.fdopen(descriptor, "rb") as source:
                before = os.fstat(source.fileno())
                if not stat.S_ISREG(before.st_mode):
                    raise HTTPException(404, "Original recording file is unavailable")
                if before.st_size != row["bytes"]:
                    raise HTTPException(409, "Recording size changed. No checksum report was issued.")
                digest = hashlib.sha256()
                while True:
                    if time.monotonic() > deadline:
                        raise HTTPException(503, "File check exceeded its time budget. No report was issued.", headers={"Retry-After": "10"})
                    block = source.read(CHUNK_BYTES)
                    if not block:
                        break
                    digest.update(block)
                after = os.fstat(source.fileno())
                path_after = path.stat()
                # Windows fstat/stat can report different legacy ctime meanings.
                # Compare each API's full fingerprint to itself, and compare the
                # shared identity/size/mtime fields across descriptor and path.
                if (_fingerprint(before) != _fingerprint(after)
                        or _fingerprint(path_before) != _fingerprint(path_after)
                        or _fingerprint(after)[:4] != _fingerprint(path_after)[:4]):
                    raise HTTPException(409, "Recording changed during the check. No report was issued.")
            results.append({
                "segment_id": row["id"], "number": row["number"],
                "download_name": "clip-" + re.sub(r"[^a-zA-Z0-9_-]", "_", row["id"]) + ".mp4",
                "start_seconds": row["start_seconds"], "end_seconds": row["end_seconds"],
                "bytes": before.st_size, "sha256": digest.hexdigest(),
            })
        return results
    except (OSError, ValueError):
        raise HTTPException(404, "Original recording file is unavailable") from None
    finally:
        CHECK_SLOTS.release()
