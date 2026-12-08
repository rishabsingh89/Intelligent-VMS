import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const source = fs.readFileSync('deployment/portable/apply-recording-update.sh', 'utf8');
assert.equal(spawnSync(bash, ['-n'], { input: source, encoding: 'utf8' }).status, 0);
for (const sh of ['configure-nfs-storage.sh', 'configure-db-storage.sh', 'storage-common.sh', 'recording-capacity.sh']) {
  assert.equal(spawnSync(bash, ['-n'], { input: fs.readFileSync('deployment/portable/' + sh, 'utf8'), encoding: 'utf8' }).status, 0, sh);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-recording-r16-'));
const pkg = path.join(tmp, 'package');
fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
const r15Baseline = JSON.parse(fs.readFileSync('releases/vms-camera-storage-update-20261207-r15/BASELINE.json', 'utf8'));
const baseline = {
  image: 'intelligent-vms-api:server-r11',
  files: {
    'backend/app/main.py': { ...r15Baseline.files['backend/app/main.py'], storage: r15Baseline.files['backend/app/main.py'].after },
    'backend/app/services/resource_guard.py': { ...r15Baseline.files['backend/app/services/resource_guard.py'], storage: r15Baseline.files['backend/app/services/resource_guard.py'].after },
  },
};
const mainHash = baseline.files['backend/app/main.py'].before;
const guardHash = baseline.files['backend/app/services/resource_guard.py'].before;
fs.writeFileSync(path.join(pkg, 'apply.sh'), source);
for (const file of ['capacity-plan.sh', 'recording-capacity.sh', 'configure-storage.sh', 'configure-nfs-storage.sh', 'configure-db-storage.sh', 'storage-common.sh', 'storage-switch.sh', 'storage-migrate.py', 'diagnose-recording.sh'])
  fs.copyFileSync('deployment/portable/' + file, path.join(pkg, file));
fs.writeFileSync(path.join(pkg, 'BASELINE.json'), JSON.stringify(baseline));
fs.writeFileSync(path.join(pkg, 'dist/index.html'), 'synthetic UI');
for (const file of ['main.py', 'resource_guard.py', 'rtsp.py', 'recordings.py', 'storage.py', 'rtsp_recorder.py', 'retention.py'])
  fs.writeFileSync(path.join(pkg, file), '# synthetic ' + file);
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const pkgFiles = ['apply.sh', 'capacity-plan.sh', 'recording-capacity.sh', 'configure-storage.sh', 'configure-nfs-storage.sh', 'configure-db-storage.sh', 'storage-common.sh', 'storage-switch.sh', 'storage-migrate.py', 'diagnose-recording.sh', 'BASELINE.json', 'main.py', 'resource_guard.py', 'rtsp.py', 'recordings.py', 'storage.py', 'rtsp_recorder.py', 'retention.py', 'dist/index.html'];
fs.writeFileSync(path.join(pkg, 'SHA256SUMS'), pkgFiles.map(file => `${digest(path.join(pkg, file))}  ${file}`).join('\n') + '\n');
const base = fs.readFileSync('compose.production.yml', 'utf8').replaceAll('\r\n', '\n').replaceAll('intelligent-vms-api:0.1.0', 'intelligent-vms-api:server-r11');
const prefix = './update-camera-recording-20261207-r16/';
const apiMount = `, '${prefix}resource_guard.py:/app/backend/app/services/resource_guard.py:ro', '${prefix}main.py:/app/backend/app/main.py:ro', '${prefix}rtsp.py:/app/backend/app/services/rtsp.py:ro', '${prefix}recordings.py:/app/backend/app/services/recordings.py:ro', '${prefix}storage.py:/app/backend/app/services/storage.py:ro', '${prefix}dist:/app/frontend/dist:ro'`;
const recMount = `, '${prefix}resource_guard.py:/app/backend/app/services/resource_guard.py:ro', '${prefix}rtsp.py:/app/backend/app/services/rtsp.py:ro', '${prefix}recordings.py:/app/backend/app/services/recordings.py:ro', '${prefix}rtsp_recorder.py:/app/services/recording_engine/rtsp_recorder.py:ro'`;
const retMount = `, '${prefix}retention.py:/app/services/recording_engine/retention.py:ro'`;
const webMount = `, '${prefix}dist:/usr/share/nginx/html:ro'`;
const common = `
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
guard() { :; }
log() { echo "$*"; }
die() { echo "$*" >&2; exit 1; }
one_container() { [[ $1 =~ ^[a-f0-9]{12}$ ]]; }
base_args() { BASE=(compose --env-file "$ROOT/.env.production" -f "$ROOT/compose.production.yml" -f "$ROOT/compose.bundled-db.yml"); }
storage_overlay() { echo storage-overlay-retained; }
getconf() { echo 46; }
awk() { if [[ \${!#} == /proc/meminfo ]]; then echo 67108864; else command awk "$@"; fi; }
env_value() { command awk -F= -v key="$1" '$1 == key {gsub(/[\\047\\042\\r]/,"",$2); print $2}' "$2"; }
jq() {
  if [[ $5 == *storage* ]]; then
    if [[ $4 == backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].storage}'; else echo '${baseline.files['backend/app/services/resource_guard.py'].storage}'; fi
  elif [[ $5 == *capacity* ]]; then
    if [[ $4 == backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].capacity}'; else echo '${baseline.files['backend/app/services/resource_guard.py'].capacity}'; fi
  elif [[ $5 == *previous* ]]; then
    if [[ $4 == backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].previous}'; else echo '${baseline.files['backend/app/services/resource_guard.py'].previous}'; fi
  elif [[ $4 == backend/app/main.py ]]; then echo '${mainHash}'; else echo '${guardHash}'; fi
}
docker() {
  case $1 in
    inspect) if [[ -f "$ROOT/old-image" ]]; then echo intelligent-vms-api:server-r10; else echo intelligent-vms-api:server-r11; fi ;;
    run)
      if [[ \${!#} == /app/backend/app/main.py ]]; then echo '${mainHash}  /app/backend/app/main.py';
      else echo '${guardHash}  /app/backend/app/services/resource_guard.py'; fi ;;
    exec)
      if [[ -e "$ROOT/recorder-cant-fork" && $2 == bbbbbbbbbbbb ]]; then return 1; fi
      if [[ -e "$ROOT/hash-mismatch" || ( -e "$ROOT/recorder-mismatch" && $2 == bbbbbbbbbbbb ) ]]; then echo "different  $4";
      elif [[ -e "$ROOT/r15-files" && $4 == /app/backend/app/services/resource_guard.py ]]; then echo '${baseline.files['backend/app/services/resource_guard.py'].storage}  /app/backend/app/services/resource_guard.py';
      elif [[ -e "$ROOT/r15-files" && $2 == aaaaaaaaaaaa && $4 == /app/backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].storage}  /app/backend/app/main.py';
      elif [[ $4 == /app/backend/app/main.py ]]; then echo '${mainHash}  /app/backend/app/main.py';
      else echo '${guardHash}  /app/backend/app/services/resource_guard.py'; fi ;;
    *) echo "mock docker $*"; [[ ! -e "$ROOT/invalid-config" ]] ;;
  esac
}
compose() {
  if [[ $1 == ps ]]; then if [[ $3 == recording-api ]]; then echo aaaaaaaaaaaa; else echo bbbbbbbbbbbb; fi; return; fi
  echo "mock compose $*"
  if [[ -e "$ROOT/fail-once" ]]; then unlink "$ROOT/fail-once"; return 1; fi
}
`;
let sequence = 0;
function fixture(before = base) {
  const target = path.join(tmp, `install-${++sequence}`);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'compose.production.yml'), before);
  fs.writeFileSync(path.join(target, '.env.production'), 'POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\nVMS_RECORDER_PIDS=256\n');
  fs.writeFileSync(path.join(target, 'common.sh'), common);
  fs.writeFileSync(path.join(target, 'storage.local.json'), '{}');
  return target;
}
const invoke = target => spawnSync(bash, [path.join(pkg, 'apply.sh').replaceAll('\\', '/'), target.replaceAll('\\', '/')], { encoding: 'utf8' });
for (const previous of ['', 'update-camera-playback-20261207-r12', 'update-camera-resource-20261207-r13', 'update-camera-capacity-20261207-r14', 'update-camera-storage-20261207-r15']) {
  const oldMount = previous ? `, './${previous}/dist:/usr/share/nginx/html:ro'` : '';
  let before = base.replace("/etc/nginx/tls:ro']", `/etc/nginx/tls:ro'${oldMount}]`);
  const oldGuard = `, './${previous}/resource_guard.py:/app/backend/app/services/resource_guard.py:ro'`;
  const oldApi = `, './${previous}/main.py:/app/backend/app/main.py:ro', './${previous}/dist:/app/frontend/dist:ro'`;
  if (previous.endsWith('r13') || previous.endsWith('r14') || previous.endsWith('r15')) {
    before = before.replace(/  (recording-api|rtsp-recorder):[\s\S]*?(?=\n  [a-zA-Z]|$)/g, block =>
      block.replace('volumes: [recording_data:/app/storage]', `volumes: [recording_data:/app/storage${oldGuard}${block.startsWith('  recording-api:') ? oldApi : ''}]`));
  }
  const target = fixture(before);
  if (previous.endsWith('r15')) fs.writeFileSync(path.join(target, 'r15-files'), '');
  const result = invoke(target);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8');
  assert.equal(after.replace(apiMount, '').replace(recMount, '').replace(retMount, '').replace(webMount, ''), before.replace(oldMount, '').replaceAll(oldGuard, '').replace(oldApi, ''));
  const migrated = fs.readFileSync(path.join(target, '.env.production'), 'utf8');
  assert.match(migrated, /VMS_RECORDER_PIDS=4096/);
  assert.match(migrated, /RECORDING_SEGMENT_SECONDS=1800/);
  for (const setting of ['VMS_MAX_RECORDERS=0', 'VMS_API_CPUS=4', 'VMS_RECORDER_CPUS=32', 'VMS_API_MEMORY=2048m', 'VMS_RECORDER_MEMORY=24576m']) assert(migrated.includes(setting), setting);
  assert.match(result.stdout, /storage-overlay-retained/);
  assert.match(result.stdout, /--no-deps --no-build --pull never --wait --wait-timeout 180 recording-api rtsp-recorder storage-retention nginx/);
  assert.equal(fs.readFileSync(path.join(target, 'update-camera-recording-20261207-r16/rtsp_recorder.py'), 'utf8'), '# synthetic rtsp_recorder.py');
  assert.equal(fs.readFileSync(path.join(target, 'configure-db-storage.sh'), 'utf8'), fs.readFileSync('deployment/portable/configure-db-storage.sh', 'utf8'));
  assert.notEqual(invoke(target).status, 0);
}
for (const marker of ['hash-mismatch', 'recorder-mismatch', 'old-image', 'invalid-config', 'fail-once']) {
  const target = fixture();
  fs.writeFileSync(path.join(target, marker), '');
  const result = invoke(target);
  assert.notEqual(result.status, 0, marker);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base, marker);
  if (marker === 'fail-once') assert(!fs.existsSync(path.join(target, 'configure-db-storage.sh')), 'New helper tools are removed during update rollback if previously absent');
}
const legacyPidsBefore = base.replace('pids_limit: ${VMS_API_PIDS:-512}', 'pids_limit: ${VMS_API_PIDS:-128}').replace('pids_limit: ${VMS_RECORDER_PIDS:-4096}', 'pids_limit: ${VMS_RECORDER_PIDS:-256}');
const legacyPidsTarget = fixture(legacyPidsBefore);
fs.writeFileSync(path.join(legacyPidsTarget, 'recorder-cant-fork'), '');
const legacyPidsRes = invoke(legacyPidsTarget);
assert.equal(legacyPidsRes.status, 0, legacyPidsRes.stdout + legacyPidsRes.stderr);
const legacyPidsAfter = fs.readFileSync(path.join(legacyPidsTarget, 'compose.production.yml'), 'utf8');
assert.match(legacyPidsAfter, /pids_limit: \$\{VMS_RECORDER_PIDS:-4096\}/);
assert.doesNotMatch(legacyPidsAfter, /VMS_RECORDER_PIDS:-256|VMS_API_PIDS:-128/);
console.log('PASS: R11-R15 upgrade to R16, all service mounts, PID/segment migration, NFS/DB helpers, and rollback');
