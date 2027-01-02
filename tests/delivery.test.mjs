// Counting deliveries in against a supplier order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cantArrive, countIn, isLate, notCounted, toCome } from "../js/delivery.js";

const order = (o = {}) => ({ number: "PO-1001", status: "ordered", due: "2027-01-14", lines: [{ item_id: "pole", qty: 20, received: 0 }, { item_id: "reader", qty: 2, received: 0 }], ...o });

test("an order finishes once everything on it has arrived, and an undo opens it again", () => {
  const part = countIn(order(), [{ item_id: "pole", qty: 20 }], "now");
  assert.deepEqual([part.status, part.lines.map(toCome), part.received_at], ["ordered", [0, 2], undefined]);
  const done = countIn({ ...order(), ...part }, [{ item_id: "reader", qty: 2 }], "later");
  assert.deepEqual([done.status, done.received_at], ["received", "later"]);
  const undone = countIn({ ...order(), ...done }, [{ item_id: "reader", qty: -1 }], "after");
  assert.deepEqual([undone.status, toCome(undone.lines[1])], ["ordered", 1]);
});
test("extra units count, and an order closed early stays closed", () => {
  assert.equal(countIn(order(), [{ item_id: "pole", qty: 25 }], "now").lines[0].received, 25);
  assert.equal(countIn(order({ status: "received", closed_short: { at: "x" } }), [{ item_id: "pole", qty: 1 }], "now").status, "received");
});
test("says why something can't be counted in", () => {
  assert.equal(cantArrive(order(), "pole", "Pole"), "");
  assert.match(cantArrive(order(), "screw", "Screw"), /Screw isn't on PO-1001/);
  assert.match(cantArrive(order({ status: "cancelled" }), "pole", "Pole"), /cancelled/);
});
test("late only after the day it was due", () => {
  assert.equal(isLate(order(), "2027-01-14"), false);
  assert.equal(isLate(order(), "2027-01-15"), true);
  assert.equal(isLate(order({ due: "" }), "2027-01-15"), false);
});
test("a count changed after a try that did save: only the difference is left", () => {
  const saved = order({ receipts: [{ id: "r1", lines: [{ item_id: "pole", qty: 5 }] }] });
  assert.deepEqual(notCounted(saved, "r1", [{ item_id: "pole", qty: 5 }]), {});
  assert.deepEqual(notCounted(saved, "r1", [{ item_id: "pole", qty: 7 }, { item_id: "reader", qty: 1 }]), { pole: 2, reader: 1 });
  assert.deepEqual(notCounted(saved, "r1", [{ item_id: "pole", qty: 4 }]), { pole: -1 });
});
