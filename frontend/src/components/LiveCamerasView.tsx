import type { CSSProperties, ReactNode } from "react";
import type { Camera, CameraAlert } from "../api";

type LiveCamerasViewProps = {
  cameras: Camera[];
  visibleCameras: Camera[];
  pagedCameras: Camera[];
  cameraLocations: string[];
  alerts: CameraAlert[];
  permissions: string[];
  cameraSearch: string;
  cameraFilter: string;
  cameraLocationFilter: string;
  gridColumns: string;
  cameraPage: number;
  camerasPerPage: 9 | 16;
  batchBusy: boolean;
  controlRoom: boolean;
  onCameraSearchChange: (value: string) => void;
  onCameraFilterChange: (value: string) => void;
  onCameraLocationFilterChange: (value: string) => void;
  onGridColumnsChange: (value: string) => void;
  onCameraPageChange: (nextPage: number) => void;
  onCamerasPerPageChange: (limit: 9 | 16) => void;
  onBatchControl: (action: "start" | "stop") => void;
  onToggleControlRoom: () => void;
  onAcknowledgeAlert: (id: string) => void;
  onOpenAddCamera: () => void;
  renderCameraCard: (camera: Camera, index: number) => ReactNode;
};

function statusDotClass(camera: Camera) {
  if (camera.status === "stopped") return "stopped";
  if (camera.connection_status === "online") return "online";
  if (camera.connection_status === "offline") return "offline";
  return "connecting";
}

export default function LiveCamerasView({
  cameras,
  visibleCameras,
  pagedCameras,
  cameraLocations,
  alerts,
  permissions,
  cameraSearch,
  cameraFilter,
  cameraLocationFilter,
  gridColumns,
  cameraPage,
  camerasPerPage,
  batchBusy,
  controlRoom,
  onCameraSearchChange,
  onCameraFilterChange,
  onCameraLocationFilterChange,
  onGridColumnsChange,
  onCameraPageChange,
  onCamerasPerPageChange,
  onBatchControl,
  onToggleControlRoom,
  onAcknowledgeAlert,
  onOpenAddCamera,
  renderCameraCard,
}: LiveCamerasViewProps) {
  const runningCamerasCount = cameras.filter((camera) => camera.status === "running").length;
  const onlineCount = cameras.filter(
    (camera) => camera.status === "running" && camera.connection_status === "online",
  ).length;
  const offlineCount = cameras.filter(
    (camera) => camera.status === "running" && camera.connection_status === "offline",
  ).length;
  const unreviewedAlerts = alerts.filter((alert) => !alert.acknowledged_at);
  const totalCameraPages = Math.max(1, Math.ceil(visibleCameras.length / camerasPerPage));
  const safeCameraPage = Math.min(cameraPage, totalCameraPages - 1);

  const groupedLocations = cameraLocations.map((location) => ({
    location,
    items: cameras.filter((cam) => cam.location === location),
  }));
  const unassignedCameras = cameras.filter((cam) => !cam.location);
  if (unassignedCameras.length) {
    groupedLocations.push({ location: "", items: unassignedCameras });
  }

  function selectLocation(location: string) {
    onCameraLocationFilterChange(location);
    onCameraFilterChange("all");
    onCameraSearchChange("");
    onCameraPageChange(0);
  }

  return (
    <>
      <section className="stats camera-stats" aria-label="Camera summary">
        <div>
          <span>TOTAL CAMERAS</span>
          <strong>{cameras.length.toString().padStart(2, "0")}</strong>
          <small>Added to system</small>
        </div>
        <div>
          <span>ONLINE NOW</span>
          <strong>{onlineCount.toString().padStart(2, "0")}</strong>
          <small>Showing live video</small>
        </div>
        <div>
          <span>STOPPED</span>
          <strong>{(cameras.length - runningCamerasCount).toString().padStart(2, "0")}</strong>
          <small>Press Start to watch</small>
        </div>
        <div>
          <span>OFFLINE</span>
          <strong>{offlineCount.toString().padStart(2, "0")}</strong>
          <small>Not reachable</small>
        </div>
      </section>

      {permissions.includes("alerts.read") && unreviewedAlerts.length > 0 && (
        <section className="camera-alert-list" aria-label="New camera alerts">
          <strong>New Alerts ({unreviewedAlerts.length})</strong>
          {unreviewedAlerts.slice(0, 3).map((alert) => (
            <div key={alert.id}>
              <span>
                {alert.message} · {new Date(alert.occurred_at * 1000).toLocaleTimeString()}
              </span>
              {permissions.includes("alerts.manage") && (
                <button
                  type="button"
                  className="secondary compact-action"
                  onClick={() => onAcknowledgeAlert(alert.id)}
                >
                  Mark Checked
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      <div className="live-workspace">
        <aside className="camera-tree-panel panel" aria-label="Location and camera list">
          <div className="camera-tree-head">
            <h2>Locations &amp; Cameras</h2>
            <span className="count">{cameras.length}</span>
          </div>
          <input
            type="search"
            className="camera-tree-search"
            placeholder="Find camera or place…"
            aria-label="Search location or camera list"
            value={cameraSearch}
            onChange={(event) => onCameraSearchChange(event.target.value)}
          />
          <button
            type="button"
            className={`tree-all-btn ${cameraLocationFilter === "all" && !cameraSearch ? "active" : ""}`}
            onClick={() => {
              onCameraLocationFilterChange("all");
              onCameraFilterChange("all");
              onCameraSearchChange("");
            }}
          >
            <span>All Cameras</span>
            <b>{cameras.length}</b>
          </button>
          <div className="camera-tree-groups">
            {groupedLocations.map((group) => (
              <div className="tree-group" key={group.location || "__unassigned"}>
                {(
                  <button
                    type="button"
                    className={`tree-station-btn ${cameraLocationFilter === group.location ? "active" : ""}`}
                    aria-pressed={cameraLocationFilter === group.location}
                    onClick={() => selectLocation(group.location)}
                  >
                    <span>{group.location || "No location assigned"}</span>
                    <small>{group.items.length}</small>
                  </button>
                )}
                <div className="tree-cam-items">
                  {group.items.map((cam) => (
                    <button
                      type="button"
                      key={cam.id}
                      className={`tree-cam-btn ${cameraSearch.toLowerCase() === cam.name.toLowerCase() ? "active" : ""}`}
                      onClick={() => {
                        onCameraLocationFilterChange("all");
                        onCameraFilterChange("all");
                        onCameraSearchChange(cam.name);
                      }}
                    >
                      <i className={`tree-dot ${statusDotClass(cam)}`} aria-hidden="true" />
                      <span>{cam.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </aside>

        <div className="camera-stage">
          <div className="live-location-picker">
            <label htmlFor="live-camera-location">Select location</label>
            <select id="live-camera-location" value={cameraLocationFilter} onChange={event => selectLocation(event.target.value)}>
              <option value="all">All locations ({cameras.length} cameras)</option>
              {groupedLocations.map(group => <option key={group.location} value={group.location}>
                {group.location || "No location assigned"} ({group.items.length} cameras)
              </option>)}
            </select>
            <span role="status">{cameraLocationFilter === "all" ? "All locations" : cameraLocationFilter || "No location assigned"} · {visibleCameras.length} cameras</span>
          </div>
          <div className="camera-toolbar">
            <div className="camera-toolbar-actions">
              <button
                type="button"
                className={`control-room-button ${controlRoom ? "active" : ""}`}
                onClick={onToggleControlRoom}
                aria-pressed={controlRoom}
                aria-controls="live-camera-feeds"
                title={controlRoom ? "Exit control room" : "Open control room (fullscreen when supported)"}
              >
                {controlRoom ? "Exit Control Room" : "Control Room"}
              </button>
              {controlRoom && <input
                type="search"
                aria-label="Search cameras in control room"
                placeholder="Find camera or place…"
                value={cameraSearch}
                onChange={(event) => onCameraSearchChange(event.target.value)}
              />}
              <div className="pill-group" role="group" aria-label="Filter cameras by status">
                {(["all", "online", "offline", "stopped", "not-live"] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    className={`pill-btn ${cameraFilter === status ? "active" : ""}`}
                    aria-pressed={cameraFilter === status}
                    onClick={() => onCameraFilterChange(status)}
                  >
                    {status === "all"
                      ? `All (${cameras.length})`
                      : status === "online"
                        ? `Live (${onlineCount})`
                        : status === "offline"
                          ? `Offline (${offlineCount})`
                          : status === "not-live" ? `Not Live (${cameras.length - onlineCount})` : `Stopped (${cameras.length - runningCamerasCount})`}
                  </button>
                ))}
              </div>

              <div className="pill-group" role="group" aria-label="Screen grid layout">
                {(["auto", "1", "2", "3", "4"] as const).map((cols) => (
                  <button
                    key={cols}
                    type="button"
                    className={`pill-btn ${gridColumns === cols ? "active" : ""}`}
                    aria-pressed={gridColumns === cols}
                    onClick={() => onGridColumnsChange(cols)}
                  >
                    {cols === "auto" ? "Fit to screen" : `${cols} ${cols === "1" ? "column" : "columns"}`}
                  </button>
                ))}
              </div>

              {cameras.length > 0 && permissions.includes("camera.manage") && (
                <>
                  <button
                    type="button"
                    className="secondary"
                    disabled={batchBusy}
                    onClick={() => onBatchControl("start")}
                  >
                    Start All
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={batchBusy}
                    onClick={() => onBatchControl("stop")}
                  >
                    Stop All
                  </button>
                </>
              )}
            </div>
          </div>

          <section
            id="live-camera-feeds"
            className={`camera-wall grid-${gridColumns}`}
            style={{ "--control-room-columns": gridColumns === "auto" ? Math.max(1, Math.ceil(Math.sqrt(pagedCameras.length))) : Number(gridColumns) } as CSSProperties}
            aria-label="Camera feeds"
            tabIndex={controlRoom ? 0 : undefined}
          >
            {pagedCameras.map((camera, index) => renderCameraCard(camera, index))}

            {!cameras.length && (
              <div className="camera-empty">
                <span>◉</span>
                <h2>No cameras added yet</h2>
                <p>{permissions.includes("camera.manage") ? "Use Add First Camera to connect your CCTV camera." : "Ask your administrator to add a camera."}</p>
                {permissions.includes("camera.manage") && (
                  <button type="button" className="primary" onClick={onOpenAddCamera}>
                    ＋ Add First Camera
                  </button>
                )}
              </div>
            )}

            {!!cameras.length && !visibleCameras.length && (
              <div className="camera-empty">
                <h2>No cameras match this filter</h2>
                <p>Clear your search or select All Cameras on the left.</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onCameraSearchChange("");
                    onCameraFilterChange("all");
                    onCameraLocationFilterChange("all");
                  }}
                >
                  Show All Cameras
                </button>
              </div>
            )}
          </section>

          {visibleCameras.length > 9 && (
            <nav className="camera-pagination" aria-label="Camera pages">
              <span role="status">
                Showing {safeCameraPage * camerasPerPage + 1}–
                {Math.min(visibleCameras.length, (safeCameraPage + 1) * camerasPerPage)} of{" "}
                {visibleCameras.length} cameras
              </span>
              <div>
                <div className="pill-group" role="group" aria-label="Cameras per page">
                  {([9, 16] as const).map((limit) => (
                    <button
                      key={limit}
                      type="button"
                      className={`pill-btn ${camerasPerPage === limit ? "active" : ""}`}
                      aria-pressed={camerasPerPage === limit}
                      onClick={() => onCamerasPerPageChange(limit)}
                    >
                      {limit}/page
                    </button>
                  ))}
                </div>
                {totalCameraPages > 1 && (
                  <>
                    <button
                      type="button"
                      className="text-button"
                      disabled={safeCameraPage === 0}
                      onClick={() => onCameraPageChange(Math.max(0, safeCameraPage - 1))}
                    >
                      ← Prev
                    </button>
                    <span>
                      Page {safeCameraPage + 1}/{totalCameraPages}
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      disabled={safeCameraPage + 1 >= totalCameraPages}
                      onClick={() => onCameraPageChange(Math.min(totalCameraPages - 1, safeCameraPage + 1))}
                    >
                      Next →
                    </button>
                  </>
                )}
              </div>
            </nav>
          )}

          <p className="camera-note">
            Tip: Click any location or camera on the left list to filter screens quickly. Click fullscreen for a larger view.
          </p>
        </div>
      </div>
    </>
  );
}
