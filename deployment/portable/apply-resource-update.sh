#!/usr/bin/env bash
# Exact-baseline, offline R11 hotfix; R12 UI changes are included.
set -Eeuo pipefail
pkg=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /path/to/existing-installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/compose.production.yml && -f $target/.env.production ]] || { echo 'Select the existing configured VMS installation.' >&2; exit 1; }
(cd "$pkg" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
guard
assets="$ROOT/update-camera-resource-20261207-r13"
[[ ! -e $assets ]] || die 'R13 assets already exist. Inspect the previous attempt before retrying.'
api_id=$(compose ps -q recording-api)
recorder_id=$(compose ps -q rtsp-recorder)
one_container "$api_id"
one_container "$recorder_id"
for container in "$api_id" "$recorder_id"; do
  [[ $(docker inspect --format '{{.Config.Image}}' "$container") == intelligent-vms-api:server-r11 ]] || die 'R11 API and recorder are required. Apply the server R11 update first.'
  for file in backend/app/main.py backend/app/services/resource_guard.py; do
    expected=$(jq -r --arg file "$file" '.files[$file].before' "$pkg/BASELINE.json")
    [[ $expected =~ ^[a-f0-9]{64}$ ]] || die 'Invalid baseline metadata.'
    actual=$(docker exec "$container" sha256sum "/app/$file")
    [[ ${actual%% *} == "$expected" ]] || die "Running $file differs from the verified R11 baseline; installation not changed."
  done
done
candidate=$(mktemp "$ROOT/.compose-resource-r13.XXXXXX.yml")
trap 'rm -f -- "$candidate"' EXIT
if ! awk '
  /^  [a-zA-Z0-9_-]+:/ {service=$1; sub(/:$/, "", service)}
  (service == "recording-api" || service == "rtsp-recorder") && /^    volumes:/ {
    if ($0 !~ /:\/app\/storage/ || $0 !~ /\]$/ || $0 ~ /:\/app\/(backend|frontend|services)/) exit 2
    sub(/\]$/, ", \047./update-camera-resource-20261207-r13/resource_guard.py:/app/backend/app/services/resource_guard.py:ro\047]")
    if (service == "recording-api") {
      sub(/\]$/, ", \047./update-camera-resource-20261207-r13/main.py:/app/backend/app/main.py:ro\047, \047./update-camera-resource-20261207-r13/dist:/app/frontend/dist:ro\047]")
      api++
    } else recorder++
  }
  service == "nginx" && /^    volumes:/ {
    gsub(/, \047\.\/(ui-no-layouts-20261203|ui-simple-20261203|update-live-20261203-r1|update-city-cameras-20261203-r2|update-camera-wall-20261204-r[3-9]|update-camera-playback-20261207-r12)\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./update-camera-resource-20261207-r13/dist:/usr/share/nginx/html:ro\047]")
    web++
  }
  {print}
  END {if (api != 1 || recorder != 1 || web != 1) exit 3}
' "$ROOT/compose.production.yml" > "$candidate"; then
  die 'Unsupported application mounts. No deployment settings changed.'
fi
mkdir -m 755 "$assets"
cp -R -- "$pkg/dist" "$assets/dist"
cp -- "$pkg/main.py" "$pkg/resource_guard.py" "$assets/"
chmod -R u=rwX,go=rX "$assets"
base_args
for i in "${!BASE[@]}"; do
  [[ ${BASE[$i]} != "$ROOT/compose.production.yml" ]] || BASE[$i]=$candidate
done
if [[ -f $ROOT/storage.local.json ]]; then
  storage_overlay "$ROOT/storage.local.json" "$ROOT/compose.storage.local.json"
  BASE+=(-f "$ROOT/compose.storage.local.json")
fi
docker "${BASE[@]}" config --quiet
backup=$(mktemp "$ROOT/compose.production.yml.before-resource-r13.XXXXXX")
cp -p -- "$ROOT/compose.production.yml" "$backup"
log "Previous configuration: $backup"
mv -- "$candidate" "$ROOT/compose.production.yml"
services=(recording-api rtsp-recorder nginx)
log 'Applying R13: API, recorder and web briefly restart; existing footage/database retained.'
if ! compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${services[@]}"; then
  cp -p -- "$backup" "$ROOT/compose.production.yml"
  compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${services[@]}" || die 'Rollback health check failed; inspect service logs. Existing data retained.'
  die 'R13 startup failed; previous Compose restored.'
fi
log 'R13 installed. Press Ctrl+Shift+R once; queued-camera admission retries within 15 seconds.'
log 'Keep update-camera-resource-20261207-r13 inside the installation. Actual pressure/camera caps remain enforced.'
