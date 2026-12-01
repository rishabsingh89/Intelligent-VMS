import { useEffect, useState } from "react";
import type { Camera } from "../api";
type Sample = { time: number; live: number; total: number };

export default function CameraLiveTrend({ cameras, loaded, stale }: { cameras: Camera[]; loaded: boolean; stale: boolean }) {
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    if (!loaded || stale) return;
    const sample = { time: Date.now(), total: cameras.length, live: cameras.filter(c => c.status === "running" && c.connection_status === "online").length };
    setSamples(previous => previous.length && sample.time - previous[previous.length - 1].time < 500 ? previous : [...previous, sample].slice(-120));
  }, [cameras, loaded, stale]);
  const top = Math.max(1, ...samples.map(s => s.total));
  const first = samples[0]?.time ?? 0;
  const last = samples.at(-1)?.time ?? first;
  const x = (time: number) => 48 + (time - first) / Math.max(1000, last - first) * 560;
  const y = (count: number) => 190 - count / top * 150;
  const ticks = Array.from(new Set([0, Math.ceil(top / 2), top]));
  const format = (time: number) => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return <div className="camera-live-trend">
    <div className="camera-live-trend-heading"><strong>Live Cameras Over Time</strong><span>Green: live · Grey: total cameras</span></div>
    <p>{stale ? "Updates paused — waiting for camera data." : "Line rises when cameras come online and falls when they disconnect."}</p>
    <svg viewBox="0 0 640 240" role="img" aria-label={`Live camera trend, ${samples.length} readings. Latest: ${samples.at(-1)?.live ?? "unavailable"} live cameras.`}>
      {ticks.map(tick => <g key={tick}><line x1="48" x2="608" y1={y(tick)} y2={y(tick)} stroke="#dce6df" /><text x="35" y={y(tick) + 4} textAnchor="end">{tick}</text></g>)}
      <text x="48" y="22">Camera count</text>
      {samples.length > 1 && <>
        <polyline points={samples.map(s => `${x(s.time)},${y(s.total)}`).join(" ")} fill="none" stroke="#77869b" strokeWidth="2" strokeDasharray="5 5" />
        <polyline points={samples.map(s => `${x(s.time)},${y(s.live)}`).join(" ")} fill="none" stroke="#23784b" strokeWidth="3" strokeLinejoin="round" />
      </>}
      {samples.map(s => <circle key={s.time} cx={x(s.time)} cy={y(s.live)} r="3" fill="#23784b"><title>{format(s.time)}: {s.live} live / {s.total} total cameras</title></circle>)}
      {!!samples.length && <text x="48" y="215">{format(first)}</text>}
      {samples.length > 1 && <text x="608" y="215" textAnchor="end">{format(last)}</text>}
    </svg>
    <small>{!loaded ? "Waiting for camera data…" : samples.length < 2 ? "Collecting readings — the line appears after the next refresh." : `${samples.length} readings since ${format(first)}. Unchanged camera counts produce a flat line.`} History starts when you open this dashboard.</small>
  </div>;
}
