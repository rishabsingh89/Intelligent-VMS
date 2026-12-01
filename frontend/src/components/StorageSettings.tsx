import { useEffect, useState } from "react";
import { api } from "../api";
import "./StorageSettings.css";

type StorageStatus = {
  label: string; kind: string; recording_path: string; total_bytes: number;
  used_bytes: number; free_bytes: number; minimum_free_bytes: number;
  space_available: boolean; write_verified: boolean | null; retention_days: number;
};
const size = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export default function StorageSettings({ canConfigure }: { canConfigure: boolean }) {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(false);
  const [kind, setKind] = useState("folder");
  const [source, setSource] = useState("");
  const [portable, setPortable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api<StorageStatus>("/storage").then(value => { if (!cancelled) setStatus(value); })
      .catch(reason => { if (!cancelled) setError(reason.message); });
    return () => { cancelled = true; };
  }, []);
  async function check() {
    setBusy(true); setError("");
    try { setStatus(await api<StorageStatus>("/storage/check", { method: "POST" })); }
    catch (reason) { setStatus(null); setError(reason instanceof Error ? reason.message : "Storage check failed"); }
    finally { setBusy(false); }
  }
  const validSource = source.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(source);
  const argument = `'${source.trim().replaceAll("'", "''")}'`;
  const command = `${portable ? "./" : "./scripts/"}configure-storage.ps1 -${kind === "folder" ? "HostPath" : "VolumeName"} ${argument}`;
  return <section className="panel operations-panel storage-settings">
    <div className="section-title"><div><h2>Recording Storage</h2><p>Connect server disks or network storage for saved videos.</p></div>
      {canConfigure && <button className="primary" onClick={() => setSetup(!setup)}>{setup ? "Close setup" : "Connect / Change Storage"}</button>}</div>
    {error && <div className="error" role="alert">{error}</div>}
    {!status && !error && <p role="status">Loading recording storage…</p>}
    {status && <>
      <p><strong>{status.label}</strong></p>
      <div className="storage-summary"><span>Free space<strong>{size(status.free_bytes)}</strong></span><span>Total capacity<strong>{size(status.total_bytes)}</strong></span><span>Keep recordings<strong>{status.retention_days} days</strong></span></div>
      <p>Recording folder: <code>{status.recording_path}</code></p>
      <p>{status.space_available ? "Space available for recording." : "Low storage: free space is below the recording reserve."} Reserved free space: {size(status.minimum_free_bytes)}.</p>
      {status.write_verified && <p className="success-note" role="status">Write, read and cleanup test passed on the active recording storage.</p>}
    </>}
    {canConfigure && <button className="secondary" disabled={busy} onClick={() => void check()}>{busy ? "Testing storage…" : "Test active storage"}</button>}
    {setup && canConfigure && <div className="storage-setup">
      <h3>Connect storage on the server</h3>
      <p>Use a local HDD/SSD, RAID folder, a mounted NAS share, or an existing Docker storage volume. Run the commands below in PowerShell on the installed server.</p>
      <label htmlFor="storage-kind">Storage connection</label><select id="storage-kind" value={kind} onChange={e => { setKind(e.target.value); setSource(""); }}><option value="folder">Server folder / mounted NAS</option><option value="volume">Existing Docker volume (including NFS / SMB)</option></select>
      <label htmlFor="storage-source">{kind === "folder" ? "Folder on the server" : "Existing volume name"}</label><input id="storage-source" type="text" maxLength={1024} value={source} onChange={e => setSource(e.target.value)} placeholder={kind === "folder" ? "D:/VMSStorage or /mnt/cctv" : "vms-recordings-nas"} autoComplete="off" spellCheck={false} />
      <label><input type="checkbox" checked={portable} onChange={e => setPortable(e.target.checked)} /> Offline / portable installation</label>
      <ol><li>Mount the disk/share on the server and create the destination folder. The recorder service must have write permission.</li><li>Run the connection test below.</li><li>Stop the VMS stack. Back up and copy the complete existing storage to the new destination, keeping its <code>recordings</code> folder structure. Keep the database and session secret.</li><li>Apply the connection, then start VMS using the same deployment options. Click Test active storage here and check an old recording.</li></ol>
      {validSource ? <><p>1. Test the destination:</p><pre>{command} -CheckOnly</pre><p>2. After stopping VMS and preparing the data:</p><pre>{command} -DataReady</pre></> : <p>Enter a folder or volume name to generate your server commands.</p>}
      <p>The website cannot attach server disks directly. Changes take effect after the server command and restart. One recording root is active at a time; combine disks with RAID/LVM or a NAS pool for more capacity. S3/bucket URLs cannot be used directly.</p>
    </div>}
  </section>;
}
