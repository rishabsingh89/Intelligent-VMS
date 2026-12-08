"""Offline codec qualification against the exact FFmpeg and PyAV in an image.

Synthetic fixtures only; no camera, credentials, database or external network.
This qualifies the file-processing engine, not production file-import routes,
RTSP transport support, browser HEVC decoding, or proprietary camera RAW formats.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import av
import imageio_ffmpeg

from services.recording_engine.probe import inspect_video
from services.recording_engine.worker import build_command


CASES = (
    ("h264", "mp4", "h264", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]),
    ("hevc", "mp4", "hevc", ["-c:v", "libx265", "-pix_fmt", "yuv420p",
                              "-x265-params", "pools=1:frame-threads=1:log-level=error"]),
    ("hevc10", "mp4", "hevc", ["-c:v", "libx265", "-pix_fmt", "yuv420p10le",
                                "-x265-params", "pools=1:frame-threads=1:log-level=error"]),
    ("prores422", "mov", "prores", ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"]),
    ("prores4444", "mov", "prores", ["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"]),
    ("rawvideo", "avi", "rawvideo", ["-c:v", "rawvideo", "-pix_fmt", "bgr24"]),
)


def run(command):
    # Keep decoder diagnostics bounded and out of customer-visible logs.
    subprocess.run(command, check=True, timeout=60, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL)


def decode_check(path, expected_codec):
    info = inspect_video(path)
    with av.open(str(path), options={"protocol_whitelist": "file,pipe"}) as container:
        stream = container.streams.video[0]
        if stream.codec_context.name != expected_codec:
            raise RuntimeError("Fixture codec does not match requested codec")
        frames = sum(1 for _ in container.decode(video=0))
    if frames != 12 or not 0.9 <= info["duration_seconds"] <= 1.2:
        raise RuntimeError("Codec qualification lost frames or changed duration")
    return frames


def check_codecs():
    executable = os.getenv("FFMPEG_EXE") or shutil.which("ffmpeg") or imageio_ffmpeg.get_ffmpeg_exe()
    results = []
    with TemporaryDirectory(prefix="vms-codecs-") as directory:
        root = Path(directory)
        for name, extension, codec, options in CASES:
            source = root / f"{name}.{extension}"
            run([executable, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                 "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=12",
                 "-frames:v", "12", "-threads", "1", *options, str(source)])
            decode_check(source, codec)
            output = root / name
            output.mkdir()
            run(build_command(source, output, 2, 1))
            clips = list(output.glob("segment-*.mp4"))
            if len(clips) != 1:
                raise RuntimeError("Codec qualification did not produce one complete segment")
            frames = decode_check(clips[0], "h264")
            remuxed = []
            # CCTV recording/export preserves compressed video without re-encoding.
            if codec in {"h264", "hevc"}:
                for container_format in ("mp4", "mkv"):
                    target = root / f"{name}-copy.{container_format}"
                    run([executable, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                         "-protocol_whitelist", "file,pipe", "-i", str(source),
                         "-map", "0:v:0", "-c", "copy", str(target)])
                    decode_check(target, codec)
                    remuxed.append(container_format)
            results.append({"fixture": name, "input_codec": codec, "decoded_frames": frames,
                            "normalized_output": "h264/yuv420p/mp4", "stream_copy": remuxed})
    return {"passed": True, "scope": "synthetic file decode, normalization and remux only",
            "cases": results}


if __name__ == "__main__":
    print(json.dumps(check_codecs(), indent=2))
