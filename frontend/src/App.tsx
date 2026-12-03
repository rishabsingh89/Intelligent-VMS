import { useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import type Hls from "hls.js";
import { api } from "./api";
import { saveRecording, supportsSavePicker } from "./download";
import { runSequentialBatch } from "./batch";
import { createControlRoom } from "./controlRoom";
import Icon from "./components/Icon";
import LoginPage from "./components/LoginPage";
import DashboardView from "./components/DashboardView";
import LiveCamerasView from "./components/LiveCamerasView";
import SystemMonitor from "./components/SystemMonitor";
import StorageSettings from "./components/StorageSettings";
import { AlertReview, CameraDirectory } from "./components/OperationsPanels";
import { startPolling } from "./poll";
import type { AccessRole, AuditEvent, Camera, CameraAlert, DetectionResult, Recording, RecordingDetail, Segment, Session, UserAccount } from "./api";

type UserDialog = {
  mode: "create" | "edit" | "password";
  user: UserAccount | null;
};

function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const value = Math.floor(seconds);
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function size(bytes: number) {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function Brand() {
  return <div className="brand"><img className="client-emblem" src="/branding/eyroviz.svg" alt="Eyroviz" /><div>EYROVIZ<span>Technologies</span><small>Camera System</small></div></div>;
}

function CameraFeed({
  camera,
  index = 0,
  onControl,
  onRemove,
  onSnapshot,
  onToggleAI,
  canManage,
  sampleIntervalMs,
  alertCount,
  streamingMode,
}: {
  camera: Camera & { playback_revision?: number };
  index?: number;
  onControl: (action: "start" | "stop" | "restart") => void;
  onRemove: () => void;
  onSnapshot: (message: string) => void;
  onToggleAI: () => void;
  canManage: boolean;
  sampleIntervalMs: number;
  alertCount: number;
  streamingMode: "mediamtx" | "mjpeg";
}) {
  const video = useRef<HTMLVideoElement>(null);
  const streamImage = useRef<HTMLImageElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamRetry, setStreamRetry] = useState(0);
  const [aiResult, setAiResult] = useState<DetectionResult | null>(null);
  const [aiError, setAiError] = useState("");
  const feedState = camera.status === "stopped" ? "stopped"
    : (streamError ? "error" : camera.connection_status ?? "connecting");

  useEffect(() => {
    setStreamError(false);
    setStreamRetry(0);
    setAiResult(null);
  }, [camera.id, camera.status, camera.playback_revision]);

  useEffect(() => {
    if (camera.source_type !== "rtsp" || streamingMode !== "mjpeg" || camera.status !== "running" || !streamError) return;
    const retryTimer = window.setTimeout(() => {
      setStreamError(false);
      setStreamRetry((value) => value + 1);
    }, 3000);
    return () => window.clearTimeout(retryTimer);
  }, [camera.id, camera.source_type, camera.status, streamingMode, streamError]);

  useEffect(() => {
    if (camera.source_type !== "rtsp" || streamingMode !== "mediamtx" || camera.status !== "running" || !video.current) return;
    const player = video.current;
    const streamName = camera.has_substream && !expanded ? `${camera.id}-preview` : camera.id;
    const source = `/live/${streamName}/index.m3u8`;
    let hls: Hls | null = null;
    let retryTimer: number | undefined;
    let cancelled = false;
    const retry = () => {
      if (retryTimer || cancelled) return;
      setStreamError(true);
      retryTimer = window.setTimeout(() => setStreamRetry((value) => value + 1), 3000);
    };
    if (player.canPlayType("application/vnd.apple.mpegurl")) {
      player.src = source;
      player.addEventListener("error", retry, { once: true });
    } else {
      void import("hls.js").then(({ default: HlsPlayer }) => {
        if (cancelled) return;
        if (!HlsPlayer.isSupported()) { retry(); return; }
        hls = new HlsPlayer({ enableWorker: true, lowLatencyMode: true, maxBufferLength: 4 });
        hls.loadSource(source);
        hls.attachMedia(player);
        hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
          if (data.fatal) retry();
        });
        void player.play().catch(() => {});
      }).catch(() => {
        if (!cancelled) retry();
      });
    }
    if (player.src) void player.play().catch(() => {});
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      player.removeEventListener("error", retry);
      hls?.destroy();
      player.removeAttribute("src");
      player.load();
    };
  }, [camera.id, camera.source_type, camera.status, camera.has_substream, camera.playback_revision, streamRetry, expanded, streamingMode]);

  useEffect(() => {
    const onFullscreen = () => setExpanded(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => document.removeEventListener("fullscreenchange", onFullscreen);
  }, []);

  useEffect(() => {
    setAiResult(null);
    setAiError("");
    if (!camera.ai_enabled || camera.status !== "running") return;
    let cancelled = false;
    let busy = false;
    let clearResult: number | undefined;

    async function sampleFrame() {
      if (busy || cancelled) return;
      if (camera.source_type === "rtsp" && camera.connection_status !== "online") return;
      if (camera.source_type === "rtsp" && streamingMode === "mediamtx") {
        busy = true;
        try {
          const result = await api<DetectionResult>(`/cameras/${camera.id}/ai/detections`);
          if (!cancelled && result.processed_at > 0 && Date.now() / 1000 - result.processed_at < 10) {
            setAiResult(result);
            setAiError("");
          } else if (!cancelled) {
            setAiResult(null);
            setAiError("AI results unavailable or stale");
          }
        } catch {
          if (!cancelled) { setAiResult(null); setAiError("AI unavailable"); }
        } finally {
          busy = false;
        }
        return;
      }
      setAiError("Configure the analytics worker");

    }

    const initial = window.setTimeout(() => void sampleFrame(), 500);
    const timer = window.setInterval(() => void sampleFrame(), sampleIntervalMs);
    return () => {
      cancelled = true;
      window.clearTimeout(initial);
      window.clearTimeout(clearResult);
      window.clearInterval(timer);
    };
  }, [camera.ai_enabled, camera.connection_status, camera.id, camera.source_type, camera.status, camera.playback_revision, sampleIntervalMs, streamingMode]);

  function captureSnapshot() {
    const el = video.current;
    if (!el || !el.videoWidth || !el.videoHeight) {
      onSnapshot("Wait for video frame to load before capturing snapshot.");
      return;
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = el.videoWidth;
      canvas.height = el.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const safeName = camera.name.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
      const link = document.createElement("a");
      link.download = `${safeName}-${stamp}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
      onSnapshot(`Snapshot saved for ${camera.name}`);
    } catch {
      onSnapshot("Snapshot unavailable for this video stream.");
    }
  }

  return (
    <article
      className="camera-card"
      aria-label={camera.name}
      style={{ "--stagger": index } as CSSProperties}
    >
      <div className="camera-screen" ref={screen}>
        <span className="fullscreen-camera-name">{camera.name}</span>
        {camera.status === "running" && camera.source_type === "rtsp" && streamingMode === "mjpeg" ? (
          <><img ref={streamImage} className="rtsp-stream" src={`/api/cameras/${camera.id}/stream?revision=${camera.playback_revision ?? 0}&retry=${streamRetry}`} alt={`${camera.name} live feed`} onLoad={() => setStreamError(false)} onError={() => setStreamError(true)} />{feedState !== "online" && <div className="rtsp-connecting">{feedState === "offline" ? "Camera offline · retrying" : feedState === "error" ? "Preview unavailable · retrying" : "Connecting to camera…"}</div>}</>
        ) : camera.status === "running" && camera.source_type === "rtsp" ? (
          <><video ref={video} className="rtsp-stream" autoPlay muted playsInline onPlaying={() => setStreamError(false)} />{feedState !== "online" && <div className="rtsp-connecting">{feedState === "offline" ? "Camera offline · retrying" : feedState === "reconnecting" ? "Reconnecting to camera…" : feedState === "error" ? "Preview unavailable · retrying" : "Connecting to camera…"}</div>}</>
        ) : (
          <div className="camera-placeholder">
            <span className="camera-placeholder-icon">◉</span>
            <strong>{camera.status === "stopped" ? "Camera Stopped" : "No Video Feed"}</strong>
            <small>{camera.status === "stopped" ? "Press Start to watch live" : (camera.location || "RTSP Camera")}</small>
          </div>
        )}
        {camera.ai_enabled && aiResult && <svg className="detection-overlay" viewBox={`0 0 ${aiResult.width} ${aiResult.height}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${aiResult.detections.length} detected objects`}>
          {aiResult.detections.map((detection, detectionIndex) => {
            const [x1, y1, x2, y2] = detection.bbox;
            return <g key={detectionIndex}>
              <rect x={x1} y={y1} width={x2 - x1} height={y2 - y1} />
              <text x={x1} y={Math.max(16, y1 - 5)}>{detection.class_name} {Math.round(detection.confidence * 100)}%</text>
            </g>;
          })}
        </svg>}
        <span className={`camera-live ${feedState}`}>
          <i /> {feedState === "online" ? "ONLINE" : feedState === "stopped" ? "STOPPED" : feedState === "offline" ? "OFFLINE" : "CONNECTING"}
        </span>
        {camera.status === "running" && (
          <>
            {streamingMode === "mediamtx" && <button
              type="button"
              className="snapshot-button"
              title="Capture PNG snapshot"
              onClick={captureSnapshot}
            >
              Snapshot
            </button>}
            <button type="button" className="fullscreen-button" aria-pressed={expanded} title={expanded ? "Exit fullscreen" : "Fullscreen"} aria-label={expanded ? `Exit ${camera.name} fullscreen` : `Open ${camera.name} fullscreen`} onClick={async () => {
              try {
                if (document.fullscreenElement === screen.current) await document.exitFullscreen();
                else if (screen.current?.requestFullscreen) await screen.current.requestFullscreen();
                else onSnapshot("Fullscreen is not supported by this browser.");
              } catch { onSnapshot("Fullscreen could not open. Try again or use a supported browser."); }
            }}>
              ⛶
            </button>
            {camera.source_type === "rtsp" && streamingMode === "mediamtx" && <button className="webrtc-button" type="button" title="Open low-latency WebRTC view" onClick={() => window.open(`/live-webrtc/${camera.id}`, "_blank", "noopener,noreferrer")}>WebRTC ↗</button>}
          </>
        )}
        {camera.ai_enabled && <span className="ai-indicator">{aiError || (aiResult ? `AI ON · ${aiResult.detections.length} objects` : "Awaiting AI results")}</span>}
        {alertCount > 0 && <span className="camera-alert-indicator">{alertCount} alert{alertCount === 1 ? "" : "s"} to review</span>}
      </div>
      <div className="camera-card-info">
        <div>
          <strong>{camera.name}</strong>
          <small>{camera.location || "No station set"}</small>
          <small>{camera.status === "stopped" ? "Recording: Off" : camera.recording_status === "online" ? "Recording: Saving" : "Recording: Waiting"}</small>
        </div>
      </div>
      <div className="camera-card-actions">
        {camera.status === "running" && <a className="camera-recordings-link" href={`?view=live&camera=${encodeURIComponent(camera.id)}`} target="_blank" rel="noopener noreferrer" aria-label={`Open live video for ${camera.name} in a new tab`}>Open live video &#8599;</a>}
        {canManage && (camera.status === "running" ? (
          <button className="secondary" onClick={() => onControl("stop")}>Stop</button>
        ) : (
          <button className="secondary" onClick={() => onControl("start")}>Start</button>
        ))}
        {canManage && <button className="text-button" onClick={() => onControl("restart")}>Restart</button>}
        {canManage && camera.ai_available && <button className="text-button" onClick={onToggleAI}>{camera.ai_enabled ? "Alerts: ON" : "Alerts: OFF"}</button>}
        {canManage && <button className="remove-camera" onClick={onRemove} title="Delete camera" aria-label={`Delete ${camera.name}`}>×</button>}
      </div>
    </article>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState("");
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [alerts, setAlerts] = useState<CameraAlert[]>([]);
  const [alertsError, setAlertsError] = useState(false);
  const [alertsLoaded, setAlertsLoaded] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshError, setRefreshError] = useState("");
  const [largeControls, setLargeControls] = useState(false);
  const [nightWall, setNightWall] = useState(true);
  const [recordingFrom, setRecordingFrom] = useState("");
  const [recordingTo, setRecordingTo] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activePage, setActivePage] = useState<"dashboard" | "system" | "cameras" | "recordings" | "users" | "roles" | "audit" | "management" | "analytics" | "alerts" | "storage" | "settings">("dashboard");
  const [clock, setClock] = useState(new Date());
  const [cameraSearch, setCameraSearch] = useState("");
  const [cameraFilter, setCameraFilter] = useState("all");
  const [cameraLocationFilter, setCameraLocationFilter] = useState("all");
  const [gridColumns, setGridColumns] = useState("auto");
  const [controlRoom, setControlRoom] = useState(false);
  const [cameraPage, setCameraPage] = useState(0);
  const [camerasPerPage, setCamerasPerPage] = useState<9 | 16>(9);
  const [rtspDialog, setRtspDialog] = useState(false);
  const [rtspUrl, setRtspUrl] = useState("");
  const [rtspPreviewUrl, setRtspPreviewUrl] = useState("");
  const [cameraName, setCameraName] = useState("");
  const [cameraLocation, setCameraLocation] = useState("");
  const [cameraSaving, setCameraSaving] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecordingDetail | null>(null);
  const [segment, setSegment] = useState<Segment | null>(null);
  const [downloadFormat, setDownloadFormat] = useState("mp4");
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  async function downloadRecording(kind: "videos" | "segments", id: string) {
    if (downloadBusy) return;
    setDownloadBusy(true);
    setDownloadError("");
    try {
      await saveRecording(
        `/api/${kind}/${encodeURIComponent(id)}/download?format=${downloadFormat}`,
        `${kind === "videos" ? "recording" : "clip"}-${id}.${downloadFormat}`,
        downloadFormat,
      );
      pushToast(supportsSavePicker() ? "Video saved to your selected location." : "Video sent to browser downloads.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setDownloadError(error instanceof Error ? error.message : "Download failed. Please try again.");
    } finally {
      setDownloadBusy(false);
    }
  }
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [playerError, setPlayerError] = useState("");
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>([]);
  const [accessRoles, setAccessRoles] = useState<AccessRole[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [userDialog, setUserDialog] = useState<UserDialog | null>(null);
  const [userForm, setUserForm] = useState({ full_name: "", username: "", email: "", password: "", role_id: "viewer" });
  const [userSaving, setUserSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  const [recordingFilter, setRecordingFilter] = useState<"all" | "ready" | "processing" | "failed">("all");
  const [recordingCameraFilter, setRecordingCameraFilter] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("view") === "recordings" ? params.get("camera") || "all" : "all";
  });
  const [auditFilter, setAuditFilter] = useState<"all" | "success" | "failure">("all");
  const [auditSearch, setAuditSearch] = useState("");
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [batchBusy, setBatchBusy] = useState(false);
  const detailVideo = useRef<HTMLVideoElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const controlRoomRef = useRef<ReturnType<typeof createControlRoom> | null>(null);
  const canOpenControlRoom = !!session?.permissions.includes("camera.read") && activePage === "cameras";

  useEffect(() => {
    setControlRoom(false);
    if (!canOpenControlRoom || !workspaceRef.current) return;
    const controller = createControlRoom(workspaceRef.current, setControlRoom, pushToast);
    controlRoomRef.current = controller;
    return () => {
      controller.dispose();
      controlRoomRef.current = null;
    };
  }, [canOpenControlRoom]);

  function pushToast(text: string) {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-3), { id, text }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, 3800);
  }

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);



  useEffect(() => {
    if (detailVideo.current) {
      detailVideo.current.playbackRate = playbackRate;
    }
  }, [playbackRate, segment]);

  useEffect(() => {
    if (!detail || detail.status !== "ready" || !detail.segments.length) return;
    setSegment((current) => {
      if (current && detail.segments.some((item) => item.id === current.id)) {
        return current;
      }
      return detail.segments[0];
    });
  }, [detail]);

  useEffect(() => {
    setCameraPage(0);
  }, [cameraSearch, cameraFilter, cameraLocationFilter, camerasPerPage]);

  useEffect(() => {
    if (!session) return;
    const required: Record<string, string> = { dashboard: "camera.read", cameras: "camera.read", management: "camera.read", analytics: "camera.read", recordings: "recording.read", alerts: "alerts.read", system: "health.read", storage: "storage.read", users: "user.read", roles: "role.read", audit: "audit.read" };
    if (required[activePage] && !session.permissions.includes(required[activePage])) setActivePage("settings");
  }, [session, activePage]);

  useEffect(() => {
    if (session) return;
    setRefreshError("");
    setUserDialog(null);
    setRtspDialog(false);
    setRtspUrl("");
    setRtspPreviewUrl("");
    setSelectedId(null);
    setShowPassword(false);
  }, [session]);

  useEffect(() => {
    if (!session?.permissions.includes("camera.read")) return;
    const params = new URLSearchParams(window.location.search);
    const cameraId = params.get("camera");
    if (params.get("view") === "live" && cameraId) {
      setCameraSearch(cameraId);
      setCameraFilter("all");
      setCameraLocationFilter("all");
      setCameraPage(0);
      setGridColumns("1");
      setActivePage("cameras");
    }
  }, [session]);

  useEffect(() => {
    if (!session?.permissions.includes("recording.read")) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "recordings") {
      setRecordingCameraFilter(params.get("camera") || "all");
      setOffset(0);
      setActivePage("recordings");
    }
  }, [session]);

  useEffect(() => {
    const expired = () => {
      setSession(null);
      setRecordings([]);
      setCameras([]);
      setUserAccounts([]);
      setAuditEvents([]);
      setAlerts([]);
      setAlertsLoaded(false);
      setAlertsError(false);
      setDataLoaded(false);
      setLastUpdated(null);
      setDetail(null);
      setSegment(null);
      setActivePage("dashboard");
    };
    window.addEventListener("session-expired", expired);
    api<Session>("/auth/session")
      .then(setSession)
      .catch(() => {})
      .finally(() => setChecking(false));
    return () => {
      window.removeEventListener("session-expired", expired);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const videoParams = new URLSearchParams({ limit: "50", offset: String(offset) });
        if (recordingCameraFilter !== "all") videoParams.set("camera_id", recordingCameraFilter);
        if (search.trim()) videoParams.set("q", search.trim());
        const [items, cameraItems] = await Promise.all([
          session?.permissions.includes("recording.read") ? api<Recording[]>(`/videos?${videoParams.toString()}`, { signal: controller.signal }) : Promise.resolve([] as Recording[]),
          session?.permissions.includes("camera.read") ? api<Camera[]>("/cameras?limit=500", { signal: controller.signal }) : Promise.resolve([] as Camera[]),
        ]);
        if (controller.signal.aborted) return;
        setRecordings(items);
        setCameras(cameraItems);
        setDataLoaded(true);
        setLastUpdated(new Date());
        setRefreshError("");
        if (selectedId) {
          const item = await api<RecordingDetail>(`/videos/${selectedId}`, {
            signal: controller.signal,
          });
          if (!controller.signal.aborted) setDetail(item);
        }
      } catch (reason) {
        if (!controller.signal.aborted)
          setRefreshError(
            reason instanceof Error
              ? reason.message
              : "Could not refresh recordings",
          );
      } finally {
        if (!controller.signal.aborted)
          timer = window.setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [session, selectedId, offset, recordingCameraFilter, search]);

  useEffect(() => {
    if (!session?.permissions.includes("alerts.read")) return;
    return startPolling(async (signal) => {
      const items = await api<CameraAlert[]>("/alerts?limit=50", { signal });
      if (!signal.aborted) { setAlerts(items); setAlertsError(false); setAlertsLoaded(true); }
    }, 10000, () => setAlertsError(true));
  }, [session]);

  async function acknowledgeAlert(alertId: string) {
    try {
      await api(`/alerts/${alertId}/acknowledge`, { method: "POST" });
      setAlerts((items) => items.map((item) => item.id === alertId ? { ...item, acknowledged_at: Date.now() / 1000 } : item));
    } catch {
      pushToast("Could not acknowledge alert");
    }
  }

  useEffect(() => {
    if (!session) return;
    const activeSession = session;
    let cancelled = false;
    async function loadAdminPage() {
      try {
        if (activePage === "users" && activeSession.permissions.includes("user.read")) {
          const [accounts, roles] = await Promise.all([
            api<UserAccount[]>("/users"),
            activeSession.permissions.includes("role.read") ? api<AccessRole[]>("/roles") : Promise.resolve([] as AccessRole[]),
          ]);
          if (!cancelled) {
            setUserAccounts(accounts);
            setAccessRoles(roles);
          }
        } else if (activePage === "roles" && activeSession.permissions.includes("role.read")) {
          const roles = await api<AccessRole[]>("/roles");
          if (!cancelled) setAccessRoles(roles);
        } else if (activePage === "audit" && activeSession.permissions.includes("audit.read")) {
          const events = await api<AuditEvent[]>("/audit-logs?limit=200");
          if (!cancelled) setAuditEvents(events);
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load administration data");
      }
    }
    void loadAdminPage();
    return () => { cancelled = true; };
  }, [session, activePage]);

  async function login(event: FormEvent) {
    event.preventDefault();
    setSigningIn(true);
    setError("");
    try {
      await api("/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      setSession(await api<Session>("/auth/session"));
      setActivePage("dashboard");
      setPassword("");
    } catch (reason) {
        setError(reason instanceof TypeError || reason instanceof SyntaxError
          ? "Unable to reach the sign-in service. Check your connection and try again."
          : reason instanceof Error ? reason.message : "Sign-in failed. Please try again.");
    } finally {
      setSigningIn(false);
    }
  }

  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
      setSession(null);
      setDetail(null);
      setSegment(null);
      setSelectedId(null);
      setRecordings([]);
      setCameras([]);
      setUserAccounts([]);
      setAuditEvents([]);
        setAlerts([]);
        setAlertsLoaded(false);
        setAlertsError(false);
        setDataLoaded(false);
        setLastUpdated(null);
        setActivePage("dashboard");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sign-out failed");
    }
  }

  function closeUserDialog() {
    setUserDialog(null);
    setError("");
  }

  function closeRtspDialog() {
    setRtspDialog(false);
    setRtspUrl("");
    setRtspPreviewUrl("");
    setError("");
  }

  function openUserDialog(mode: UserDialog["mode"], user: UserAccount | null = null) {
    setUserForm({
      full_name: user?.full_name ?? "",
      username: user?.username ?? "",
      email: user?.email ?? "",
      password: "",
      role_id: user?.role_id ?? "viewer",
    });
    setUserDialog({ mode, user });
    setError("");
    setNotice("");
  }

  async function saveUser(event: FormEvent) {
    event.preventDefault();
    if (!userDialog) return;
    setUserSaving(true);
    setError("");
    try {
      if (userDialog.mode === "password" && userDialog.user) {
        await api(`/users/${userDialog.user.id}/password`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: userForm.password }),
        });
      } else if (userDialog.mode === "edit" && userDialog.user) {
        const changes: { full_name: string; email: string; role_id?: string } = {
          full_name: userForm.full_name.trim(),
          email: userForm.email.trim(),
        };
        if (userDialog.user.id !== session?.id) changes.role_id = userForm.role_id;
        const updated = await api<UserAccount>(`/users/${userDialog.user.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes),
        });
        setUserAccounts((current) => current.map((user) => user.id === updated.id ? updated : user));
      } else {
        const created = await api<UserAccount>("/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(userForm),
        });
        setUserAccounts((current) => [created, ...current]);
      }
      setUserDialog(null);
      setUserForm({ full_name: "", username: "", email: "", password: "", role_id: "viewer" });
      if (userDialog.mode === "password") setNotice("Password reset complete. The user's other sessions were signed out.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "User update failed");
    } finally {
      setUserSaving(false);
    }
  }

  async function toggleUserActive(user: UserAccount) {
    try {
      const updated = await api<UserAccount>(`/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      setUserAccounts((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Account status update failed");
    }
  }

  function selectRecording(recording: Recording) {
    setSelectedId(recording.id);
    setDetail(null);
    setSegment(null);
    setPlayerError("");
  }

  async function createRtspCamera() {
    setCameraSaving(true);
    setError("");
    try {
      const camera = await api<Camera>("/cameras/rtsp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cameraName.trim(), location: cameraLocation.trim(), url: rtspUrl.trim(), preview_url: rtspPreviewUrl.trim() }),
      });
      setCameras((current) => [...current, camera]);
      setRtspDialog(false);
      setRtspUrl("");
      setRtspPreviewUrl("");
      setCameraName("");
      setCameraLocation("");
      pushToast("Camera added. Press Start to watch live.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add camera");
    } finally { setCameraSaving(false); }
  }

  async function controlCamera(cameraId: string, action: "start" | "stop" | "restart") {
    try {
      const camera = await api<Camera>(`/cameras/${cameraId}/${action}`, { method: "POST" });
      setCameras((current) => current.map((item) => item.id === cameraId
        ? { ...camera, playback_revision: action === "restart" ? Date.now() : item.playback_revision }
        : item));
      pushToast(
        action === "start"
          ? `${camera.name}: start requested. Check connection status.`
          : action === "stop"
            ? `${camera.name} feed stopped`
            : `${camera.name}: restart requested. Check connection status.`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Camera control failed");
    }
  }

  async function toggleCameraAI(camera: Camera) {
    try {
      const response = await api<{ ai_enabled: boolean }>(`/cameras/${camera.id}/ai`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !camera.ai_enabled }),
      });
      setCameras((current) => current.map((item) =>
        item.id === camera.id ? { ...item, ai_enabled: response.ai_enabled } : item
      ));
      pushToast(`${camera.name}: AI ${response.ai_enabled ? "enabled" : "disabled"}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "AI setting failed");
    }
  }

  async function batchControlCameras(action: "start" | "stop") {
    if (action === "stop" && !window.confirm("Stop all camera feeds? Live video will stop for every running camera. You can start them again.")) return;
    const targets = cameras.filter((cam) =>
      action === "start" ? cam.status === "stopped" : cam.status === "running",
    );
    if (!targets.length) {
      pushToast(action === "start" ? "All cameras are already enabled. Check connection status for live coverage." : "All camera feeds are already stopped.");
      return;
    }
    setBatchBusy(true);
    setError("");
    try {
      const { succeeded: updated, failed } = await runSequentialBatch(targets, cam => api<Camera>(`/cameras/${cam.id}/${action}`, { method: "POST" }));
      const map = new Map(updated.map((cam) => [cam.id, cam]));
      setCameras((current) => current.map((item) => map.get(item.id) ?? item));
      pushToast(
        action === "start"
          ? `Start accepted for ${updated.length} cameras. Check connection status.`
          : `Stopped ${updated.length} camera feed${updated.length > 1 ? "s" : ""}`,
      );
      if (failed.length) setError(`${failed.length} camera commands failed. ${failed.slice(0, 3).map(({ item, message }) => `${item.name}: ${message}`).join("; ")}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Batch camera update failed");
    } finally {
      setBatchBusy(false);
    }
  }

  async function toggleRecordingProtection(target: RecordingDetail) {
    const next = !target.protected;
    try {
      const result = await api<{ id: string; protected: boolean }>(`/videos/${target.id}/protection`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protected: next }),
      });
      setDetail((current) => current && current.id === target.id ? { ...current, protected: result.protected } : current);
      setRecordings((current) => current.map((item) => item.id === target.id ? { ...item, protected: result.protected } : item));
      pushToast(result.protected ? "Video locked so it is not auto-deleted" : "Video lock removed");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update recording protection");
    }
  }

  async function removeCamera(cameraId: string) {
    try {
      await api(`/cameras/${cameraId}`, { method: "DELETE" });
      setCameras((current) => current.filter((item) => item.id !== cameraId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Camera removal failed");
    }
  }

  if (checking)
    return (
      <div className="loading-screen">
        <div className="loading-pulse">
          <div className="loading-emblem" aria-hidden="true">◈</div>
          <span>Opening Eyroviz Camera System…</span>
        </div>
      </div>
    );
  if (!session)
    return (
      <LoginPage
        username={username}
        password={password}
        showPassword={showPassword}
        signingIn={signingIn}
        error={error}
        onUsernameChange={setUsername}
        onPasswordChange={setPassword}
        onTogglePassword={() => setShowPassword(!showPassword)}
        onSubmit={login}
      />
    );

  const filtered = recordings.filter((item) => {
    if (recordingFrom && item.created_at * 1000 < new Date(recordingFrom).getTime()) return false;
    if (recordingTo && item.created_at * 1000 > new Date(recordingTo).getTime()) return false;
    const matchesSearch = item.filename.toLowerCase().includes(search.toLowerCase());
    if (!matchesSearch) return false;
    if (recordingFilter === "all") return true;
    if (recordingFilter === "processing") {
      return ["processing", "queued", "uploading"].includes(item.status);
    }
    return item.status === recordingFilter;
  });
  const processing = recordings.filter((item) =>
    ["processing", "queued", "uploading"].includes(item.status),
  ).length;
  const ready = recordings.filter((item) => item.status === "ready").length;
  const runningCamerasCount = cameras.filter((camera) => camera.status === "running").length;
  const cameraLocations = Array.from(new Set(cameras.map((camera) => camera.location).filter(Boolean))).sort();
  const totalBytes = recordings.reduce((total, item) => total + item.bytes, 0);
  const filteredUsers = userAccounts.filter((user) =>
    `${user.full_name} ${user.username} ${user.email}`.toLowerCase().includes(userSearch.toLowerCase()),
  );
  const filteredAudit = auditEvents.filter((event) => {
    const q = auditSearch.trim().toLowerCase();
    const matchesSearch = !q || `${event.action} ${event.actor_username ?? ""} ${event.remote_address ?? ""}`.toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (auditFilter === "all") return true;
    if (auditFilter === "success") return event.outcome.toLowerCase() === "success";
    return event.outcome.toLowerCase() !== "success";
  });
  const pageTitle = {
    management: "Manage Cameras",
    analytics: "Smart Alerts Setup",
    alerts: "Camera Alerts",
    storage: "Disk Storage",
    settings: "Settings",
    dashboard: "Dashboard",
    system: "Server Health",
    cameras: "Live View",
    recordings: "Saved Videos",
    users: "User Accounts",
    roles: "User Roles",
    audit: "Login History",
  }[activePage];
  const visibleCameras = cameras.filter((camera) =>
    `${camera.name} ${camera.location} ${camera.id}`.toLowerCase().includes(cameraSearch.toLowerCase()) &&
    (cameraFilter === "all" || (cameraFilter === "not-live" && !(camera.status === "running" && camera.connection_status === "online")) || camera.status === cameraFilter || (cameraFilter === "online" && camera.status === "running" && camera.connection_status === "online") || (cameraFilter === "offline" && camera.status === "running" && camera.connection_status === "offline")) &&
    (cameraLocationFilter === "all" || camera.location === cameraLocationFilter),
  );
  const totalCameraPages = Math.max(1, Math.ceil(visibleCameras.length / camerasPerPage));
  const safeCameraPage = Math.min(cameraPage, totalCameraPages - 1);
  const pagedCameras = visibleCameras.slice(safeCameraPage * camerasPerPage, (safeCameraPage + 1) * camerasPerPage);
  const navigation = [
    { id: "dashboard" as const, label: "Dashboard", permission: "camera.read" },
    { id: "cameras" as const, label: "Live View", permission: "camera.read" },
    { id: "recordings" as const, label: "Saved Videos", permission: "recording.read" },
    { id: "alerts" as const, label: "Camera Alerts", permission: "alerts.read" },
    { id: "analytics" as const, label: "Smart Alerts", permission: "camera.read" },
    { id: "management" as const, label: "Manage Cameras", permission: "camera.read" },
    { id: "storage" as const, label: "Disk Storage", permission: "storage.read" },
    { id: "system" as const, label: "Server Health", permission: "health.read" },
    { id: "users" as const, label: "User Accounts", permission: "user.read" },
    { id: "roles" as const, label: "User Roles", permission: "role.read" },
    { id: "audit" as const, label: "Login History", permission: "audit.read" },
    { id: "settings" as const, label: "Settings", permission: "" },
  ];
  const permittedNavigation = navigation.filter((item) => !item.permission || session.permissions.includes(item.permission));
  const navigationGroups = [
    { id: "dashboard", label: "Dashboard", pages: ["dashboard"] },
    { id: "cameras", label: "Live Cameras", pages: ["cameras", "management"] },
    { id: "recordings", label: "Saved Videos", pages: ["recordings"] },
    { id: "alerts", label: "Alerts", pages: ["alerts", "analytics"] },
    { id: "system", label: "System", pages: ["system", "storage"] },
    { id: "users", label: "Users", pages: ["users", "roles", "audit"] },
    { id: "settings", label: "Settings", pages: ["settings"] },
  ].map(group => ({ ...group, items: group.pages.flatMap(id => permittedNavigation.filter(item => item.id === id)) })).filter(group => group.items.length);
  const activeGroup = navigationGroups.find(group => group.pages.includes(activePage));
  const openCamera = (camera: Camera) => { setCameraSearch(camera.name); setCameraFilter("all"); setCameraLocationFilter("all"); setActivePage("cameras"); };


  return (
    <div ref={workspaceRef} className={`workspace${sidebarCollapsed ? " sidebar-collapsed" : ""}${largeControls ? " large-controls" : ""}${nightWall ? " night-wall" : ""}${controlRoom ? " control-room-mode" : ""}`}>
      <a className="skip-navigation" href="#workspace-content">Skip to main content</a>
      <aside className="sidebar">
        <Brand />
        <div className="sidebar-label">MENU</div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navigationGroups.map(group => <button key={group.id} title={group.label} aria-label={group.label} aria-current={activeGroup?.id === group.id ? "page" : undefined} className={`${activeGroup?.id === group.id ? "nav-active" : "nav-link"}${group.id === "system" ? " nav-section-start" : ""}`} onClick={() => { if (activeGroup?.id !== group.id) setActivePage(group.items[0].id); }}><Icon name={group.id} /><span className="nav-text">{group.label}</span>{group.id === "alerts" && session.permissions.includes("alerts.read") && alertsLoaded && !alertsError && <small className="nav-count">{alerts.filter(a => !a.acknowledged_at).length}</small>}</button>)}
        </nav>
        <div className="sidebar-note">
          <small>DEVELOPED BY</small><strong className="provider-name">Eyroviz</strong>
          <p>Technology Partner</p>
        </div>
      </aside>
      <main className="main">
        <header>
          <span>
            <button type="button" className="sidebar-toggle" onClick={() => setSidebarCollapsed(!sidebarCollapsed)} aria-label={sidebarCollapsed ? "Expand menu" : "Hide menu"} aria-expanded={!sidebarCollapsed} title={sidebarCollapsed ? "Expand menu" : "Hide menu"}>&#9776;</button> Eyroviz <span className="slash">/</span>{" "}
            <strong>{activeGroup?.label}</strong>
          </span>
          <div className="header-tools">
            <time dateTime={clock.toISOString()}>{clock.toLocaleDateString(undefined, { day: "numeric", month: "short" })}<strong>{clock.toLocaleTimeString()}</strong></time>
            <div className="header-user" title={session.role_name}>
              <div className="header-user-copy">
                <span className="header-role-badge">{session.role_name}</span>
              </div>
              <button type="button" className="header-logout-btn" onClick={logout} title="Sign out" aria-label="Sign out">Sign out</button>
            </div>
          </div>
        </header>
        <div className="page-stage" id="workspace-content" tabIndex={-1} key={activePage}>
        {activeGroup && activeGroup.items.length > 1 && <nav className="section-navigation" aria-label={`${activeGroup.label} sections`}>{activeGroup.items.map(item => <button key={item.id} type="button" aria-current={activePage === item.id ? "page" : undefined} onClick={() => setActivePage(item.id)}><Icon name={item.id} /><span>{item.label}</span></button>)}</nav>}
        <div className="page-heading">
          <div>
            {activePage !== "dashboard" && activePage !== "cameras" && <div className="eyebrow">{activePage === "system" ? "SERVER" : activePage === "recordings" ? "PLAYBACK" : activePage === "alerts" ? "WARNINGS" : "CONTROL ROOM"}</div>}
            <h1>{pageTitle}</h1>
            <p>{activePage === "dashboard" ? "Select any option below to watch cameras, play videos, or check alerts." : activePage === "system" ? "Check server CPU, memory, and disk health." : activePage === "cameras" ? "Pick a location or camera from the left list, or watch all cameras in the grid." : activePage === "recordings" ? `Pick a saved video on the left to watch (${session.segment_seconds / 60}-minute clips).` : activePage === "management" ? "Add, start, or stop cameras at your location." : activePage === "analytics" ? "Turn automatic alert detection on or off for cameras." : activePage === "alerts" ? "Check new warnings and mark them checked once reviewed." : activePage === "storage" ? "Check free disk space available for recordings." : activePage === "settings" ? "Change screen comfort options for your shift." : `Manage users and login records (${session.role_name}).`}</p>
          </div>
          <div className="page-heading-actions">
            {activePage === "users" && session.permissions.includes("user.manage") && <button className="primary" onClick={() => openUserDialog("create")}>＋ Add User</button>}
            {(activePage === "cameras" || activePage === "management") && session.permissions.includes("camera.manage") && <button className="primary" onClick={() => { setError(""); setCameraName(""); setCameraLocation(""); setRtspUrl(""); setRtspPreviewUrl(""); setRtspDialog(true); }}>＋ Add Camera</button>}
          </div>
        </div>
        {notice && (
          <div className="success-note dismiss" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="Dismiss message" onClick={() => setNotice("")}>×</button>
          </div>
        )}
        {refreshError && <div className="error" role="alert">{refreshError}. Retrying automatically.{lastUpdated ? ` Displayed camera and recording data was last updated at ${lastUpdated.toLocaleTimeString()}.` : " Camera and recording data is not available yet."}</div>}
        {error && (
          <div className="error dismiss" role="alert">
            <span>{error}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setError("")}
            >
              ×
            </button>
          </div>
        )}
        {activePage === "dashboard" && (
          <DashboardView
            cameras={cameras}
            recordings={recordings}
            alerts={alerts}
            alertsLoaded={alertsLoaded}
            alertsError={alertsError}
            dataLoaded={dataLoaded}
            error={error}
              refreshError={refreshError}
            permissions={session.permissions}
            onNavigate={(page) => setActivePage(page)}
            onFilterOnlineCameras={() => { setCameraFilter("online"); setCameraLocationFilter("all"); setCameraSearch(""); setActivePage("cameras"); }}
            onFilterOfflineCameras={() => { setCameraFilter("not-live"); setCameraLocationFilter("all"); setCameraSearch(""); setActivePage("cameras"); }}
            onOpenCamera={openCamera}
          />
        )}
        {activePage === "system" && session.permissions.includes("health.read") && <SystemMonitor />}
        {activePage === "storage" && session.permissions.includes("storage.read") && <StorageSettings canConfigure={session.permissions.includes("settings.manage")} />}
        {(activePage === "management" || activePage === "analytics") && session.permissions.includes("camera.read") && (dataLoaded ? <CameraDirectory cameras={cameras} canManage={session.permissions.includes("camera.manage")} onOpen={openCamera} onControl={controlCamera} onAI={toggleCameraAI} analytics={activePage === "analytics"} /> : <div className="empty" role="status">{error ? "Camera data unavailable. Retrying…" : "Loading camera directory…"}</div>)}
        {activePage === "alerts" && session.permissions.includes("alerts.read") && <AlertReview alerts={alerts} cameras={cameras} error={alertsError} loaded={alertsLoaded} canManage={session.permissions.includes("alerts.manage")} canOpen={session.permissions.includes("camera.read")} onAcknowledge={acknowledgeAlert} onOpen={openCamera} />}
        {activePage === "settings" && <section className="panel operations-panel settings-panel"><div className="section-title"><div><h2>Screen &amp; Display Settings</h2><p>Change these options anytime for easier viewing during your shift.</p></div><Icon name="settings" /></div><label className="preference-row"><span><strong>Extra large buttons</strong><small>Make buttons and text bigger and easier to click.</small></span><input type="checkbox" checked={largeControls} onChange={event => setLargeControls(event.target.checked)} /></label><label className="preference-row"><span><strong>Dark background on camera screen</strong><small>Keep a dark frame around camera videos to reduce glare.</small></span><input type="checkbox" checked={nightWall} onChange={event => setNightWall(event.target.checked)} /></label><div className="settings-facts"><div><span>Your Name</span><strong>{session.full_name}</strong></div><div><span>Your Role</span><strong>{session.role_name}</strong></div><div><span>Video File Length</span><strong>{session.segment_seconds / 60} minutes</strong></div></div><p className="operator-guidance">Camera IP settings and storage retention rules are managed by your administrator.</p></section>}
        {activePage === "cameras" && session.permissions.includes("camera.read") && (
          <LiveCamerasView
            cameras={cameras}
            visibleCameras={visibleCameras}
            pagedCameras={pagedCameras}
            cameraLocations={cameraLocations}
            alerts={alerts}
            permissions={session.permissions}
            cameraSearch={cameraSearch}
            cameraFilter={cameraFilter}
            cameraLocationFilter={cameraLocationFilter}
            gridColumns={gridColumns}
            cameraPage={cameraPage}
            camerasPerPage={camerasPerPage}
            batchBusy={batchBusy}
            controlRoom={controlRoom}
            onCameraSearchChange={setCameraSearch}
            onCameraFilterChange={setCameraFilter}
            onCameraLocationFilterChange={setCameraLocationFilter}
            onGridColumnsChange={setGridColumns}
            onCameraPageChange={setCameraPage}
            onCamerasPerPageChange={setCamerasPerPage}
            onBatchControl={(action) => void batchControlCameras(action)}
            onToggleControlRoom={() => void controlRoomRef.current?.toggle()}
            onAcknowledgeAlert={(id) => void acknowledgeAlert(id)}
            onOpenAddCamera={() => { setError(""); setCameraName(""); setCameraLocation(""); setRtspUrl(""); setRtspPreviewUrl(""); setRtspDialog(true); }}
            renderCameraCard={(camera, index) => (
              <CameraFeed
                key={camera.id + (camera.playback_revision ?? "")}
                camera={camera}
                index={index}
                canManage={session.permissions.includes("camera.manage")}
                sampleIntervalMs={session.ai_sample_interval_ms}
                streamingMode={session.streaming_mode}
                alertCount={alerts.filter((alert) => alert.camera_id === camera.id && !alert.acknowledged_at).length}
                onControl={(action) => void controlCamera(camera.id, action)}
                onToggleAI={() => void toggleCameraAI(camera)}
                onSnapshot={pushToast}
                onRemove={() => { if (window.confirm(`Delete ${camera.name} from the system?`)) void removeCamera(camera.id); }}
              />
            )}
          />
        )}
        {activePage === "recordings" && session.permissions.includes("recording.read") && (
          <>
        <section className="stats" aria-label="Current page statistics">
          <div>
            <span>VIDEOS FOUND</span>
            <strong>{recordings.length.toString().padStart(2, "0")}</strong>
            <small>On this page</small>
          </div>
          <div>
            <span>READY TO WATCH</span>
            <strong>
              {ready.toString().padStart(2, "0")}
              <i className="small-dot" />
            </strong>
            <small>Play anytime</small>
          </div>
          <div>
            <span>SAVING NOW</span>
            <strong>{processing.toString().padStart(2, "0")}</strong>
            <small>Still preparing</small>
          </div>
          <div>
            <span>SPACE USED</span>
            <strong>{size(totalBytes)}</strong>
            <small>Size of videos shown</small>
          </div>
        </section>
        <div className="library-layout">
          <section className="library panel">
            <div className="panel-heading">
              <h2>
                Saved Videos{" "}
                <span className="count">{filtered.length}</span>
              </h2>
              <div className="recordings-tools">
                {cameras.some((c) => c.source_type === "rtsp") && (
                  <select
                    className="camera-filter-select"
                    aria-label="Filter recordings by camera"
                    value={recordingCameraFilter}
                    onChange={(event) => {
                      setRecordingCameraFilter(event.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="all">All cameras</option>
                    {cameras
                      .filter((c) => c.source_type === "rtsp")
                      .map((cam) => (
                        <option key={cam.id} value={cam.id}>{cam.name}</option>
                      ))}
                  </select>
                )}
                <div className="pill-group" role="group" aria-label="Filter recordings by status">
                  {(["all", "ready", "processing", "failed"] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={`pill-btn ${recordingFilter === status ? "active" : ""}`}
                      onClick={() => setRecordingFilter(status)}
                    >
                      {status === "all" ? "All" : status === "ready" ? "Ready" : status === "processing" ? "Saving" : "Problem"}
                    </button>
                  ))}
                </div>
                <input
                  className="search"
                  type="search"
                  placeholder="Search this page…"
                  aria-label="Search recordings on current page"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setOffset(0);
                  }}
                />
              </div>
            </div>
            <div className="recording-dates" role="group" aria-label="Filter current recording page by date and time">
              <label>From (local time)<input type="datetime-local" value={recordingFrom} max={recordingTo || undefined} onChange={event => setRecordingFrom(event.target.value)} /></label>
              <label>To (local time)<input type="datetime-local" value={recordingTo} min={recordingFrom || undefined} onChange={event => setRecordingTo(event.target.value)} /></label>
              <button className="secondary" onClick={() => { setRecordingFrom(""); setRecordingTo(""); }} disabled={!recordingFrom && !recordingTo}>Clear dates</button>
              <small>Filters recording start times on this library page. Use pagination for older recordings.</small>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>VIDEO FILE</th>
                    <th>LENGTH</th>
                    <th>STATUS</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((recording) => (
                    <tr
                      key={recording.id}
                      className={
                        selectedId === recording.id ? "selected-row" : ""
                      }
                    >
                      <td>
                        <button
                          className="recording-link"
                          onClick={() => selectRecording(recording)}
                        >
                          <span className="file-icon">▷</span>
                          <span>
                            <strong>{recording.filename}</strong>
                            <small>
                              {new Date(
                                recording.created_at * 1000,
                              ).toLocaleString()}{" "}
                              · {size(recording.bytes)}
                            </small>
                          </span>
                        </button>
                      </td>
                      <td className="mono">
                        {duration(recording.duration_seconds)}
                      </td>
                      <td>
                        <span className={`status ${recording.status}`}>
                          {recording.status === "processing"
                            ? `Processing ${Math.floor(recording.progress)}%`
                            : recording.status}
                        </span>
                      </td>
                      <td>
                        <button
                          className="open-button"
                          aria-label={`Play video ${recording.filename}`}
                          onClick={() => selectRecording(recording)}
                        >Play video</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!filtered.length && (
              <div className="empty">
                <span>▤</span>
                <h3>
                  {search
                    ? "No matching recordings"
                    : "Your library starts here"}
                </h3>
                <p>
                  {search
                    ? "Try a different filename."
                    : "Start a configured camera and verify that the recording service is running."}
                </p>
              </div>
            )}
            <div className="table-footer">
              <span>
                Showing {offset + (recordings.length ? 1 : 0)}–
                {offset + recordings.length}
              </span>
              <div>
                <button
                  className="text-button"
                  disabled={!offset}
                  onClick={() => setOffset(Math.max(0, offset - 50))}
                >
                  ← Previous
                </button>
                <button
                  className="text-button"
                  disabled={recordings.length < 50}
                  onClick={() => setOffset(offset + 50)}
                >
                  Next →
                </button>
              </div>
            </div>
          </section>
          <aside className="detail panel">
            <div className="panel-heading">
              <h2>Watch Video</h2>
              <span className="muted">◫</span>
            </div>
            {!selectedId ? (
              <div className="detail-empty">
                <div className="detail-art">▶</div>
                <h3>Click a video on the left</h3>
                <p>
                  Pick any saved recording from the list to play it here.
                </p>
              </div>
            ) : !detail ? (
              <div className="empty">Loading recording…</div>
            ) : (
              <div className="detail-content">
                <h3 className="detail-title">{detail.filename}</h3>
                {detail.status === "ready" && detail.segments.length > 0 && (
                  <div className="recording-downloads">
                    <label>Download format
                      <select disabled={downloadBusy} value={downloadFormat} onChange={(event) => setDownloadFormat(event.target.value)}>
                        <option value="mp4">MP4 (.mp4)</option>
                        <option value="mkv">MKV (.mkv)</option>
                      </select>
                    </label>
                    <button type="button" disabled={downloadBusy} onClick={() => void downloadRecording("videos", detail.id)}>Download full video</button>
                    {segment && <button type="button" disabled={downloadBusy} onClick={() => void downloadRecording("segments", segment.id)}>Download selected clip</button>}
                    {downloadBusy && <small role="status">Preparing download, please wait...</small>}
                    {downloadError && <p className="error" role="alert">{downloadError}</p>}
                    <small>{supportsSavePicker()
                      ? "Choose a folder and filename in the Save As window. Original quality is preserved."
                      : "To choose a folder, enable 'Ask where to save each file' in your browser's download settings."}</small>
                  </div>
                )}
                <div className="detail-metadata">
                  <span>{duration(detail.duration_seconds)}</span>
                  <span>{size(detail.bytes)}</span>
                  <span className={`status ${detail.status}`}>{detail.status}</span>
                  {detail.protected && <span className="status protected" title="Locked videos will not be auto-deleted">Locked</span>}
                  {session.permissions.includes("recording.manage") && detail.status === "ready" && (
                    <button type="button" className="secondary compact-action" title="Keep this video safe from auto-delete" onClick={() => void toggleRecordingProtection(detail)}>
                      {detail.protected ? "Unlock Video" : "Lock Video"}
                    </button>
                  )}
                </div>
                {detail.status === "failed" && (
                  <div className="error">
                    <p>{detail.error}</p>
                  </div>
                )}
                {["queued", "processing", "uploading"].includes(
                  detail.status,
                ) && (
                  <div className="processing-card">
                    <span className="small-dot" />
                    <strong>
                      {detail.status === "queued"
                        ? "Waiting for recording worker"
                        : detail.status === "uploading"
                          ? "Awaiting processing"
                          : "Creating your segments"}
                    </strong>
                    <progress value={detail.progress} max={100} />
                    <p>
                      Processing status is shown for retained historical footage.
                      Processing runs independently.
                    </p>
                  </div>
                )}
                {segment && (
                  <div className="player">
                    <video
                      ref={detailVideo}
                      key={segment.id}
                      controls
                      preload="metadata"
                      src={segment.playback_url}
                      onLoadedMetadata={() => {
                        if (detailVideo.current) detailVideo.current.playbackRate = playbackRate;
                      }}
                      onEnded={() => {
                        if (!autoAdvance || !detail) return;
                        const currentIndex = detail.segments.findIndex((item) => item.id === segment.id);
                        if (currentIndex >= 0 && currentIndex + 1 < detail.segments.length) {
                          setSegment(detail.segments[currentIndex + 1]);
                          setPlayerError("");
                        }
                      }}
                      onError={() =>
                        setPlayerError(
                          "Playback unavailable. Refresh your session or try another segment.",
                        )
                      }
                    />
                    <div className="player-toolbar">
                      <span>
                        Segment {String(segment.number).padStart(2, "0")} ·{" "}
                        {duration(segment.start_seconds)}–
                        {duration(segment.end_seconds)}
                      </span>
                      <div className="player-controls">
                        <div className="player-speed" role="group" aria-label="Playback speed">
                          {([1, 1.5, 2] as const).map((rate) => (
                            <button
                              key={rate}
                              type="button"
                              className={playbackRate === rate ? "active" : ""}
                              onClick={() => setPlaybackRate(rate)}
                            >
                              {rate}x
                            </button>
                          ))}
                        </div>
                        <label className="loop-toggle">
                          <input
                            type="checkbox"
                            checked={autoAdvance}
                            onChange={(event) => setAutoAdvance(event.target.checked)}
                          />
                          Auto-play next clip
                        </label>
                      </div>
                    </div>
                    {playerError && (
                      <p className="error" role="alert">
                        {playerError}
                      </p>
                    )}
                  </div>
                )}
                {detail.status === "ready" && (
                  <>
                    <div className="segment-heading">
                      VIDEO CLIPS <span>{detail.segments.length} files</span>
                    </div>
                    <div className="segment-list">
                      {detail.segments.map((item) => (
                        <button
                          className={`segment ${segment?.id === item.id ? "active" : ""}`}
                          key={item.id}
                          onClick={() => {
                            setSegment(item);
                            setPlayerError("");
                          }}
                        >
                          <span className="segment-play">▷</span>
                          <span>
                            <strong>
                              Clip {String(item.number).padStart(2, "0")}
                            </strong>
                            <small>
                              {duration(item.start_seconds)} –{" "}
                              {duration(item.end_seconds)}
                            </small>
                          </span>
                          <span className="segment-size">
                            {size(item.bytes)}
                          </span>Play video</button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </aside>
        </div>
        <footer>
          <span>Intelligent-VMS</span>
          <span>Recordings are stored independently of AI analytics.</span>
        </footer>
          </>
        )}
        {activePage === "users" && session.permissions.includes("user.read") && (
          <section className="admin-panel panel">
            <div className="panel-heading">
              <h2>System accounts <span className="count">{userAccounts.length}</span></h2>
              <input className="search" type="search" placeholder="Search users" aria-label="Search users" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} />
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>USER</th><th>ROLE</th><th>STATUS</th><th>LAST SIGN-IN</th><th>ACTIONS</th></tr></thead>
                <tbody>
                  {filteredUsers.map((user) => (
                    <tr key={user.id}>
                      <td><strong>{user.full_name}</strong><small className="user-subline">{user.username} · {user.email}</small></td>
                      <td>{user.role_name}</td>
                      <td><span className={`status ${user.is_active ? "ready" : "failed"}`}>{user.is_active ? "Active" : "Disabled"}</span></td>
                      <td>{user.last_login_at ? new Date(user.last_login_at * 1000).toLocaleString() : "Never"}</td>
                      <td><div className="user-actions">
                        <button className="text-button" onClick={() => openUserDialog("edit", user)}>Edit</button>
                        <button className="text-button" onClick={() => openUserDialog("password", user)}>Reset password</button>
                        {user.id !== session.id && <button className="text-button" onClick={() => void toggleUserActive(user)}>{user.is_active ? "Deactivate" : "Activate"}</button>}
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!filteredUsers.length && <div className="empty"><h3>No users found</h3><p>Create an account or adjust your search.</p></div>}
            </div>
            <p className="admin-footnote">Passwords are Argon2id hashed. Deactivating an account immediately expires its active sessions.</p>
          </section>
        )}
        {activePage === "roles" && session.permissions.includes("role.read") && (
          <section className="role-grid">
            {accessRoles.map((role) => (
              <article className="panel role-card" key={role.id}>
                <div className="eyebrow">ROLE</div><h2>{role.display_name}</h2><p>{role.permissions.length} permissions</p>
                <ul>{role.permissions.map((permission) => <li key={permission}>{permission.replaceAll(".", " · ")}</li>)}</ul>
              </article>
            ))}
          </section>
        )}
        {activePage === "audit" && session.permissions.includes("audit.read") && (
          <section className="admin-panel panel">
            <div className="panel-heading">
              <h2>Login History <span className="count">{filteredAudit.length}</span></h2>
              <div className="recordings-tools">
                <div className="pill-group" role="group" aria-label="Filter audit outcome">
                  {(["all", "success", "failure"] as const).map((outcome) => (
                    <button
                      key={outcome}
                      type="button"
                      className={`pill-btn ${auditFilter === outcome ? "active" : ""}`}
                      onClick={() => setAuditFilter(outcome)}
                    >
                      {outcome === "all" ? "All" : outcome === "success" ? "Success" : "Failed"}
                    </button>
                  ))}
                </div>
                <input
                  className="search"
                  type="search"
                  placeholder="Filter events or user…"
                  aria-label="Filter audit events"
                  value={auditSearch}
                  onChange={(event) => setAuditSearch(event.target.value)}
                />
              </div>
            </div>
            <div className="table-wrap"><table><thead><tr><th>TIME</th><th>ACTION</th><th>USER</th><th>RESULT</th><th>COMPUTER IP</th></tr></thead>
              <tbody>{filteredAudit.map((event) => <tr key={event.id}><td>{new Date(event.created_at * 1000).toLocaleString()}</td><td>{event.action.replaceAll("_", " ")}</td><td>{event.actor_username || "System / unknown"}</td><td><span className={`outcome-pill ${event.outcome.toLowerCase()}`}>{event.outcome.replaceAll("_", " ")}</span></td><td className="mono">{event.remote_address || "—"}</td></tr>)}</tbody>
            </table>{!filteredAudit.length && <div className="empty"><h3>No matching audit events</h3><p>Successful and failed sign-ins matching your filter will appear here.</p></div>}</div>
          </section>
        )}
        </div>
        {userDialog && (
          <div className="dialog-backdrop" role="presentation" onClick={closeUserDialog}>
            <form className="camera-dialog user-dialog" onSubmit={(event) => void saveUser(event)} onClick={(event) => event.stopPropagation()}>
              <div className="dialog-header-row">
                <div className="eyebrow">ACCOUNT SECURITY</div>
                <button type="button" className="dialog-close" aria-label="Close dialog" onClick={closeUserDialog}>×</button>
              </div>
              <h2>{userDialog.mode === "create" ? "Create user" : userDialog.mode === "edit" ? "Edit user" : "Reset password"}</h2>
              {error && <div className="error" role="alert">{error}</div>}
              {userDialog.mode !== "password" && <>
                <label htmlFor="user-full-name">Full name</label>
                <input id="user-full-name" value={userForm.full_name} onChange={(event) => setUserForm({ ...userForm, full_name: event.target.value })} required maxLength={120} />
                {userDialog.mode === "create" && <>
                  <label htmlFor="user-username">Username</label>
                  <input id="user-username" value={userForm.username} onChange={(event) => setUserForm({ ...userForm, username: event.target.value })} required minLength={3} maxLength={64} pattern="[A-Za-z0-9_.-]+" autoComplete="off" />
                </>}
                <label htmlFor="user-email">Email</label>
                <input id="user-email" type="email" value={userForm.email} onChange={(event) => setUserForm({ ...userForm, email: event.target.value })} required maxLength={254} />
                {userDialog.mode === "create" && <>
                  <label htmlFor="user-password">Temporary password (12+ characters)</label>
                  <input id="user-password" type="password" value={userForm.password} onChange={(event) => setUserForm({ ...userForm, password: event.target.value })} required minLength={12} maxLength={256} autoComplete="new-password" />
                </>}
                <label htmlFor="user-role">Role</label>
                <select id="user-role" value={userForm.role_id} disabled={userDialog.mode === "edit" && userDialog.user?.id === session.id} onChange={(event) => setUserForm({ ...userForm, role_id: event.target.value })}>
                  {accessRoles.filter((role) => session.role === "super_administrator" || role.id !== "super_administrator").map((role) => <option key={role.id} value={role.id}>{role.display_name}</option>)}
                </select>
              </>}
              {userDialog.mode === "password" && <>
                <p>Set a new password for {userDialog.user?.username}. Their other sessions will be signed out.</p>
                <label htmlFor="reset-password">New password (12+ characters)</label>
                <input id="reset-password" type="password" value={userForm.password} onChange={(event) => setUserForm({ ...userForm, password: event.target.value })} required minLength={12} maxLength={256} autoComplete="new-password" />
              </>}
              <div className="dialog-actions"><button type="button" className="secondary" onClick={closeUserDialog}>Cancel</button><button className="primary" disabled={userSaving}>{userSaving ? "Saving…" : "Save changes"}</button></div>
            </form>
          </div>
        )}
        {rtspDialog && <div className="dialog-backdrop" role="presentation" onClick={closeRtspDialog}>
          <form className="camera-dialog" onSubmit={(event) => { event.preventDefault(); void createRtspCamera(); }} onClick={(event) => event.stopPropagation()}>
            <div className="dialog-header-row">
              <div className="eyebrow">NEW CAMERA</div>
              <button type="button" className="dialog-close" aria-label="Close dialog" onClick={closeRtspDialog}>×</button>
            </div>
            <h2>Add New Camera</h2>
            <p>Enter a simple camera name and paste its CCTV stream link (ask technician if needed).</p>
            {error && <div className="error" role="alert">{error}</div>}
            <label htmlFor="rtsp-name">Camera Name</label><input id="rtsp-name" value={cameraName} onChange={(event) => setCameraName(event.target.value)} placeholder="e.g. Main Gate Camera" required maxLength={120} autoFocus />
            <label htmlFor="rtsp-location">Location (optional)</label><input id="rtsp-location" value={cameraLocation} onChange={(event) => setCameraLocation(event.target.value)} placeholder="e.g. Main Building" maxLength={200} />
            <label htmlFor="rtsp-url">Camera Link (RTSP)</label><input id="rtsp-url" type="text" spellCheck={false} value={rtspUrl} onChange={(event) => setRtspUrl(event.target.value)} placeholder="rtsp://user:password@camera-ip:554/stream" required maxLength={2000} autoComplete="off" />
            <label htmlFor="rtsp-preview-url">Low-Data Preview Link (optional)</label><input id="rtsp-preview-url" type="text" spellCheck={false} value={rtspPreviewUrl} onChange={(event) => setRtspPreviewUrl(event.target.value)} placeholder="rtsp://camera-ip:554/substream" maxLength={2000} autoComplete="off" />
            <div className="dialog-actions"><button type="button" className="secondary" onClick={closeRtspDialog}>Cancel</button><button className="primary" disabled={cameraSaving}>{cameraSaving ? "Saving…" : "Save Camera"}</button></div>
          </form>
        </div>}
        {toasts.length > 0 && (
          <div className="toast-stack" aria-live="polite">
            {toasts.map((toast) => (
              <div key={toast.id} className="toast-item" role="status">
                <span className="toast-dot" aria-hidden="true" />
                <span>{toast.text}</span>
                <button
                  type="button"
                  className="toast-close"
                  aria-label="Dismiss"
                  onClick={() => setToasts((current) => current.filter((item) => item.id !== toast.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
