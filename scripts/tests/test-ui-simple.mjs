import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-simple-ui-check-'));
const source = 'releases/Intelligent-VMS-review-20261203-portable-r3-linux/compose.production.yml';
fs.copyFileSync(source, path.join(tmp, 'compose.production.yml'));
fs.writeFileSync(path.join(tmp, '.env.production'), 'POSTGRES_HOST=postgres\n');
fs.writeFileSync(path.join(tmp, 'common.sh'), `
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
guard() { :; }
log() { echo "$*"; }
die() { echo "$*"; exit 1; }
base_args() { BASE=(compose -f "$ROOT/compose.production.yml"); }
docker() { printf 'mock docker %s\\n' "$*"; }
compose() { printf 'mock compose %s\\n' "$*"; }
`);
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const updater = 'releases/vms-ui-simple-20261203/apply.sh';
const result = spawnSync(bash, [updater, tmp.replaceAll('\\','/')], {encoding:'utf8'});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
assert.equal(result.status, 0);
const before = fs.readFileSync(source, 'utf8');
const after = fs.readFileSync(path.join(tmp, 'compose.production.yml'), 'utf8');
assert.equal(after.replace(", './ui-simple-20261203/dist:/usr/share/nginx/html:ro'", ''), before);
assert.ok(fs.existsSync(path.join(tmp, 'ui-simple-20261203/dist/index.html')));
const backup = fs.readdirSync(tmp).find(name => name.startsWith('compose.production.yml.before-simple-ui.'));
assert.ok(backup);
assert.equal(fs.readFileSync(path.join(tmp, backup), 'utf8'), before);
assert.match(result.stdout, /--no-deps --no-build --pull never --wait --wait-timeout 90 nginx/);
const repeat = spawnSync(bash, [updater, tmp.replaceAll('\\','/')], {encoding:'utf8'});
assert.notEqual(repeat.status, 0);
assert.equal(fs.readFileSync(path.join(tmp, 'compose.production.yml'), 'utf8'), after);
console.log('PASS: mock update, backup, exact Compose change, assets, nginx-only flags, duplicate refusal.');
// Check upgrade from the earlier no-layouts package, retaining the prior assets.
const upgrade = fs.mkdtempSync(path.join(os.tmpdir(), 'vms-ui-upgrade-check-'));
fs.copyFileSync(path.join(tmp, 'common.sh'), path.join(upgrade, 'common.sh'));
fs.copyFileSync(path.join(tmp, '.env.production'), path.join(upgrade, '.env.production'));
const previous = after.replaceAll('ui-simple-20261203', 'ui-no-layouts-20261203');
fs.writeFileSync(path.join(upgrade, 'compose.production.yml'), previous);
fs.mkdirSync(path.join(upgrade, 'ui-no-layouts-20261203'));
fs.writeFileSync(path.join(upgrade, 'ui-no-layouts-20261203/keep.txt'), 'original');
const upgraded = spawnSync(bash, [updater, upgrade.replaceAll('\\','/')], {encoding:'utf8'});
assert.equal(upgraded.status, 0, upgraded.stdout + upgraded.stderr);
assert.equal(fs.readFileSync(path.join(upgrade, 'compose.production.yml'), 'utf8'), after);
assert.equal(fs.readFileSync(path.join(upgrade, 'ui-no-layouts-20261203/keep.txt'), 'utf8'), 'original');
const app = fs.readFileSync('frontend/src/App.tsx', 'utf8');
assert.doesNotMatch(app, /RecordingBookmarks|SavedLayouts|bookmarkPlayback|selectedLayout/);
assert.match(app, /Auto-play next clip/);
assert.match(app, /VIDEO CLIPS/);
assert.match(app, /downloadRecording/);
console.log('PASS: upgrade from no-layouts, prior assets retained, standard playback controls retained.');
