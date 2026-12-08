#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
server= export_path= volume= mode= nfs_version=4 nolock=false
while (($#)); do
    case $1 in
        --server) server=${2:?}; shift 2;;
        --export) export_path=${2:?}; shift 2;;
        --volume-name) volume=${2:?}; shift 2;;
        --nfs-version) nfs_version=${2:?}; shift 2;;
        --nolock) nolock=true; shift;;
        --check-only|--migrate) [[ -z $mode ]] || die 'Choose one mode.'; mode=$1; shift;;
        *) die "Unknown option: $1";;
    esac
done
[[ $nfs_version == 3 || $nfs_version == 4 || $nfs_version == 4.0 || $nfs_version == 4.1 ]] || die 'NFS version must be 3, 4, 4.0 or 4.1.'
[[ $server =~ ^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$ && $export_path == /* && $export_path != *[,$'\r\n\t '\'\"\$\`]* && $volume =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$ && -n $mode ]] || die 'Supply a NAS address, absolute NFS export path, volume name and mode.'
options="addr=$server,nfsvers=$nfs_version,rw,hard,timeo=600,retrans=2"
if $nolock; then options+=,nolock; fi
if docker volume inspect "$volume" >/dev/null 2>&1; then
    details=$(docker volume inspect "$volume")
    jq -e --arg device ":$export_path" --arg opts "$options" '.[0].Driver == "local" and .[0].Options.type == "nfs" and .[0].Options.device == $device and .[0].Options.o == $opts' <<< "$details" >/dev/null || die 'Existing volume uses different NFS settings. Choose a new volume name; existing volumes are never removed.'
else
    docker volume create --driver local --opt type=nfs --opt "o=$options" --opt "device=:$export_path" "$volume" >/dev/null
fi
log "NFS v$nfs_version volume prepared ($server:$export_path). Testing NAS permissions and connectivity; database settings unchanged."
# Shared management lock is inherited; the existing switch handles verification,
# migration and rollback. Docker mounts NFS, not the web/API container.
bash "$ROOT/configure-storage.sh" --volume-name "$volume" "$mode"
