#!/usr/bin/env bash
# Offline cumulative update for portable r3, its UI/live patches or city-cameras r2.
set -Eeuo pipefail
UPDATE_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /existing/VMS/installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/.env.production ]] || { echo 'Existing configured installation required.' >&2; exit 1; }
(cd "$UPDATE_ROOT" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
guard
release=update-camera-wall-20261204-r9
assets="$ROOT/$release"
[[ ! -e $assets ]] || die 'Update folder already exists. Inspect previous attempt before retrying.'
api_id=$(compose ps -q recording-api)
one_container "$api_id"
# Check an unchanged baseline module instead of the previously hotfixed main.py.
baseline=$(docker exec "$api_id" sha256sum /app/backend/app/services/rtsp.py)
case ${baseline%% *} in
  22050d4c5957140c31474e9b8250dbb4538b6e6e667927f0919a6e7a9f24a298|bb4b514e2b6c794dbcc0c06d6669b5f3967d71221c5e438e3f5d4a7c6e209247|7294b1d7392f01ef24f7bbd978dfc9646c0ee08741e5b238de74793380f01bce) ;;
  *) die "API differs from supported portable r3 / city-cameras r2." ;;
esac
candidate=$(mktemp "$ROOT/.compose-camera-approval.XXXXXX.yml")
if ! awk -v release="$release" '
  BEGIN { prior[1]="./update-city-cameras-20261203-r2"; prior[2]="./update-camera-wall-20261204-r3"; prior[3]="./update-camera-wall-20261204-r4"; prior[4]="./update-camera-wall-20261204-r5"; prior[5]="./update-camera-wall-20261204-r6"; prior[6]="./update-camera-wall-20261204-r7"; prior[7]="./update-camera-wall-20261204-r8"; mounts="/app:/app/backend/app:ro, %s/migrations:/app/backend/migrations:ro, %s/recording_engine:/app/services/recording_engine:ro, %s/dist:/app/frontend/dist:ro" }
  /^  [a-zA-Z0-9_-]+:/ {service=$1; sub(/:$/, "", service)}
  (service == "recording-init" || service == "recording-api" || service == "rtsp-recorder") && /^    volumes:/ {
    sub(/, \.\/update-live-20261203-r1\/main.py:\/app\/backend\/app\/main.py:ro/, "")
    sub(/, \.\/update-live-20261203-r1\/dist:\/app\/frontend\/dist:ro/, "")
    for (i in prior) {
      old=prior[i]
      if ($0 == "    volumes: [recording_data:/app/storage, " old sprintf(mounts, old, old, old) "]") $0="    volumes: [recording_data:/app/storage]"
    }
    if ($0 != "    volumes: [recording_data:/app/storage]") exit 2
    prefix="./" release
    sub(/\]$/, ", " prefix sprintf(mounts, prefix, prefix, prefix) "]")
    api++
  }
  service == "nginx" && /^    volumes:/ {
    sub(/, \047\.\/ui-no-layouts-20261203\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    sub(/, \047\.\/ui-simple-20261203\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    sub(/, \047\.\/update-live-20261203-r1\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    sub(/, \047\.\/update-city-cameras-20261203-r2\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    sub(/, \047\.\/update-camera-wall-20261204-r[345678]\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./" release "/dist:/usr/share/nginx/html:ro\047]")
    web++
  }
  {print}
  END {if (api != 3 || web != 1) exit 3}
' "$ROOT/compose.production.yml" > "$candidate"; then
    unlink "$candidate"
    die 'Custom Compose structure is unsupported. No configuration changed.'
fi
mkdir -m 755 "$assets"
for dir in app migrations recording_engine dist; do cp -R -- "$UPDATE_ROOT/$dir" "$assets/$dir"; done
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
log 'Adding approval table before activating code. Existing camera and recording rows are retained.'
docker "${BASE[@]}" run --rm --no-deps --pull never recording-init
backup="$ROOT/compose.production.yml.before-camera-approval.$(date +%s%N)"
cp -p -- "$ROOT/compose.production.yml" "$backup"
mv -- "$candidate" "$ROOT/compose.production.yml"
log "Rollback configuration: $backup"
log 'Restarting API, recorder and web. Recording and live viewing briefly interrupt.'
if ! compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 recording-api rtsp-recorder nginx; then
    cp -p -- "$backup" "$ROOT/compose.production.yml"
    compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 recording-api rtsp-recorder nginx || die 'Rollback unhealthy; inspect service logs.'
    die 'Original configuration restored. Additive approval table retained.'
fi
log 'Applied. Refresh the browser to use the new camera wall and management controls.'
log "Keep $release in this installation. Original manifest will flag customized Compose."
