#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

kind= source= mode=
nfs_server= nfs_export= nfs_version=4 nolock=false
ext_host= ext_port=5432 ext_db= ext_user=

while (($#)); do
    case $1 in
        --nfs-server) nfs_server=${2:?}; shift 2;;
        --nfs-export) nfs_export=${2:?}; shift 2;;
        --nfs-version) nfs_version=${2:?}; shift 2;;
        --nolock) nolock=true; shift;;
        --host-path|--volume-name)
            [[ -z $kind ]] || die 'Choose one database storage destination.'
            if [[ $1 == --host-path ]]; then kind=bind; else kind=volume; fi
            source=${2:?}; shift 2;;
        --external-host) ext_host=${2:?}; shift 2;;
        --port) ext_port=${2:?}; shift 2;;
        --db) ext_db=${2:?}; shift 2;;
        --user) ext_user=${2:?}; shift 2;;
        --check-only|--migrate|--apply) [[ -z $mode ]] || die 'Choose one mode.'; mode=$1; shift;;
        --env-file) ENV_FILE=$(realpath -e -- "${2:?}"); shift 2;;
        *) die "Unknown option: $1";;
    esac
done

[[ -n $mode ]] || die 'Specify --check-only, --migrate, or --apply.'

if [[ -n $ext_host ]]; then
    [[ -z $kind && -z $nfs_server ]] || die 'Choose either external PostgreSQL or bundled PostgreSQL storage.'
    [[ $mode == --check-only || $mode == --apply ]] || die 'Use --check-only or --apply with --external-host.'
    [[ $ext_host =~ ^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$ && $ext_host != postgres ]] || die 'Provide a valid external PostgreSQL hostname or IP (not postgres).'
    [[ $ext_port =~ ^[0-9]+$ && $ext_port -ge 1 && $ext_port -le 65535 ]] || die 'Invalid PostgreSQL port.'
    [[ -n $ext_db && -n $ext_user ]] || die 'Provide --db and --user for external PostgreSQL.'
    guard
    pg_pass=${PGPASSWORD:-}
    if [[ -z $pg_pass ]]; then
        read -r -s -p "PostgreSQL password for $ext_user@$ext_host: " pg_pass
        printf '\n' >&2
    fi
    [[ -n $pg_pass && $pg_pass != *$'\n'* && $pg_pass != *$'\r'* ]] || die 'Database password is required.'
    model=$(compose --profile '*' config --format json)
    pg_image=$(jq -er '.services.postgres.image // "intelligent-vms-postgres:18"' <<< "$model")
    log "Checking external PostgreSQL connectivity ($ext_host:$ext_port/$ext_db)..."
    docker run --rm --pull never --memory 128m --pids-limit 32 -e "PGPASSWORD=$pg_pass" "$pg_image" \
        psql -h "$ext_host" -p "$ext_port" -U "$ext_user" -d "$ext_db" -c 'SELECT version();' >/dev/null \
        || die 'Could not connect to the external PostgreSQL server. Verify host, port, pg_hba.conf, TLS/network, and credentials.'
    if [[ $mode == --check-only ]]; then
        log 'External PostgreSQL connection test passed. Active configuration unchanged.'
        exit 0
    fi
    backup=$(mktemp "$ROOT/.env.production.before-db.XXXXXX")
    cp -p -- "$ENV_FILE" "$backup"
    log "Previous environment backup: $backup"
    tmp=$(mktemp "$ROOT/.env-db.XXXXXX")
    cp -p -- "$ENV_FILE" "$tmp"
    set_kv() {
        local k=$1 v=$2
        v=${v//\'/\\\'}
        awk -v key="$k" 'index($0, key "=") != 1 {print}' "$tmp" > "$tmp.next"
        printf "%s='%s'\n" "$k" "$v" >> "$tmp.next"
        mv -- "$tmp.next" "$tmp"
    }
    set_kv POSTGRES_HOST "$ext_host"
    set_kv POSTGRES_PORT "$ext_port"
    set_kv POSTGRES_DB "$ext_db"
    set_kv POSTGRES_USER "$ext_user"
    set_kv POSTGRES_PASSWORD "$pg_pass"
    mv -- "$tmp" "$ENV_FILE"
    if ! compose config --quiet || ! compose up -d --no-build --pull never --wait --wait-timeout 180; then
        cp -p -- "$backup" "$ENV_FILE"
        compose up -d --no-build --pull never --wait --wait-timeout 180 || die 'Rollback failed; inspect logs.'
        die 'External PostgreSQL switch failed; restored previous configuration.'
    fi
    log "Switched to external PostgreSQL at $ext_host:$ext_port/$ext_db."
    exit 0
fi

# Bundled PostgreSQL storage on Linux folder / NFS share / Docker volume.
[[ $(env_value POSTGRES_HOST "$ENV_FILE" || true) == postgres ]] || die 'DB storage migration applies to bundled PostgreSQL (POSTGRES_HOST=postgres).'
[[ $mode == --check-only || $mode == --migrate ]] || die 'Use --check-only or --migrate for PostgreSQL storage.'

if [[ -n $nfs_server || -n $nfs_export ]]; then
    [[ $nfs_version == 3 || $nfs_version == 4 || $nfs_version == 4.0 || $nfs_version == 4.1 ]] || die 'NFS version must be 3, 4, 4.0 or 4.1.'
    source=${source:-vms-nfs-postgres}
    kind=volume
    [[ $nfs_server =~ ^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$ && $nfs_export == /* && $nfs_export != *[,$'\r\n\t '\'\"\$\`]* && $source =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$ ]] || die 'Supply valid --nfs-server, --nfs-export, and --volume-name.'
    options="addr=$nfs_server,nfsvers=$nfs_version,rw,hard,timeo=600,retrans=2"
    if $nolock; then options+=,nolock; fi
    if docker volume inspect "$source" >/dev/null 2>&1; then
        details=$(docker volume inspect "$source")
        jq -e --arg device ":$nfs_export" --arg opts "$options" '.[0].Driver == "local" and .[0].Options.type == "nfs" and .[0].Options.device == $device and .[0].Options.o == $opts' <<< "$details" >/dev/null || die 'Existing DB volume uses different NFS settings. Choose a new volume name.'
    else
        docker volume create --driver local --opt type=nfs --opt "o=$options" --opt "device=:$nfs_export" "$source" >/dev/null
    fi
    log "Prepared NFS v$nfs_version volume $source ($nfs_server:$nfs_export) for PostgreSQL."
fi

[[ -n $kind && -n $source && $source != *[,$'\r\n'\"]* ]] || die 'Specify --nfs-server/--nfs-export, --host-path PATH, or --volume-name NAME.'
if [[ $kind == bind ]]; then
    [[ $source == /* && -d $source ]] || die 'Mount the disk/NAS first; use an existing absolute directory.'
    source=$(realpath -e -- "$source")
    [[ ! -L $source ]] || die 'Database destination directory must not be a symlink.'
else
    [[ $source =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$ ]] || die 'Invalid volume name.'
    docker volume inspect "$source" >/dev/null
fi

guard
model=$(compose --profile '*' config --format json)
pg_image=$(jq -er '.services.postgres.image // "intelligent-vms-postgres:18"' <<< "$model")
mount="type=$kind,source=$source,target=/var/lib/postgresql"
[[ $kind != volume ]] || mount+=,volume-nocopy

probe_db_dest() {
    docker run --rm --pull never --network none --memory 128m --pids-limit 32 --user postgres --mount "$mount" --entrypoint sh "$pg_image" -ec '
    probe=$(mktemp /var/lib/postgresql/.vms-pg-check.XXXXXX)
    trap '\''unlink "$probe"'\'' EXIT
    printf vms-db-check > "$probe"
    test "$(cat "$probe")" = vms-db-check
    df -h /var/lib/postgresql
    '
}

if ! probe_db_dest; then
    docker run --rm --pull never --network none --memory 128m --pids-limit 32 --user 0:0 --mount "$mount" --entrypoint sh "$pg_image" -ec '
    chown postgres:postgres /var/lib/postgresql
    chmod 700 /var/lib/postgresql
    ' || die 'Database destination unavailable. For NFS, grant UID/GID 70 (postgres) write access (or enable no_root_squash for initial setup).'
    probe_db_dest || die 'PostgreSQL UID 70 cannot write to the destination. Check NAS export permissions.'
fi

if [[ $mode == --check-only ]]; then
    log 'PostgreSQL destination write/read probe passed. Active database storage unchanged.'
    exit 0
fi

old_kind=$(jq -er '.services.postgres.volumes[] | select(.target == "/var/lib/postgresql") | .type' <<< "$model")
old_source=$(jq -er '. as $m | .services.postgres.volumes[] | select(.target == "/var/lib/postgresql") | if .type == "volume" then ($m.volumes[.source].name // .source) else .source end' <<< "$model")
[[ $old_kind != "$kind" || $old_source != "$source" ]] || die 'This destination is already the active PostgreSQL storage.'

running=$(compose ps --status running --services)
old_mount="type=$old_kind,source=$old_source,target=/from,readonly"
[[ $old_kind != volume ]] || old_mount+=,volume-nocopy
new_mount="type=$kind,source=$source,target=/to"
[[ $kind != volume ]] || new_mount+=,volume-nocopy

if [[ -n $running ]]; then
    log 'Stopping VMS services cleanly before copying PostgreSQL data...'
    compose stop --timeout 60
fi

log 'Copying PostgreSQL data directory to the new storage (preserving ownership); original data is retained...'
if ! docker run --rm --pull never --network none --memory 512m --pids-limit 32 --user 0:0 \
    --mount "$old_mount" --mount "$new_mount" --entrypoint sh "$pg_image" -ec '
    if [ -n "$(ls -A /to 2>/dev/null)" ]; then
        echo "Destination is not empty; refusing to overwrite." >&2
        exit 1
    fi
    tar -C /from -cf - . | tar -C /to -xpf - --numeric-owner
    '; then
    [[ -z $running ]] || compose up -d --no-build --pull never --wait --wait-timeout 180 || true
    die 'PostgreSQL copy failed or destination was non-empty; original database retained.'
fi

temp=$(mktemp "$ROOT/.db-storage.XXXXXX.json")
jq -n --arg kind "$kind" --arg source "$source" '{kind:$kind,source:$source}' > "$temp"
had_prev=false backup=
if [[ -f $ROOT/db-storage.local.json ]]; then
    had_prev=true
    backup=$(mktemp "$ROOT/db-storage.local.json.before-switch.XXXXXX")
    cp -p -- "$ROOT/db-storage.local.json" "$backup"
fi
mv -- "$temp" "$ROOT/db-storage.local.json"

if ! compose config --quiet || ! compose up -d --no-build --pull never --wait --wait-timeout 180; then
    if $had_prev; then cp -p -- "$backup" "$ROOT/db-storage.local.json"; else unlink -- "$ROOT/db-storage.local.json" || true; fi
    compose up -d --no-build --pull never --wait --wait-timeout 180 || die 'PostgreSQL rollback failed; original data is intact.'
    die 'PostgreSQL failed to start on new storage; restored previous database storage.'
fi

log "PostgreSQL storage switched to $source. Original database files were retained as backup."
