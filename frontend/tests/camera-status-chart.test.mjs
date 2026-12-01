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
  const { default: Chart } = await server.ssrLoadModule('/src/components/CameraStatusChart.tsx');
  const render = (cameras, props = {}) => renderToStaticMarkup(createElement(Chart, {
    cameras, loaded: true, stale: false, onOpen() {}, ...props,
  }));
  const empty = render([]);
  assert.match(empty, /role="img"/);
  assert.doesNotMatch(empty, /camera-status-donut|camera-status-bars|All cameras/);
  assert.doesNotMatch(empty, /NaN|Infinity/);
  assert.match(empty, /Live Cameras Over Time/);
  assert.match(render([], { stale: true }), /Updates paused/);
  assert.match(render([], { loaded: false }), /Waiting for camera data/);
  console.log('PASS: line graph only, no donut or bars, loading and stale states');
} finally {
  await server.close();
}
