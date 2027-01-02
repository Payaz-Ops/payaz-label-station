// Picking and build steps kept on the tablet until Payaz Stock has them.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const saved = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) } });
const U = await import("../js/unsaved.js");
beforeEach(() => saved.clear());
const part = (key, at, qty = 1) => ({ key, at, qty });
const pick = (list, base = []) => U.keepUnsaved({ id: "o1", number: "500", kind: "pick", list, base });

test("parts picked without internet are kept, and can be sent if nobody else touched the order", () => {
  pick([part("a", "1")]);
  pick([part("a", "1"), part("b", "2")]);
  const r = U.unsavedFor("o1", "pick");
  assert.equal(r.list.length, 2);
  assert.ok(U.canSend(r, []), "Payaz Stock still has nothing");
  assert.ok(U.canSend(r, [part("a", "1")]), "the first part did arrive, only its answer was lost");
  assert.ok(U.canSend(r, [part("b", "2"), part("a", "1")]), "it all arrived, in another order");
  assert.ok(!U.canSend(r, [part("c", "9")]), "someone else picked a different part");
});
test("un-picking a part without internet is kept too", () => {
  pick([], [part("a", "1")]);
  assert.ok(U.canSend(U.unsavedFor("o1", "pick"), [part("a", "1")]));
});
test("nothing is kept when nothing has changed, and it's cleared once saved", () => {
  pick([part("a", "1")], [part("a", "1")]);
  assert.equal(U.unsavedAll().length, 0);
  pick([part("a", "1")]);
  U.unsavedSent("o1", "pick", [part("a", "1")]);
  assert.equal(U.unsavedAll().length, 0);
});
test("a part picked while the one before was being saved isn't lost", () => {
  pick([part("a", "1")]);
  pick([part("a", "1"), part("b", "2")]);
  U.unsavedSent("o1", "pick", [part("a", "1")]);
  const r = U.unsavedFor("o1", "pick");
  assert.equal(r.list.length, 2);
  assert.ok(U.canSend(r, [part("a", "1")]));
  assert.ok(!U.canSend(r, []), "and someone emptying the tray since is noticed");
});
test("build steps work the same way and don't mix with picking", () => {
  U.keepUnsaved({ id: "o1", number: "500", kind: "make", list: ["s1", "s2"], base: ["s1"] });
  assert.equal(U.unsavedFor("o1", "pick"), null);
  assert.ok(U.canSend(U.unsavedFor("o1", "make"), ["s1"]));
  U.dropUnsaved("o1");
  assert.equal(U.unsavedAll().length, 0);
});
