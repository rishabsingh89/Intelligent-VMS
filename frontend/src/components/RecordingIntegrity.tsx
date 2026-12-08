import { useEffect, useRef, useState } from "react";
import { api } from "../api";

type CheckReport = {
  algorithm: string; checked_at: number; total_bytes: number; scope: string; export_note: string;
  recording: { id: string; filename: string };
  segments: { segment_id: string; number: number; bytes: number; sha256: string; download_name: string }[];
};

export default function RecordingIntegrity({ recordingId }: { recordingId: string }) {
  const [report, setReport] = useState<CheckReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const pending = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, [recordingId]);
  async function check() {
    const signal = lifetime.current?.signal;
    if (pending.current || !signal || signal.aborted) return;
    pending.current = true; setBusy(true); setError(""); setReport(null); setPage(0);
    try {
      const value = await api<CheckReport>(`/videos/${encodeURIComponent(recordingId)}/integrity`, { method: "POST", signal });
      if (!signal.aborted) setReport(value);
    } catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "File check failed."); }
    finally { pending.current = false; if (!signal.aborted) setBusy(false); }
  }
  function save() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `recording-${recordingId}-sha256.json`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <details className="feature-disclosure" aria-label="Original recording file verification"><summary>Check original recording files</summary>
    <div className="feature-content"><p>Creates current-file SHA-256 checksums. This is not a digital signature or proof of capture authenticity. It does not lock the recording.</p>
      <button type="button" className="secondary" disabled={busy} onClick={() => void check()}>{busy ? "Checking files…" : "Check original files"}</button>
      {busy && <p role="status">Reading completed clips with a limited disk budget. Recording keeps priority.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {report && <><p role="status">{report.segments.length} original clips checked · {(report.total_bytes / 1024 ** 2).toFixed(1)} MB · {new Date(report.checked_at * 1000).toLocaleString()}</p>
        <p>{report.export_note}</p><button type="button" className="secondary" onClick={save}>Save checksum report (JSON)</button>
        <ol className="checksum-list" start={page * 25 + 1}>{report.segments.slice(page * 25, (page + 1) * 25).map(item => <li key={item.segment_id}><strong>{item.download_name}</strong><code>{item.sha256}</code></li>)}</ol>
        {report.segments.length > 25 && <div className="feature-actions"><button type="button" disabled={!page} onClick={() => setPage(value => value - 1)}>Previous checksums</button><button type="button" disabled={(page + 1) * 25 >= report.segments.length} onClick={() => setPage(value => value + 1)}>Next checksums</button></div>}
      </>}
    </div>
  </details>;
}
