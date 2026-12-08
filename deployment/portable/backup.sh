#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
dest= config="$ENV_FILE" external=false
while (($#)); do
    case $1 in
        --destination) dest=${2:?}; shift 2;;
        --source-environment) config=$(realpath -e -- "${2:?}"); external=true; shift 2;;
        *) die "Unknown option: $1";;
    esac
done
[[ -n $dest && ! -e $dest ]] || die 'Choose a new private backup directory with --destination.'
guard
project=$(env_value COMPOSE_PROJECT_NAME "$config")
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die 'Invalid source project.'
api=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=recording-api)
one_container "$api"
meta=$(docker inspect "$api")
image=$(jq -er '.[0].Config.Image' <<< "$meta")
mount=$(jq -er '.[0].Mounts | map(select(.Destination == "/app/storage")) | if length != 1 then error("Expected one storage mount") else .[0] end | if .Type == "volume" then "type=volume,source="+.Name+",target=/app/storage,readonly" elif .Type == "bind" then "type=bind,source="+.Source+",target=/app/storage,readonly" else error("Unsupported storage") end' <<< "$meta")
pg=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=postgres)
if [[ -z $pg ]]; then pg=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=validation-db); fi
one_container "$pg"
docker exec "$pg" pg_dump --version | grep -Eq 'PostgreSQL\) 18\.' || die 'Backup requires source PostgreSQL 18.'
mkdir -m 700 -- "$dest"
dest=$(realpath -e -- "$dest")
printf 'Backup incomplete; do not restore.\n' > "$dest/INCOMPLETE"
log 'Stopping application writers. Services remain stopped after backup.'
ids=$(docker ps -q --filter "label=com.docker.compose.project=$project")
while read -r id; do
    [[ -n $id ]] || continue
    service=$(docker inspect "$id" --format '{{index .Config.Labels "com.docker.compose.service"}}')
    case $service in postgres|validation-db|redis|mediamtx|synthetic-source) ;; *) docker stop --time 60 "$id";; esac
done <<< "$ids"
docker exec "$pg" sh -ec 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dest/database.dump"
docker run --rm --pull never --network none --memory 256m --user 0 --mount "$mount" --entrypoint tar "$image" -czf - -C /app/storage . > "$dest/recordings.tar.gz"
cp -- "$config" "$dest/private.env"
if [[ -f storage.local.json ]]; then cp -- storage.local.json "$dest/storage.local.json.reference"; fi
entries=()
for name in database.dump recordings.tar.gz private.env; do
    hash=$(sha256sum -- "$dest/$name" | cut -d ' ' -f1)
    entries+=("$(jq -n --arg name "$name" --arg sha256 "$hash" '{name:$name,sha256:$sha256}')")
done
printf '%s\n' "${entries[@]}" | jq -s . > "$dest/backup-manifest.json"
unlink -- "$dest/INCOMPLETE"
log 'Private unencrypted backup complete. Protect transfer media. TLS keys are not included. Restart the source explicitly.'
