#!/usr/bin/env bash
# Offline update for the r3 Linux portable package. Run with bash; no builds/pulls.
set -Eeuo pipefail
UPDATE_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ $# == 1 ]] || { echo 'Usage: sudo bash apply.sh /path/to/VMS-installation' >&2; exit 1; }
target=$(realpath -e -- "$1")
[[ -f $target/common.sh && -f $target/compose.production.yml && -f $target/.env.production ]] || { echo 'Select the configured VMS installation directory.' >&2; exit 1; }
(cd "$UPDATE_ROOT" && sha256sum --strict -c SHA256SUMS)
source "$target/common.sh"
guard
assets="$ROOT/ui-simple-20261203"
[[ ! -e $assets ]] || die 'This UI update directory already exists. Inspect the previous update before retrying.'
base_args
candidate=$(mktemp "$ROOT/.compose-ui.XXXXXX.yml")
# Accept only the known r3 nginx TLS mount layout; never guess at custom Compose.
if ! awk '
  /^  nginx:$/ {nginx=1; print; next}
  nginx && /^  [a-zA-Z0-9_-]+:/ {nginx=0}
  nginx && /^    volumes:/ {
    # Upgrade our previous UI package too; reject any other custom HTML mount.
    sub(/, \047\.\/ui-no-layouts-20261203\/dist:\/usr\/share\/nginx\/html:ro\047/, "")
    if ($0 !~ /\/etc\/nginx\/tls:ro/ || $0 !~ /\]$/ || $0 ~ /\/usr\/share\/nginx\/html/) exit 2
    sub(/\]$/, ", \047./ui-simple-20261203/dist:/usr/share/nginx/html:ro\047]")
    count++
  }
  {print}
  END {if (count != 1) exit 3}
' "$ROOT/compose.production.yml" > "$candidate"; then
    unlink "$candidate"
    die 'Compose differs from the supported r3 structure. No deployment settings changed.'
fi
mkdir -m 755 "$assets"
cp -R -- "$UPDATE_ROOT/dist" "$assets/dist"
chmod -R u=rwX,go=rX "$assets"
for i in "${!BASE[@]}"; do
    [[ ${BASE[$i]} != "$ROOT/compose.production.yml" ]] || BASE[$i]=$candidate
done
if [[ -f $ROOT/storage.local.json ]]; then
    storage_overlay "$ROOT/storage.local.json" "$ROOT/compose.storage.local.json"
    BASE+=(-f "$ROOT/compose.storage.local.json")
fi
docker "${BASE[@]}" config --quiet
backup="$ROOT/compose.production.yml.before-simple-ui.$(date +%s%N)"
cp -p -- "$ROOT/compose.production.yml" "$backup"
mv -- "$candidate" "$ROOT/compose.production.yml"
log "Original Compose saved: $backup"
log 'Applying web UI update. Camera recorder/database services are not restarted.'
compose up -d --no-deps --no-build --pull never --wait --wait-timeout 90 nginx
log 'UI updated: saved layouts and bookmarks panels removed. Press Ctrl+Shift+R. Existing database records have not been deleted.'
log 'The package Compose file is intentionally customized; original SHA256SUMS will flag it. Do not regenerate or bypass original image checksums.'
