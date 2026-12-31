/* Counting stock by scanning (Stock take, Add stock, Remove stock): the rules, kept apart
   from the screen so they can be tested (tests/count.test.mjs). */

/** Deals with scans one at a time, in order. A scan that arrives while an earlier one is
 *  still being dealt with (or saved) waits its turn instead of being lost.
 *  handle(entry): resolves false if the scan couldn't be counted. Everything waiting behind
 *  it is then dropped too, and onDropped is told how many scans weren't counted, so a count
 *  never carries on with a gap nobody knows about. */
export function scanQueue(handle, onDropped = () => {}) {
  const waiting = [];
  let running = null;
  async function run() {
    while (waiting.length) {
      let ok = false;
      try { ok = (await handle(waiting.shift())) !== false; } catch (e) { ok = false; }
      if (!ok) { const n = waiting.length + 1; waiting.length = 0; onDropped(n); }
    }
  }
  return {
    push(entry) { waiting.push(entry); if (!running) running = run().finally(() => { running = null; }); return running; },
    get busy() { return !!running; },
  };
}

/** Where a count starts. An item found on screen hasn't been counted yet; scanning it counts
 *  one. resumeAt: it was scanned again while its own count was being saved, so in a stock take
 *  the count carries on from what was saved. */
export function startCount({ scanned = false, mode = "take", resumeAt = null } = {}) {
  if (!scanned) return { count: 0, counted: false };
  return { count: mode === "take" && resumeAt !== null ? resumeAt + 1 : 1, counted: true };
}

/** What saving should do: "nothing", "move" (only the location) or "count" (the stock figure).
 *  Leaving an item nobody counted never touches its stock. A stock take is always sent, even if
 *  it matches the figure on screen, because that figure may be out of date. */
export function saveAction({ mode, count, counted, moved }) {
  if (counted && (mode === "take" || count > 0)) return "count";
  return moved ? "move" : "nothing";
}
