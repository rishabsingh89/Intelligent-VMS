import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), server: { middlewareMode: true, hmr: false }, appType: 'custom' });
try {
  const { bookmarkPlan } = await server.ssrLoadModule('/src/components/bookmarkPlayback.ts');
  const { clampedSeek } = await server.ssrLoadModule('/src/components/PlaybackReview.tsx');
  const { default: Live } = await server.ssrLoadModule('/src/components/LiveCamerasView.tsx');
  const { layoutCameras } = await server.ssrLoadModule('/src/components/vmsWorkflows.ts');
  const segments = [{ id: 'one', start_seconds: 0, end_seconds: 6 }, { id: 'two', start_seconds: 6, end_seconds: 12 }, { id: 'three', start_seconds: 15, end_seconds: 20 }];
  assert.deepEqual(bookmarkPlan(segments, 2, 10), { index: 0, offset: 2 });
  assert.deepEqual(bookmarkPlan(segments, 6, 12), { index: 1, offset: 0 });
  assert.deepEqual(bookmarkPlan(segments, 20, 20), { index: 2, offset: 5 });
  for (const [start, end] of [[10, 18], [13, 15], [2, 21], [NaN, 3], [0, Infinity], [5, 4], [-1, 2]]) assert.equal(bookmarkPlan(segments, start, end), null);
  assert.equal(clampedSeek(4, -10, 6), 0);
  assert.equal(clampedSeek(4, 10, 6), 6);
  assert.equal(clampedSeek(12, -1, 30), 11);
  for (const args of [[NaN, 10, 6], [0, 10, Infinity], [0, NaN, 6], [0, 10, 0]]) assert.equal(clampedSeek(...args), null);

  const cameras = Array.from({ length: 125 }, (_, i) => ({ id: String(i), name: `Gate ${i}`, location: 'HQ', status: 'stopped', source_type: 'rtsp', segments: [] }));

  const layout = { id: 'private-view', name: 'Priority gates', grid_columns: 3, camera_ids: ['124', '2', '0'] };
  const wallHtml = renderToStaticMarkup(createElement(Live, {
    cameras, visibleCameras: layoutCameras(cameras, layout), userId: 'viewer', cameraLocations: ['HQ'], permissions: ['camera.read'], cameraSearch: '', cameraLocationFilter: 'all', cameraPage: 0, camerasPerPage: 6, controlRoom: false,
    viewId: layout.id, viewName: layout.name, viewCameraIds: layout.camera_ids, onOpenSavedViews() {}, onClearSavedView() {},
    onCameraSearchChange() {}, onCameraFilterChange() {}, onCameraLocationFilterChange() {}, onCameraPageChange() {}, onCamerasPerPageChange() {}, onToggleControlRoom() {}, onOpenAddCamera() {}, onOpenCameraSettings() {},
    renderCameraCard: camera => createElement('span', null, 'proof-camera-' + camera.id),
  }));
  assert.ok(wallHtml.indexOf('proof-camera-124') < wallHtml.indexOf('proof-camera-2'));
  assert.ok(wallHtml.indexOf('proof-camera-2') < wallHtml.indexOf('proof-camera-0'));
  assert.match(wallHtml, /Clear view/);
  assert.match(wallHtml, /wall-size-6/);
  assert.doesNotMatch(wallHtml, /proof-camera-123/);
  console.log('PASS: cross-segment bookmark plans and gap rejection; bounded review seeking; account-view order and unchanged wall configuration');
} finally { await server.close(); }
