import { useEffect, useId, useState } from "react";
import type { CSSProperties } from "react";
import { api } from "../api";

type Metrics = {
  recorder_workers?: Array<{ id: string; active_recorders: number; status: string; last_heartbeat_at: number }>;
  resource_policy?: {
    level: string; thresholds: number[]; unknown: string[]; host_telemetry_stale: boolean;
    metrics?: Record<string, number | null>; missing_required?: string[];
    container_limits?: { cpu_cores: number | null; memory_limit_bytes: number | null; memory_working_set_bytes: number | null };
  };
  sampled_at: number;
  camera_capacity?: { running: number; pending: number; admission_limit: number; recorder_limit: number } | null;
  cpu: { percent: number; logical_cores: number | null; physical_cores: number | null };
  memory: { percent: number; used_bytes: number; available_bytes: number; total_bytes: number };
  disk: { percent: number; used_bytes: number; free_bytes: number; total_bytes: number };
  host_uptime_seconds: number;
  api_memory_bytes: number;
  api_uptime_seconds: number;
};

function gigabytes(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function uptime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  return `${Math.floor(hours / 24)}d ${hours % 24}h ${Math.floor(seconds / 60) % 60}m`;
}

function Trend({ values, label, color }: { values: number[]; label: string; color: string }) {
  const gradientId = useId();
  if (values.length < 2) {
    return (
      <div className="trend-wait">
        <span className="trend-wait-dot" aria-hidden="true" />
        Collecting telemetry samples…
      </div>
    );
  }
  const coords = values.map((value, index) => {
    const x = (index * 600) / (values.length - 1);
    const y = 104 - Math.max(0, Math.min(100, value)) * 0.94;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const points = coords.join(" ");
  const lastCoord = coords[coords.length - 1].split(",");

  return (
    <svg
      className="resource-trend"
      viewBox="0 0 600 110"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      {[10, 33, 57, 80, 104].map((y) => (
        <line
          key={y}
          x1="0"
          y1={y}
          x2="600"
          y2={y}
          stroke="rgba(15, 23, 42, 0.08)"
          strokeDasharray="4 6"
        />
      ))}
      <polygon points={`0,110 ${points} 600,110`} fill={`url(#${gradientId})`} />
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={lastCoord[0]}
        cy={lastCoord[1]}
        r="3.5"
        fill={color}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export default function SystemMonitor({ compact = false, storageOnly = false }: { compact?: boolean; storageOnly?: boolean }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [history, setHistory] = useState<Metrics[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const sample = await api<Metrics>("/system/metrics", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setMetrics(sample);
        setHistory((items) => [...items, sample].slice(-60));
        setError("");
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Metrics unavailable");
        }
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  const cards = metrics
    ? [
        {
          name: "CPU utilization",
          tag: "CPU",
          value: metrics.cpu.percent,
          detail: `${metrics.cpu.physical_cores ?? "—"} cores · ${metrics.cpu.logical_cores ?? "—"} logical processors`,
          color: "blue",
        },
        {
          name: "Memory in use",
          tag: "RAM",
          value: metrics.memory.percent,
          detail: `${gigabytes(metrics.memory.used_bytes)} / ${gigabytes(metrics.memory.total_bytes)} used`,
          color: "violet",
        },
        {
          name: "Recording drive",
          tag: "DISK",
          value: metrics.disk.percent,
          detail: `${gigabytes(metrics.disk.free_bytes)} free of ${gigabytes(metrics.disk.total_bytes)}`,
          color: "mint",
        },
      ]
    : [];

  return (
    <section className="system-monitor" aria-label="Server system resources">
      <div className="section-title">
        <div>
          <h2>{storageOnly ? "Recording drive capacity" : "System resources"}</h2>
          <p>
            Backend host ·{" "}
            {compact ? "Current resource usage" : "Live samples every 5 seconds"}
          </p>
        </div>
        <span className={`sample-status ${error ? "stale" : ""}`}>
          <i aria-hidden="true" />
          {error
            ? "Update unavailable"
            : metrics
              ? `Updated ${new Date(metrics.sampled_at * 1000).toLocaleTimeString()}`
              : "Connecting…"}
        </span>
      </div>

      {error && (
        <div className="error" role="alert">
          {error}. Retrying automatically.
          {metrics && " Values below are from the last successful sample."}
        </div>
      )}

      {metrics?.resource_policy && metrics.resource_policy.level !== "normal" && (
        <div className="error" role="alert">
          Resource pressure: {metrics.resource_policy.level}. Existing recordings have priority.
          {metrics.resource_policy.level === "reduce" && " Optional AI processing is paused."}
          {metrics.resource_policy.level === "block" && " New workloads are temporarily paused."}
          {metrics.resource_policy.host_telemetry_stale && " Host resource monitoring is unavailable."}
          {!!metrics.resource_policy.missing_required?.length && ` Required readings missing: ${metrics.resource_policy.missing_required.join(", ")}.`}
          <p>Admission checks include container limits, so these may be higher than the host readings below.
            {metrics.resource_policy.metrics && Object.entries(metrics.resource_policy.metrics)
              .filter((entry): entry is [string, number] => entry[1] !== null && Number.isFinite(entry[1]))
              .map(([name, value]) => ` ${name.toUpperCase()}: ${value.toFixed(1)}%.`)}
            {` Block threshold: ${metrics.resource_policy.thresholds[2]}%.`}
          </p>
        </div>
      )}
      {!!metrics?.resource_policy?.unknown.length && <p>Unavailable resource readings: {metrics.resource_policy.unknown.join(", ")}.</p>}
      {metrics?.recorder_workers && <p role="status">Recording workers: {metrics.recorder_workers.filter(worker => worker.status === "running" && Date.now() / 1000 - worker.last_heartbeat_at < 45).reduce((total, worker) => total + worker.active_recorders, 0)} active recorder processes. {metrics.recorder_workers.some(worker => worker.status === "running" && Date.now() / 1000 - worker.last_heartbeat_at < 45) ? "Worker heartbeat received." : "No recent recorder heartbeat - check recorder service."}</p>}
      {metrics?.camera_capacity && <p role="status">
        Camera admission: {metrics.camera_capacity.running} active, {metrics.camera_capacity.pending} queued.
        {metrics.camera_capacity.admission_limit === 0 ? " No camera-count cap." : ` Configured camera cap: ${metrics.camera_capacity.admission_limit}.`}
        {metrics.camera_capacity.recorder_limit === 0 ? " No recorder-count cap." : ` Recorder cap: ${metrics.camera_capacity.recorder_limit}.`}
        {metrics.camera_capacity.admission_limit > 0 && metrics.camera_capacity.running >= metrics.camera_capacity.admission_limit && " The count cap can block cameras even when host CPU and RAM are free."}
      </p>}
      {metrics?.resource_policy?.container_limits && <p>
        API container ceiling: {metrics.resource_policy.container_limits.cpu_cores ?? "host-shared"} CPU cores;
        {metrics.resource_policy.container_limits.memory_limit_bytes
          ? ` ${gigabytes(metrics.resource_policy.container_limits.memory_working_set_bytes ?? 0)} working memory / ${gigabytes(metrics.resource_policy.container_limits.memory_limit_bytes)} limit.`
          : " host-shared memory."}
        {" Host readings below are not the container quota. Recorder limits are reported by the server updater."}
      </p>}

      {!metrics && !error && (
        <div className="metrics-loading">
          <div className="skeleton-cards" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <p>Reading CPU, memory and storage usage…</p>
        </div>
      )}

      <div className="resource-grid">
        {cards.filter(card => !storageOnly || card.tag === "DISK").map((card, index) => (
          <article
            className={`resource-card ${card.color}`}
            key={card.tag}
            style={{ "--stagger": index } as CSSProperties}
          >
            <div className="resource-label">
              <span>{card.name}</span>
              <b>{card.tag}</b>
            </div>
            <div className="resource-value">
              {card.value.toFixed(1)}
              <span>%</span>
              <small className={card.value >= (metrics?.resource_policy?.thresholds[0] ?? 75) ? "usage-high" : ""}>
                {card.value >= (metrics?.resource_policy?.thresholds[0] ?? 75) ? "High usage" : "Normal"}
              </small>
            </div>
            <div
              className="meter-track"
              role="progressbar"
              aria-label={`${card.name}: ${card.value.toFixed(1)}%`}
              aria-valuenow={Math.round(card.value)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="meter-fill"
                style={{ width: `${Math.max(2, Math.min(100, card.value))}%` }}
              />
            </div>
            <p>{card.detail}</p>
          </article>
        ))}
      </div>

      {!compact && !storageOnly && metrics && (
        <>
          <div className="trend-grid">
            <article className="panel trend-panel">
              <div className="section-title">
                <h2>CPU activity</h2>
                <span className="trend-badge blue">0–100%</span>
              </div>
              <Trend
                values={history.map((sample) => sample.cpu.percent)}
                label="CPU usage from this viewing session"
                color="#0284c7"
              />
              <div className="trend-caption">
                <span>Session trend · {history.length} samples</span>
                <span>Live</span>
              </div>
            </article>
            <article className="panel trend-panel">
              <div className="section-title">
                <h2>Memory activity</h2>
                <span className="trend-badge violet">0–100%</span>
              </div>
              <Trend
                values={history.map((sample) => sample.memory.percent)}
                label="Memory usage from this viewing session"
                color="#7c3aed"
              />
              <div className="trend-caption">
                <span>Session trend · {history.length} samples</span>
                <span>Live</span>
              </div>
            </article>
          </div>
          <div className="host-facts panel">
            <div>
              <span>Host uptime</span>
              <strong>{uptime(metrics.host_uptime_seconds)}</strong>
            </div>
            <div>
              <span>API process uptime</span>
              <strong>{uptime(metrics.api_uptime_seconds)}</strong>
            </div>
            <div>
              <span>API process memory</span>
              <strong>{Math.round(metrics.api_memory_bytes / 1024 ** 2)} MB</strong>
            </div>
            <div>
              <span>Available RAM</span>
              <strong>{gigabytes(metrics.memory.available_bytes)}</strong>
            </div>
          </div>
          <p className="camera-note">
            CPU and RAM include all applications on the backend host. Disk usage covers the entire
            volume containing recordings. Charts retain up to 60 samples while this page is open.
          </p>
        </>
      )}
    </section>
  );
}
