#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
guard
verify_files
jq -e 'type == "array" and length > 0 and all(.[]; (.tag | type == "string" and test("^[a-zA-Z0-9./:_-]+$")) and (.id | test("^sha256:[a-f0-9]{64}$")) and .platform == "linux/amd64")' images.json >/dev/null
[[ $(docker info --format '{{.Architecture}}') =~ ^(x86_64|amd64)$ ]] || die 'Bundled images require amd64.'
existing=$(docker image ls --format '{{.Repository}}:{{.Tag}}')
while IFS=$'\t' read -r tag id; do
    if grep -Fxq -- "$tag" <<< "$existing"; then
        [[ $(docker image inspect "$tag" --format '{{.Id}}') == "$id" ]] || die "Existing image tag preserved: $tag"
    fi
done < <(jq -r '.[] | [.tag,.id] | @tsv' images.json)
docker load --input images.tar
while IFS=$'\t' read -r tag id; do
    [[ $(docker image inspect "$tag" --format '{{.Id}}') == "$id" ]] || die "Imported image identity mismatch: $tag"
done < <(jq -r '.[] | [.tag,.id] | @tsv' images.json)
log 'Bundled image identities verified; no rebuild required.'
