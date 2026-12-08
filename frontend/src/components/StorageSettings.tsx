import { useEffect, useState } from "react";
import { api } from "../api";
import { startPolling } from "../poll";
import { databaseCommands, storageCommands } from "./storageCommands";
import "./StorageSettings.css";

type DatabaseInfo = {
  backend: string;
  host: string | null;
  port: number | null;
  name: string | null;
  bundled: boolean;
  status: string;
};

type StorageStatus = {
  label: string;
  kind: string;
  recording_path: string;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  used_percent?: number;
  minimum_free_bytes: number;
  space_available: boolean;
  low_space_warning?: boolean;
  write_verified: boolean | null;
  retention_days: number;
  database?: DatabaseInfo;
};

const size = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

function CommandBox({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="storage-cmd-row">
      <pre>{command}</pre>
      {typeof navigator !== "undefined" && navigator.clipboard && (
        <button
          type="button"
          className="secondary storage-copy-btn"
          onClick={() => {
            void navigator.clipboard.writeText(command).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }).catch(() => {});
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      )}
    </div>
  );
}

export default function StorageSettings({ canConfigure }: { canConfigure: boolean }) {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(false);
  const [dbSetup, setDbSetup] = useState(false);

  const [kind, setKind] = useState("folder");
  const [source, setSource] = useState("");
  const [nfsServer, setNfsServer] = useState("");
  const [nfsExport, setNfsExport] = useState("");
  const [nfsVersion, setNfsVersion] = useState<"4" | "3">("4");
  const [nfsNolock, setNfsNolock] = useState(false);
  const [portable, setPortable] = useState(true);
  const [platform, setPlatform] = useState<"linux" | "windows">("linux");

  const [dbMode, setDbMode] = useState<"nfs" | "folder" | "external">("nfs");
  const [dbNfsServer, setDbNfsServer] = useState("");
  const [dbNfsExport, setDbNfsExport] = useState("");
  const [dbNfsVersion, setDbNfsVersion] = useState<"4" | "3">("4");
  const [dbNfsNolock, setDbNfsNolock] = useState(false);
  const [dbVolume, setDbVolume] = useState("vms-nfs-postgres");
  const [dbHostPath, setDbHostPath] = useState("");
  const [extHost, setExtHost] = useState("");
  const [extPort, setExtPort] = useState("5432");
  const [extDb, setExtDb] = useState("intelligent_vms");
  const [extUser, setExtUser] = useState("vms_admin");

  useEffect(() => {
    return startPolling(async signal => {
      const value = await api<StorageStatus>("/storage", { signal });
      if (!signal.aborted) { setStatus(value); setError(""); }
    }, 5000, reason => setError(reason instanceof Error ? reason.message : "Storage status unavailable"));
  }, []);

  async function check() {
    setBusy(true); setError("");
    try { setStatus(await api<StorageStatus>("/storage/check", { method: "POST" })); }
    catch (reason) { setStatus(null); setError(reason instanceof Error ? reason.message : "Storage check failed"); }
    finally { setBusy(false); }
  }

  const commands = storageCommands(platform, portable, kind, source, {
    server: nfsServer,
    exportPath: nfsExport,
    version: nfsVersion,
    nolock: nfsNolock,
  });

  const dbCmds = databaseCommands(portable, dbMode, {
    nfsServer: dbNfsServer,
    nfsExport: dbNfsExport,
    nfsVersion: dbNfsVersion,
    nfsNolock: dbNfsNolock,
    volumeName: dbVolume,
    hostPath: dbHostPath,
    extHost,
    extPort,
    extDb,
    extUser,
  });

  const usedPercent = status
    ? (status.used_percent ?? (status.total_bytes > 0 ? Math.round((status.used_bytes / status.total_bytes) * 1000) / 10 : 0))
    : 0;

  return (
    <section className="panel operations-panel storage-settings">
      <div className="section-title">
        <div>
          <h2>Recording Storage</h2>
          <p>Connect server disks or NAS / NFS storage for saved videos and Linux database.</p>
        </div>
        <div className="storage-title-actions">
          {canConfigure && (
            <button className="primary" onClick={() => setSetup(!setup)}>
              {setup ? "Close setup" : "Connect / Change Storage"}
            </button>
          )}
          {canConfigure && (
            <button className="secondary" onClick={() => setDbSetup(!dbSetup)}>
              {dbSetup ? "Close Linux DB & NFS" : "Linux DB & NFS"}
            </button>
          )}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      {!status && !error && <p role="status">Loading recording storage…</p>}
      {status && (
        <>
          <p><strong>{status.label}</strong></p>
          <div className="storage-summary">
            <span>Free space<strong>{size(status.free_bytes)}</strong></span>
            <span>Used<strong>{size(status.used_bytes)} ({usedPercent.toFixed(1)}%)</strong></span>
            <span>Total capacity<strong>{size(status.total_bytes)}</strong></span>
            <span>Keep recordings<strong>{status.retention_days} days</strong></span>
          </div>
          <div
            className="storage-bar-track"
            role="progressbar"
            aria-label={`Storage usage ${usedPercent.toFixed(1)}%`}
            aria-valuenow={Math.round(usedPercent)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`storage-bar-fill${!status.space_available ? " critical" : status.low_space_warning ? " warning" : ""}`}
              style={{ width: `${Math.max(2, Math.min(100, usedPercent))}%` }}
            />
          </div>
          <p>Recording folder: <code>{status.recording_path}</code></p>
          {!status.space_available ? (
            <div className="error" role="alert">
              Storage full: free space ({size(status.free_bytes)}) is below the recording reserve ({size(status.minimum_free_bytes)}). Connect NAS storage or free space immediately.
            </div>
          ) : status.low_space_warning ? (
            <div className="storage-warning-banner" role="status">
              Storage getting full ({usedPercent.toFixed(1)}% used, {size(status.free_bytes)} free). Connect NAS storage or review retention before reaching the reserve ({size(status.minimum_free_bytes)}).
            </div>
          ) : (
            <p>Space available for recording. Reserved free space: {size(status.minimum_free_bytes)}.</p>
          )}
          {status.database && (
            <p className="storage-db-status">
              Database:{" "}
              <strong>
                {status.database.backend === "postgresql"
                  ? status.database.bundled
                    ? `Bundled PostgreSQL (${status.database.name ?? "intelligent_vms"})`
                    : `External PostgreSQL (${status.database.host ?? "configured"}:${status.database.port ?? 5432}/${status.database.name ?? ""})`
                  : "Local SQLite"}
              </strong>{" "}
              · Status: <span>{status.database.status === "connected" ? "Connected" : status.database.status}</span>
            </p>
          )}
          {status.write_verified && (
            <p className="success-note" role="status">Write, read and cleanup test passed on the active recording storage.</p>
          )}
        </>
      )}

      {canConfigure && (
        <button className="secondary" disabled={busy} onClick={() => void check()}>
          {busy ? "Testing storage…" : "Test active storage"}
        </button>
      )}

      {setup && canConfigure && (
        <div className="storage-setup">
          <h3>Connect recording storage (NAS / NFS / Disk)</h3>
          <p>
            Attach a mounted NAS share, connect directly via NFS (v4 or v3), use a local RAID/HDD folder, or select an existing Docker volume. Run the generated commands from your VMS installation folder on the server.
          </p>
          <label htmlFor="storage-platform">Server operating system</label>
          <select
            id="storage-platform"
            value={platform}
            onChange={e => {
              const next = e.target.value as "linux" | "windows";
              setPlatform(next);
              if (next === "windows" && kind === "nfs") {
                setKind("folder");
                setSource("");
              }
            }}
          >
            <option value="linux">Linux / Ubuntu (Bash)</option>
            <option value="windows">Windows (PowerShell)</option>
          </select>

          <label htmlFor="storage-kind">Storage connection</label>
          <select
            id="storage-kind"
            value={kind}
            onChange={e => {
              setKind(e.target.value);
              setSource(e.target.value === "nfs" ? "vms-nfs-recordings" : "");
            }}
          >
            <option value="folder">Server folder / mounted NAS</option>
            {platform === "linux" && <option value="nfs">Connect NAS directly using NFS (v4 / v3)</option>}
            <option value="volume">Existing Docker volume (including NFS / SMB)</option>
          </select>

          {kind === "nfs" && platform === "linux" && (
            <>
              <label htmlFor="nfs-server">NAS / NFS server IP or hostname</label>
              <input
                id="nfs-server"
                value={nfsServer}
                onChange={e => setNfsServer(e.target.value)}
                placeholder="192.168.1.50"
                autoComplete="off"
              />
              <label htmlFor="nfs-export">NFS export path</label>
              <input
                id="nfs-export"
                value={nfsExport}
                onChange={e => setNfsExport(e.target.value)}
                placeholder="/volume1/cctv or /cctv_share"
                autoComplete="off"
              />
              <label htmlFor="nfs-version">NFS protocol version</label>
              <select
                id="nfs-version"
                value={nfsVersion}
                onChange={e => setNfsVersion(e.target.value as "4" | "3")}
              >
                <option value="4">NFS v4 (recommended)</option>
                <option value="3">NFS v3 (legacy NAS / OceanStor compatible)</option>
              </select>
              <label>
                <input type="checkbox" checked={nfsNolock} onChange={e => setNfsNolock(e.target.checked)} /> Use nolock mount option (enable if NAS lacks rpc.statd/lockd)
              </label>
              <p className="storage-hint">
                Allow this Linux server IP on the NAS NFS export and grant write permission to UID/GID <code>10001</code> (or create the <code>recordings</code> subfolder writable by 10001). Docker creates and mounts the NFS volume directly.
              </p>
            </>
          )}

          <label htmlFor="storage-source">
            {kind === "folder" ? "Folder on the server" : kind === "nfs" ? "Docker volume name for NFS" : "Existing volume name"}
          </label>
          <input
            id="storage-source"
            type="text"
            maxLength={1024}
            value={source}
            onChange={e => setSource(e.target.value)}
            placeholder={kind === "folder" ? (platform === "linux" ? "/mnt/cctv" : "D:/VMSStorage") : "vms-nfs-recordings"}
            autoComplete="off"
            spellCheck={false}
          />
          <label>
            <input type="checkbox" checked={portable} onChange={e => setPortable(e.target.checked)} /> Offline / portable installation
          </label>

          {platform === "linux" ? (
            kind === "nfs" ? (
              <ol>
                <li>Enable the NFS export on your NAS (Huawei OceanStor, Synology, TrueNAS, or Linux NFS) for this server IP.</li>
                <li>Run the check command below to create/verify the NFS volume and test write access as recorder UID 10001.</li>
                <li>Run the migration command to copy and verify existing recordings, switch the storage mount, and restart recording services. Original files are kept intact.</li>
                <li>Keep this page open: storage capacity refreshes automatically every 5 seconds.</li>
              </ol>
            ) : (
              <ol>
                <li>Mount the new disk or NAS share persistently on Linux (for example <code>/mnt/cctv</code>) and select a dedicated folder on that drive.</li>
                <li>Run the check command below. The helper prepares the <code>recordings</code> subfolder for UID 10001 without altering unrelated permissions.</li>
                <li>Run the migration command to copy and verify existing recordings, switch drives, and restart services. Original files are kept.</li>
                <li>Verify active storage and play an old recording after migration completes.</li>
              </ol>
            )
          ) : (
            <ol>
              <li>Mount the disk/share and create a writable destination folder.</li>
              <li>Test the destination.</li>
              <li>Stop VMS, back up and copy all old storage, keeping its <code>recordings</code> folder structure, database and session secret.</li>
              <li>Apply the connection and start VMS using the same deployment options.</li>
            </ol>
          )}

          {commands ? (
            <>
              <p>1. Test the destination:</p>
              <CommandBox command={commands.check} />
              <p>{platform === "linux" ? "2. Copy existing recordings and switch drives (recording briefly pauses):" : "2. After stopping VMS and preparing the data:"}</p>
              <CommandBox command={commands.apply} />
            </>
          ) : (
            <p className="storage-hint">
              {kind === "nfs"
                ? "Enter a valid NAS IP/hostname, absolute NFS export path (starting with /), and Docker volume name."
                : source.trim()
                  ? "Use an absolute Linux folder path (for example /mnt/cctv2), without commas, double quotes or control characters."
                  : "Enter a folder or volume name to generate your server commands."}
            </p>
          )}

          <p>
            The server command attaches the selected drive or NFS share. Inside Docker, the container mount stays <code>/app/storage/recordings</code> while the storage label above reflects your selected disk/NAS. One recording root is active at a time; S3/bucket URLs cannot be used directly.
          </p>
        </div>
      )}

      {dbSetup && canConfigure && (
        <div className="storage-db-setup">
          <h3>Linux Database &amp; NFS Connection</h3>
          <p>
            Store the bundled PostgreSQL database on a Linux NFS / NAS share (or host folder), or connect this VMS installation to an external Linux PostgreSQL server.
          </p>
          <label htmlFor="db-conn-mode">Database storage / connection mode</label>
          <select
            id="db-conn-mode"
            value={dbMode}
            onChange={e => setDbMode(e.target.value as "nfs" | "folder" | "external")}
          >
            <option value="nfs">Store bundled PostgreSQL on Linux NFS / NAS</option>
            <option value="folder">Store bundled PostgreSQL on mounted Linux folder</option>
            <option value="external">Connect to external Linux PostgreSQL server</option>
          </select>

          {dbMode === "nfs" && (
            <>
              <label htmlFor="db-nfs-server">NAS / NFS server IP or hostname</label>
              <input id="db-nfs-server" value={dbNfsServer} onChange={e => setDbNfsServer(e.target.value)} placeholder="192.168.1.50" autoComplete="off" />
              <label htmlFor="db-nfs-export">NFS export path for database</label>
              <input id="db-nfs-export" value={dbNfsExport} onChange={e => setDbNfsExport(e.target.value)} placeholder="/volume1/vms-postgres" autoComplete="off" />
              <label htmlFor="db-nfs-version">NFS protocol version</label>
              <select id="db-nfs-version" value={dbNfsVersion} onChange={e => setDbNfsVersion(e.target.value as "4" | "3")}>
                <option value="4">NFS v4 (recommended for PostgreSQL locking)</option>
                <option value="3">NFS v3</option>
              </select>
              <label>
                <input type="checkbox" checked={dbNfsNolock} onChange={e => setDbNfsNolock(e.target.checked)} /> Use nolock mount option
              </label>
              <label htmlFor="db-nfs-volume">Docker volume name for PostgreSQL</label>
              <input id="db-nfs-volume" value={dbVolume} onChange={e => setDbVolume(e.target.value)} placeholder="vms-nfs-postgres" autoComplete="off" />
              <p className="storage-hint">
                Ensure the NFS export grants read/write access to PostgreSQL UID/GID <code>70</code> (<code>no_root_squash</code> or pre-owned by UID 70) and uses an empty directory before migration.
              </p>
            </>
          )}

          {dbMode === "folder" && (
            <>
              <label htmlFor="db-host-path">Linux folder / mounted NAS path for PostgreSQL</label>
              <input id="db-host-path" value={dbHostPath} onChange={e => setDbHostPath(e.target.value)} placeholder="/mnt/nas-db/postgres" autoComplete="off" />
              <p className="storage-hint">
                Use a dedicated empty directory on a mounted Linux filesystem or NFS mount. Ownership will be verified for PostgreSQL UID <code>70</code>.
              </p>
            </>
          )}

          {dbMode === "external" && (
            <>
              <label htmlFor="db-ext-host">External Linux PostgreSQL host / IP</label>
              <input id="db-ext-host" value={extHost} onChange={e => setExtHost(e.target.value)} placeholder="10.75.94.20" autoComplete="off" />
              <label htmlFor="db-ext-port">PostgreSQL port</label>
              <input id="db-ext-port" value={extPort} onChange={e => setExtPort(e.target.value)} placeholder="5432" autoComplete="off" />
              <label htmlFor="db-ext-name">Database name</label>
              <input id="db-ext-name" value={extDb} onChange={e => setExtDb(e.target.value)} placeholder="intelligent_vms" autoComplete="off" />
              <label htmlFor="db-ext-user">Database username</label>
              <input id="db-ext-user" value={extUser} onChange={e => setExtUser(e.target.value)} placeholder="vms_admin" autoComplete="off" />
              <p className="storage-hint">
                The script prompts securely for the database password on the server terminal (never entered on the website or stored in command history).
              </p>
            </>
          )}

          {dbCmds ? (
            <>
              <p>1. Test PostgreSQL destination / connection:</p>
              <CommandBox command={dbCmds.check} />
              <p>{dbMode === "external" ? "2. Apply external PostgreSQL configuration and restart VMS:" : "2. Copy PostgreSQL data to the new storage and restart VMS:"}</p>
              <CommandBox command={dbCmds.apply} />
            </>
          ) : (
            <p className="storage-hint">Fill in the Linux database connection fields above to generate commands.</p>
          )}
        </div>
      )}
    </section>
  );
}
