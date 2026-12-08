import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../api";
import { deleteWorkflow } from "./vmsWorkflows";
import type { PersonalLayout } from "./vmsWorkflows";
import "./vms-workflows.css";

export default function SavedLayouts({ cameraIds, gridColumns, selected, onSelect }: {
  cameraIds: string[]; gridColumns: string; selected: PersonalLayout | null;
  onSelect: (layout: PersonalLayout | null) => void;
}) {
  const [items, setItems] = useState<PersonalLayout[]>([]);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const columns = Number(gridColumns);
  const validColumns = Number.isInteger(columns) && columns >= 1 && columns <= 4;
  const tooMany = cameraIds.length > 64;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setLoading(true); setError("");
    void api<PersonalLayout[]>("/layouts", { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setItems(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load layouts."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  async function mutate(action: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try { await action(signal); }
    catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Layout update failed."); }
    finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !validColumns || tooMany || items.length >= 20) return;
    void mutate(async signal => {
      const item = await api<PersonalLayout>("/layouts", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), camera_ids: cameraIds, grid_columns: columns }),
      });
      if (signal.aborted) return;
      setItems(current => [...current.filter(layout => layout.id !== item.id), item]);
      setName(""); onSelect(item);
    });
  }

  return <section className="panel vms-workflow" aria-label="Personal saved layouts">
    <h2>My saved layouts</h2>
    <p>Layouts are saved to your account. The selected layout limits the live view to its cameras, in saved order. Search, location, status and paging still apply.</p>
    <div className="vms-workflow-row">
      <label>Selected layout<select disabled={loading || busy} value={selected?.id ?? ""} onChange={event => onSelect(items.find(item => item.id === event.target.value) ?? null)}>
        <option value="">All cameras (no layout)</option>
        {selected && !items.some(item => item.id === selected.id) && <option value={selected.id}>{selected.name}</option>}
        {items.map(item => <option key={item.id} value={item.id}>{item.name} ({item.camera_ids.length} cameras)</option>)}
      </select></label>
      <button type="button" className="secondary" disabled={!selected || busy} onClick={() => onSelect(null)}>Clear layout</button>
      <button type="button" className="secondary" disabled={!selected || busy || loading} onClick={() => {
        if (!selected) return;
        const id = selected.id;
        void mutate(async signal => {
          await deleteWorkflow(`/layouts/${encodeURIComponent(id)}`, signal);
          if (signal.aborted) return;
          setItems(current => current.filter(item => item.id !== id)); onSelect(null);
        });
      }}>Delete selected layout</button>
    </div>
    {selected && <p role="status">Using {selected.name}: {cameraIds.length} cameras match the current filters. Clear the layout to include other cameras.</p>}
    <form onSubmit={save} className="vms-workflow-row">
      <label>New layout name<input required maxLength={120} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      <button type="submit" className="primary" disabled={loading || busy || !name.trim() || tooMany || !validColumns || items.length >= 20}>{busy ? "Saving…" : `Save ${cameraIds.length} filtered cameras`}</button>
    </form>
    <small>Saves all matching cameras across pages, up to 64. {validColumns ? `Saves ${columns} grid columns.` : "Choose 1–4 columns in the live grid controls before saving."}</small>
    {tooMany && <p role="status">Narrow the camera filters to 64 or fewer cameras before saving.</p>}
    {items.length >= 20 && <p role="status">You have 20 saved layouts. Delete a layout before creating another.</p>}
    {loading && <p role="status">Loading layouts…</p>}
    {error && <p className="error" role="alert">{error} <button type="button" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Reload layouts</button></p>}
  </section>;
}
