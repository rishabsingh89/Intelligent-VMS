import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { default: LiveCamerasView } = await server.ssrLoadModule('/src/components/LiveCamerasView.tsx');
  const cameras = Array.from({ length: 33 }, (_, index) => ({
    id: `camera-${index}`, name: `Camera ${index}`, location: 'Entrance', status: 'stopped',
  }));
  const render = (overrides = {}) => renderToStaticMarkup(createElement(LiveCamerasView, {
    cameras, visibleCameras: cameras, pagedCameras: cameras.slice(0, 16),
    cameraLocations: ['Entrance'], alerts: [], permissions: ['camera.read'],
    cameraSearch: '', cameraFilter: 'all', cameraLocationFilter: 'all',
    gridColumns: 'auto', cameraPage: 0, camerasPerPage: 16, batchBusy: false,
    controlRoom: true, renderCameraCard: camera => createElement('article', { key: camera.id }, camera.name),
    ...overrides,
  }));
  const { readWallOrder, reconcileWall, visiblePositions, moveOnWall } = await server.ssrLoadModule("/src/wallOrder.ts");
  const ids = cameras.map(camera => camera.id);
  const original = reconcileWall([], ids);
  const positions = visiblePositions(original, new Set(ids));
  const moved = moveOnWall(original, ids[32], positions, 0);
  assert.equal(moved[0], ids[32]);
  assert.equal(moved[32], ids[0]);
  const filteredPositions = visiblePositions(moved, new Set([ids[32], ids[2]]));
  assert.deepEqual(filteredPositions, [0, 2]);
  const swapped = moveOnWall(moved, ids[2], filteredPositions, 0);
  assert.deepEqual(swapped.slice(0, 3), [ids[2], ids[1], ids[32]]);
  const withHole = moveOnWall(swapped, ids[2], positions, 34);
  assert.equal(withHole[0], null);
  globalThis.localStorage = { getItem: key => key === "operator" ? JSON.stringify(withHole) : null };
  assert.deepEqual(readWallOrder("other"), []);
  const refreshed = reconcileWall(readWallOrder("operator"), [...ids].reverse().filter(id => id !== ids[1]).concat("new"));
  assert.deepEqual(refreshed.filter(Boolean).slice(-2), [ids[2], "new"]);
  assert.equal(refreshed.includes(ids[1]), false);
  const { cameraSources } = await server.ssrLoadModule("/src/components/CameraSourceFields.tsx");
  const fields = new FormData();
  for (const [key, value] of Object.entries({ profile: "cp-plus", address: "192.168.2.3", port: "554", channel: "2", username: "op", password: "p@#:/&" })) fields.set(key,value);
  const main = "rtsp://op:p%40%23%3A%2F%26@192.168.2.3:554/cam/realmonitor?channel=2&subtype=0";
  assert.deepEqual(cameraSources(fields), { url: main, preview_url: "" });
  fields.set("substream","on");
  assert.equal(cameraSources(fields).preview_url, main.slice(0,-1)+"1");
  for (const [profile, mainPath, subPath] of [
    ["dahua", "cam/realmonitor?channel=2&subtype=0", "cam/realmonitor?channel=2&subtype=1"],
    ["hikvision", "Streaming/channels/201", "Streaming/channels/202"],
    ["axis", "axis-media/media.amp?camera=2", ""],
    ["reolink", "Preview_02_main", "Preview_02_sub"],
    ["tplink", "stream1", "stream2"],
    ["uniview", "unicast/c2/s0/live", "unicast/c2/s1/live"],
  ]) {
    fields.set("profile", profile);
    const base = "rtsp://op:p%40%23%3A%2F%26@192.168.2.3:554/";
    assert.deepEqual(cameraSources(fields), { url: base + mainPath, preview_url: subPath ? base + subPath : "" });
  }
  for (const invalid of ["999.2.3.4", "192.168.2.3:554", "1::2::3", "192.168.2.3/path"]) {
    fields.set("address", invalid);
    assert.throws(() => cameraSources(fields), /IP/);
  }
  fields.set("address", "2001:db8:0000:0000:0000:0000:0000:1");
  assert.match(cameraSources(fields).url, /\[2001:db8:/);
  fields.set("address", "192.168.2.3");
  fields.set("port", "65536");
  assert.throws(() => cameraSources(fields), /port/);
  fields.set("port", "554");
  fields.set("channel", "1.5");
  assert.throws(() => cameraSources(fields), /channel/);
  fields.set("profile", "hikvision");
  fields.set("channel", "02");
  assert.match(cameraSources(fields).url, /channels\/201$/);
  const first = render();
  assert.match(first, /aria-label="Camera pages"/);
  assert.match(first, /Showing 1–16 of 33 cameras/);
  assert.match(first, /Page 1\/3/);
  assert.match(first, /aria-pressed="true">16\/page/);
  assert.match(first, /Exit Control Room/);
  assert.match(first, /aria-controls="live-camera-feeds"/);
  assert.match(first, /aria-label="Camera feeds" tabindex="0"/);
  assert.match(first, /wall-size-16/);
  assert.match(first, /id="live-camera-location"/);
  const selectedLocation = render({ cameraLocationFilter: 'location:Entrance', cameraSearch: 'camera-1' });
  assert.doesNotMatch(selectedLocation, /All cameras at Entrance/);
  assert.match(selectedLocation, /aria-label="Location options for Entrance"/);
  assert.match(selectedLocation, /aria-label="Camera options for Camera 1"/);
  assert.doesNotMatch(selectedLocation, /value="camera-1"/);
  assert.doesNotMatch(render({ permissions: ["camera.manage"] }), /Stop (All|Camera)|Start (All|Camera)|Filter cameras by status|Screen grid layout/i);
  const { CameraDirectory } = await server.ssrLoadModule("/src/components/OperationsPanels.tsx");
  const directory = renderToStaticMarkup(createElement(CameraDirectory, {
    cameras: [{ ...cameras[0], source_type: 'rtsp', status: 'pending', connection_status: 'waiting' }], canManage: true,
  }));
  assert.match(directory, /Waiting for resources/);
  assert.doesNotMatch(directory, /Start camera|Stop camera/i);
  assert.doesNotMatch(first, /Start All|Stop All|Add First Camera/);
  const last = render({ cameraPage: 2, pagedCameras: cameras.slice(32) });
  assert.match(last, /Showing 33–33 of 33 cameras/);
  assert.match(last, /Page 3\/3/);
  assert.match(last, /disabled="">Next/);
  const filtered = render({ visibleCameras: [], pagedCameras: [] });
  assert.match(filtered, /No cameras match this filter/);
  assert.match(filtered, /Show All Cameras/);
  assert.doesNotMatch(filtered, /aria-label="Camera pages"/);
  const normal = render({ controlRoom: false });
  assert.match(normal, />Control Room<\/button>/);
  assert.doesNotMatch(normal, /tabindex="0"/);
  const six = render({ camerasPerPage: 6, pagedCameras: cameras.slice(0, 6) });
  assert.match(six, /wall-size-6/);
  assert.match(six, /Showing 1–6 of 33 cameras/);
  assert.match(six, /Page 1\/6/);
  assert.match(six, /aria-pressed="true">6\/page/);
  const partial = render({ camerasPerPage: 6, cameraPage: 5, pagedCameras: cameras.slice(30) });
  assert.equal((partial.match(/camera-wall-slot camera-unused-slot/g) || []).length, 3);
  assert.match(six, /data-wall-slot="5"/);
  assert.doesNotMatch(six, /Camera to place in live grid/);
  assert.match(six, /aria-label="Move Camera 0"/);
  assert.match(partial, /wall-size-6/);
  console.log('PASS: control-room pagination, accessible controls, empty filters and viewer permissions');
} finally {
  await server.close();
}
