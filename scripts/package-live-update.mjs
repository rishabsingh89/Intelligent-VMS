// Package current frontend and the sole post-r3 API hotfix; refuse unaccounted runtime changes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
const name = 'vms-live-update-20261203-r1';
const out = path.resolve('releases', name);
const baseline = 'Intelligent-VMS-review-20261203-portable-r3-linux';
const archive = process.argv[2];
if (!archive) throw new Error('Pass the original r3 Linux TAR path.');
if (fs.existsSync(out) || fs.existsSync(out + '.tar')) throw new Error('Output exists; preserve it.');
const parity = JSON.parse(execFileSync('tar', ['-xOf', archive, `${baseline}/PARITY.json`], {encoding:'utf8'}));
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function files(dir) {
  return fs.readdirSync(dir, {withFileTypes:true}).flatMap(entry => {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) return [];
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });
}
const differences = [];
for (const check of parity.checks.filter(c => c.source !== 'frontend/dist')) {
  const current = files(check.source).map(p => path.relative(check.source,p).replaceAll('\\','/'));
  for (const relative of new Set([...Object.keys(check.files), ...current])) {
    const file = path.join(check.source, relative);
    if (!fs.existsSync(file) || hash(file) !== check.files[relative]) differences.push(`${check.source}/${relative}`);
  }
}
if (differences.some(p => p !== 'backend/app/main.py')) throw new Error(`Additional runtime changes need a new image: ${differences.join(', ')}`);
execFileSync('npm.cmd', ['run','build'], {cwd:path.resolve('frontend'), stdio:'inherit', shell:process.platform === 'win32'});
fs.mkdirSync(out, {recursive:true});
fs.cpSync('frontend/dist', path.join(out,'dist'), {recursive:true});
fs.copyFileSync('backend/app/main.py', path.join(out,'main.py'));
fs.writeFileSync(path.join(out,'apply.sh'), fs.readFileSync('deployment/portable/apply-live-update.sh','utf8').replaceAll('\r\n','\n'));
fs.writeFileSync(path.join(out,'README.txt'), `R3 Linux offline application update — ${name}

Includes current compiled frontend: compact 3x2 CCTV wall, 6/9/16 paging,
grey unused slots, camera list, and removal of saved-layout/bookmark panels.
Includes current API main.py: logout-cookie deletion flags.
Compared API, migrations and recording-engine files against PARITY.json in
the supplied original TAR. Only main.py differs in those runtime directories.
This is an application hotfix, not a dependency/OS/security-image upgrade.
No migrations, credentials, accounts, footage or database dumps are shipped.

For an ALREADY INSTALLED and running r3 Linux deployment:
Upload this TAR and adjacent .sha256 to your Ubuntu home folder, then:

  cd ~
  sha256sum -c ${name}.tar.sha256
  tar -xf ${name}.tar
  sudo bash ~/${name}/apply.sh ~/Intelligent-VMS-review-20261203-portable-r3-linux

Replace the LAST path if your existing installation is elsewhere.
If the original TAR is only uploaded and NOT installed, first install/start it
using its INSTALL.md, then apply this update. Do not create a second installation.

The updater checks the existing API baseline, verifies package checksums,
backs up Compose and restarts ONLY recording-api and nginx. Existing storage
overlays and environment are retained. API/live viewing briefly interrupts;
the recorder, retention, database and media server are not restarted.
No internet access, Docker build, or docker load is needed on the server.
Previous no-layouts or simple-UI updates are supported and their files retained.
Do NOT delete update-live-20261203-r1 inside the installation afterwards.

After update: Ctrl+Shift+R; verify login, 3x2 live grid, camera selection,
6/9/16 paging, playback, logout, and sudo ./status.sh in the installation.

Rollback: in the installation, copy the exact backup path printed by apply.sh
back to compose.production.yml. Then run from that installation:
  sudo bash -c 'source ./common.sh; compose up -d --no-deps --no-build --pull never --wait --wait-timeout 120 recording-api nginx'
Do not delete Docker volumes. Failed startup automatically attempts this rollback.

Validation: TypeScript/Vite production build and local checks are performed.
Docker Engine is unavailable locally; target-server deployment and real-camera
behavior are NOT verified. Original review-package limitations still apply.
Original SHA256SUMS will report customized Compose; do not rewrite that manifest.
`);
fs.writeFileSync(path.join(out,'BASELINE.json'), JSON.stringify({baseline, runtimeDifferences:differences, apiBefore:parity.checks.find(c=>c.source==='backend/app').files['main.py'], apiAfter:hash('backend/app/main.py')},null,2)+'\n');
fs.writeFileSync(path.join(out,'SHA256SUMS'), files(out).sort().map(file=>`${hash(file)}  ${path.relative(out,file).replaceAll('\\','/')}`).join('\n')+'\n');
execFileSync('tar', ['-cf', out+'.tar','-C',path.dirname(out),name]);
fs.writeFileSync(out+'.tar.sha256', `${hash(out+'.tar')}  ${name}.tar\n`);
console.log(out+'.tar');
