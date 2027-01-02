// Counting a delivery in against its supplier order (made in Payaz Stock). The sums only,
// so they can be tested: Payaz Stock's src/utils/supplierOrders.ts has the same rules.

export const toCome = (line) => Math.max(0, line.qty - line.received);
export const isLate = (order, today) => order.status === "ordered" && !!order.due && order.due < today;

/** Why this can't be counted in against the order ("" = it can). */
export function cantArrive(order, itemId, name) {
  if (order.status === "draft") return `${order.number} hasn't been marked as ordered yet.`;
  if (order.status === "cancelled") return `${order.number} was cancelled.`;
  if (!order.lines.some((l) => l.item_id === itemId)) return `${name} isn't on ${order.number}.`;
  return "";
}
/** What to save on the order once these have arrived (or gone back, for an undo). */
export function countIn(order, arrived, now) {
  const lines = order.lines.map((l) => ({ ...l, received: Math.max(0, l.received + arrived.filter((a) => a.item_id === l.item_id).reduce((n, a) => n + a.qty, 0)) }));
  const status = order.status !== "ordered" && order.status !== "received" ? order.status
    : order.closed_short || lines.every((l) => l.received >= l.qty) ? "received" : "ordered";
  return { lines, status, ...(status === "received" && order.status !== "received" ? { received_at: now } : {}), updated_at: now };
}
/** A try whose answer got lost did save, then the count was changed: what's different, by product. */
export function notCounted(order, saveId, arrived) {
  const saved = ((order.receipts || []).find((r) => r.id === saveId) || { lines: [] }).lines, out = {};
  for (const id of new Set([...saved, ...arrived].map((a) => a.item_id))) {
    const n = (l) => l.filter((a) => a.item_id === id).reduce((t, a) => t + a.qty, 0);
    if (n(arrived) !== n(saved)) out[id] = n(arrived) - n(saved);
  }
  return out;
}
