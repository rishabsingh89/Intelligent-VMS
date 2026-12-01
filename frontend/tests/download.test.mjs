import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
const originalFetch = globalThis.fetch;
try {
  const { saveRecording } = await server.ssrLoadModule('/src/download.ts');
  for (const format of ['mp4', 'mkv']) {
    const events = [];
    const chunks = [];
    globalThis.window = {
      async showSaveFilePicker(options) {
        events.push('picker');
        assert.equal(options.suggestedName, `recording.${format}`);
        assert.deepEqual(Object.values(options.types[0].accept), [[`.${format}`]]);
        return { async createWritable() {
          return new WritableStream({
            write(chunk) { chunks.push(...chunk); },
            close() { events.push('saved'); },
          });
        } };
      },
    };
    globalThis.fetch = async () => {
      events.push('fetch');
      return new Response(new Uint8Array([1, 2, 3, 4]));
    };
    await saveRecording('/download', `recording.${format}`, format);
    assert.deepEqual(events, ['picker', 'fetch', 'saved']);
    assert.deepEqual(chunks, [1, 2, 3, 4]);
  }
  let requests = 0;
  globalThis.fetch = async () => { requests++; };
  window.showSaveFilePicker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  await assert.rejects(saveRecording('/download', 'clip.mp4', 'mp4'), { name: 'AbortError' });
  assert.equal(requests, 0, 'Cancelling the picker must not start an export');

  let opened = false;
  window.showSaveFilePicker = async () => ({ createWritable() { opened = true; } });
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: 'Recording files unavailable' }), { status: 404 });
  await assert.rejects(saveRecording('/download', 'clip.mp4', 'mp4'), /Recording files unavailable/);
  assert.equal(opened, false, 'API errors must not open the destination for writing');
  console.log('PASS: MP4/MKV picker, streaming save, cancel without download, API error preserves destination');
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.window;
  await server.close();
}
