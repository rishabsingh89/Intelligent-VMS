#!/usr/bin/env bash
# Scoped offline hotfix for the r3 Linux installation; no image builds or pulls.
set -Eeuo pipefail
UPDATE_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /path/to/existing/VMS-installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/compose.production.yml && -f $target/.env.production ]] || { echo 'Select the existing configured r3 installation.' >&2; exit 1; }
(cd "$UPDATE_ROOT" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
guard
assets="$ROOT/update-live-20261203-r1"
[[ ! -e $assets ]] || die 'Update folder already exists. Inspect the previous attempt; do not apply twice.'
api_id=$(compose ps -q recording-api)
one_container "$api_id"
original_hash=$(docker exec "$api_id" sha256sum /app/backend/app/main.py)
[[ ${original_hash%% *} == 49f169b3f15a171bfa5f1a49c9a9a26ed26182dec855842fac9eb7723a5ebb32 ]] || die 'Running API differs from the r3 baseline. No settings changed.'
candidate=$(mktemp "$ROOT/.compose-live.XXXXXX.yml")
if ! awk '
  /^  [a-zA-Z0-9_-]+:/ {service=$1; sub(/:$/, "", service)}
  service == "recording-api" && /^    volumes:/ {
    if ($0 != "    volumes: [recording_data:/app/storage]") exit 2
    sub(/\]$/, ", ./update-live-20261203-r1/main.py:/app/backend/app/main.py:ro, ./update-live-20261203-r1/dist:/app/frontend/dist:ro]")
    api++
  }
  service == "nginx" && /^    volumes:/ {
    sub(/, \047\.\/ui-no-layouts-20261203\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    sub(/, \047\.\/ui-simple-20261203\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./update-live-20261203-r1/dist:/usr/share/nginx/html:ro\047]")
    web++
  }
  {print}
  END {if (api != 1 || web != 1) exit 3}
' "$ROOT/compose.production.yml" > "$candidate"; then
    unlink "$candidate"
    die 'Unsupported/custom Compose mounts. Existing settings were not changed.'
fi
mkdir -m 755 "$assets"
cp -R -- "$UPDATE_ROOT/dist" "$assets/dist"
cp -- "$UPDATE_ROOT/main.py" "$assets/main.py"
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
backup="$ROOT/compose.production.yml.before-live-update.$(date +%s%N)"
cp -p -- "$ROOT/compose.production.yml" "$backup"
mv -- "$candidate" "$ROOT/compose.production.yml"
log "Rollback Compose: $backup"
log 'Updating API and web only. Live clients may disconnect briefly; recorder and database are not restarted.'
if ! compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 recording-api nginx; then
    log 'Update failed health checks; restoring original Compose.'
    cp -p -- "$backup" "$ROOT/compose.production.yml"
    compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 recording-api nginx || die 'Rollback health check failed; inspect service logs. Data retained.'
    die 'Update failed and original service configuration was restored.'
fi
log 'Update applied. Press Ctrl+Shift+R and verify login, live view, logout and playback.'
log 'Keep update-live-20261203-r1 inside this installation; containers mount its files.'
log 'Original SHA256SUMS will flag the customized Compose. Do not regenerate the original image checksums.'
