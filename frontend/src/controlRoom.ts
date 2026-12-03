// Keep the operator layout independent of native fullscreen support. A camera
// can temporarily sit above the workspace in the browser's fullscreen stack.
export function createControlRoom(
  workspace: HTMLElement,
  onChange: (active: boolean) => void,
  notify: (message: string) => void,
) {
  const doc = workspace.ownerDocument;
  let active = false;
  let native = false;
  let pending = false;
  let disposed = false;

  function update(value: boolean) {
    active = value;
    if (!disposed) onChange(value);
  }

  function syncFullscreen() {
    if (!active) return;
    if (doc.fullscreenElement === workspace) native = true;
    if (native && !workspace.contains(doc.fullscreenElement)) {
      native = false;
      update(false);
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    // Let the browser handle Escape while a native fullscreen layer is open.
    if (event.key === "Escape" && !event.defaultPrevented && !doc.fullscreenElement && active) {
      update(false);
    }
  }

  async function exitOwnedFullscreen() {
    while (doc.fullscreenElement && workspace.contains(doc.fullscreenElement)) {
      const previous = doc.fullscreenElement;
      await doc.exitFullscreen();
      // Avoid looping if a browser fails to remove its fullscreen layer.
      if (doc.fullscreenElement === previous) throw new Error("Fullscreen did not exit");
    }
  }

  doc.addEventListener("fullscreenchange", syncFullscreen);
  doc.addEventListener("keydown", onKeyDown);

  return {
    async toggle() {
      if (pending || disposed) return;
      pending = true;
      try {
        if (active) {
          await exitOwnedFullscreen();
          native = false;
          update(false);
          return;
        }

        update(true);
        if (!workspace.requestFullscreen || doc.fullscreenEnabled === false) {
          notify("Control room is open in this tab. Use Exit Control Room or Escape to return.");
          return;
        }
        try {
          await workspace.requestFullscreen();
          if (disposed || !active) await exitOwnedFullscreen();
          else syncFullscreen();
        } catch {
          if (!disposed && active) notify("Browser fullscreen is unavailable. Control room is open in this tab; use Exit Control Room or Escape to return.");
        }
      } catch {
        if (!disposed) notify("Fullscreen could not exit. Press Escape to return.");
      } finally {
        pending = false;
      }
    },
    dispose() {
      disposed = true;
      active = false;
      doc.removeEventListener("fullscreenchange", syncFullscreen);
      doc.removeEventListener("keydown", onKeyDown);
      void exitOwnedFullscreen().catch(() => {});
    },
  };
}
