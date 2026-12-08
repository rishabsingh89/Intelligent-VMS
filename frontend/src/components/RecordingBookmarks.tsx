import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../api";
import { bookmarkError, deleteWorkflow } from "./vmsWorkflows";
import type { RecordingBookmark } from "./vmsWorkflows";
import "./vms-workflows.css";

export default function RecordingBookmarks({ recordingId, duration, canManage, onSeek, currentSeconds }: {
  recordingId: string; duration: number | null; canManage: boolean;
  onSeek: (bookmark: RecordingBookmark) => void;
  currentSeconds?: () => number | null;
}) {
  const [items, setItems] = useState<RecordingBookmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState("");
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setLoading(true);
    setError("");
    void api<RecordingBookmark[]>(`/videos/${encodeURIComponent(recordingId)}/bookmarks`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setItems(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load bookmarks."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [recordingId, revision]);

  async function mutate(action: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (!canManage || pending.current || !signal || signal.aborted) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try { await action(signal); }
    catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Bookmark update failed."); }
    finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const validation = bookmarkError(title, start === "" ? NaN : Number(start), end === "" ? NaN : Number(end), duration);
    if (validation) { setError(validation); return; }
    void mutate(async signal => {
      const item = await api<RecordingBookmark>(`/videos/${encodeURIComponent(recordingId)}/bookmarks`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ title: title.trim(), notes: notes.trim(), start_seconds: Number(start), end_seconds: Number(end) }),
      });
      if (signal.aborted) return;
      setItems(current => [...current, item].sort((a, b) => a.start_seconds - b.start_seconds));
      setTitle(""); setNotes("");
    });
  }

  return <section className="vms-workflow" aria-label="Recording bookmarks">
    <h3>Bookmarks</h3>
    <p>Mark a time range to revisit. Select a bookmark to play that range; point bookmarks seek and pause. Use Lock Video separately to protect evidence from auto-delete.</p>
    {loading && <p role="status">Loading bookmarks…</p>}
    {error && <p className="error" role="alert">{error} <button type="button" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Reload bookmarks</button></p>}
    {!loading && !error && !items.length && <p>No bookmarks yet.</p>}
    <ul className="vms-workflow-list">
      {items.map(item => <li key={item.id}>
        <button type="button" className="secondary vms-bookmark" onClick={() => onSeek(item)}>
          <strong>{item.title}</strong><span>{item.start_seconds}s – {item.end_seconds}s</span>
          {item.notes && <small>{item.notes}</small>}
        </button>
        {canManage && <button type="button" className="text-button" disabled={busy || loading} aria-label={`Delete bookmark ${item.title}`} onClick={() => void mutate(async signal => {
          await deleteWorkflow(`/bookmarks/${encodeURIComponent(item.id)}`, signal);
          if (!signal.aborted) setItems(current => current.filter(bookmark => bookmark.id !== item.id));
        })}>Delete</button>}
      </li>)}
    </ul>
    {canManage ? <form onSubmit={save}>
      <fieldset disabled={busy || loading}>
        <legend>Add bookmark</legend>
        {currentSeconds && <button type="button" className="secondary" onClick={() => {
          const seconds = currentSeconds();
          if (seconds === null || !Number.isFinite(seconds)) { setError("Load a clip before selecting its current moment."); return; }
          const position = Math.min(duration ?? seconds, Math.max(0, seconds)).toFixed(2);
          setStart(position); setEnd(position); setError("");
        }}>Use current moment (point)</button>}
        <label>Title<input required maxLength={120} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label>Notes<textarea maxLength={2000} rows={2} value={notes} onChange={event => setNotes(event.target.value)} /></label>
        <div className="vms-workflow-row">
          <label>Start (seconds)<input required type="number" min="0" max={duration ?? undefined} step="any" value={start} onChange={event => setStart(event.target.value)} /></label>
          <label>End (seconds)<input required type="number" min="0" max={duration ?? undefined} step="any" value={end} onChange={event => setEnd(event.target.value)} /></label>
        </div>
        <small>Recording duration: {duration === null ? "unavailable" : `${duration} seconds`}.</small>
        <button type="submit" className="primary" disabled={duration === null}>{busy ? "Saving…" : "Add bookmark"}</button>
      </fieldset>
    </form> : <small>You can play bookmarks. Recording management permission is required to add or delete them.</small>}
  </section>;
}
