import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const out = path.resolve('releases/vms-ui-simple-20261203');
if (fs.existsSync(out) || fs.existsSync(out + '.tar')) throw new Error('Output exists; preserve it.');
fs.mkdirSync(out, { recursive: true });
fs.cpSync('frontend/dist', path.join(out, 'dist'), { recursive: true });
fs.copyFileSync('deployment/portable/apply-ui-simple.sh', path.join(out, 'apply.sh'));
fs.writeFileSync(path.join(out, 'README.txt'), `Offline frontend update: removes My saved layouts and Bookmarks panels.
Normal camera grid controls, recording playback, playback speed, clips and downloads remain.
This combined update supports either original r3 Linux or the prior no-layouts update.
You do not need to install the prior update first.
Built from the current frontend source; the complete compiled frontend is included.
No backend image, schema, recording or account changes. Saved layouts/bookmarks remain in the database.

Copy vms-ui-simple-20261203.tar and its .sha256 to the Ubuntu user's home directory.
Run:
  cd ~
  sha256sum -c vms-ui-simple-20261203.tar.sha256
  tar -xf vms-ui-simple-20261203.tar
  sudo bash ~/vms-ui-simple-20261203/apply.sh ~/Intelligent-VMS-review-20261203-portable-r3-linux

Then press Ctrl+Shift+R in the browser. The web container restarts; live browser sessions briefly disconnect.
Recorder/database services are not restarted. Docker Engine and Compose must already work.
Keep ui-simple-20261203 inside the installation: it supplies the persistent web asset mount.
The original package checksum will report a changed compose.production.yml after customization;
do not bypass image archive verification or rewrite the original trusted checksum manifest.

Rollback: copy the exact compose.production.yml.before-simple-ui.TIMESTAMP file reported
by the updater back to compose.production.yml in the installation. Then run:
  sudo docker compose --env-file .env.production -f compose.production.yml -f compose.bundled-db.yml up -d --no-deps --no-build --pull never nginx
Refresh the browser. No volumes need to be removed.

Validation: TypeScript and Vite production build passed. Bash syntax and Compose overlay
transformation checked. Actual deployment has not been tested: local Docker Engine is unavailable.
`);
const files = [];
function walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  const p = path.join(dir, entry.name);
  if (entry.isDirectory()) walk(p); else files.push(p);
} }
walk(out);
const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(path.join(out, 'SHA256SUMS'), files.sort().map(p => `${hash(p)}  ${path.relative(out, p).replaceAll('\\', '/')}`).join('\n') + '\n');
execFileSync('tar', ['-cf', out + '.tar', '-C', path.dirname(out), path.basename(out)]);
fs.writeFileSync(out + '.tar.sha256', `${hash(out + '.tar')}  ${path.basename(out)}.tar\n`);
console.log(out + '.tar');
