import type { Camera, Segment } from "../api";

export type RecordingBookmark = {
  id: string;
  title: string;
  notes: string;
  start_seconds: number;
  end_seconds: number;
};

export type PersonalLayout = {
  id: string;
  name: string;
  camera_ids: string[];
  grid_columns: number;
};

export type RecordingPolicy = {
  mode: "continuous" | "scheduled";
  timezone: string;
  windows: { days: number[]; start_minute: number; end_minute: number }[];
};

export function recordingSearchQuery(filters: {
  from: string; to: string; status: string; cameraId: string; query: string; offset: number;
}): { path: string; error: string } {
  const from = filters.from ? new Date(filters.from).getTime() / 1000 : null;
  const to = filters.to ? new Date(filters.to).getTime() / 1000 : null;
  if ((from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to))) {
    return { path: "", error: "Enter valid recording dates." };
  }
  if (from !== null && to !== null && from > to) {
    return { path: "", error: "From must be before or equal to To." };
  }
  const params = new URLSearchParams({ limit: "50", offset: String(filters.offset) });
  // Omitting status represents All, including servers that accept exact statuses only.
  if (filters.status !== "all") params.set("status", filters.status);
  if (from !== null) params.set("from_time", String(from));
  if (to !== null) params.set("to_time", String(to));
  if (filters.cameraId !== "all") params.set("camera_id", filters.cameraId);
  if (filters.query.trim()) params.set("q", filters.query.trim());
  return { path: `/recording-search?${params}`, error: "" };
}

// Apply the saved order to already-filtered cameras, before pagination.
export function layoutCameras(cameras: Camera[], layout: PersonalLayout | null): Camera[] {
  if (!layout) return cameras;
  const byId = new Map(cameras.map(camera => [camera.id, camera]));
  return [...new Set(layout.camera_ids)].flatMap(id => {
    const camera = byId.get(id);
    return camera ? [camera] : [];
  });
}

export function bookmarkError(title: string, start: number, end: number, duration: number | null): string {
  if (!title.trim()) return "Enter a bookmark title.";
  if (duration === null || !Number.isFinite(duration) || duration <= 0) return "Recording duration is not available yet.";
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || end > duration) {
    return `Use a start of at least 0 and an end at or after the start, within ${duration} seconds.`;
  }
  return "";
}

export function bookmarkSegment(segments: Segment[], seconds: number) {
  const index = segments.findIndex(item => seconds >= item.start_seconds && seconds < item.end_seconds);
  if (index < 0 && segments.length && seconds === segments[segments.length - 1].end_seconds) {
    const last = segments.length - 1;
    return { index: last, offset: seconds - segments[last].start_seconds };
  }
  return index < 0 ? null : { index, offset: seconds - segments[index].start_seconds };
}

export function policyError(policy: RecordingPolicy): string {
  try {
    if (!policy.timezone.trim()) return "Choose UTC or an IANA timezone.";
    new Intl.DateTimeFormat("en", { timeZone: policy.timezone });
  } catch { return "Enter a valid IANA timezone, such as Asia/Kolkata, or UTC."; }
  if (policy.windows.length > 64) return "Use at most 64 recording windows.";
  for (const window of policy.windows) {
    if (!window.days.length || new Set(window.days).size !== window.days.length || window.days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
      return "Choose at least one weekday for every window.";
    }
    if (!Number.isInteger(window.start_minute) || !Number.isInteger(window.end_minute) ||
      window.start_minute < 0 || window.start_minute > 1439 || window.end_minute < 1 ||
      window.end_minute > 1440 || window.start_minute >= window.end_minute) {
      return "Windows must end after they start on the same day. Split overnight windows across two days.";
    }
  }
  for (let day = 0; day < 7; day++) {
    const windows = policy.windows.filter(window => window.days.includes(day)).sort((a, b) => a.start_minute - b.start_minute);
    if (windows.some((window, index) => index > 0 && window.start_minute < windows[index - 1].end_minute)) {
      return "Recording windows must not overlap on the same weekday.";
    }
  }
  return "";
}

// Read responses may contain metadata such as active_now; writes forbid extras.
export function policyPayload(policy: RecordingPolicy): RecordingPolicy {
  return { mode: policy.mode, timezone: policy.timezone, windows: policy.windows.map(({ days, start_minute, end_minute }) => ({ days, start_minute, end_minute })) };
}

export function timeToMinute(time: string): number {
  if (!/^\d{2}:\d{2}$/.test(time)) return NaN;
  const [hours, minutes] = time.split(":").map(Number);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : NaN;
}

// The shared API helper expects JSON. DELETE also supports a bodyless 204.
export async function deleteWorkflow(path: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`/api${path}`, {
    method: "DELETE", credentials: "same-origin", headers: { "X-VMS-Request": "1" }, signal,
  });
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event("session-expired"));
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (${response.status})`);
  }
}
