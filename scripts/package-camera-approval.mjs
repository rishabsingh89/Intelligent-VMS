import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
const name = 'vms-camera-wall-20261204-r9';
const out = path.resolve('releases', name);
if (fs.existsSync(out) || fs.existsSync(out+'.tar')) throw new Error('Preserve existing release; use a new revision.');
const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.mkdirSync(out,{recursive:true});
for (const [from,to] of [['backend/app','app'],['backend/migrations','migrations'],['services/recording_engine','recording_engine'],['frontend/dist','dist']]) {
  fs.cpSync(from,path.join(out,to),{recursive:true,filter:p=>!p.split(path.sep).includes('__pycache__')&&!p.endsWith('.pyc')});
}
fs.writeFileSync(path.join(out,'apply.sh'),fs.readFileSync('deployment/portable/apply-camera-approval.sh','utf8').replaceAll('\r\n','\n'));
fs.writeFileSync(path.join(out,'README.txt'), `Camera wall and management — cumulative offline update for portable r3, live r1, city-cameras r2 and camera-wall r3/r4/r5/r6/r7/r8.

Live preview: a failed substream can fall back to the main stream without restarting the recorder. HTTP errors are shown on the tile. If all tiles show 403, check preview permissions and System Monitor for resource pressure. For 502/503 check the media service and reverse proxy.

Saved Videos loads the selected clip independently of the camera inventory, shows cameras recording now, and automatically opens prepared clips.

Clean live wall: responsive widescreen tiles, no stop, snapshot or WebRTC controls.
Adding an RTSP camera starts live view and recording by default; no Start click is needed. An admitted camera retries automatically if the media server is temporarily unavailable.
For CP Plus RealMonitor use the CP Plus profile, camera IP, RTSP port, credentials
and NVR channel; leave substream unchecked unless the device provides one.
Other models can use their manufacturer-provided RTSP link. Edit > Camera connection
changes the IP while retaining camera ID, history, port and stream paths.
Hardware/network connectivity still needs to be checked on site.

Saved Videos and playback now show the camera's current name even for older
recordings. Search accepts the current camera name or the original filename.
Media files and playback URLs are not renamed. Recordings without a current
camera keep their original filename in the library.

Desktop: drag the video tile or a camera from the list onto another tile.
Touch: drag the arrow handle, or tap it and then the destination tile.
Keyboard: activate Move, then activate Place here on the destination. The order is
saved for your account in this browser, across page changes and reloads.
Reset tiles restores the default order. In Live View choose a location to see
all its cameras, with normal page controls for large sites. In Manage Cameras,
Edit changes the camera name, location and recording settings; Delete asks for
confirmation. The dashboard line shows measured online counts during this sign-in.

Camera managers can save literal-IP RTSP cameras across networks without editing
VMS_CAMERA_NETWORKS for each camera. Saving approves the exact main/substream URL.
Approval is keyed, scoped to the camera, and stored in the shared database. Both
API and recorder use it. Changed source URLs cannot reuse an old approval.
Loopback, link-local, multicast, reserved, mapped IPv6, configured control subnets,
and resolved database/media/cache/local-host destinations cannot be newly approved.
Hostnames are not accepted (DNS pinning is not implemented). Network/VPN access
and valid RTSP credentials are still required. Save is NOT a connection test;
check live video and recording after adding. Existing cameras keep their
configured network policy; existing approvals are not backfilled automatically.

Copy this TAR and checksum to server home. Run:
  cd ~
  sha256sum -c ${name}.tar.sha256
  tar -xf ${name}.tar
  sudo bash ~/${name}/apply.sh /home/vms/Intelligent-VMS-review-20261203-portable-r3-linux

Use the existing installation path if different. The updater checks the old API
baseline, verifies package files, and creates a new additive approval table via
recording-init BEFORE activating code. It preserves accounts/config/recordings.
API, RECORDER and nginx restart: live viewing and recording briefly interrupt.
Database and retention containers are not restarted. No Docker image downloads
or dependency installs are needed. Keep the installed update directory; code
and web assets are mounted read-only from it. Do not rerun after an error without
reviewing output. Never remove Docker volumes. Existing old update files remain.

After update: Ctrl+Shift+R, check the wall order after navigation, and check the
location filter and camera row actions. For a camera connectivity check,
observe live video for 60 seconds, then verify recorded playback. Try a viewer
account to confirm it cannot add cameras. Saving an unreachable camera is allowed
but it cannot display/record until its network/RTSP details work.

Rollback: copy the exact printed compose.production.yml.before-camera-approval.*
backup over compose.production.yml in the installation, then from that folder:
  sudo bash -c 'source ./common.sh; compose up -d --no-deps --no-build --pull never --wait recording-api rtsp-recorder nginx'
The additive approval table stays. Old code cannot use new out-of-CIDR approvals;
those cameras will stop under the old allowlist until their networks are allowed.

Validation: local automated tests and frontend build only. Docker Engine is not
available locally; Ubuntu/PostgreSQL deployment and real cameras need server
verification. Not a dependency/OS image upgrade. Prior review limitations remain.
`);
function walk(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const p=path.join(dir,e.name);return e.isDirectory()?walk(p):[p];}); }
fs.writeFileSync(path.join(out,'SHA256SUMS'),walk(out).sort().map(p=>`${hash(p)}  ${path.relative(out,p).replaceAll('\\','/')}`).join('\n')+'\n');
execFileSync('tar',['-cf',out+'.tar','-C',path.dirname(out),name]);
fs.writeFileSync(out+'.tar.sha256',`${hash(out+'.tar')}  ${name}.tar\n`);
console.log(out+'.tar');
