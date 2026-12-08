// Exact-baseline R11 hotfix; includes cumulative R12-R15 + recording reliability, 30-min clip assembly, and NAS/NFS/DB fixes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync as run } from 'node:child_process';
const archive = process.argv[2] || 'releases/vms-server-update-20261206-r11/images.tar';
const name = 'vms-camera-recording-update-20261207-r16';
const out = path.resolve('releases', name);
if (fs.existsSync(out) || fs.existsSync(out + '.tar')) throw Error('Output exists; preserve the existing release.');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const lf = data => data.toString('utf8').replaceAll('\r\n', '\n');
const extract = file => run('tar', ['-xOf', archive, file], { maxBuffer: 32 * 1024 * 1024 });
const manifest = JSON.parse(extract('manifest.json')).find(entry => entry.RepoTags?.includes('intelligent-vms-api:server-r11'));
if (!manifest) throw Error('Expected original R11 API image archive.');
const config = JSON.parse(extract(manifest.Config));
const history = config.history.filter(entry => !entry.empty_layer);
const changed = new Set([
  'backend/app/main.py',
  'backend/app/services/resource_guard.py',
  'backend/app/services/rtsp.py',
  'backend/app/services/recordings.py',
  'backend/app/services/storage.py',
  'services/recording_engine/rtsp_recorder.py',
  'services/recording_engine/retention.py',
]);
const baselines = {};
const previous = JSON.parse(fs.readFileSync('releases/vms-camera-resource-update-20261207-r13/BASELINE.json', 'utf8'));
const capacity = JSON.parse(fs.readFileSync('releases/vms-camera-capacity-update-20261207-r14/BASELINE.json', 'utf8'));
const storageRel = JSON.parse(fs.readFileSync('releases/vms-camera-storage-update-20261207-r15/BASELINE.json', 'utf8'));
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
    if (changed.has(local)) {
      baselines[local] = {
        before: hash(original),
        ...(previous.files[local]?.after ? { previous: previous.files[local].after } : {}),
        ...(capacity.files[local]?.after ? { capacity: capacity.files[local].after } : {}),
        ...(storageRel.files[local]?.after ? { storage: storageRel.files[local].after } : {}),
        after: hash(lf(fs.readFileSync(local))),
      };
    }
  }
}
if (Object.keys(baselines).length !== changed.size) throw Error('Incomplete R11 baseline verification.');
if (!fs.existsSync('frontend/dist/index.html')) throw Error('Build the frontend first.');
fs.mkdirSync(out, { recursive: true });
fs.cpSync('frontend/dist', path.join(out, 'dist'), { recursive: true });
for (const file of changed) fs.writeFileSync(path.join(out, path.basename(file)), lf(fs.readFileSync(file)));
fs.writeFileSync(path.join(out, 'apply.sh'), lf(fs.readFileSync('deployment/portable/apply-recording-update.sh')));
for (const file of ['capacity-plan.sh', 'recording-capacity.sh', 'configure-storage.sh', 'configure-nfs-storage.sh', 'configure-db-storage.sh', 'storage-common.sh', 'storage-switch.sh', 'storage-migrate.py', 'diagnose-recording.sh'])
  fs.writeFileSync(path.join(out, file), lf(fs.readFileSync('deployment/portable/' + file)).replace(/^\uFEFF/, ''));
fs.writeFileSync(path.join(out, 'BASELINE.json'), JSON.stringify({ image: 'intelligent-vms-api:server-r11', files: baselines }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'README.txt'), `R16 recording reliability, 30-min clip consistency, storage alerts + NAS/NFS/DB setup

Fixes included:
- Online cameras no longer stay stuck in Waiting/offline/connecting:
  * Increases recorder PID/thread ceiling to 4096 and bounds FFmpeg threads per camera.
  * Isolates per-camera stop/cleanup, MediaMTX reconciliation, and recovery into non-blocking workers so one camera never stalls other cameras.
  * Batches MediaMTX reconciliation to 1 API call instead of 60+ per cycle.
  * Adds automatic video-only fallback when a camera audio stream fails or crashes FFmpeg.
  * Storage usage >= 75-85% emits a proactive storage_low alert without blocking online cameras into Waiting/resource_limited until free space truly reaches MIN_FREE_BYTES.
  * Retention wakes up promptly when space drops below high-water mark so old clips prune before recording pauses.
- Strict 30-minute (1800s) recording clip consistency:
  * Adds timestamp normalization flags in FFmpeg stream copy and increases MediaMTX read/queue resilience.
  * Accumulates and stream-copy concatenates transient partial segments across brief drops into clean 30-minute clips instead of saving 8-minute or few-second fragments.
- Disk Storage & NAS/NFS/Linux DB page:
  * Adds NFS v4 and NFS v3 (with optional nolock) directly in Recording Storage for Linux NAS (OceanStor / Synology / TrueNAS / Linux NFS).
  * Adds Linux Database & NFS Connection tools (configure-db-storage.sh) to store bundled PostgreSQL on Linux NFS/folder or connect an external Linux PostgreSQL host.

Upload this TAR and its .sha256 file to the server, then:
  sha256sum -c ${name}.tar.sha256
  tar -xf ${name}.tar
  sudo bash ${name}/apply.sh /absolute/path/to/existing-installation
`);
function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(dir, entry.name); return entry.isDirectory() ? files(file) : [file];
}); }
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files(out).sort().map(file => `${hash(fs.readFileSync(file))}  ${path.relative(out, file).replaceAll('\\', '/')}`).join('\n') + '\n');
run('tar', ['-cf', out + '.tar', '-C', path.dirname(out), name]);
fs.writeFileSync(out + '.tar.sha256', `${hash(fs.readFileSync(out + '.tar'))}  ${name}.tar\n`);
console.log(JSON.stringify({ archive: out + '.tar', baselines }, null, 2));
