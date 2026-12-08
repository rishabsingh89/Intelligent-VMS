import CameraSettings from "./CameraSettings";
import { Fragment, useEffect, useRef, useState } from "react";
import type { Camera, CameraAlert } from "../api";
import Icon from "./Icon";
import { recordingStatus } from "./recordingStatus";

function friendlyStatus(status: string, connection?: string) {
  if (status === "pending") return "Waiting for resources";
  if (status === "deleting") return "Removal pending";
  if (status === "stopped") return "Inactive";
  if (connection === "online") return "Online";
  if (connection === "offline") return "Offline";
  if (connection === "reconnecting") return "Reconnecting";
  return "Connecting";
}

function friendlyRecordingState(rec?: string) {
  if (rec === "online") return "Recording ON";
  return recordingStatus(rec);
}

export function CameraDirectory({ cameras, canManage, onOpen, onAI, onRemove, onSaved, analytics = false, openSettingsId }: {
  cameras: Camera[]; canManage: boolean; onOpen: (camera: Camera) => void;
  onRemove: (camera: Camera) => Promise<void>;
  onSaved: (id: string, details: Pick<Camera, "name" | "location">) => void;
  onAI: (camera: Camera) => Promise<void>; analytics?: boolean;
  openSettingsId?: string | null;
}) {
  const [editing, setEditing] = useState<string | null>(openSettingsId ?? null);
  const settingsRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (!openSettingsId) return;
    settingsRow.current?.querySelector<HTMLElement>("section")?.focus({ preventScroll: true });
    settingsRow.current?.scrollIntoView({ block: "nearest" });
  }, [openSettingsId]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const actionPending = useRef(false);
  const visible = cameras.filter(c => `${c.name} ${c.location}`.toLowerCase().includes(query.toLowerCase()));
  async function perform(id: string, action: () => Promise<void>) {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(id); try { await action(); } finally { actionPending.current = false; setBusy(null); }
  }
  return <section className="panel operations-panel">
    <div className="section-title"><div><h2>{analytics ? "Smart Alerts Setup (AI)" : "All Cameras"}</h2><p>{analytics ? "Turn automatic alert detection on or off for each camera." : "Edit camera connections or open a live feed."}</p></div><span className="count">{cameras.length}</span></div>
    <div className="directory-search"><Icon name="cameras" /><input aria-label="Search camera or place" type="search" placeholder="Search camera name or station..." value={query} onChange={e => setQuery(e.target.value)} /></div>
    {analytics && <p className="operator-guidance">When Smart Alerts are ON, officers should check any new warnings under Camera Alerts.</p>}
    <div className="table-wrap"><table><thead><tr><th>Camera / Station</th><th>Camera Status</th><th>{analytics ? "Smart Alerts" : "Video Saving"}</th><th>Actions</th></tr></thead><tbody>
      {visible.map(camera => <Fragment key={camera.id}><tr><td><strong>{camera.name}</strong><small className="cell-secondary">{camera.location || "No location added"}</small></td><td><span className={`connection-chip ${camera.status === "stopped" ? "stopped" : camera.connection_status || "connecting"}`}>{friendlyStatus(camera.status, camera.connection_status)}</span></td><td>{analytics ? camera.ai_enabled ? "ON" : camera.ai_available === false ? "Not ready" : "OFF" : friendlyRecordingState(camera.recording_status)}</td><td><div className="directory-actions"><button className="secondary" onClick={() => onOpen(camera)}>Watch Live</button>{canManage && analytics && <button className="secondary" disabled={busy !== null || (!camera.ai_enabled && camera.ai_available === false)} onClick={() => void perform(camera.id, () => onAI(camera))}>{busy === camera.id ? "Saving…" : camera.ai_enabled ? "Turn OFF" : "Turn ON"}</button>}
        {!analytics && camera.source_type === "rtsp" && <button className="secondary" aria-expanded={editing === camera.id}
          aria-label={`${canManage ? "Edit" : "View settings for"} ${camera.name}`} onClick={() => setEditing(editing === camera.id ? null : camera.id)}>
          {editing === camera.id ? "Close settings" : canManage ? "Edit" : "View settings"}
        </button>}
        {!analytics && canManage && <button className="secondary directory-delete" disabled={busy !== null} aria-label={`Delete ${camera.name}`}
          onClick={() => void perform(camera.id, () => onRemove(camera))}>Delete</button>}
      </div></td></tr>
      {!analytics && editing === camera.id && <tr ref={settingsRow}><td colSpan={4}><CameraSettings camera={camera} canManage={canManage} onSaved={onSaved} /></td></tr>}
      </Fragment>)}
    </tbody></table></div>
    {!visible.length && <div className="empty"><Icon name="cameras" /><h3>{cameras.length ? "No cameras match your search" : "No cameras added yet"}</h3><p>{cameras.length ? "Try searching with another name or station." : "Click + Add Camera at the top right to connect your first CCTV camera."}</p></div>}
  </section>;
}

export function AlertReview({ alerts, cameras, error, loaded, canManage, canOpen, onAcknowledge, onOpen, onFindRecording }: {
  alerts: CameraAlert[]; cameras: Camera[]; error: boolean; loaded: boolean; canManage: boolean; canOpen: boolean;
  onAcknowledge: (id: string) => Promise<void>; onOpen: (camera: Camera) => void;
  onFindRecording?: (camera: Camera, occurredAt: number) => void;
}) {
  const [filter, setFilter] = useState("pending");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const actionPending = useRef(false);
  const visible = alerts.filter(a => (filter === "all" || !a.acknowledged_at) && `${a.message} ${cameras.find(c => c.id === a.camera_id)?.name || ""}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="panel operations-panel"><div className="section-title"><div><h2>Camera Alerts</h2><p>Updates automatically every 10 seconds</p></div><Icon name="alerts" /></div>
    <div className="review-toolbar"><div className="pill-group"><button className={`pill-btn ${filter === "pending" ? "active" : ""}`} aria-pressed={filter === "pending"} onClick={() => setFilter("pending")}>New Alerts</button><button className={`pill-btn ${filter === "all" ? "active" : ""}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All Alerts</button></div><input type="search" aria-label="Search alerts" placeholder="Search camera or alert..." value={query} onChange={e => setQuery(e.target.value)} /></div>
    {error ? <div className="error" role="alert">Could not load alerts right now. Retrying automatically.</div> : !loaded ? <div className="empty" role="status">Loading alerts…</div> : visible.length ? <div className="event-list">{visible.map(alert => {
      const camera = cameras.find(c => c.id === alert.camera_id);
      const sourceLabel = camera?.name || (alert.camera_id === "system-storage" ? "System Storage" : "Unknown camera");
      return <article className={`event-row ${alert.acknowledged_at ? "reviewed" : ""}`} key={alert.id}>
        <div className="event-symbol"><Icon name="alerts" /></div>
        <div className="event-copy"><span className="event-label">{alert.acknowledged_at ? "Checked" : "New Alert"} · {alert.rule.replaceAll("_", " ")}</span><h3>{alert.message}</h3><p>{sourceLabel} · {new Date(alert.occurred_at * 1000).toLocaleString()}</p></div>
        <div className="directory-actions">
          {camera && canOpen && <button className="secondary" onClick={() => onOpen(camera)}>Show Camera</button>}
          {camera && onFindRecording && <button type="button" className="secondary" onClick={() => onFindRecording(camera, alert.occurred_at)}>Find saved video</button>}
          {!alert.acknowledged_at && canManage && <button className="primary" disabled={busy !== null} onClick={async () => { if (actionPending.current) return; actionPending.current = true; setBusy(alert.id); try { await onAcknowledge(alert.id); } finally { actionPending.current = false; setBusy(null); } }}>{busy === alert.id ? "Saving…" : "Mark Checked"}</button>}
        </div>
      </article>;
    })}</div> : <div className="empty"><Icon name="alerts" /><h3>No alerts found</h3><p>{query ? "Try a different search word." : "Everything looks normal. No new camera alerts right now."}</p></div>}
  </section>;
}

export function CameraReadiness({ cameras, onOpen }: { cameras: Camera[]; onOpen: (camera: Camera) => void }) {
  return <section className="panel operations-panel"><div className="section-title"><div><h2>Cameras List</h2><p>Click any camera to open its live view</p></div><Icon name="cameras" /></div><div className="readiness-list">{cameras.slice(0, 8).map(camera => <button key={camera.id} onClick={() => onOpen(camera)}><span className="readiness-icon"><Icon name="cameras" /></span><span><strong>{camera.name}</strong><small>{camera.location || "No location"} · {friendlyRecordingState(camera.recording_status)}</small></span><span className={`connection-chip ${camera.status === "stopped" ? "stopped" : camera.connection_status || "connecting"}`}>{friendlyStatus(camera.status, camera.connection_status)}</span></button>)}</div>{!cameras.length && <div className="empty"><h3>No cameras added yet</h3><p>Add a camera to start monitoring here.</p></div>}</section>;
}
