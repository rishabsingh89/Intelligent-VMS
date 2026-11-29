import { useRef, useState } from "react";
import type { Camera, CameraAlert } from "../api";
import Icon from "./Icon";

export function CameraDirectory({ cameras, canManage, onOpen, onControl, onAI, analytics = false }: {
  cameras: Camera[]; canManage: boolean; onOpen: (camera: Camera) => void;
  onControl: (id: string, action: "start" | "stop" | "restart") => Promise<void>;
  onAI: (camera: Camera) => Promise<void>; analytics?: boolean;
}) {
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
    <div className="section-title"><div><h2>{analytics ? "Camera analytics" : "Registered cameras"}</h2><p>{analytics ? "AI availability and controls for each authorized camera." : "Check connections and manage monitoring from one place."}</p></div><span className="count">{cameras.length}</span></div>
    <div className="directory-search"><Icon name="cameras" /><input aria-label="Search camera directory" type="search" placeholder="Search by camera name or location" value={query} onChange={e => setQuery(e.target.value)} /></div>
    {analytics && <p className="operator-guidance">AI alerts require operator review. Enabled analytics may be paused by the server when resources are limited.</p>}
    <div className="table-wrap"><table><thead><tr><th>Camera / location</th><th>Connection</th><th>{analytics ? "Analytics" : "Recording"}</th><th>Actions</th></tr></thead><tbody>
      {visible.map(camera => <tr key={camera.id}><td><strong>{camera.name}</strong><small className="cell-secondary">{camera.location || "Location not assigned"}</small></td><td><span className={`connection-chip ${camera.status === "stopped" ? "stopped" : camera.connection_status || "connecting"}`}>{camera.status === "stopped" ? "Stopped" : camera.connection_status || "Connecting"}</span></td><td>{analytics ? camera.ai_enabled ? "Enabled" : camera.ai_available === false ? "Unavailable" : "Off" : camera.recording_status || "Not reported"}</td><td><div className="directory-actions"><button className="secondary" onClick={() => onOpen(camera)}>Open camera</button>{canManage && (analytics ? <button className="secondary" disabled={busy !== null || (!camera.ai_enabled && camera.ai_available === false)} onClick={() => void perform(camera.id, () => onAI(camera))}>{busy === camera.id ? "Updating…" : camera.ai_enabled ? "Disable AI" : "Enable AI"}</button> : <button className="secondary" disabled={busy !== null} onClick={() => void perform(camera.id, () => onControl(camera.id, camera.status === "running" ? "stop" : "start"))}>{busy === camera.id ? "Updating…" : camera.status === "running" ? "Stop camera" : "Start camera"}</button>)}</div></td></tr>)}
    </tbody></table></div>
    {!visible.length && <div className="empty"><Icon name="cameras" /><h3>{cameras.length ? "No matching cameras" : "No cameras registered"}</h3><p>{cameras.length ? "Try another name or location." : "An authorized administrator can add cameras using Add camera."}</p></div>}
  </section>;
}

export function AlertReview({ alerts, cameras, error, loaded, canManage, canOpen, onAcknowledge, onOpen }: {
  alerts: CameraAlert[]; cameras: Camera[]; error: boolean; loaded: boolean; canManage: boolean; canOpen: boolean;
  onAcknowledge: (id: string) => Promise<void>; onOpen: (camera: Camera) => void;
}) {
  const [filter, setFilter] = useState("pending");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const actionPending = useRef(false);
  const visible = alerts.filter(a => (filter === "all" || !a.acknowledged_at) && `${a.message} ${cameras.find(c => c.id === a.camera_id)?.name || ""}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="panel operations-panel"><div className="section-title"><div><h2>Alert review queue</h2><p>Latest 50 events · refreshed every 10 seconds</p></div><Icon name="alerts" /></div>
    <div className="review-toolbar"><div className="pill-group"><button className={`pill-btn ${filter === "pending" ? "active" : ""}`} aria-pressed={filter === "pending"} onClick={() => setFilter("pending")}>Awaiting review</button><button className={`pill-btn ${filter === "all" ? "active" : ""}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All recent events</button></div><input type="search" aria-label="Search alerts" placeholder="Search camera or event" value={query} onChange={e => setQuery(e.target.value)} /></div>
    {error ? <div className="error" role="alert">Alerts could not be loaded. Retrying automatically; an empty queue cannot be confirmed.</div> : !loaded ? <div className="empty" role="status">Loading camera alerts…</div> : visible.length ? <div className="event-list">{visible.map(alert => {
      const camera = cameras.find(c => c.id === alert.camera_id);
      return <article className={`event-row ${alert.acknowledged_at ? "reviewed" : ""}`} key={alert.id}><div className="event-symbol"><Icon name="alerts" /></div><div className="event-copy"><span className="event-label">{alert.acknowledged_at ? "Reviewed" : "Review required"} · {alert.rule.replaceAll("_", " ")}</span><h3>{alert.message}</h3><p>{camera?.name || "Camera unavailable"} · {new Date(alert.occurred_at * 1000).toLocaleString()}</p></div><div className="directory-actions">{camera && canOpen && <button className="secondary" onClick={() => onOpen(camera)}>View camera</button>}{!alert.acknowledged_at && canManage && <button className="primary" disabled={busy !== null} onClick={async () => { if (actionPending.current) return; actionPending.current = true; setBusy(alert.id); try { await onAcknowledge(alert.id); } finally { actionPending.current = false; setBusy(null); } }}>{busy === alert.id ? "Saving…" : "Acknowledge"}</button>}</div></article>;
    })}</div> : <div className="empty"><Icon name="alerts" /><h3>No matching alerts</h3><p>{query ? "Try a different search." : "No events in this selection. AI must be available and enabled on a running camera to generate alerts."}</p></div>}
  </section>;
}

export function CameraReadiness({ cameras, onOpen }: { cameras: Camera[]; onOpen: (camera: Camera) => void }) {
  return <section className="panel operations-panel"><div className="section-title"><div><h2>Camera readiness</h2><p>Connection and recording status</p></div><Icon name="cameras" /></div><div className="readiness-list">{cameras.slice(0, 6).map(camera => <button key={camera.id} onClick={() => onOpen(camera)}><span className="readiness-icon"><Icon name="cameras" /></span><span><strong>{camera.name}</strong><small>{camera.location || "Location not assigned"} · Recording: {camera.recording_status || "not reported"}</small></span><span className={`connection-chip ${camera.status === "stopped" ? "stopped" : camera.connection_status || "connecting"}`}>{camera.status === "stopped" ? "Stopped" : camera.connection_status || "Connecting"}</span></button>)}</div>{!cameras.length && <div className="empty"><h3>Ready to connect your cameras</h3><p>Registered cameras and their real connection status will appear here.</p></div>}</section>;
}
