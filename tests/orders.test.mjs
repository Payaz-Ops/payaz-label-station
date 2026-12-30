// What to pick for an order. The same cases as Payaz Stock's tests/parts-list.test.ts, because
// js/orders.js is a copy of its code: change both together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planOrder } from "../js/orders.js";

const recipes = {
  10: { parts: [{ item_id: "pole", qty: 1 }, { item_id: "screw", qty: 4 }], steps: ["Fit pole"], options: [{ key: "Colour", value: "White", parts: [{ item_id: "white-base", qty: 1 }], steps: ["Fit white base"] }] },
  20: { nothing_to_pick: true },
  "-5": { link_to: { product_id: 10, options: [{ key: "Colour", value: "White" }] } },
};
const plan = (...lines) => {
  const p = planOrder({ lines }, recipes);
  return { parts: p.parts.map((x) => `${x.qty} ${x.item_id}`), steps: p.steps.map((x) => x.text), missing: p.missing };
};

test("parts are multiplied by the number ordered, options included", () => {
  assert.deepEqual(plan({ id: 1, product_id: 10, name: "Stand", qty: 3, options: [{ key: " colour", value: "WHITE" }] }),
    { parts: ["3 pole", "12 screw", "3 white-base"], steps: ["Fit pole", "Fit white base"], missing: [] });
});
test("a hand-typed item linked to a product uses its parts list", () => {
  assert.deepEqual(plan({ id: 1, product_id: -5, name: "White stand", qty: 1 }).parts, ["1 pole", "4 screw", "1 white-base"]);
});
test("a product with no parts list is reported; one with nothing to pick is not", () => {
  assert.deepEqual(plan({ id: 1, product_id: 99, name: "New thing", qty: 1 }, { id: 2, product_id: 20, name: "Support", qty: 1 }), { parts: [], steps: [], missing: ["New thing"] });
});
