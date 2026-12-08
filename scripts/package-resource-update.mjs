// Small, exact-baseline R11 hotfix; includes the R12 UI changes cumulatively.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync as run } from 'node:child_process';
const archive = process.argv[2] || 'releases/vms-server-update-20261206-r11/images.tar';
const name = 'vms-camera-resource-update-20261207-r13';
const out = path.resolve('releases', name);
if (fs.existsSync(out) || fs.existsSync(out + '.tar')) throw Error('Output exists; preserve the existing release.');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const lf = data => data.toString('utf8').replaceAll('\r\n', '\n');
const extract = file => run('tar', ['-xOf', archive, file], { maxBuffer: 32 * 1024 * 1024 });
const manifest = JSON.parse(extract('manifest.json')).find(entry => entry.RepoTags?.includes('intelligent-vms-api:server-r11'));
if (!manifest) throw Error('Expected original R11 API image archive.');
const config = JSON.parse(extract(manifest.Config));
const history = config.history.filter(entry => !entry.empty_layer);
const changed = new Set(['backend/app/main.py', 'backend/app/services/resource_guard.py']);
const baselines = {};
for (const [source, command] of [['backend/app', 'COPY backend/ /app/backend/'], ['services/recording_engine', 'COPY services/recording_engine/ /app/services/recording_engine/']]) {
  const index = history.findIndex(entry => entry.created_by.startsWith(command));
  if (index < 0) throw Error(`Missing baseline layer for ${source}`);
  const layer = extract(manifest.Layers[index]);
  const imageFiles = run('tar', ['-tf', '-'], { input: layer, encoding: 'utf8' }).split(/\r?\n/)
    .filter(file => file.startsWith(`app/${source}/`) && !file.endsWith('/') && !file.includes('/__pycache__/') && !file.endsWith('.pyc'));
  const expected = new Set(imageFiles.map(file => file.slice(4)));
  function walk(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) return [];
    const file = `${dir}/${entry.name}`;
    return entry.isDirectory() ? walk(file) : [file];
  }); }
  for (const file of walk(source)) if (!expected.has(file)) throw Error(`Unaccounted runtime file: ${file}`);
  for (const file of imageFiles) {
    const local = file.slice(4);
    const original = run('tar', ['-xOf', '-', file], { input: layer });
    if (!fs.existsSync(local)) throw Error(`Missing runtime file: ${local}`);
    if (!changed.has(local) && lf(original) !== lf(fs.readFileSync(local))) throw Error(`Additional runtime change needs review: ${local}`);
    if (changed.has(local)) baselines[local] = { before: hash(original), after: hash(lf(fs.readFileSync(local))) };
  }
}
if (Object.keys(baselines).length !== 2) throw Error('Incomplete R11 baseline verification.');
if (!fs.existsSync('frontend/dist/index.html')) throw Error('Build the frontend first.');
fs.mkdirSync(out, { recursive: true });
fs.cpSync('frontend/dist', path.join(out, 'dist'), { recursive: true });
for (const file of changed) fs.writeFileSync(path.join(out, path.basename(file)), lf(fs.readFileSync(file)));
fs.writeFileSync(path.join(out, 'apply.sh'), lf(fs.readFileSync('deployment/portable/apply-resource-update.sh')));
fs.writeFileSync(path.join(out, 'BASELINE.json'), JSON.stringify({ image: 'intelligent-vms-api:server-r11', files: baselines }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'README.txt'), `R13 combined camera-resources and playback/navigation hotfix

For an existing R11 portable Linux installation, with or without R12 UI update.
R12 does NOT need to be installed first: its camera-click and retained-player
changes are included in this TAR. Do not apply the old R12 TAR after this update.

Fixes:
- Reclaimable inactive recording-file cache no longer falsely counts as cgroup
  application RAM pressure. Real host/container memory limits still apply.
- API retries queued camera admission every 15 seconds in MediaMTX mode too,
  independently of recorder supervision, while respecting guards/count limits.
- Waiting tiles show whether capacity, resource pressure or monitoring blocks
  admission. Real shortages still require capacity/storage/monitoring recovery.
- Camera click opens that camera's recordings; app-page switches retain players.

This is a small source/compiled-UI hotfix, NOT a full image/dependency upgrade.
Installer verifies original R11 API/recorder file hashes before changing Compose.
No internet, docker load or build is required on the server. No migrations or
environment/camera-limit changes. Credentials, accounts and footage are retained.
API, recorder and nginx restart. Expect a brief recording/live interruption;
database, retention and media-server services are not restarted.

Upload this TAR and its .sha256 file to the server, then:
  sha256sum -c ${name}.tar.sha256
  tar -xf ${name}.tar
  sudo bash ${name}/apply.sh /absolute/path/to/existing-installation

Use your EXISTING configured installation path, not the extracted update folder.
For example: ~/Intelligent-VMS-review-20261203-portable-r3-linux
That installation must already have the R11 server update applied.
After applying, Ctrl+Shift+R once; wait up to 15 seconds for queued-camera retry.
If a camera still waits, its tile displays the actual blocking reason. Review
Server Health/resource-status and the configured camera limit; guards are not
disabled by this update. Do not delete update-camera-resource-20261207-r13 inside
the installation: containers mount these files. Keep earlier update folders too.

Rollback: installer prints compose.production.yml.before-resource-r13.* backup.
Copy that exact backup over compose.production.yml in the existing installation,
then run from that installation:
  sudo bash -c 'source ./common.sh; compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 recording-api rtsp-recorder nginx'
Then refresh. No volumes or recordings need to be deleted. Failed startup attempts
this rollback automatically. Original package checksum manifest remains unchanged.

Validation: reproducible failing-before/passing-after RAM/admission tests;
resource, live-recovery, camera approval/control tests; TypeScript/Vite build;
HLS/MJPEG synthetic browser navigation checks; exact R11 source-layer comparison;
installer/checksum/storage/rollback tests with a mocked Docker runtime.
Target-server reproduction and real-camera testing have not been performed.
`);
function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(dir, entry.name); return entry.isDirectory() ? files(file) : [file];
}); }
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files(out).sort().map(file => `${hash(fs.readFileSync(file))}  ${path.relative(out, file).replaceAll('\\', '/')}`).join('\n') + '\n');
run('tar', ['-cf', out + '.tar', '-C', path.dirname(out), name]);
fs.writeFileSync(out + '.tar.sha256', `${hash(fs.readFileSync(out + '.tar'))}  ${name}.tar\n`);
console.log(JSON.stringify({ archive: out + '.tar', baselines }, null, 2));
