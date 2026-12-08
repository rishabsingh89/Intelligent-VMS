#!/usr/bin/env bash
# Sourced by common.sh. JSON is generated with jq, never shell evaluation.
storage_overlay() {
    local configuration=$1 output=$2 model db_config db_overlay
    jq -e '(.kind == "bind" or .kind == "volume") and (.source | type == "string" and length > 0)' "$configuration" >/dev/null
    model=$(docker "${BASE[@]}" --profile '*' config --format json)
    db_config="$(dirname -- "$configuration")/db-storage.local.json"
    if [[ -f $db_config ]]; then
        jq -e '(.kind == "bind" or .kind == "volume") and (.source | type == "string" and length > 0)' "$db_config" >/dev/null
        db_overlay=$(jq --slurpfile c "$configuration" --slurpfile d "$db_config" '
          $c[0] as $c | ($c.source | gsub("\\$"; "$$")) as $s |
          $d[0] as $d | ($d.source | gsub("\\$"; "$$")) as $ds |
          (.services | has("postgres")) as $has_pg |
          {services: (
            (.services | with_entries(select(any(.value.volumes[]?; .target == "/app/storage"))) |
              map_values({volumes: [({type:$c.kind,source:$s,target:"/app/storage"} +
                if $c.kind == "bind" then {bind:{create_host_path:false}}
                else {source:"vms_external_recordings",volume:{nocopy:true}} end)],
                environment:{VMS_STORAGE_KIND:$c.kind,VMS_STORAGE_LABEL:$s}}))
            + (if $has_pg then {postgres: {volumes: [({type:$d.kind,source:$ds,target:"/var/lib/postgresql"} +
                if $d.kind == "bind" then {bind:{create_host_path:false}}
                else {source:"vms_external_postgres",volume:{nocopy:true}} end)]}} else {} end)
          )} |
          if (.services | length) == 0 then error("No storage mounts") else . end |
          (if $c.kind == "volume" then {vms_external_recordings:{external:true,name:$s}} else {} end) as $rv |
          (if $has_pg and $d.kind == "volume" then {vms_external_postgres:{external:true,name:$ds}} else {} end) as $dv |
          if (($rv + $dv) | length) > 0 then . + {volumes: ($rv + $dv)} else . end
        ' <<< "$model")
        printf '%s\n' "$db_overlay" > "$output"
        return 0
    fi
    jq --slurpfile c "$configuration" '
      $c[0] as $c | ($c.source | gsub("\\$"; "$$")) as $s |
      {services: (.services | with_entries(select(any(.value.volumes[]?; .target == "/app/storage"))) |
        map_values({volumes: [({type:$c.kind,source:$s,target:"/app/storage"} +
          if $c.kind == "bind" then {bind:{create_host_path:false}}
          else {source:"vms_external_recordings",volume:{nocopy:true}} end)],
          environment:{VMS_STORAGE_KIND:$c.kind,VMS_STORAGE_LABEL:$s}}))} |
      if (.services | length) == 0 then error("No storage mounts") else . end |
      if $c.kind == "volume" then . + {volumes:{vms_external_recordings:{external:true,name:$s}}} else . end
    ' <<< "$model" > "$output"
}
