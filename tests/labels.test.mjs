// Barcodes, what's sent to the printer, and the Log. No printer or tablet needed.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const saved = new Map();
globalThis.window = {};
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) } });
const { code128Values, code128Modules } = await import("../js/labels.js");
const P = await import("../js/printer.js");
const L = await import("../js/log.js");
beforeEach(() => saved.clear());

// Reads a barcode back the way a scanner does (Code 128, sets B and C)
function scan(vals) {
  const check = vals.at(-2), body = vals.slice(0, -2);
  assert.equal(body.reduce((n, v, i) => n + v * (i || 1), 0) % 103, check, "check digit");
  let set = body[0] === 105 ? "C" : "B", out = "";
  for (const v of body.slice(1)) {
    if (set === "B" && v === 99) set = "C";
    else if (set === "C" && v === 100) set = "B";
    else out += set === "C" ? String(v).padStart(2, "0") : String.fromCharCode(v + 32);
  }
  return out;
}

test("every kind of serial number scans back exactly", () => {
  for (const s of ["PZ12345", "INV-1024", "0012345678", "12345", "R52W1234567890A", "7", "00", "ABC/123 x"]) {
    assert.equal(scan(code128Values(s)), s);
    assert.match(code128Modules(s), /^11.*11$/, "starts and ends with a bar");
    assert.equal(code128Modules(s).length, (code128Values(s).length - 1) * 11 + 13, "right width");
  }
  assert.throws(() => code128Values(""), /Nothing to encode/);
  assert.throws(() => code128Values("£5"), /can't go in a barcode/);
});

test("printer messages have the right length and checksum", () => {
  const f = P.commandFrame(P.CMD.START_PRINT, 0x0102, 3);
  assert.equal(f.length, 16);
  assert.deepEqual([...f.slice(12)], [2, 1, 3, 0]);
  assert.equal(f[8] | (f[9] << 8), f.slice(10).reduce((a, b) => a + b, 0));
  const data = Uint8Array.from({ length: 1201 }, (_, i) => i & 0xff);
  const frames = P.dataFrames(data);
  assert.deepEqual(frames.map((x) => [x.length, x[10], x[11]]), [[512, 0, 3], [512, 1, 3], [512, 2, 3]]);
  assert.deepEqual(frames.flatMap((x) => [...x.slice(12)]).slice(0, 1201), [...data], "nothing lost");
});

test("the whole label reaches the printer, in order", () => {
  const width = 384, height = 200, data = new Uint8Array(width * height);
  data[0] = 1; data[width * height - 1] = 1;
  const { bytes, bytesPerColumn, columns } = P.packForHead({ width, height, data });
  assert.deepEqual([bytesPerColumn, columns], [48, 200]);
  assert.equal(bytes.reduce((n, b) => n + b.toString(2).replaceAll("0", "").length, 0), 2, "both dots kept");
  const bufs = P.buildBuffers({ width, height, data }, { density: 4, paperType: 1, printEnd: true });
  assert.equal(bufs.reduce((n, b) => n + (b[4] | (b[5] << 8)), 0), 200);
  assert.deepEqual([bufs[0][2] & 2, bufs.at(-1)[2] & 12], [2, 12], "first and last pages marked");
});

test("printer problems are reported in plain words", () => {
  const status = (at, bit) => { const f = new Uint8Array(24); f[14 + at] = bit; return P.parseStatus(f); };
  assert.equal(P.parseStatus(new Uint8Array(24)).error, null);
  assert.equal(status(0, 0x04).error, "Out of labels");
  assert.equal(status(2, 0x08).error, "The label cover is open");
  assert.equal(status(0, 0x40).lowBattery, true);
});

test("warranty is 12 months, even from 29 February", () => {
  const w = (y, m, d) => { const x = L.warrantyDate(new Date(y, m - 1, d, 12).toISOString()); return [x.getFullYear(), x.getMonth() + 1, x.getDate()]; };
  assert.deepEqual(w(2026, 12, 30), [2027, 12, 30]);
  assert.deepEqual(w(2028, 2, 29), [2029, 2, 28]);
});

test("the Log keeps labels that haven't been uploaded yet", () => {
  const a = L.addLogEntry({ order: "PZ1" }), b = L.addLogEntry({ order: "PZ2" });
  L.markLogSynced([a.id]);
  const merged = L.mergeRemoteLog([{ id: "x", printed_at: "2026-01-01T00:00:00Z", order: "PZ0" }]);
  assert.deepEqual(merged.map((e) => e.order), ["PZ0", "PZ2"]);
  assert.equal(L.cancelLogEntry(b.id, "Sam").at(-1).cancelledBy, "Sam");
});

test("the spreadsheet keeps leading zeros and long serial numbers", () => {
  const csv = L.toCsv([{ ts: "2026-05-01T12:00:00Z", order: 'PZ"1', sumup: "0123", tablet: "12345678901234567" }]);
  assert.match(csv, /"PZ""1"/); assert.match(csv, /"\t0123"/); assert.match(csv, /"\t12345678901234567"/);
});

test("printing a label again doesn't start the warranty again", () => {
  const e = (id, ts, x) => ({ id, ts, order: "500", sumup: "", tablet: "", ...x });
  const w = L.warrantyStarts([
    e("reprint", "2026-06-01", { sumup: "hsn1" }), e("first", "2026-01-01", { sumup: "HSN1", tablet: "T1" }),
    e("tablet", "2026-07-01", { tablet: "T1" }), e("other", "2026-08-01", { sumup: "HSN2", tablet: "T2" }),
    e("elsewhere", "2026-09-01", { order: "501", sumup: "HSN1" }),
    e("bare1", "2026-02-01", { order: "9" }), e("bare2", "2026-03-01", { order: "9" }),
  ]);
  assert.deepEqual(w, { first: "2026-01-01", reprint: "2026-01-01", tablet: "2026-01-01", other: "2026-08-01", elsewhere: "2026-09-01", bare1: "2026-02-01", bare2: "2026-02-01" });
});
test("a cancelled label doesn't count towards the warranty", () => {
  const w = L.warrantyStarts([{ id: "a", ts: "2026-01-01", order: "5", sumup: "H", cancelled: { at: "2026-01-01" } }, { id: "b", ts: "2026-02-01", order: "5", sumup: "H" }]);
  assert.equal(w.b, "2026-02-01");
});
