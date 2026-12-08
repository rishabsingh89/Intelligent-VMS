#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
source "$ROOT/capacity-plan.sh"
tls= bundled=false bind=127.0.0.1 host=
while (($#)); do
    case $1 in
        --tls-directory) tls=${2:?}; shift 2;;
        --bundled-db) bundled=true; shift;;
        --bind-address) bind=${2:?}; shift 2;;
        --public-host) host=${2:?}; shift 2;;
        *) die "Unknown option: $1";;
    esac
done
[[ ! -e $ENV_FILE && ! -L $ENV_FILE ]] || die 'Existing configuration preserved. Use start.sh.'
[[ -n $tls ]] || read -r -p 'Directory containing fullchain.pem and privkey.pem: ' tls
tls=$(realpath -e -- "$tls")
[[ -f $tls/fullchain.pem && -f $tls/privkey.pem ]] || die 'TLS files missing.'
openssl x509 -in "$tls/fullchain.pem" -noout -checkend 0 >/dev/null
[[ $(openssl x509 -in "$tls/fullchain.pem" -pubkey -noout) == "$(openssl pkey -in "$tls/privkey.pem" -pubout)" ]] || die 'TLS certificate/key mismatch.'
secret() { openssl rand -hex 32; }
private_read() { read -r -s -p "$2: " "$1"; printf '\n' >&2; }
if $bundled; then pg_host=postgres; pg_db=intelligent_vms; pg_user=vms_admin; pg_pass=$(secret)
else
    read -r -p 'Existing PostgreSQL host reachable from Docker: ' pg_host
    read -r -p 'Existing database name: ' pg_db
    read -r -p 'Dedicated database user: ' pg_user
    private_read pg_pass 'Database password'
fi
read -r -p 'Initial administrator username: ' admin
private_read password 'Initial administrator password (12+ characters)'
[[ ${#password} -ge 12 ]] || die 'Administrator password must contain at least 12 characters.'
read -r -p 'Approved camera CIDRs, comma separated: ' networks
[[ -n $host ]] || read -r -p 'HTTPS hostname/IP covered by certificate: ' host
media=$(secret)
tmp=$(mktemp "$ROOT/.env-new.XXXXXX")
put() {
    local value=$2
    [[ -n $value && $value != *$'\n'* && $value != *$'\r'* ]] || die "Invalid field: $1"
    value=${value//\'/\\\'}
    printf "%s='%s'\n" "$1" "$value" >> "$tmp"
}
put COMPOSE_PROJECT_NAME intelligent-vms
put VMS_BUILD_VERSION 0.1.0-rc3
put POSTGRES_HOST "$pg_host"; put POSTGRES_PORT 5432
put POSTGRES_DB "$pg_db"; put POSTGRES_USER "$pg_user"; put POSTGRES_PASSWORD "$pg_pass"
put VMS_OPERATOR_USERNAME "$admin"; put VMS_OPERATOR_PASSWORD "$password"
put VMS_SESSION_SECRET "$(secret)"; put MEDIAMTX_API_PASSWORD "$(secret)"
put MEDIAMTX_MEDIA_PASSWORD "$media"; put VMS_MEDIA_AUTH "$(printf 'vms-media:%s' "$media" | base64 -w0)"
put VMS_CAMERA_NETWORKS "$networks"; put VMS_TLS_DIRECTORY "$tls"
put VMS_PUBLIC_HOST "$host"; put VMS_BIND_ADDRESS "$bind"; put VMS_HTTPS_PORT 8443
put RECORDING_SEGMENT_SECONDS 1800; put RECORDING_RETENTION_DAYS 30
capacity_plan
put VMS_MAX_RECORDERS 0; put VMS_MAX_ADMITTED_CAMERAS 0
put VMS_RECORDER_PIDS 4096
put VMS_API_CPUS "$CAPACITY_API_CPUS"; put VMS_RECORDER_CPUS "$CAPACITY_RECORDER_CPUS"
put VMS_API_MEMORY "$CAPACITY_API_MEMORY"; put VMS_RECORDER_MEMORY "$CAPACITY_RECORDER_MEMORY"
ENV_FILE=$tmp
compose config --quiet
ln -- "$tmp" "$ROOT/.env.production"
unlink -- "$tmp"
log 'Configuration created (mode 600). Preserve the session secret in private backups. Run ./start.sh.'
