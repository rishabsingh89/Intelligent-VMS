// Full App regression with synthetic accounts/cameras only; no real camera/API.
// Set PLAYWRIGHT_MODULE to an installed playwright/index.mjs if not in node_modules.
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)), configFile: false,
  plugins: [{ name: 'synthetic-live-player', enforce: 'pre',
    resolveId(id) { if (id === 'hls.js') return '\0synthetic-live-player'; },
    load(id) { if (id === '\0synthetic-live-player') return `
      export default class Player {
        static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest' };
        static isSupported() { return true; }
        listeners = {};
        on(name, callback) { this.listeners[name] = callback; }
        attachMedia(video) { this.video = video; }
        loadSource(url) {
          (window.previewConnections ??= []).push(url);
          this.listeners.manifest();
          this.video.dispatchEvent(new Event('playing'));
        }
        destroy() { window.previewDestroyed = (window.previewDestroyed ?? 0) + 1; }
      }`; },
  }, react()],
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
try {
  for (const mode of ['mediamtx', 'mjpeg', 'viewer']) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const permissions = mode === 'viewer' ? ['camera.read'] : ['camera.read', 'recording.read', 'health.read', 'storage.read', 'settings.manage'];
    const cameras = [0, 1].map(index => ({
      id: `cam-${index}`, name: `Camera ${index}`, location: 'City', source_type: 'rtsp',
      status: 'running', connection_status: 'online', recording_status: 'online',
      ai_enabled: false, has_substream: false, segments: [],
    }));
    let imageRequests = 0;
    const searches = [];
    let storageLabel = '/mnt/old-drive';
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/stream')) {
        imageRequests++;
        return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4t8AAAAASUVORK5CYII=', 'base64') });
      }
      let data = {};
      if (url.pathname === '/api/auth/session') data = {
        id: 'operator', authenticated: true, username: 'operator', full_name: 'Operator',
        role: 'viewer', role_name: 'Operator', permissions, segment_seconds: 1800,
        max_upload_bytes: 100000, ai_sample_interval_ms: 5000,
        streaming_mode: mode === 'mjpeg' ? 'mjpeg' : 'mediamtx',
      };
      else if (url.pathname === '/api/cameras') data = cameras;
      else if (url.pathname === '/api/storage') data = {
        label: storageLabel, kind: 'bind', recording_path: '/app/storage/recordings',
        total_bytes: 1024 ** 4, used_bytes: 1024 ** 3, free_bytes: 1024 ** 4 - 1024 ** 3,
        minimum_free_bytes: 1024 ** 3, space_available: true, write_verified: null, retention_days: 30,
      };
      else if (url.pathname === '/api/system/metrics') data = {
        sampled_at: Date.now() / 1000, cpu: { percent: 1.2, logical_cores: 46, physical_cores: 46 },
        memory: { percent: 5.6, used_bytes: 3.5 * 1024 ** 3, available_bytes: 60 * 1024 ** 3, total_bytes: 64 * 1024 ** 3 },
        disk: { percent: 11.6, used_bytes: 30 * 1024 ** 3, free_bytes: 230 * 1024 ** 3, total_bytes: 260 * 1024 ** 3 },
        resource_policy: { level: 'normal', thresholds: [75, 80, 85], unknown: ['gpu', 'vram', 'network'], host_telemetry_stale: false,
          container_limits: { cpu_cores: 4, memory_limit_bytes: 2 * 1024 ** 3, memory_working_set_bytes: 256 * 1024 ** 2 } },
        camera_capacity: { running: 16, pending: 1, admission_limit: 16, recorder_limit: 16 },
        host_uptime_seconds: 3600, api_uptime_seconds: 60, api_memory_bytes: 100 * 1024 ** 2,
      };
      else if (url.pathname === '/api/recording-search') { searches.push(url.searchParams.get('camera_id')); data = []; }
      return route.fulfill({ json: data });
    });
    await page.addInitScript(() => { HTMLMediaElement.prototype.play = () => Promise.resolve(); });
    await page.goto(base);
    await page.getByLabel('Username', { exact: true }).fill('operator');
    await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Live Cameras', exact: true }).click();
    const tile = page.locator('[data-wall-slot]').filter({ has: page.getByRole('article', { name: 'Camera 1', exact: true }) });
    await tile.waitFor();
    if (mode !== 'mjpeg') await page.waitForFunction(() => window.previewConnections?.length === 2);
    else await page.waitForFunction(() => document.querySelectorAll('.rtsp-stream').length === 2);
    await tile.locator('.rtsp-stream').evaluate(node => { window.retainedFeed = node; });
    const connectionsBefore = await page.evaluate(() => window.previewConnections?.length ?? 0);
    const imagesBefore = imageRequests;
    if (mode === 'mediamtx') {
      await page.getByRole('button', { name: 'System', exact: true }).click();
      await page.getByText(/Configured camera cap: 16/).waitFor();
      await page.getByText(/API container ceiling: 4 CPU cores/).waitFor();
      await page.getByRole('button', { name: 'Disk Storage', exact: true }).click();
      await page.getByText('/mnt/old-drive', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Connect / Change Storage', exact: true }).click();
      assert.equal(await page.getByRole('combobox', { name: 'Server operating system' }).inputValue(), 'linux');
      await page.getByRole('textbox', { name: 'Folder on the server' }).fill('/mnt/New Drive/VMS');
      assert.equal(await page.locator('.storage-setup pre').nth(1).textContent(), "sudo bash ./configure-storage.sh --host-path '/mnt/New Drive/VMS' --migrate");
      storageLabel = '/mnt/New Drive/VMS';
      await page.getByText(storageLabel, { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Live Cameras', exact: true }).click();
      assert.equal(await tile.locator('.rtsp-stream').evaluate(node => node === window.retainedFeed), true);
    }
    if (mode === 'viewer') {
      assert.equal(await page.getByRole('button', { name: /Open recordings for/ }).count(), 0);
      await tile.locator('.camera-screen').click();
      assert.equal(await page.locator('.live-workspace').isVisible(), true);
    } else {
      // Old unrelated recording filters must not leak into camera-click navigation.
      await tile.locator('.camera-screen').click();
      await page.getByRole('combobox', { name: 'Filter recordings by camera' }).waitFor();
      assert.equal(await page.getByRole('combobox', { name: 'Filter recordings by camera' }).inputValue(), 'cam-1');
      await page.waitForFunction(() => document.querySelector('.live-workspace')?.getClientRects().length === 0);
      // Exercise hidden watchdog ticks without a real-time delay.
      await page.clock.install();
      await page.clock.runFor(25000);
      await page.getByRole('button', { name: 'Live Cameras', exact: true }).click();
      assert.equal(await tile.locator('.rtsp-stream').evaluate(node => node === window.retainedFeed), true);
      assert.equal(await page.evaluate(() => window.previewConnections?.length ?? 0), connectionsBefore);
      assert.equal(imageRequests, imagesBefore, 'MJPEG source must not reload on page navigation');
      assert(searches.includes('cam-1'), 'Camera click must issue a camera-scoped recordings request');
      // Keyboard shortcut opens the other camera, not the previous selection.
      const shortcut = page.getByRole('button', { name: 'Open recordings for Camera 0', exact: true });
      await shortcut.focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.getByRole('combobox', { name: 'Filter recordings by camera' }).inputValue(), 'cam-0');
      await page.getByRole('button', { name: 'Live Cameras', exact: true }).click();
      // A drag is a layout action, not a recording-navigation click.
      const from = await tile.boundingBox();
      const to = await page.locator('[data-wall-slot]').first().boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
      await page.mouse.up();
      assert.equal(await page.locator('.live-workspace').isVisible(), true);
    }
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    assert.equal(await page.locator('.rtsp-stream').count(), 0, 'Sign-out must release retained feeds');
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS: ${mode} camera click, permissions and retained-player navigation`);
  }
} finally {
  await browser.close();
  await server.close();
}

