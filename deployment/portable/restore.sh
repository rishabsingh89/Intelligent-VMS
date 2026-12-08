#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
[[ $# == 2 && $1 == --source ]] || die 'Usage: ./restore.sh --source /private/backup'
src=$(realpath -e -- "$2")
[[ ! -e $src/INCOMPLETE ]] || die 'Incomplete backup refused.'
guard
jq -e 'type == "array" and length == 3 and (map(.name)|sort) == ["database.dump","private.env","recordings.tar.gz"] and all(.[]; .sha256 | test("^[A-Fa-f0-9]{64}$"))' "$src/backup-manifest.json" >/dev/null
while IFS=$'\t' read -r name hash; do
    [[ ${hash,,} == "$(sha256sum -- "$src/$name" | cut -d ' ' -f1)" ]] || die "Backup checksum mismatch: $name"
done < <(jq -r '.[] | [.name,.sha256] | @tsv' "$src/backup-manifest.json")
[[ $(env_value POSTGRES_HOST "$ENV_FILE") == postgres ]] || die 'Restore supports bundled PostgreSQL only.'
[[ -z $(compose ps -aq) ]] || die 'Restore requires a freshly configured installation before its first start.'
read -r -p 'Type RESTORE to import private data into this fresh installation: ' answer
[[ $answer == RESTORE ]] || die 'Cancelled.'
secret=$(env_value VMS_SESSION_SECRET "$src/private.env")
[[ $secret =~ ^[a-fA-F0-9]{64}$ ]] || die 'Source encryption secret missing or unsupported.'
compose up -d --no-build --pull never --wait --wait-timeout 180 postgres
pg=$(compose ps -q postgres); one_container "$pg"
tables=$(printf "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema');\n" | docker exec -i "$pg" sh -ec 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1')
[[ $tables == 0 ]] || die 'Destination database is not empty. Restore refused.'
files=$(compose run --rm --no-deps --pull never --user 0 --entrypoint find recording-init /app/storage -mindepth 1 ! -type d -print -quit)
[[ -z $files ]] || die 'Destination recording storage is not empty.'
# Reject unsafe archive paths and links before any data import.
tar -tzf "$src/recordings.tar.gz" | awk '/^\// || /(^|\/)\.\.(\/|$)/ {bad=1} END {exit bad}'
tar -tvzf "$src/recordings.tar.gz" | awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" {bad=1} END {exit bad}'
cp -p -- "$ENV_FILE" "$ENV_FILE.before-restore.$(date +%s%N)"
temp=$(mktemp "$ROOT/.restore-env.XXXXXX")
awk -v secret="$secret" '/^VMS_SESSION_SECRET=/ {$0="VMS_SESSION_SECRET=" secret} {print}' "$ENV_FILE" > "$temp"
mv -- "$temp" "$ENV_FILE"
docker exec -i "$pg" sh -ec 'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --exit-on-error --single-transaction' < "$src/database.dump"
compose run --rm -T --no-deps --pull never --user 0 --entrypoint tar recording-init -xzf - --keep-old-files -C /app/storage < "$src/recordings.tar.gz"
log 'Restore complete. Original account passwords apply. Review camera addresses, then run ./start.sh. If a partial failure occurred, investigate; never wipe volumes.'
