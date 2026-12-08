import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../api";
import type { Camera } from "../api";
import { policyError, policyPayload, timeToMinute } from "./vmsWorkflows";
import type { RecordingPolicy } from "./vmsWorkflows";
import "./vms-workflows.css";

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const clockTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

type DetailsSaved = (cameraId: string, details: Pick<Camera, "name" | "location">) => void;

export default function CameraSettings({ camera, canManage, onSaved }: { camera: Camera; canManage: boolean; onSaved: DetailsSaved }) {
  return <section className="panel vms-workflow" tabIndex={-1} aria-label={`Settings for ${camera.name}`}>
    <h3>{camera.name}</h3>
    <DetailsEditor camera={camera} canManage={canManage} onSaved={onSaved} />
    {canManage && camera.status !== "deleting" && <AddressEditor cameraId={camera.id} inactive={camera.status === "stopped"} />}
    <p>Cameras connect automatically. Live video stays available outside recording windows.</p>
    <PolicyEditor camera={camera} canManage={canManage} />
  </section>;
}

function DetailsEditor({ camera, canManage, onSaved }: { camera: Camera; canManage: boolean; onSaved: DetailsSaved }) {
  const [details, setDetails] = useState({ name: camera.name, location: camera.location });
  const [baseline, setBaseline] = useState(details);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const dirty = details.name !== baseline.name || details.location !== baseline.location;
  const invalid = !details.name.trim() || details.name.trim().length > 120 || details.location.trim().length > 200;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    // Polling may refresh camera objects while the operator is typing.
    // Only adopt server values when this camera has no local edits.
    if (!dirty && !pending.current) {
      const next = { name: camera.name, location: camera.location };
      setDetails(next); setBaseline(next);
    }
  }, [camera.name, camera.location]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!canManage || invalid || !dirty || pending.current || !signal || signal.aborted) return;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    const changes: Partial<typeof details> = {};
    if (details.name !== baseline.name) changes.name = details.name.trim();
    if (details.location !== baseline.location) changes.location = details.location.trim();
    try {
      const result = await api<typeof details>(`/cameras/${encodeURIComponent(camera.id)}/details`, {
        method: "PATCH", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes),
      });
      if (!signal.aborted) {
        const next = { name: result.name, location: result.location };
        setDetails(next); setBaseline(next); onSaved(camera.id, next); setNotice("Camera details saved.");
      }
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Could not save camera details.");
    } finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }

  return <form onSubmit={event => void save(event)} aria-label="Camera details">
    <fieldset disabled={!canManage || busy}>
      <legend>Camera details</legend>
      <label>Camera name<input required maxLength={120} value={details.name} onChange={event => { setDetails({ ...details, name: event.target.value }); setNotice(""); }} /></label>
      <label>Location<input maxLength={200} value={details.location} onChange={event => { setDetails({ ...details, location: event.target.value }); setNotice(""); }} /></label>
      {dirty && invalid && <p role="alert">Enter a name of 1–120 characters and a location of at most 200 characters.</p>}
      {canManage && <button type="submit" className="primary" disabled={!dirty || invalid}>{busy ? "Saving…" : "Save camera details"}</button>}
    </fieldset>
    {!canManage && <p>Read only. Camera management permission is required to edit details.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </form>;
}

function AddressEditor({ cameraId, inactive }: { cameraId: string; inactive: boolean }) {
  const [current, setCurrent] = useState("");
  const [address, setAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editLogin, setEditLogin] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void api<{ address: string }>(`/cameras/${cameraId}/address`, { signal: request.signal })
      .then(data => { if (!request.signal.aborted) { setCurrent(data.address); setAddress(data.address); } })
      .catch(() => { if (!request.signal.aborted) setError("Could not load the current IP address."); });
    return () => request.abort();
  }, [cameraId]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api<{ address: string; warning: string | null }>(`/cameras/${cameraId}/address`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: address.trim(), username: fields.get("username"), password: fields.get("password") }),
      });
      form.reset(); setCurrent(result.address); setAddress(result.address); setEditLogin(false);
      setNotice(result.warning || "Camera IP saved.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update the IP."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={save}><fieldset disabled={busy}>
    <legend>Camera connection</legend>
    <label>IP address<input required value={address} onChange={event => { setAddress(event.target.value); setNotice(""); }} /></label>
    {current && !inactive && address.trim() === current && !editLogin &&
      <button type="button" className="secondary" onClick={() => setEditLogin(true)}>Update camera login</button>}
    {current && (inactive || editLogin || address.trim() !== current) && <>
      <p>Enter the camera login. The stream path and port stay the same.</p>
      <label>Camera username<input name="username" autoComplete="off" /></label>
      <label>Camera password<input type="password" name="password" autoComplete="new-password" /></label>
      <button className="primary" type="submit">{busy ? "Saving…" : "Save connection"}</button>
    </>}
  </fieldset>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</form>;
}

function PolicyEditor({ camera, canManage }: { camera: Camera; canManage: boolean }) {
  const [policy, setPolicy] = useState<RecordingPolicy>({ mode: "continuous", timezone: "UTC", windows: [] });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const validation = policyError(policy);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setLoaded(false); setError(""); setNotice("");
    void api<RecordingPolicy>(`/cameras/${encodeURIComponent(camera.id)}/recording-policy`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setPolicy(policyPayload(result)); setLoaded(true); } })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load recording policy."); });
    return () => controller.abort();
  }, [camera.id, revision]);

  function update(next: RecordingPolicy) { setPolicy(next); setNotice(""); }
  function updateWindow(index: number, changes: Partial<RecordingPolicy["windows"][number]>) {
    update({ ...policy, windows: policy.windows.map((window, i) => i === index ? { ...window, ...changes } : window) });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!canManage || !loaded || validation || pending.current || !signal || signal.aborted) return;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const result = await api<RecordingPolicy>(`/cameras/${encodeURIComponent(camera.id)}/recording-policy`, {
        method: "PUT", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(policyPayload(policy)),
      });
      if (!signal.aborted) { setPolicy(policyPayload(result)); setNotice("Recording policy saved."); }
    } catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Could not save recording policy."); }
    finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }

  return <form onSubmit={event => void save(event)}>
    {!loaded && !error && <p role="status">Loading recording policy…</p>}
    {error && <p className="error" role="alert">{error} <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reload policy</button></p>}
    {loaded && <>
      <p>Recording follows this policy when the camera is connected.</p>
      <fieldset disabled={!canManage || busy}>
        <legend>Policy for {camera.name}</legend>
        <div className="vms-workflow-row">
          <label>Recording mode<select value={policy.mode} onChange={event => update({ ...policy, mode: event.target.value as RecordingPolicy["mode"] })}>
            <option value="continuous">Continuous</option><option value="scheduled">Scheduled</option>
          </select></label>
          <label>Timezone (UTC or IANA)<input required maxLength={80} value={policy.timezone} onChange={event => update({ ...policy, timezone: event.target.value })} placeholder="UTC or Asia/Kolkata" /></label>
          <button type="button" className="secondary" onClick={() => update({ ...policy, timezone: "UTC" })}>Use UTC</button>
          <button type="button" className="secondary" onClick={() => update({ ...policy, timezone: localTimezone })}>Use local ({localTimezone})</button>
        </div>
        <p>All times use {policy.timezone || "the chosen timezone"}, including its daylight saving rules. Days run Monday (0) through Sunday (6).</p>
        {policy.mode === "scheduled" ? <>
          <p>Use same-day windows. For overnight recording, add two windows, for example Monday 22:00–24:00 and Tuesday 00:00–06:00. Choose End at midnight for 24:00 at the end of the selected day.</p>
          {!policy.windows.length && <p className="vms-workflow-notice">No windows: scheduled mode will not record any video. Live viewing remains available.</p>}
          {policy.windows.map((window, index) => <fieldset key={index} className="vms-schedule-window">
            <legend>Window {index + 1}</legend>
            <div className="vms-weekdays">{days.map((day, dayIndex) => <label key={day}>
              <input type="checkbox" checked={window.days.includes(dayIndex)} onChange={event => updateWindow(index, { days: event.target.checked ? [...window.days, dayIndex].sort() : window.days.filter(value => value !== dayIndex) })} />{day}
            </label>)}</div>
            <div className="vms-workflow-row">
              <label>Start time<input required type="time" step="60" value={Number.isFinite(window.start_minute) ? clockTime(window.start_minute) : ""} onChange={event => updateWindow(index, { start_minute: timeToMinute(event.target.value) })} /></label>
              <label>End time<input required={window.end_minute !== 1440} disabled={window.end_minute === 1440} type="time" min="00:01" step="60" value={Number.isFinite(window.end_minute) && window.end_minute < 1440 ? clockTime(window.end_minute) : ""} onChange={event => updateWindow(index, { end_minute: timeToMinute(event.target.value) })} />{window.end_minute === 1440 && <small>24:00 — end of day</small>}</label>
              <label className="vms-inline-check"><input type="checkbox" checked={window.end_minute === 1440} onChange={event => updateWindow(index, { end_minute: event.target.checked ? 1440 : 1439 })} />End at midnight (24:00)</label>
              <button type="button" className="secondary" onClick={() => update({ ...policy, windows: policy.windows.filter((_, i) => i !== index) })}>Remove window {index + 1}</button>
            </div>
          </fieldset>)}
          <button type="button" className="secondary" disabled={policy.windows.length >= 64} onClick={() => update({ ...policy, windows: [...policy.windows, { days: [0, 1, 2, 3, 4], start_minute: 540, end_minute: 1020 }] })}>Add window ({policy.windows.length}/64)</button>
        </> : <p>Continuous recording runs whenever the camera is started. Saved windows are only used in scheduled mode.</p>}
        {validation && <p className="error" role="alert">{validation}</p>}
        {canManage && <button type="submit" className="primary" disabled={!!validation}>{busy ? "Saving…" : "Save recording policy"}</button>}
      </fieldset>
      {!canManage && <p>Read only. Camera management permission is required to change the policy.</p>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </form>;
}
