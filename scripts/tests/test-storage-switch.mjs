// Real Bash + jq + copy helper, with Docker lifecycle calls mocked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const jq = process.env.VMS_TEST_JQ || 'jq';
const python = process.env.VMS_TEST_PYTHON || 'python3';
const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-storage-switch-'));
let sequence = 0;
function fixture(prior = false, failure = '') {
  const root = path.join(tmp, `install-${++sequence}`);
  fs.mkdirSync(path.join(root, 'old-drive/recordings/rtsp/camera/session'), { recursive: true });
  fs.mkdirSync(path.join(root, 'new-drive'), { recursive: true });
  fs.writeFileSync(path.join(root, 'old-drive/recordings/rtsp/camera/session/segment-0001.mp4'), 'original footage');
  fs.writeFileSync(path.join(root, '.env.production'), 'POSTGRES_HOST=postgres\n');
  fs.writeFileSync(path.join(root, 'compose.production.yml'), 'unchanged compose');
  for (const file of ['configure-storage.sh', 'storage-switch.sh', 'storage-migrate.py', 'storage-common.sh']) fs.copyFileSync('deployment/portable/' + file, path.join(root, file));
  if (failure) fs.writeFileSync(path.join(root, failure), '');
  fs.writeFileSync(path.join(root, 'common.sh'), `
set -Eeuo pipefail
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
ENV_FILE="$ROOT/.env.production"
log() { echo "$*"; }
die() { echo "$*" >&2; exit 1; }
guard() { :; }
jq() { ${quote(jq)} ${process.platform === 'win32' ? '-b ' : ''}"$@"; }
base_args() { BASE=(compose --env-file "$ENV_FILE" -f "$ROOT/compose.production.yml"); }
source "$ROOT/storage-common.sh"
compose() {
  base_args
  if [[ -f "$ROOT/storage.local.json" ]]; then
    storage_overlay "$ROOT/storage.local.json" "$ROOT/compose.storage.local.json"
    BASE+=(-f "$ROOT/compose.storage.local.json")
  fi
  docker "\${BASE[@]}" "$@"
}
docker() {
  printf '%s\\n' "$*" >> "$ROOT/calls"
  if [[ $* == *'config --format json'* ]]; then
    if [[ $* == *compose.storage.local.json* ]]; then
      jq --slurpfile c "$ROOT/storage.local.json" '.services["recording-api"].volumes[0] = {type:$c[0].kind,source:$c[0].source,target:"/app/storage"}' "$ROOT/model.json"
    else cat "$ROOT/model.json"; fi
  elif [[ $* == *'config --quiet'* ]]; then [[ ! -f "$ROOT/config-fail" ]]
  elif [[ $* == *'ps --status running --services'* ]]; then printf 'recording-api\\nrtsp-recorder\\nstorage-retention\\nnginx\\npostgres\\n'
  elif [[ $* == *'stop --timeout'* ]]; then :
  elif [[ $* == *'up -d'* ]]; then
    if [[ -f "$ROOT/start-fail" ]]; then unlink "$ROOT/start-fail"; return 1; fi
  elif [[ $1 == volume ]]; then :
  elif [[ $1 == run ]]; then
    if [[ $* == *'--entrypoint python'* ]]; then
      [[ ! -f "$ROOT/copy-fail" ]] || return 1
      old="$ROOT/old-drive"; new="$ROOT/new-drive"
      ${process.platform === 'win32' ? 'old=$(cygpath -w "$old"); new=$(cygpath -w "$new")' : ':'}
      ${quote(python)} "$ROOT/storage-migrate.py" --source "$old" --destination "$new"
    else [[ ! -f "$ROOT/probe-fail" ]]; fi
  else echo "Unexpected Docker call: $*" >&2; return 90; fi
}
old_path="$ROOT/old-drive"
jq -n --arg old "$old_path" '{name:"test-vms",volumes:{recording_data:{name:"old-volume"}},services:{
  "recording-api":{image:"intelligent-vms-api:server-r11",environment:{MIN_FREE_BYTES:"0"},volumes:[{type:"volume",source:"recording_data",target:"/app/storage"}]},
  "rtsp-recorder":{volumes:[{target:"/app/storage"}]},"storage-retention":{volumes:[{target:"/app/storage"}]}}}' > "$ROOT/model.json"
${prior ? '[[ -f "$ROOT/storage.local.json" ]] || jq -n --arg source "$old_path" \'{kind:"bind",source:$source}\' > "$ROOT/storage.local.json"' : ':'}
`);
  return root;
}
function run(root, mode = '--migrate', volume = false) {
  const dest = path.join(root, 'new-drive').replaceAll('\\', '/');
  // Convert the host folder to the absolute POSIX form required by Linux Bash.
  const args = volume ? ['--volume-name', 'new-volume', mode] : ['--host-path', dest, mode];
  return spawnSync(bash, ['-c', 'root=$1; dest=$2; mode=$3; cd "$root"; if [[ $dest == volume ]]; then bash ./configure-storage.sh --volume-name new-volume "$mode"; else dest=$(cd "$dest" && pwd); bash ./configure-storage.sh --host-path "$dest" "$mode"; fi',
    'test', root.replaceAll('\\', '/'), volume ? 'volume' : dest, mode], { encoding: 'utf8' });
}
for (const prior of [false, true]) {
  const root = fixture(prior);
  const result = run(root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'new-drive/recordings/rtsp/camera/session/segment-0001.mp4'), 'utf8'), 'original footage');
  assert.equal(fs.readFileSync(path.join(root, 'old-drive/recordings/rtsp/camera/session/segment-0001.mp4'), 'utf8'), 'original footage');
  const calls = fs.readFileSync(path.join(root, 'calls'), 'utf8');
  assert.match(calls, /target=\/from,readonly/);
  assert.match(calls, /stop --timeout 60 recording-api rtsp-recorder storage-retention/);
  assert.doesNotMatch(calls, /(?:stop --timeout|up -d)[^\n]*(?:nginx|postgres)/);
  if (prior) assert.match(calls, /type=bind,source=[^\n]*old-drive,target=\/from,readonly/);
}
const volumeRoot = fixture();
const volumeResult = run(volumeRoot, '--migrate', true);
assert.equal(volumeResult.status, 0, volumeResult.stdout + volumeResult.stderr);
assert.equal(JSON.parse(fs.readFileSync(path.join(volumeRoot, 'storage.local.json'))).source, 'new-volume');
for (const failure of ['copy-fail', 'start-fail', 'config-fail', 'probe-fail']) {
  const root = fixture(true, failure);
  const result = run(root);
  assert.notEqual(result.status, 0, failure);
  const selection = JSON.parse(fs.readFileSync(path.join(root, 'storage.local.json')));
  assert(selection.source.endsWith('/old-drive'), failure);
  assert.equal(fs.readFileSync(path.join(root, 'old-drive/recordings/rtsp/camera/session/segment-0001.mp4'), 'utf8'), 'original footage');
  if (failure === 'copy-fail' || failure === 'start-fail') assert.match(result.stdout, /restoring previously running services/);
}
const checkRoot = fixture();
assert.equal(run(checkRoot, '--check-only').status, 0);
assert(!fs.existsSync(path.join(checkRoot, 'storage.local.json')));
console.log('PASS: actual jq overlays, existing/default source resolution, bind/volume migration, source retention, paused services, check-only and copy/start/probe/config rollback');
