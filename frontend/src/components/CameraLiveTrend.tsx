import { useEffect, useId, useState } from "react";

export type CameraSample = { time: number; live: number; total: number };

const formatTime = (time: number) => new Date(time).toLocaleTimeString([], {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export default function CameraLiveTrend({ samples, loaded, stale }: {
  samples: CameraSample[]; loaded: boolean; stale: boolean;
}) {
  const gradient = useId();
  const clip = useId();
  const [minutes, setMinutes] = useState(1);
  const [clock, setClock] = useState(samples.at(-1)?.time ?? Date.now());
  const [selectedTime, setSelectedTime] = useState<number | null>(null);
  const latest = samples.at(-1);
  useEffect(() => {
    if (!loaded || stale) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setClock(Date.now());
    }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1000 : 50);
    return () => window.clearInterval(timer);
  }, [loaded, stale]);

  const end = Math.max(latest?.time ?? clock, clock);
  const start = end - minutes * 60000;
  // Include one earlier point so a line crossing the left edge stays continuous.
  const firstVisible = samples.findIndex(sample => sample.time >= start);
  const visible = firstVisible < 0 ? [] : samples.slice(Math.max(0, firstVisible - 1));
  const top = Math.max(1, ...visible.map(sample => sample.total));
  const x = (time: number) => 48 + (time - start) / (end - start) * 560;
  const y = (count: number) => 190 - count / top * 150;
  const ticks = Array.from(new Set([0, Math.ceil(top / 2), top]));
  const path = (field: "live" | "total") => visible.map((sample, index) =>
    `${index ? "L" : "M"}${x(sample.time)},${y(sample[field])}`).join(" ");
  const livePath = path("live");
  const area = visible.length > 1
    ? `${livePath} L${x(visible.at(-1)!.time)},190 L${x(visible[0].time)},190 Z` : "";
  const selected = selectedTime === null ? null : visible.reduce<CameraSample | null>((best, sample) =>
    !best || Math.abs(sample.time - selectedTime) < Math.abs(best.time - selectedTime) ? sample : best, null);
  const reading = selected ?? latest;

  function inspect(clientX: number, bounds: DOMRect) {
    const fraction = (clientX - bounds.left) / bounds.width;
    setSelectedTime(start + Math.max(0, Math.min(1, (fraction * 640 - 48) / 560)) * (end - start));
  }

  return <div className={`camera-live-trend${stale ? " trend-stale" : ""}`}>
    <div className="camera-live-trend-heading">
      <div><h2>Live Cameras Over Time</h2><span>Actual camera status · updates about every 2.5 seconds</span></div>
      <div className="camera-trend-controls">
        <span className="camera-trend-status"><i />{stale ? "Updates paused" : loaded ? "Live" : "Connecting"}</span>
        <div role="group" aria-label="Graph time range">
          {[1, 5].map(value => <button key={value} type="button" aria-pressed={minutes === value}
            onClick={() => { setMinutes(value); setSelectedTime(null); }}>{value} min</button>)}
        </div>
      </div>
    </div>
    <div className="camera-trend-summary">
      <strong>{loaded && latest ? latest.live : "—"}<small> online</small></strong>
      <span>of {loaded && latest ? latest.total : "—"} cameras</span>
      <span className="camera-trend-legend"><i />Online <b />Total</span>
    </div>
    <svg viewBox="0 0 640 240" role="img" tabIndex={visible.length ? 0 : undefined}
      aria-label={`Live camera trend, ${samples.length} readings. Latest: ${latest?.live ?? "unavailable"} live cameras. Use arrow keys to inspect readings.`}
      onPointerMove={event => inspect(event.clientX, event.currentTarget.getBoundingClientRect())}
      onPointerDown={event => inspect(event.clientX, event.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => setSelectedTime(null)}
      onBlur={() => setSelectedTime(null)}
      onKeyDown={event => {
        if (event.key === "Escape") { setSelectedTime(null); return; }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const index = selected ? visible.indexOf(selected) : visible.length - 1;
        const next = visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)))];
        if (next) setSelectedTime(next.time);
      }}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#16a378" stopOpacity=".28" />
          <stop offset="100%" stopColor="#16a378" stopOpacity=".02" />
        </linearGradient>
        <clipPath id={clip}><rect x="46" y="26" width="565" height="168" /></clipPath>
      </defs>
      {ticks.map(tick => <g key={tick}>
        <line x1="48" x2="608" y1={y(tick)} y2={y(tick)} stroke="#e6edf2" strokeDasharray="3 5" />
        <text x="35" y={y(tick) + 4} textAnchor="end">{tick}</text>
      </g>)}
      <text x="48" y="20">Cameras</text>
      <g clipPath={`url(#${clip})`}>
        <path d={area} className="camera-trend-fill" fill={`url(#${gradient})`} />
        <path d={path("total")} className="camera-trend-total" />
        <path d={livePath} className="camera-trend-line" />
        {latest && x(latest.time) >= 48 && <g className="camera-trend-tip" transform={`translate(${x(latest.time)},${y(latest.live)})`}>
          {!stale && <circle className="camera-trend-pulse" r="9" />}
          <circle r="4" fill="#13976e" stroke="white" strokeWidth="2" />
        </g>}
        {selected && <g>
          <line x1={x(selected.time)} x2={x(selected.time)} y1="30" y2="190" stroke="#7c8da3" strokeDasharray="3 3" />
          <circle cx={x(selected.time)} cy={y(selected.live)} r="5" fill="white" stroke="#13976e" strokeWidth="2" />
        </g>}
      </g>
      {[0, .5, 1].map(fraction => <text key={fraction} x={48 + fraction * 560} y="218"
        textAnchor={fraction === 0 ? "start" : fraction === 1 ? "end" : "middle"}>{formatTime(start + fraction * (end - start))}</text>)}
      {!latest && <text x="328" y="110" textAnchor="middle">{loaded ? "No camera readings yet" : "Waiting for camera data…"}</text>}
    </svg>
    <div className="camera-trend-footer" aria-live={selected ? "polite" : "off"}>
      <span>{reading ? `${selected ? "Reading" : "Last reading"} ${formatTime(reading.time)} · ${reading.live} online / ${reading.total} total` : "Waiting for camera data…"}</span>
      <small>{stale ? "Waiting for fresh camera data." : samples.length < 2 ? "Collecting readings…" : "Hover or tap to inspect"}</small>
    </div>
  </div>;
}
