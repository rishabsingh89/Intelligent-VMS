#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
id=$(compose ps -q rtsp-recorder)
one_container "$id"
docker inspect --format 'Recorder tasks limit={{.HostConfig.PidsLimit}} memory limit={{.HostConfig.Memory}} CPU quota={{.HostConfig.NanoCpus}}' "$id"
compose exec -T rtsp-recorder sh -ec '
for f in /sys/fs/cgroup/pids.current /sys/fs/cgroup/pids.max /sys/fs/cgroup/pids.events; do
    test ! -r "$f" || { printf "%s: " "$f"; cat "$f"; }
done
echo "Live ffmpeg processes: $(pgrep -xc ffmpeg || true)"
echo "Active segment files (>0 bytes):"
find /app/storage/recordings/rtsp -name "segment-*.mp4" -size +0c -mmin -5 2>/dev/null | wc -l
'
compose exec -T recording-api python -c '
from collections import Counter
from sqlalchemy import select
from backend.app.core.config import load_settings
from backend.app.database.session import create_database
from backend.app.models.recordings import rtsp_cameras, recorder_workers
s=load_settings(); e=create_database(s["database_url"])
print("Configured clip seconds:", s["segment_seconds"])
with e.connect() as c:
    rows=c.execute(select(rtsp_cameras.c.name,rtsp_cameras.c.status,rtsp_cameras.c.health_status,rtsp_cameras.c.last_frame_at)).all()
    print("Recording status counts:", dict(Counter(r.health_status for r in rows)))
    for r in rows: print(r.name, "desired="+r.status, "recording="+r.health_status, "last_progress="+str(r.last_frame_at))
    for r in c.execute(select(recorder_workers.c.id,recorder_workers.c.active_recorders,recorder_workers.c.last_heartbeat_at)): print("Worker:",tuple(r))
e.dispose()
'
compose logs --tail 80 rtsp-recorder
