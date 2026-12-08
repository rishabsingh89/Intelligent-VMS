#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
guard
compose config --quiet
compose up -d --no-build --pull never --wait --wait-timeout 180
compose ps
log "Started: https://$(env_value VMS_PUBLIC_HOST "$ENV_FILE"):$(env_value VMS_HTTPS_PORT "$ENV_FILE")/"
