#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
compose ps --all
ids=$(compose ps -q)
if [[ -n $ids ]]; then readarray -t containers <<< "$ids"; docker stats --no-stream "${containers[@]}"; fi
