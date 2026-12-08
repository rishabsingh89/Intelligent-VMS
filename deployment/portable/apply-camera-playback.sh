#!/usr/bin/env bash
# Frontend-only offline hotfix for an existing portable Linux installation.
set -Eeuo pipefail
pkg=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /path/to/existing-installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/compose.production.yml && -f $target/.env.production ]] || { echo 'Select the existing configured VMS installation.' >&2; exit 1; }
(cd "$pkg" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
guard
assets="$ROOT/update-camera-playback-20261207-r12"
[[ ! -e $assets ]] || die 'R12 assets already exist. Inspect the previous attempt before retrying.'
candidate=$(mktemp "$ROOT/.compose-camera-playback.XXXXXX.yml")
trap 'rm -f -- "$candidate"' EXIT
# Preserve images, TLS, environment and storage mounts. Only replace known UI
# asset mounts inside nginx; reject unknown or multiline custom volume layouts.
if ! awk '
  /^  nginx:$/ {nginx=1; print; next}
  nginx && /^  [a-zA-Z0-9_-]+:/ {nginx=0}
  nginx && /^    volumes:/ {
    gsub(/, \047\.\/(ui-no-layouts-20261203|ui-simple-20261203|update-live-20261203-r1|update-city-cameras-20261203-r2|update-camera-wall-20261204-r[3-9])\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./update-camera-playback-20261207-r12/dist:/usr/share/nginx/html:ro\047]")
    count++
  }
  {print}
  END {if (count != 1) exit 3}
' "$ROOT/compose.production.yml" > "$candidate"; then
  die 'Unsupported nginx mount layout. No deployment settings changed.'
fi
mkdir -m 755 "$assets"
cp -R -- "$pkg/dist" "$assets/dist"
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
backup=$(mktemp "$ROOT/compose.production.yml.before-camera-playback-r12.XXXXXX")
cp -p -- "$ROOT/compose.production.yml" "$backup"
log "Previous configuration: $backup"
mv -- "$candidate" "$ROOT/compose.production.yml"
log 'Applying camera playback/navigation UI fix; only nginx restarts.'
if ! compose up -d --no-deps --no-build --pull never --wait --wait-timeout 90 nginx; then
  cp -p -- "$backup" "$ROOT/compose.production.yml"
  compose up -d --no-deps --no-build --pull never --wait --wait-timeout 90 nginx
  die 'UI startup failed; previous Compose restored. Keep the printed backup.'
fi
log 'R12 UI installed. Press Ctrl+Shift+R once. Click a camera tile to open its recordings.'
log 'Keep update-camera-playback-20261207-r12 inside the installation. Recorder, API and database were not restarted.'
