import type { CSSProperties } from "react";
import type { Camera, CameraAlert, Recording } from "../api";
import Icon from "./Icon";
import type { CameraSample } from "./CameraLiveTrend";
import CameraStatusChart from "./CameraStatusChart";

type PageTarget =
  | "dashboard"
  | "cameras"
  | "management"
  | "recordings"
  | "alerts"
  | "settings";

type DashboardViewProps = {
  samples: CameraSample[];
  cameras: Camera[];
  recordings: Recording[];
  alerts: CameraAlert[];
  alertsLoaded: boolean;
  alertsError: boolean;
  dataLoaded: boolean;
  error: string;
  refreshError?: string;
  permissions: string[];
  onNavigate: (page: PageTarget) => void;
  onFilterOnlineCameras: () => void;
  onFilterOfflineCameras: () => void;
  onOpenCamera: (camera: Camera) => void;
};

export default function DashboardView({
  samples,
  cameras,
  recordings,
  alerts,
  alertsLoaded,
  alertsError,
  dataLoaded,
  error,
  refreshError,
  permissions,
  onNavigate,
  onFilterOnlineCameras,
  onFilterOfflineCameras,
  onOpenCamera,
}: DashboardViewProps) {
  const onlineCount = cameras.filter(
    (camera) => camera.status === "running" && camera.connection_status === "online",
  ).length;
  const offlineOrStoppedCount = Math.max(0, cameras.length - onlineCount);
  const readyVideosCount = recordings.filter((item) => item.status === "ready").length;
  const pendingAlerts = alerts.filter((alert) => !alert.acknowledged_at);
  const canReadCameras = permissions.includes("camera.read");
  const canReadRecordings = permissions.includes("recording.read");
  const canReadAlerts = permissions.includes("alerts.read");

  return (
    <div className="dashboard-simple">

      {canReadAlerts && alertsLoaded && !alertsError && pendingAlerts.length > 0 && (
        <div className="alert-summary" role="status">
          <span>
            <strong>{pendingAlerts.length}</strong> new camera alert{pendingAlerts.length === 1 ? "" : "s"} waiting to be checked
          </span>
          <button type="button" className="secondary compact-action" onClick={() => onNavigate("alerts")}>
            Check Alerts →
          </button>
        </div>
      )}

      <section className="launcher-grid" aria-label="Main actions">
        {canReadCameras && (
          <button
            type="button"
            className="launcher-card launcher-navy"
            onClick={() => onNavigate("cameras")}
          >
            <span className="launcher-icon"><Icon name="cameras" /></span>
            <span className="launcher-copy">
              <strong>Live View</strong>
              <small>Watch all camera screens live</small>
            </span>
            <span className="launcher-meta">{cameras.length} Cameras</span>
          </button>
        )}

        {canReadRecordings && (
          <button
            type="button"
            className="launcher-card launcher-blue"
            onClick={() => onNavigate("recordings")}
          >
            <span className="launcher-icon"><Icon name="recordings" /></span>
            <span className="launcher-copy">
              <strong>Saved Videos</strong>
              <small>Watch and save old recordings</small>
            </span>
            <span className="launcher-meta">{readyVideosCount} Ready</span>
          </button>
        )}

        {canReadAlerts && (
          <button
            type="button"
            className={`launcher-card ${pendingAlerts.length > 0 ? "launcher-amber" : "launcher-slate"}`}
            onClick={() => onNavigate("alerts")}
          >
            <span className="launcher-icon"><Icon name="alerts" /></span>
            <span className="launcher-copy">
              <strong>Camera Alerts</strong>
              <small>See warnings and alarm events</small>
            </span>
            <span className="launcher-meta">
              {alertsError ? "Check queue" : `${pendingAlerts.length} New`}
            </span>
          </button>
        )}

        <button
          type="button"
          className="launcher-card launcher-slate"
          onClick={() => onNavigate(canReadCameras ? "management" : "settings")}
        >
          <span className="launcher-icon"><Icon name={canReadCameras ? "management" : "settings"} /></span>
          <span className="launcher-copy">
            <strong>{canReadCameras ? "Manage Cameras" : "Settings"}</strong>
            <small>{canReadCameras ? "Add cameras and edit connections" : "Adjust screen and button size"}</small>
          </span>
          <span className="launcher-meta">{canReadCameras ? `${onlineCount} Online` : "Open"}</span>
        </button>
      </section>

      <div className={`overview-summary${!dataLoaded ? " data-pending" : ""}`} aria-busy={!dataLoaded}>
        <button
          type="button"
          className="overview-tile blue"
          style={{ "--stagger": 0 } as CSSProperties}
          onClick={() => onNavigate("cameras")}
        >
          <Icon name="cameras" />
          <span>Total Cameras</span>
          <strong>{cameras.length.toString().padStart(2, "0")}</strong>
          <small>Open Live View <b>→</b></small>
        </button>

        <button
          type="button"
          className="overview-tile mint"
          style={{ "--stagger": 1 } as CSSProperties}
          onClick={onFilterOnlineCameras}
        >
          <Icon name="dashboard" />
          <span>Online Now</span>
          <strong>{onlineCount.toString().padStart(2, "0")}</strong>
          <small>Working cameras <b>→</b></small>
        </button>

        <button
          type="button"
          className="overview-tile amber"
          style={{ "--stagger": 2 } as CSSProperties}
          onClick={onFilterOfflineCameras}
        >
          <Icon name="alerts" />
          <span>Not Live</span>
          <strong>{offlineOrStoppedCount.toString().padStart(2, "0")}</strong>
          <small>Stopped, connecting or offline <b>→</b></small>
        </button>

        <button
          type="button"
          className="overview-tile violet"
          style={{ "--stagger": 3 } as CSSProperties}
          onClick={() => onNavigate("recordings")}
        >
          <Icon name="recordings" />
          <span>Saved Videos</span>
          <strong>{recordings.length.toString().padStart(2, "0")}</strong>
          <small>{readyVideosCount} ready to watch <b>→</b></small>
        </button>
      </div>

      {!dataLoaded && (
        <div className="operator-guidance" role="status">
          {error ? "Could not load camera data. Retrying..." : "Loading cameras and saved videos..."}
        </div>
      )}



      {canReadCameras && <CameraStatusChart samples={samples} loaded={dataLoaded} stale={!!refreshError} />}
    </div>
  );
}
