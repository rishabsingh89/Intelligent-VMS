import { useEffect, useRef, useState } from "react";
import { api } from "../api";

type AccountSession = { id: string; created_at: number; expires_at: number; current: boolean };
type SessionPage = { items: AccountSession[]; has_more: boolean };

export default function AccountSessions() {
  const [open, setOpen] = useState(false);
  return <details className="panel feature-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Account sessions — other signed-in browsers</summary>
    {open && <SessionList />}
  </details>;
}

function SessionList() {
  const [page, setPage] = useState<SessionPage>({ items: [], has_more: false });
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    setLoading(true); setError("");
    void api<SessionPage>(`/auth/sessions?limit=25&offset=${offset}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { if (!result.items.length && offset > 0) setOffset(Math.max(0, offset - 25)); else setPage(result); } })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load sessions."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [offset, revision]);
  async function revoke() {
    const signal = lifetime.current?.signal;
    if (!confirm || pending.current || !signal || signal.aborted) return;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const target = confirm;
      await api(target === "others" ? "/auth/sessions/revoke-others" : `/auth/sessions/${encodeURIComponent(target)}`, { method: target === "others" ? "POST" : "DELETE", signal });
      if (!signal.aborted) { setConfirm(null); setNotice("Other session access ended. This browser stays signed in."); setRevision(value => value + 1); }
    } catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Could not end that session."); }
    finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }
  return <section className="feature-content" aria-label="Your active sessions">
    <p>Only your account's unexpired logins are listed. Device names and IP locations are not collected. Use Sign out to end this browser's session.</p>
    {loading && <p role="status">Loading sessions…</p>}
    {error && <p className="error" role="alert">{error} <button type="button" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Retry</button></p>}
    {notice && <p role="status">{notice}</p>}
    <ul className="session-list">{page.items.map(item => <li key={item.id}>
      <div><strong>{item.current ? "This session" : "Other signed-in session"}</strong><small>Signed in {new Date(item.created_at * 1000).toLocaleString()}</small><small>Expires {new Date(item.expires_at * 1000).toLocaleString()}</small></div>
      {!item.current && <button type="button" className="secondary" disabled={busy || loading} onClick={() => setConfirm(item.id)}>End session</button>}
    </li>)}</ul>
    {!loading && !error && !page.items.length && <p>No active sessions found. Refresh or sign in again.</p>}
    <div className="feature-actions"><button type="button" className="secondary" disabled={busy || loading || !!error} onClick={() => setConfirm("others")}>End other sessions</button>
      <button type="button" className="secondary" disabled={busy || loading || offset === 0} onClick={() => { setConfirm(null); setOffset(value => Math.max(0, value - 25)); }}>Previous</button>
      <button type="button" className="secondary" disabled={busy || loading || !page.has_more || offset >= 10000} onClick={() => { setConfirm(null); setOffset(value => value + 25); }}>Next</button>
    </div>
    {confirm && <div className="feature-confirm" role="group" aria-label="Confirm ending session access"><p>{confirm === "others" ? "End every other login for your account?" : "End access for this other login?"} Unsaved work in that browser may be lost.</p>
      <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button> <button type="button" className="primary" disabled={busy} onClick={() => void revoke()}>{busy ? "Ending access…" : "Yes, end access"}</button>
    </div>}
  </section>;
}
