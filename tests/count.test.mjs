// Counting stock by scanning: what a count starts at, what gets saved, and that quick scans aren't lost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanQueue, startCount, saveAction } from "../js/count.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("an item found on screen isn't counted; a scanned one counts 1", () => {
  assert.deepEqual(startCount({ scanned: false }), { count: 0, counted: false });
  assert.deepEqual(startCount({ scanned: true }), { count: 1, counted: true });
});
test("leaving an item nobody counted saves nothing, in every mode", () => {
  for (const mode of ["take", "add", "remove"]) {
    assert.equal(saveAction({ mode, ...startCount({ scanned: false }), moved: false }), "nothing");
    assert.equal(saveAction({ mode, ...startCount({ scanned: false }), moved: true }), "move");
  }
});
test("a real count is always sent, including 0 in a stock take", () => {
  assert.equal(saveAction({ mode: "take", count: 0, counted: true, moved: false }), "count");
  assert.equal(saveAction({ mode: "take", count: 42, counted: true, moved: false }), "count");
  assert.equal(saveAction({ mode: "add", count: 0, counted: true, moved: false }), "nothing");
});
test("scanning an item again while its count is saving carries the count on", () => {
  assert.equal(startCount({ scanned: true, mode: "take", resumeAt: 12 }).count, 13);
  assert.equal(startCount({ scanned: true, mode: "add", resumeAt: 12 }).count, 1);
});
test("scans that arrive during a slow save are all counted, in order", async () => {
  const got = [];
  const q = scanQueue(async (c) => { await wait(c === "A" ? 30 : 1); got.push(c); return true; });
  q.push("A"); q.push("B"); q.push("B"); await q.push("B");
  assert.deepEqual(got, ["A", "B", "B", "B"]);
  await q.push("C");
  assert.equal(got.length, 5);
});
test("if a scan can't be counted, the ones behind it are dropped and reported, then scanning works again", async () => {
  const got = []; let dropped = 0, fail = true;
  const q = scanQueue(async (c) => { await wait(2); if (fail) return false; got.push(c); }, (n) => { dropped += n; });
  q.push("A"); q.push("B"); await q.push("C");
  assert.equal(dropped, 3); assert.deepEqual(got, []);
  fail = false; await q.push("D");
  assert.deepEqual(got, ["D"]);
});
