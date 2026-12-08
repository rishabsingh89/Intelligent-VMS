import type Hls from "hls.js";

// Playback recovery is local to this tile; it never restarts the camera or recorder.
export function attachLivePreview(
  video: HTMLVideoElement,
  paths: string[],
  report: (message: string) => void,
  loadHls = () => import("hls.js"),
) {
  let hls: Hls | undefined;
  let timer: number | undefined;
  let disposed = false;
  let pathIndex = 0;
  let failures = 0;
  let lastProgress = Date.now();
  let lastTime = -1;

  const progress = () => {
    if (video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      lastProgress = Date.now();
    }
  };

  function retry(status?: number) {
    if (disposed || timer !== undefined) return;
    const denied = status === 401 || status === 403;
    if (denied) {
      report(status === 401 ? "Preview needs sign-in (401)" : "Preview access denied (403) · retrying");
    } else {
      const reason = status ? `Preview HTTP ${status}` : "Preview unavailable";
      if (paths.length > 1) pathIndex = (pathIndex + 1) % paths.length;
      report(`${reason} · ${paths.length > 1 ? "trying alternate stream" : "retrying"}`);
    }
    const delay = denied ? 15000 : Math.min(15000, 1000 * 2 ** Math.min(failures++, 4));
    timer = window.setTimeout(() => {
      reset();
      timer = undefined;
      void connect();
    }, delay);
  }

  const nativeError = () => retry();
  const visibilityChanged = () => {
    lastProgress = Date.now();
    if (!document.hidden) void video.play().catch(() => {});
  };
  const playing = () => {
    window.clearTimeout(timer);
    timer = undefined;
    failures = 0;
    report("");
  };

  function reset() {
    video.removeEventListener("error", nativeError);
    hls?.destroy();
    hls = undefined;
    video.removeAttribute("src");
    video.load();
    lastProgress = Date.now();
    lastTime = -1;
  }

  async function connect() {
    const source = `/live/${paths[pathIndex]}/index.m3u8`;
    try {
      const { default: Player } = await loadHls();
      if (disposed) return;
      if (Player.isSupported()) {
        hls = new Player({ enableWorker: true, lowLatencyMode: true, maxBufferLength: 4 });
        hls.on(Player.Events.ERROR, (_event, data) => {
          if (data.fatal) retry(data.response?.code);
        });
        hls.on(Player.Events.MANIFEST_PARSED, () => {
          void video.play().catch(() => {});
        });
        hls.attachMedia(video);
        hls.loadSource(source);
        return;
      }
    } catch {
      if (disposed) return;
      if (!video.canPlayType("application/vnd.apple.mpegurl")) { retry(); return; }
    }
    if (!video.canPlayType("application/vnd.apple.mpegurl")) {
      window.clearInterval(watchdog);
      report("This browser does not support live HLS video");
      return;
    }
    video.addEventListener("error", nativeError);
    video.src = source;
    void video.play().catch(() => {});
  }

  video.addEventListener("playing", playing);
  video.addEventListener("timeupdate", progress);
  document.addEventListener("visibilitychange", visibilityChanged);
  const watchdog = window.setInterval(() => {
    // Offscreen videos may stop reporting timeupdate even while HLS is healthy.
    // A hidden live wall or background browser tab is not a camera failure.
    if (document.hidden || video.getClientRects().length === 0) {
      lastProgress = Date.now();
      return;
    }
    if (Date.now() - lastProgress > 20000) retry();
  }, 5000);
  void connect();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    window.clearInterval(watchdog);
    video.removeEventListener("playing", playing);
    video.removeEventListener("timeupdate", progress);
    document.removeEventListener("visibilitychange", visibilityChanged);
    reset();
  };
}
