// Checks on a serial number before a label is printed with it. No screen or internet needed.

/** A shop barcode (EAN / UPC: 8, 12, 13 or 14 digits with a correct check digit). It's the
 *  same on every box of a product, so it can't be a serial number. About 1 in 10 real
 *  numbers of these lengths also pass, so always let the person say it is the serial. */
export function looksLikeProductBarcode(code) {
  const c = String(code || "").trim();
  if (!/^(\d{8}|\d{12,14})$/.test(c)) return false;
  const sum = [...c].reverse().reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0;
}

const same = (a, b) => String(a || "").trim().toUpperCase() === String(b || "").trim().toUpperCase();
/** What's wrong with putting this unit on a label for this order, or null if nothing is.
 *  product: the stock item whose barcode this is, if any. unit: Payaz Stock's record, null if
 *  it was never booked in, undefined if it couldn't be checked. stop: can't be right at all. */
export function serialProblem({ serial, name, order, product, unit, statusText = "" }) {
  if (product) return { stop: true, text: `${serial} is the product barcode of ${product.name}, the same on every box. Scan the barcode marked S/N or Serial.` };
  if (unit === undefined) return null;
  if (unit === null) return looksLikeProductBarcode(serial) ? { text: `${name} ${serial} looks like a product barcode, not a serial number. Look for the barcode marked S/N or Serial.` } : null;
  const what = `${unit.item_name || name} ${serial}`;
  if (unit.status === "dispatched") return same(unit.order_number, order) && order ? null : { text: `${what} was already sent on order ${unit.order_number || "?"}.` };
  if (unit.status !== "in_stock") return { text: `${what} is recorded as ${statusText || unit.status} in Payaz Stock.` };
  return null;
}
