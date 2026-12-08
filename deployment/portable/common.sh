#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$ROOT"
mkdir -p -- "$ROOT/logs"
LOG="$ROOT/logs/management.log"
log() { printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$LOG" >&2; }
die() { log "ERROR: $*"; exit 1; }
trap 'rc=$?; log "Failed: ${0##*/}, line $LINENO (exit $rc). Existing data retained; inspect before retrying."; exit "$rc"' ERR
need() { command -v "$1" >/dev/null || die "Required command missing: $1"; }
for cmd in docker jq openssl sha256sum flock; do need "$cmd"; done
# A child installer shares its parent's lock; unrelated invocations cannot race.
if [[ ${VMS_LOCK_ROOT:-} != "$ROOT" ]]; then
    exec 9>"$ROOT/.management.lock"
    flock -n 9 || die 'Another management operation is running.'
    export VMS_LOCK_ROOT="$ROOT"
fi
docker compose version >/dev/null
[[ $(docker info --format '{{.OSType}}') == linux ]] || die 'A reachable Linux Docker Engine is required.'
ENV_FILE="$ROOT/.env.production"
guard() {
    awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {exit !(t>0 && a>0 && (1-a/t)*100<85)}' /proc/meminfo || die '85% RAM safety guard blocks this operation.'
}
# Parse only the simple single-line dotenv format; never execute configuration.
env_value() {
    local line value
    line=$(grep -E "^$1=" "$2") || return 1
    [[ $line != *$'\n'* ]] || die "Duplicate configuration key: $1"
    value=${line#*=}; value=${value%$'\r'}
    if [[ $value == \"*\" || $value == \'*\' ]]; then value=${value:1:${#value}-2}; fi
    printf '%s' "$value"
}
base_args() {
    [[ -f $ENV_FILE ]] || die 'Run configure.sh first.'
    BASE=(compose --project-directory "$ROOT" --env-file "$ENV_FILE" -f "$ROOT/compose.production.yml")
    if [[ $(env_value POSTGRES_HOST "$ENV_FILE") == postgres ]]; then BASE+=(-f "$ROOT/compose.bundled-db.yml"); fi
}
source "$ROOT/storage-common.sh"
compose() {
    base_args
    if [[ -f $ROOT/storage.local.json ]]; then
        storage_overlay "$ROOT/storage.local.json" "$ROOT/compose.storage.local.json"
        BASE+=(-f "$ROOT/compose.storage.local.json")
    fi
    docker "${BASE[@]}" "$@"
}
verify_files() {
    [[ -s SHA256SUMS ]] || die 'SHA256SUMS missing.'
    local hash path extra seen=0
    while read -r hash path extra; do
        path=${path%$'\r'}
        [[ $hash =~ ^[a-fA-F0-9]{64}$ && -n $path && -z $extra && $path != /* && $path != *\\* && /$path/ != */../* ]] || die 'Invalid checksum entry.'
        [[ -f $path && ! -L $path ]] || die "Missing file: $path"
        [[ ${hash,,} == "$(sha256sum -- "$path" | cut -d ' ' -f1)" ]] || die "Checksum mismatch: $path"
        [[ $path != images.tar ]] || seen=1
    done < SHA256SUMS
    [[ $seen == 1 ]] || die 'images.tar is not covered by SHA256SUMS.'
    log 'Package SHA256 checks passed.'
}
one_container() { [[ $1 =~ ^[a-f0-9]{12,64}$ ]] || die 'Expected exactly one container.'; }
