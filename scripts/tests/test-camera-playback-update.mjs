import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const script = fs.readFileSync('deployment/portable/apply-camera-playback.sh', 'utf8');
const syntax = spawnSync(bash, ['-n'], { input: script, encoding: 'utf8' });
assert.equal(syntax.status, 0, syntax.stderr);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-camera-playback-'));
const pkg = path.join(tmp, 'package');
fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
fs.writeFileSync(path.join(pkg, 'dist/index.html'), '<html>synthetic frontend</html>');
fs.writeFileSync(path.join(pkg, 'apply.sh'), script);
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
fs.writeFileSync(path.join(pkg, 'SHA256SUMS'), ['apply.sh', 'dist/index.html'].map(file => `${digest(path.join(pkg, file))}  ${file}`).join('\n') + '\n');
const base = fs.readFileSync('compose.production.yml', 'utf8').replaceAll('\r\n', '\n');
const mount = ", './update-camera-playback-20261207-r12/dist:/usr/share/nginx/html:ro'";
const common = `
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
guard() { :; }
log() { echo "$*"; }
die() { echo "$*" >&2; exit 1; }
base_args() { BASE=(compose -f "$ROOT/compose.production.yml" -f "$ROOT/compose.bundled-db.yml"); }
storage_overlay() { echo "storage-overlay-retained"; }
docker() { echo "mock docker $*"; [[ ! -e "$ROOT/invalid-config" ]]; }
compose() {
  echo "mock compose $*"
  if [[ -e "$ROOT/fail-once" ]]; then unlink "$ROOT/fail-once"; return 1; fi
}
`;
const invoke = target => spawnSync(bash, [path.join(pkg, 'apply.sh').replaceAll('\\', '/'), target.replaceAll('\\', '/')], { encoding: 'utf8' });
let counter = 0;
function fixture(text = base) {
  const target = path.join(tmp, `install-${++counter}`);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'compose.production.yml'), text);
  fs.writeFileSync(path.join(target, '.env.production'), 'POSTGRES_HOST=postgres\n');
  fs.writeFileSync(path.join(target, 'common.sh'), common);
  fs.writeFileSync(path.join(target, 'storage.local.json'), '{}');
  return target;
}
for (const previous of ['', 'ui-simple-20261203', 'update-live-20261203-r1', 'update-camera-wall-20261204-r9']) {
  const oldMount = previous ? `, './${previous}/dist:/usr/share/nginx/html:ro'` : '';
  const before = base.replace("/etc/nginx/tls:ro']", `/etc/nginx/tls:ro'${oldMount}]`);
  const target = fixture(before);
  const result = invoke(target);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8');
  assert.equal(after.replace(mount, ''), before.replace(oldMount, ''), 'Only the known nginx UI mount may change');
  assert.match(result.stdout, /storage-overlay-retained/);
  assert.match(result.stdout, /--no-deps --no-build --pull never --wait --wait-timeout 90 nginx/);
  assert.doesNotMatch(result.stdout, /docker (load|build|pull)|mock compose.*(?:recording-api|rtsp-recorder|postgres)/);
  const backup = fs.readdirSync(target).find(file => file.startsWith('compose.production.yml.before-camera-playback-r12.'));
  assert.equal(fs.readFileSync(path.join(target, backup), 'utf8'), before);
  assert(fs.existsSync(path.join(target, 'update-camera-playback-20261207-r12/dist/index.html')));
  assert.notEqual(invoke(target).status, 0, 'Duplicate deployment must be refused');
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), after);
}
const customText = base.replace("/etc/nginx/tls:ro']", "/etc/nginx/tls:ro', './custom:/usr/share/nginx/html:ro']");
const custom = fixture(customText);
assert.notEqual(invoke(custom).status, 0);
assert.equal(fs.readFileSync(path.join(custom, 'compose.production.yml'), 'utf8'), customText);
for (const marker of ['invalid-config', 'fail-once']) {
  const target = fixture();
  fs.writeFileSync(path.join(target, marker), '');
  const result = invoke(target);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base, `${marker} must leave original Compose active`);
  if (marker === 'fail-once') assert.match(result.stderr, /previous Compose restored/);
}
fs.appendFileSync(path.join(pkg, 'dist/index.html'), 'tampered');
const target = fixture();
assert.notEqual(invoke(target).status, 0);
assert.equal(fs.readFileSync(path.join(target, 'compose.production.yml'), 'utf8'), base);
console.log('PASS: Bash syntax, checksums, supported mounts, storage preservation, nginx-only restart, duplicate/custom refusal, validation failure and rollback');
