import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { RecordingDetail, Segment } from "../api";
import { bookmarkSegment } from "./vmsWorkflows";
import type { RecordingBookmark } from "./vmsWorkflows";

export function bookmarkPlan(segments: Segment[], start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null;
  const first = bookmarkSegment(segments, start);
  if (!first) return null;
  if (start === end) return first;
  let cursor = start;
  for (let i = first.index; i < segments.length; i++) {
    const item = segments[i];
    if (item.start_seconds > cursor + 0.001) return null;
    cursor = Math.max(cursor, item.end_seconds);
    if (cursor >= end) return first;
  }
  return null;
}

export function useBookmarkPlayback(detail: RecordingDetail | null, segment: Segment | null,
  player: RefObject<HTMLVideoElement | null>, select: (segment: Segment) => void, onError: (text: string) => void) {
  const pending = useRef<{ id: string; offset: number; point: boolean } | null>(null);
  const active = useRef<{ end: number; finished: boolean } | null>(null);
  const [label, setLabel] = useState("");
  function cancel() { pending.current = null; active.current = null; setLabel(""); }
  useEffect(() => { cancel(); }, [detail?.id]);
  function metadata(video: HTMLVideoElement) {
    const seek = pending.current;
    if (!seek || seek.id !== segment?.id) return false;
    pending.current = null;
    if (!Number.isFinite(video.duration) || seek.offset > video.duration + 0.1) {
      cancel(); video.pause(); onError("That bookmark position is not available in this clip."); return true;
    }
    video.currentTime = Math.min(seek.offset, video.duration);
    if (seek.point) { video.pause(); return true; }
    return false;
  }
  function start(bookmark: RecordingBookmark) {
    if (!detail) return;
    const plan = bookmarkPlan(detail.segments, bookmark.start_seconds, bookmark.end_seconds);
    if (!plan) { cancel(); onError("This bookmark includes missing footage. Choose another range or clip."); return; }
    const target = detail.segments[plan.index];
    const point = bookmark.start_seconds === bookmark.end_seconds;
    active.current = point ? { end: bookmark.end_seconds, finished: true } : { end: bookmark.end_seconds, finished: false };
    pending.current = { id: target.id, offset: plan.offset, point };
    setLabel(`${point ? "Paused at" : "Reviewing"} bookmark: ${bookmark.title}`);
    onError("");
    if (segment?.id !== target.id) select(target);
    else if (player.current && player.current.readyState >= 1) {
      const stop = metadata(player.current);
      if (!stop) void player.current.play().catch(() => onError("Press Play to review this bookmark."));
    }
  }
  function time(video: HTMLVideoElement) {
    const range = active.current;
    if (!range || range.finished || !segment || pending.current) return;
    if (segment.start_seconds + video.currentTime >= range.end) {
      range.finished = true; video.pause();
      video.currentTime = Math.max(0, Math.min(video.duration, range.end - segment.start_seconds));
      setLabel("Bookmark range finished. Select another bookmark or continue normal playback.");
    }
  }
  function ended() {
    const range = active.current;
    if (!range) return false;
    if (range.finished || !detail || !segment) return true;
    const index = detail.segments.findIndex(item => item.id === segment.id);
    const next = detail.segments[index + 1];
    if (range.end <= segment.end_seconds + 0.001) {
      range.finished = true; setLabel("Bookmark range finished.");
    } else if (next && next.start_seconds <= segment.end_seconds + 0.001) {
      pending.current = { id: next.id, offset: 0, point: false }; select(next);
    } else { cancel(); onError("The next saved clip is unavailable. Bookmark playback stopped."); }
    return true;
  }
  function playing() {
    // A manual Play after a finished range/point returns to the user's normal
    // auto-next preference, without advancing automatically at the range boundary.
    if (active.current?.finished && !pending.current) cancel();
  }
  return { start, cancel, metadata, time, ended, playing, label };
}
