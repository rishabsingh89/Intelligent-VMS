import { moveOnWall, readWallOrder, reconcileWall, visiblePositions } from "../wallOrder";
import type { WallOrder } from "../wallOrder";
import { useCallback, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, ReactNode, PointerEvent } from "react";
import type { Camera } from "../api";
import Icon from "./Icon";
import WallContextMenu from "./WallContextMenu";
import type { WallMenuItem } from "./WallContextMenu";

type LiveCamerasViewProps = {
  cameras: Camera[];
  visibleCameras: Camera[];
  userId: string;
  cameraLocations: string[];
  permissions: string[];
  cameraSearch: string;
  cameraFilter?: string;
  cameraLocationFilter: string;
  cameraPage: number;
  camerasPerPage: 6 | 9 | 16;
  controlRoom: boolean;
  onCameraSearchChange: (value: string) => void;
  onCameraFilterChange: (value: string) => void;
  onCameraLocationFilterChange: (value: string) => void;
  onCameraPageChange: (nextPage: number) => void;
  onCamerasPerPageChange: (limit: 6 | 9 | 16) => void;
  onToggleControlRoom: () => void;
  onOpenAddCamera: () => void;
  onOpenCameraSettings: (camera: Camera) => void;
  onOpenCameraRecordings?: (camera: Camera) => void;
  renderCameraCard: (camera: Camera, index: number) => ReactNode;
  onOpenSavedViews?: (orderedCameraIds: string[]) => void;
  onClearSavedView?: () => void;
  viewId?: string;
  viewName?: string;
  viewCameraIds?: string[];
};

type MenuTarget = { kind: "camera"; id: string } | { kind: "location"; location: string };
type OpenMenu = { target: MenuTarget; trigger: HTMLElement; point: { x: number; y: number } };

function statusDotClass(camera: Camera) {
  if (camera.status === "pending") return "connecting";
  if (camera.status !== "running") return "stopped";
  if (camera.connection_status === "online") return "online";
  if (camera.connection_status === "offline") return "offline";
  return "connecting";
}

function cameraStatusLabel(camera: Camera, status = statusDotClass(camera)) {
  if (camera.status === "pending") return "Waiting for resources";
  if (camera.status === "deleting") return "Removal pending";
  if (camera.connection_status === "reconnecting" && status === "connecting") return "Reconnecting";
  return { stopped: "Inactive", online: "Online", offline: "Offline", connecting: "Connecting" }[status];
}

export default function LiveCamerasView({
  cameras,
  visibleCameras,
  userId,
  cameraLocations,
  permissions,
  cameraSearch,
  cameraFilter = "all",
  cameraLocationFilter,
  cameraPage,
  camerasPerPage,
  controlRoom,
  onCameraSearchChange,
  onCameraFilterChange,
  onCameraLocationFilterChange,
  onCameraPageChange,
  onCamerasPerPageChange,
  onToggleControlRoom,
  onOpenAddCamera,
  onOpenCameraSettings,
  onOpenCameraRecordings,
  renderCameraCard,
  onOpenSavedViews, onClearSavedView, viewId, viewName, viewCameraIds,
}: LiveCamerasViewProps) {
  const storageKey = "vms.wall.v1:" + userId + (viewId ? ":view:" + viewId : "");
  const [savedOrder, setSavedOrder] = useState(() => readWallOrder(storageKey));
  const [storageNotice, setStorageNotice] = useState("");
  const [pickedCamera, setPickedCamera] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [moveNotice, setMoveNotice] = useState("");
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const dismissMenu = useCallback((restoreFocus: boolean) => {
    if (restoreFocus) menu?.trigger.focus({ preventScroll: true });
    setMenu(current => current === menu ? null : current);
  }, [menu]);

  function openMenu(target: MenuTarget, trigger: HTMLElement, point?: OpenMenu["point"]) {
    endMove();
    const bounds = trigger.getBoundingClientRect();
    setMenu({ target, trigger, point: point ?? { x: bounds.left, y: bounds.bottom + 4 } });
  }

  function menuHandlers(target: MenuTarget) {
    return {
      onContextMenu: (event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
        openMenu(target, event.currentTarget, point);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        event.stopPropagation();
        openMenu(target, event.target instanceof HTMLElement ? event.target : event.currentTarget);
      },
    };
  }
  const wall = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const suppressMoveClick = useRef(false);
  const gesture = useRef<{ pointer: number; id: string; x: number; y: number; moved: boolean } | null>(null);
  const byId = new Map(visibleCameras.map(camera => [camera.id, camera]));
  const order = reconcileWall(savedOrder.length ? savedOrder : viewCameraIds ?? [], cameras.map(camera => camera.id));
  const positions = visiblePositions(order, new Set(byId.keys()));
  const totalCameraPages = Math.max(1, Math.ceil(positions.length / camerasPerPage));
  const safeCameraPage = Math.min(cameraPage, totalCameraPages - 1);
  const offset = safeCameraPage * camerasPerPage;
  const slots = Array.from({ length: camerasPerPage }, (_, index) => byId.get(order[positions[offset + index]] ?? "") ?? null);
  const preceding = positions.slice(0, offset).filter(index => order[index] !== null).length;
  const occupied = slots.filter(Boolean).length;

  function saveOrder(next: WallOrder) {
    setSavedOrder(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStorageNotice("");
    } catch { setStorageNotice("Browser storage unavailable; this layout cannot be saved."); }
  }

  function endMove() {
    gesture.current = null;
    setDragging(false);
    setPickedCamera(null);
    setDropTarget(null);
  }

  function placeCamera(id: string, target: number) {
    endMove();
    if (!byId.has(id) || target < 0 || target >= slots.length) return;
    if (slots[target]?.id !== id) saveOrder(moveOnWall(order, id, positions, offset + target));
    setMoveNotice(`${byId.get(id)?.name} placed in tile ${target + 1}`);
  }

  function beginMove(event: PointerEvent<HTMLElement>, id: string) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressMoveClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, id, x: event.clientX, y: event.clientY, moved: false };
  }

  function tileAt(x: number, y: number) {
    const slot = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-wall-slot]");
    return slot && wall.current?.contains(slot) ? Number(slot.dataset.wallSlot) : null;
  }

  function trackMove(event: PointerEvent) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
    active.moved = true;
    suppressMoveClick.current = true;
    setDragging(true);
    setPickedCamera(null);
    setDropTarget(tileAt(event.clientX, event.clientY));
  }

  function finishMove(event: PointerEvent) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    gesture.current = null;
    if (!active.moved) return;
    const target = tileAt(event.clientX, event.clientY);
    if (target !== null) placeCamera(active.id, target); else endMove();
  }

  const focusedCamera = cameras.find(camera => camera.id === cameraSearch);
  const searchValue = focusedCamera ? "" : cameraSearch;
  const searchQuery = searchValue.toLowerCase();
  const camerasByLocation = new Map<string, Camera[]>(cameraLocations.map(location => [location, []]));
  for (const camera of cameras) {
    const group = camerasByLocation.get(camera.location);
    if (group) group.push(camera);
    else camerasByLocation.set(camera.location, [camera]);
  }
  const groupedLocations = Array.from(camerasByLocation, ([location, group]) => ({
    location, total: group.length,
    items: searchQuery ? group.filter(camera => `${camera.name} ${camera.location} ${camera.id}`.toLowerCase().includes(searchQuery)) : group,
  }));
  const shownLocations = groupedLocations.filter(group => group.items.length);

  function selectLocation(location: string, filter = "all", cameraId = "") {
    onClearSavedView?.();
    endMove();
    dismissMenu(false);
    setMoveNotice("");
    onCameraLocationFilterChange(location);
    onCameraFilterChange(filter);
    onCameraSearchChange(cameraId);
    onCameraPageChange(0);
  }

  function focusCamera(camera: Camera) {
    selectLocation("location:" + camera.location, "all", camera.id);
  }

  const canManage = permissions.includes("camera.manage");
  const cameraId = menu?.target.kind === "camera" ? menu.target.id : undefined;
  const menuCamera = cameraId ? cameras.find(camera => camera.id === cameraId) : undefined;
  const location = menu?.target.kind === "location" ? menu.target.location : undefined;
  const menuLocation = location !== undefined ? groupedLocations.find(group => group.location === location) : undefined;
  let menuContent: { title: string; subtitle: string; icon: string; status?: string; items: WallMenuItem[] } | undefined;
  if (menuCamera) {
    const status = statusDotClass(menuCamera);
    const label = cameraStatusLabel(menuCamera, status);
    const items: WallMenuItem[] = [{ label: "Focus live feed", icon: "focus", run: () => focusCamera(menuCamera) }];
    if (byId.has(menuCamera.id) && positions.length > 1) {
      items.push({ label: "Move to another tile", icon: "move", run: () => {
        setPickedCamera(menuCamera.id);
        setMoveNotice(`Select a tile for ${menuCamera.name}`);
      } });
    }
    if (permissions.includes("recording.read") && onOpenCameraRecordings) {
      items.push({ label: "View recordings", icon: "recordings", run: () => onOpenCameraRecordings(menuCamera) });
    }
    if (menuCamera.source_type === "rtsp") {
      items.push({ label: canManage ? "Edit camera settings" : "View camera settings", icon: "settings", run: () => onOpenCameraSettings(menuCamera) });
    }
    menuContent = { title: menuCamera.name, subtitle: `${label} · ${menuCamera.location || "Unassigned"}`, icon: "cameras", status, items };
  } else if (menuLocation) {
    const filter = "location:" + menuLocation.location;
    const count = menuLocation.total;
    menuContent = { title: menuLocation.location || "Unassigned", subtitle: `${count} ${count === 1 ? "camera" : "cameras"}`, icon: "location", items: [
      { label: "Show location feeds", icon: "dashboard", run: () => selectLocation(filter) },
      { label: "Show cameras not live", icon: "alerts", run: () => selectLocation(filter, "not-live") },
    ] };
  }

  return (
    <>
      <div className="live-workspace" onKeyDown={event => { if (event.key === "Escape") endMove(); }}
        onPointerMove={trackMove} onPointerUp={finishMove} onPointerCancel={endMove}
        onLostPointerCapture={() => { if (gesture.current) endMove(); }}>
        <aside className="camera-tree-panel panel" aria-label="Location and camera list">
          <div className="camera-tree-head">
            <h2><Icon name="cameras" />Cameras</h2>
            <span className="count">{cameras.length}</span>
          </div>
          <div className="tree-search-field">
            <Icon name="search" />
            <input type="search" className="camera-tree-search" placeholder="Find camera or place…"
              aria-label="Search location or camera list" value={searchValue}
              onChange={event => { onCameraSearchChange(event.target.value); onCameraPageChange(0); }} />
          </div>
          <button
            type="button"
            className={`tree-all-btn ${cameraLocationFilter === "all" && !cameraSearch && cameraFilter === "all" ? "active" : ""}`}
            onClick={() => selectLocation("all")}
          >
            <Icon name="dashboard" /><span>All cameras</span>
            <b>{cameras.length}</b>
          </button>
          <div className="camera-tree-groups">
            {searchQuery && !shownLocations.length && <p className="tree-empty">No cameras found.</p>}
            {shownLocations.map(group => {
              const target: MenuTarget = { kind: "location", location: group.location };
              const name = group.location || "Unassigned";
              const selected = cameraLocationFilter === "location:" + group.location;
              const handlers = menuHandlers(target);
              return <div className="tree-group" key={group.location}>
                <div className={`tree-station-row${selected ? " active" : ""}`}>
                  <button type="button" className="tree-station-btn" aria-pressed={selected}
                    onClick={() => selectLocation("location:" + group.location)} {...handlers}>
                    <Icon name="location" /><span title={name}>{name}</span><small>{group.items.length}</small>
                  </button>
                  <button type="button" className="tree-camera-options" aria-label={`Location options for ${name}`}
                    aria-haspopup="menu" aria-expanded={location === group.location} {...handlers}
                    onClick={event => menu?.trigger === event.currentTarget ? dismissMenu(false) : openMenu(target, event.currentTarget)}>
                    <Icon name="more" />
                  </button>
                </div>
                <div className="tree-cam-items">
                  {group.items.map(cam => {
                    const target: MenuTarget = { kind: "camera", id: cam.id };
                    const handlers = menuHandlers(target);
                    const selected = focusedCamera?.id === cam.id;
                    return <div className={`tree-camera-row${selected ? " active" : ""}`} key={cam.id}>
                      <button type="button" className="tree-cam-btn" title={cam.name} aria-pressed={selected} aria-description={cameraStatusLabel(cam)} {...handlers}
                        onPointerDown={event => {
                          suppressMoveClick.current = false;
                          if (byId.has(cam.id)) beginMove(event, cam.id);
                        }}
                        onClick={event => { if (!event.detail || !suppressMoveClick.current) focusCamera(cam); }}>
                        <i className={`tree-dot ${statusDotClass(cam)}`} aria-hidden="true" />
                        <span>{cam.name}</span>
                      </button>
                      <button type="button" className="tree-camera-options" aria-label={`Camera options for ${cam.name}`}
                        aria-haspopup="menu" aria-expanded={cameraId === cam.id} {...handlers}
                        onClick={event => menu?.trigger === event.currentTarget ? dismissMenu(false) : openMenu(target, event.currentTarget)}>
                        <Icon name="more" />
                      </button>
                    </div>;
                  })}
                </div>
              </div>;
            })}
          </div>
          {canManage && <button type="button" className="wall-add-camera" onClick={onOpenAddCamera}>+ Add camera</button>}
        </aside>

        {menu && menuContent && <WallContextMenu {...menuContent} point={menu.point} trigger={menu.trigger} onDismiss={dismissMenu} />}
        <div className="camera-stage">
          {storageNotice && <p role="status">{storageNotice}</p>}
          <div className="live-location-picker">
            <label htmlFor="live-camera-location">Select location</label>
            <select id="live-camera-location" value={cameraLocationFilter} onChange={event => selectLocation(event.target.value)}>
              <option value="all">All locations ({cameras.length} cameras)</option>
              {groupedLocations.map(group => <option key={group.location} value={"location:" + group.location}>
                {group.location || "Unassigned"} ({group.total} cameras)
              </option>)}
            </select>
            {cameraFilter === "not-live" && <button type="button" className="wall-filter-chip" aria-label="Clear not-live filter"
              onClick={() => { onCameraFilterChange("all"); onCameraPageChange(0); }}>Not live <span aria-hidden="true">×</span></button>}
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
            {onOpenSavedViews && <button type="button" className="saved-views-button" onClick={() => onOpenSavedViews(positions.flatMap(position => order[position] ? [order[position]!] : []))} title={viewName ? `Using saved view: ${viewName}` : "Save or open your camera views"}>{viewName ? "My views (active)" : "My views"}</button>}
            {viewId && onClearSavedView && <button type="button" className="saved-views-button" onClick={onClearSavedView}>Clear view</button>}
            {savedOrder.length > 0 && <button type="button" onClick={() => { saveOrder([]); setPickedCamera(null); setMoveNotice("Default order restored"); }}>Reset tiles</button>}
          </div>
          <span className="sr-only" role="status">{moveNotice}</span>
          <section
            id="live-camera-feeds"
            ref={wall}
            className={`camera-wall wall-size-${camerasPerPage}${positions.length === 1 ? " wall-single" : ""}${dragging || pickedCamera ? " wall-moving" : ""}`}
            aria-label="Camera feeds"
            tabIndex={controlRoom ? 0 : undefined}
          >
            {visibleCameras.length > 0 && slots.map((camera, index) => (
              <div key={camera?.id ?? `empty-${index}`} data-wall-slot={index} tabIndex={-1}
                {...(camera ? menuHandlers({ kind: "camera", id: camera.id }) : {})}
                className={`camera-wall-slot${dropTarget === index ? " drop-target" : ""}${camera ? "" : " camera-unused-slot"}`}
                onDragStart={event => event.preventDefault()}
                onClick={event => {
                  if (!camera || !permissions.includes("recording.read") || !onOpenCameraRecordings || pickedCamera) return;
                  if ((event.target as Element).closest("button,a,input,select,textarea,[role='menu']")) return;
                  if (suppressMoveClick.current) return;
                  onOpenCameraRecordings(camera);
                }}
                onPointerDown={event => {
                  if (camera && event.pointerType !== "touch" && !(event.target as Element).closest("button,a,input"))
                    beginMove(event, camera.id);
                }}>
                {camera && renderCameraCard(camera, index)}
                {camera && permissions.includes("recording.read") && onOpenCameraRecordings && <button
                  type="button" className="camera-recordings-shortcut"
                  aria-label={`Open recordings for ${camera.name}`} title={`Open recordings for ${camera.name}`}
                  onClick={() => onOpenCameraRecordings(camera)}><Icon name="recordings" /> Recordings</button>}
                {camera && <button type="button" className="camera-drag-handle"
                  onPointerDown={event => beginMove(event, camera.id)}
                  onClick={event => {
                    if (event.detail > 0 && suppressMoveClick.current) return;
                    setPickedCamera(current => current === camera.id ? null : camera.id);
                  }}
                  aria-pressed={pickedCamera === camera.id} aria-label={`Move ${camera.name}`} title="Drag camera, or select then choose a tile">↔</button>}
                {pickedCamera && byId.has(pickedCamera) && <button type="button" className="camera-place-button" aria-label={`Place selected camera in tile ${index + 1}`} onClick={() => placeCamera(pickedCamera, index)}>Place here</button>}
              </div>
            ))}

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
                    onClearSavedView?.();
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

          {visibleCameras.length > 0 && (
            <nav className="camera-pagination" aria-label="Camera pages">
              <span role="status">
                {occupied ? `Showing ${preceding + 1}–${preceding + occupied} of ` : "Empty tiles · " }
                {visibleCameras.length} cameras
              </span>
              <div>
                <div className="pill-group" role="group" aria-label="Cameras per page">
                  {([6, 9, 16] as const).map((limit) => (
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

        </div>
      </div>
    </>
  );
}
