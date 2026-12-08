import { useEffect, useState } from "react";
import type { RefObject } from "react";

export function clampedSeek(current: number, delta: number, duration: number) {
  return Number.isFinite(current) && Number.isFinite(delta) && Number.isFinite(duration) && duration > 0
    ? Math.max(0, Math.min(duration, current + delta)) : null;
}

export default function PlaybackReview({ player, segmentId, onManualSeek }: {
  player: RefObject<HTMLVideoElement | null>; segmentId: string; onManualSeek: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [horizontal, setHorizontal] = useState(50);
  const [vertical, setVertical] = useState(50);
  const [notice, setNotice] = useState("");
  const zoomAvailable = typeof CSS !== "undefined" && CSS.supports("object-view-box", "inset(25%)");
  useEffect(() => { setZoom(1); setHorizontal(50); setVertical(50); setNotice(""); }, [segmentId]);
  useEffect(() => {
    const video = player.current;
    if (!video || !zoomAvailable) return;
    const cropped = 100 - 100 / zoom;
    const left = cropped * horizontal / 100, top = cropped * vertical / 100;
    video.style.setProperty("object-view-box", zoom === 1 ? "none" : `inset(${top}% ${cropped - left}% ${cropped - top}% ${left}%)`);
    return () => { video.style.removeProperty("object-view-box"); };
  }, [zoom, horizontal, vertical, segmentId, player, zoomAvailable]);
  function jump(seconds: number) {
    const video = player.current;
    if (!video || video.readyState < 1) { setNotice("Wait for the clip to load."); return; }
    const next = clampedSeek(video.currentTime, seconds, video.duration);
    if (next === null) { setNotice("The clip duration is not available yet."); return; }
    onManualSeek(); video.pause(); video.currentTime = next;
    setNotice(`Paused at ${next.toFixed(1)} seconds in this clip.`);
  }
  return <details className="feature-disclosure playback-review"><summary>Review tools — jump and zoom</summary><div className="feature-content">
    <div className="feature-actions"><button type="button" className="secondary" onClick={() => jump(-10)}>Back 10 seconds</button><button type="button" className="secondary" onClick={() => jump(10)}>Forward 10 seconds</button>
      {zoomAvailable && <><label>Digital zoom<select aria-label="Playback digital zoom" value={zoom} onChange={event => setZoom(Number(event.target.value))}>{[1, 1.5, 2, 3, 4].map(value => <option key={value} value={value}>{value}×</option>)}</select></label><button type="button" className="secondary" disabled={zoom === 1} onClick={() => { setZoom(1); setHorizontal(50); setVertical(50); }}>Reset zoom</button></>}
    </div>
    {zoomAvailable && zoom > 1 && <div className="feature-actions"><label>Move left / right<input type="range" min="0" max="100" value={horizontal} onChange={event => setHorizontal(Number(event.target.value))} /></label><label>Move up / down<input type="range" min="0" max="100" value={vertical} onChange={event => setVertical(Number(event.target.value))} /></label></div>}
    <small>Jumps stay within this clip and pause for review. {zoomAvailable ? "Zoom changes only the display, not the saved footage." : "Digital crop zoom is not supported by this browser; native playback remains available."} This is not frame-accurate stepping.</small>
    {notice && <p role="status">{notice}</p>}
  </div></details>;
}
