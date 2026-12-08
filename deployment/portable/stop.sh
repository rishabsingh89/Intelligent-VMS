#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
compose stop --timeout 60
log 'Containers stopped. Database and recordings preserved.'
