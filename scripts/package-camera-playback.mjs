import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const name = 'vms-camera-playback-update-20261207-r12';
const out = path.resolve('releases', name);
if (!fs.existsSync('frontend/dist/index.html')) throw Error('Run the frontend production build first.');
if (fs.existsSync(out) || fs.existsSync(out + '.tar')) throw Error('Output exists; preserve the existing release.');
fs.mkdirSync(out, { recursive: true });
fs.cpSync('frontend/dist', path.join(out, 'dist'), { recursive: true });
fs.writeFileSync(path.join(out, 'apply.sh'), fs.readFileSync('deployment/portable/apply-camera-playback.sh', 'utf8').replaceAll('\r\n', '\n'));
fs.writeFileSync(path.join(out, 'README.txt'), `R12 camera playback/navigation hotfix (frontend only)

Changes:
- Click a live camera tile, or its Recordings button, to open ONLY that camera's recordings.
- Existing date/search/status filters are cleared for this camera navigation.
- Live players stay mounted when moving to other app pages and returning.
- Hidden pages/background browser tabs do not trigger false frozen-preview recovery.
- Drag, fullscreen and right-click actions remain separate from recording navigation.
- Sign-out still releases live players; real camera/network failures still retry.

For an ALREADY INSTALLED portable Linux deployment (including server R11).
This is NOT the full R11 update and does not replace missing backend/media fixes.
Includes only compiled frontend assets, this installer and checksums. No API,
database schema, images, secrets, camera configuration or footage is shipped.
No Docker build/load, internet, backend/recorder/database restart is required.

Upload this TAR and its .sha256 file to the server, then:
  sha256sum -c ${name}.tar.sha256
  tar -xf ${name}.tar
  sudo bash ${name}/apply.sh /absolute/path/to/existing-installation

Replace the LAST path with your EXISTING configured installation directory.
For example: ~/Intelligent-VMS-review-20261203-portable-r3-linux
Do not use the extracted update folder as the installation directory.
After applying, press Ctrl+Shift+R ONCE to load the updated frontend.
Subsequent app-page switches keep live connections. A full browser reload or
sign-out still closes players as expected; actual network failures may reconnect.
The web container briefly restarts; recording continues independently.
Do not delete update-camera-playback-20261207-r12 inside the installation.
Original package checksums may flag customized Compose; retain the original manifest.

Rollback:
Installer prints an exact compose.production.yml.before-camera-playback-r12.* backup.
Copy that backup over compose.production.yml inside the existing installation.
From that installation, run:
  sudo bash -c 'source ./common.sh; compose up -d --no-deps --no-build --pull never --wait --wait-timeout 90 nginx'
Then refresh the browser. No volumes or recordings need to be removed.

Validation: TypeScript/Vite production build; live preview recovery unit tests;
camera-wall rendering tests; synthetic browser checks for HLS/MJPEG camera-scoped
navigation, retained media elements, drag, keyboard access, permissions, sign-out;
installer syntax, mount preservation, checksums and rollback with a mocked runtime.
Real-camera and target-server deployment testing has not been performed locally.
`);
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? files(file) : [file];
}); }
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files(out).sort().map(file => `${hash(file)}  ${path.relative(out, file).replaceAll('\\', '/')}`).join('\n') + '\n');
execFileSync('tar', ['-cf', out + '.tar', '-C', path.dirname(out), name]);
fs.writeFileSync(out + '.tar.sha256', `${hash(out + '.tar')}  ${name}.tar\n`);
console.log(out + '.tar');
