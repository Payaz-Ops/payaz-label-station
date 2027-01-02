// Serial numbers: product barcodes, and units that can't be going out on this order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeProductBarcode as shop, serialProblem } from "../js/serials.js";

test("shop barcodes are spotted, ordinary serial numbers aren't", () => {
  for (const c of ["5012345678900", "4006381333931", "036000291452", "96385074", "10012345678902"]) assert.ok(shop(c), c);
  for (const c of ["4006381333932", "HA1B2C3D", "R52W1234567", "200300400500600", "1234567", "", null]) assert.ok(!shop(c), String(c));
});
const check = (x) => serialProblem({ serial: "ABC123", name: "Tablet", order: "500", product: null, unit: { status: "in_stock", item_name: "Tab A9" }, ...x });
test("a unit in stock, or not checkable, is fine", () => {
  assert.equal(check({}), null);
  assert.equal(check({ unit: undefined }), null, "no internet: the label can still print");
  assert.equal(check({ unit: null }), null, "not booked in yet: the app offers to book it in");
});
test("a product's own barcode is refused", () => {
  assert.equal(check({ product: { name: "SumUp Solo" } }).stop, true);
});
test("an unknown shop barcode, a sent unit and a damaged one warn first", () => {
  assert.match(check({ serial: "4006381333931", unit: null }).text, /product barcode/);
  assert.match(check({ unit: { status: "dispatched", order_number: "499", item_name: "Tab A9" } }).text, /already sent on order 499/);
  assert.match(check({ unit: { status: "damaged" }, statusText: "damaged" }).text, /recorded as damaged/);
});
test("printing a second label for the order it was sent on is fine", () => {
  assert.equal(check({ order: "rr500", unit: { status: "dispatched", order_number: "RR500" } }), null);
  assert.ok(check({ order: "", unit: { status: "dispatched", order_number: "" } }));
});
