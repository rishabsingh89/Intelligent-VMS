import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
const updater='releases/vms-camera-wall-20261204-r6/apply.sh';
const original=fs.readFileSync('releases/Intelligent-VMS-review-20261203-portable-r3-linux/compose.production.yml','utf8');
assert.equal(spawnSync(bash,['-n',updater]).status,0);
for (const previous of ["base", "live", "city", "wall", "r4", "r5"]) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vms-approval-update-'));
  let before=original;
  if(previous !== "base") {
    const lines=before.split('\n'); let service='';
    before=lines.map(line=>{
      if(/^  [a-zA-Z0-9_-]+:/.test(line)) service=line.trim().replace(':','');
      if(['city', 'wall', 'r4', 'r5'].includes(previous)) {
        const old = previous === 'city' ? './update-city-cameras-20261203-r2' : previous === 'wall' ? './update-camera-wall-20261204-r3' : './update-camera-wall-20261204-'+previous;
        if(line.startsWith('    volumes:') && ['recording-api','recording-init','rtsp-recorder'].includes(service)) return line.replace(']', ', '+old+'/app:/app/backend/app:ro, '+old+'/migrations:/app/backend/migrations:ro, '+old+'/recording_engine:/app/services/recording_engine:ro, '+old+'/dist:/app/frontend/dist:ro]');
        if(service==='nginx' && line.startsWith('    volumes:')) return line.replace(']', ", '"+old+"/dist:/usr/share/nginx/html:ro']");
        return line;
      }
      if(service==='recording-api'&&line.startsWith('    volumes:')) return line.replace(']',', ./update-live-20261203-r1/main.py:/app/backend/app/main.py:ro, ./update-live-20261203-r1/dist:/app/frontend/dist:ro]');
      if(service==='nginx'&&line.startsWith('    volumes:')) return line.replace(']',", './update-live-20261203-r1/dist:/usr/share/nginx/html:ro']");
      return line;
    }).join('\n');
  }
  fs.writeFileSync(path.join(root,'compose.production.yml'),before);
  fs.writeFileSync(path.join(root,'.env.production'),'POSTGRES_HOST=postgres\n');
  fs.writeFileSync(path.join(root,'common.sh'),`
ROOT=$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
guard() { :; }
log() { echo "$*"; }
die() { echo "$*"; exit 1; }
one_container() { [[ $1 == abc123 ]]; }
base_args() { BASE=(compose -f "$ROOT/compose.production.yml"); }
docker() {
  if [[ $1 == exec ]]; then echo '${previous === 'r5' ? '7294b1d7392f01ef24f7bbd978dfc9646c0ee08741e5b238de74793380f01bce' : ['city','wall','r4'].includes(previous) ? 'bb4b514e2b6c794dbcc0c06d6669b5f3967d71221c5e438e3f5d4a7c6e209247' : '22050d4c5957140c31474e9b8250dbb4538b6e6e667927f0919a6e7a9f24a298'}  /app/backend/app/services/rtsp.py';
  else echo "mock docker $*"; fi
}
compose() { if [[ $1 == ps ]]; then echo abc123; else echo "mock compose $*"; fi; }
`);
  const result=spawnSync(bash,[updater,root.replaceAll('\\','/')],{encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
  const after=fs.readFileSync(path.join(root,'compose.production.yml'),'utf8');
  assert.equal((after.match(/\/app\/backend\/app:ro/g)||[]).length,3);
  assert.equal((after.match(/\/app\/backend\/migrations:ro/g)||[]).length,3);
  assert.equal((after.match(/\/usr\/share\/nginx\/html:ro/g)||[]).length,1);
  assert.ok(!after.includes('update-live-20261203-r1'));
  assert.ok(!after.includes('update-city-cameras-20261203-r2'));
  assert.ok(!after.includes('update-camera-wall-20261204-r3'));
  assert.ok(!after.includes('update-camera-wall-20261204-r4'));
  assert.ok(!after.includes('update-camera-wall-20261204-r5'));
  assert.equal((after.match(/\.\/update-camera-wall-20261204-r6\//g)||[]).length,13);
  assert.match(result.stdout,/run --rm --no-deps --pull never recording-init/);
  assert.ok(result.stdout.indexOf('run --rm')<result.stdout.indexOf('mock compose up'));
  assert.match(result.stdout,/--wait-timeout 120 recording-api rtsp-recorder nginx/);
  const backup=fs.readdirSync(root).find(p=>p.startsWith('compose.production.yml.before-camera-approval.'));
  assert.equal(fs.readFileSync(path.join(root,backup),'utf8'),before);
  assert.notEqual(spawnSync(bash,[updater,root.replaceAll('\\','/')]).status,0);
}
console.log('PASS: syntax/checksums, portable r3, live-update and city r2 upgrades, API+recorder shared mounts, migration-before-activation, backups, duplicate refusal (mock Docker).');
