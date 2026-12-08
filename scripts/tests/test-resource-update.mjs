import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const source = fs.readFileSync('deployment/portable/apply-resource-update.sh', 'utf8');
assert.equal(spawnSync(bash, ['-n'], { input: source, encoding: 'utf8' }).status, 0);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-resources-r13-'));
const pkg = path.join(tmp, 'package');
fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
const baseline = JSON.parse(fs.readFileSync('releases/vms-camera-resource-update-20261207-r13/BASELINE.json', 'utf8'));
const mainHash = baseline.files['backend/app/main.py'].before;
const guardHash = baseline.files['backend/app/services/resource_guard.py'].before;
fs.writeFileSync(path.join(pkg, 'apply.sh'), source);
fs.writeFileSync(path.join(pkg, 'BASELINE.json'), JSON.stringify(baseline));
fs.writeFileSync(path.join(pkg, 'dist/index.html'), 'synthetic UI');
fs.writeFileSync(path.join(pkg, 'main.py'), '# synthetic main');
fs.writeFileSync(path.join(pkg, 'resource_guard.py'), '# synthetic guard');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
fs.writeFileSync(path.join(pkg, 'SHA256SUMS'), ['apply.sh', 'BASELINE.json', 'main.py', 'resource_guard.py', 'dist/index.html']
  .map(file => `${digest(path.join(pkg, file))}  ${file}`).join('\n') + '\n');
const base = fs.readFileSync('compose.production.yml', 'utf8').replaceAll('\r\n', '\n').replaceAll('intelligent-vms-api:0.1.0', 'intelligent-vms-api:server-r11');
const prefix = './update-camera-resource-20261207-r13/';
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
base_args() { BASE=(compose -f "$ROOT/compose.production.yml" -f "$ROOT/compose.bundled-db.yml"); }
storage_overlay() { echo storage-overlay-retained; }
jq() { if [[ $4 == backend/app/main.py ]]; then echo '${mainHash}'; else echo '${guardHash}'; fi; }
docker() {
  case $1 in
    inspect) if [[ -f "$ROOT/old-image" ]]; then echo intelligent-vms-api:server-r10; else echo intelligent-vms-api:server-r11; fi ;;
    exec)
      if [[ -e "$ROOT/hash-mismatch" || ( -e "$ROOT/recorder-mismatch" && $2 == bbbbbbbbbbbb ) ]]; then echo "different  $4";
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
for (const previous of ['', 'update-camera-playback-20261207-r12']) {
  const oldMount = previous ? `, './${previous}/dist:/usr/share/nginx/html:ro'` : '';
  const before = base.replace("/etc/nginx/tls:ro']", `/etc/nginx/tls:ro'${oldMount}]`);
  const target = fixture(before);
  const result = invoke(target);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8');
  assert.equal(after.replaceAll(guardMount, '').replace(apiMount, '').replace(webMount, ''), before.replace(oldMount, ''));
  assert.equal(after.split(guardMount).length - 1, 2, 'API and recorder must both use corrected memory accounting');
  assert.equal(fs.readFileSync(path.join(target, '.env.production'), 'utf8'), 'POSTGRES_HOST=postgres\nVMS_MAX_ADMITTED_CAMERAS=60\n');
  assert.match(result.stdout, /storage-overlay-retained/);
  assert.match(result.stdout, /--no-deps --no-build --pull never --wait --wait-timeout 180 recording-api rtsp-recorder nginx/);
  assert.doesNotMatch(result.stdout, /mock compose.*(?:postgres|storage-retention|recording-init|mediamtx)|docker (?:load|build|pull)/);
  const backup = fs.readdirSync(target).find(file => file.startsWith('compose.production.yml.before-resource-r13.'));
  assert.equal(fs.readFileSync(path.join(target, backup), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(target, 'update-camera-resource-20261207-r13/resource_guard.py'), 'utf8'), '# synthetic guard');
  assert.notEqual(invoke(target).status, 0);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), after);
}
for (const marker of ['hash-mismatch', 'recorder-mismatch', 'old-image', 'invalid-config', 'fail-once']) {
  const target = fixture();
  fs.writeFileSync(path.join(target, marker), '');
  const result = invoke(target);
  assert.notEqual(result.status, 0, marker);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base, marker);
  if (marker === 'fail-once') assert.match(result.stderr, /previous Compose restored/);
  if (marker.includes('mismatch') || marker === 'old-image') assert(!fs.existsSync(path.join(target, 'update-camera-resource-20261207-r13')));
}
const customText = base.replace("/etc/nginx/tls:ro']", "/etc/nginx/tls:ro', './custom:/usr/share/nginx/html:ro']");
const custom = fixture(customText);
assert.notEqual(invoke(custom).status, 0);
assert.equal(fs.readFileSync(path.join(custom, 'compose.production.yml'), 'utf8'), customText);
fs.appendFileSync(path.join(pkg, 'main.py'), 'tampered');
const target = fixture();
assert.notEqual(invoke(target).status, 0);
assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base);
console.log('PASS: R11/R12 upgrade, API+recorder baseline checks, exact mounts, environment/storage preservation, duplicate/custom refusal, checksum/config failure and rollback');
