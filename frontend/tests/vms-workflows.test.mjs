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
  const {
    recordingSearchQuery, layoutCameras, bookmarkError, bookmarkSegment,
    policyError, policyPayload, timeToMinute, deleteWorkflow,
  } = await server.ssrLoadModule('/src/components/vmsWorkflows.ts');

  const filters = { from: '2026-12-01T10:30', to: '2026-12-02T12:45', status: 'processing', cameraId: 'camera/1', query: '  gate & entrance  ', offset: 100 };
  const result = recordingSearchQuery(filters);
  assert.equal(result.error, '');
  const search = new URL(result.path, 'https://vms.test');
  assert.equal(search.pathname, '/recording-search');
  assert.equal(search.searchParams.get('from_time'), String(new Date(filters.from).getTime() / 1000));
  assert.equal(search.searchParams.get('to_time'), String(new Date(filters.to).getTime() / 1000));
  assert.equal(search.searchParams.get('status'), 'processing');
  assert.equal(search.searchParams.get('camera_id'), 'camera/1');
  assert.equal(search.searchParams.get('q'), 'gate & entrance');
  assert.equal(search.searchParams.get('limit'), '50');
  assert.equal(search.searchParams.get('offset'), '100');
  const all = recordingSearchQuery({ ...filters, from: '', to: '', status: 'all', cameraId: 'all', query: '', offset: 0 });
  assert.equal(all.path, '/recording-search?limit=50&offset=0');
  assert.equal(recordingSearchQuery({ ...filters, from: filters.to, to: filters.from }).path, '');
  assert.match(recordingSearchQuery({ ...filters, from: 'invalid' }).error, /valid/);
  assert.equal(recordingSearchQuery({ ...filters, to: filters.from }).error, '');

  const cameras = Array.from({ length: 30 }, (_, index) => ({ id: String(index), name: `Camera ${index}` }));
  const layout = { id: 'layout', name: 'Patrol', camera_ids: ['29', 'missing', '2', '1', '2', '15'], grid_columns: 2 };
  assert.deepEqual(layoutCameras(cameras, layout).map(item => item.id), ['29', '2', '1', '15']);
  assert.deepEqual(layoutCameras(cameras.filter(item => Number(item.id) % 2), layout).slice(0, 2).map(item => item.id), ['29', '1']);
  assert.equal(layoutCameras(cameras, null), cameras);
  assert.deepEqual(layoutCameras(cameras, { ...layout, camera_ids: [] }), []);

  assert.equal(bookmarkError('Gate opens', 5.5, 20, 60), '');
  assert.equal(bookmarkError('Point', 60, 60, 60), '');
  for (const [start, end, duration] of [[-1, 5, 60], [10, 5, 60], [0, 61, 60], [NaN, 5, 60], [0, Infinity, 60], [0, 5, null]]) {
    assert.notEqual(bookmarkError('Title', start, end, duration), '');
  }
  assert.notEqual(bookmarkError('  ', 0, 5, 60), '');
  const segments = [{ id: 'first', start_seconds: 0, end_seconds: 10 }, { id: 'second', start_seconds: 10, end_seconds: 30 }, { id: 'third', start_seconds: 35, end_seconds: 50 }];
  assert.deepEqual(bookmarkSegment(segments, 10), { index: 1, offset: 0 });
  assert.deepEqual(bookmarkSegment(segments, 17.5), { index: 1, offset: 7.5 });
  assert.deepEqual(bookmarkSegment(segments, 50), { index: 2, offset: 15 });
  assert.equal(bookmarkSegment(segments, 33), null);
  assert.equal(bookmarkSegment([], 0), null);

  const policy = { mode: 'scheduled', timezone: 'Asia/Kolkata', windows: [{ days: [0], start_minute: 1320, end_minute: 1440 }, { days: [1], start_minute: 0, end_minute: 360 }] };
  assert.equal(policyError(policy), '');
  assert.equal(policyError({ ...policy, windows: [] }), '');
  assert.equal(policyError({ ...policy, mode: 'continuous' }), '');
  assert.match(policyError({ ...policy, timezone: 'Not/AZone' }), /timezone/);
  assert.match(policyError({ ...policy, windows: [{ days: [], start_minute: 0, end_minute: 60 }] }), /weekday/);
  assert.match(policyError({ ...policy, windows: [{ days: [7], start_minute: 0, end_minute: 60 }] }), /weekday/);
  assert.match(policyError({ ...policy, windows: [{ days: [0, 0], start_minute: 0, end_minute: 60 }] }), /weekday/);
  assert.match(policyError({ ...policy, windows: [{ days: [0], start_minute: 1320, end_minute: 360 }] }), /same day/);
  assert.match(policyError({ ...policy, windows: [{ days: [0], start_minute: 1.5, end_minute: 360 }] }), /same day/);
  assert.match(policyError({ ...policy, windows: Array(65).fill(policy.windows[0]) }), /64/);
  const interval = (start, end, day = 0) => ({ days: [day], start_minute: start, end_minute: end });
  assert.equal(policyError({ ...policy, windows: [interval(0, 60), interval(60, 120)] }), '');
  assert.equal(policyError({ ...policy, windows: [interval(0, 60), interval(0, 60, 1)] }), '');
  assert.match(policyError({ ...policy, windows: [interval(40, 80), interval(0, 60)] }), /overlap/);
  assert.deepEqual(policyPayload({ ...policy, active_now: true, camera_id: 'extra' }), policy);
  assert.equal(timeToMinute('00:00'), 0);
  assert.equal(timeToMinute('23:59'), 1439);
  assert.equal(timeToMinute('09:30'), 570);
  for (const value of ['', '24:00', '12:60', '9:30']) assert.ok(Number.isNaN(timeToMinute(value)));

  const { default: Bookmarks } = await server.ssrLoadModule('/src/components/RecordingBookmarks.tsx');
  const renderBookmarks = canManage => renderToStaticMarkup(createElement(Bookmarks, { recordingId: 'video', duration: 60, canManage, onSeek() {} }));
  assert.doesNotMatch(renderBookmarks(false), /<form|Add bookmark/);
  assert.match(renderBookmarks(false), /management permission/);
  assert.match(renderBookmarks(true), /Add bookmark/);
  assert.match(renderBookmarks(true), /maxlength="120"/i);
  assert.match(renderBookmarks(true), /maxlength="2000"/i);
  assert.match(renderBookmarks(true), /Lock Video separately/);
  const { default: CameraSettings } = await server.ssrLoadModule('/src/components/CameraSettings.tsx');
  const camera = { id: "camera", name: "North gate", location: "Entrance", source_type: "rtsp" };
  const settings = renderToStaticMarkup(createElement(CameraSettings, { camera, canManage: false }));
  assert.match(settings, /Cameras connect automatically/);
  assert.match(settings, /Live video stays available/);
  const detailSettings = canManage => renderToStaticMarkup(createElement(CameraSettings, {
    camera, canManage,
  }));
  assert.match(detailSettings(false), /<fieldset disabled="">/);
  assert.doesNotMatch(detailSettings(false), /Save camera details/);
  assert.match(detailSettings(true), /Save camera details/);
  assert.match(detailSettings(true), /maxlength="120"/i);
  assert.match(detailSettings(true), /maxlength="200"/i);
  const { default: SavedLayouts } = await server.ssrLoadModule('/src/components/SavedLayouts.tsx');
  const layouts = renderToStaticMarkup(createElement(SavedLayouts, { cameraIds: cameras.map(item => item.id), gridColumns: 'auto', selected: layout, onSelect() {} }));
  assert.match(layouts, /all matching cameras across pages/);
  assert.match(layouts, /Choose 1–4 columns/);
  assert.match(layouts, /Using Patrol/);

  const originalFetch = globalThis.fetch;
  try {
    const controller = new AbortController();
    globalThis.fetch = async (url, options) => {
      assert.equal(url, '/api/bookmarks/bookmark');
      assert.equal(options.method, 'DELETE');
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.headers['X-VMS-Request'], '1');
      assert.equal(options.signal, controller.signal);
      return new Response(null, { status: 204 });
    };
    await deleteWorkflow('/bookmarks/bookmark', controller.signal);
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: 'Not allowed' }), { status: 403 });
    await assert.rejects(deleteWorkflow('/bookmarks/bookmark', controller.signal), /Not allowed/);
  } finally { globalThis.fetch = originalFetch; }
  console.log('PASS: server search query, ordered layouts before pagination, bookmark segment boundaries, policy payload/time/overlap limits, permission UI and DELETE 204');
} finally {
  await server.close();
}
