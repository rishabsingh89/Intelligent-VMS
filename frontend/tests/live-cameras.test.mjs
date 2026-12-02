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
  const first = render();
  assert.match(first, /aria-label="Camera pages"/);
  assert.match(first, /Showing 1–16 of 33 cameras/);
  assert.match(first, /Page 1\/3/);
  assert.match(first, /aria-pressed="true">16\/page/);
  assert.match(first, /Exit Control Room/);
  assert.match(first, /aria-controls="live-camera-feeds"/);
  assert.match(first, /aria-label="Camera feeds" tabindex="0"/);
  assert.match(first, /--control-room-columns:4/);
  assert.match(first, /id="live-camera-location"/);
  assert.match(first, /aria-label="Search cameras in control room"/);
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
  console.log('PASS: control-room pagination, accessible controls, empty filters and viewer permissions');
} finally {
  await server.close();
}
