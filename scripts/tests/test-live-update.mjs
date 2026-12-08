import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const updater = 'releases/vms-live-update-20261203-r1/apply.sh';
const original = fs.readFileSync('releases/Intelligent-VMS-review-20261203-portable-r3-linux/compose.production.yml','utf8');
function fixture(prior = original, fail = false, hash = '49f169b3f15a171bfa5f1a49c9a9a26ed26182dec855842fac9eb7723a5ebb32') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'vms-live-check-'));
  fs.writeFileSync(path.join(root,'compose.production.yml'),prior);
  fs.writeFileSync(path.join(root,'.env.production'),'POSTGRES_HOST=postgres\n');
  fs.writeFileSync(path.join(root,'common.sh'), `
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
guard() { :; }
log() { echo "$*"; }
die() { echo "$*"; exit 1; }
one_container() { [[ $1 == abc123 ]]; }
base_args() { BASE=(compose -f "$ROOT/compose.production.yml"); }
docker() { if [[ $1 == exec ]]; then echo '${hash}  /app/backend/app/main.py'; else echo "mock docker $*"; fi; }
compose() {
  if [[ $1 == ps ]]; then echo abc123; return; fi
  echo "mock compose $*"
  ${fail ? 'if [[ ! -f $ROOT/failed-once ]]; then touch "$ROOT/failed-once"; return 1; fi' : ':'}
}
`);
  return root;
}
function run(root) {
  return spawnSync(bash,[updater, root.replaceAll('\\','/')],{encoding:'utf8'});
}
const syntax = spawnSync(bash,['-n',updater],{encoding:'utf8'});
assert.equal(syntax.status,0,syntax.stderr);
for (const previous of ['', 'ui-no-layouts-20261203', 'ui-simple-20261203']) {
  const prior = previous ? original.replace("/etc/nginx/tls:ro']",`/etc/nginx/tls:ro', './${previous}/dist:/usr/share/nginx/html:ro']`) : original;
  const root = fixture(prior);
  const result = run(root);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const after = fs.readFileSync(path.join(root,'compose.production.yml'),'utf8');
  assert.equal(after.replace(', ./update-live-20261203-r1/main.py:/app/backend/app/main.py:ro, ./update-live-20261203-r1/dist:/app/frontend/dist:ro','').replace(", './update-live-20261203-r1/dist:/usr/share/nginx/html:ro'",''),original);
  const backup = fs.readdirSync(root).find(p=>p.startsWith('compose.production.yml.before-live-update.'));
  assert.equal(fs.readFileSync(path.join(root,backup),'utf8'),prior);
  assert.match(result.stdout,/--no-deps --no-build --pull never --wait --wait-timeout 120 recording-api nginx/);
  assert.notEqual(run(root).status,0);
  assert.equal(fs.readFileSync(path.join(root,'compose.production.yml'),'utf8'),after);
}
const failed = fixture(original,true);
assert.notEqual(run(failed).status,0);
assert.equal(fs.readFileSync(path.join(failed,'compose.production.yml'),'utf8'),original);
const incompatible = fixture(original,false,'different');
assert.notEqual(run(incompatible).status,0);
assert.equal(fs.readFileSync(path.join(incompatible,'compose.production.yml'),'utf8'),original);
assert.ok(!fs.existsSync(path.join(incompatible,'update-live-20261203-r1')));
const custom = original.replace('    volumes: [recording_data:/app/storage]', '    volumes: [custom:/app/storage]');
// Replace all API-shaped lines so recording-api also has the unsupported mount.
const customRoot = fixture(custom.replaceAll('    volumes: [recording_data:/app/storage]', '    volumes: [custom:/app/storage]'));
assert.notEqual(run(customRoot).status,0);
assert.ok(!fs.existsSync(path.join(customRoot,'update-live-20261203-r1')));
console.log('PASS: Bash syntax, checksums, base/previous UI updates, exact scoped mounts, backups, duplicate refusal, baseline refusal, custom mount refusal, failed-start rollback (mock Docker).');
