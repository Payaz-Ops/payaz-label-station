// Picked parts and ticked build steps that Payaz Stock hasn't confirmed yet. Kept on this
// tablet from the moment they're tapped, so no internet, a flat battery or a restart can't
// lose them, and sent when the internet is back (app.js sendUnsaved).
// Each record: { id, number, kind: "pick" | "make", list, known, at }. known: what Payaz Stock
// could hold if nobody else has worked on the order since: the list this tablet last saw
// there, and every list it has tried to send (the answer may have been lost, not the save).
const KEY = "payaz-unsaved-orders";

const sign = (kind, list) => JSON.stringify((list || []).map((x) => (kind === "pick" ? `${x.key}|${x.at || ""}|${x.qty}` : String(x))).sort());
export const sameWork = (kind, a, b) => sign(kind, a) === sign(kind, b);

const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
const store = (all) => { try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) {} };

export const unsavedAll = () => Object.values(load());
export const unsavedFor = (id, kind) => { const r = load()[id]; return r && r.kind === kind ? r : null; };

/** Keep the work on an order. base: the list last known to be in Payaz Stock. */
export function keepUnsaved({ id, number, kind, list, base }) {
  const all = load(), old = all[id] && all[id].kind === kind ? all[id] : null;
  if (!old && sameWork(kind, list, base)) return; // nothing new
  const known = [...new Set([...(old ? old.known : [sign(kind, base)]), sign(kind, list)])].slice(-200);
  all[id] = { id, number, kind, list, known, at: new Date().toISOString() };
  store(all);
}
/** Payaz Stock has this list now. Anything done since it was sent is still kept. */
export function unsavedSent(id, kind, list) {
  const all = load(), r = all[id];
  if (!r || r.kind !== kind) return;
  if (sameWork(kind, r.list, list)) delete all[id];
  else r.known = [sign(kind, list), sign(kind, r.list)];
  store(all);
}
export function dropUnsaved(id) { const all = load(); delete all[id]; store(all); }

/** Can this tablet's list replace the one in Payaz Stock? Not if someone else has changed it. */
export const canSend = (rec, theirs) => rec.known.includes(sign(rec.kind, theirs));
