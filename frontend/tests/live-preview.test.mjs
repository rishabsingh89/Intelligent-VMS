import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
});
const originalNow = Date.now;
try {
  const { attachLivePreview } = await server.ssrLoadModule("/src/livePreview.ts");
  let now = 0;
  Date.now = () => now;
  const timeouts = new Map();
  const intervals = new Map();
  let nextId = 0;
  globalThis.window = {
    setTimeout(fn) { const id = ++nextId; timeouts.set(id, fn); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(fn) { const id = ++nextId; intervals.set(id, fn); return id; },
    clearInterval(id) { intervals.delete(id); },
  };
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  const instances = [];
  class Player {
    static Events = { ERROR: "error", MANIFEST_PARSED: "manifest" };
    static isSupported() { return true; }
    listeners = {};
    constructor() { instances.push(this); }
    on(event, callback) { this.listeners[event] = callback; }
    attachMedia() {}
    loadSource(url) { this.url = url; }
    destroy() { this.destroyed = true; }
  }
  class Video extends EventTarget {
    currentTime = 0;
    visible = true;
    getClientRects() { return this.visible ? [{}] : []; }
    plays = 0;
    canPlayType() { return ""; }
    play() { this.plays++; return Promise.resolve(); }
    load() {}
    removeAttribute() {}
  }
  const video = new Video();
  const messages = [];
  const stop = attachLivePreview(video, ["cam-preview", "cam"], message => messages.push(message),
    async () => ({ default: Player }));
  await Promise.resolve();
  instances.at(-1).listeners.manifest();
  assert.equal(video.plays, 1, "Start playback when the manifest becomes available");
  instances.at(-1).listeners.error(null, { fatal: true, response: { code: 404 } });
  const runRetry = async () => {
    const [id, callback] = timeouts.entries().next().value;
    timeouts.delete(id);
    callback();
    await Promise.resolve();
  };
  await runRetry();
  assert.equal(instances.at(-1).url, "/live/cam/index.m3u8");
  instances.at(-1).listeners.error(null, { fatal: true, response: { code: 403 } });
  await runRetry();
  assert.equal(instances.at(-1).url, "/live/cam/index.m3u8", "Denied access must not switch streams");
  video.currentTime = 1;
  video.dispatchEvent(new Event("timeupdate"));
  video.visible = false;
  now = 25000;
  for (const tick of intervals.values()) tick();
  assert.equal(timeouts.size, 0, "Switching away from Live View must not reconnect a healthy hidden player");
  video.visible = true;
  now = 30000;
  for (const tick of intervals.values()) tick();
  assert.equal(timeouts.size, 0, "Returning to Live View gives the retained player time to resume");
  document.hidden = true;
  now = 60000;
  for (const tick of intervals.values()) tick();
  assert.equal(timeouts.size, 0, "A background browser tab must not trigger frozen-preview recovery");
  document.hidden = false;
  now = 90000;
  document.dispatchEvent(new Event("visibilitychange"));
  for (const tick of intervals.values()) tick();
  assert.equal(timeouts.size, 0, "Restoring a browser tab resumes playback without rebuilding HLS");
  now = 115000;
  for (const tick of intervals.values()) tick();
  assert.equal(timeouts.size, 1, "A frozen preview must schedule recovery");
  stop();
  assert.equal(timeouts.size, 0);
  assert.equal(intervals.size, 0);
  assert.equal(instances.at(-1).destroyed, true);
  assert(messages.some(message => message.includes("403")));
  console.log("PASS: preview autoplay, alternate stream, denied access, freeze recovery and cleanup");
} finally {
  Date.now = originalNow;
  delete globalThis.window;
  delete globalThis.document;
  await server.close();
}
