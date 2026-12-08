import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const source = fs.readFileSync('deployment/portable/apply-storage-update.sh', 'utf8');
assert.equal(spawnSync(bash, ['-n'], { input: source, encoding: 'utf8' }).status, 0);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-storage-r15-'));
const pkg = path.join(tmp, 'package');
fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
const baseline = JSON.parse(fs.readFileSync('releases/vms-camera-storage-update-20261207-r15/BASELINE.json', 'utf8'));
const mainHash = baseline.files['backend/app/main.py'].before;
const guardHash = baseline.files['backend/app/services/resource_guard.py'].before;
fs.writeFileSync(path.join(pkg, 'apply.sh'), source);
fs.copyFileSync('deployment/portable/capacity-plan.sh', path.join(pkg, 'capacity-plan.sh'));
for (const file of ['configure-storage.sh','storage-switch.sh','storage-migrate.py']) fs.copyFileSync('deployment/portable/' + file, path.join(pkg, file));
fs.writeFileSync(path.join(pkg, 'BASELINE.json'), JSON.stringify(baseline));
fs.writeFileSync(path.join(pkg, 'dist/index.html'), 'synthetic UI');
fs.writeFileSync(path.join(pkg, 'main.py'), '# synthetic main');
fs.writeFileSync(path.join(pkg, 'resource_guard.py'), '# synthetic guard');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
fs.writeFileSync(path.join(pkg, 'SHA256SUMS'), ['apply.sh', 'capacity-plan.sh', 'configure-storage.sh', 'storage-switch.sh', 'storage-migrate.py', 'BASELINE.json', 'main.py', 'resource_guard.py', 'dist/index.html']
  .map(file => `${digest(path.join(pkg, file))}  ${file}`).join('\n') + '\n');
const base = fs.readFileSync('compose.production.yml', 'utf8').replaceAll('\r\n', '\n').replaceAll('intelligent-vms-api:0.1.0', 'intelligent-vms-api:server-r11');
const prefix = './update-camera-storage-20261207-r15/';
const guardMount = `, '${prefix}resource_guard.py:/app/backend/app/services/resource_guard.py:ro'`;
const apiMount = `, '${prefix}main.py:/app/backend/app/main.py:ro', '${prefix}dist:/app/frontend/dist:ro'`;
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
  if [[ $5 == *capacity* ]]; then
    if [[ $4 == backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].capacity}'; else echo '${baseline.files['backend/app/services/resource_guard.py'].capacity}'; fi
  elif [[ $5 == *previous* ]]; then
    if [[ $4 == backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].previous}'; else echo '${baseline.files['backend/app/services/resource_guard.py'].previous}'; fi
  elif [[ $4 == backend/app/main.py ]]; then echo '${mainHash}'; else echo '${guardHash}'; fi
}
docker() {
  case $1 in
    inspect) if [[ -f "$ROOT/old-image" ]]; then echo intelligent-vms-api:server-r10; else echo intelligent-vms-api:server-r11; fi ;;
    exec)
      if [[ -e "$ROOT/hash-mismatch" || ( -e "$ROOT/recorder-mismatch" && $2 == bbbbbbbbbbbb ) ]]; then echo "different  $4";
      elif [[ -e "$ROOT/r13-files" && $4 == /app/backend/app/services/resource_guard.py ]]; then echo '${baseline.files['backend/app/services/resource_guard.py'].previous}  /app/backend/app/services/resource_guard.py';
      elif [[ -e "$ROOT/r13-files" && $2 == aaaaaaaaaaaa && $4 == /app/backend/app/main.py ]]; then echo '${baseline.files['backend/app/main.py'].previous}  /app/backend/app/main.py';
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
  fs.writeFileSync(path.join(target, '.env.production'), 'POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\n');
  fs.writeFileSync(path.join(target, 'common.sh'), common);
  fs.writeFileSync(path.join(target, 'storage.local.json'), '{}');
  return target;
}
const invoke = target => spawnSync(bash, [path.join(pkg, 'apply.sh').replaceAll('\\', '/'), target.replaceAll('\\', '/')], { encoding: 'utf8' });
for (const previous of ['', 'update-camera-playback-20261207-r12', 'update-camera-resource-20261207-r13', 'update-camera-capacity-20261207-r14']) {
  const oldMount = previous ? `, './${previous}/dist:/usr/share/nginx/html:ro'` : '';
  let before = base.replace("/etc/nginx/tls:ro']", `/etc/nginx/tls:ro'${oldMount}]`);
  const oldGuard = `, './${previous}/resource_guard.py:/app/backend/app/services/resource_guard.py:ro'`;
  const oldApi = `, './${previous}/main.py:/app/backend/app/main.py:ro', './${previous}/dist:/app/frontend/dist:ro'`;
  if (previous.endsWith('r13') || previous.endsWith('r14')) {
    before = before.replace(/  (recording-api|rtsp-recorder):[\s\S]*?(?=\n  [a-zA-Z]|$)/g, block =>
      block.replace('volumes: [recording_data:/app/storage]', `volumes: [recording_data:/app/storage${oldGuard}${block.startsWith('  recording-api:') ? oldApi : ''}]`));
  }
  const target = fixture(before);
  if (previous.endsWith('r13')) fs.writeFileSync(path.join(target, 'r13-files'), '');
  const result = invoke(target);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8');
  assert.equal(after.replaceAll(guardMount, '').replace(apiMount, '').replace(webMount, ''), before.replace(oldMount, '').replaceAll(oldGuard, '').replace(oldApi, ''));
  assert.equal(after.split(guardMount).length - 1, 2, 'API and recorder must both use corrected memory accounting');
  const migrated = fs.readFileSync(path.join(target, '.env.production'), 'utf8');
  assert.match(migrated, /POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\n/);
  for (const setting of ['VMS_MAX_RECORDERS=0', 'VMS_API_CPUS=4', 'VMS_RECORDER_CPUS=32', 'VMS_API_MEMORY=2048m', 'VMS_RECORDER_MEMORY=24576m']) assert(migrated.includes(setting), setting);
  assert.match(result.stdout, /storage-overlay-retained/);
  assert.match(result.stdout, /--no-deps --no-build --pull never --wait --wait-timeout 180 recording-api rtsp-recorder nginx/);
  assert.doesNotMatch(result.stdout, /mock compose.*(?:postgres|storage-retention|recording-init|mediamtx)|docker (?:load|build|pull)/);
  const backup = fs.readdirSync(target).find(file => file.startsWith('compose.production.yml.before-storage-r15.'));
  assert.equal(fs.readFileSync(path.join(target, backup), 'utf8'), before);
  const backupEnv = fs.readdirSync(target).find(file => file.startsWith('.env.production.before-storage-r15.'));
  assert.equal(fs.readFileSync(path.join(target, backupEnv), 'utf8'), 'POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\n');
  assert.equal(fs.readFileSync(path.join(target, 'update-camera-storage-20261207-r15/resource_guard.py'), 'utf8'), '# synthetic guard');
  assert.equal(fs.readFileSync(path.join(target, 'storage-switch.sh'), 'utf8'), fs.readFileSync('deployment/portable/storage-switch.sh','utf8'));
  assert.notEqual(invoke(target).status, 0);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), after);
}
for (const marker of ['hash-mismatch', 'recorder-mismatch', 'old-image', 'invalid-config', 'fail-once']) {
  const target = fixture();
  fs.writeFileSync(path.join(target, marker), '');
  const result = invoke(target);
  assert.notEqual(result.status, 0, marker);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base, marker);
  assert.equal(fs.readFileSync(path.join(target, '.env.production'), 'utf8'), 'POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\n', marker);
  if (marker === 'fail-once') assert.match(result.stderr, /previous Compose restored/);
  if (marker === 'fail-once') assert(!fs.existsSync(path.join(target, 'storage-switch.sh')), 'New storage tools are removed during update rollback if previously absent');
  if (marker.includes('mismatch') || marker === 'old-image') assert(!fs.existsSync(path.join(target, 'update-camera-storage-20261207-r15')));
}
const customText = base.replace("/etc/nginx/tls:ro']", "/etc/nginx/tls:ro', './custom:/usr/share/nginx/html:ro']");
const custom = fixture(customText);
assert.notEqual(invoke(custom).status, 0);
assert.equal(fs.readFileSync(path.join(custom, 'compose.production.yml'), 'utf8'), customText);
for (const [cores, kib, expected] of [[2, 4194304, '1 1 512m 1536m'], [46, 67108864, '4 32 2048m 24576m']]) {
  const check = spawnSync(bash, ['-c', 'die() { exit 1; }; log() { :; }; source "$1"; capacity_plan "$2" "$3"; echo "$CAPACITY_API_CPUS $CAPACITY_RECORDER_CPUS $CAPACITY_API_MEMORY $CAPACITY_RECORDER_MEMORY"',
    'test', path.resolve('deployment/portable/capacity-plan.sh').replaceAll('\\', '/'), String(cores), String(kib)], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout.trim(), expected);
}
for (const settings of [
  'VMS_MAX_RECORDERS=16\nVMS_MAX_ADMITTED_CAMERAS=16\nVMS_API_CPUS=2\nVMS_RECORDER_CPUS=4\nVMS_API_MEMORY=768m\nVMS_RECORDER_MEMORY=2g\n',
  "VMS_MAX_RECORDERS='60'\nVMS_MAX_ADMITTED_CAMERAS=60\nVMS_API_CPUS=6\nVMS_RECORDER_CPUS=20\nVMS_API_MEMORY=3g\nVMS_RECORDER_MEMORY=16g\n",
]) {
  const target = fixture();
  const originalEnv = 'POSTGRES_HOST=postgres\nSYNTHETIC_SECRET=retain-exactly\n' + settings;
  fs.writeFileSync(path.join(target, '.env.production'), originalEnv);
  const result = invoke(target);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = fs.readFileSync(path.join(target, '.env.production'), 'utf8');
  assert.match(after, /SYNTHETIC_SECRET=retain-exactly/);
  if (settings.includes('RECORDERS=16')) {
    assert.match(after, /VMS_MAX_RECORDERS=0/);
    assert.match(after, /VMS_MAX_ADMITTED_CAMERAS=0/);
    assert.match(after, /VMS_RECORDER_CPUS=32/);
  } else assert.equal(after, originalEnv, 'All explicit non-legacy custom limits must remain unchanged');
}
fs.appendFileSync(path.join(pkg, 'main.py'), 'tampered');
const target = fixture();
assert.notEqual(invoke(target).status, 0);
assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base);
console.log('PASS: R11/R12/R13 upgrade, host-aware quotas, legacy cap migration, custom settings preserved, exact mounts, checksum/config failure and Compose+environment rollback');
