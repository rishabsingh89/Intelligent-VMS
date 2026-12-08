import { useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { attachLivePreview } from "./livePreview";
import { api } from "./api";
import { saveRecording, supportsSavePicker } from "./download";
import { createControlRoom } from "./controlRoom";
import Icon from "./components/Icon";
import CameraSourceFields, { cameraSources } from "./components/CameraSourceFields";
import LoginPage from "./components/LoginPage";
import DashboardView from "./components/DashboardView";
import LiveCamerasView from "./components/LiveCamerasView";
import PersistentLiveView from "./components/PersistentLiveView";
import { recordingStatus } from "./components/recordingStatus";
import SystemMonitor from "./components/SystemMonitor";
import StorageSettings from "./components/StorageSettings";
import type { CameraSample } from "./components/CameraLiveTrend";
import { recordingSearchQuery } from "./components/vmsWorkflows";
import { AlertReview, CameraDirectory } from "./components/OperationsPanels";
import { startPolling } from "./poll";
import { createPortal } from "react-dom";
import SavedLayouts from "./components/SavedLayouts";
import RecordingBookmarks from "./components/RecordingBookmarks";
import ToolDialog, { useDialogFocus } from "./components/ToolDialog";
import AccountSessions from "./components/AccountSessions";
import RecordingIntegrity from "./components/RecordingIntegrity";
import PlaybackReview from "./components/PlaybackReview";
import { useBookmarkPlayback } from "./components/bookmarkPlayback";
import { layoutCameras } from "./components/vmsWorkflows";
import type { PersonalLayout } from "./components/vmsWorkflows";
import "./components/investigation-tools.css";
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
  onNotice,
  sampleIntervalMs,
  alertCount,
  streamingMode,
  visible,
}: {
  camera: Camera & { playback_revision?: number };
  index?: number;
  onNotice: (message: string) => void;
  sampleIntervalMs: number;
  alertCount: number;
  streamingMode: "mediamtx" | "mjpeg";
  visible: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const streamImage = useRef<HTMLImageElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamRetry, setStreamRetry] = useState(0);
  const [previewMessage, setPreviewMessage] = useState("");
  const [aiResult, setAiResult] = useState<DetectionResult | null>(null);
  const [aiError, setAiError] = useState("");
  const feedState = camera.status === "pending" ? "waiting" : camera.status !== "running" ? "stopped"
    : (streamError ? "reconnecting" : camera.connection_status ?? "connecting");

  useEffect(() => {
    // Some browsers pause an offscreen video. Resume its existing player,
    // without recreating the connection when the operator returns to Live View.
    if (visible) void video.current?.play().catch(() => {});
  }, [visible]);

  useEffect(() => {
    setStreamError(false);
    setAiResult(null);
  }, [camera.id, camera.status, camera.playback_revision]);

  useEffect(() => {
    if (!streamError || streamingMode !== "mjpeg" || camera.status !== "running") return;
    const retry = window.setTimeout(() => {
      setStreamError(false);
      setStreamRetry(current => current + 1);
    }, 4000);
    return () => window.clearTimeout(retry);
  }, [streamError, streamingMode, camera.status]);

  useEffect(() => {
    if (camera.source_type !== "rtsp" || streamingMode !== "mediamtx" || camera.status !== "running" || !video.current) return;
    const main = camera.id;
    const sub = main + "-preview";
    const paths = !camera.has_substream ? [main] : expanded ? [main, sub] : [sub, main];
    setPreviewMessage("Connecting to camera…");
    return attachLivePreview(video.current, paths, setPreviewMessage);
  }, [camera.id, camera.source_type, camera.status, camera.has_substream, camera.playback_revision, expanded, streamingMode]);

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

  return (
    <article
      className="camera-card"
      aria-label={camera.name}
      style={{ "--stagger": index } as CSSProperties}
    >
      <div className="camera-screen" ref={screen}>
        <span className="fullscreen-camera-name">{camera.name}</span>
        {camera.status === "running" && camera.source_type === "rtsp" && streamingMode === "mjpeg" ? (
          <><img ref={streamImage} className="rtsp-stream" src={`/api/cameras/${camera.id}/stream?revision=${camera.playback_revision ?? 0}&retry=${streamRetry}`} alt={`${camera.name} live feed`} onLoad={() => setStreamError(false)} onError={() => setStreamError(true)} />{feedState !== "online" && <div className="rtsp-connecting">{feedState === "offline" || feedState === "reconnecting" ? "Camera offline · retrying" : "Connecting to camera…"}</div>}</>
        ) : camera.status === "running" && camera.source_type === "rtsp" ? (
          <><video ref={video} className="rtsp-stream" autoPlay muted playsInline />{previewMessage && <div className="rtsp-connecting">{previewMessage}</div>}</>
        ) : (
          <div className="camera-placeholder">
            <span className="camera-placeholder-icon">◉</span>
            <strong>{camera.status === "pending" ? "Waiting for resources" : camera.status === "deleting" ? "Removal pending" : "No Video Feed"}</strong>
            <small>{camera.status === "pending" ? camera.admission_reason || "Will connect automatically when resources are available" : camera.status === "stopped" ? "Check the connection in Camera settings" : (camera.location || "RTSP Camera")}</small>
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
        {camera.status === "running" && (
            <button type="button" className="fullscreen-button" aria-pressed={expanded} title={expanded ? "Exit fullscreen" : "Fullscreen"} aria-label={expanded ? `Exit ${camera.name} fullscreen` : `Open ${camera.name} fullscreen`} onClick={async () => {
              try {
                if (document.fullscreenElement === screen.current) await document.exitFullscreen();
                else if (screen.current?.requestFullscreen) await screen.current.requestFullscreen();
                else onNotice("Fullscreen is not supported by this browser.");
              } catch { onNotice("Fullscreen could not open. Try again or use a supported browser."); }
            }}>
              ⛶
            </button>
        )}
        {camera.ai_enabled && <span className="ai-indicator">{aiError || (aiResult ? `AI ON · ${aiResult.detections.length} objects` : "Awaiting AI results")}</span>}
        {alertCount > 0 && <span className="camera-alert-indicator">{alertCount} alert{alertCount === 1 ? "" : "s"} to review</span>}
      </div>
      <div className="camera-card-info">
        <div>
          <strong>{camera.name}</strong>
          <small>{camera.location || "No station set"}</small>
          <small>Recording: {recordingStatus(camera.recording_status, camera.status)}</small>
        </div>
      </div>
    </article>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  // Presentation only: match browser-tab branding to the currently visible screen.
  useEffect(() => {
    document.title = session ? "Eyroviz Technologies | Camera Management" : "MP Police | Camera Control Room";
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) {
      icon.href = session ? "/branding/eyroviz.svg" : "/branding/mp-police.png";
      icon.type = session ? "image/svg+xml" : "image/png";
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", session ? "#142d49" : "#17385d");
  }, [session]);
  const [checking, setChecking] = useState(true);
  const initialSignOut = useRef<Promise<unknown> | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState("");
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraSamples, setCameraSamples] = useState<CameraSample[]>([]);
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
  const [controlRoom, setControlRoom] = useState(false);
  const [cameraPage, setCameraPage] = useState(0);
  const [camerasPerPage, setCamerasPerPage] = useState<6 | 9 | 16>(6);
  const [rtspDialog, setRtspDialog] = useState(false);
  const cameraDialogRef = useRef<HTMLFormElement>(null);
  const userDialogRef = useRef<HTMLFormElement>(null);
  const cameraSubmitPending = useRef(false);
  const userSubmitPending = useRef(false);
  const [cameraName, setCameraName] = useState("");
  const [cameraLocation, setCameraLocation] = useState("");
  const [cameraSaving, setCameraSaving] = useState(false);
  const [cameraSettingsTarget, setCameraSettingsTarget] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecordingDetail | null>(null);
  const [segment, setSegment] = useState<Segment | null>(null);
  const [selectedLayout, setSelectedLayout] = useState<PersonalLayout | null>(null);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [viewSaveOrder, setViewSaveOrder] = useState<string[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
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
  const [recordingsLoading, setRecordingsLoading] = useState(false);
  const [recordingsError, setRecordingsError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [playerError, setPlayerError] = useState("");
  const [playerBuffering, setPlayerBuffering] = useState(false);
  const [playerMuted, setPlayerMuted] = useState(false);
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
  const detailVideo = useRef<HTMLVideoElement>(null);
  const bookmarkPlayback = useBookmarkPlayback(detail, segment, detailVideo, setSegment, setPlayerError);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const controlRoomRef = useRef<ReturnType<typeof createControlRoom> | null>(null);
  const canOpenControlRoom = !!session?.permissions.includes("camera.read") && activePage === "cameras";
  const recordingQuery = recordingSearchQuery({ from: recordingFrom, to: recordingTo, status: recordingFilter, cameraId: recordingCameraFilter, query: search, offset });
  useDialogFocus(!!session && rtspDialog, cameraDialogRef, () => { if (!cameraSaving) setRtspDialog(false); });
  useDialogFocus(!!session && !!userDialog, userDialogRef, () => { if (!userSaving) setUserDialog(null); });
  useEffect(() => {
    if (!session) { setSelectedLayout(null); setViewsOpen(false); }
  }, [session]);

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
    // An action error belongs to the page on which it occurred. Background
    // refresh failures have their own state and remain visible independently.
    setError("");
  }, [activePage]);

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
    setSelectedId(null);
    setShowPassword(false);
    setCameraPage(0);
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
      setCameraSamples([]);
      setRecordings([]);
      setCameras([]);
      setAlerts([]);
      setAlertsLoaded(false);
      setDataLoaded(false);
      setLastUpdated(null);
      setDetail(null);
      setSegment(null);
    };
    window.addEventListener("session-expired", expired);
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      expired();
      setChecking(true);
      void api("/auth/logout", { method: "POST" })
        .catch(() => { if (active) setError("Could not reach the sign-in service. Please try signing in."); })
        .finally(() => { if (active) setChecking(false); });
    };
    window.addEventListener("pageshow", restored);
    // A fresh page always starts locked. Share the request across StrictMode
    // effect replays so a delayed second logout cannot revoke a fresh login.
    let active = true;
    initialSignOut.current ??= api("/auth/logout", { method: "POST" });
    void initialSignOut.current
      .catch(() => { if (active) setError("Could not reach the sign-in service. Please try signing in."); })
      .finally(() => { if (active) setChecking(false); });
    return () => {
      window.removeEventListener("session-expired", expired);
      window.removeEventListener("pageshow", restored);
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const inventory = new Map<string, Camera>();
        if (session?.permissions.includes("camera.read")) {
          for (let offset = 0; ; offset += 500) {
            const page = await api<Camera[]>(`/cameras?limit=500&offset=${offset}`, { signal: controller.signal });
            for (const camera of page) inventory.set(camera.id, camera);
            if (page.length < 500) break;
          }
        }
        const cameraItems = Array.from(inventory.values());
        if (controller.signal.aborted) return;
        setCameras(cameraItems);
        const sample = { time: Date.now(), total: cameraItems.length, live: cameraItems.filter(camera => camera.status === "running" && camera.connection_status === "online").length };
        setCameraSamples(previous => [...previous.slice(-119), sample]);
        setDataLoaded(true);
        setLastUpdated(new Date());
        setRefreshError("");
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
  }, [session]);

  useEffect(() => {
    if (!selectedId || activePage !== "recordings" || !session?.permissions.includes("recording.read")) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const item = await api<RecordingDetail>("/videos/" + selectedId, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setDetail(item);
        setDetailError("");
        if (item.status === "ready" || item.status === "failed") return;
      } catch {
        if (controller.signal.aborted) return;
        setDetailError("Could not open video. Retrying…");
      }
      timer = window.setTimeout(load, 2500);
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [session, selectedId, activePage]);

  useEffect(() => {
    setRecordings([]);
    setRecordingsError("");
    setRecordingsLoading(false);
    if (!session?.permissions.includes("recording.read") || recordingQuery.error) return;
    setRecordingsLoading(true);
    return startPolling(async signal => {
      try {
        const items = await api<Recording[]>(recordingQuery.path, { signal });
        if (!signal.aborted) { setRecordings(items); setRecordingsError(""); }
      } catch (reason) {
        if (!signal.aborted) setRecordingsError(reason instanceof Error ? reason.message : "Could not search recordings.");
      } finally { if (!signal.aborted) setRecordingsLoading(false); }
    }, 2500, () => setRecordingsError("Could not search recordings."));
  }, [session, recordingQuery.path, recordingQuery.error]);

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
      setCameraSamples([]);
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
    if (!userDialog || userSubmitPending.current) return;
    userSubmitPending.current = true;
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
      userSubmitPending.current = false;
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
    document.getElementById("saved-video-player")?.scrollIntoView({ block: "nearest" });
    if (selectedId === recording.id) {
      if (detailVideo.current) void detailVideo.current.play().catch(() => {});
      return;
    }
    setDetailError("");
    setSelectedId(recording.id);
    setDetail(null);
    setSegment(null);
    setPlayerError("");
  }

  async function createRtspCamera(form: HTMLFormElement) {
    if (cameraSubmitPending.current) return;
    cameraSubmitPending.current = true;
    const fields = new FormData(form);
    setCameraSaving(true);
    setError("");
    try {
      const sources = cameraSources(fields);
      const camera = await api<Camera>("/cameras/rtsp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cameraName.trim(), location: cameraLocation.trim(), ...sources }),
      });
      setCameras((current) => [...current.filter(item => item.id !== camera.id), camera]);
      setRtspDialog(false);
      setCameraName("");
      setCameraLocation("");
      pushToast(camera.status === "pending" ? `${camera.name} added. Will connect when resources are available.` :
        camera.connection_status === "online" ? `${camera.name} added and online.` : `${camera.name} added. Connecting automatically…`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add camera");
    } finally { cameraSubmitPending.current = false; setCameraSaving(false); }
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

  async function removeCamera(camera: Camera) {
    if (!window.confirm(`Delete ${camera.name} from the system? This stops its live feed and future recording.`)) return;
    const cameraId = camera.id;
    try {
      await api(`/cameras/${cameraId}`, { method: "DELETE" });
      setCameras((current) => current.filter((item) => item.id !== cameraId));
      pushToast(`Deleted ${camera.name}.`);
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

  const filtered = recordings;
  const runningCamerasCount = cameras.filter((camera) => camera.status === "running").length;
  const cameraLocations = Array.from(new Set(cameras.map((camera) => camera.location).filter(Boolean))).sort();
  const recordingNow = cameras.filter(camera => camera.source_type === "rtsp" && camera.recording_status === "online" &&
    (recordingCameraFilter === "all" || camera.id === recordingCameraFilter));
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
  const cameraQuery = cameraSearch.toLowerCase();
  const focusedCameraId = cameras.find(camera => camera.id === cameraSearch)?.id;
  const filteredCameras = cameras.filter((camera) =>
    (focusedCameraId ? camera.id === focusedCameraId : `${camera.name} ${camera.location} ${camera.id}`.toLowerCase().includes(cameraQuery)) &&
    (cameraFilter === "all" || (cameraFilter === "not-live" && !(camera.status === "running" && camera.connection_status === "online")) || camera.status === cameraFilter || (cameraFilter === "online" && camera.status === "running" && camera.connection_status === "online") || (cameraFilter === "offline" && camera.status === "running" && camera.connection_status === "offline")) &&
    (cameraLocationFilter === "all" || "location:" + camera.location === cameraLocationFilter),
  );
  const visibleCameras = layoutCameras(filteredCameras, selectedLayout);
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
  const openCamera = (camera: Camera) => { setSelectedLayout(null); setCameraPage(0); setCameraSearch(camera.id); setCameraFilter("all"); setCameraLocationFilter("all"); setActivePage("cameras"); };
  function selectLayout(layout: PersonalLayout | null) {
    setSelectedLayout(layout); setCameraPage(0);
    setViewSaveOrder(layoutCameras(filteredCameras, layout).map(camera => camera.id));
    if (layout?.grid_columns === 4) setCamerasPerPage(16);
    else if (layout?.grid_columns === 3 && camerasPerPage === 16) setCamerasPerPage(6);
  }
  function findAlertRecording(camera: Camera, occurredAt: number) {
    const seconds = Number.isFinite(occurredAt) ? occurredAt : Date.now() / 1000;
    const span = Math.max(60, session!.segment_seconds) + 60;
    const localTime = (timestamp: number) => {
      const date = new Date(timestamp * 1000);
      return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    };
    openCameraRecordings(camera, localTime(seconds - span), localTime(seconds + span));
    setNotice("Showing saved clips near the alert time. The time window includes the configured clip length; adjust dates if needed.");
  }

  function openCameraRecordings(camera: Camera, from = "", to = "") {
    setRecordingCameraFilter(camera.id); setRecordingFrom(from); setRecordingTo(to);
    setSearch(""); setRecordingFilter("all"); setOffset(0); setSelectedId(null); setDetail(null); setSegment(null);
    setNotice("");
    setActivePage("recordings");
  }


  return (
    <div ref={workspaceRef} className={`workspace${activePage === "cameras" ? " cctv-view" : ""}${sidebarCollapsed ? " sidebar-collapsed" : ""}${largeControls ? " large-controls" : ""}${nightWall ? " night-wall" : ""}${controlRoom ? " control-room-mode" : ""}`}>
      <a className="skip-navigation" href="#workspace-content">Skip to main content</a>
      <aside className="sidebar">
        <Brand />
        <div className="sidebar-label">MENU</div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navigationGroups.map(group => <button key={group.id} title={group.label} aria-label={group.label} aria-current={activeGroup?.id === group.id ? "page" : undefined} className={`${activeGroup?.id === group.id ? "nav-active" : "nav-link"}${group.id === "system" ? " nav-section-start" : ""}`} onClick={() => { if (activePage !== group.items[0].id) setActivePage(group.items[0].id); }}><Icon name={group.id} /><span className="nav-text">{group.label}</span>{group.id === "alerts" && session.permissions.includes("alerts.read") && alertsLoaded && !alertsError && <small className="nav-count">{alerts.filter(a => !a.acknowledged_at).length}</small>}</button>)}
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
                <strong>{session.full_name}</strong>
                <span className="header-role-badge">{session.role_name}</span>
              </div>
              <button type="button" className="header-logout-btn" onClick={logout} title="Sign out" aria-label="Sign out">Sign out</button>
            </div>
          </div>
        </header>
        <div className="page-stage" id="workspace-content" tabIndex={-1}>
        {activeGroup && activeGroup.items.length > 1 && <nav className="section-navigation" aria-label={`${activeGroup.label} sections`}>{activeGroup.items.map(item => <button key={item.id} type="button" aria-current={activePage === item.id ? "page" : undefined} onClick={() => setActivePage(item.id)}><Icon name={item.id} /><span>{item.label}</span></button>)}</nav>}
        <div className="page-heading">
          <div>
            <h1>{pageTitle}</h1>
            <p>{activePage === "dashboard" ? "Select any option below to watch cameras, play videos, or check alerts." : activePage === "system" ? "Check server CPU, memory, and disk health." : activePage === "cameras" ? "Pick a location or camera from the left list, or watch all cameras in the grid." : activePage === "recordings" ? `Choose a saved video to watch (${session.segment_seconds / 60}-minute clips).` : activePage === "management" ? "Add cameras or edit their settings." : activePage === "analytics" ? "Turn automatic alert detection on or off for cameras." : activePage === "alerts" ? "Check new warnings and mark them checked once reviewed." : activePage === "storage" ? "Check free disk space available for recordings." : activePage === "settings" ? "Change screen comfort options for your shift." : `Manage users and login records (${session.role_name}).`}</p>
          </div>
          <div className="page-heading-actions">
            {activePage === "users" && session.permissions.includes("user.manage") && <button className="primary" onClick={() => openUserDialog("create")}>＋ Add User</button>}
            {(activePage === "cameras" || activePage === "management") && session.permissions.includes("camera.manage") && <button className="primary" onClick={() => { setError(""); setCameraName(""); setCameraLocation(""); setRtspDialog(true); }}>＋ Add Camera</button>}
          </div>
        </div>
        {notice && (
          <div className="success-note dismiss" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="Dismiss message" onClick={() => setNotice("")}>×</button>
          </div>
        )}
        {refreshError && <div className="error" role="alert">{refreshError}. Retrying automatically.{lastUpdated ? ` Displayed camera and recording data was last updated at ${lastUpdated.toLocaleTimeString()}.` : " Camera and recording data is not available yet."}</div>}
        {cameras.some(camera => camera.recording_status === "storage_full") ? (
          <div className="error" role="alert">Recording storage is full or below its free-space reserve. Recording is paused on affected cameras. Free space or switch recording storage in System → Disk Storage; retries are automatic.</div>
        ) : alerts.find(alert => !alert.acknowledged_at && alert.rule === "storage_low") && (
          <div className="error" role="status">{alerts.find(alert => !alert.acknowledged_at && alert.rule === "storage_low")?.message}</div>
        )}
        {activePage === "cameras" && cameras.some(camera => camera.connection_status === "online" && ["offline", "process_limited", "source_missing", "source_timeout", "auth_failed", "write_denied", "codec_error", "stale"].includes(camera.recording_status ?? "")) && <div className="error" role="alert">Some cameras are live but their recorder has a problem. Check the recording reason on each tile or in Manage Cameras; live preview alone does not confirm footage is being saved.</div>}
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
            samples={cameraSamples}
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
        {(activePage === "management" || activePage === "analytics") && session.permissions.includes("camera.read") && (dataLoaded ? <CameraDirectory key={activePage + ":" + cameraSettingsTarget} openSettingsId={activePage === "management" ? cameraSettingsTarget : null} cameras={cameras} canManage={session.permissions.includes("camera.manage")} onOpen={openCamera} onRemove={removeCamera} onSaved={(id, details) => setCameras(current => current.map(camera => camera.id === id ? { ...camera, ...details } : camera))} onAI={toggleCameraAI} analytics={activePage === "analytics"} /> : <div className="empty" role="status">{error ? "Camera data unavailable. Retrying…" : "Loading camera directory…"}</div>)}
        {activePage === "alerts" && session.permissions.includes("alerts.read") && <AlertReview alerts={alerts} cameras={cameras} error={alertsError} loaded={alertsLoaded} canManage={session.permissions.includes("alerts.manage")} canOpen={session.permissions.includes("camera.read")} onAcknowledge={acknowledgeAlert} onOpen={openCamera} onFindRecording={session.permissions.includes("recording.read") ? findAlertRecording : undefined} />}
        {activePage === "settings" && <section className="panel operations-panel settings-panel"><div className="section-title"><div><h2>Screen &amp; Display Settings</h2><p>Change these options anytime for easier viewing during your shift.</p></div><Icon name="settings" /></div><label className="preference-row"><span><strong>Extra large buttons</strong><small>Make buttons and text bigger and easier to click.</small></span><input type="checkbox" checked={largeControls} onChange={event => setLargeControls(event.target.checked)} /></label><label className="preference-row"><span><strong>Dark background on camera screen</strong><small>Keep a dark frame around camera videos to reduce glare.</small></span><input type="checkbox" checked={nightWall} onChange={event => setNightWall(event.target.checked)} /></label><div className="settings-facts"><div><span>Your Name</span><strong>{session.full_name}</strong></div><div><span>Your Role</span><strong>{session.role_name}</strong></div><div><span>Video File Length</span><strong>{session.segment_seconds / 60} minutes</strong></div></div><p className="operator-guidance">Camera IP settings and storage retention rules are managed by your administrator.</p></section>}
        {activePage === "settings" && <AccountSessions />}
        {session.permissions.includes("camera.read") && (
          <PersistentLiveView key={session.id} active={activePage === "cameras"}>
          <LiveCamerasView
            key={session.id + ":" + (selectedLayout?.id ?? "default")}
            onOpenSavedViews={ids => { setViewSaveOrder(ids); setViewsOpen(true); }}
            onClearSavedView={() => selectLayout(null)}
            viewId={selectedLayout?.id} viewName={selectedLayout?.name} viewCameraIds={selectedLayout?.camera_ids}
            cameras={cameras}
            visibleCameras={visibleCameras}
            userId={session.id}
            cameraLocations={cameraLocations}
            permissions={session.permissions}
            cameraSearch={cameraSearch}
            cameraFilter={cameraFilter}
            cameraLocationFilter={cameraLocationFilter}
            cameraPage={cameraPage}
            camerasPerPage={camerasPerPage}
            controlRoom={controlRoom}
            onCameraSearchChange={setCameraSearch}
            onCameraFilterChange={setCameraFilter}
            onCameraLocationFilterChange={setCameraLocationFilter}
            onCameraPageChange={setCameraPage}
            onCamerasPerPageChange={setCamerasPerPage}
            onToggleControlRoom={() => void controlRoomRef.current?.toggle()}
            onOpenAddCamera={() => { setError(""); setCameraName(""); setCameraLocation(""); setRtspDialog(true); }}
            onOpenCameraSettings={camera => {
              setCameraSettingsTarget(camera.id);
              setActivePage("management");
            }}
            onOpenCameraRecordings={camera => openCameraRecordings(camera)}
            renderCameraCard={(camera, index) => (
              <CameraFeed
                key={camera.id + (camera.playback_revision ?? "")}
                camera={camera}
                index={index}
                sampleIntervalMs={session.ai_sample_interval_ms}
                streamingMode={session.streaming_mode}
                visible={activePage === "cameras"}
                alertCount={alerts.filter((alert) => alert.camera_id === camera.id && !alert.acknowledged_at).length}
                onNotice={pushToast}
              />
            )}
          />
          </PersistentLiveView>
        )}
        {activePage === "recordings" && session.permissions.includes("recording.read") && (
          <>
        {!!recordingNow.length && !refreshError && <section className="panel recording-now">
          <strong>Recording now</strong>
          <span>{recordingNow.map(camera => camera.name).join(" · ")}</span>
          <small>Each clip appears in Saved Videos when it is saved.</small>
        </section>}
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
                      aria-pressed={recordingFilter === status}
                      onClick={() => { setRecordingFilter(status); setOffset(0); }}
                    >
                      {status === "all" ? "All" : status === "ready" ? "Ready" : status === "processing" ? "Processing" : "Failed"}
                    </button>
                  ))}
                </div>
                <input
                  className="search"
                  type="search"
                  placeholder="Search all recordings…"
                  aria-label="Search all recordings"
                  maxLength={240}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setOffset(0);
                  }}
                />
                {(search || recordingFrom || recordingTo || recordingFilter !== "all" || recordingCameraFilter !== "all") &&
                  <button type="button" className="secondary" onClick={() => {
                    setSearch(""); setRecordingFrom(""); setRecordingTo("");
                    setRecordingFilter("all"); setRecordingCameraFilter("all"); setOffset(0);
                  }}>Clear all filters</button>}
              </div>
            </div>
            <details><summary>Date and time filter{recordingFrom || recordingTo ? " (active)" : ""}</summary><div className="recording-dates" role="group" aria-label="Search recordings by date and time">
              <label>From (local time)<input type="datetime-local" value={recordingFrom} max={recordingTo || undefined} aria-invalid={!!recordingQuery.error} onChange={event => { setRecordingFrom(event.target.value); setOffset(0); }} /></label>
              <label>To (local time)<input type="datetime-local" value={recordingTo} min={recordingFrom || undefined} aria-invalid={!!recordingQuery.error} onChange={event => { setRecordingTo(event.target.value); setOffset(0); }} /></label>
              <button className="secondary" onClick={() => { setRecordingFrom(""); setRecordingTo(""); setOffset(0); }} disabled={!recordingFrom && !recordingTo}>Clear dates</button>
            </div></details>
            {recordingQuery.error && <p className="error" role="alert">{recordingQuery.error}</p>}
            {recordingsError && <p className="error" role="alert">{recordingsError} Retrying automatically.</p>}
            {recordingsLoading && <p role="status">Searching recordings…</p>}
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
                            <strong>{recording.camera_name ?? recording.filename}</strong>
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
                        {(recording.partial_recording || (recording.camera_id && recording.duration_seconds !== null && recording.duration_seconds < recording.segment_seconds - 5)) && <small className="cell-secondary">Partial - interrupted; footage retained</small>}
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
                          aria-label={`${recording.status === "ready" ? "Play video" : "View status"} ${recording.camera_name ?? recording.filename} · ${new Date(recording.created_at * 1000).toLocaleString()}`}
                          onClick={() => selectRecording(recording)}
                        >{recording.status === "ready" ? "▶ Play" : "View status"}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!filtered.length && !recordingsLoading && !recordingsError && !recordingQuery.error && (
              <div className="empty">
                <span>▤</span>
                <h3>
                  {search || recordingFrom || recordingTo || recordingFilter !== "all" || recordingCameraFilter !== "all"
                    ? "No matching recordings"
                    : "Your library starts here"}
                </h3>
                <p>
                  {search || recordingFrom || recordingTo || recordingFilter !== "all" || recordingCameraFilter !== "all"
                    ? "Try a different filename, date range, camera or status."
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
                  disabled={!offset || recordingsLoading || !!recordingQuery.error}
                  onClick={() => setOffset(Math.max(0, offset - 50))}
                >
                  ← Previous
                </button>
                <button
                  className="text-button"
                  disabled={recordings.length < 50 || recordingsLoading || !!recordingsError || !!recordingQuery.error}
                  onClick={() => setOffset(offset + 50)}
                >
                  Next →
                </button>
              </div>
            </div>
          </section>
          <aside id="saved-video-player" className="detail panel">
            <div className="panel-heading">
              <h2>Watch Video</h2>
              <span className="muted">◫</span>
            </div>
            {!selectedId ? (
              <div className="detail-empty">
                <div className="detail-art">▶</div>
                <h3>Choose a saved video</h3>
                <p>
                  Pick any saved recording from the list to play it here.
                </p>
              </div>
            ) : !detail ? (
              <div className="empty" role="status">{detailError || "Opening video…"}</div>
            ) : (
              <div className="detail-content">
                {detailError && <p role="status">{detailError}</p>}
                <h3 className="detail-title">{detail.camera_name ?? detail.filename}</h3>
                {detail.camera_name && <small>{new Date(detail.created_at * 1000).toLocaleString()}</small>}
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
                        ? "Waiting to prepare video"
                        : detail.status === "uploading"
                          ? "Uploading video"
                          : "Preparing video for playback"}
                    </strong>
                    <progress aria-label="Video preparation progress" value={detail.progress} max={100} />
                    <p>
                      This page updates automatically when the video is ready.
                    </p>
                  </div>
                )}
                {segment && (
                  <div className="player">
                    <video
                      ref={detailVideo}
                      key={segment.id}
                      controls
                      autoPlay
                      playsInline
                      preload="auto"
                      src={segment.playback_url}
                      onLoadStart={event => {
                        setPlayerBuffering(true); setPlayerError("");
                        setPlayerMuted(event.currentTarget.muted);
                      }}
                      onWaiting={() => setPlayerBuffering(true)}
                      onTimeUpdate={event => bookmarkPlayback.time(event.currentTarget)}
                      onPlaying={() => { setPlayerBuffering(false); setPlayerError(""); bookmarkPlayback.playing(); }}
                      onCanPlay={() => setPlayerBuffering(false)}
                      onVolumeChange={event => setPlayerMuted(event.currentTarget.muted)}
                      onLoadedMetadata={event => {
                        const player = event.currentTarget;
                        player.playbackRate = playbackRate;
                        if (bookmarkPlayback.metadata(player)) return;
                        void player.play().catch(error => {
                          if (error.name === "NotAllowedError" && player === detailVideo.current) {
                            player.muted = true;
                            void player.play().catch(() => {});
                          }
                        });
                      }}
                      onEnded={() => {
                        if (bookmarkPlayback.ended()) return;
                        if (!autoAdvance || !detail) return;
                        const currentIndex = detail.segments.findIndex((item) => item.id === segment.id);
                        if (currentIndex >= 0 && currentIndex + 1 < detail.segments.length) {
                          setSegment(detail.segments[currentIndex + 1]);
                          setPlayerError("");
                        }
                      }}
                      onError={() => {
                        setPlayerBuffering(false);
                        setPlayerError(
                          "This clip could not play. Retry playback or choose another clip.",
                        );
                      }}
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
                    {playerBuffering && !playerError && <p role="status">Loading video…</p>}
                    {playerMuted && <button type="button" className="secondary" onClick={() => {
                      if (detailVideo.current) detailVideo.current.muted = false;
                    }}>Turn sound on</button>}
                    {playerError && (
                      <p className="error" role="alert">
                        {playerError}
                        <button type="button" className="secondary" onClick={() => {
                          setPlayerError("");
                          detailVideo.current?.load();
                        }}>Retry playback</button>
                      </p>
                    )}
                  </div>
                )}
                {segment && <PlaybackReview player={detailVideo} segmentId={segment.id} onManualSeek={bookmarkPlayback.cancel} />}
                {detail.status === "ready" && <details className="feature-disclosure" onToggle={event => setBookmarksOpen(event.currentTarget.open)}><summary>Bookmarks — mark an incident</summary><div className="feature-content">
                  {bookmarkPlayback.label && <p role="status">{bookmarkPlayback.label} <button type="button" className="secondary" onClick={() => { bookmarkPlayback.cancel(); detailVideo.current?.pause(); }}>Stop bookmark review</button></p>}
                  {bookmarksOpen && <RecordingBookmarks key={detail.id} recordingId={detail.id} duration={detail.duration_seconds} canManage={session.permissions.includes("recording.manage")}
                    onSeek={bookmarkPlayback.start} currentSeconds={() => detailVideo.current && segment && detailVideo.current.readyState >= 1 ? segment.start_seconds + detailVideo.current.currentTime : null} />}
                </div></details>}
                {detail.status === "ready" && session.permissions.includes("recording.manage") && <RecordingIntegrity key={detail.id} recordingId={detail.id} />}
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
                            bookmarkPlayback.cancel();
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
                          </span>
                        </button>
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
          <div className="dialog-backdrop" role="presentation" onClick={() => { if (!userSaving) setUserDialog(null); }}>
            <form ref={userDialogRef} tabIndex={-1} className="camera-dialog user-dialog" role="dialog" aria-modal="true" aria-label={userDialog.mode === "create" ? "Create user" : userDialog.mode === "edit" ? "Edit user" : "Reset password"} aria-busy={userSaving} onSubmit={(event) => void saveUser(event)} onClick={(event) => event.stopPropagation()}>
              <div className="dialog-header-row">
                <div className="eyebrow">ACCOUNT SECURITY</div>
                <button type="button" className="dialog-close" aria-label="Close dialog" disabled={userSaving} onClick={() => setUserDialog(null)}>×</button>
              </div>
              <h2>{userDialog.mode === "create" ? "Create user" : userDialog.mode === "edit" ? "Edit user" : "Reset password"}</h2>
              {error && <div className="error" role="alert">{error}</div>}
              <fieldset className="dialog-fields" disabled={userSaving}>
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
              </fieldset>
              <div className="dialog-actions"><button type="button" className="secondary" disabled={userSaving} onClick={() => setUserDialog(null)}>Cancel</button><button className="primary" disabled={userSaving}>{userSaving ? "Saving…" : "Save changes"}</button></div>
            </form>
          </div>
        )}
        {rtspDialog && <div className="dialog-backdrop" role="presentation" onClick={() => { if (!cameraSaving) setRtspDialog(false); }}>
          <form ref={cameraDialogRef} tabIndex={-1} className="camera-dialog camera-add-dialog" role="dialog" aria-modal="true" aria-label="Add New Camera" aria-busy={cameraSaving} onSubmit={(event) => { event.preventDefault(); void createRtspCamera(event.currentTarget); }} onClick={(event) => event.stopPropagation()}>
            <div className="dialog-header-row">
              <div className="eyebrow">NEW CAMERA</div>
              <button type="button" className="dialog-close" aria-label="Close dialog" disabled={cameraSaving} onClick={() => { setRtspDialog(false); }}>×</button>
            </div>
            <h2>Add New Camera</h2>
            <p>The camera starts automatically after saving.</p>
            {error && <div className="error" role="alert">{error}</div>}
            <fieldset className="dialog-fields" disabled={cameraSaving}>
            <label htmlFor="rtsp-name">Camera Name</label><input id="rtsp-name" value={cameraName} onChange={(event) => setCameraName(event.target.value)} placeholder="e.g. Main Gate Camera" required maxLength={120} autoFocus />
            <label htmlFor="rtsp-location">Location (optional)</label><input id="rtsp-location" value={cameraLocation} onChange={(event) => setCameraLocation(event.target.value)} placeholder="e.g. Main Building" maxLength={200} />
            <CameraSourceFields />
            </fieldset>
            <div className="dialog-actions"><button type="button" className="secondary" disabled={cameraSaving} onClick={() => { setRtspDialog(false); }}>Cancel</button><button className="primary" disabled={cameraSaving}>{cameraSaving ? "Saving…" : "Save Camera"}</button></div>
          </form>
        </div>}
        {viewsOpen && session.permissions.includes("camera.read") && createPortal(<ToolDialog title="My camera views" onClose={() => setViewsOpen(false)}>
          <SavedLayouts cameraIds={viewSaveOrder.filter(id => visibleCameras.some(camera => camera.id === id))} gridColumns={camerasPerPage === 16 ? "4" : "3"} selected={selectedLayout} onSelect={selectLayout} />
          <p>Saved views keep your cameras together. The existing 6/9/16 grids stay unchanged. Close this window to watch the selected view.</p>
        </ToolDialog>, document.fullscreenElement ?? workspaceRef.current ?? document.body)}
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
