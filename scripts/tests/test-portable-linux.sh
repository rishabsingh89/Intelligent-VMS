#!/usr/bin/env bash
set -Eeuo pipefail
for file in /source/deployment/portable/*.sh; do bash -n "$file"; done
shellcheck -S error /source/deployment/portable/*.sh
work=$(mktemp -d)
cp /source/deployment/portable/*.sh "$work/"
mkdir "$work/bin"
export PATH="$work/bin:$PATH" CALLS="$work/calls"
cat > "$work/bin/docker" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CALLS"
case "$*" in
  'info --format {{.OSType}}') echo linux;;
  'info --format {{.Architecture}}') echo x86_64;;
  'compose version') echo 'Docker Compose version v2.40.0';;
  *'config --format json') echo '{"services":{"recording-api":{"volumes":[{"target":"/app/storage"}]}},"name":"intelligent-vms"}';;
  *'config --quiet') exit 0;;
  *'stop --timeout 60') exit 0;;
  *'up -d --no-build --pull never --wait --wait-timeout 180') exit 0;;
  *'ps --all'|*'ps -q'|*' ps') exit 0;;
  *) echo "Unexpected Docker invocation: $*" >&2; exit 90;;
esac
MOCK
chmod +x "$work/bin/docker"
cd "$work"
mkdir tls
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -keyout tls/privkey.pem -out tls/fullchain.pem -subj /CN=localhost >/dev/null 2>&1
printf 'admin\nvery-strong-$pass\n192.168.1.0/24\n' | bash configure.sh --bundled-db --tls-directory "$work/tls" --public-host localhost
test "$(stat -c %a .env.production)" = 600
grep -Fq 'VMS_OPERATOR_PASSWORD='\''very-strong-$pass'\' .env.production
before=$(sha256sum .env.production)
if bash configure.sh --bundled-db </dev/null; then exit 1; fi
test "$before" = "$(sha256sum .env.production)"
bash start.sh
bash stop.sh
bash status.sh
printf 'tampered archive' > images.tar
printf '%064d  images.tar\n' 0 > SHA256SUMS
if bash import-images.sh; then exit 1; fi
! grep -q 'load --input' "$CALLS"
printf '[]\n' > images.json
mkdir backup
printf '[]\n' > backup/backup-manifest.json
if bash restore.sh --source "$work/backup"; then exit 1; fi
printf '{"kind":"bind","source":"/mnt/disk$one"}\n' > storage.local.json
bash status.sh
jq -e '.services["recording-api"].volumes[0].source == "/mnt/disk$$one" and .services["recording-api"].volumes[0].bind.create_host_path == false' compose.storage.local.json
printf '{"kind":"volume","source":"existing-recordings"}\n' > storage.local.json
bash status.sh
jq -e '.volumes.vms_external_recordings.external == true and .services["recording-api"].volumes[0].volume.nocopy == true' compose.storage.local.json
! grep -Eq 'down|volume rm|system prune|--build|--pull always' "$CALLS"
echo 'PASS: Ubuntu Bash syntax, ShellCheck errors, config privacy/preservation, offline start/stop, checksum rejection, incomplete manifest rejection, bind/volume overlays.'
