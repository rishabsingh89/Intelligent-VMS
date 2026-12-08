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
  const render = (samples, props = {}) => renderToStaticMarkup(createElement(Chart, {
    samples, loaded: true, stale: false, onOpen() {}, ...props,
  }));
  const empty = render([]);
  assert.match(empty, /role="img"/);
  assert.doesNotMatch(empty, /camera-status-donut|camera-status-bars|All cameras/);
  assert.doesNotMatch(empty, /NaN|Infinity/);
  assert.match(empty, /Live Cameras Over Time/);
  assert.match(render([], { stale: true }), /Updates paused/);
  assert.match(render([], { loaded: false }), /Waiting for camera data/);
  const trend = render([0, 2, 1].map((live, i) => ({ live, total: 2, time: 1000 + i * 2500 })));
  assert.match(trend, /class="camera-trend-line"/);
  assert.match(trend, /M[\d.]+,190 L[\d.]+,40 L608,115/);
  assert.match(trend, /1 min/);
  assert.match(trend, /3 readings/);
  assert.match(trend, /camera-trend-pulse/);
  assert.doesNotMatch(render([{ live: 0, total: 0, time: 1000 }]), /NaN|Infinity/);
  assert.doesNotMatch(render([{ live: 0, total: 4, time: 1000 }], { stale: true }), /class="camera-trend-pulse"/);
  console.log('PASS: real-count time series, live marker, loading, zero and stale states');
} finally {
  await server.close();
}
