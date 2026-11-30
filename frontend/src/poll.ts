// Schedule the next read only after the current one settles.
export function startPolling(
  task: (signal: AbortSignal) => Promise<void>,
  intervalMs: number,
  onError: (error: unknown) => void,
): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function run() {
    try { await task(controller.signal); }
    catch (error) { if (!controller.signal.aborted) onError(error); }
    finally {
      if (!controller.signal.aborted) timer = setTimeout(() => void run(), intervalMs);
    }
  }
  void run();
  return () => { controller.abort(); clearTimeout(timer); };
}
