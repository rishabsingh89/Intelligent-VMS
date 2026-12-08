#!/usr/bin/env bash
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
tls= self=false host=localhost bind=127.0.0.1
while (($#)); do
    case $1 in
        --tls-directory) tls=${2:?}; shift 2;;
        --self-signed) self=true; shift;;
        --public-host) host=${2:?}; shift 2;;
        --bind-address) bind=${2:?}; shift 2;;
        *) die "Unknown option: $1";;
    esac
done
[[ ! -e .env.production && ! -L .env.production ]] || die 'Existing installation preserved. Use start.sh.'
if $self; then
    [[ -z $tls && $host =~ ^[a-zA-Z0-9.-]+$ ]] || die 'Invalid TLS options/hostname.'
    [[ ! -e tls ]] || die 'Existing TLS directory preserved.'
fi
guard
bash "$ROOT/import-images.sh"
if $self; then
    mkdir -m 700 tls
    san="DNS:$host,DNS:localhost,IP:127.0.0.1"
    [[ ! $host =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || san="IP:$host,DNS:localhost,IP:127.0.0.1"
    openssl req -x509 -nodes -newkey rsa:3072 -days 365 -keyout tls/privkey.pem -out tls/fullchain.pem -subj "/CN=$host" -addext "subjectAltName=$san"
    tls="$ROOT/tls"
    log 'Self-signed certificate generated. Browser trust warning expected.'
fi
args=(--bundled-db --public-host "$host" --bind-address "$bind")
[[ -z $tls ]] || args+=(--tls-directory "$tls")
bash "$ROOT/configure.sh" "${args[@]}"
log 'Installation configured; services have not been started. Run ./start.sh.'
