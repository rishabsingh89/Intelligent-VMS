// Apply camera commands sequentially so starting a wall does not create a burst
// of simultaneous stream admission requests. Preserve partial success details.
export async function runSequentialBatch<T>(
  items: T[],
  execute: (item: T) => Promise<T>,
): Promise<{ succeeded: T[]; failed: Array<{ item: T; message: string }> }> {
  const succeeded: T[] = [];
  const failed: Array<{ item: T; message: string }> = [];
  for (const item of items) {
    try { succeeded.push(await execute(item)); }
    catch (error) { failed.push({ item, message: error instanceof Error ? error.message : "Request failed" }); }
  }
  return { succeeded, failed };
}
