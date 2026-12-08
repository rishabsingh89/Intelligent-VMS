"""Qualify synthetic H.264/HEVC RTSP recording in an isolated Docker network.

No host ports, customer volumes, credentials or database are used. Only the
uniquely named fixture container/network created here are removed on completion.
"""

import argparse
import json
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4


def inside_check():
    import av
    from services.recording_engine.rtsp_recorder import build_rtsp_record_command

    results = []
    with TemporaryDirectory(prefix="vms-rtsp-codecs-") as directory:
        for codec, encoder in (("h264", "libx264"), ("hevc", "libx265")):
            source = f"rtsp://media:8554/{codec}"
            options = ["-x265-params", "pools=1:frame-threads=1:log-level=error"] if codec == "hevc" else []
            publisher = subprocess.Popen([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-re",
                "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=12", "-t", "45",
                "-c:v", encoder, "-threads", "1", "-preset", "ultrafast", "-tune", "zerolatency",
                "-g", "24", "-bf", "0", "-pix_fmt", "yuv420p", *options,
                "-f", "rtsp", "-rtsp_transport", "tcp", source,
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                for _ in range(10):
                    probe = subprocess.run(["ffprobe", "-v", "error", "-rtsp_transport", "tcp",
                                            "-show_entries", "stream=codec_name", "-of", "json", source],
                                           capture_output=True, timeout=10, check=False)
                    if probe.returncode == 0:
                        break
                    time.sleep(0.5)
                else:
                    raise RuntimeError(f"{codec}: synthetic RTSP source did not become ready")
                output = Path(directory) / codec
                output.mkdir()
                command = build_rtsp_record_command("ffmpeg", source, output, 2, "none")
                # Stream-copy joins at the next keyframe. Allow several GOPs
                # after FFmpeg's initial RTSP probing before requiring rotation.
                command[-1:-1] = ["-t", "8"]
                subprocess.run(command, timeout=25, check=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                clips = sorted(output.glob("segment-*.mp4"))
                if len(clips) < 2:
                    details = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                                              "format=duration:stream=nb_frames,start_time,duration", "-of", "json",
                                              str(clips[0])], capture_output=True, text=True, timeout=10).stdout if clips else "no clips"
                    raise RuntimeError(f"{codec}: RTSP segment rotation failed: {details}")
                frame_count = 0
                for clip in clips:
                    with av.open(str(clip)) as container:
                        if container.streams.video[0].codec_context.name != codec:
                            raise RuntimeError(f"{codec}: recording did not preserve source codec")
                        frame_count += sum(1 for _ in container.decode(video=0))
                if frame_count < 60:
                    raise RuntimeError(f"{codec}: recording contains too few decoded frames")
                results.append({"codec": codec, "segments": len(clips), "decoded_frames": frame_count})
            finally:
                publisher.terminate()
                try:
                    publisher.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    publisher.kill()
                    publisher.wait(timeout=5)
    print(json.dumps({"passed": True, "scope": "synthetic RTSP/TCP to fragmented MP4", "cases": results}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default="intelligent-vms-api:codec-check-20261202")
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.inside:
        inside_check()
        return
    root = Path(__file__).resolve().parents[1]
    network = "vms-codec-" + uuid4().hex[:12]
    media = network + "-media"
    runner = network + "-runner"
    created = False

    def docker(*command, timeout=120):
        result = subprocess.run(["docker", *command], check=False, capture_output=True, text=True, timeout=timeout)
        if result.returncode:
            # This harness only runs public synthetic fixtures, never credentials.
            raise RuntimeError(result.stderr[-4000:])
        return result.stdout.strip()

    try:
        docker("network", "create", "--internal", network)
        created = True
        docker("run", "-d", "--name", media, "--network", network, "--network-alias", "media",
               "--memory", "128m", "--cpus", "0.5", "--pids-limit", "64",
               "--mount", f"type=bind,source={root / 'infrastructure/mediamtx/synthetic.yml'},target=/mediamtx.yml,readonly",
               "bluenviron/mediamtx:1.21.4@sha256:c730bccdbc8739f8f0c13cefe9bea8b61926f599b88fa4d0d229baa91846c7bc")
        print(docker("run", "--rm", "--name", runner, "--network", network,
                     "--memory", "512m", "--cpus", "1", "--pids-limit", "128", "-e", "PYTHONPATH=/app",
                     "--mount", f"type=bind,source={Path(__file__).resolve()},target=/check.py,readonly",
                     args.image, "python", "/check.py", "--inside"))
    finally:
        if created:
            # Names are generated above; never enumerate or remove unrelated resources.
            for container in (runner, media):
                subprocess.run(["docker", "rm", "-f", container], capture_output=True, timeout=30)
            docker("network", "rm", network)


if __name__ == "__main__":
    main()
