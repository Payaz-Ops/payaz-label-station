// Label drawing for the Payaz Label Station (tablet version).
// Draws each label at the printer's native 203 dpi (8 dots per mm) so barcode
// bars land exactly on printer dots, then turns it into 1-bit dots.

import qrcode from "./qrcode.js"; // QR Code Generator by Kazuhiko Arase (MIT)

export const LABEL_FONT = "PayazLabel"; // Atkinson Hyperlegible Bold (loaded in app.js)

// ---------------------------------------------------------------- Code 128 ---
const PATTERNS = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 " +
  "221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 " +
  "221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 " +
  "212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 " +
  "231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 " +
  "231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
  "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 " +
  "112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 " +
  "214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 " +
  "114131 311141 411131 211412 211214 211232 2331112"
).split(" ");
const START_B = 104, START_C = 105, TO_B = 100, TO_C = 99, STOP = 106;

const isDigit = (c) => c >= "0" && c <= "9";

export function code128Values(text) {
  if (!text) throw new Error("Nothing to encode");
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Character ${ch} can't go in a barcode`);
  }
  const vals = [];
  let cur = null, i = 0;
  const run = (i) => { let n = 0; while (i + n < text.length && isDigit(text[i + n])) n++; return n; };
  while (i < text.length) {
    let r = run(i);
    if (r >= 4 || (cur === null && r === text.length && r % 2 === 0)) {
      if (r % 2) { // odd run: one digit in set B first
        if (cur !== "B") { vals.push(cur === null ? START_B : TO_B); cur = "B"; }
        vals.push(text.charCodeAt(i) - 32); i++; r--;
      }
      if (cur !== "C") { vals.push(cur === null ? START_C : TO_C); cur = "C"; }
      for (let k = 0; k < r / 2; k++) { vals.push(parseInt(text.slice(i, i + 2), 10)); i += 2; }
    } else {
      if (cur !== "B") { vals.push(cur === null ? START_B : TO_B); cur = "B"; }
      vals.push(text.charCodeAt(i) - 32); i++;
    }
  }
  let check = vals[0];
  for (let p = 1; p < vals.length; p++) check += vals[p] * p;
  return [...vals, check % 103, STOP];
}

export function code128Modules(text) {
  let out = "";
  for (const v of code128Values(text)) {
    let bar = true;
    for (const w of PATTERNS[v]) { out += (bar ? "1" : "0").repeat(+w); bar = !bar; }
  }
  return out;
}

// Width of each bar unit in printer dots on the last label drawn (1 = very thin:
// thermal ink spread can close the gaps, so it may not scan).
let lastBarModule = 0;

// Widest whole-dot bar width that fits, with a quiet zone. Draws on ctx (black).
function drawBarcode(ctx, text, x0, y0, x1, y1) {
  const mods = code128Modules(text);
  let quiet = 10;
  const avail = x1 - x0;
  let m = Math.floor(avail / (mods.length + 2 * quiet));
  // A smaller (still scannable) quiet zone if that keeps bars 2 dots wide
  if (m < 2 && Math.floor(avail / (mods.length + 12)) >= 2) { quiet = 6; m = Math.floor(avail / (mods.length + 2 * quiet)); }
  // Still too long for 2-dot bars (e.g. a 17-digit SumUp serial on a 40 mm label): use
  // the label's side margins too, keeping ~0.5 mm from each edge and a 4-unit quiet zone
  if (m < 2) {
    const ext = Math.max(0, x0 - 4);
    if (Math.floor((x1 - x0 + 2 * ext) / (mods.length + 8)) >= 2) {
      x0 -= ext; x1 += ext; quiet = 4;
      m = Math.floor((x1 - x0) / (mods.length + 2 * quiet));
    }
  }
  if (m < 1) { quiet = 4; m = Math.floor((x1 - x0) / (mods.length + 2 * quiet)); }
  if (m < 1) return false;
  lastBarModule = lastBarModule ? Math.min(lastBarModule, m) : m;
  m = Math.min(m, 4);
  const width = mods.length * m;
  const left = x0 + Math.floor((x1 - x0 - width) / 2);
  // Thermal printers spread each black bar a little (dot gain), filling in the
  // thin gaps. Print every bar slightly narrower so it comes out the right width.
  const thin = m >= 2 ? Math.max(1, Math.floor(m / 2)) : 0;
  ctx.fillStyle = "#000";
  for (let i = 0; i < mods.length;) {
    if (mods[i] !== "1") { i++; continue; }
    let j = i;
    while (j < mods.length && mods[j] === "1") j++;
    ctx.fillRect(left + i * m, y0, (j - i) * m - thin, y1 - y0);
    i = j;
  }
  return true;
}

// ------------------------------------------------------------------- Text ---
// A "line" is a list of runs [text, size, spaceAfter] sharing one baseline, so
// mixed sizes (the SumUp number's big last 3 digits) line up neatly.
let mctx = null;
const fontCss = (size) => `${size}px ${LABEL_FONT}`;
function measure(text, size) {
  if (!mctx) mctx = document.createElement("canvas").getContext("2d");
  mctx.font = fontCss(size);
  const m = mctx.measureText(text);
  return { w: m.width, top: -m.actualBoundingBoxAscent, bottom: m.actualBoundingBoxDescent };
}
function lineMetrics(runs) {
  let width = 0, top = 0, bottom = 0;
  runs.forEach(([t, s, gap], i) => {
    const m = measure(t, s);
    width += m.w + (i < runs.length - 1 ? gap : 0);
    top = Math.min(top, m.top);
    bottom = Math.max(bottom, m.bottom);
  });
  return { width, top, bottom };
}
const lineHeight = (runs) => { const m = lineMetrics(runs); return m.bottom - m.top; };
function drawLine(ctx, cx, ytop, runs) {
  const { width, top } = lineMetrics(runs);
  let x = cx - width / 2;
  const base = ytop - top;
  ctx.fillStyle = "#000";
  ctx.textBaseline = "alphabetic";
  for (const [t, s, gap] of runs) {
    ctx.font = fontCss(s);
    ctx.fillText(t, x, base);
    x += measure(t, s).w + gap;
  }
}
function valueRuns(kind, value, size) {
  if (kind === "sumup" && value.length > 3)
    return [[value.slice(0, -3), Math.round(size * 0.62), Math.round(size * 0.1)], [value.slice(-3), size, 0]];
  return [[value, size, 0]];
}
function fitRuns(make, size, maxW, min = 8) {
  for (; size > min; size--) { const r = make(size); if (lineMetrics(r).width <= maxW) return r; }
  return make(min);
}

// ------------------------------------------------------------------ Layout ---
export const TITLES = {
  order: "Payaz Order Number:",
  sumup: "SumUp Card Reader:",
  tablet: "Tablet Serial Number:",
};
const DPMM = 8;

// Lay items out top to bottom, centred. Spare height first widens every gap
// evenly (up to growMax times its size); the rest is split above and below.
function stack(ctx, cx, x0, w, y0, h, items, gaps, growMax = 2.0) {
  const heights = items.map((it) => it[0] === "line" ? lineHeight(it[1]) : it[0] === "bar" || it[0] === "qrrow" ? it[2] : 1);
  let spare = h - heights.reduce((a, b) => a + b, 0) - gaps.reduce((a, b) => a + b, 0);
  let extra = gaps.map(() => 0);
  if (spare > 0 && gaps.length) {
    const total = gaps.reduce((a, b) => a + b, 0);
    const use = Math.min(spare, total * (growMax - 1));
    extra = gaps.map((g) => g / total * use);
    spare -= use;
  }
  let y = y0 + Math.max(0, spare) / 2;
  items.forEach((it, i) => {
    if (it[0] === "line") drawLine(ctx, cx, y, it[1]);
    else if (it[0] === "bar") drawBarcode(ctx, it[1], x0, Math.round(y), x0 + w, Math.round(y + heights[i]));
    else if (it[0] === "qrrow") drawQrRow(ctx, it[1], cx, x0, w, Math.round(y), heights[i]);
    else { ctx.fillStyle = "#000"; for (let xx = Math.round(x0); xx < x0 + w; xx += 4) ctx.fillRect(xx, Math.round(y), 1, 1); }
    y += heights[i];
    if (i < gaps.length) y += gaps[i] + extra[i];
  });
}

function layoutSingle(ctx, kind, value, cx, x0, w, y0, h, unit, date, hd) {
  const gPair = Math.round(unit * 0.03), g = Math.round(unit * 0.05);
  const maxBar = unit * (kind === "order" ? 0.26 : 0.36); // orders: a small barcode
  let scale = 1, title, val, room;
  for (;;) {
    title = fitRuns((s) => [[TITLES[kind], s, 0]], Math.round(unit * 0.095 * scale), w);
    val = fitRuns((s) => valueRuns(kind, value || "-", s), Math.round(unit * 0.2 * scale), w);
    room = h - lineHeight(title) - gPair - lineHeight(val) - hd - 2 * g;
    if (!value || room >= unit * 0.2 || scale <= 0.6) break;
    scale -= 0.05;
  }
  if (value)
    stack(ctx, cx, x0, w, y0, h, [["line", title], ["line", val], ["bar", value, Math.max(0, Math.min(room, maxBar))], ["line", date]], [gPair, g, g]);
  else
    stack(ctx, cx, x0, w, y0, h, [["line", title], ["line", val], ["line", date]], [gPair, g]);
}

function layoutCombined(ctx, sections, values, cx, x0, w, y0, h, unit, date, hd) {
  const n = sections.length;
  const gIn = Math.round(unit * 0.022), gSep = Math.round(unit * 0.03), gDate = Math.round(unit * 0.045);
  const lineFor = (s, size) => [[TITLES[s], Math.round(size * 0.66), Math.round(size * 0.22)], ...valueRuns(s, values[s], size)];
  const per = (h - (n * gIn + (n - 1) * 2 * gSep + gDate + hd + (n - 1))) / n;
  let size = Math.min(Math.round(per * 0.4), Math.round(unit * 0.12));
  while (size > 9 && sections.some((s) => lineMetrics(lineFor(s, size)).width > w)) size--;
  const lines = sections.map((s) => lineFor(s, size));
  const hl = Math.max(...lines.map(lineHeight));
  const bar = Math.max(0, Math.min(per - hl, unit * 0.3));
  const items = [], gaps = [];
  sections.forEach((s, i) => {
    items.push(["line", lines[i]], ["bar", values[s], bar]);
    gaps.push(gIn + hl - lineHeight(lines[i]));
    if (i < n - 1) { items.push(["rule"]); gaps.push(gSep, gSep); }
  });
  items.push(["line", date]);
  gaps.push(gDate);
  stack(ctx, cx, x0, w, y0, h, items, gaps, 1.8);
}

// QR code on the left with the code written large beside it, centred as a group.
function qrMatrix(text) {
  const qr = qrcode(0, "M");
  // Capitals, digits and - . / : etc. fit in QR's compact text mode: fewer, bigger squares.
  qr.addData(text, /^[0-9A-Z $%*+\-./:]+$/.test(text) ? "Alphanumeric" : "Byte");
  qr.make();
  return qr;
}
function drawQrRow(ctx, text, cx, x0, w, y, h) {
  const qr = qrMatrix(text), n = qr.getModuleCount(), quiet = 2;
  const mp = Math.max(1, Math.floor(h / (n + 2 * quiet))); // whole dots per QR square
  const size = mp * (n + 2 * quiet);
  const gap = Math.round(size * 0.08);
  const run = fitRuns((s) => [[text, s, 0]], Math.round(h * 0.32), w - size - gap);
  const tw = lineMetrics(run).width;
  const gx = Math.round(cx - (size + gap + tw) / 2);
  const qy = y + Math.floor((h - size) / 2);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) {
        // Trim a dot off edges that touch a white square, so heat spread doesn't fill
        // the white in (solid dark areas stay solid).
        const t = mp >= 3 ? 1 : 0;
        const w = mp - (c + 1 < n && qr.isDark(r, c + 1) ? 0 : t);
        const hh = mp - (r + 1 < n && qr.isDark(r + 1, c) ? 0 : t);
        ctx.fillRect(gx + (c + quiet) * mp, qy + (r + quiet) * mp, w, hh);
      }
  drawLine(ctx, gx + size + gap + tw / 2, y + (h - lineHeight(run)) / 2, run);
}

// Stock label: name (big) at the top, then the location, then the stock code and its
// barcode (or a QR code with the code beside it).
function layoutStock(ctx, values, cx, x0, w, y0, h, unit, codeStyle = "barcode") {
  const name = (values.name || "").trim() || "Item name";
  const location = (values.location || "").trim();
  const code = (values.code || "").trim();
  const g = Math.round(unit * 0.045), gIn = Math.round(unit * 0.025);
  // Name: one line if it stays big enough, otherwise split onto two lines
  let nameLines = [fitRuns((s) => [[name, s, 0]], Math.round(unit * 0.15), w)];
  if (nameLines[0][0][1] < unit * 0.1 && name.includes(" ")) {
    const words = name.split(/\s+/);
    let best = 1, bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const d = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
      if (d < bestDiff) { bestDiff = d; best = i; }
    }
    const parts = [words.slice(0, best).join(" "), words.slice(best).join(" ")];
    const size = Math.min(...parts.map((p) => fitRuns((s) => [[p, s, 0]], Math.round(unit * 0.13), w)[0][1]));
    nameLines = parts.map((p) => [[p, size, 0]]);
  }
  const items = [], gaps = [];
  nameLines.forEach((l, i) => { items.push(["line", l]); gaps.push(i < nameLines.length - 1 ? Math.round(unit * 0.02) : g); });
  if (location) {
    const tag = values.locLabel === undefined ? "Location:" : values.locLabel; // unit tags have no "Location:"
    items.push(["line", fitRuns((s) => [...(tag ? [[tag, Math.round(s * 0.75), Math.round(s * 0.25)]] : []), [location, s, 0]], Math.round(unit * 0.085), w)]);
    gaps.push(g);
  }
  if (code && codeStyle === "qr") {
    const used = items.reduce((a, it) => a + lineHeight(it[1]), 0) + gaps.reduce((a, b) => a + b, 0);
    items.push(["qrrow", code, Math.max(0, Math.min(h - used, unit * 0.55))]);
  } else if (code) {
    const codeLine = fitRuns((s) => [[code, s, 0]], Math.round(unit * 0.1), w);
    const used = items.reduce((a, it) => a + lineHeight(it[1]), 0) + gaps.reduce((a, b) => a + b, 0) + lineHeight(codeLine) + gIn;
    items.push(["line", codeLine]); gaps.push(gIn);
    items.push(["bar", code, Math.max(0, Math.min(h - used, unit * 0.3))]);
  } else {
    gaps.pop();
  }
  stack(ctx, cx, x0, w, y0, h, items, gaps);
}

// Custom label: the typed name / text / number large (wrapped onto up to 3 lines),
// then the product's serial number with its barcode, then the date.
function layoutCustom(ctx, values, cx, x0, w, y0, h, unit, date, hd) {
  const text = String(values.text || "").trim(), serial = String(values.serial || "").trim();
  const g = Math.round(unit * 0.05), gIn = Math.round(unit * 0.025);
  const items = [], gaps = [];
  let serialLine = null, minBar = 0;
  if (serial) {
    serialLine = fitRuns((s) => [["Serial:", Math.round(s * 0.7), Math.round(s * 0.3)], [serial, s, 0]], Math.round(unit * 0.1), w);
    minBar = unit * 0.2;
  }
  if (text) {
    const budget = h - hd - g - (serial ? lineHeight(serialLine) + gIn + minBar + g : 0);
    const words = text.split(/\s+/);
    const wrap = (size) => {
      const lines = []; let cur = "";
      for (const wd of words) {
        const t = cur ? cur + " " + wd : wd;
        if (cur && measure(t, size).w > w) { lines.push(cur); cur = wd; } else cur = t;
      }
      lines.push(cur);
      return lines;
    };
    let size = Math.round(unit * (serial ? 0.22 : 0.32)), lines;
    for (; size > 10; size--) {
      lines = wrap(size);
      const lh = Math.round(size * 0.18);
      if (lines.length <= 3 && lines.every((l) => measure(l, size).w <= w) && lines.reduce((a, l) => a + lineHeight([[l, size, 0]]), 0) + lh * (lines.length - 1) <= budget) break;
    }
    lines = lines || wrap(size);
    lines.forEach((l, i) => { items.push(["line", fitRuns((s) => [[l, s, 0]], size, w)]); gaps.push(i < lines.length - 1 ? Math.round(size * 0.18) : g); });
  }
  if (serial) {
    const used = items.reduce((a, it) => a + lineHeight(it[1]), 0) + gaps.reduce((a, b) => a + b, 0) + lineHeight(serialLine) + gIn + g + hd;
    items.push(["line", serialLine]); gaps.push(gIn);
    items.push(["bar", serial, Math.max(0, Math.min(h - used, unit * 0.3))]); gaps.push(g);
  }
  if (!items.length) { items.push(["line", [["Custom label", Math.round(unit * 0.15), 0]]]); gaps.push(g); }
  items.push(["line", date]);
  stack(ctx, cx, x0, w, y0, h, items, gaps);
}

export function formatDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/**
 * Draw a label. kind: "order" | "sumup" | "tablet" | "all".
 * Returns { canvas, bitmap } - canvas is the 1-bit preview, bitmap is
 * { width, height, data } with 1 = black dot, ready for the printer.
 */
// Damage-box label (Payaz Stock): "DAMAGE BOX", the record's code and its barcode,
// the item, the serial number (if any), and who logged it and when.
function layoutDamage(ctx, values, cx, x0, w, y0, h, unit, when) {
  const code = (values.code || "").trim() || "DMG000000";
  const items = [], gaps = [];
  const g = Math.round(unit * 0.03);
  items.push(["line", fitRuns((s) => [["DAMAGE BOX", s, 0]], Math.round(unit * 0.075), w)]); gaps.push(Math.round(unit * 0.015));
  const codeLine = fitRuns((s) => [[code, s, 0]], Math.round(unit * 0.14), w);
  const name = fitRuns((s) => [[(values.item || "").trim() || "-", s, 0]], Math.round(unit * 0.075), w, 9);
  const serial = (values.serial || "").trim();
  const serialLine = serial ? fitRuns((s) => [["SN:", Math.round(s * 0.8), Math.round(s * 0.25)], [serial, s, 0]], Math.round(unit * 0.075), w, 9) : null;
  const byLine = fitRuns((s) => [["By:", Math.round(s * 0.8), Math.round(s * 0.25)], [`${(values.by || "").trim() || "-"} · ${formatDate(when)}`, s, 0]], Math.round(unit * 0.065), w, 9);
  const fixed = [items[0][1], codeLine, name, serialLine, byLine].filter(Boolean).reduce((a, l) => a + lineHeight(l), 0);
  const gapTotal = gaps[0] + g * (serialLine ? 4 : 3);
  items.push(["line", codeLine]); gaps.push(g);
  items.push(["bar", code, Math.max(0, Math.min(h - fixed - gapTotal, unit * 0.26))]); gaps.push(g);
  items.push(["line", name]);
  if (serialLine) { gaps.push(g); items.push(["line", serialLine]); }
  gaps.push(g); items.push(["line", byLine]);
  stack(ctx, cx, x0, w, y0, h, items, gaps, 1.4);
}

// Parts checklist (50 x 80 mm, upright), like the sheets stuck on product boxes: product name,
// "PARTS CHECKLIST" with colour boxes (the chosen colour ticked), then a tick box per part.
function drawBox(ctx, x, y, size, ticked) {
  ctx.lineWidth = Math.max(2, Math.round(size * 0.1));
  ctx.strokeRect(x, y, size, size);
  if (!ticked) return;
  ctx.lineWidth = Math.max(3, Math.round(size * 0.16));
  ctx.beginPath(); ctx.moveTo(x + size * 0.2, y + size * 0.52); ctx.lineTo(x + size * 0.42, y + size * 0.76); ctx.lineTo(x + size * 0.82, y + size * 0.22); ctx.stroke();
}
function fitText(ctx, text, size, maxW) {
  let s = size;
  for (; s > 8; s--) { ctx.font = fontCss(s); if (ctx.measureText(text).width <= maxW) break; }
  return s;
}
function layoutChecklist(ctx, values, W, H) {
  const title = (values.title || "Product").trim().toUpperCase();
  const parts = (values.parts || []).filter(Boolean);
  const colours = values.colours || [];
  const picks = values.picks || {};
  ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round"; ctx.lineCap = "round";
  const m = Math.round(W * 0.03), r = Math.round(W * 0.04);
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.roundRect(m, m, W - 2 * m, H - 2 * m, r); ctx.stroke();
  const x0 = m + Math.round(W * 0.06), x1 = W - m - Math.round(W * 0.06), w = x1 - x0;
  let y = m + Math.round(H * 0.035);
  // Product name
  let ts = fitText(ctx, title, Math.round(W * 0.15), w);
  ctx.font = fontCss(ts); y += Math.round(ts * 0.95); ctx.fillText(title, x0, y);
  // PARTS CHECKLIST + colour boxes
  y += Math.round(H * 0.045);
  const ls = Math.round(W * 0.05), bs = Math.round(ls * 1.05);
  ctx.font = fontCss(ls);
  const cw = colours.map((c) => bs + 6 + ctx.measureText(c).width);
  const colW = cw.reduce((a, b) => a + b, 0) + Math.max(0, colours.length - 1) * 12;
  const lblS = fitText(ctx, "PARTS CHECKLIST", ls, Math.max(40, w - colW - 14));
  ctx.font = fontCss(lblS); ctx.fillText("PARTS CHECKLIST", x0, y);
  ctx.font = fontCss(ls);
  let cx = x1 - colW;
  colours.forEach((c, i) => { drawBox(ctx, cx, y - bs + 2, bs, values.colour === c); ctx.fillText(c, cx + bs + 6, y); cx += cw[i] + 12; });
  // Rule
  y += Math.round(H * 0.03);
  ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  // Parts, spread over the space left above the footer
  const fs = Math.round(W * 0.036), footY = H - m - Math.round(H * 0.035);
  const top = y + Math.round(H * 0.025), avail = footY - fs - Math.round(H * 0.02) - top;
  // A part with choices takes two lines: its name, then a box for each choice underneath
  const lines = parts.reduce((a, t) => a + (typeof t === "string" ? 1 : 2), 0);
  const n = Math.max(1, lines), row = Math.min(Math.round(H * 0.095), avail / n);
  const ps = Math.max(10, Math.min(Math.round(W * 0.08), Math.round(row * 0.62))), pb = Math.round(ps * 0.95);
  let li = 0;
  parts.forEach((t) => {
    const ry = top + row * li + (row - pb) / 2;
    // A part to tick has a box; a part with choices has a dash (its choices are ticked instead)
    if (typeof t === "string") drawBox(ctx, x0, ry, pb, false);
    else ctx.fillRect(x0 + Math.round(pb * 0.2), ry + Math.round(pb * 0.45), Math.round(pb * 0.6), Math.max(3, Math.round(pb * 0.12)));
    const label = typeof t === "string" ? t : `${t.name}:`;
    const s1 = fitText(ctx, label, ps, w - pb - 14);
    ctx.font = fontCss(s1); ctx.fillText(label, x0 + pb + 14, ry + pb * 0.82);
    li++;
    if (typeof t === "string") return;
    const ch = t.choices || [], ix = x0 + pb + 14, room = x1 - ix;
    let cs = Math.round(ps * 0.9), cb, widths, gap;
    for (; cs > 9; cs--) {
      ctx.font = fontCss(cs); cb = Math.round(cs * 0.85); gap = Math.round(cs * 0.7);
      widths = ch.map((c) => cb + Math.round(cs * 0.3) + ctx.measureText(c).width);
      if (widths.reduce((a2, b2) => a2 + b2, 0) + gap * Math.max(0, ch.length - 1) <= room) break;
    }
    ctx.font = fontCss(cs);
    const base = top + row * li + (row - pb) / 2 + pb * 0.82;
    let cx2 = ix;
    ch.forEach((c, j) => {
      drawBox(ctx, cx2, base - cb + Math.round(cs * 0.05), cb, picks[t.name] === c);
      ctx.fillText(c, cx2 + cb + Math.round(cs * 0.3), base);
      cx2 += widths[j] + gap;
    });
    li++;
  });
  // Footer
  const fts = fitText(ctx, "Tick each part as you place it in the box.", fs, w);
  ctx.font = fontCss(fts); ctx.fillText("Tick each part as you place it in the box.", x0, footY);
}

// landscape: draw the label sideways (heightMm wide, widthMm tall), e.g. a stock
// label across a 50 x 80 mm label, then turn it a quarter turn for the printer:
// "right" (or true) turns it clockwise, "left" anticlockwise.
export function renderLabel(kind, values, { widthMm = 40, heightMm = 30, rotate = false, when, stockCode = "barcode", landscape = false } = {}) {
  const W = Math.round((landscape ? heightMm : widthMm) * DPMM), H = Math.round((landscape ? widthMm : heightMm) * DPMM);
  lastBarModule = 0;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  const pad = Math.round(1.5 * DPMM);
  const x0 = pad, y0 = pad, w = W - 2 * pad, h = H - 2 * pad, cx = W / 2;
  const unit = Math.min(H, W * 0.75);
  const date = [[formatDate(when), Math.max(11, Math.round(unit * 0.07)), 0]];
  const hd = lineHeight(date);
  if (kind === "checklist") {
    layoutChecklist(ctx, values, W, H);
  } else if (kind === "returned") {
    // Returned unit: RETURNED, the reason and date, and the serial with its barcode
    layoutStock(ctx, { name: "RETURNED", location: `${values.reason || ""}${values.reason ? " \u00b7 " : ""}${formatDate(when)}`, locLabel: "", code: values.serial || "" }, cx, x0, w, y0, h, unit, "barcode");
  } else if (kind === "custom") {
    layoutCustom(ctx, values, cx, x0, w, y0, h, unit, date, hd);
  } else if (kind === "damage") {
    layoutDamage(ctx, values, cx, x0, w, y0, h, unit, when);
  } else if (kind === "stock") {
    layoutStock(ctx, values, cx, x0, w, y0, h, unit, stockCode);
  } else if (kind === "unit") {
    // Unit tag for a multi-unit order: order number, "Unit 2 of 4 · Reader …48433", and a barcode
    // (UNIT-<order>-<n>) scanned later to print that unit's Order Label
    layoutStock(ctx, { name: values.order, location: `Unit ${values.n} of ${values.total}${values.reader ? ` \u00b7 Reader \u2026${String(values.reader).slice(-5)}` : ""}`, locLabel: "", code: values.code }, cx, x0, w, y0, h, unit, "barcode");
  } else if (kind === "all") {
    const sections = ["order", "sumup", "tablet"].filter((s) => values[s]);
    layoutCombined(ctx, sections.length ? sections : ["order"], values, cx, x0, w, y0, h, unit, date, hd);
  } else {
    layoutSingle(ctx, kind, values[kind] || "", cx, x0, w, y0, h, unit, date, hd);
  }

  // Turn into crisp 1-bit dots (what the printer will print)
  const img = ctx.getImageData(0, 0, W, H);
  const data = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const g = img.data[i * 4] * 0.3 + img.data[i * 4 + 1] * 0.59 + img.data[i * 4 + 2] * 0.11;
    data[i] = g < 140 ? 1 : 0;
  }
  // The preview shows the label as drawn
  for (let i = 0; i < W * H; i++) {
    const v = data[i] ? 0 : 255;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // The printer gets it the way the label comes out (across the print head)
  let out = data, outW = W, outH = H;
  if (landscape) {
    outW = H; outH = W; out = new Uint8Array(W * H);
    if (landscape === "left") {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[(W - 1 - x) * outW + y] = data[y * W + x];
    } else {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[x * outW + (H - 1 - y)] = data[y * W + x];
    }
  }
  if (rotate) out.reverse();
  // thinBars: a barcode had to be drawn with 1-dot bars, which may smudge together
  return { canvas, bitmap: { width: outW, height: outH, data: out }, thinBars: lastBarModule === 1 };
}
