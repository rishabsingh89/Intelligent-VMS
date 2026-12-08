# Intelligent VMS — Ubuntu 22.04

Native Bash. No PowerShell, Windows or WSL required on the server.
INTERNAL REVIEW candidate: retain included licensing, validation and sizing documents.

## Install prerequisites once (skip Docker setup if already installed)

Ubuntu 22.04 amd64/x86-64 is required by the bundled images. Internet is needed only
for prerequisites. On an offline server, provision these packages/dependencies first.
Keep existing Docker installations and their data; do not uninstall/reset them.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl jq openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu jammy stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

## Simple installation

Copy the Linux TAR and adjacent checksum file to your Ubuntu home directory:

```bash
cd ~
sha256sum -c Intelligent-VMS-review-20261203-portable-r3-linux.tar.sha256
tar -xf Intelligent-VMS-review-20261203-portable-r3-linux.tar
cd ~/Intelligent-VMS-review-20261203-portable-r3-linux
chmod +x ./*.sh
sudo ./install.sh --self-signed
sudo ./start.sh
sudo ./status.sh
```

Enter an administrator username, 12+ character password, and actual camera CIDRs
(example: 192.168.1.0/24). Open https://localhost:8443/ on the server.

For access from another computer, use this installation command **instead**,
replacing the example IP with your actual server IP:

```bash
sudo ./install.sh --self-signed --public-host 192.168.1.50 --bind-address 0.0.0.0
sudo ./start.sh
```

Open https://192.168.1.50:8443/ and expect a self-signed certificate warning.
Allow TCP 8443 and UDP 8189 from your trusted LAN with Docker-aware firewall rules;
do not assume UFW alone restricts Docker published ports. Database/cache ports are private.
For trusted TLS use `--tls-directory /secure/vms-tls` instead of `--self-signed`,
with `--public-host vms.example.com`. Supply matching fullchain.pem and privkey.pem.

Existing configuration/TLS is never overwritten by install. Resume an existing
deployment with start.sh in its original directory. Do not run two copies with
the same project/volume names. Preserve .env.production and VMS_SESSION_SECRET.

## Management

```bash
sudo ./stop.sh
sudo ./start.sh
sudo ./status.sh
sudo ./import-images.sh
```

Stop retains containers/data. Start forbids pulls/builds. Import verifies SHA256SUMS
(including images.tar), refuses conflicting existing tags and checks imported IDs.
Trust the sender's outer checksum; checksums alone do not authenticate a sender.
The original 85% RAM guard applies to install/import/start/backup/restore.
Private event/error logs: logs/management.log. No passwords are logged.

## Configuration

configure.sh accepts --tls-directory, --bundled-db, --public-host and --bind-address.
Without --bundled-db it prompts for existing external PostgreSQL settings. Use a
host reachable from Docker, not container localhost. The bundled DB overlay loads
only when POSTGRES_HOST is postgres. External DB backup needs a coordinated DBA procedure.

All original Compose options remain available through .env.production: HTTPS port,
camera CIDRs, retention, segment duration, CPU/RAM limits, concurrency, network subnet
and named volumes. Edit deliberately with `sudo nano .env.production`.
Default project: intelligent-vms; volumes: intelligent-vms-postgres,
intelligent-vms-recordings, intelligent-vms-redis. Separate deployments need unique
names and control subnets. The r3 review package defaults to 16 active recorders;
adjust VMS_MAX_RECORDERS to a tested capacity for your server.
AI is not bundled. Refer to hardware sizing; no 60-camera throughput guarantee.
Startup runs original migrations and services, including configured retention.
Management scripts do not delete existing data; normal application retention still
applies while running. Never reset volumes to fix an installation failure.

## Optional recording disk/NAS

Mount the disk/NAS persistently first. Give UID/GID 10001 write access to the selected
directory without recursively changing unrelated data.

```bash
sudo ./configure-storage.sh --host-path /mnt/vms-storage --check-only
sudo ./stop.sh
# Back up and copy existing storage, preserving recordings directory and ownership.
sudo ./configure-storage.sh --host-path /mnt/vms-storage --data-ready
sudo ./start.sh
```

Use --volume-name NAME for an existing Docker volume, or --env-file PATH for an
alternate environment file. Check-only writes/reads/deletes only a temporary probe
as UID 10001. Applying requires stopped services and backs up old configuration.
All management scripts honor storage.local.json. No recordings are copied/deleted.
Keep old storage until playback works. Cloud bucket URLs are not supported.

## Optional private backup/restore

```bash
sudo ./backup.sh --destination /secure/new-vms-backup
sudo ./start.sh
```

Backup stops writers and leaves services stopped. It streams a PostgreSQL 18 dump,
archives recordings, and saves private configuration/checksums. Protect/encrypt this
confidential backup. TLS keys and cache are not transferred. An alternate source
can be selected with --source-environment /path/to/source.env; restart it with its
original launcher. Bundled postgres and validation-db service names are supported.

On a freshly configured destination **before first start**, select storage then:

```bash
sudo ./restore.sh --source /secure/new-vms-backup
sudo ./start.sh
```

Type RESTORE to confirm. Only empty destination DB/storage with no deployment
containers is accepted. All three backup checksums and tar paths/types are checked.
The source session secret and original accounts are restored; destination DB/TLS/
network settings stay. Original PowerShell backup manifests are accepted. A partial
failure needs investigation; no automatic data deletion occurs. Review restored
camera addresses before starting. Restore is not an upgrade operation.

## Verification

See LINUX-VALIDATION.md for executed checks. Syntax/mocked tests do not prove a
successful installation. On the server verify container health, /api/version,
/api/health, login, recording and playback. Physical cameras, NAS, Ubuntu host
networking and full backup/restore require target-server validation. Existing
VALIDATION documents describe shipped images, not a completed Ubuntu installation.
