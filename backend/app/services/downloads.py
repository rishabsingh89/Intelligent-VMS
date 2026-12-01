"""Download saved clips without changing their encoded video or audio."""

import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore

import imageio_ffmpeg
import anyio
from fastapi import HTTPException
from fastapi.responses import FileResponse


EXPORT_SLOTS = BoundedSemaphore(2)
FORMATS = {"mp4": "video/mp4", "mkv": "video/x-matroska"}


class ExportResponse(FileResponse):
    """Retain the export budget until transfer ends, including disconnects."""

    def __init__(self, path, temporary, **kwargs):
        super().__init__(path, **kwargs)
        self.temporary = temporary

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                with anyio.CancelScope(shield=True):
                    await anyio.to_thread.run_sync(self.temporary.cleanup)
            finally:
                EXPORT_SLOTS.release()


def recording_download(root, rows, name, format):
    if format not in FORMATS:
        raise HTTPException(400, "Choose MP4 or MKV download format")
    root = root.resolve()
    paths = [(root / row["relative_path"]).resolve() for row in rows]
    if not paths or any(not path.is_relative_to(root) or not path.is_file() for path in paths):
        raise HTTPException(404, "Recording files unavailable")
    filename = f"{name}.{format}"
    if len(paths) == 1 and format == "mp4":
        return FileResponse(paths[0], media_type=FORMATS[format], filename=filename)
    if not EXPORT_SLOTS.acquire(blocking=False):
        raise HTTPException(503, "Other downloads are being prepared. Try again shortly.",
                            headers={"Retry-After": "10"})
    temporary = None
    response_owns_slot = False
    try:
        temporary = TemporaryDirectory(prefix="vms-download-")
        # Remuxing makes another copy; leave headroom on the temporary filesystem.
        required = sum(path.stat().st_size for path in paths)
        if shutil.disk_usage(temporary.name).free < required * 1.1 + 64 * 1024**2:
            raise HTTPException(507, "Insufficient temporary space to prepare download")
        output = Path(temporary.name) / filename
        manifest = Path(temporary.name) / "clips.txt"
        manifest.write_text("".join("file '" + path.as_posix().replace("'", "'\\''") + "'\n"
                                    for path in paths), encoding="utf-8")
        executable = os.getenv("FFMPEG_EXE") or shutil.which("ffmpeg") or imageio_ffmpeg.get_ffmpeg_exe()
        subprocess.run([executable, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                        "-protocol_whitelist", "file,pipe", "-f", "concat", "-safe", "0",
                        "-i", str(manifest), "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
                        str(output)], check=True, timeout=300, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        response = ExportResponse(output, temporary, media_type=FORMATS[format], filename=filename)
        response_owns_slot = True
        return response
    except (OSError, RuntimeError, subprocess.SubprocessError):
        raise HTTPException(503, "Could not prepare download. Please try again.") from None
    finally:
        if not response_owns_slot:
            try:
                if temporary is not None:
                    temporary.cleanup()
            finally:
                EXPORT_SLOTS.release()
