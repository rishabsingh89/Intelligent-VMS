#!/usr/bin/env bash
# Host-aware ceilings, not reservations: leave headroom for OS/database/media.
capacity_plan() {
    local cores=${1:-$(getconf _NPROCESSORS_ONLN)}
    local memory_kib=${2:-$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)}
    [[ $cores =~ ^[0-9]+$ && $memory_kib =~ ^[0-9]+$ && $cores -gt 0 && $memory_kib -ge 2097152 ]] || die 'Cannot determine sufficient host CPU/RAM for automatic capacity planning.'
    CAPACITY_API_CPUS=$((cores / 10))
    ((CAPACITY_API_CPUS >= 1)) || CAPACITY_API_CPUS=1
    ((CAPACITY_API_CPUS <= 4)) || CAPACITY_API_CPUS=4
    CAPACITY_RECORDER_CPUS=$((cores * 7 / 10))
    ((CAPACITY_RECORDER_CPUS >= 1)) || CAPACITY_RECORDER_CPUS=1
    CAPACITY_API_MEMORY=$((memory_kib / 1024 / 16))
    ((CAPACITY_API_MEMORY >= 512)) || CAPACITY_API_MEMORY=512
    ((CAPACITY_API_MEMORY <= 2048)) || CAPACITY_API_MEMORY=2048
    CAPACITY_RECORDER_MEMORY=$((memory_kib / 1024 * 3 / 8))
    CAPACITY_API_MEMORY+=m
    CAPACITY_RECORDER_MEMORY+=m
    log "Host capacity: $cores logical CPUs; $((memory_kib / 1024)) MiB RAM. API ceiling $CAPACITY_API_CPUS CPU/$CAPACITY_API_MEMORY; recorder ceiling $CAPACITY_RECORDER_CPUS CPU/$CAPACITY_RECORDER_MEMORY."
}

# Migrate missing/known legacy defaults only. Retain explicit custom settings,
# all secrets, and unrelated configuration exactly; the caller commits/rolls back.
capacity_migrate_config() {
    local input=$1 output=$2 entry key legacy replacement value count
    cp -p -- "$input" "$output"
    for entry in "VMS_MAX_RECORDERS:16:0" "VMS_MAX_ADMITTED_CAMERAS:16:0" \
        "VMS_API_CPUS:2:$CAPACITY_API_CPUS" "VMS_RECORDER_CPUS:4:$CAPACITY_RECORDER_CPUS" \
        "VMS_API_MEMORY:768m:$CAPACITY_API_MEMORY" "VMS_RECORDER_MEMORY:2g:$CAPACITY_RECORDER_MEMORY"; do
        IFS=: read -r key legacy replacement <<< "$entry"
        count=$(grep -c "^$key=" "$output" || true)
        [[ $count -le 1 ]] || die "Duplicate configuration key: $key"
        value=$(env_value "$key" "$output" || true)
        if [[ -z $value || $value == "$legacy" ]]; then
            awk -v key="$key" 'index($0,key "=") != 1 {print}' "$output" > "$output.next"
            printf '%s=%s\n' "$key" "$replacement" >> "$output.next"
            cat -- "$output.next" > "$output"
            unlink -- "$output.next"
            log "Capacity default: $key=$replacement"
        else
            log "Preserved custom capacity: $key=$value"
        fi
    done
}
