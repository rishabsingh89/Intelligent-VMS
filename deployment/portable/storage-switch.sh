#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
kind= source= mode=
while (($#)); do
    case $1 in
        --host-path|--volume-name)
            [[ -z $kind ]] || die 'Choose one storage destination.'
            if [[ $1 == --host-path ]]; then kind=bind; else kind=volume; fi
            source=${2:?}; shift 2;;
        --check-only|--data-ready|--migrate) [[ -z $mode ]] || die 'Choose one mode.'; mode=$1; shift;;
        --env-file) ENV_FILE=$(realpath -e -- "${2:?}"); shift 2;;
        *) die "Unknown option: $1";;
    esac
done
[[ -n $kind && -n $mode && -n $source && $source != *[,$'\r\n'\"]* ]] || die 'Use --host-path PATH or --volume-name NAME and --check-only, --migrate or --data-ready.'
if [[ $kind == bind ]]; then
    [[ $source == /* && -d $source ]] || die 'Mount the disk/NAS first; use an existing absolute directory.'
    source=$(realpath -e -- "$source")
    [[ ! -L $source/recordings ]] || die 'The destination recordings directory must not be a symlink.'
else
    [[ $source =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$ ]] || die 'Invalid volume name.'
    docker volume inspect "$source" >/dev/null
fi
guard
# Include the currently selected drive, not just the original default volume.
model=$(compose --profile '*' config --format json)
image=$(jq -er '.services["recording-api"].image' <<< "$model")
mount="type=$kind,source=$source,target=/app/storage"
[[ $kind != volume ]] || mount+=,volume-nocopy
probe_destination() {
docker run --rm --pull never --network none --read-only --memory 128m --pids-limit 32 --user 10001:10001 --mount "$mount" --entrypoint sh "$image" -ec '
probe=$(mktemp /app/storage/recordings/.vms-check.XXXXXX)
trap '\''unlink "$probe"'\'' EXIT
printf vms-storage-check > "$probe"
test "$(cat "$probe")" = vms-storage-check
df -h /app/storage
'
}
# NFS root-squash may forbid chown even when UID 10001 already has write access.
# Test as the actual recorder first; prepare a local empty folder only if needed.
if ! probe_destination; then
  docker run --rm --pull never --network none --read-only --memory 128m --pids-limit 32 --user 0:0 --mount "$mount" --entrypoint sh "$image" -ec '
  test ! -L /app/storage/recordings
  mkdir -p /app/storage/recordings
  chown 10001:10001 /app/storage/recordings
  ' || die 'Destination unavailable. For NFS, create the recordings directory on the NAS and grant UID/GID 10001 write access.'
  probe_destination || die 'Recorder cannot write to the destination. Check NAS export, read-only settings and UID/GID 10001 permissions.'
fi
temp=$(mktemp -d "$ROOT/.storage-switch.XXXXXX")
stopped=false switched=false had_previous=false
active_services=()
backup=
finish_storage_switch() {
    local rc=$?
    trap - EXIT
    if [[ $rc != 0 && $stopped == true ]]; then
        if $switched; then
            if $had_previous; then cp -p -- "$backup" "$ROOT/storage.local.json"
            else unlink -- "$ROOT/storage.local.json"; fi
        fi
        log 'Storage change failed; restoring previously running services on the original recording location.'
        if ((${#active_services[@]})); then
            compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${active_services[@]}" || log 'Service recovery needs attention; original recordings are retained.'
        fi
    fi
    for file in config.json overlay.json; do [[ ! -f $temp/$file ]] || unlink -- "$temp/$file"; done
    rmdir -- "$temp" || true
    exit "$rc"
}
trap finish_storage_switch EXIT
jq -n --arg kind "$kind" --arg source "$source" '{kind:$kind,source:$source}' > "$temp/config.json"
base_args
storage_overlay "$temp/config.json" "$temp/overlay.json"
docker "${BASE[@]}" -f "$temp/overlay.json" --profile '*' config --quiet
if [[ $mode == --check-only ]]; then log 'Destination write/read probe passed. Active storage configuration unchanged.'; exit; fi
running=$(compose ps --status running --services)
if [[ $mode == --data-ready ]]; then
    [[ -z $running ]] || die 'Stop VMS and copy/back up old storage before --data-ready. Use --migrate for an automatic copy and switch.'
else
    [[ -f $ROOT/storage-migrate.py ]] || die 'Install the complete storage update before migration.'
    old_kind=$(jq -er '.services["recording-api"].volumes[] | select(.target == "/app/storage") | .type' <<< "$model")
    old_source=$(jq -er '. as $m | .services["recording-api"].volumes[] | select(.target == "/app/storage") | if .type == "volume" then ($m.volumes[.source].name // .source) else .source end' <<< "$model")
    [[ $old_source != *[,$'\r\n'\"]* ]] || die 'The original mount uses an unsupported path.'
    [[ $old_kind == bind || $old_kind == volume ]] || die 'Unsupported original storage mount.'
    [[ $old_kind != "$kind" || $old_source != "$source" ]] || die 'This destination is already the active recording location.'
    if [[ $old_kind == bind && $kind == bind ]]; then
        [[ $source/ != "$old_source/"* && $old_source/ != "$source/"* ]] || die 'Old and new storage folders must not overlap.'
    fi
    candidates=$(jq -r '.services | to_entries[] | select(any(.value.volumes[]?; .target == "/app/storage")) | .key' <<< "$model")
    while IFS= read -r service; do
        if grep -Fxq -- "$service" <<< "$running"; then active_services+=("$service"); fi
    done <<< "$candidates"
    old_mount="type=$old_kind,source=$old_source,target=/from,readonly"
    [[ $old_kind != volume ]] || old_mount+=,volume-nocopy
    new_mount="type=$kind,source=$source,target=/to"
    [[ $kind != volume ]] || new_mount+=,volume-nocopy
    reserve=$(jq -r '.services["recording-api"].environment.MIN_FREE_BYTES // "0"' <<< "$model")
    [[ $reserve =~ ^[0-9]+$ ]] || die 'Invalid storage reserve setting.'
    stopped=true
    if ((${#active_services[@]})); then compose stop --timeout 60 "${active_services[@]}"; fi
    log 'Copying and verifying storage. Keep this command running; original files will not be deleted.'
    docker run --rm --pull never --network none --read-only --memory 512m --pids-limit 32 --user 0:0 \
        --mount "$old_mount" --mount "$new_mount" \
        --mount "type=bind,source=$ROOT/storage-migrate.py,target=/vms-storage-migrate.py,readonly" \
        --entrypoint python "$image" /vms-storage-migrate.py --source /from --destination /to --reserve-bytes "$reserve"
fi
[[ ! -L $ROOT/storage.local.json ]] || die 'Storage configuration must not be a symlink.'
if [[ -f $ROOT/storage.local.json ]]; then
    had_previous=true
    backup=$(mktemp "$ROOT/storage.local.json.before-switch.XXXXXX")
    cp -p -- "$ROOT/storage.local.json" "$backup"
    log "Previous storage selection: $backup"
fi
switched=true
mv -- "$temp/config.json" "$ROOT/storage.local.json"
if [[ $mode == --migrate ]] && ((${#active_services[@]})); then
    compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "${active_services[@]}"
fi
log "Storage switched to $source. Original files retained. Verify Test active storage and old playback in the web app."
if [[ $mode == --data-ready || ${#active_services[@]} == 0 ]]; then log 'No services were automatically started. Run ./start.sh when ready.'; fi
