// Small, exact-baseline R11 hotfix; includes the R12 UI changes cumulatively.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync as run } from 'node:child_process';
const archive = process.argv[2] || 'releases/vms-server-update-20261206-r11/images.tar';
const name = 'vms-camera-storage-update-20261207-r15';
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
const previous = JSON.parse(fs.readFileSync('releases/vms-camera-resource-update-20261207-r13/BASELINE.json', 'utf8'));
const capacity = JSON.parse(fs.readFileSync('releases/vms-camera-capacity-update-20261207-r14/BASELINE.json', 'utf8'));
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
    if (changed.has(local)) baselines[local] = { before: hash(original), previous: previous.files[local].after, capacity: capacity.files[local].after, after: hash(lf(fs.readFileSync(local))) };
  }
}
if (Object.keys(baselines).length !== 2) throw Error('Incomplete R11 baseline verification.');
if (!fs.existsSync('frontend/dist/index.html')) throw Error('Build the frontend first.');
fs.mkdirSync(out, { recursive: true });
fs.cpSync('frontend/dist', path.join(out, 'dist'), { recursive: true });
for (const file of changed) fs.writeFileSync(path.join(out, path.basename(file)), lf(fs.readFileSync(file)));
fs.writeFileSync(path.join(out, 'apply.sh'), lf(fs.readFileSync('deployment/portable/apply-storage-update.sh')));
fs.writeFileSync(path.join(out, 'capacity-plan.sh'), lf(fs.readFileSync('deployment/portable/capacity-plan.sh')));
for (const file of ['configure-storage.sh','storage-switch.sh','storage-migrate.py'])
  fs.writeFileSync(path.join(out, file), lf(fs.readFileSync('deployment/portable/' + file)).replace(/^\uFEFF/, ''));
fs.writeFileSync(path.join(out, 'BASELINE.json'), JSON.stringify({ image: 'intelligent-vms-api:server-r11', files: baselines }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'README.txt'), `R15 server-drive/storage migration + combined camera fixes

Storage fix:
- Recording Storage now defaults to Linux/Bash commands for the Ubuntu server.
- The server helper prepares the recordings subdirectory for UID 10001, probes
  write/read access, and supports --migrate to copy, verify, switch and restart.
- Existing storage selection is resolved correctly, including previous drive
  changes. Bind folders and existing Docker volumes are supported.
- Old files are retained, source is mounted read-only during copy, conflicts and
  insufficient space abort the switch. Failed copy/startup restores old storage.
- Storage status refreshes automatically; the label shows the selected host path.
  The internal /app/storage/recordings path normally stays the same inside Docker.

After applying THIS update, run these commands from the EXISTING installation:
  sudo bash ./configure-storage.sh --host-path /mnt/NEW-DRIVE/VMS --check-only
  sudo bash ./configure-storage.sh --host-path /mnt/NEW-DRIVE/VMS --migrate
Replace /mnt/NEW-DRIVE/VMS with your EXISTING folder on the mounted server drive.
No drive is formatted or OS-mounted by this helper. It pauses only previously
running storage services (API/recorder/retention and optional storage workers),
copies and verifies all storage files, then restarts those services. The database
volume and session secret stay unchanged; old recordings keep relative paths.
Migration can take a long time for a large archive. Keep the command running.
No footage is deleted. Keep the old storage until old playback is verified.
The web page generates these commands but cannot mount host drives by itself.
Windows/PowerShell command generation remains available in the OS dropdown.

For an existing R11 portable Linux installation, with or without R12/R13/R14.
All earlier application fixes are included. Use this TAR instead of those updates.

Fixes:
- The portable configure script did not write camera-count settings, causing
  Compose to silently fall back to 16 cameras/recorders despite free resources.
- This installer migrates missing/legacy-default count caps (16) to 0 (no count
  cap). Explicit custom limits other than 16 are preserved and shown in the UI.
- Missing/legacy CPU quotas (API 2, recorder 4 cores) and RAM ceilings (768m/2g)
  become host-aware ceilings: API 1-4 cores and 512-2048 MiB; recorder 70% of
  logical CPUs and 37.5% of host RAM. Limits are ceilings, not reservations.
  Example: 46-core/64-GiB host -> API 4 CPU/2048m, recorder 32 CPU/24576m.
  OS, media and database retain headroom. Explicit custom CPU/RAM values stay.
- Dashboard shows configured camera/recorder caps and API cgroup CPU/RAM limits,
  separately from host usage. Low host usage does not imply a free count slot.
- Reclaimable inactive recording-file cache no longer falsely counts as cgroup
  application RAM pressure. Real host/container memory limits still apply.
- API retries queued camera admission every 15 seconds in MediaMTX mode too,
  independently of recorder supervision, while respecting guards/count limits.
- Waiting tiles show whether capacity, resource pressure or monitoring blocks
  admission. Real shortages still require capacity/storage/monitoring recovery.
- Camera click opens that camera's recordings; app-page switches retain players.

This is a small source/compiled-UI hotfix, NOT a full image/dependency upgrade.
Installer verifies known R11/R13/R14 API/recorder file hashes before changing Compose.
No internet, docker load or build is required. No database migrations.
Only the six listed capacity settings are migrated; other settings, credentials,
accounts and footage are retained. Original Compose AND environment are backed up.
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
Review System > Server Health for camera caps and API container limits. The updater
prints chosen capacity settings without printing credentials. Custom limits
remain unchanged; genuine pressure/storage/monitoring problems still block new
work and display a reason. Docker VM resources (if applicable) cannot exceed the
VM allocation; this update does not alter Docker Desktop/VM settings.
Do not delete update-camera-storage-20261207-r15 inside
the installation: containers mount these files. Keep earlier update folders too.

Update rollback: installer prints compose.production.yml.before-storage-r15.* backup.
Copy that exact backup over compose.production.yml AND restore the printed
.env.production.before-storage-r15.* backup over .env.production. Restore the old
storage helper files from the printed storage-tools.before-r15.* directory if
needed (missing-* markers mean a helper did not exist before). Then run:
  sudo bash -c 'source ./common.sh; compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 recording-api rtsp-recorder nginx'
Then refresh. No volumes or recordings need to be deleted. Failed startup attempts
this rollback automatically. Original package checksum manifest remains unchanged.

Validation: reproducible failing-before/passing-after RAM/admission tests;
resource, live-recovery, camera approval/control tests; TypeScript/Vite build;
HLS/MJPEG synthetic browser navigation checks; exact R11 source-layer comparison;
installer/checksum/storage/rollback tests with a mocked Docker runtime; low-host
load/camera-cap and cgroup-quota regressions; host-capacity migration checks.
Storage validation: copy/verify/resume, conflicts, insufficient space, partial
copy failure, Linux command generation, storage API permissions and status;
mocked server switch success/failure/rollback checks. Actual server disk migration
and target-server/real-camera testing have not been performed locally.
`);
function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(dir, entry.name); return entry.isDirectory() ? files(file) : [file];
}); }
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files(out).sort().map(file => `${hash(fs.readFileSync(file))}  ${path.relative(out, file).replaceAll('\\', '/')}`).join('\n') + '\n');
run('tar', ['-cf', out + '.tar', '-C', path.dirname(out), name]);
fs.writeFileSync(out + '.tar.sha256', `${hash(fs.readFileSync(out + '.tar'))}  ${name}.tar\n`);
console.log(JSON.stringify({ archive: out + '.tar', baselines }, null, 2));
