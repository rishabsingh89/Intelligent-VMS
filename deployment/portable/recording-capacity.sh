#!/usr/bin/env bash
# Called after host CPU/RAM migration, on its private candidate environment.
recording_config() {
    local output=$1 key value count
    key=VMS_RECORDER_PIDS
    count=$(grep -c "^$key=" "$output" || true)
    [[ $count -le 1 ]] || die "Duplicate configuration key: $key"
    value=$(env_value "$key" "$output" || true)
    if [[ -z $value || $value == 256 || $value == 2048 ]]; then
        awk -v key="$key" 'index($0,key "=") != 1 {print}' "$output" > "$output.next"
        printf '%s\n' 'VMS_RECORDER_PIDS=4096' >> "$output.next"
        cat "$output.next" > "$output"; unlink "$output.next"
        log 'Recorder process/thread budget: 4096 (legacy task ceiling removed).'
    else log "Preserved custom recorder task budget: $value"; fi
    key=RECORDING_SEGMENT_SECONDS
    count=$(grep -c "^$key=" "$output" || true)
    [[ $count -le 1 ]] || die "Duplicate configuration key: $key"
    awk -v key="$key" 'index($0,key "=") != 1 {print}' "$output" > "$output.next"
    printf '%s\n' 'RECORDING_SEGMENT_SECONDS=1800' >> "$output.next"
    cat "$output.next" > "$output"; unlink "$output.next"
    log 'Recording clip target: 1800 seconds (30 minutes). Interruptions retain clearly labelled partial footage.'
}
