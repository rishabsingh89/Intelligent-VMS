#!/usr/bin/env bash
# Exact-baseline, offline R11 hotfix; includes cumulative R12-R15 + recording/NFS/DB fixes.
set -Eeuo pipefail
pkg=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /path/to/existing-installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/compose.production.yml && -f $target/.env.production ]] || { echo 'Select the existing configured VMS installation.' >&2; exit 1; }
(cd "$pkg" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
source "$pkg/capacity-plan.sh"
source "$pkg/recording-capacity.sh"
guard
assets="$ROOT/update-camera-recording-20261207-r16"
[[ ! -e $assets ]] || die 'R16 assets already exist. Inspect the previous attempt before retrying.'
api_id=$(compose ps -q recording-api)
recorder_id=$(compose ps -q rtsp-recorder)
one_container "$api_id"
one_container "$recorder_id"
for container in "$api_id" "$recorder_id"; do
  [[ $(docker inspect --format '{{.Config.Image}}' "$container") == intelligent-vms-api:server-r11 ]] || die 'R11 API and recorder are required. Apply the server R11 update first.'
  for file in backend/app/main.py backend/app/services/resource_guard.py; do
    expected=$(jq -r --arg file "$file" '.files[$file].before' "$pkg/BASELINE.json")
    [[ $expected =~ ^[a-f0-9]{64}$ ]] || die 'Invalid baseline metadata.'
    if ! actual=$(docker exec "$container" sha256sum "/app/$file" 2>/dev/null); then
      if [[ $container == "$recorder_id" ]]; then
        log 'Recorder container cannot fork (likely PID limit 256 exhausted); verifying baseline via container copy/image.'
        tmp_verify=$(mktemp)
        if docker cp "$container:/app/$file" - 2>/dev/null | tar -xOf - > "$tmp_verify" 2>/dev/null && [[ -s $tmp_verify ]]; then
          actual=$(sha256sum "$tmp_verify")
          rm -f -- "$tmp_verify"
        else
          rm -f -- "$tmp_verify"
          actual=$(docker run --rm --pull never --network none --entrypoint sha256sum intelligent-vms-api:server-r11 "/app/$file")
        fi
      else
        die "Unable to inspect /app/$file inside API container."
      fi
    fi
    previous=$(jq -r --arg file "$file" '.files[$file].previous' "$pkg/BASELINE.json")
    capacity=$(jq -r --arg file "$file" '.files[$file].capacity' "$pkg/BASELINE.json")
    storage=$(jq -r --arg file "$file" '.files[$file].storage // empty' "$pkg/BASELINE.json")
    [[ ${actual%% *} == "$expected" || ${actual%% *} == "$previous" || ${actual%% *} == "$capacity" || ( -n $storage && ${actual%% *} == "$storage" ) ]] || die "Running $file differs from the verified R11/R13/R14/R15 baselines; installation not changed."
  done
done
candidate=$(mktemp "$ROOT/.compose-recording-r16.XXXXXX.yml")
candidate_env=$(mktemp "$ROOT/.env-recording-r16.XXXXXX")
trap 'rm -f -- "$candidate" "$candidate_env" "$candidate_env.next"' EXIT
capacity_plan
capacity_migrate_config "$ROOT/.env.production" "$candidate_env"
recording_config "$candidate_env"
if ! awk '
  /^  [a-zA-Z0-9_-]+:/ {service=$1; sub(/:$/, "", service)}
  service == "recording-api" && /^    pids_limit:/ {
    $0 = "    pids_limit: ${VMS_API_PIDS:-512}"
  }
  service == "rtsp-recorder" && /^    pids_limit:/ {
    $0 = "    pids_limit: ${VMS_RECORDER_PIDS:-4096}"
    rec_pids = 1
  }
  service == "rtsp-recorder" && /^    command:/ {
    if (!rec_pids) {
      print "    pids_limit: ${VMS_RECORDER_PIDS:-4096}"
      rec_pids = 1
    }
  }
  (service == "recording-api" || service == "rtsp-recorder" || service == "storage-retention") && /^    volumes:/ {
    gsub(/, \047\.\/(update-camera-resource-20261207-r13|update-camera-capacity-20261207-r14|update-camera-storage-20261207-r15)\/(resource_guard\.py:\/app\/backend\/app\/services\/resource_guard\.py|main\.py:\/app\/backend\/app\/main\.py|dist:\/app\/frontend\/dist):ro\047/, "")
    if ($0 !~ /:\/app\/storage/ || $0 !~ /\]$/ || $0 ~ /:\/app\/(backend|frontend|services)/) exit 2
    if (service == "recording-api") {
      sub(/\]$/, ", \047./update-camera-recording-20261207-r16/resource_guard.py:/app/backend/app/services/resource_guard.py:ro\047, \047./update-camera-recording-20261207-r16/main.py:/app/backend/app/main.py:ro\047, \047./update-camera-recording-20261207-r16/rtsp.py:/app/backend/app/services/rtsp.py:ro\047, \047./update-camera-recording-20261207-r16/recordings.py:/app/backend/app/services/recordings.py:ro\047, \047./update-camera-recording-20261207-r16/storage.py:/app/backend/app/services/storage.py:ro\047, \047./update-camera-recording-20261207-r16/dist:/app/frontend/dist:ro\047]")
      api++
    } else if (service == "rtsp-recorder") {
      sub(/\]$/, ", \047./update-camera-recording-20261207-r16/resource_guard.py:/app/backend/app/services/resource_guard.py:ro\047, \047./update-camera-recording-20261207-r16/rtsp.py:/app/backend/app/services/rtsp.py:ro\047, \047./update-camera-recording-20261207-r16/recordings.py:/app/backend/app/services/recordings.py:ro\047, \047./update-camera-recording-20261207-r16/rtsp_recorder.py:/app/services/recording_engine/rtsp_recorder.py:ro\047]")
      recorder++
    } else {
      sub(/\]$/, ", \047./update-camera-recording-20261207-r16/retention.py:/app/services/recording_engine/retention.py:ro\047]")
      retention++
    }
  }
  service == "nginx" && /^    volumes:/ {
    gsub(/, \047\.\/(ui-no-layouts-20261203|ui-simple-20261203|update-live-20261203-r1|update-city-cameras-20261203-r2|update-camera-wall-20261204-r[3-9]|update-camera-playback-20261207-r12|update-camera-resource-20261207-r13|update-camera-capacity-20261207-r14|update-camera-storage-20261207-r15)\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./update-camera-recording-20261207-r16/dist:/usr/share/nginx/html:ro\047]")
    web++
  }
  {print}
  END {
    if (api != 1 || recorder != 1 || retention != 1 || web != 1) exit 3
  }
' "$ROOT/compose.production.yml" > "$candidate"; then
  die 'Unsupported application mounts. No deployment settings changed.'
fi
mkdir -m 755 "$assets"
cp -R -- "$pkg/dist" "$assets/dist"
cp -- "$pkg/main.py" "$pkg/resource_guard.py" "$pkg/rtsp.py" "$pkg/recordings.py" "$pkg/storage.py" "$pkg/rtsp_recorder.py" "$pkg/retention.py" "$assets/"
chmod -R u=rwX,go=rX "$assets"
base_args
for i in "${!BASE[@]}"; do
  [[ ${BASE[$i]} != "$ROOT/compose.production.yml" ]] || BASE[$i]=$candidate
  [[ ${BASE[$i]} != "$ROOT/.env.production" ]] || BASE[$i]=$candidate_env
done
if [[ -f $ROOT/storage.local.json ]]; then
  storage_overlay "$ROOT/storage.local.json" "$ROOT/compose.storage.local.json"
  BASE+=(-f "$ROOT/compose.storage.local.json")
fi
docker "${BASE[@]}" config --quiet
backup=$(mktemp "$ROOT/compose.production.yml.before-recording-r16.XXXXXX")
backup_env=$(mktemp "$ROOT/.env.production.before-recording-r16.XXXXXX")
cp -p -- "$ROOT/compose.production.yml" "$backup"
cp -p -- "$ROOT/.env.production" "$backup_env"
log "Previous configuration: $backup"
log "Previous environment: $backup_env"
mv -- "$candidate" "$ROOT/compose.production.yml"
mv -- "$candidate_env" "$ROOT/.env.production"
services=(recording-api rtsp-recorder storage-retention nginx)
helper_files=(configure-storage.sh configure-nfs-storage.sh configure-db-storage.sh storage-common.sh storage-switch.sh storage-migrate.py diagnose-recording.sh)
tools_backup=$(mktemp -d "$ROOT/storage-tools.before-r16.XXXXXX")
for file in "${helper_files[@]}"; do
  [[ ! -L $ROOT/$file ]] || die "Storage helper is a symlink: $file"
  if [[ -f $ROOT/$file ]]; then cp -p -- "$ROOT/$file" "$tools_backup/$file"
  else touch "$tools_backup/missing-$file"; fi
  cp -- "$pkg/$file" "$ROOT/$file"
  chmod 755 "$ROOT/$file"
done
log "Previous storage tools: $tools_backup"
log 'Applying R16: API, recorder, retention and web briefly restart; existing footage/database retained.'
if ! compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${services[@]}"; then
  cp -p -- "$backup" "$ROOT/compose.production.yml"
  cp -p -- "$backup_env" "$ROOT/.env.production"
  for file in "${helper_files[@]}"; do
    if [[ -f $tools_backup/$file ]]; then cp -p -- "$tools_backup/$file" "$ROOT/$file"
    else unlink -- "$ROOT/$file"; fi
  done
  compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${services[@]}" || die 'Rollback health check failed; inspect service logs. Existing data retained.'
  die 'R16 startup failed; previous Compose restored.'
fi
log 'R16 installed. Press Ctrl+Shift+R once; all online cameras begin recording within seconds.'
log 'Keep update-camera-recording-20261207-r16 inside the installation. NAS/NFS and Linux DB helpers installed in the installation folder.'
