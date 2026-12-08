export type WallOrder = (string | null)[];

export function readWallOrder(key: string): WallOrder {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(value) && value.every(id => id === null || typeof id === "string")) return value;
  } catch { /* Storage may be disabled by the browser. */ }
  return [];
}

export function reconcileWall(saved: WallOrder, ids: string[]): WallOrder {
  const remaining = new Set(ids);
  const slots = saved.filter(id => id === null || remaining.delete(id));
  slots.push(...remaining);
  while (slots.length && slots.at(-1) === null) slots.pop();
  return slots;
}

// Project the current filter onto the shared order without losing the indices
// of hidden cameras. Dropping from another page swaps both cameras, not copies.
export function visiblePositions(order: WallOrder, visible: Set<string>) {
  return order.flatMap((id, index) => id === null || visible.has(id) ? [index] : []);
}

export function moveOnWall(order: WallOrder, id: string, positions: number[], target: number): WallOrder {
  const source = order.indexOf(id);
  if (source < 0) return order;
  const destination = positions[target] ?? order.length + target - positions.length;
  const next = [...order];
  while (next.length <= destination) next.push(null);
  next[source] = next[destination];
  next[destination] = id;
  return next;
}
