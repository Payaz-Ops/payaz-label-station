import { renderLabel, LABEL_FONT } from "./labels.js";
import { Printer, bluetoothSupported, isNativeApp } from "./printer.js";
import { loadLog, addLogEntry, deleteLogEntry, cancelLogEntry, markLogSynced, mergeRemoteLog, logRow, warrantyStarts, exportCsv } from "./log.js";
import { APP_VERSION } from "./version.js";
import { planOrder } from "./orders.js";
import { scanQueue, startCount, saveAction } from "./count.js";
import { unsavedAll, unsavedFor, keepUnsaved, unsavedSent, dropUnsaved, canSend } from "./unsaved.js";
import { toCome, isLate, notCounted } from "./delivery.js";
import { looksLikeProductBarcode, serialProblem } from "./serials.js";
import { stock as realStock, friendlyError as realFriendly, DAMAGE_REASONS, offSite, onSite, OFF_SITE_REASONS, DUE_REASONS, dueText, isOverdue, bringBackItems } from "./stock.js";
// (automated tests can swap in a pretend stock app)
const S = window.__STOCK_MOCK__ || realStock;
const friendlyError = (window.__STOCK_MOCK__ && window.__STOCK_MOCK__.friendlyError) || realFriendly;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const printer = new Printer();

// The two label screens. Box types: "pad" = number keypad (with PZ on the end, and RR at the start for RR123456),
// "scan" = barcode scanner/camera (or type it), "text" = on-screen keyboard.
const MODES = {
  order: {
    title: "Order Label", logged: true,
    fields: [
      { k: "order", label: "Payaz Order Number:", ph: "Type the number", type: "pad" },
      { k: "sumup", label: "SumUp Card Reader:", ph: "Scan the reader", type: "scan" },
      { k: "tablet", label: "Tablet Serial Number:", ph: "Scan the tablet", type: "scan" },
    ],
  },
  stock: {
    title: "Stock Label", logged: false,
    fields: [
      { k: "name", label: "Name:", ph: "Tap here, then type the name", type: "text" },
      { k: "location", label: "Location:", ph: "Tap here, then type the location", type: "text" },
      { k: "code", label: "Stock Code:", ph: "Scan or type the code", type: "scan" },
    ],
  },
  // Any name / text / number, plus (optional) a product's serial number: printing takes it off stock
  custom: {
    title: "Custom Label", logged: false,
    fields: [
      { k: "text", label: "Name / Text / Number:", ph: "Tap here, then type", type: "text" },
      { k: "serial", label: "Product Serial Number (optional):", ph: "Scan the product", type: "scan" },
    ],
  },
};
const vals = { order: "", sumup: "", tablet: "", name: "", location: "", code: "", text: "", serial: "" };
let mode = "order", active = null, copies = 1, typing = false, caseMode = "Abc";
const fields = () => MODES[mode].fields;
const fieldOf = (k) => fields().find((f) => f.k === k);

// Number boxes: select what's in them when tapped, so typing replaces the 0
document.addEventListener("focusin", (e) => {
  const el = e.target;
  if (!el || el.tagName !== "INPUT" || el.type !== "number") return;
  el.addEventListener("mouseup", (ev) => ev.preventDefault(), { once: true });
  setTimeout(() => { try { if (document.activeElement === el) el.select(); } catch (err) {} }, 0);
});

/* ---------- settings (saved on this tablet) ---------- */
// stockOrient: how stock labels sit on the label: "upright", or landscape turned "right" / "left"
// lockMins: signed out (back to "Who's using the tablet?") after this many minutes untouched; 60 by default
const DEFAULTS = { widthMm: 40, heightMm: 30, density: 4, rotate: false, stockCode: "barcode", stockOrient: "upright", lockMins: 60, prodSize: 2 };
let settings = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem("payaz-settings") || "{}");
  // Older versions saved stockLandscape on/off instead of stockOrient
  if (saved.stockOrient === undefined && saved.stockLandscape !== undefined) saved.stockOrient = saved.stockLandscape ? "right" : "upright";
  delete saved.stockLandscape;
  Object.assign(settings, saved);
} catch (e) {}
if (!["upright", "right", "left"].includes(settings.stockOrient)) settings.stockOrient = "upright";
// Signed-in time raised to 60 minutes (Colin, 30 Nov 2026): move every tablet over once
if (!settings.lock60) { settings.lockMins = 60; settings.lock60 = true; try { localStorage.setItem("payaz-settings", JSON.stringify(settings)); } catch (e) {} }
if (![5, 15, 30, 60].includes(settings.lockMins)) settings.lockMins = 60;
if (![1, 2, 3, 4].includes(settings.prodSize)) settings.prodSize = 2; // Production tile size: 1 smallest .. 4 biggest
function saveSettings(change) {
  Object.assign(settings, change);
  settings.widthMm = Math.max(20, Math.min(50, +settings.widthMm));
  settings.heightMm = Math.max(15, Math.min(100, +settings.heightMm));
  settings.density = Math.max(1, Math.min(9, +settings.density));
  try { localStorage.setItem("payaz-settings", JSON.stringify(settings)); } catch (e) {}
  drawSettings();
}

/* ---------- navigation ---------- */
function show(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("on", s.id === id));
  const locked = id === "who";
  $("#backBtn").style.display = id === "home" || locked ? "none" : "";
  $("#setBtn").style.display = id === "home" ? "" : "none";
  $("#pill").style.display = id === "home" ? "" : "none";
  $("#whoBtn").style.display = S.person && !locked && id !== "addme" ? "" : "none";
  if (S.person) $("#whoName").textContent = S.person.name.split(" ")[0];
  if (id === "home") drawAlerts(); else $("#alertBtn").style.display = "none";
  if (typeof update !== "undefined") $("#updateBtn").style.display = id === "home" && updateReady() ? "" : "none";
}
function home() {
  Object.keys(vals).forEach((k) => (vals[k] = ""));
  copies = 1;
  $("#hdrTitle").textContent = "Label Station";
  // Anything that doesn't reach Payaz Stock is kept on this tablet and sent later
  if (pk.order) { const o = pk.order; pk.order = null; savePickNow({ pause: true }, o).catch(() => {}).then(drawQueue); }
  if (mk.order) { const o = mk.order; mk.order = null; saveMakeNow({ pause: true }, o).catch(() => {}).then(drawQueue); }
  show("home");
  refreshAlerts();
  refreshOrderCounts();
}
/* ---------- alerts on the home screen: stock to bring back on site, and overdue units ---------- */
/** Make sure the stock list is loaded, and not older than this. If it can't be brought up to
 *  date, the one already here is kept. */
let stockStale = false; // the stock list on screen couldn't be brought up to date
async function freshStock(ms = 120000) {
  try {
    const changed = S.items.length ? await S.refreshIfOld(ms) : (await S.refresh(), true);
    stockStale = false;
    return changed;
  } catch (e) { stockStale = true; if (!S.items.length) throw e; return false; }
}
/** What a scanned code is: { item, unit }, null if Payaz Stock has nothing with it, or
 *  undefined if that couldn't be checked (and says so). */
async function findCode(code) {
  if (!S.items.length) {
    try { await freshStock(); } catch (e) { overlay("The stock list hasn't loaded", `${friendlyError(e)} Then scan it again.`, true); return undefined; }
  }
  try { return await S.findItemOrSerial(code); }
  catch (e) { overlay(`Couldn't check ${code}`, `${friendlyError(e)} Then scan it again.`, true); return undefined; }
}
let alerts = { bring: [], overdue: [], lost: [], lostDays: 3 }, alertsBusy = false;
const lostCount = () => alerts.lost.reduce((n, o) => n + o.missing.reduce((a, m) => a + m.qty, 0), 0);
async function refreshAlerts() {
  if (!S.person || alertsBusy) return drawAlerts();
  alertsBusy = true;
  try {
    await freshStock(300000);
    const [units, lost] = await Promise.all([S.offSiteUnits().catch(() => null), S.unaccounted().catch(() => null)]);
    alerts = { ...alerts, bring: bringBackItems(S.items), ...(units ? { overdue: units.filter((u) => isOverdue(u)) } : {}) };
    if (lost) { alerts.lost = lost.orders || []; alerts.lostDays = lost.days || 3; }
  } catch (e) {} finally { alertsBusy = false; drawAlerts(); }
}
function drawAlerts() {
  const b = $("#alertBtn"), n = alerts.bring.length, o = alerts.overdue.length, l = lostCount();
  b.style.display = S.person && $("#home").classList.contains("on") && (n || o || l) ? "" : "none";
  b.textContent = [l ? `\u26a0 ${l} not accounted for` : "", n ? `\u26a0 Bring back ${n}` : "", o ? `${o} overdue` : ""].filter(Boolean).join(" \u00b7 ");
}
$("#alertBtn").onclick = () => (alerts.lost.length ? openLost() : stockAlerts());
function stockAlerts() {
  const lines = [
    ...(alerts.bring.length ? ["BRING BACK ON SITE (low on site):", ...alerts.bring.map((i) => `${i.name}: ${onSite(i)} on site (reorder at ${i.reorder_threshold ?? 0}), ${offSite(i)} off site`), ""] : []),
    ...(alerts.overdue.length ? ["OVERDUE BACK ON SITE:", ...alerts.overdue.map((u) => `${u.serial_number} ${u.item_name}: ${OFF_SITE_REASONS[u.off_site_reason] || "off site"}, ${u.off_site_taken_by || "?"}, due ${dueText(u.off_site_due)}`)] : []),
  ];
  overlay("Stock off site needs attention", lines.join("\n"), false, false,
    S.isManager ? { label: "Open Off site", run: () => { pickForTake = false; takeItem = null; takeMode = "offsite"; off = { ...offFresh(), dir: "on" }; openStock("take"); } } : null);
};

/* ---------- not accounted for: card readers / tablets picked for an order, but not scanned out
   on an Order Label within a few working days (Payaz Stock still counts them as in stock).
   Managers clear each one: scan the serial that went with the order (it comes off stock on
   that order), or record it as back on the shelf. Everything is saved under their name. */
const ls = { msg: null, scanFor: null, busy: false, state: "" }; // state: "" checking, "ok" or "failed"
const lostStage = (o) => o.stage === "done" ? "label printed" : o.stage === "to_label" ? "made, label not printed" : o.stage === "to_make" ? "waiting to be made" : o.stage;
function openLost() {
  ls.scanFor = null; ls.state = "";
  ls.msg = S.isManager ? ["info", "Tap a part to clear it.", "Scan the serial that went with the order, or record it as back on the shelf."]
    : ["info", "Only a manager can clear these.", "If you know where one went, tell a manager."];
  $("#hdrTitle").textContent = "Not accounted for"; show("lost"); poke();
  drawLost(); refreshLost();
}
async function refreshLost() {
  try { const r = await S.unaccounted(); alerts.lost = r.orders || []; alerts.lostDays = r.days || 3; ls.state = "ok"; }
  catch (e) { ls.state = "failed"; ls.msg = ["bad", "Couldn't check Payaz Stock.", friendlyError(e)]; }
  drawLost();
}
function drawLost() {
  if (!$("#lost").classList.contains("on")) return;
  $("#lsIntro").textContent = `Card readers and tablets picked more than ${alerts.lostDays} working days ago but not scanned out on an Order Label. Payaz Stock still counts them as in stock.`;
  $("#lsMsg").innerHTML = ls.msg ? `<div class="o-msg ${ls.msg[0]}">${esc(ls.msg[1])}${ls.msg[2] ? `<small>${esc(ls.msg[2])}</small>` : ""}</div>` : "";
  const rows = alerts.lost.flatMap((o, i) => o.missing.map((m, j) => ({ o, m, i, j })));
  $("#lsList").innerHTML = rows.length ? rows.map(({ o, m, i, j }) => {
    const on = ls.scanFor && ls.scanFor.o.id === o.id && ls.scanFor.m.item_id === m.item_id;
    return `<button class="o-part ${on ? "next" : ""}" data-lo="${i}" data-lm="${j}"><div class="ic">${partIcon(itemOf(m.item_id))}</div><div style="min-width:0">` +
      `<div class="why">#${esc(o.number)} ${esc(o.customer || "")} · ${esc(lostStage(o))}</div><div class="nm">${esc(m.name)}</div>` +
      `<div class="how">Picked ${esc(shortDate(o.picked_at))} by ${esc(o.picked_by || "?")}${o.made_by ? ` · made by ${esc(o.made_by)}` : ""}${o.labelled_by ? ` · label by ${esc(o.labelled_by)}` : ""}</div></div>` +
      `<div class="o-qty">${m.qty}<small>missing</small></div></button>`;
  }).join("") : `<div class="o-empty">${ls.state === "ok" ? "Everything picked has been accounted for ✓" : ls.state === "failed" ? "Couldn't check, so there may be some to look at. Tap Check again." : "Checking…"}</div>`;
  $("#lsList").querySelectorAll("[data-lo]").forEach((b) => (b.onclick = () => lostTap(alerts.lost[+b.dataset.lo], alerts.lost[+b.dataset.lo].missing[+b.dataset.lm])));
  $("#lsOther").style.display = alerts.bring.length || alerts.overdue.length ? "" : "none";
}
function lostMsg(kind, text, sub) { ls.msg = [kind, text, sub || ""]; drawLost(); }
function lostTap(o, m) {
  if (!o || !m) return;
  poke();
  if (!S.isManager) return overlay("Only a manager can clear this", `${m.name} for order #${o.number}. If you know where it went, tell a manager.`, true);
  overlay(`${m.qty > 1 ? `${m.qty} × ` : ""}${m.name} for #${o.number}`,
    "Did it go with the order? Scan its serial number: it's recorded as sent on this order and comes off stock.\n\nIf it's physically back on the shelf and didn't go, choose Back on the shelf.", false, false, {
      label: "Scan the serial that went", closeLabel: "Cancel",
      run: () => { ls.scanFor = { o, m }; lostMsg("info", `Scan the ${m.name} serial number that went with #${o.number}.`, "Use the barcode scanner on the serial number label."); },
      second: { label: "Back on the shelf", run: () => lostShelf(o, m) },
      third: hasCamera ? { label: "\u{1F4F7} Scan with camera", run: () => { ls.scanFor = { o, m }; drawLost(); scanWithCamera((c) => lostScan(String(c || "").trim())); } } : null,
    });
}
function lostShelf(o, m) {
  overlay(`Put one ${m.name} back on the shelf?`, `Only if it's physically on the shelf and didn't go with order #${o.number}. It stays in stock, and your name is recorded.`, false, false, {
    label: "Yes, it's on the shelf", closeLabel: "Cancel", run: async () => {
      overlay("Saving…", "", false, true);
      try { await S.accountShelf(o.id, m.item_id, 1); hideOverlay(); lostMsg("ok", `✓ One ${m.name} for #${o.number} recorded as back on the shelf.`); refreshLost(); }
      catch (e) { overlay("Couldn't save that", friendlyError(e), true); }
    },
  });
}
async function lostScan(code) {
  const f = ls.scanFor;
  if (!code || ls.busy) return;
  poke();
  if (!f) return lostMsg("bad", "Tap a part on the list first.", "Then scan the serial number that went with that order.");
  const { o, m } = f;
  ls.busy = true;
  try {
    let unit = null;
    try { unit = await S.lookupSerial(code); } catch (e) { return lostMsg("bad", "Couldn't check that serial number.", friendlyError(e)); }
    if (!unit) return lostMsg("bad", `${code} isn't in Payaz Stock.`, "Scan again, or check it was booked in.");
    if (unit.item_id !== m.item_id) return lostMsg("bad", `✗ That's a ${unit.item_name}, not a ${m.name}.`, "Scan the one that went with this order.");
    if (unit.status === "dispatched") return lostMsg("bad", unit.order_number === o.number ? `${unit.serial_number} is already recorded on #${o.number}.` : `${unit.serial_number} was sent on order ${unit.order_number}.`, "Scan a different one.");
    if (unit.status !== "in_stock") return lostMsg("bad", `${unit.serial_number} is recorded as ${String(unit.status).replace("_", " ")}.`, "Check it, and scan the one that went with this order.");
    const r = await S.dispatchSerial(code, o.number);
    if (r.kind !== "dispatched" && r.kind !== "same_order") return lostMsg("bad", "Payaz Stock didn't take it off stock.", `It says: ${String(r.kind).replace(/_/g, " ")}.`);
    ls.scanFor = null;
    lostMsg("ok", `✓ ${unit.serial_number} recorded as sent on #${o.number}.`, "It's off stock now.");
    refreshLost();
  } catch (e) { lostMsg("bad", "Couldn't record it.", friendlyError(e)); }
  finally { ls.busy = false; }
}
$("#lsRefresh").onclick = () => { poke(); refreshLost(); };
$("#lsOther").onclick = () => stockAlerts();
// Order labels: one box filled -> that label on its own; two or three -> one combined label.
function printKind() {
  if (mode === "stock") return "stock";
  if (mode === "custom") return "custom";
  const filled = ["order", "sumup", "tablet"].filter((f) => vals[f]);
  return filled.length > 1 ? "all" : filled[0] || active;
}
const canPrint = () => mode === "stock" ? !!(vals.name || vals.code) : mode === "custom" ? !!(vals.text.trim() || vals.serial) : ["order", "sumup", "tablet"].some((f) => vals[f]);
/* Orders with several units on one order number (e.g. 3 card readers): one Order Label per unit.
   After each print the order number stays and the reader / tablet boxes clear for the next unit. */
const ou = { qty: 1, done: 0, order: "" };
const ouKey = (o) => String(o || "").trim().toUpperCase();
const ouDone = () => (ou.order && ou.order === ouKey(vals.order) ? ou.done : 0);
function nextUnit(values) {
  hideOverlay(); $("#ovBtn").onclick = hideOverlay;
  if (mode !== "order" || !$("#edit").classList.contains("on")) return;
  vals.sumup = ""; vals.tablet = ""; serialInfo.sumup = null; serialInfo.tablet = null;
  setActive(values.tablet && !values.sumup ? "tablet" : "sumup");
}
/** Last unit printed: go home, unless they tap to do another unit for the same order. */
function offerAnother(values, sub) {
  const back = () => { hideOverlay(); $("#ovBtn").onclick = hideOverlay; if ($("#edit").classList.contains("on")) home(); };
  const photo = photoButton(ouKey(values.order), back, () => clearTimeout(t));
  const t = setTimeout(back, photo ? 7000 : 4000);
  overlay("Printed ✓", sub, false, false, { label: `+ Another unit for ${ouKey(values.order)}`, closeLabel: "Done",
    run: () => { clearTimeout(t); ou.qty = ou.done + 1; nextUnit(values); }, second: photo });
  $("#ovBtn").onclick = () => { clearTimeout(t); back(); };
}
function openMode(m) {
  mode = m; copies = 1; typing = false;
  if (m !== "stock" && stockLinked()) freshStock(300000).catch(() => {}); // to know a product barcode from a serial number
  if (m === "order") { ou.qty = 1; ou.done = 0; ou.order = ""; }
  if (m === "custom") { vals.text = ""; vals.serial = ""; serialInfo.serial = null; }
  if (m === "order") syncLabels().then(() => { if (mode === "order" && $("#edit").classList.contains("on")) render(); }); // "already printed" covers every tablet
  $("#fields").innerHTML = fields().map((f) =>
    `<button class="field" data-f="${f.k}"><div class="lbl">${f.label}</div><div class="val"></div>` +
    ((mode === "order" && (f.type === "scan" || f.k === "order")) || (mode === "custom" && f.type === "scan") ? `<div class="sstat" data-s="${f.k}"></div>` : "") + `</button>`).join("");
  $("#fields").querySelectorAll(".field").forEach((b) => (b.onclick = () => setActive(b.dataset.f)));
  $("#fields").style.cssText = "display:flex;flex-direction:column;gap:8px";
  setActive(fields()[0].k);
  show("edit"); poke();
}
function setActive(k) {
  active = k; typing = false;
  render();
}

/* ---------- drawing ---------- */
// Under a preview: the code is too long for this label, so its bars are 1 dot wide
function thinWarning(thin) {
  if (!thin) return [];
  const p = document.createElement("div");
  p.className = "thinwarn";
  p.textContent = "Code too long for this label: the barcode lines will be very thin and may smudge together. Use a wider label (50 mm, or 50 × 80 landscape), a shorter code, or QR codes in Settings.";
  return [p];
}
function makeLabel(kind, values) {
  return renderLabel(kind, values, { widthMm: settings.widthMm, heightMm: settings.heightMm, rotate: settings.rotate, stockCode: settings.stockCode,
    landscape: kind === "stock" && settings.stockOrient !== "upright" ? settings.stockOrient : false });
}
let prevTimer;
function render() {
  $("#fields").querySelectorAll(".field").forEach((b) => {
    const f = fieldOf(b.dataset.f), v = b.querySelector(".val"), val = vals[f.k];
    b.classList.toggle("active", f.k === active);
    v.textContent = val || f.ph;
    v.classList.toggle("empty", !val);
    if (f.k === "sumup" && val.length > 3)
      v.innerHTML = `<span style="font-weight:500">${esc(val.slice(0, -3))}</span>${esc(val.slice(-3))}`;
    const st = b.querySelector(".sstat");
    if (st && f.k === "order" && ouDone()) {
      st.textContent = `✓ ${ouDone()} of ${Math.max(ou.qty, ouDone())} printed${ouDone() < ou.qty ? ": scan the next unit" : ""}`;
      st.className = "sstat ok";
    } else if (st && f.k === "order") {
      const p = priorPrints(val)[0];
      st.textContent = p ? `\u26a0 Already printed ${whenText(p.ts)}${p.sumup || p.tablet ? ` (${[p.sumup && `reader ${p.sumup}`, p.tablet && `tablet ${p.tablet}`].filter(Boolean).join(", ")})` : ""}` : "";
      st.className = "sstat" + (p ? " warn" : "");
    } else if (st) {
      const info = val && serialInfo[f.k] && serialInfo[f.k].serial === val ? serialInfo[f.k] : null;
      st.textContent = info ? info.text : "";
      st.className = "sstat" + (info ? " " + info.tone : "");
    }
  });
  const type = fieldOf(active).type;
  $("#keypad").style.display = type === "pad" ? "grid" : "none";
  $("#scan").style.display = type === "scan" && !typing ? "flex" : "none";
  const kbdOn = type === "text" || (type === "scan" && typing);
  $("#kbd").style.display = kbdOn ? "flex" : "none";
  if (kbdOn) buildKbd($("#kbd"), { scanKey: type === "scan" });
  // Order Label: the counter is Parts in order (one label each); other labels: Copies
  $("#copies").textContent = mode === "order" ? ou.qty : copies;
  $("#cLbl").innerHTML = mode === "order" ? "PARTS IN<br>ORDER" : "COPIES";
  $("#printBtn").disabled = !canPrint();
  $("#hdrTitle").textContent = mode === "stock" ? "Stock Label" : mode === "custom" ? "Custom Label" : printKind() === "all" ? "Order Label (combined)" : "Order Label";
  clearTimeout(prevTimer);
  prevTimer = setTimeout(() => {
    const { canvas, thinBars } = makeLabel(printKind(), vals);
    $("#preview").replaceChildren(canvas, ...thinWarning(thinBars));
  }, 60);
}

/* ---------- typing ---------- */
const maxLen = (k) => (k === "order" ? 30 : 40);
function press(key) {
  poke();
  const f = fieldOf(active);
  let v = vals[active];
  if (key === "NEXT") { // Next: move down to the next empty box (the card reader after the order number)
    const ks = fields().map((x) => x.k), after = ks.slice(ks.indexOf(active) + 1);
    setActive(after.find((k) => !vals[k]) || after[0] || active);
    return;
  }
  if (key === "DEL") { v = v.slice(0, -1); if (v === "R") v = ""; }
  else if (key === "CASE") { caseMode = nextCase(); render(); return; }
  // RR orders look like RR123456: RR goes at the start (tapping it again takes it
  // off). PZ goes on the end (48374PZ).
  else if (key === "RR") { v = v.startsWith("RR") ? v.slice(2) : "RR" + v.replace(/\D/g, ""); }
  else if (key === "PZ") { if (!v.startsWith("RR")) v = v.replace(/PZ$/, "") + "PZ"; }
  else if (v.length < maxLen(active)) {
    if (active === "order" && /PZ$/.test(v)) return;
    if (key === "SPACE") key = " ";
    if (f.type !== "text") key = key.toUpperCase();
    else if (/^[a-z]$/i.test(key)) key = capsNext(v) ? key.toUpperCase() : key.toLowerCase();
    if (key === " " && (!v || v.endsWith(" "))) return;
    v += key;
  }
  vals[active] = v; render();
}
onKey($("#keypad"), (b) => press(b.dataset.k || b.textContent));

// Letter case for typed names: "Abc" = capital at the start of each word (default),
// "ABC" = all capitals, "abc" = all small.
const nextCase = () => ({ Abc: "ABC", ABC: "abc", abc: "Abc" })[caseMode];
const capsNext = (v) => caseMode === "ABC" || (caseMode === "Abc" && (!v || /[\s\-\/.]$/.test(v)));

// On-screen keyboard (letters, numbers, space and a few symbols)
const ROWS = ["1234567890", "QWERTYUIOP", "ASDFGHJKL-", "ZXCVBNM/."];
/* On-screen keys react the moment they're touched (like a real keyboard), so a tap
   that slides a little or is held a moment still counts. Each touch counts once:
   the click that follows it is ignored, so it can't also press whatever is under
   the finger if the key closed a pop-up. */
let swallowPointer = null;
document.addEventListener("pointerdown", () => { swallowPointer = null; }, true);
document.addEventListener("click", (e) => {
  if (swallowPointer !== null && e.pointerId === swallowPointer) { e.preventDefault(); e.stopPropagation(); swallowPointer = null; }
}, true);
function onKey(el, fn) {
  el.addEventListener("pointerdown", (e) => {
    const b = e.target.closest("button");
    if (!b || !el.contains(b) || b.disabled) return;
    e.preventDefault();
    swallowPointer = e.pointerId;
    b.classList.add("hit"); setTimeout(() => b.classList.remove("hit"), 140);
    fn(b);
  });
}
function buildKbd(el, { scanKey = false, doneKey = false, current = null } = {}) {
  const typed = current !== null ? current : active && fieldOf(active).type === "text" ? vals[active] : "";
  const big = current === null && active && fieldOf(active).type !== "text" ? true : capsNext(typed);
  const shown = (c) => (/[A-Z]/.test(c) && !big ? c.toLowerCase() : c);
  const sig = `${scanKey}|${doneKey}`;
  if (el.dataset.sig === sig) { // same keys: just change capitals / small letters (a key under a finger isn't replaced)
    el.querySelectorAll("[data-c]").forEach((b) => { const t = shown(b.dataset.c); if (b.textContent !== t) b.textContent = t; });
    el.querySelector("[data-k=CASE]").textContent = caseMode;
    return;
  }
  el.dataset.sig = sig;
  el.innerHTML = ROWS.map((r) => `<div class="row">${[...r].map((c) => `<button data-c="${c}">${shown(c)}</button>`).join("")}</div>`).join("") +
    `<div class="row"><button class="wide" data-k="CASE">${caseMode}</button>` +
    `<button style="flex:4" data-k="SPACE">space</button><button class="wide del" data-k="DEL">&#9003;</button>` +
    (scanKey ? `<button class="wide" data-k="SCAN">Scan instead</button>` : "") +
    (doneKey ? `<button class="wide" data-k="DONE" style="background:var(--teal);color:#fff">Done</button>` : "") + `</div>`;
}
onKey($("#kbd"), (b) => {
  if (b.dataset.k === "SCAN") { typing = false; render(); } else press(b.dataset.k || b.dataset.c);
});
$("#typeBtn").onclick = () => { typing = true; render(); };

/* ---------- serial numbers in Payaz Stock ---------- */
// What Payaz Stock knows about the serial in each box: { serial, tone: ok|warn|info, text }
const serialInfo = { sumup: null, tablet: null, serial: null };
const stockLinked = () => !!(S.user && S.isStaff && S.lookupSerial);
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");
async function checkSerial(k) { // k can change if the unit is moved to its proper box
  const serial = vals[k];
  if (!serial) { serialInfo[k] = null; return; }
  if (!stockLinked()) {
    serialInfo[k] = { serial, tone: "warn", text: "Not signed in to Payaz Stock: this unit won't be recorded" };
    render(); return;
  }
  serialInfo[k] = { serial, tone: "info", text: "Checking Payaz Stock…" };
  render();
  let info, lookedUp = null;
  try {
    const u = await S.lookupSerial(serial);
    lookedUp = u;
    // In the wrong box for its product? Move it (or say so if that box is taken)
    if (mode !== "custom" && u && u.item_id && vals[k] === serial) {
      const right = boxForUnit(u);
      if (right !== k) {
        if (!vals[right]) {
          vals[right] = serial; vals[k] = ""; serialInfo[k] = null; k = right;
          if (active === right || !vals[active]) active = ["sumup", "tablet"].find((f) => !vals[f]) || right;
        } else {
          serialInfo[k] = { serial, tone: "warn", text: `This is a ${u.item_name}: it belongs in the ${right === "sumup" ? "card reader" : "tablet"} box.` };
          render(); return;
        }
      }
    }
    if (!u) info = { tone: "info", text: mode === "custom" ? "Not booked in yet. Printing records it as sent (stock count won't change)." : "Not booked in yet. It will still be recorded on this order (stock count won't change)." };
    else if (u.status === "in_stock") info = { tone: "ok", text: mode === "custom" ? `✓ ${u.item_name}, in stock: printing takes it off stock` : `✓ ${u.item_name}, in stock` };
    else if (u.status === "dispatched") info = vals.order && u.order_number === vals.order
      ? { tone: "ok", text: `✓ Already recorded on this order` }
      : { tone: "warn", text: `Already sent on order ${u.order_number} (${shortDate(u.dispatched_at)}). Check before sending.` };
    else if (u.status === "off_site") info = { tone: "warn", text: `Recorded as off site${u.off_site_reason ? ` (${OFF_SITE_REASONS[u.off_site_reason]}${u.off_site_taken_by ? `, taken by ${u.off_site_taken_by}` : ""})` : ""}. A manager must bring it back on site before it's sent.` };
    else info = { tone: "warn", text: `Recorded as ${u.status === "damaged" ? "damaged" : u.status} in Payaz Stock. Check before sending.` };
  } catch (e) {
    info = { tone: "warn", text: "Couldn't check Payaz Stock: " + friendlyError(e) };
  }
  if (vals[k] === serial) { serialInfo[k] = { serial, ...info, box: lookedUp && lookedUp.item_id ? boxForUnit(lookedUp) : "" }; render(); }
}

/** After an Order Label prints: mark each scanned unit as sent on the order.
 *  Returns { problems: [text], done: [text] }. */
async function recordDispatch(values) {
  const boxes = [["sumup", "Card reader"], ["tablet", "Tablet"]].filter(([k]) => values[k]);
  const out = { problems: [], done: [], queued: [] };
  if (!boxes.length) return out;
  if (!values.order) return out; // a serial label on its own, not an order
  if (!stockLinked() || !S.dispatchSerial) {
    out.problems.push("Not signed in to Payaz Stock, so these units weren't marked as sent. Open Stock and sign in, then print again.");
    return out;
  }
  for (const [k, name] of boxes) {
    try {
      if (!navigator.onLine || out.queued.length) throw Object.assign(new Error("No internet"), { code: "unavailable" }); // don't wait for another timeout
      const r = await withTimeout(S.dispatchSerial(values[k], values.order));
      if (r.kind === "dispatched") out.done.push(`${r.unit.item_name || name} ${values[k]} sent on order ${values.order}`);
      else if (r.kind === "same_order") out.done.push(`${name} ${values[k]} was already on this order`);
      else if (r.kind === "not_booked_in") out.done.push(`${name} ${values[k]} recorded on order ${values.order}${r.unit && r.unit.item_id ? ` (${r.unit.item_name})` : ""}. It wasn't booked in, so the stock count hasn't changed.`);
      else if (r.kind === "already_sent") out.problems.push(`${r.unit.item_name || name} ${values[k]} was already sent on order ${r.unit.order_number}. A manager has been told.`);
      else out.problems.push(`${r.unit.item_name || name} ${values[k]} is recorded as ${serialStatusText(r.unit)} in Payaz Stock, so it wasn't marked as sent. ${r.unit.status === "off_site" ? "A manager must bring it back on site first." : "A manager has been told."}`);
    } catch (e) {
      if (isNetworkError(e)) {
        // No internet: keep it and send it when the connection is back
        queueAdd({ serial: values[k], order: values.order, name, personId: S.person && S.person.id });
        out.queued.push(`${name} ${values[k]}`);
      } else out.problems.push(`${name} ${values[k]} wasn't recorded: ${friendlyError(e)}. Tell a manager.`);
    }
  }
  return out;
}

/** After a Custom Label with a serial number prints: take that unit off stock.
 *  Returns { text, bad }. */
async function recordCustom(values) {
  const ref = values.text || "Custom label", serial = values.serial;
  if (!stockLinked() || !S.dispatchSerial) return { bad: true, text: `Not signed in to Payaz Stock, so ${serial} wasn't taken off stock. Tell a manager.` };
  try {
    if (!navigator.onLine) throw Object.assign(new Error("No internet"), { code: "unavailable" });
    const r = await withTimeout(S.dispatchSerial(serial, ref, null, { custom: true }));
    const nm = (r.unit && r.unit.item_name) || "Product";
    if (r.kind === "dispatched") return { text: `${nm} ${serial} taken off stock (${ref})` };
    if (r.kind === "same_order") return { text: `${nm} ${serial} was already taken off stock with this label` };
    if (r.kind === "not_booked_in") return { text: `${serial} recorded as sent (${ref}). It was never booked in, so the stock count hasn't changed.` };
    if (r.kind === "already_sent") return { bad: true, text: `${nm} ${serial} was already sent on ${r.unit.order_number || "another order"}, so it wasn't taken off stock again. A manager has been told.` };
    return { bad: true, text: `${nm} ${serial} is recorded as ${serialStatusText(r.unit)} in Payaz Stock, so it wasn't taken off stock. ${r.unit.status === "off_site" ? "A manager must bring it back on site first." : "A manager has been told."}` };
  } catch (e) {
    if (isNetworkError(e)) {
      queueAdd({ serial, order: ref, name: "Product", personId: S.person && S.person.id, custom: true });
      return { text: `No internet: ${serial} will be taken off stock automatically as soon as it's back. No need to print again.` };
    }
    return { bad: true, text: `${serial} wasn't taken off stock: ${friendlyError(e)}. Tell a manager.` };
  }
}

/* ---------- waiting to send (Order Label records made without internet) ---------- */
// Saved on the tablet and sent automatically when the internet is back (checked every
// 30 seconds, when the connection returns, and when someone signs in), under the
// person who printed the label. Sending twice is safe: the second time finds the unit
// already on that order.
const QUEUE_KEY = "payaz-dispatch-queue";
const queueLoad = () => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch (e) { return []; } };
const queueSave = (q) => { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {} drawQueue(); };
/** Tablet usage page (managers): see stock.js logEvent. */
const logEv = (type, detail, extra = {}) => { try { if (S.logEvent) S.logEvent(type, { detail, app_version: APP_VERSION || undefined, ...extra }); } catch (e) {} };
function queueAdd(x) {
  logEv("queued_offline", `${x.name || "Unit"} ${x.serial} · ${x.custom ? "custom label" : "order"} ${x.order}`);
  const q = queueLoad().filter((y) => !queueSame(x, y));
  q.push({ ...x, at: new Date().toISOString() }); queueSave(q);
}
/** An order's label was printed: kept until Payaz Stock has answered, so the order never
 *  stays on the list because the internet dropped. */
function queueAddLabelled(values) {
  const order = String(values.order).trim(), q = queueLoad();
  if (q.some((y) => y.labelled && y.order === order)) return;
  q.push({ labelled: true, serial: "", order, sumup: values.sumup || "", tablet: values.tablet || "", name: "Label", personId: S.person && S.person.id, at: new Date().toISOString() });
  queueSave(q);
}
/** One unit's label of an order with several was printed: kept in the same way. */
function queueAddUnit(o, n, total, tablet) {
  const x = { unit: n, orderId: o.id, total, serial: "", order: String(o.number), tablet: tablet || "", name: "Label", personId: S.person && S.person.id, at: new Date().toISOString() };
  queueSave([...queueLoad().filter((y) => !queueSame(x, y)), x]);
  return x;
}
/** An order's units, with the ones whose label is printed but not sent yet counted as labelled. */
const withWaiting = (orderId, units) => units.map((u) => {
  const x = queueLoad().find((y) => y.unit === u.n && y.orderId === orderId);
  return x && !u.labelled_at ? { ...u, tablet: x.tablet, labelled_at: x.at } : { ...u };
});
const queueSame = (x, y) => x.serial === y.serial && x.order === y.order && !!x.labelled === !!y.labelled && (x.unit || 0) === (y.unit || 0);
const queueText = (x) => x.unit ? `Order ${x.order}: unit ${x.unit} labelled` : x.labelled ? `Order ${x.order}: label printed` : `${x.name} ${x.serial} ${x.custom ? "on custom label" : "on order"} ${x.order}`;
const NETWORK_CODES = ["offline", "http-500", "http-502", "http-503", "http-504", "unavailable", "deadline-exceeded", "auth/network-request-failed", "timeout", "aborted", "internal", "resource-exhausted", "locked"];
const isNetworkError = (e) => !navigator.onLine || NETWORK_CODES.includes(e && e.code) || /offline|network|fetch/i.test((e && e.message) || "");
function withTimeout(p, ms = 12000) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("No answer from Payaz Stock"), { code: "timeout" })), ms))]);
}
// Orders being picked and made now (see "Orders" below): up here because the queue looks at them
let pk = { order: null, rows: [], picked: [], base: [], seen: [], msg: null, saveTimer: null, saving: null, unsaved: false };
let mk = { order: null, steps: [], done: [], base: [], msg: null, saveTimer: null, saving: null, unsaved: false };
const openWork = (x) => { const o = x.kind === "pick" ? pk.order : mk.order; return !!o && o.id === x.id; };
const unsavedWaiting = () => unsavedAll().filter((x) => !openWork(x));
const waitingCount = () => queueLoad().length + unsavedWaiting().length + photosLoad().length;
const workText = (x) => (x.kind === "pick" ? `${x.list.length} part${x.list.length === 1 ? "" : "s"} picked` : `${x.list.length} build step${x.list.length === 1 ? "" : "s"} ticked`);
let unsavedBusy = false;
/** Send the picking and build steps kept on this tablet, now that there may be internet. */
async function sendUnsaved() {
  if (unsavedBusy || !S.person || !navigator.onLine) return;
  unsavedBusy = true;
  try {
    for (const x of unsavedAll()) {
      const pick = x.kind === "pick";
      if (openWork(x)) { // on screen now: its own save does it
        if (pick ? pk.unsaved : mk.unsaved) await (pick ? savePickNow({}) : saveMakeNow({})).catch(() => {});
        continue;
      }
      try {
        const { order } = await withTimeout(pick ? S.startPick(x.id) : S.startMake(x.id), 20000);
        if (openWork(x)) continue; // opened while that was being checked
        if (!pick && order.stage === "to_label") { dropUnsaved(x.id); continue; } // already made
        const theirs = (pick ? order.picked : order.steps_done) || [], mine = canSend(x, theirs);
        await withTimeout(pick ? S.savePick(x.id, mine ? x.list : theirs, { pause: true }) : S.saveMake(x.id, mine ? x.list : theirs, { pause: true }), 20000);
        if (pick) S.loadedAt = 0; // parts have come off stock: load the new counts
        if (mine) unsavedSent(x.id, x.kind, x.list);
        else { dropUnsaved(x.id); queueNote(`Order ${x.number}: someone else has carried on with it since, so this tablet's own list (${workText(x)} without internet) wasn't used. Check the tray against the order.`); }
      } catch (e) {
        if (isNetworkError(e)) break; // still no internet: try again later
        if (["busy", "held"].includes(e.code)) continue; // someone is on it now, or it's on hold: later
        dropUnsaved(x.id);
        queueNote(e.code === "moved" ? `Order ${x.number} had already moved on, so what this tablet kept for it (${workText(x)}) wasn't needed. Nothing to do if it was finished here; otherwise check the tray.`
          : `Order ${x.number}: ${workText(x)} without internet couldn't be saved. ${friendlyError(e)}`);
      }
    }
  } finally { unsavedBusy = false; drawQueue(); }
}
const sendWaiting = () => Promise.all([queueSend(), sendUnsaved(), photosSend()]);
// Photos of packed orders: kept on the tablet until Payaz Stock has them
const PHOTO_KEY = "payaz-photo-queue", PHOTOS_WAITING = 8;
const photosLoad = () => { try { return JSON.parse(localStorage.getItem(PHOTO_KEY)) || []; } catch (e) { return []; } };
/** False if this tablet has no room left for it */
function photosSave(list) { try { localStorage.setItem(PHOTO_KEY, JSON.stringify(list)); return true; } catch (e) { return false; } finally { drawQueue(); } }
let photosBusy = false, photoError = "";
async function photosSend() {
  if (photosBusy || !S.person || !navigator.onLine) return;
  photosBusy = true;
  try {
    for (const x of photosLoad()) {
      try { await withTimeout(S.orderPhoto(x.order, x.id, x.image, x.personId), 40000); }
      catch (e) {
        if (isNetworkError(e)) break; // try again later
        photoError = friendlyError(e);
        queueNote(`Order ${x.order}: its photo wasn't kept. ${photoError}`);
      }
      photosSave(photosLoad().filter((y) => y.id !== x.id));
    }
  } finally { photosBusy = false; }
}
/** Take a photo of a packed order (never required): saved here first, then sent. */
async function photoOfOrder(order, then = () => {}) {
  const personId = S.person && S.person.id;
  let picture = "";
  try { picture = await takePicture(`Order ${order}`); if (picture) picture = await shrinkPhoto(picture, 1200, 0.7); }
  catch (e) { then(); return overlay("Camera not available", (e && e.message) || "", true); }
  if (!picture) return then();
  // Kept to a few, so photos never use up the room the tablet needs for unsent orders and the Log
  if (photosLoad().length >= PHOTOS_WAITING) { then(); return overlay("No room for the photo", `${PHOTOS_WAITING} photos are still waiting for the internet, so this one wasn't kept. The order itself isn't affected.`, true); }
  const id = `ph_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  if (!photosSave([...photosLoad(), { id, order, image: picture, personId, at: new Date().toISOString() }])) { then(); return overlay("No room for the photo", "This tablet's storage is full, so the photo wasn't kept. Tell a manager.", true); }
  then();
  overlay("Saving the photo\u2026", "", false, true);
  photoError = "";
  await photosSend();
  const waiting = photosLoad().some((x) => x.id === id);
  if (!waiting && photoError) return overlay("The photo wasn't kept", photoError, true);
  overlay(waiting ? "Photo kept on this tablet" : "Photo saved \u2713", waiting ? "It'll be sent by itself when the internet is back." : `Order ${order}. It's in Payaz Stock.`, false, false, { label: "Take another", closeLabel: "Done", run: () => photoOfOrder(order) });
  hideOverlaySoon(5000);
}
const photoButton = (order, then, before = () => {}) => (S.photosReady ? { label: "Add a photo", run: () => { before(); photoOfOrder(order, then); } } : null);
S.watch((u) => { if (u && S.canPhoto) S.canPhoto(); });
let queueBusy = false;
async function queueSend() {
  if (queueBusy || !queueLoad().length || !navigator.onLine) return;
  queueBusy = true;
  try {
    for (const x of queueLoad()) {
      if (x.labelled || x.unit) {
        try {
          if (x.unit) await withTimeout(S.unitOrder(x.orderId, "label", x.unit, x.total, "", x.tablet, x.personId), 20000).catch((e) => { if (e.code !== "done") throw e; }); // done: it had saved the first time
          else await withTimeout(S.labelledOrder(x.order, x.sumup, x.tablet, x.personId), 20000);
          queueSave(queueLoad().filter((y) => !queueSame(x, y)));
          if (oData.loaded) loadOrders(false);
        } catch (e) {
          // No answer, or nobody signed in who can send it: keep it and carry on with the rest
          if (isNetworkError(e) || !S.person) continue;
          queueSave(queueLoad().filter((y) => !queueSame(x, y)));
          queueNote(`Order ${x.order}: ${x.unit ? `unit ${x.unit}'s` : "its"} label was printed, but it couldn't be marked done: ${friendlyError(e)}. Tell a manager.`);
        }
        continue;
      }
      try {
        const r = await withTimeout(S.dispatchSerial(x.serial, x.order, x.personId, { custom: !!x.custom }));
        // Sent (any answer from Payaz Stock counts: problems are flagged to managers there)
        queueSave(queueLoad().filter((y) => !queueSame(x, y)));
        if (r.kind !== "dispatched" && r.kind !== "same_order" && r.kind !== "not_booked_in")
          queueNote(`${x.name} ${x.serial} (order ${x.order}): ${r.kind === "already_sent" ? `already sent on order ${r.unit.order_number}` : `recorded as ${r.unit.status}`}. Managers have been told.`);
      } catch (e) {
        if (isNetworkError(e)) break; // still no internet: try again later
        queueSave(queueLoad().filter((y) => !queueSame(x, y)));
        queueNote(`${x.name} ${x.serial} (order ${x.order}) couldn't be recorded: ${friendlyError(e)}. Tell a manager.`);
      }
    }
  } finally { queueBusy = false; drawQueue(); }
}
const queueNotes = [];
function queueNote(t) { queueNotes.push(t); drawQueue(); }
function drawQueue() {
  const n = waitingCount(), btn = $("#queueBtn");
  btn.style.display = n || queueNotes.length ? "" : "none";
  btn.classList.toggle("bad", !n && queueNotes.length > 0);
  btn.textContent = n ? `\u23f3 ${n} waiting to send` : `\u26a0 ${queueNotes.length} to check`;
}
$("#queueBtn").onclick = async () => {
  const q = [...queueLoad(), ...unsavedWaiting(), ...photosLoad()];
  const list = q.map((x) => `${x.image ? `Order ${x.order}: photo` : x.list ? `Order ${x.number}: ${workText(x)}` : queueText(x)} (${new Date(x.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })})`);
  overlay(q.length ? `${q.length} waiting to send to Payaz Stock` : "Sent, but check these",
    [...list, ...(q.length ? ["", "They'll be sent automatically when the internet is back. No need to print again."] : []), ...queueNotes].join("\n"),
    !q.length, false, q.length ? { label: "Try now", run: () => sendWaiting() } : null);
  if (!q.length) queueNotes.length = 0;
  drawQueue();
};
window.addEventListener("online", () => sendWaiting());
setInterval(sendWaiting, 30000);
S.watch(() => sendWaiting());
drawQueue(); setTimeout(sendWaiting, 3000);

// Put a scanned code in the right box.
const boxFor = (code) => /^\d{10,20}$/.test(code) ? "sumup" : /[A-Z]/.test(code) && /\d/.test(code) && code.length >= 6 ? "tablet" : null;
// Which box a booked-in unit belongs in, from its product in Payaz Stock
function boxForUnit(u) {
  const item = S.items.find((i) => i.id === u.item_id) || {};
  return /sum ?up|card ?reader|reader/i.test(`${u.item_name || ""} ${item.name || ""} ${item.category || ""}`) ? "sumup" : "tablet";
}
function acceptScan(code) {
  code = code.trim().replace(/[^\x20-\x7E]/g, "").slice(0, 40);
  if (!active || code.length < 2) return;
  if (printAsk) return; // "Did the label come out?" needs its answer first
  if (mode !== "stock") {
    const product = S.findByCode && S.findByCode(code);
    if (product) { overlay("That's the product barcode", `${code} is on every ${product.name || "box"}. Scan the barcode marked S/N or Serial.`, true); typing = false; poke(); render(); return; }
  }
  if (mode === "stock") {
    vals.code = code;
    active = !vals.name ? "name" : !vals.location ? "location" : "code";
  } else if (mode === "custom") {
    vals.serial = code.toUpperCase();
    active = vals.text.trim() ? "serial" : "text";
    typing = false; poke(); render();
    checkSerial("serial");
    return;
  } else {
    code = code.toUpperCase();
    if (code === vals.sumup || code === vals.tablet) { typing = false; render(); return; } // scanned twice
    // Scans go in the right box whichever is selected: SumUp card reader serials are
    // all numbers (e.g. 17 digits), tablet serials have letters. Payaz Stock's record
    // corrects it after the check below if a product doesn't follow that pattern.
    let target = boxFor(code) || active;
    if (target === "order") target = !vals.sumup ? "sumup" : "tablet";
    vals[target] = code;
    active = ["sumup", "tablet"].find((f) => !vals[f]) || target; // next empty scan box
    typing = false; poke(); render();
    checkSerial(target);
    return;
  }
  typing = false; poke(); render();
}

// Barcode scanner (USB or Bluetooth) "types" very fast then presses Enter.
// Slower key presses (a real keyboard) go into the box being edited.
let buf = "", bufTimer = null;
function keyInput(e, { onScan, onType, onDelete }) {
  if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); clearTimeout(bufTimer); if (buf) { const c = buf; buf = ""; onScan(c); } return; }
  if (e.key === "Backspace" && !buf) { onDelete(); return; }
  if (e.key.length === 1) {
    buf += e.key; clearTimeout(bufTimer);
    bufTimer = setTimeout(() => { const c = buf; buf = ""; onType(c); }, 150);
  }
}
document.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return; // typing in a real text box
  if ($("#typer").classList.contains("on")) return;
  if ($("#locPick").classList.contains("on")) return; // choosing a location
  if ($("#stock").classList.contains("on") && $("#takeMain").style.display !== "none") {
    keyInput(e, { onScan: (c) => takeScan(c.trim()), onType: (c) => { if (c.trim().length >= 4) takeScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#stock").classList.contains("on") && $("#stockMain").style.display !== "none" && !$("#sheet").classList.contains("on")) {
    keyInput(e, { onScan: (c) => stockScan(c.trim()), onType: (c) => setStockSearch(stockSearch + c), onDelete: () => setStockSearch(stockSearch.slice(0, -1)) });
    return;
  }
  if ($("#lost").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    keyInput(e, { onScan: (c) => lostScan(c.trim()), onType: (c) => { if (c.trim().length >= 4) lostScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#batch").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    keyInput(e, { onScan: (c) => batchScan(c.trim()), onType: (c) => { if (c.trim().length >= 4) batchScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#units").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    keyInput(e, { onScan: (c) => unitsScan(c.trim()), onType: (c) => { if (c.trim().length >= 4) unitsScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#pick").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    keyInput(e, { onScan: (c) => pickScan(c.trim()), onType: (c) => { if (c.trim().length >= 4) pickScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#tcheck").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    keyInput(e, { onScan: (c) => tcScan(c.trim()), onType: (c) => { if (c.trim().length >= 3) tcScan(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#look").classList.contains("on") || $("#ret").classList.contains("on")) {
    if ($("#overlay").classList.contains("on")) return;
    const go = $("#look").classList.contains("on") ? lookUp : retScan;
    keyInput(e, { onScan: (c) => go(c.trim()), onType: (c) => { if (c.trim().length >= 4) go(c.trim()); }, onDelete: () => {} });
    return;
  }
  if ($("#log").classList.contains("on")) {
    keyInput(e, { onScan: (c) => setSearch(c.trim()), onType: (c) => setSearch(search + c), onDelete: () => setSearch(search.slice(0, -1)) });
    return;
  }
  if (!$("#edit").classList.contains("on")) return;
  const type = fieldOf(active).type;
  keyInput(e, {
    onScan: acceptScan,
    onType: (c) => {
      if (type === "scan" && c.length >= 4) return acceptScan(c); // scanner without Enter
      if (type === "scan" && !typing) return;
      for (const ch of c) if (type !== "pad" || /[0-9]/.test(ch)) press(ch === " " ? "SPACE" : ch);
    },
    onDelete: () => press("DEL"),
  });
});

/* ---------- camera scanning ---------- */
let camStream = null, camTimer = null;
const NATIVE = isNativeApp();
const hasCamera = NATIVE || ("BarcodeDetector" in window && navigator.mediaDevices);
if (!hasCamera) $("#camBtn").style.display = "none";

// In the Android app: Google's barcode scanner (ML Kit) opens full screen.
let camCallback = acceptScan;
/** Scan one barcode with the camera and pass it to onCode. */
function scanWithCamera(onCode) { camCallback = onCode; return startCamera(); }
async function nativeCameraScan() {
  const scanner = window.Capacitor.Plugins.BarcodeScanner;
  try {
    const { available } = await scanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      overlay("Getting the camera scanner ready…", "This only happens once and needs internet.", false, true);
      await scanner.installGoogleBarcodeScannerModule();
      for (let i = 0; i < 60 && !(await scanner.isGoogleBarcodeScannerModuleAvailable()).available; i++) await new Promise((r) => setTimeout(r, 1000));
      hideOverlay();
    }
    const { barcodes } = await scanner.scan({ formats: ["CODE_128", "CODE_39", "CODE_93", "EAN_13", "UPC_A", "QR_CODE", "DATA_MATRIX"] });
    if (barcodes && barcodes.length) camCallback(barcodes[0].rawValue || barcodes[0].displayValue || "");
  } catch (e) {
    if (!/cancel/i.test(e && e.message)) overlay("Camera not available", (e && e.message) || "Use the barcode scanner instead.", true);
  }
}

$("#camBtn").onclick = () => scanWithCamera(acceptScan);
async function startCamera() {
  if (NATIVE) return nativeCameraScan();
  try {
    const detector = new BarcodeDetector({ formats: ["code_128", "code_39", "ean_13", "qr_code", "data_matrix", "upc_a"] });
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 } } });
    const video = $("#video");
    video.srcObject = camStream; await video.play();
    $("#camera").classList.add("on");
    const tick = async () => {
      if (!camStream) return;
      try {
        const found = await detector.detect(video);
        if (found.length) { closeCamera(); camCallback(found[0].rawValue); return; }
      } catch (e) {}
      camTimer = setTimeout(tick, 150);
    };
    tick();
  } catch (e) { closeCamera(); overlay("Camera not available", "Allow camera access for this app, or use the barcode scanner.", true); }
}
function closeCamera() {
  clearTimeout(camTimer);
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null; $("#camera").classList.remove("on");
}
$("#camClose").onclick = closeCamera;

/* ---------- printing ---------- */
// Connecting must start straight from a tap (Chrome shows the printer list).
async function connectFromTap() {
  if (!bluetoothSupported()) throw new Error("This browser can't use Bluetooth. Open the app in Google Chrome.");
  if (printer.connected) return;
  if (printer.known && (await printer.findKnown().catch(() => false))) return;
  await printer.choose();
}

// Explain a failed connection, with the most useful next step as a button.
function connectError(e) {
  const msg = e && e.name === "NotFoundError" ? "No printer was chosen." : (e && e.message) || String(e);
  if (e && e.code === "location")
    return overlay("Location is off", msg, true, false, { label: "Open Location settings", run: () => printer.openLocationSettings() });
  overlay("Couldn't connect", msg + " If the printer didn't appear, try showing all Bluetooth devices.", true, false,
    { label: "Printer not in the list?", run: () => chooseFrom(true) });
}
async function chooseFrom(showAll) {
  overlay("Searching for printers…", "", false, true);
  try {
    if (printer.connected) await printer.disconnect();
    await printer.choose(showAll); overlay("Printer connected \u2713", printer.name, false, true); setTimeout(hideOverlay, 1200);
  } catch (e) { connectError(e); }
}

async function doPrint(kind, values, n, log = false) {
  overlay("Connecting…", "", false, true);
  try {
    if (!printer.connected) await connectFromTap();
    const { bitmap } = makeLabel(kind, values);
    await printer.print(bitmap, { copies: n, density: settings.density, onProgress: (m) => overlay(m, "", false, true) });
    if (log) { addLogEntry(values, { by: S.userName, device: S.deviceName }); syncLabels(); }
    overlay("Printed ✓", log ? "Added to the log" : "", false, true);
    return true;
  } catch (err) {
    // The printer had the whole label when it stopped answering (end of the roll, Bluetooth
    // dropped): only the person can see whether it came out
    if (err && err.maybePrinted) {
      if (!(await askPrinted(err, values, n))) return false;
      if (log) { addLogEntry(values, { by: S.userName, device: S.deviceName }); syncLabels(); }
      overlay("Printed ✓", log ? "Added to the log" : "", false, true);
      return true;
    }
    if (!printer.connected && (err.code === "location" || err.code === "notfound" || err.name === "NotFoundError" || /isn't the label printer/.test(err.message))) connectError(err);
    else overlay("Couldn't print", (err && err.message) || String(err), true);
    return false;
  }
}

/** Ask whether the label came out. Resolves true (printed) or false. */
let printAsk = null;
function askPrinted(err, values, n) {
  const why = String((err && err.message) || err).replace(/\.$/, "");
  logEv("print_unsure", `${values.order ? `Order ${values.order}: ` : ""}${why}`);
  return new Promise((resolve) => {
    const answer = (yes) => { if (!printAsk) return; printAsk = null; $("#ovBtn").onclick = hideOverlay; hideOverlay(); resolve(yes); };
    printAsk = { answer, values };
    overlay(n > 1 ? `Did all ${n} labels come out?` : "Did the label come out?",
      `There was a problem just as it finished: ${why}.\n\nLook at the label. If it's complete, tap "Yes, it printed" so it's recorded. Don't print it again.`,
      true, false, { label: "Yes, it printed", closeLabel: "No, it didn't", run: () => answer(true) });
    $("#ovBtn").onclick = () => answer(false);
  });
}

// Order labels already printed for an order number (from the Log on this tablet), newest first
function priorPrints(order) {
  const o = String(order || "").trim().toUpperCase();
  return o ? loadLog().filter((e) => !e.cancelled && e.kind !== "custom" && String(e.order || "").trim().toUpperCase() === o).sort((a, b) => b.ts.localeCompare(a.ts)) : [];
}
function whenText(ts) {
  const d = new Date(ts), t = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
  return days === 0 ? `today at ${t}` : days === 1 ? `yesterday at ${t}` : `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}
/** Before an Order or Custom Label prints: is anything wrong with the units on it (a product
 *  barcode, already sent, damaged, off site)? True if it's fine to print, or they say so. */
async function unitsOk() {
  const order = mode === "custom" ? vals.text.trim() || "Custom label" : vals.order;
  const boxes = (mode === "custom" ? [["serial", "Product"]] : mode === "order" ? [["sumup", "Card reader"], ["tablet", "Tablet"]] : []).filter(([k]) => vals[k]);
  if (!boxes.length) return true;
  overlay("Checking\u2026", "", false, true);
  const found = await Promise.all(boxes.map(async ([k, name]) => {
    const serial = vals[k], product = S.findByCode ? S.findByCode(serial) : null;
    // No answer: carry on, as labels must still print without internet
    const unit = product || !stockLinked() || !navigator.onLine ? undefined : await withTimeout(S.lookupSerial(serial), 5000).catch(() => undefined);
    return serialProblem({ serial, name, order, product, unit, statusText: unit && serialStatusText(unit) });
  }));
  hideOverlay();
  const bad = found.filter(Boolean);
  if (!bad.length) return true;
  const text = bad.map((x) => x.text).join("\n");
  if (bad.some((x) => x.stop)) { overlay("That isn't a serial number", text, true); return false; }
  return new Promise((resolve) => {
    const answer = (yes) => { $("#ovBtn").onclick = hideOverlay; hideOverlay(); resolve(yes); };
    overlay("Check this before printing", `${text}\n\nNothing has printed yet.`, true, false, { label: "Print it anyway", closeLabel: "Don't print", run: () => { logEv("print_anyway", `${order ? `${order}: ` : ""}${text}`); answer(true); } });
    $("#ovBtn").onclick = () => answer(false);
  });
}
$("#printBtn").onclick = async () => {
  if (!(await unitsOk())) return;
  // Printing by hand for an order that's still on the Orders list: say it will be cleared
  if (mode === "order" && vals.order.trim() && S.person && !ouDone()) {
    let live = null;
    try { live = await Promise.race([S.liveOrderByNumber(vals.order), new Promise((r) => setTimeout(() => r(null), 4000))]); } catch (e) {}
    if (live) {
      const where = live.stage === "to_make" ? "To make" : live.on_hold ? "On hold" : "To pick";
      return overlay(`Order ${live.number} is on the Orders list (${where})`, `${live.customer || ""}\nPrinting its label marks it done and takes it off the list, so it isn't made twice.${live.stage === "to_pick" || !(live.parts_off || live.parts_used) ? "\nParts that haven't been picked on the tablet (other than the reader and tablet) won't come off stock: use Production for those, as before." : ""}`,
        false, false, { label: "Print and mark done", closeLabel: "Cancel", run: () => gapCheck() });
    }
  }
  gapCheck();
};
/** Order Label with no reader or tablet scanned, for an order that had one picked and not yet
 *  scanned out: warn (it stays in stock and is flagged later), but let them print. */
async function gapCheck() {
  if (mode !== "order" || !vals.order.trim() || vals.sumup || vals.tablet || !S.person) return printChecks();
  let gap = null;
  overlay("Checking\u2026", "", false, true);
  try { gap = await Promise.race([S.orderSerialGap(vals.order), new Promise((r) => setTimeout(() => r(null), 4000))]); } catch (e) {}
  hideOverlay();
  if (!gap) return printChecks();
  const list = gap.missing.map((m) => `${m.qty} \u00d7 ${m.name}`).join(" and ");
  overlay(`Order ${vals.order.trim()}: ${list} not scanned`,
    `Picked for this order, but not scanned on a label yet. Scan it in the ${gap.missing.some((m) => /tablet|lenovo|tab\b/i.test(m.name)) ? "card reader or tablet" : "card reader"} box so it comes off stock.\n\nPrint without it? If it isn't scanned on a label within ${alerts.lostDays || 3} working days, it's flagged for a manager.`,
    true, false, { label: "Print without it", closeLabel: "Scan it first", run: () => { logEv("print_without_scan", `Order ${vals.order.trim()}: ${list}`); printChecks(); } });
}
function printChecks() {
  // The next unit of an order printed just now on this screen: no warning needed
  const prior = mode === "order" && !ouDone() ? priorPrints(vals.order) : [];
  if (!prior.length) return printNow();
  const p = prior[0];
  overlay(`Order ${vals.order.trim()} has already been printed`,
    `Printed ${whenText(p.ts)}${prior.length > 1 ? ` (${prior.length} times in all)` : ""}.\nCard reader: ${p.sumup || "none"} \u00b7 Tablet: ${p.tablet || "none"}\n\nMaking the rest of this order? Tap OK to carry on.\nOtherwise only print again if the label needs replacing.`,
    true, false, { label: "OK, print", run: () => { logEv("print_again", `Order ${vals.order.trim()} (first printed ${whenText(p.ts)})`); printNow(); } });
}
async function printNow() {
  const values = mode === "stock"
    ? { name: vals.name, location: vals.location, code: vals.code }
    : mode === "custom" ? { text: vals.text.trim(), serial: vals.serial }
    : { order: vals.order, sumup: vals.sumup, tablet: vals.tablet };
  if (!(await doPrint(printKind(), values, copies, MODES[mode].logged))) return;
  if (mode === "custom") {
    // In the shared Log: the text as the "order", the serial in the card reader or tablet column
    const box = values.serial ? (serialInfo.serial && serialInfo.serial.box) || (/^\d{10,20}$/.test(values.serial) ? "sumup" : "tablet") : "";
    addLogEntry({ order: values.text, sumup: box === "sumup" ? values.serial : "", tablet: box === "tablet" ? values.serial : "", kind: "custom" }, { by: S.userName, device: S.deviceName });
    syncLabels();
  }
  if (mode === "custom" && values.serial) {
    overlay("Printed ✓", "Taking it off stock in Payaz Stock…", false, true);
    const r = await recordCustom(values);
    if (r.bad) {
      overlay("Printed, but check this", r.text, true);
      $("#ovBtn").onclick = () => { hideOverlay(); $("#ovBtn").onclick = hideOverlay; home(); };
      return;
    }
    overlay("Printed ✓", r.text, false, true);
    setTimeout(() => { hideOverlay(); home(); }, 2500);
    return;
  }
  if (mode !== "order") return setTimeout(() => { hideOverlay(); home(); }, 1200);
  markWebOrderLabelled(values);
  // Count this unit for the order; more to do = stay here with the order number kept
  const ord = ouKey(values.order);
  if (ord) { if (ou.order !== ord) { ou.order = ord; ou.done = 0; } ou.done++; }
  const more = !!ord && ou.done < ou.qty;
  let sub = "Added to the log";
  if ((values.sumup || values.tablet) && ord) {
    overlay("Printed ✓", "Recording in Payaz Stock…", false, true);
    const r = await recordDispatch(values);
    if (r.queued.length) r.problems.push(`No internet: ${r.queued.join(" and ")} will be recorded in Payaz Stock automatically as soon as it's back. No need to print again.`);
    if (r.problems.length) {
      overlay(more ? `Unit ${ou.done} of ${ou.qty} printed, but check this` : "Printed, but check this", [...r.problems, ...r.done].join("\n"), true);
      if (more) $("#ovBtn").textContent = "OK, next unit";
      $("#ovBtn").onclick = () => { hideOverlay(); $("#ovBtn").onclick = hideOverlay; if (more) nextUnit(values); else home(); };
      return;
    }
    sub = r.done.join("\n") || sub;
  }
  if (more) {
    overlay(`Unit ${ou.done} of ${ou.qty} printed ✓`, `${sub}\nNow scan the next unit for ${ord}.`, false, true);
    return setTimeout(() => nextUnit(values), 1500);
  }
  if (ord) return offerAnother(values, sub);
  setTimeout(() => { hideOverlay(); home(); }, 1200);
}
/** After an Order Label is printed: a website order with that number that was made is now done. */
function markWebOrderLabelled(values) {
  if (!values.order || !S.person) return;
  queueAddLabelled(values); // saved on the tablet first, then sent (and tried again until it's through)
  queueSend();
}
$("#clearBtn").onclick = () => { vals[active] = ""; if (active in serialInfo) serialInfo[active] = null; render(); };
// On Order Label this counter is Parts in order (one label each); elsewhere it's Copies
$("#cMinus").onclick = () => { if (mode === "order") ou.qty = Math.max(1, ou.qty - 1); else copies = Math.max(1, copies - 1); render(); };
$("#cPlus").onclick = () => { if (mode === "order") ou.qty = Math.min(50, ou.qty + 1); else copies = Math.min(20, copies + 1); render(); };

/* ---------- parts checklist labels (50 x 80 mm) ----------
   Stuck on a product's box: tick each part as it goes in. Add more products to CHECKLISTS. */
const CHECKLISTS = [
  { title: "Payaz GO", colours: ["White", "Black"], parts: ["Handle", "Legs", "Back Plate", "Card Insert", "Top Tray", "Card Cover", "Front Cover"] },
  // A part with choices is { name, choices }: the label shows a box for each, the one chosen on screen ticked
  { title: "GivingStation", colours: [], parts: [
    { name: "Tablet", choices: ["LTE", "WiFi"] },
    { name: "Card Reader", choices: ["Solo Lite", "Solo"] },
    { name: "Software", choices: ["GAL", "PZ", "FK"] },
    "FK", "Plug", "Lead",
  ] },
];
const ck = { i: 0, colour: "", picks: {}, copies: 1 };
const ckValues = () => ({ ...CHECKLISTS[ck.i], colour: ck.colour, picks: ck.picks });
const ckLabel = () => renderLabel("checklist", ckValues(), { widthMm: 50, heightMm: 80, rotate: settings.rotate });
function openChecklist() {
  ck.copies = 1;
  $("#hdrTitle").textContent = "Parts checklist"; show("check"); poke(); drawChecklist();
}
function drawChecklist() {
  const list = CHECKLISTS[ck.i];
  $("#ckProducts").innerHTML = CHECKLISTS.map((c, i) => `<button class="chip ${i === ck.i ? "on" : ""}" data-ck="${i}">${esc(c.title)}</button>`).join("");
  const head = (t) => `<div class="o-small" style="font-weight:800;width:100%">${esc(t)}</div>`;
  const blank = "Leave blank (tick by hand)";
  $("#ckColours").innerHTML =
    (list.colours.length ? head("COLOUR") + [...list.colours, ""].map((c) => `<button class="chip ${ck.colour === c ? "on" : ""}" data-cc="${esc(c)}">${c ? esc(c) : blank}</button>`).join("") : "") +
    list.parts.filter((p) => typeof p !== "string").map((p) => head(p.name.toUpperCase()) +
      [...p.choices, ""].map((c) => `<button class="chip ${(ck.picks[p.name] || "") === c ? "on" : ""}" data-pp="${esc(p.name)}" data-pc="${esc(c)}">${c ? esc(c) : blank}</button>`).join("")).join("");
  $("#ckProducts").querySelectorAll("[data-ck]").forEach((b) => (b.onclick = () => { ck.i = +b.dataset.ck; if (!CHECKLISTS[ck.i].colours.includes(ck.colour)) ck.colour = ""; ck.picks = {}; drawChecklist(); }));
  $("#ckColours").querySelectorAll("[data-cc]").forEach((b) => (b.onclick = () => { ck.colour = b.dataset.cc; drawChecklist(); }));
  $("#ckColours").querySelectorAll("[data-pp]").forEach((b) => (b.onclick = () => { ck.picks = { ...ck.picks, [b.dataset.pp]: b.dataset.pc }; drawChecklist(); }));
  const m = printer.media;
  $("#ckNote").textContent = m && m.widthMm && m.lengthMm && !(m.widthMm === 50 && m.lengthMm === 80)
    ? `⚠ The printer has ${m.widthMm} × ${m.lengthMm} mm labels in. Put the 50 × 80 mm labels in first.`
    : "Uses the 50 × 80 mm labels: put them in the printer first.";
  $("#ckCopies").textContent = ck.copies;
  $("#ckPreview").replaceChildren(ckLabel().canvas);
}
$("#goCheck").onclick = openChecklist;
$("#ckMinus").onclick = () => { ck.copies = Math.max(1, ck.copies - 1); drawChecklist(); };
$("#ckPlus").onclick = () => { ck.copies = Math.min(50, ck.copies + 1); drawChecklist(); };
$("#ckPrint").onclick = async () => {
  overlay("Connecting…", "", false, true);
  try {
    if (!printer.connected) await connectFromTap();
    await printer.print(ckLabel().bitmap, { copies: ck.copies, density: settings.density, onProgress: (msg) => overlay(msg, "", false, true) });
    overlay("Printed ✓", `${ck.copies} × ${CHECKLISTS[ck.i].title} checklist`, false, true); setTimeout(hideOverlay, 1200);
  } catch (err) {
    if (!printer.connected && (err.code === "location" || err.code === "notfound" || err.name === "NotFoundError" || /isn't the label printer/.test(err.message))) connectError(err);
    else overlay("Couldn't print", (err && err.message) || String(err), true);
  }
  drawChecklist();
};

/* ---------- Look up: scan a serial, order number or stock code ----------
   Shows what Payaz Stock knows: the unit (product, where it is, its order, warranty and full
   history), Order / Custom Labels printed with it, a stock item, and a website order. */
const EVENT_TEXT = {
  received: "Booked in", dispatched: "Sent", damaged: "Damaged", returned: "Returned / back in stock", cancelled: "Booking cancelled",
  not_booked_in: "Sent (never booked in)", already_sent: "Scanned again (already sent)", not_in_stock: "Scanned but not in stock",
  missing: "Missing in a stock check", found: "Found again", written_off: "Written off", off_site: "Taken off site", on_site: "Back on site",
};
const longDate = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
let lkSeq = 0;
function openLook() {
  serialTyped = ""; $("#hdrTitle").textContent = "Look up"; show("look"); poke();
  $("#lkText").innerHTML = '<span class="ph">Scan or tap to type a serial number, order number or stock code</span>';
  $("#lkOut").innerHTML = '<div class="o-small" style="font-size:18px;padding:8px">Scan a card reader, tablet or any product with the barcode scanner (or the camera), or type an order number.</div>';
}
$("#goLook").onclick = openLook;
$("#lkBtn").onclick = () => { searchTarget = "look"; serialTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
$("#lkCam").onclick = () => scanWithCamera((c) => lookUp(c.trim()));
async function lookUp(raw) {
  const code = String(raw || "").trim().replace(/[^\x20-\x7E]/g, "").toUpperCase().slice(0, 40);
  if (code.length < 2) return;
  const seq = ++lkSeq; poke();
  $("#lkText").innerHTML = `<b>${esc(code)}</b>`;
  $("#lkOut").innerHTML = '<div class="o-small" style="font-size:18px;padding:8px">Looking it up…</div>';
  const cards = [];
  const linked = stockLinked();
  const [unit, hist, live] = await Promise.all([
    linked ? withTimeout(S.lookupSerial(code)).catch(() => undefined) : null,
    linked ? withTimeout(S.serialHistory(code)).catch(() => undefined) : [],
    linked && S.liveOrderByNumber ? withTimeout(S.liveOrderByNumber(code), 12000).catch(() => undefined) : null,
  ]);
  if (seq !== lkSeq) return;
  const missed = unit === undefined || hist === undefined || live === undefined;
  const log = loadLog(), starts = warrantyStarts(log);
  const labels = log.filter((e) => [e.order, e.sumup, e.tablet].some((v) => String(v || "").trim().toUpperCase() === code)).sort((a, b) => b.ts.localeCompare(a.ts));
  if (unit) {
    const u = unit, st = unitState(u);
    const sentLabel = u.status === "dispatched" ? labels.find((e) => (e.sumup === code || e.tablet === code) && !e.cancelled && e.kind !== "custom") : null;
    const w = u.status === "dispatched" ? warrantyFrom(sentLabel ? starts[sentLabel.id] : u.dispatched_at) : null;
    cards.push(`<div class="lk-card"><h3>${esc(u.item_name || "Unknown product")} <span style="font-weight:600;color:var(--muted)">${esc(u.serial_number || code)}</span></h3>
      <div class="st ${st.tone}">${esc(st.text)}</div>
      ${u.status === "dispatched" ? `<div class="ln">Sent on <b>${esc(u.order_number || "?")}</b> ${esc(shortDate(u.dispatched_at))}${u.dispatched_by_name ? ` by ${esc(u.dispatched_by_name)}` : ""}</div>` : ""}
      ${w ? `<div class="ln">Warranty until <b>${esc(w.text)}</b>${w.expired ? ' <span style="color:#b3263a;font-weight:700">(expired)</span>' : ""}</div>` : ""}
      ${u.received_at && u.received_mode !== "not_booked_in" ? `<div class="ln">Booked in ${esc(shortDate(u.received_at))}${u.received_by_name ? ` by ${esc(u.received_by_name)}` : ""}</div>` : ""}
      ${hist && hist.length ? `<div class="lk-hist">${hist.slice(0, 20).map((h) => `<div><b>${esc(longDate(h.timestamp))}</b> · ${esc(EVENT_TEXT[h.type] || h.type)}${h.order_number ? ` (${esc(h.order_number)})` : ""}${h.note && h.type !== "dispatched" ? `: ${esc(h.note)}` : ""}${h.user_name ? ` · ${esc(h.user_name)}` : ""}</div>`).join("")}</div>` : ""}
      ${u.status === "dispatched" ? `<div><button class="chip" id="lkRet">Book this in as a return</button></div>` : ""}</div>`);
  }
  labels.slice(0, 10).forEach((e) => {
    const r = logRow(e, starts[e.id]);
    cards.push(`<div class="lk-card"><h3>${r.custom ? "Custom label" : "Order label"}: ${esc(r.order || "-")}</h3>
      <div class="ln">Printed ${esc(r.date)}${r.by ? ` by ${esc(r.by)}` : ""}${r.device ? ` (${esc(r.device)})` : ""}</div>
      <div class="ln">Card reader <b>${esc(r.sumup || "-")}</b> · Tablet <b>${esc(r.tablet || "-")}</b></div>
      <div class="ln">${r.cancelled ? `<span style="color:#b3263a;font-weight:700">Cancelled ${esc(r.cancelled)}</span>` : r.custom ? "" : `Warranty until <b>${esc(r.warranty)}</b>${r.expired ? " (expired)" : ""}`}</div></div>`);
  });
  if (live) cards.push(`<div class="lk-card"><h3>Website order ${esc(live.number)}</h3><div class="st info">On the Orders list: ${live.on_hold ? "On hold" : live.stage === "to_make" ? "To make" : "To pick"}</div>${live.customer ? `<div class="ln">${esc(live.customer)}</div>` : ""}</div>`);
  const item = S.findByCode && S.items && S.items.length ? S.findByCode(code) : null;
  if (item) cards.push(`<div class="lk-card"><h3>${esc(item.name)}</h3><div class="ln">Stock item · <b>${onSite(item)}</b> on site${offSite(item) ? `, ${offSite(item)} off site` : ""}${item.location ? ` · ${esc(item.location)}` : ""}</div></div>`);
  if (!cards.length) cards.push(`<div class="lk-card"><h3>Nothing found for ${esc(code)}</h3><div class="ln">${linked ? (missed ? "Couldn't reach Payaz Stock, so it may still be there. Check the internet and try again." : "It isn't booked in, and no label on this tablet's Log has it.") : "Not signed in to Payaz Stock: only this tablet's Log was searched."}</div></div>`);
  else if (missed) cards.unshift(`<div class="lk-card"><div class="st warn">Some of this couldn't be checked</div><div class="ln">Payaz Stock didn't answer everything, so there may be more. Check the internet and look it up again.</div></div>`);
  $("#lkOut").innerHTML = cards.join("");
  const rb = $("#lkRet"); if (rb) rb.onclick = () => { openReturns(); retScan(code); };
}
function unitState(u) {
  if (u.status === "in_stock") return { tone: "ok", text: "In stock" };
  if (u.status === "dispatched") return { tone: "info", text: u.received_mode === "not_booked_in" ? "Sent (it was never booked in)" : "Sent to a customer" };
  if (u.status === "off_site") return { tone: "warn", text: `Off site${u.off_site_reason ? ` (${OFF_SITE_REASONS[u.off_site_reason]}${u.off_site_taken_by ? `, taken by ${u.off_site_taken_by}` : ""})` : ""}${u.off_site_due ? `, due back ${dueText(u.off_site_due)}` : ""}` };
  if (u.status === "damaged") return { tone: "warn", text: `Damaged${u.damage_ref ? ` (damage box ${u.damage_ref})` : ""}` };
  return { tone: "warn", text: `Recorded as ${u.status}` };
}
function warrantyFrom(iso) {
  if (!iso) return null;
  const d = new Date(iso), w = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
  if (w.getDate() !== d.getDate()) w.setDate(0);
  return { text: w.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }), expired: w < new Date(new Date().toDateString()) };
}

/* ---------- Returns: a unit that has come back ----------
   Back in stock (+1) with the reason, or on to the Damage box if it's faulty. Prints a
   RETURNED label (or the damage box label). Any staff member can book a return. */
const RET_REASONS = [["faulty", "Faulty"], ["unwanted", "Unwanted / changed mind"], ["loan", "End of loan / hire"], ["swap", "Swapped for another unit"], ["other", "Other"]];
let rtLast = null; // the last return's label, in case it didn't print: { kind, values, serial }
async function printReturnLabel() {
  if (!rtLast) return;
  if (await doPrint(rtLast.kind, rtLast.values, 1)) { rtLast.printed = true; drawRet(); hideOverlaySoon(1200); }
}
let rt = { serial: "", unit: null, reason: "", dest: "stock", busy: false, msg: "" };
function openReturns() {
  rt = { serial: "", unit: null, reason: "", dest: "stock", busy: false, msg: "" }; serialTyped = "";
  $("#hdrTitle").textContent = "Returns"; show("ret"); poke(); drawRet();
}
$("#goRet").onclick = openReturns;
$("#rtAgain").onclick = printReturnLabel;
$("#rtBtn").onclick = () => { searchTarget = "ret"; serialTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
$("#rtCam").onclick = () => scanWithCamera((c) => retScan(c.trim()));
async function retScan(raw) {
  const code = String(raw || "").trim().replace(/[^\x20-\x7E]/g, "").toUpperCase().slice(0, 40);
  if (code.length < 2) return;
  rt.serial = code; rt.unit = null; rt.msg = "Checking Payaz Stock…"; drawRet(); poke();
  if (!stockLinked()) { rt.msg = "Not signed in to Payaz Stock."; drawRet(); return; }
  try { rt.unit = await withTimeout(S.lookupSerial(code)); rt.msg = ""; }
  catch (e) { rt.msg = "Couldn't check Payaz Stock: " + friendlyError(e); }
  if (rt.serial === code) drawRet();
}
function retProblem() {
  const u = rt.unit;
  if (!rt.serial) return "Scan the unit that has come back.";
  if (rt.msg) return rt.msg;
  if (!u) return `${rt.serial} isn't booked in Payaz Stock, so it can't be booked back. Use Stock to book it in.`;
  if (u.status === "in_stock") return "This unit is already in stock: nothing to book back.";
  if (u.status === "damaged") return `This unit is already in the Damage box${u.damage_ref ? ` (${u.damage_ref})` : ""}.`;
  if (u.status === "off_site") return "This unit is recorded as off site (e.g. a loan). A manager brings it back with Stock → Off site.";
  if (u.status !== "dispatched") return `This unit is recorded as ${u.status}. Ask a manager.`;
  return "";
}
function drawRet() {
  const u = rt.unit, problem = retProblem();
  $("#rtText").innerHTML = rt.serial ? `<b>${esc(rt.serial)}</b>` : '<span class="ph">Scan or tap to type the serial number</span>';
  $("#rtUnit").innerHTML = u ? `<div class="lk-card"><h3>${esc(u.item_name || "Unknown product")}</h3><div class="st ${unitState(u).tone}">${esc(unitState(u).text)}</div>${u.status === "dispatched" ? `<div class="ln">Sent on <b>${esc(u.order_number || "?")}</b> ${esc(shortDate(u.dispatched_at))}</div>` : ""}</div>` : "";
  $("#rtReasons").innerHTML = RET_REASONS.map(([k, t]) => `<button class="chip ${rt.reason === k ? "on" : ""}" data-r="${k}">${t}</button>`).join("");
  $("#rtDest").innerHTML = [["stock", "Back in stock (fine to use again)"], ["damage", "Damage box (faulty / broken)"]].map(([k, t]) => `<button class="chip ${rt.dest === k ? "on" : ""}" data-d="${k}">${t}</button>`).join("");
  $("#rtReasons").querySelectorAll("[data-r]").forEach((b) => (b.onclick = () => { rt.reason = b.dataset.r; rt.dest = rt.reason === "faulty" ? "damage" : "stock"; drawRet(); }));
  $("#rtDest").querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => { rt.dest = b.dataset.d; drawRet(); }));
  $("#rtNote").innerHTML = problem ? `<span style="color:#b3263a;font-weight:700">${esc(problem)}</span>`
    : !rt.reason ? "Choose why it has come back."
    : rt.dest === "damage" ? "It goes back on the books, then straight into the Damage box. The damage box label prints." : "It goes back into stock. A RETURNED label prints to stick on it.";
  $("#rtAgain").style.display = rtLast ? "" : "none";
  if (rtLast) $("#rtAgain").textContent = rtLast.printed ? `Print ${rtLast.serial}'s label again` : `\u26a0 Print ${rtLast.serial}'s label (it didn't print)`;
  $("#rtGo").disabled = !!problem || !rt.reason || rt.busy;
  const reasonText = (RET_REASONS.find(([k]) => k === rt.reason) || [, ""])[1];
  $("#rtPreview").replaceChildren(rt.serial && !problem && rt.reason && rt.dest === "stock" ? makeLabel("returned", { reason: reasonText, serial: rt.serial }).canvas : document.createElement("div"));
}
$("#rtGo").onclick = async () => {
  if (rt.busy || retProblem() || !rt.reason) return;
  const u = rt.unit, serial = rt.serial, order = String(u.order_number || "").trim();
  const reasonText = RET_REASONS.find(([k]) => k === rt.reason)[1];
  if (!navigator.onLine) { overlay("No internet", "Booking a return needs the internet (it changes Payaz Stock).", true); return; }
  rt.busy = true; drawRet();
  overlay("Booking the return…", "", false, true);
  try {
    const r = await withTimeout(S.cancelDispatch(serial, order, `Returned from ${order || "a customer"}: ${reasonText}`));
    if (r.kind !== "returned") throw new Error(r.kind === "not_on_order" ? `It's now recorded as ${serialStatusText(r.unit)}, so nothing was changed.` : "It isn't in Payaz Stock.");
    let log = null, dmgErr = "";
    if (rt.dest === "damage") {
      if (!u.item_id) dmgErr = "Its product isn't known in Payaz Stock, so it was put back in stock: use Damage to log it.";
      else {
        try { log = await withTimeout(S.recordDamage(u.item_id, 1, "broken_component", `Returned from ${order || "a customer"}: ${reasonText}`, serial)); }
        catch (e) { dmgErr = `It's back in stock, but couldn't go into the Damage box: ${friendlyError(e)}. Use Damage to log it.`; }
      }
    }
    rtLast = { kind: log ? "damage" : "returned", values: log ? dmgLabelValues(log) : { reason: reasonText, serial }, serial, printed: false };
    const printed = rtLast.printed = await doPrint(rtLast.kind, rtLast.values, 1);
    const done = log ? `${u.item_name || serial} ${serial} booked back and put in the Damage box (${log.ref_code}).` : `${u.item_name || serial} ${serial} is back in stock${r.newQty !== null && r.newQty !== undefined ? ` (now ${r.newQty})` : ""}.`;
    if (dmgErr || !printed) overlay("Return booked, but check this", [done, dmgErr, printed ? "" : "Its label didn't print. Check the printer, then print it again (here, or later from Returns)."].filter(Boolean).join("\n"), true, false,
      printed ? null : { label: "Print the label again", closeLabel: "Later", run: printReturnLabel });
    else { overlay("Return booked ✓", done, false, true); setTimeout(() => { hideOverlay(); openReturns(); }, 2200); }
  } catch (e) {
    overlay("Couldn't book the return", isNetworkError(e) ? "No answer from Payaz Stock. Check the internet and try again." : friendlyError(e), true);
  } finally { rt.busy = false; if ($("#ret").classList.contains("on") && rt.serial === serial) { rt.unit = await S.lookupSerial(serial).catch(() => rt.unit); drawRet(); } }
};

/* ---------- Tablet check (Settings) ----------
   Printer, scanner, internet, Payaz Stock, things waiting to send and the app version,
   each green / amber / red with the fix written next to it. */
const tc = { scan: "", scanVia: "", net: null, netMs: 0, stock: null, busy: false };
function openCheck() {
  tc.scan = ""; tc.scanVia = "";
  $("#hdrTitle").textContent = "Tablet check"; show("tcheck"); poke();
  runChecks();
}
$("#goTcheck").onclick = openCheck;
$("#tcAgain").onclick = () => runChecks();
function tcScan(code) {
  code = String(code || "").replace(/[^\x20-\x7E]/g, "").trim();
  if (!code) return;
  tc.scan = code.slice(0, 40); tc.scanVia = "scanner"; poke(); drawCheck();
}
async function runChecks() {
  if (tc.busy) return;
  tc.busy = true; tc.net = null; tc.stock = null; drawCheck();
  // Internet: can this tablet reach the Payaz Stock server?
  const t0 = Date.now();
  try {
    if (!navigator.onLine) throw new Error("offline");
    const base = S.serverUrl || "https://payaz-stock.web.app";
    const r = await Promise.race([fetch(`${base}/api/health`, { cache: "no-store" }), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]);
    tc.net = r.ok ? "ok" : "bad"; tc.netMs = Date.now() - t0;
  } catch (e) { tc.net = "bad"; }
  drawCheck();
  // Payaz Stock: can the person signed in read the stock records?
  if (!S.connected) tc.stock = { s: "notconnected" };
  else if (tc.net === "bad") tc.stock = { s: "nonet" };
  else if (!S.person) tc.stock = { s: "nobody" };
  else if (!stockLinked()) tc.stock = { s: "nostaff" };
  else {
    try { await withTimeout(S.lookupSerial("TABLETCHECK"), 10000); tc.stock = { s: "ok" }; }
    catch (e) { tc.stock = { s: "error", text: friendlyError(e) }; }
  }
  tc.busy = false; drawCheck();
  // For the managers' Tablet usage page: what wasn't working on this tablet
  const problems = [
    !printer.connected && "printer", tc.net === "bad" && "internet",
    tc.stock && !["ok", "nonet"].includes(tc.stock.s) && "stock",
    waitingCount() && "queue", APP_VERSION && updateReady() && "version",
  ].filter(Boolean);
  logEv("tablet_check", problems.length ? `Not working: ${problems.join(", ")}` : "All good", { problems });
}
function drawCheck() {
  if (!$("#tcheck").classList.contains("on")) return;
  const rows = [];
  const row = (tone, title, what, steps = [], btns = []) => rows.push({ tone, title, what, steps, btns });
  // 1. Printer
  if (printer.connected) {
    const m = printer.media;
    row("ok", "Label printer", `\u2713 Connected to ${printer.name || "the printer"}${m && m.widthMm && m.lengthMm ? ` \u00b7 ${m.widthMm} \u00d7 ${m.lengthMm} mm labels in` : ""}`, [],
      [{ id: "tcTest", label: "Print a test label", run: async () => { if (await doPrint("all", { order: "12345PZ", sumup: "TEST123", tablet: "TEST456" }, 1)) setTimeout(hideOverlay, 1200); } }]);
  } else {
    row("bad", "Label printer", "\u2717 Not connected", [
      "Switch the printer on (hold its power button until the light comes on). Charge it if the light is red or it won't switch on.",
      "Tap Connect printer here and choose the printer: its name starts with T0.",
      "If it isn't in the list: open Android Settings \u2192 Bluetooth. If the printer is listed there, tap \u2699 next to it and Forget it (the app connects to it by itself), then try again.",
      "Still nothing? Switch the printer off and on, then tap Printer not in the list?",
    ], [{ id: "tcConnect", label: "Connect printer", run: () => chooseFrom(false) }, { id: "tcAll", label: "Printer not in the list?", run: () => chooseFrom(true) }]);
  }
  // 2. Scanner
  if (tc.scan) row("ok", "Barcode scanner", `\u2713 Working: read ${tc.scan}${tc.scanVia === "camera" ? " (with the camera)" : ""}`);
  else row("warn", "Barcode scanner", "Scan any barcode now to test it", [
    "Nothing happens when you scan? Open Android Settings \u2192 Bluetooth: the scanner should say Connected.",
    "One scanner works with one tablet at a time: switch Bluetooth off on the other tablet, or use that tablet's own scanner.",
    "Not connected: tap \u2699 next to the scanner \u2192 Forget, put the scanner in pairing mode (see its manual), then Pair new device and choose it.",
    "Charge the scanner: a low battery makes it drop out, especially when the printer is connected too.",
    "Until it's fixed, use \ud83d\udcf7 Camera on any scan screen.",
  ], [{ id: "tcCam", label: "\ud83d\udcf7 Test the camera", run: () => scanWithCamera((c) => { tc.scan = String(c || "").trim().slice(0, 40); tc.scanVia = "camera"; drawCheck(); }) }]);
  // 3. Internet
  if (tc.net === null) row("wait", "Internet", "Checking\u2026");
  else if (tc.net === "ok") row(tc.netMs > 4000 ? "warn" : "ok", "Internet", tc.netMs > 4000 ? `Connected, but slow (${(tc.netMs / 1000).toFixed(1)} s to answer)` : "\u2713 Connected to Payaz Stock's server",
    tc.netMs > 4000 ? ["Move nearer the Wi-Fi router, or switch Wi-Fi off and on in the tablet's quick settings."] : []);
  else row("bad", "Internet", "\u2717 Can't reach Payaz Stock", [
    "Swipe down from the top of the screen and check Wi-Fi is on and connected to the workshop Wi-Fi.",
    "Switch Wi-Fi off and on again, then tap Check again.",
    "Labels still print without internet: what you do is saved on the tablet and sent when it's back.",
  ]);
  // 4. Payaz Stock
  const st = tc.stock;
  if (!st) row("wait", "Payaz Stock", "Checking\u2026");
  else if (st.s === "ok") row("ok", "Payaz Stock", `\u2713 Connected and signed in as ${S.person ? S.person.name : "you"}${S.items && S.items.length ? ` \u00b7 ${S.items.length} stock items loaded` : ""}`);
  else if (st.s === "notconnected") row("bad", "Payaz Stock", "\u2717 This tablet isn't connected to Payaz Stock yet", [
    "Tap your name at the top (Switch), then Add me.",
    "Sign in once with a Payaz Stock email and password and choose a PIN. That connects the tablet for everyone.",
  ]);
  else if (st.s === "nonet") row("warn", "Payaz Stock", "Can't check without internet", ["Fix the internet first (above), then tap Check again."]);
  else if (st.s === "nobody") row("warn", "Payaz Stock", "Nobody is signed in", ["Tap Switch at the top, tap your name and enter your PIN."]);
  else if (st.s === "nostaff") row("bad", "Payaz Stock", "\u2717 Signed in, but not allowed to use Payaz Stock", [
    "This person's account may be switched off. A manager can check it on the Payaz Stock website (Staff).",
    "Then sign out (Switch) and sign in again.",
  ]);
  else row("bad", "Payaz Stock", `\u2717 Couldn't read Payaz Stock: ${st.text || "no answer"}`, [
    tc.net === "bad" ? "Fix the internet first (above)." : "Tap Check again in a minute.",
    "Still failing? Tap Switch, sign out, and sign in again with your PIN. If it asks for a password, sign in with your Payaz Stock email and password.",
  ]);
  // 5. Waiting to send
  const q = waitingCount();
  if (q) row("warn", "Waiting to send", `${q} record${q === 1 ? "" : "s"} waiting to go to Payaz Stock`, ["They send by themselves when the internet is back. Tap Send now to try straight away."],
    [{ id: "tcSend", label: "Send now", run: async () => { await sendWaiting(); drawCheck(); } }]);
  else row("ok", "Waiting to send", "\u2713 Nothing waiting: everything is in Payaz Stock");
  // 6. App version
  if (!APP_VERSION) row("ok", "App version", "Test copy (no version number)");
  else if (updateReady()) row("warn", "App version", `Version 1.0.${APP_VERSION}: update 1.0.${update.latest} is ready`, ["Tap Update now, then Open and Install. Settings, sign-ins and PINs are kept."],
    [{ id: "tcUpd", label: "Update now", run: startUpdate }]);
  else row("ok", "App version", `\u2713 Version 1.0.${APP_VERSION}${update.checked ? ", the latest" : ""}`);

  const bad = rows.filter((r) => r.tone === "bad").length, warn = rows.filter((r) => r.tone === "warn" && r.title !== "Barcode scanner").length;
  const sum = $("#tcSum");
  sum.textContent = tc.busy ? "Checking\u2026" : bad ? `${bad} thing${bad === 1 ? "" : "s"} to fix` : warn ? "Working, with something to check" : tc.scan ? "All good \u2713" : "All good: scan a barcode to test the scanner";
  sum.className = "tc-sum" + (tc.busy ? "" : bad ? " bad" : !warn ? " ok" : "");
  const sign = { ok: "\u2713", bad: "!", warn: "!", wait: "\u2026" };
  $("#tcRows").innerHTML = rows.map((r, i) => `<div class="tc-row ${r.tone}"><div class="dot">${sign[r.tone]}</div><div><h4>${esc(r.title)}</h4><div class="what">${esc(r.what)}</div>${r.steps.length ? `<ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}</div><div class="btns">${r.btns.map((b) => `<button class="chip${/Connect|Update|Send/.test(b.label) ? " primary" : ""}" data-tc="${b.id}">${esc(b.label)}</button>`).join("")}</div></div>`).join("");
  rows.forEach((r) => r.btns.forEach((b) => { const el = $(`[data-tc="${b.id}"]`); if (el) el.onclick = b.run; }));
}

/* ---------- printer status ---------- */
function drawPrinter() {
  const ok = printer.connected;
  $("#pill").textContent = ok ? "Printer connected" : "Connect printer";
  $("#pill").className = "pill " + (ok ? "ok" : "bad");
  const st = $("#pStatus");
  st.textContent = ok ? `✓ Connected to ${printer.name}` : "✗ Not connected";
  st.className = "status " + (ok ? "ok" : "bad");
  $("#connectBtn").textContent = ok ? "Choose a different printer" : "Connect printer";
  $("#disconnectBtn").style.display = ok ? "" : "none";
  if ($("#tcheck").classList.contains("on")) drawCheck();
}
printer.onchange = drawPrinter;
$("#pill").onclick = async () => {
  if (printer.connected) { openSettings(); return; }
  overlay("Connecting…", "", false, true);
  try { await connectFromTap(); hideOverlay(); }
  catch (e) { connectError(e); }
};
$("#connectBtn").onclick = () => chooseFrom(false);
$("#allDevicesBtn").onclick = () => chooseFrom(true);
$("#disconnectBtn").onclick = () => printer.disconnect();
$("#testBtn").onclick = async () => {
  if (await doPrint("all", { order: "12345PZ", sumup: "TEST123", tablet: "TEST456" }, 1)) setTimeout(hideOverlay, 1200);
};
// Reconnect quietly to the printer used last time.
printer.findKnown().catch(() => {}).finally(drawPrinter);
// In the app, also reconnect when it comes back to the front.
document.addEventListener("visibilitychange", () => {
  if (NATIVE && document.visibilityState === "visible" && !printer.connected && printer.known) printer.findKnown().catch(() => {});
});

/* ---------- overlay ---------- */
let ovSeq = 0;
function overlay(msg, sub, isErr, noBtn, alt) {
  ovSeq++;
  $("#ovMsg").textContent = msg; $("#ovSub").textContent = sub || "";
  $("#ovBox").classList.toggle("err", !!isErr);
  $("#ovBtn").style.display = noBtn ? "none" : ""; $("#overlay").classList.add("on");
  $("#ovBtn").textContent = alt ? alt.closeLabel || "Cancel" : "OK";
  $("#ovAlt").style.display = alt ? "" : "none";
  if (alt) { $("#ovAlt").textContent = alt.label; $("#ovAlt").onclick = () => { hideOverlay(); alt.run(); }; }
  const second = alt && alt.second;
  $("#ovAlt2").style.display = second ? "" : "none";
  if (second) { $("#ovAlt2").textContent = second.label; $("#ovAlt2").onclick = () => { hideOverlay(); second.run(); }; }
  const third = alt && alt.third;
  $("#ovAlt3").style.display = third ? "" : "none";
  if (third) { $("#ovAlt3").textContent = third.label; $("#ovAlt3").onclick = () => { hideOverlay(); third.run(); }; }
}
function hideOverlay() { $("#overlay").classList.remove("on"); }
/** Hide this message after a moment, unless a newer one (e.g. a problem) has replaced it. */
function hideOverlaySoon(ms) { const seq = ovSeq; setTimeout(() => { if (seq === ovSeq) hideOverlay(); }, ms); }
$("#ovBtn").onclick = hideOverlay;

/* ---------- settings screen ---------- */
const PRESETS = [[40, 30], [40, 40], [40, 60], [50, 30], [50, 50], [50, 80]];
function openSettings() { $("#hdrTitle").textContent = "Settings"; show("settings"); drawSettings(); drawPrinter(); drawPeopleSettings(); drawThisTablet(); }
function drawSettings() {
  $("#wmm").textContent = settings.widthMm + " mm";
  $("#hmm").textContent = settings.heightMm + " mm";
  $("#dens").textContent = settings.density;
  $("#rotVal").textContent = settings.rotate ? "ON" : "OFF";
  document.querySelectorAll("#setOrient [data-so]").forEach((b) => b.classList.toggle("on", b.dataset.so === settings.stockOrient));
  document.querySelectorAll("[data-sc]").forEach((b) => b.classList.toggle("on", b.dataset.sc === settings.stockCode));
  $("#sizeChips").innerHTML = PRESETS.map(([w, h]) =>
    `<button class="chip ${w == settings.widthMm && h == settings.heightMm ? "on" : ""}" data-w="${w}" data-h="${h}">${w} × ${h} mm</button>`).join("");
  // 50 x 80 mm: stock labels print landscape (across the label); other sizes upright
  $("#sizeChips").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    const tall = +b.dataset.w === 50 && +b.dataset.h === 80;
    saveSettings({ widthMm: +b.dataset.w, heightMm: +b.dataset.h, stockOrient: tall ? (settings.stockOrient === "left" ? "left" : "right") : "upright" });
  }));
}
document.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => {
  const [k, d] = b.dataset.d.split(":"); saveSettings({ [k]: +settings[k] + +d });
}));
$("#rotBtn").onclick = () => saveSettings({ rotate: !settings.rotate });
// Stock label orientation: in Settings and on the stock label pop-up
document.querySelectorAll("[data-so]").forEach((b) => (b.onclick = () => {
  saveSettings({ stockOrient: b.dataset.so });
  if ($("#sheet").classList.contains("on")) drawSheet();
}));
document.querySelectorAll("[data-sc]").forEach((b) => (b.onclick = () => saveSettings({ stockCode: b.dataset.sc })));
$("#reloadBtn").onclick = () => location.reload();

document.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => openMode(b.dataset.go)));
$("#goStock").onclick = () => { pickForTake = false; dmg = dmgFresh(); if (!takeItem) setJob(""); openStock("take"); };
$("#goDamage").onclick = () => { pickForTake = false; takeItem = null; takeMode = "damage"; dmg = dmgFresh(); openStock("take"); };
$("#goStockLabel").onclick = () => { pickForTake = false; openStock("labels"); };
$("#goLog").onclick = openLog;
$("#goProd").onclick = () => openProd();

/* ---------- stock (linked to the Payaz Stock app) ---------- */
let stockSearch = "", stockReady = false, sheetItem = null, sheetCopies = 1;
let stockView = "take", pickForTake = false; // "take" = Stock button, "labels" = Stock Label button
S.watch(() => { stockReady = true; if ($("#stock").classList.contains("on")) openStock(); refreshSpotDue(); });

async function openStock(view = stockView) {
  stockView = view;
  $("#hdrTitle").textContent = pickForTake ? (takeMode === "damage" ? "Choose the damaged item" : "Choose an item to count") : view === "take" ? (takeMode === "damage" ? "Log damage" : "Stock") : "Stock Label";
  show("stock"); poke();
  const signedIn = S.user && S.isStaff;
  if (!signedIn) { showWho(); return; }
  const showTake = signedIn && view === "take" && !pickForTake;
  $("#takeMain").style.display = showTake ? "flex" : "none";
  $("#stockMain").style.display = signedIn && !showTake ? "flex" : "none";
  $("#stCustom").style.display = pickForTake ? "none" : "";
  if (!signedIn) return;
  $("#stWho").textContent = `Signed in as ${S.userName}`;
  if (!S.items.length) await refreshStock();
  else {
    drawStock();
    freshStock().then((changed) => {
      if (stockStale) drawStock();
      if (!changed || !$("#stock").classList.contains("on")) return;
      drawStock();
      if (!takeItem && ["take", "add", "remove"].includes(takeMode)) drawTake();
    });
  }
  if (showTake) drawTake();
}
async function refreshStock() {
  overlay("Loading stock…", "", false, true);
  try { await S.refresh(); stockStale = false; hideOverlay(); }
  catch (e) { stockStale = true; overlay("Couldn't load stock", friendlyError(e), true); }
  drawStock();
}
function setStockSearch(v) { stockSearch = v.slice(0, 40); drawStock(); poke(); }
function stockMatches() {
  const q = stockSearch.trim().toLowerCase();
  if (!q) return S.items;
  return S.items.filter((i) => [i.name, i.SKU, i.barcode, i.location, i.category].some((v) => (v || "").toLowerCase().includes(q)));
}
function drawStock() {
  const rows = stockMatches(), shown = rows.slice(0, 300);
  $("#stSearchText").innerHTML = stockSearch ? `<b>${esc(stockSearch)}</b>` : '<span class="ph">Scan an item, or tap to search name, SKU or location</span>';
  $("#stClear").style.display = stockSearch ? "" : "none";
  $("#stCount").textContent = stockSearch ? `${rows.length} of ${S.items.length} items` : `${S.items.length} items`;
  if (stockStale && S.items.length) $("#stCount").textContent += " \u00b7 \u26a0 couldn't update, so figures may be old";
  $("#stBody").innerHTML = shown.map((i) => `<tr class="row stockrow" data-id="${esc(i.id)}"><td>${esc(i.name || "-")}<small>${esc(i.category || "")}${i.is_discontinued ? " · discontinued" : ""}</small></td>` +
    `<td>${esc(S.labelCode(i))}</td><td>${esc(i.location || "-")}</td><td>${i.quantity_on_hand ?? "-"}</td></tr>`).join("");
  $("#stEmpty").textContent = rows.length ? (rows.length > shown.length ? `Showing the first ${shown.length}. Search to narrow it down.` : "")
    : S.items.length ? "Nothing matches that search." : stockStale ? "Couldn't load the stock list. Check the internet, then tap \u21bb." : "No items in the stock app yet. Tap + New item.";
  $("#stBody").querySelectorAll("tr").forEach((tr) => (tr.onclick = () => {
    const item = S.items.find((i) => i.id === tr.dataset.id);
    if (pickForTake) { pickForTake = false; stockSearch = ""; openStock("take"); takeFound(item, false); }
    else openSheet(item);
  }));
}
// A scan on the stock screen: open that item, or offer to add it.
async function stockScan(code) {
  if (!code) return;
  // Barcode / SKU, or the product a booked-in serial number belongs to
  const found = await findCode(code);
  if (found === undefined) return;
  if (found) {
    stockSearch = ""; drawStock();
    if (pickForTake) { pickForTake = false; openStock("take"); takeFound(found.item, true); return; }
    openSheet(found.item, found.unit ? `Serial <b>${esc(found.unit.serial_number)}</b>: ${esc(serialStatusText(found.unit))}` : "");
    return;
  }
  setStockSearch(code);
  if (!stockMatches().length)
    overlay("Not in the stock app", `Nothing has the code ${code}.`, false, false, { label: "Add it as a new item", run: () => openNewItem({ barcode: code }) });
}
const stockLabelValues = (i) => ({ name: i.name || "", location: i.location || "", code: S.labelCode(i) });

// Item pop-up: print its label
const serialStatusText = (u) => u.status === "in_stock" ? "in stock" : u.status === "off_site" ? `off site${u.off_site_reason ? ` (${OFF_SITE_REASONS[u.off_site_reason]})` : ""}` : u.status === "dispatched" ? `sent on order ${u.order_number || "?"}` : u.status;
function openSheet(item, note = "") {
  if (!item) return;
  sheetItem = item; sheetCopies = 1;
  $("#shName").textContent = item.name || "(no name)";
  $("#shPic").style.display = item.image_url ? "" : "none";
  $("#shPic").style.backgroundImage = item.image_url ? `url("${item.image_url}")` : "";
  $("#shMeta").innerHTML = `SKU <b>${esc(item.SKU || "-")}</b>${item.barcode ? ` · Barcode <b>${esc(item.barcode)}</b>` : ""}<br>` +
    `Location <b>${esc(item.location || "-")}</b> · In stock <b>${item.quantity_on_hand ?? "-"}</b>${item.category ? ` · ${esc(item.category)}` : ""}` +
    (note ? `<br>${note}` : "");
  drawSheet(); $("#sheet").classList.add("on"); poke();
}
function drawSheet() {
  $("#shCopies").textContent = sheetCopies;
  document.querySelectorAll("#shOrient [data-so]").forEach((b) => b.classList.toggle("on", b.dataset.so === settings.stockOrient));
  const lbl = makeLabel("stock", stockLabelValues(sheetItem));
  $("#shPrev").replaceChildren(lbl.canvas, ...thinWarning(lbl.thinBars));
}
const closeSheet = () => $("#sheet").classList.remove("on");
$("#shClose").onclick = closeSheet;
$("#sheet").onclick = (e) => { if (e.target.id === "sheet") closeSheet(); };
$("#shMinus").onclick = () => { sheetCopies = Math.max(1, sheetCopies - 1); drawSheet(); };
$("#shPlus").onclick = () => { sheetCopies = Math.min(50, sheetCopies + 1); drawSheet(); };
$("#shPrint").onclick = async () => {
  if (await doPrint("stock", stockLabelValues(sheetItem), sheetCopies)) setTimeout(() => { hideOverlay(); closeSheet(); }, 1100);
};
$("#shEdit").onclick = () => { const item = sheetItem; closeSheet(); openEditItem(item); };

// Sign in / out
$("#stSignOut").onclick = () => lockNow();
$("#stRefresh").onclick = refreshStock;
$("#stClear").onclick = () => setStockSearch("");
$("#stSearchBtn").onclick = () => { searchTarget = "stock"; drawTyper(); $("#typer").classList.add("on"); };
$("#stNew").onclick = () => openNewItem({});
$("#stCustom").onclick = () => openMode("stock");

/* ---------- spot check: a small blind count (Payaz Stock's spot checks) ---------- */
// The counter is never shown what the system expects. A count that doesn't match is
// counted again; a big difference adds a deeper count; managers see the results in
// Payaz Stock and decide what to do about differences.
let spot = { check: null, count: 0, scanned: [], attempt: 1, first: null, msg: null, busy: false, status: null, exp: null };
// Serial items with lots of units (more than SPOT.sampleOver): the boxes are counted
// (a typed total), then any 30 serials are scanned and checked against the system.
// If most were scanned at the last check too, 10 more different ones are asked for.
const fresh = () => ({ count: 0, scanned: [], attempt: 1, first: null, msg: null, busy: false, exp: null });
const spotList = () => spot.check ? [...spot.check.item_ids, ...(spot.check.deep_item_ids || [])] : [];
const spotCurrentId = () => spotList().find((id) => !(spot.check.results || {})[id]);
const spotItem = (id) => S.items.find((i) => i.id === id) || { id, name: "(item no longer in stock app)" };

async function refreshSpotDue() {
  if (!(S.user && S.isStaff && S.spotStatus)) { $("#spotBtn").style.display = "none"; return; }
  try { spot.status = await S.spotStatus(); spot.unknown = false; } catch (e) { spot.status = null; spot.unknown = true; }
  $("#spotBtn").style.display = spot.status && spot.status.due ? "" : "none";
  $("#spotBtn").textContent = spot.status && spot.status.open && spot.status.open.status !== "requested" ? "Finish the spot check" : "Spot check due";
}
$("#spotBtn").onclick = async () => {
  pickForTake = false; await openStock("take");
  if (takeItem && !(await takeSave(true))) return;
  takeMode = "spot"; drawTake();
};

async function spotLoad(id) {
  spot.exp = { forId: id, loading: true };
  try {
    const e = await S.spotExpected(id);
    const sampled = e.serials && e.expected > S.SPOT.sampleOver;
    const prev = sampled ? new Set(await S.lastSpotSample(id, spot.check.id)) : new Set();
    spot.exp = { forId: id, ...e, sampled, prev, phase: sampled ? "total" : "count", sample: [], need: sampled ? Math.min(S.SPOT.sample, e.expected) : 0, more: false, totals: [] };
  } catch (err) {
    spot.exp = null; overlay("Couldn't load the item", friendlyError(err), true);
  }
  drawTake();
}

function drawSampled(card, item, head) {
  const x = spot.exp;
  if (x.phase === "total") {
    card.innerHTML = `${head}
      <div class="meta">Step 1 of 2: count the boxes on the shelf and enter the total. (Then you'll scan some serials.)</div>
      <div class="counter"><button id="spMinus">&minus;</button><button class="num" id="spNum"><small>BOXES</small><b>${spot.count}</b></button><button id="spPlus">+</button></div>
      ${spot.msg ? `<div class="bookmsg ${spot.msg.tone}">${spot.msg.text}</div>` : ""}
      <div class="takebtns"><button class="print" id="spOk">NEXT</button></div>`;
    $("#spMinus").onclick = () => { spot.count = Math.max(0, spot.count - 1); drawTake(); poke(); };
    $("#spPlus").onclick = () => { spot.count++; drawTake(); poke(); };
    $("#spNum").onclick = () => { searchTarget = "spot"; drawTyper(); $("#typer").classList.add("on"); };
    $("#spOk").onclick = spotTotalDone;
    return;
  }
  const okN = x.sample.filter((v) => v.ok).length, enough = x.sample.length >= x.need;
  card.innerHTML = `${head}
    <div class="meta">Step 2 of 2: scan the serial number on <b>${x.need}</b> boxes (any boxes)${x.more ? ", <b>not</b> ones checked last time" : ""}.</div>
    <div class="spotcount">${x.sample.length} / ${x.need}</div>
    <div class="spotserials">${x.sample.map((v) => `<span style="${v.ok ? "" : "background:#fde7e9;color:#b3263a"}" title="${esc(v.why || "")}">${v.ok ? "\u2713" : "\u26a0"} ${esc(v.sn)}</span>`).join("")}</div>
    <div class="meta">${okN} on the system${x.sample.length - okN ? ` · <b style="color:#b3263a">${x.sample.length - okN} problem${x.sample.length - okN === 1 ? "" : "s"}</b>` : ""}</div>
    ${spot.msg ? `<div class="bookmsg ${spot.msg.tone}">${spot.msg.text}</div>` : ""}
    <div class="takebtns"><button class="ghost cam" id="spCam" style="min-height:70px">&#128247; Camera</button>
      ${enough ? "" : `<button class="ghost" id="spFewer" style="min-height:70px">Finish with fewer</button>`}
      <button class="print" id="spOk" ${enough && !spot.busy ? "" : "disabled"}>DONE</button></div>`;
  $("#spCam").onclick = () => scanWithCamera((code) => spotScan(code.trim()));
  $("#spOk").onclick = spotSampleDone;
  if (!enough) $("#spFewer").onclick = () => overlay("Finish with fewer?", `${x.sample.length} of ${x.need} scanned. The report will say so.`, false, false, { label: "Finish", run: spotSampleDone });
}

function spotTotalDone() {
  const x = spot.exp;
  if (spot.count !== x.expected && spot.attempt === 1) {
    spot = { ...spot, first: spot.count, attempt: 2, count: 0, msg: { tone: "bad", text: "That doesn't match what's recorded. Please count the boxes again carefully." } };
    drawTake(); return;
  }
  x.totals = spot.first === null ? [spot.count] : [spot.first, spot.count];
  x.phase = "sample"; spot.msg = null; drawTake(); poke();
}

async function spotSampleScan(sn) {
  const x = spot.exp;
  if (x.sample.some((v) => v.sn === sn)) { spot.msg = { tone: "bad", text: `${esc(sn)} already scanned.` }; drawTake(); return; }
  if (x.more && x.prev.has(sn)) { spot.msg = { tone: "bad", text: `${esc(sn)} was checked last time: pick a different box.` }; drawTake(); return; }
  let ok = x.serials.includes(sn), why = "";
  if (!ok) {
    const u = await S.lookupSerial(sn).catch(() => null);
    why = !u ? "not booked in" : u.item_id !== spot.exp.forId ? `booked in as ${u.item_name}` : u.status === "dispatched" ? `recorded as sent on order ${u.order_number}` : `recorded as ${u.status}`;
  }
  x.sample.push({ sn, ok, why });
  spot.msg = ok ? { tone: "good", text: `\u2713 ${esc(sn)} is on the system` } : { tone: "bad", text: `\u26a0 ${esc(sn)}: ${esc(why)}. Put it aside for a manager.` };
  // Reached the number: if most were also scanned last time, ask for some different ones
  if (x.sample.length >= x.need && !x.more && x.prev.size) {
    const repeat = x.sample.filter((v) => x.prev.has(v.sn)).length;
    if (repeat > x.need / 2) {
      x.more = true; x.need += S.SPOT.sampleMore;
      spot.msg = { tone: "bad", text: `Most of these were checked last time. Please scan ${S.SPOT.sampleMore} more <b>different</b> boxes.` };
    }
  }
  drawTake(); poke();
}

async function spotSampleDone() {
  if (spot.busy) return;
  const id = spotCurrentId(), item = spotItem(id), x = spot.exp;
  spot.busy = true; drawTake();
  try {
    const final = x.totals[x.totals.length - 1], diff = final - x.expected, cost = Number((x.item || item).unit_cost) || 0;
    const flagged = x.sample.filter((v) => !v.ok);
    await S.saveSpotResult(spot.check.id, id, {
      name: item.name || "", sku: item.SKU || "", location: item.location || "", serial: true, sampled: true,
      expected: x.expected, counts: x.totals, final, diff, unit_cost: cost, value: Math.round(diff * cost * 100) / 100,
      missing: [], extra: flagged.map((v) => v.sn), extra_why: Object.fromEntries(flagged.map((v) => [v.sn, v.why])),
      sample: x.sample.map((v) => v.sn), sample_target: x.need, sample_ok: x.sample.length - flagged.length, recount: x.totals.length > 1,
    });
    const ok = !diff && !flagged.length;
    await spotAdvance(id, item, ok, diff, cost, [], flagged.map((v) => v.sn));
  } catch (e) {
    spot.busy = false; overlay("Couldn't save the count", friendlyError(e), true); drawTake();
  }
}

function drawSpot(card) {
  const c = spot.check;
  if (!c) {
    const st = spot.status, open = st && st.open;
    card.innerHTML = `<h2>Spot check</h2>
      <div class="meta" style="line-height:1.5">A quick count of about ${S.SPOT.items} items picked at random, including some tablets and card readers.
      You won't be shown how many there should be: just count what's there. If a count doesn't match, you'll be asked to count it again.</div>
      <div class="bookmsg ${st && st.due ? "bad" : ""}">${open ? (open.status === "requested" ? `Requested by ${esc(open.requested_by_name || "a manager")}.` : `Started by ${esc(open.started_by_name || "")}: carry on where it was left.`) : st && st.due ? "A spot check is due (1st and 15th of the month)." : spot.unknown ? "Couldn't check whether one is due (no answer from Payaz Stock)." : "Not due yet: you can still do one."}</div>
      <div class="takebtns"><button class="print" id="spStart">${open && open.status !== "requested" ? "CARRY ON" : "START SPOT CHECK"}</button></div>`;
    $("#spStart").onclick = spotStart;
    return;
  }
  if (c.status === "finished") {
    const s = c.summary || {};
    const text = c.outcome === "green" ? "✓ All correct. Thank you!" : c.outcome === "amber" ? "Small differences found. Managers have been told." : "Big differences found. Managers have been told.";
    const wrong = spotList().map((id) => c.results[id]).filter((x) => x && (x.diff || (x.missing || []).length || (x.extra || []).length));
    card.innerHTML = `<h2>Spot check finished</h2>
      <div class="spotres ${c.outcome}">${text}${c.over ? " Some items had more than recorded." : ""}</div>
      <div class="meta">${s.counted || 0} items counted · ${s.correct || 0} correct${s.short ? ` · ${s.short} short` : ""}${s.over ? ` · ${s.over} over` : ""}</div>
      ${wrong.length ? `<div class="meta" style="line-height:1.6">${wrong.map((x) => `<b>${esc(x.name)}</b>: ${x.diff < 0 ? `${-x.diff} short` : x.diff > 0 ? `${x.diff} over` : `${(x.extra || []).length + (x.missing || []).length} serial problem${(x.extra || []).length + (x.missing || []).length === 1 ? "" : "s"}`}${(x.missing || []).length ? ` (missing ${x.missing.map(esc).join(", ")})` : ""}${(x.extra || []).length ? ` (${x.extra.map(esc).join(", ")}: put aside for a manager)` : ""}`).join("<br>")}</div>` : ""}
      <div class="takebtns"><button class="print" id="spDone">DONE</button></div>`;
    $("#spDone").onclick = () => { spot = { ...spot, check: null, msg: null }; setJob(""); refreshSpotDue(); drawTake(); };
    return;
  }
  const id = spotCurrentId(), item = spotItem(id), serial = item.tracking_type === "serial";
  const main = c.item_ids.length, deep = (c.deep_item_ids || []).length;
  const pos = spotList().indexOf(id) + 1;
  const head = `<div class="meta">${pos <= main ? `Item ${pos} of ${main}` : `Deeper count: item ${pos - main} of ${deep}`}${spot.attempt === 2 ? " · <b style=\"color:#b3263a\">COUNT AGAIN</b>" : ""}</div>
    <h2>${esc(item.name || "")}</h2>
    <div class="meta">SKU ${esc(item.SKU || "-")} · Location <b>${esc(item.location || "-")}</b></div>`;
  if (!spot.exp || spot.exp.forId !== id) {
    card.innerHTML = `${head}<div class="meta">Loading\u2026</div>`;
    if (!spot.exp || spot.exp.forId !== id) spotLoad(id);
    return;
  }
  if (spot.exp.loading) { card.innerHTML = `${head}<div class="meta">Loading\u2026</div>`; return; }
  if (spot.exp.sampled) { drawSampled(card, item, head); return; }
  card.innerHTML = `${head}
    <div class="meta">${serial ? "Scan the serial number on every unit you can find." : "Scan each unit (or its shelf label once per unit), or use + / −."}</div>
    ${serial ? `<div class="spotcount">${spot.scanned.length}</div><div class="spotserials">${spot.scanned.map((x) => `<span>${esc(x)}</span>`).join("")}</div>`
      : `<div class="counter"><button id="spMinus">&minus;</button><button class="num" id="spNum"><small>COUNTED</small><b>${spot.count}</b></button><button id="spPlus">+</button></div>`}
    ${spot.msg ? `<div class="bookmsg ${spot.msg.tone}">${spot.msg.text}</div>` : ""}
    <div class="takebtns"><button class="ghost cam" id="spCam" style="min-height:70px">&#128247; Camera</button><button class="print" id="spOk" ${spot.busy ? "disabled" : ""}>DONE COUNTING</button></div>`;
  if (!serial) {
    $("#spMinus").onclick = () => { spot.count = Math.max(0, spot.count - 1); drawTake(); poke(); };
    $("#spPlus").onclick = () => { spot.count++; drawTake(); poke(); };
    $("#spNum").onclick = () => { searchTarget = "spot"; drawTyper(); $("#typer").classList.add("on"); };
  }
  $("#spCam").onclick = () => scanWithCamera((code) => spotScan(code.trim()));
  $("#spOk").onclick = spotDone;
}

async function spotStart() {
  overlay("Starting the spot check…", "", false, true);
  try {
    const st = await S.spotStatus(); spot.status = st;
    spot.check = st.open && st.open.status !== "requested" ? st.open : await S.startSpotCheck(st.open && st.open.status === "requested" ? st.open : null);
    if (!S.items.length) await S.refresh();
    spot = { ...spot, ...fresh() };
    hideOverlay(); refreshSpotDue();
  } catch (e) { overlay("Couldn't start the spot check", friendlyError(e), true); }
  drawTake();
}

function spotScan(code) {
  if (!spot.check || spot.check.status === "finished" || !code) return;
  const item = spotItem(spotCurrentId()), product = S.findByCode(code);
  if (spot.exp && spot.exp.sampled && spot.exp.forId === item.id) {
    if (product) { spot.msg = { tone: "bad", text: product.id === item.id ? (spot.exp.phase === "total" ? "Count the boxes and enter the number, then scan serials." : "That's the product barcode. Scan the serial number (S/N).") : `That's ${esc(product.name)}. This check is counting ${esc(item.name)}.` }; drawTake(); return; }
    if (spot.exp.phase === "total") { spot.msg = { tone: "bad", text: "First count the boxes and press NEXT. Then scan serials." }; drawTake(); return; }
    spotSampleScan(S.normaliseSerial(code)); return;
  }
  if (item.tracking_type === "serial") {
    if (product) { spot.msg = { tone: "bad", text: product.id === item.id ? "That's the product barcode. Scan the serial number (S/N) on each unit." : `That's ${esc(product.name)}. This check is counting ${esc(item.name)}.` }; drawTake(); return; }
    const sn = S.normaliseSerial(code);
    if (spot.scanned.includes(sn)) { spot.msg = { tone: "bad", text: `${esc(sn)} already scanned.` }; drawTake(); return; }
    spot.scanned.push(sn); spot.msg = { tone: "good", text: `✓ ${esc(sn)}` };
  } else if (product && product.id === item.id) {
    spot.count++; spot.msg = null;
  } else {
    spot.msg = { tone: "bad", text: product ? `That's ${esc(product.name)}. This check is counting ${esc(item.name)}.` : `${esc(code)} isn't this item's barcode.` };
  }
  drawTake(); poke();
}

async function spotDone() {
  if (spot.busy) return;
  const id = spotCurrentId(), item = spotItem(id), serial = item.tracking_type === "serial";
  spot.busy = true; drawTake();
  try {
    const exp = await S.spotExpected(id);
    let counted, missing = [], extra = [];
    if (serial) {
      counted = spot.scanned.length;
      missing = exp.serials.filter((x) => !spot.scanned.includes(x));
      extra = spot.scanned.filter((x) => !exp.serials.includes(x));
    } else counted = spot.count;
    const ok = serial ? !missing.length && !extra.length : counted === exp.expected;
    if (!ok && spot.attempt === 1) {
      // Count again, without saying by how much it was out
      spot = { ...spot, first: counted, attempt: 2, count: 0, scanned: [], busy: false, msg: { tone: "bad", text: "That doesn't match what's recorded. Please count it again carefully." } };
      drawTake(); return;
    }
    const cost = Number((exp.item || item).unit_cost) || 0, diff = counted - exp.expected;
    await S.saveSpotResult(spot.check.id, id, {
      name: item.name || "", sku: item.SKU || "", location: item.location || "", serial,
      expected: exp.expected, counts: spot.first === null ? [counted] : [spot.first, counted], final: counted, diff,
      unit_cost: cost, value: Math.round(diff * cost * 100) / 100, missing, extra, recount: spot.attempt === 2,
    });
    await spotAdvance(id, item, ok, diff, cost, missing, extra);
    return;
  } catch (e) {
    spot.busy = false; overlay("Couldn't save the count", friendlyError(e), true);
  }
  drawTake();
}

/** After an item is saved: note it, then the next item, a deeper count, or finish. */
async function spotAdvance(id, item, ok, diff, cost, missing, extra) {
  try {
    spot.check.results = { ...(spot.check.results || {}), [id]: { name: item.name, location: item.location, serial: item.tracking_type === "serial", diff, value: diff * cost, missing, extra } };
    takeSession.unshift({ name: item.name, what: ok ? "Spot check: correct" : `Spot check: ${diff < 0 ? `${-diff} short` : diff > 0 ? `${diff} over` : `${extra.length} serial problem${extra.length === 1 ? "" : "s"}`}`, time: hhmm(), bad: !ok });
    spot = { ...spot, ...fresh() };
    if (!spotCurrentId()) {
      const sev = S.spotSeverity(spot.check.results);
      if (sev.outcome === "red" && spot.check.status === "counting") {
        spot.check = await S.addDeepCount(spot.check);
        spot.msg = { tone: "bad", text: `Big difference found. Please count ${spot.check.deep_item_ids.length} more items.` };
      }
      if (!spotCurrentId()) {
        spot.check = await S.finishSpotCheck(spot.check);
        refreshSpotDue();
      }
    }
  } catch (e) {
    spot.busy = false; overlay("Couldn't save the count", friendlyError(e), true);
  }
  drawTake();
}

/* ---------- stock take (Stock button) ---------- */
// Same as the stock app's Stock Take / Add Stock / Remove Stock scan modes:
// each scan of the item counts 1; the result is saved with the same history text.
// takeMode: the stock job being done. "" until someone chooses one, so a scan never changes stock by accident
let takeMode = "", takeItem = null, takeCount = 0, takeLoc = "";
let takeSaveId = ""; // the same for every try at saving this count, so adding or removing can only happen once
let takeCounted = false; // false until something is scanned, tapped or typed: an item only looked up is never saved
let takeSaving = null;   // while a count is being saved: { id, count, mode, done: Promise }
const takeSession = [];
const JOBS = [
  ["take", "Stock take", "Count a shelf. Your count replaces the number in stock."],
  ["add", "Add stock", "Each scan adds 1."],
  ["remove", "Remove stock", "Each scan takes 1 off."],
  ["delivery", "Delivery", "Something has arrived: tick it off its supplier order."],
  ["bookin", "Book in serials", "New card readers and tablets, by serial number."],
  ["spot", "Spot check", "Count a few products the app picks for you."],
  ["offsite", "Off site", "Take stock to an event or a customer, and bring it back."],
];
/** Change stock job. "": none, which shows the list of jobs. */
function setJob(job) { takeMode = job; takeItem = null; bookItem = null; bookMsg = null; bookRef = ""; dlv = dlvFresh(); }
function drawJobs(card) {
  card.innerHTML = `<h2>What do you want to do?</h2><div class="jobs">${JOBS.filter(([id]) => id !== "offsite" || S.isManager).map(([id, name, text]) => `<button data-job="${id}"><b>${name}</b><small>${text}</small></button>`).join("")}</div>`;
  card.querySelectorAll("[data-job]").forEach((b) => (b.onclick = () => { setJob(b.dataset.job); drawTake(); poke(); }));
}
const MODE_TEXT = {
  take: { name: "Stock take", counter: "COUNTED", hint: "Scan every unit of an item: each scan counts 1. Scanning the next item saves this one." },
  add: { name: "Add stock", counter: "ADDING", hint: "Scan each unit you're putting into stock." },
  remove: { name: "Remove stock", counter: "REMOVING", hint: "Scan each unit you're taking out of stock." },
  spot: { name: "Spot check", hint: "" },
  offsite: { name: "Off site", hint: "" },
  delivery: { name: "Delivery", hint: "" },
  bookin: { name: "Book in serials", hint: "Scan the product barcode (or its shelf label), or tap Find an item. Then scan the serial number on each unit." },
};
const recorded = (i) => onSite(i); // what should be on the shelves (stock kept off site isn't)
function takeResult() {
  const old = recorded(takeItem);
  return takeMode === "take" ? takeCount : takeMode === "add" ? old + takeCount : Math.max(0, old - takeCount);
}
function drawTake() {
  if (takeMode === "offsite" && !S.isManager) takeMode = "";
  $("#takeJob").style.display = takeMode && takeMode !== "damage" ? "" : "none";
  $("#takeJobName").textContent = takeMode && takeMode !== "damage" ? MODE_TEXT[takeMode].name : "";
  $("#takeNew").style.display = takeMode === "damage" ? "none" : "";
  $("#takeFind").style.display = takeMode ? "" : "none";
  const M = MODE_TEXT[takeMode], card = $("#takeCard");
  if (!takeMode) drawJobs(card);
  else if (takeMode === "offsite") drawOffSite(card);
  else if (takeMode === "damage") drawDamage(card);
  else if (takeMode === "spot") drawSpot(card);
  else if (takeMode === "delivery") drawDelivery(card);
  else if (takeMode === "bookin" && bookItem) drawBookIn(card);
  else if (!takeItem) {
    card.innerHTML = `<div class="scanwait"><div class="beam"></div><h2>Scan an item or its shelf label</h2>
      <p style="margin:0;color:var(--muted);font-size:17px">${M.hint}</p>
      <div class="btns" style="display:flex;gap:10px"><button class="ghost cam" id="takeCam">&#128247; Use camera</button></div></div>`;
    $("#takeCam").onclick = () => scanWithCamera((c) => takeScan(c.trim()));
  } else {
    const old = recorded(takeItem), res = takeResult(), diff = res - old;
    const canSave = saveAction({ mode: takeMode, count: takeCount, counted: takeCounted, moved: takeMoved() }) !== "nothing";
    card.innerHTML = `<h2>${esc(takeItem.name || "(no name)")}</h2>
      <div class="meta">SKU ${esc(takeItem.SKU || "-")} · ${offSite(takeItem) ? `On site now: <b>${old}</b> (${offSite(takeItem)} more off site, not counted here)` : `In stock now: <b>${old}</b>`}</div>
      <button class="locbtn${takeLoc !== (takeItem.location || "") ? " moved" : ""}" id="tkLoc">&#128205; Location: <b>${esc(takeLoc || "none")}</b>${takeLoc !== (takeItem.location || "") ? ` (moves from ${esc(takeItem.location || "none")} when saved)` : " · tap to change"}</button>
      <div class="counter"><button id="tkMinus">&minus;</button><button class="num" id="tkNum"><small>${M.counter}</small><b>${takeCounted ? takeCount : "\u2013"}</b></button><button id="tkPlus">+</button></div>
      <div class="change ${!takeCounted ? "" : diff > 0 ? "up" : diff < 0 ? "down" : ""}">${!takeCounted ? `Not counted yet: scan each one, or tap the number to type it${takeMode === "take" ? " (0 if there are none)" : ""}` : diff === 0 ? `Stays at ${old}` : `${old} \u2192 ${res} (${diff > 0 ? "+" : ""}${diff})`}</div>
      <div class="takebtns"><button class="ghost" id="tkCancel" style="min-height:70px">Cancel</button><button class="print" id="tkSave" ${canSave ? "" : "disabled"}>SAVE</button></div>`;
    $("#tkMinus").onclick = () => { takeCount = Math.max(0, takeCount - 1); takeCounted = true; drawTake(); poke(); };
    $("#tkPlus").onclick = () => { takeCount++; takeCounted = true; drawTake(); poke(); };
    $("#tkNum").onclick = () => { searchTarget = "count"; drawTyper(); $("#typer").classList.add("on"); };
    $("#tkCancel").onclick = () => { takeItem = null; drawTake(); };
    $("#tkSave").onclick = () => takeSave();
    $("#tkLoc").onclick = () => pickLocation(takeItem, takeLoc, (loc) => { takeLoc = loc; drawTake(); });
  }
  $("#takeSession").innerHTML = `<h4>THIS SESSION</h4>` + (takeSession.length ? takeSession.map((x, i) =>
    `<div class="it${x.bad ? " bad" : ""}${x.undone ? " undone" : ""}"><div class="itrow"><span>${esc(x.name)}<small>${esc(x.what)} · ${x.time}</small></span>` +
    (canUndo(x) ? `<button class="undo" data-undo="${i}">Undo</button>` : "") + `</div></div>`).join("") : `<div class="it"><small>Nothing saved yet.</small></div>`);
  $("#takeSession").querySelectorAll("[data-undo]").forEach((b) => (b.onclick = () => undoEntry(takeSession[+b.dataset.undo])));
}

/* ---------- undo a scan made by mistake ---------- */
// Saved counts and adds/removes can be undone (the change is reversed, with its own
// history entry). Serials booked in can be undone by the same person for 15 minutes.
const canUndo = (x) => x.undo && !x.undone && (x.undo.kind !== "serial" || Date.now() - x.undo.at < 15 * 60000);
async function undoEntry(x) {
  if (!x || !canUndo(x)) return;
  overlay("Undoing…", x.name, false, true);
  try {
    if (x.undo.kind === "serial") {
      const r = await S.undoBookIn(x.undo.serial);
      x.what = `Undone: taken back out${r.newQty !== null ? ` (stock now ${r.newQty})` : ""}`;
      if (dlv.order && r.unit.received_order_id === dlv.order.id) dlv.order = { ...dlv.order, lines: dlv.order.lines.map((l) => (l.item_id === r.unit.item_id ? { ...l, received: Math.max(0, l.received - 1) } : l)) };
    } else {
      x.undo.saveId = x.undo.saveId || S.newSaveId(); // tried again after a lost answer: undone once
      const r = await S.adjustStock(x.undo.itemId, { saveId: x.undo.saveId, change: -x.undo.delta, reason: `Undo: ${x.undo.label} (scanned by mistake)` });
      x.what = `Undone: back to ${r.newQty}`;
    }
    x.undone = true;
    overlay("Undone \u2713", x.name, false, true);
    setTimeout(hideOverlay, 900);
  } catch (e) {
    overlay("Couldn't undo", friendlyError(e), true);
  }
  drawTake();
}
/** An item chosen from Find an item (scanned: its barcode was scanned there). Any other count
 *  in progress is saved first; choosing the same item again keeps its count. */
async function takeFound(item, scanned) {
  if (!item) return;
  const counting = ["take", "add", "remove"].includes(takeMode);
  if (counting && takeItem && takeItem.id === item.id) { if (scanned) { takeCount++; takeCounted = true; } drawTake(); return; }
  if (counting && takeItem && !(await takeSave(true))) return;
  takeStart(item, scanned);
}
const takeMoved = () => !!takeItem && !!takeLoc.trim() && takeLoc.trim() !== (takeItem.location || "").trim();
/** Start counting an item. scanned: it was scanned, so that's the first one counted. */
function takeStart(item, scanned = false, resumeAt = null) {
  if (takeMode === "bookin") { bookStart(item); return; }
  if (takeMode === "damage") { dmgStart(item); return; }
  if (takeMode === "offsite") { offStart(item); return; }
  if (takeMode === "delivery") { dlvItem(item, scanned); return; }
  if (item && item.tracking_type === "serial") {
    // Serial-tracked: the count is locked, units are booked in one by one
    overlay(`${item.name} is tracked by serial number`, "Its stock count can't be changed here. Book new units in by their serial numbers; they come off stock when sent on an Order Label.", false, false,
      { label: "Book in serials", run: async () => { if (takeItem && !(await takeSave(true))) return; takeMode = "bookin"; bookStart(item); } });
    return;
  }

  const start = startCount({ scanned, mode: takeMode, resumeAt });
  takeSaveId = S.newSaveId();
  takeItem = item; takeCount = start.count; takeCounted = start.counted; takeLoc = item.location || ""; drawTake(); poke();
  // Show the latest stock figure, not the one from when the list was loaded
  S.refreshItems([item.id]).then(() => {
    const now = S.items.find((i) => i.id === item.id);
    if (!now || !takeItem || takeItem.id !== item.id) return;
    if (!takeMoved()) takeLoc = now.location || "";
    takeItem = now; drawTake();
  }).catch(() => {});
}

/* ---------- location picker ---------- */
// Choose where an item is kept: one of the known locations, or type a new one.
let locDone = null;
function pickLocation(item, current, done) {
  locDone = done;
  $("#locFor").textContent = `${item.name || "Item"} · now: ${item.location || "no location"}`;
  const all = [...new Set([...(S.locations || []), item.location, current].filter(Boolean))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  $("#locChips").innerHTML = all.map((l) => `<button class="chip ${l === current ? "on" : ""}" data-loc="${esc(l)}">${esc(l)}</button>`).join("");
  $("#locChips").querySelectorAll("[data-loc]").forEach((b) => (b.onclick = () => { $("#locPick").classList.remove("on"); locDone(b.dataset.loc); }));
  $("#locPick").classList.add("on"); poke();
}
$("#locClose").onclick = () => $("#locPick").classList.remove("on");
$("#locPick").onclick = (e) => { if (e.target.id === "locPick") $("#locPick").classList.remove("on"); };
$("#locType").onclick = () => { $("#locPick").classList.remove("on"); searchTarget = "location"; locTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
let locTyped = "";

/* ---------- book in serials (same records as Payaz Stock's Book in serials) ---------- */
// Choose the product, then scan the serial on each unit. Each scan saves at once.
let bookItem = null, bookMode = "delivery", bookRef = "", bookMsg = null, bookCount = 0, bookQueue = Promise.resolve();
function bookStart(item) {
  bookItem = item; bookCount = 0;
  bookMsg = { tone: "", text: `Now scan the serial number on each ${item.name || "unit"}.` };
  drawTake(); poke();
}
function drawBookIn(card) {
  const item = S.items.find((i) => i.id === bookItem.id) || bookItem;
  card.innerHTML = `<h2>${esc(item.name || "(no name)")}</h2>
    <div class="meta">SKU ${esc(item.SKU || "-")} · In stock now: <b>${recorded(item)}</b> · Booked in this time: <b>${bookCount}</b></div>
    <button class="locbtn" id="bkLoc">&#128205; Location: <b>${esc(item.location || "none")}</b> · tap to change</button>
    <div class="seg" id="bkMode"><button data-v="delivery" class="${bookMode === "delivery" ? "on" : ""}">New delivery<br><small style="font-weight:500">each scan adds 1 to stock</small></button>` +
    `<button data-v="shelf" class="${bookMode === "shelf" ? "on" : ""}">Already on the shelf<br><small style="font-weight:500">count stays the same, unless you scan more than it shows</small></button></div>
    ${bookMode === "delivery" ? `<button class="field" id="bkRef" style="padding:8px 14px"><div class="lbl">Delivery note or order reference (optional)</div>` +
      `<div class="val${bookRef ? "" : " empty"}" style="font-size:22px">${bookRef ? esc(bookRef) : "Tap to type it, e.g. PO 1043"}</div></button>` : ""}
    <div class="bookmsg ${bookMsg ? bookMsg.tone : ""}" id="bkMsg">${bookMsg ? bookMsg.text : ""}</div>
    <div class="takebtns"><button class="ghost cam" id="bkCam" style="min-height:70px">&#128247; Camera</button>` +
    `<button class="ghost" id="bkType" style="min-height:70px">&#9000; Type it</button>` +
    `<button class="print" id="bkDone">DONE</button></div>`;
  card.querySelectorAll("#bkMode button").forEach((b) => (b.onclick = () => { bookMode = b.dataset.v; drawTake(); poke(); }));
  $("#bkCam").onclick = () => scanWithCamera((c) => bookScan(c.trim()));
  $("#bkLoc").onclick = () => pickLocation(item, item.location || "", async (loc) => {
    try {
      if (await S.setLocation(item.id, loc)) { bookItem = S.items.find((i) => i.id === item.id) || bookItem; bookNote("good", `\u2713 Location changed to <b>${esc(loc)}</b>`, item.name, `Moved to ${loc}`); }
    } catch (e) { overlay("Couldn't change the location", friendlyError(e), true); }
  });
  if ($("#bkRef")) $("#bkRef").onclick = () => { searchTarget = "bookref"; drawTyper(); $("#typer").classList.add("on"); };
  $("#bkType").onclick = () => { searchTarget = "serial"; serialTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
  $("#bkDone").onclick = () => { bookItem = null; bookMsg = null; drawTake(); };
}
function bookNote(tone, html, sessionName, sessionWhat, undoSerial) {
  bookMsg = { tone, text: html };
  if (sessionName) takeSession.unshift({ name: sessionName, what: sessionWhat, time: hhmm(), bad: tone === "bad",
    undo: undoSerial ? { kind: "serial", serial: undoSerial, at: Date.now() } : null });
  drawTake(); poke();
}
function bookScan(code, typed = false) {
  code = (code || "").trim();
  if (!code) return;
  const product = S.findByCode(code);
  if (!bookItem && !S.items.length) { overlay("The stock list hasn't loaded", "Check the internet, then scan it again.", true); freshStock().catch(() => {}); return; }
  if (!bookItem) { if (product) bookStart(product); else overlay("Not in the stock app", `Nothing has the code ${code}. Scan the product barcode first, then the serial numbers.`, true); return; }
  if (product) {
    if (product.id === bookItem.id) bookNote("bad", `<b>${esc(code)}</b> is the product barcode, not a serial number. Scan the barcode marked S/N or Serial.`);
    else bookStart(product);
    return;
  }
  if (!typed && looksLikeProductBarcode(code)) {
    bookNote("bad", `<b>${esc(code)}</b> looks like a product barcode, so it wasn't booked in. Scan the barcode marked S/N or Serial. If this really is the serial number, tap Type it.`); return;
  }
  const serial = S.normaliseSerial(code), item = bookItem, mode = bookMode, ref = mode === "delivery" ? bookRef.trim() : "";
  bookNote("", `Saving <b>${esc(serial)}</b>…`);
  bookQueue = bookQueue.then(async () => {
    try {
      const r = await S.bookInSerial(item.id, serial, mode, ref);
      if (r.kind === "added") {
        if (bookItem && bookItem.id === item.id) bookCount++;
        bookNote("good", `\u2713 <b>${esc(serial)}</b> booked in${mode === "delivery" ? `, stock now ${r.newQty}` : r.raised ? `. More serials than the stock count, so the count went up to ${r.newQty}` : ""}`,
          serial, `Booked in: ${item.name}${mode === "delivery" ? ` (new delivery${ref ? `, ${ref}` : ""})` : " (already on the shelf)"}`, serial);
      } else if (r.kind === "exists") {
        const u = r.unit, when = shortDate(u.received_at);
        const where = u.status === "dispatched" ? `and sent on order ${u.order_number}. Tell a manager.` : `(${u.status === "in_stock" ? "in stock" : u.status}).`;
        bookNote("bad", `<b>${esc(serial)}</b> was already booked in on ${when} by ${esc(u.received_by_name)} as ${esc(u.item_name)} ${where}`,
          serial, `Already booked in (${u.item_name})`);
      } else bookNote("bad", esc(r.message), serial, r.message);
    } catch (e) {
      bookNote("bad", `<b>${esc(serial)}</b> wasn't saved: ${esc(friendlyError(e))}`, serial, "Not saved: " + friendlyError(e));
    }
  });
}

/* ---------- deliveries: counted in against the supplier order made in Payaz Stock ---------- */
// Choose the order, then scan what's in the box. Products counted by quantity add up until
// SAVE; a tablet or card reader is booked in as soon as its serial is scanned.
const dlvFresh = () => ({ orders: null, failed: "", order: null, counts: {}, item: "", msg: null, saveId: "" });
let dlv = dlvFresh(), dlvQueue = Promise.resolve();
const dlvCount = () => Object.values(dlv.counts).reduce((a, n) => a + n, 0);
const dlvSerial = (id) => (S.items.find((i) => i.id === id) || {}).tracking_type === "serial";
const dlvDue = (o) => (o.due ? `${isLate(o, isoDay(new Date())) ? "LATE \u00b7 was due" : "due"} ${shortDate(o.due)}` : "no date given");
function dlvLoad() {
  const mine = dlv;
  S.supplierOrders().then((l) => { mine.orders = l; mine.failed = ""; }, (e) => { mine.orders = []; mine.failed = friendlyError(e); })
    .then(() => { if (dlv === mine && takeMode === "delivery" && $("#takeMain").style.display !== "none") drawTake(); });
}
function dlvOpen(o) {
  const serials = o.lines.filter((l) => dlvSerial(l.item_id));
  dlv = { ...dlvFresh(), orders: dlv.orders, order: o, saveId: dlvNewId(), item: serials.length === 1 && o.lines.length === 1 ? serials[0].item_id : "" };
  drawTake(); poke();
}
const dlvNewId = () => `rcv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
function dlvSet(id, n) { dlv.counts = { ...dlv.counts, [id]: Math.max(0, Math.min(99999, n)) }; if (!dlv.counts[id]) delete dlv.counts[id]; }
function drawDelivery(card) {
  const o = dlv.order, msg = dlv.msg ? `<div class="bookmsg ${dlv.msg.tone}">${dlv.msg.text}</div>` : "";
  if (!o) {
    if (dlv.orders === null) { dlv.orders = undefined; dlvLoad(); }
    card.innerHTML = `<h2>Which delivery is it?</h2>${msg}<div class="dlvlist">${!dlv.orders ? "Loading\u2026"
      : dlv.failed ? `<div class="bookmsg bad">Couldn't load the supplier orders: ${esc(dlv.failed)}</div><button class="chip" id="dlvRetry">Try again</button>`
      : dlv.orders.map((x, i) => `<button class="dlvorder" data-dlv="${i}">${esc(x.supplier)} \u00b7 ${esc(x.number)}<small class="${isLate(x, isoDay(new Date())) ? "late" : ""}">${esc(dlvDue(x))}</small><small>${esc(x.lines.filter(toCome).map((l) => `${toCome(l)} \u00d7 ${l.name}`).join(", "))}</small></button>`).join("")
        || `<div class="bookmsg">Nothing is on order. For stock that isn't on a supplier order, use Add stock or Book in serials.</div>`}</div>`;
    card.querySelectorAll("[data-dlv]").forEach((b) => (b.onclick = () => dlvOpen(dlv.orders[+b.dataset.dlv])));
    if ($("#dlvRetry")) $("#dlvRetry").onclick = () => { dlv = dlvFresh(); drawTake(); };
    return;
  }
  const n = dlvCount();
  card.innerHTML = `<h2>${esc(o.supplier)} \u00b7 ${esc(o.number)}</h2>
    ${msg || `<div class="bookmsg">Scan each thing in the box. For a tablet or card reader, scan the product barcode or tap it here first, then its serial number.</div>`}
    <div class="dlvlist">${o.lines.map((l) => {
      const serial = dlvSerial(l.item_id), c = dlv.counts[l.item_id] || 0, left = toCome(l) - c;
      return `<div class="dlvline${dlv.item === l.item_id ? " on" : ""}${!toCome(l) ? " done" : ""}"><div>${esc(l.name)}<small>${l.received} of ${l.qty} arrived${c ? `, ${c} counted now` : ""}${left > 0 ? ` \u00b7 ${left} to come` : left < 0 ? ` \u00b7 ${-left} more than ordered` : ""}</small></div>` +
        (serial ? `<button data-ser="${esc(l.item_id)}" style="padding:0 14px;font-size:16px">${dlv.item === l.item_id ? "Scan serials" : "Choose"}</button>`
          : `<button data-less="${esc(l.item_id)}" aria-label="One less">&minus;</button><button data-num="${esc(l.item_id)}" aria-label="Type how many">${c}</button><button data-more="${esc(l.item_id)}" aria-label="One more">+</button>`) + `</div>`;
    }).join("")}</div>
    <div class="takebtns"><button class="ghost" id="dlvBack" style="min-height:66px">${n ? "Cancel" : "Other delivery"}</button><button class="ghost cam" id="dlvCam">&#128247; Camera</button>` +
    (dlv.item && dlvSerial(dlv.item) ? `<button class="ghost" id="dlvType">&#9000; Type a serial</button>` : "") +
    (n ? `<button class="print" id="dlvSave">SAVE ${n}</button>` : `<button class="print" id="dlvDone">DONE</button>`) + `</div>`;
  card.querySelectorAll("[data-ser]").forEach((b) => (b.onclick = () => { dlv.item = b.dataset.ser; dlv.msg = { tone: "", text: `Now scan the serial number on each ${esc(o.lines.find((l) => l.item_id === dlv.item).name)}.` }; drawTake(); poke(); }));
  card.querySelectorAll("[data-less]").forEach((b) => (b.onclick = () => { dlvSet(b.dataset.less, (dlv.counts[b.dataset.less] || 0) - 1); drawTake(); poke(); }));
  card.querySelectorAll("[data-more]").forEach((b) => (b.onclick = () => { dlvSet(b.dataset.more, (dlv.counts[b.dataset.more] || 0) + 1); drawTake(); poke(); }));
  card.querySelectorAll("[data-num]").forEach((b) => (b.onclick = () => { dlv.item = b.dataset.num; searchTarget = "delivery"; drawTyper(); $("#typer").classList.add("on"); }));
  $("#dlvBack").onclick = () => { dlv = dlvFresh(); drawTake(); };
  $("#dlvCam").onclick = () => scanWithCamera((c) => dlvScan(c.trim()));
  if ($("#dlvType")) $("#dlvType").onclick = () => { searchTarget = "serial"; serialTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
  if ($("#dlvSave")) $("#dlvSave").onclick = () => dlvSave();
  if ($("#dlvDone")) $("#dlvDone").onclick = () => { dlv = dlvFresh(); drawTake(); };
}
/** A product on this delivery was scanned, or found on screen (then it isn't counted yet). */
function dlvItem(item, scanned = true) {
  const o = dlv.order, line = o && o.lines.find((l) => l.item_id === item.id);
  if (!o) dlv.msg = { tone: "bad", text: "Choose the delivery first, then scan what's in it." };
  else if (!line) dlv.msg = { tone: "bad", text: `<b>${esc(item.name)}</b> isn't on ${esc(o.number)}, so it wasn't counted. Check it's the right delivery. If it came anyway, use Add stock.` };
  else {
    dlv.item = item.id;
    if (item.tracking_type === "serial") dlv.msg = { tone: "", text: `Now scan the serial number on each ${esc(item.name)}.` };
    else {
      if (scanned) dlvSet(item.id, (dlv.counts[item.id] || 0) + 1);
      const extra = line.received + (dlv.counts[item.id] || 0) - line.qty;
      dlv.msg = extra > 0 ? { tone: "bad", text: `<b>${esc(item.name)}</b>: ${extra} more than ordered. Count them again before saving.` } : { tone: "good", text: `<b>${esc(item.name)}</b>: ${dlv.counts[item.id] || 0} counted` };
    }
  }
  drawTake(); poke();
}
function dlvScan(code, typed = false) {
  code = (code || "").trim();
  if (!code) return;
  // Scanned while the last count is being saved: counted once that has finished
  if (dlvSaving) { const mine = dlv; dlvSaving.then(() => (dlv === mine && takeMode === "delivery" ? dlvScan(code, typed) : overlay("Not counted", `${code} was scanned while the delivery was being saved. Scan it again.`, true))); return; }
  if (!S.items.length) { overlay("The stock list hasn't loaded", "Check the internet, then scan it again.", true); freshStock().catch(() => {}); return; }
  const product = S.findByCode(code), mine = dlv, o = dlv.order;
  if (product || !o) { if (product) dlvItem(product); else { dlv.msg = { tone: "bad", text: "Choose the delivery first, then scan what's in it." }; drawTake(); } return; }
  const say = (tone, text) => { mine.msg = { tone, text }; if (dlv === mine) { drawTake(); poke(); } };
  const line = dlv.item && dlvSerial(dlv.item) && o.lines.find((l) => l.item_id === dlv.item);
  if (!line) return say("bad", `Nothing in the stock app has the code <b>${esc(code)}</b>. If it's a serial number, scan the product barcode or tap its name first.`);
  if (!typed && looksLikeProductBarcode(code)) return say("bad", `<b>${esc(code)}</b> looks like a product barcode, so it wasn't booked in. Scan the barcode marked S/N or Serial.`);
  const serial = S.normaliseSerial(code);
  say("", `Saving <b>${esc(serial)}</b>\u2026`);
  dlvQueue = dlvQueue.then(async () => {
    const log = (what, undo = null) => takeSession.unshift({ name: serial, what, time: hhmm(), bad: !undo, undo });
    try {
      const r = await S.bookInSerial(line.item_id, serial, "delivery", o.number, o.id);
      if (r.kind === "added") {
        mine.order = { ...mine.order, lines: mine.order.lines.map((l) => (l.item_id === line.item_id ? { ...l, received: l.received + 1 } : l)) };
        log(`Booked in: ${line.name} (delivery ${o.number})`, { kind: "serial", serial, at: Date.now() });
        say("good", `\u2713 <b>${esc(serial)}</b> booked in, stock now ${r.newQty}`);
      } else if (r.kind === "exists") { log(`Already booked in (${r.unit.item_name})`); say("bad", `<b>${esc(serial)}</b> was already booked in on ${shortDate(r.unit.received_at)} by ${esc(r.unit.received_by_name)} as ${esc(r.unit.item_name)}.`); }
      else say("bad", esc(r.message));
    } catch (e) { log("Not saved: " + friendlyError(e)); say("bad", `<b>${esc(serial)}</b> wasn't saved: ${esc(friendlyError(e))}`); }
  });
}
/** Add what was counted to stock. True if there was nothing to save, or it was saved. */
let dlvSaving = null;
function dlvSave() {
  if (dlvSaving) return dlvSaving;
  if (!dlv.order || !dlvCount()) return Promise.resolve(true);
  return (dlvSaving = dlvSaveNow().finally(() => { dlvSaving = null; }));
}
async function dlvSaveNow() {
  const mine = dlv, n = dlvCount(), arrived = Object.entries(dlv.counts).map(([item_id, qty]) => ({ item_id, qty }));
  overlay("Saving\u2026", `${mine.order.supplier}, ${mine.order.number}`, false, true);
  try {
    const order = await S.receiveDelivery(mine.order.id, arrived, mine.saveId);
    const name = (id) => order.lines.find((l) => l.item_id === id).name, diff = notCounted(order, mine.saveId, arrived);
    for (const a of order.receipts.find((r) => r.id === mine.saveId).lines) takeSession.unshift({ name: name(a.item_id), what: `Delivery ${order.number}: ${a.qty} added to stock`, time: hhmm() });
    if (Object.keys(diff).length) { // an earlier try had saved, with a different count
      Object.assign(mine, { order, counts: Object.fromEntries(Object.entries(diff).filter(([, q]) => q > 0)), saveId: dlvNewId(), msg: { tone: "bad", text: "Your first try did save. " + Object.entries(diff).map(([id, q]) => (q > 0 ? `<b>${esc(name(id))}</b>: ${q} more still to save.` : `<b>${esc(name(id))}</b>: ${-q} too many were added, so put that right with Stock take.`)).join(" ") } });
      hideOverlay();
      if (takeMode === "delivery") drawTake();
      return false;
    }
    Object.assign(mine, { order, counts: {}, saveId: dlvNewId(), item: "", msg: { tone: "good", text: order.status === "received" ? "\u2713 Saved. Everything on this order has arrived." : `\u2713 Saved. Still to come: ${esc(order.lines.filter(toCome).map((l) => `${toCome(l)} \u00d7 ${l.name}`).join(", "))}` } });
    overlay("Saved \u2713", `${n} added to stock`, false, true); hideOverlaySoon(900);
    if (takeMode === "delivery") drawTake();
    return true;
  } catch (e) { overlay("Couldn't save the delivery", `${friendlyError(e)} You can try again: it can only be counted once.`, true); return false; }
}

/* ---------- off site (managers): units kept off site to keep them safe ---------- */
// Scan a tablet or card reader serial and it moves at once; scan a product counted by
// quantity and choose how many. Same records as Payaz Stock's Off site page.
const offFresh = () => ({ dir: "off", reason: "", takenBy: null, place: "", due: "", item: null, qty: 1, msg: null, busy: false, units: null });
let off = offFresh();
const offDetails = () => ({ reason: off.reason, takenBy: off.takenBy || "", place: off.place, due: DUE_REASONS.includes(off.reason) ? off.due : "" });
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };
const offReady = () => off.dir === "on" || (!!off.reason && !!(off.takenBy || "").trim());
const offDate = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
function offLoadUnits() {
  S.offSiteUnits().then((u) => { off.units = u; off.unitsState = "ok"; }).catch(() => { off.unitsState = "failed"; })
    .then(() => { if (takeMode === "offsite" && $("#takeMain").style.display !== "none") drawTake(); });
}
function offStart(item) {
  if (item.tracking_type === "serial") { off.msg = { tone: "", text: `${esc(item.name)} is tracked by serial number: scan the serial number on each unit.` }; drawTake(); return; }
  if (off.item && off.item.id === item.id) off.qty++;
  else { off.item = item; off.qty = 1; off.msg = null; }
  drawTake(); poke();
}
async function offScan(code) {
  code = (code || "").trim();
  if (!code || off.busy) return;
  const product = S.findByCode(code);
  if (product) { offStart(product); return; }
  if (!offReady()) { off.msg = { tone: "bad", text: "Choose why it's going off site, and who is taking it, first. Then scan again." }; drawTake(); return; }
  off.busy = true; off.msg = { tone: "", text: `Saving <b>${esc(S.normaliseSerial(code))}</b>…` }; drawTake();
  try {
    const r = await S.moveSerialOffSite(code, off.dir, offDetails());
    const sn = esc(S.normaliseSerial(code));
    if (r.kind === "moved") {
      off.msg = { tone: "good", text: `\u2713 <b>${sn}</b> (${esc(r.unit.item_name)}) ${off.dir === "off" ? `taken off site (${esc(OFF_SITE_REASONS[off.reason])}) by ${esc(off.takenBy)}${offDetails().due ? `, due back ${esc(dueText(offDetails().due))}` : ""}${off.place ? `. Note: ${esc(off.place)}` : ""}` : "back on site"}` };
      takeSession.unshift({ name: r.unit.item_name, what: `${S.normaliseSerial(code)} ${off.dir === "off" ? `off site: ${OFF_SITE_REASONS[off.reason]}, ${off.takenBy}` : "back on site"}`, time: hhmm(), bad: false, undo: null });
      offLoadUnits();
    } else if (r.kind === "already") off.msg = { tone: "bad", text: `<b>${sn}</b> is already ${off.dir === "off" ? "off site" : "on site"}.` };
    else if (r.kind === "not_here") off.msg = { tone: "bad", text: `<b>${sn}</b> (${esc(r.unit.item_name)}) is recorded as ${esc(serialStatusText(r.unit))}, so it can't be moved ${off.dir} site.` };
    else off.msg = { tone: "bad", text: `<b>${sn}</b> isn't booked in, and no product has that barcode.` };
  } catch (e) {
    off.msg = { tone: "bad", text: `Not saved: ${esc(friendlyError(e))}` };
  } finally { off.busy = false; drawTake(); poke(); }
}
async function offSave() {
  if (!off.item || off.busy) return;
  off.busy = true;
  const item = off.item, n = off.qty, dir = off.dir;
  overlay("Saving…", item.name, false, true);
  try {
    const r = await S.moveQuantityOffSite(item.id, dir, n, offDetails());
    hideOverlay();
    off.item = null;
    off.msg = { tone: "good", text: `\u2713 ${n} \u00d7 <b>${esc(item.name)}</b> ${dir === "off" ? "taken off site" : "brought back on site"}. On site now ${r.onSite}, off site ${r.offSite}.` };
    takeSession.unshift({ name: item.name, what: `${n} ${dir === "off" ? `off site: ${OFF_SITE_REASONS[off.reason]}, ${off.takenBy}` : "back on site"}`, time: hhmm(), bad: false, undo: null });
  } catch (e) { overlay("Couldn't save", friendlyError(e), true); }
  finally { off.busy = false; drawTake(); }
}
function drawOffSite(card) {
  if (off.takenBy === null) off.takenBy = S.userName || "";
  if (off.units === null) { off.units = []; off.unitsState = ""; offLoadUnits(); }
  const offItems = S.items.filter((i) => offSite(i) > 0 && i.tracking_type !== "serial").sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const it = off.item && (S.items.find((i) => i.id === off.item.id) || off.item);
  const max = it ? (off.dir === "off" ? onSite(it) : offSite(it)) : 0;
  if (it) off.qty = Math.max(1, Math.min(off.qty, Math.max(1, max)));
  const ready = offReady();
  card.innerHTML = `<div class="seg" id="offDir"><button data-v="off" class="${off.dir === "off" ? "on" : ""}">Taking off site</button><button data-v="on" class="${off.dir === "on" ? "on" : ""}">Bringing back on site</button></div>
    ${off.dir === "off" ? `<div class="lbl dmglbl" style="margin:2px 0 -4px">Why is it going off site?</div>
      <div class="offwhy" id="offWhy">${Object.entries(OFF_SITE_REASONS).map(([k, t]) => `<button data-v="${k}" class="${off.reason === k ? "on" : ""}">${esc(t)}</button>`).join("")}</div>
      <div class="offrow"><button class="field" id="offTaken"><div class="lbl">Taken off site by</div><div class="val${off.takenBy ? "" : " empty"}">${off.takenBy ? esc(off.takenBy) : "Tap to type who"}</div></button>
      <button class="field" id="offPlace"><div class="lbl">Notes (optional)</div><div class="val${off.place ? "" : " empty"}">${off.place ? esc(off.place) : "e.g. safe store, back Friday"}</div></button></div>
      ${DUE_REASONS.includes(off.reason) ? `<div class="offdue" id="offDue"><span>Due back:</span>${[["", "No date"], [inDays(7), "1 week"], [inDays(14), "2 weeks"], [inDays(30), "1 month"]].map(([v, t]) => `<button data-due="${v}" class="${off.due === v ? "on" : ""}">${t}</button>`).join("")}<input type="date" id="offDueDate" min="${isoDay(new Date())}" value="${esc(off.due)}" aria-label="Due back date">${off.due ? `<b>${esc(dueText(off.due))}</b>` : ""}</div>` : ""}` : ""}
    ${it ? `<h2 style="margin:4px 0 0">${esc(it.name || "(no name)")}</h2>
      <div class="meta">On site <b>${onSite(it)}</b> \u00b7 off site <b>${offSite(it)}</b> \u00b7 total ${onSite(it) + offSite(it)}</div>
      <div class="counter" style="margin:0"><button id="offMinus">&minus;</button><button class="num"><small>${off.dir === "off" ? "TAKING OFF SITE" : "BRINGING BACK"}</small><b>${off.qty}</b></button><button id="offPlus">+</button></div>
      ${max ? "" : `<div class="bookmsg bad">None ${off.dir === "off" ? "on site" : "off site"} to move.</div>`}
      <div class="takebtns"><button class="ghost" id="offCancel" style="min-height:62px">Cancel</button><button class="print" id="offSave" ${max && ready && !off.busy ? "" : "disabled"}>SAVE</button></div>`
    : `<div class="offscan"><b>Scan a serial number or a product.</b> Tablets and card readers move straight away; other stock: scan its barcode or tap Find an item, then choose how many.
      <div style="display:flex;gap:10px;margin-top:8px"><button class="ghost cam" id="offCam">&#128247; Use camera</button><button class="ghost" id="offType">&#9000; Type a serial</button></div></div>`}
    ${!ready ? `<div class="bookmsg bad">Choose why it's going off site, and who is taking it, before scanning.</div>` : off.msg ? `<div class="bookmsg ${off.msg.tone}">${off.msg.text}</div>` : ""}
    <div class="offlist"><div class="offlisthead">OFF SITE NOW</div>
      ${off.units.length || offItems.length ? `<table>${off.units.map((u) => `<tr><td><b>${esc(u.serial_number)}</b><br><small>${esc(u.item_name || "")}</small></td><td>${esc(OFF_SITE_REASONS[u.off_site_reason] || "Off site")}${u.off_site_place ? `<br><small>${esc(u.off_site_place)}</small>` : ""}</td><td>${esc(u.off_site_taken_by || u.off_site_by_name || "")}</td><td>${esc(offDate(u.off_site_at))}${u.off_site_due ? `<br><small class="${isOverdue(u) ? "overdue" : ""}">${isOverdue(u) ? "OVERDUE \u00b7 " : ""}due ${esc(dueText(u.off_site_due))}</small>` : ""}</td></tr>`).join("")}
        ${offItems.map((i) => `<tr><td><b>${esc(i.name)}</b><br><small>by quantity</small></td><td colspan="3"><b>${offSite(i)}</b> off site</td></tr>`).join("")}</table>` : off.unitsState === "ok" ? `<div style="padding:6px 0">Nothing is off site.</div>` : ""}
      ${off.unitsState === "failed" ? `<div style="padding:6px 0;color:#b3263a;font-weight:700">Couldn't load the tablets and card readers that are off site. <button class="chip" id="offRetry">Try again</button></div>` : off.unitsState ? "" : `<div style="padding:6px 0">Loading\u2026</div>`}</div>`;
  card.querySelectorAll("#offDir button").forEach((b) => (b.onclick = () => { off.dir = b.dataset.v; off.msg = null; drawTake(); poke(); }));
  card.querySelectorAll("#offWhy button").forEach((b) => (b.onclick = () => { off.reason = b.dataset.v; off.msg = null; drawTake(); poke(); }));
  card.querySelectorAll("#offDue [data-due]").forEach((b) => (b.onclick = () => { off.due = b.dataset.due; drawTake(); poke(); }));
  if ($("#offDueDate")) $("#offDueDate").onchange = (e) => { off.due = e.target.value || ""; drawTake(); poke(); };
  if ($("#offRetry")) $("#offRetry").onclick = () => { off.unitsState = ""; drawTake(); offLoadUnits(); };
  if ($("#offTaken")) $("#offTaken").onclick = () => { searchTarget = "offtaken"; drawTyper(); $("#typer").classList.add("on"); };
  if ($("#offPlace")) $("#offPlace").onclick = () => { searchTarget = "offplace"; drawTyper(); $("#typer").classList.add("on"); };
  if ($("#offCam")) $("#offCam").onclick = () => scanWithCamera((c) => offScan(c.trim()));
  if ($("#offType")) $("#offType").onclick = () => { searchTarget = "offserial"; serialTyped = ""; drawTyper(); $("#typer").classList.add("on"); };
  if ($("#offMinus")) {
    $("#offMinus").onclick = () => { off.qty = Math.max(1, off.qty - 1); drawTake(); poke(); };
    $("#offPlus").onclick = () => { off.qty = Math.min(Math.max(1, max), off.qty + 1); drawTake(); poke(); };
    $("#offCancel").onclick = () => { off.item = null; drawTake(); };
    $("#offSave").onclick = offSave;
  }
}

/* ---------- log damage (same records as Payaz Stock's Report Damage) ---------- */
// Scan the damaged item (or its serial number), choose why, and log it: stock goes
// down and a damage record is made with its own code. Then print its label, stick
// it on, and put the item in the damage box.
const dmgFresh = () => ({ item: null, unit: null, serialText: "", qty: 1, reason: "damaged_production", note: "", msg: null, saved: null, busy: false });
let dmg = dmgFresh();
function dmgStart(item, unit = null) {
  dmg = { ...dmgFresh(), reason: dmg.reason, item, unit, msg: item.tracking_type === "serial" && !unit
    ? { tone: "", text: `${esc(item.name)} is tracked by serial number: now scan the serial number of the damaged unit.` } : null };
  if (unit && unit.status !== "in_stock") dmg.msg = { tone: "bad", text: `Serial <b>${esc(unit.serial_number)}</b> isn't in stock (${esc(serialStatusText(unit))}). Tell a manager.` };
  drawTake(); poke();
}
async function dmgScan(code) {
  code = (code || "").trim();
  if (!code || dmg.busy) return;
  const needSerial = dmg.item && !dmg.saved && dmg.item.tracking_type === "serial";
  const found = await findCode(code);
  if (found === undefined) return;
  if (found && found.unit) { dmgStart(found.item, found.unit); return; }
  if (found && found.item) {
    if (needSerial && found.item.id === dmg.item.id) { dmg.msg = { tone: "bad", text: `<b>${esc(code)}</b> is the product barcode. Scan the serial number (marked S/N or Serial).` }; drawTake(); return; }
    dmgStart(found.item); return;
  }
  if (needSerial) { dmg.msg = { tone: "bad", text: `Serial <b>${esc(S.normaliseSerial(code))}</b> isn't booked in. Book it in first (Stock, then Book in serials), then log the damage.` }; drawTake(); return; }
  // An item without serial tracking: an unknown code is the damaged unit's serial number (optional, as in Payaz Stock)
  if (dmg.item && !dmg.saved && !dmg.unit) { dmg.serialText = S.normaliseSerial(code).slice(0, 40); dmg.msg = null; drawTake(); poke(); return; }
  overlay("Not in the stock app", `Nothing has the code ${code}. Scan the item's barcode or shelf label, or tap Find an item.`, true);
}
const dmgLabelValues = (log) => ({ code: log.ref_code, item: log.item_name, serial: log.serial_number || "", by: log.user_name });
function drawDamage(card) {
  if (dmg.saved) {
    const log = dmg.saved;
    card.innerHTML = `<h2>Damage logged \u2713</h2>
      <div class="bookmsg good">Logged as <b>${esc(log.ref_code)}</b>: ${log.quantity} \u00d7 ${esc(log.item_name)}${log.serial_number ? ` (serial ${esc(log.serial_number)})` : ""}, taken off stock.</div>
      <div class="dmgprev" id="dmgPrev"></div>
      <div class="meta">1. Print the label. 2. Stick it on the item (or its bag). 3. Put it in the damage box.</div>
      <div class="takebtns"><button class="ghost" id="dmgAgain" style="min-height:70px">Print again</button><button class="print" id="dmgDone">DONE</button></div>`;
    const lbl = makeLabel("damage", dmgLabelValues(log));
    $("#dmgPrev").replaceChildren(lbl.canvas, ...thinWarning(lbl.thinBars));
    $("#dmgAgain").onclick = () => dmgPrint();
    $("#dmgDone").onclick = () => { dmg = { ...dmgFresh(), reason: dmg.reason }; drawTake(); };
    return;
  }
  // The same form as Payaz Stock's "Report Damage, Loss or Discrepancy"
  const item = dmg.item ? S.items.find((i) => i.id === dmg.item.id) || dmg.item : null;
  const serialItem = !!(item && item.tracking_type === "serial"), hasSerial = !!(dmg.unit && dmg.unit.status === "in_stock");
  const ready = !!item && (serialItem ? hasSerial : !dmg.unit || hasSerial);
  const oneUnit = !!(dmg.unit || dmg.serialText || serialItem);
  const serialVal = dmg.unit ? `<span style="font-family:monospace">${esc(dmg.unit.serial_number)}</span>${dmg.unit.status === "in_stock" ? "" : ` <small style="color:#b3263a">\u00b7 ${esc(serialStatusText(dmg.unit))}</small>`}`
    : dmg.serialText ? `<span style="font-family:monospace">${esc(dmg.serialText)}</span>`
    : serialItem ? `<span style="color:#b3263a">Needed: scan or tap to type the serial of the damaged unit</span>` : "Type it, or scan the serial barcode";
  card.innerHTML = `<div class="dmghead"><h2>Report Damage, Loss or Discrepancy</h2><div class="meta">Log broken components or missing stock for audit</div></div>
    <button class="field" id="dmgItem"><div class="lbl">Stock Item / Component</div><div class="val${item ? "" : " empty"}">${item ? `${esc(item.name || "(no name)")} <small style="font-weight:500;color:var(--muted)">(SKU: ${esc(item.SKU || "-")}) \u2014 Available: ${recorded(item)}</small>` : "Tap to choose an item, or scan its barcode"}</div></button>
    ${item ? `<div class="meta" style="margin-top:-4px">Current stock on hand: <b>${recorded(item)}</b>${offSite(item) ? ` (+${offSite(item)} off site)` : ""} \u00b7 Location: ${esc(item.location || "-")}</div>` : ""}
    <button class="field" id="dmgSerial"><div class="lbl">Serial number <span style="font-weight:500">(if the unit has one)</span></div><div class="val${dmg.unit || dmg.serialText ? "" : " empty"}">${serialVal}</div></button>
    <div class="dmgrow">
      <div><div class="lbl dmglbl">Quantity Affected</div>
        <div class="counter dmgqty"><button id="dmgMinus" ${oneUnit ? "disabled" : ""}>&minus;</button><button class="num" id="dmgNum"><b>${oneUnit ? 1 : dmg.qty}</b></button><button id="dmgPlus" ${oneUnit ? "disabled" : ""}>+</button></div>
        ${oneUnit ? `<div class="meta" style="font-size:13px">One unit per serial number</div>` : ""}</div>
      <div style="flex:1"><div class="lbl dmglbl">Category / Reason</div>
        <div class="dmgwhy" id="dmgWhy">${Object.entries(DAMAGE_REASONS).map(([k, t]) => `<button data-v="${k}" class="${dmg.reason === k ? "on" : ""}">${esc(t)}</button>`).join("")}</div></div>
    </div>
    <button class="field" id="dmgNote"><div class="lbl">Notes / Details</div><div class="val${dmg.note ? "" : " empty"}">${dmg.note ? esc(dmg.note) : "Describe what happened (e.g. screen cracked, card reader failed QC test)\u2026"}</div></button>
    ${dmg.msg ? `<div class="bookmsg ${dmg.msg.tone}">${dmg.msg.text}</div>` : ""}
    <div class="takebtns"><button class="ghost" id="dmgCancel" style="min-height:66px">Cancel</button><button class="print dmgsave" id="dmgSave" ${ready && !dmg.busy ? "" : "disabled"}>&#128737; Log Damage &amp; Print Label</button></div>`;
  $("#dmgItem").onclick = () => { pickForTake = true; stockSearch = ""; openStock("take"); };
  $("#dmgSerial").onclick = () => { searchTarget = "dmgserial"; serialTyped = dmg.unit ? "" : dmg.serialText; drawTyper(); $("#typer").classList.add("on"); };
  $("#dmgMinus").onclick = () => { dmg.qty = Math.max(1, dmg.qty - 1); drawTake(); poke(); };
  $("#dmgPlus").onclick = () => { dmg.qty = Math.min(9999, dmg.qty + 1); drawTake(); poke(); };
  card.querySelectorAll("#dmgWhy button").forEach((b) => (b.onclick = () => { dmg.reason = b.dataset.v; drawTake(); poke(); }));
  $("#dmgNote").onclick = () => { searchTarget = "dmgnote"; drawTyper(); $("#typer").classList.add("on"); };
  $("#dmgCancel").onclick = () => { dmg = { ...dmgFresh(), reason: dmg.reason }; drawTake(); };
  $("#dmgSave").onclick = dmgSave;
}
async function dmgSave() {
  if (dmg.busy || !dmg.item) return;
  dmg.busy = true;
  overlay("Logging the damage…", dmg.item.name, false, true);
  try {
    const serial = dmg.unit ? dmg.unit.serial_number : dmg.serialText.trim();
    const log = await S.recordDamage(dmg.item.id, serial ? 1 : dmg.qty, dmg.reason, dmg.note.trim(), serial);
    dmg = { ...dmgFresh(), reason: dmg.reason, saved: log };
    takeSession.unshift({ name: log.item_name, what: `Damage ${log.ref_code}: ${log.quantity} off stock (${DAMAGE_REASONS[log.reason_category] || log.reason_category})`, time: hhmm(), bad: false, undo: null });
    hideOverlay(); drawTake();
    dmgPrint();
  } catch (e) {
    dmg.busy = false;
    overlay("Couldn't log the damage", friendlyError(e), true);
    drawTake();
  }
}
async function dmgPrint() {
  if (!dmg.saved) return;
  if (await doPrint("damage", dmgLabelValues(dmg.saved), 1)) setTimeout(hideOverlay, 1100);
}

async function takeScan(code) {
  if (!takeMode) { if (code) overlay("Choose a job first", "Tap what you want to do, then scan. Nothing has been changed.", false, false); return; }
  if (takeMode === "bookin") { bookScan(code); return; }
  if (takeMode === "spot") { spotScan(code); return; }
  if (takeMode === "damage") { dmgScan(code); return; }
  if (takeMode === "offsite") { offScan(code); return; }
  if (takeMode === "delivery") { dlvScan(code); return; }
  if (!code) return;
  takeScans.push({ code, mode: takeMode, during: takeSaving });
}
const takeScans = scanQueue(takeScanOne, (n) => {
  const text = `${n === 1 ? "1 scan wasn't" : `${n} scans weren't`} counted. Scan ${n === 1 ? "it" : "them"} again.`;
  // Keep the reason on screen if a problem is already showing
  if ($("#overlay").classList.contains("on") && $("#ovBox").classList.contains("err")) { $("#ovSub").textContent += `\n\n${text}`; ovSeq++; }
  else overlay("Some scans weren't counted", text, true);
});
/** One scan for a stock take / add / remove. Returns false if it couldn't be counted. */
async function takeScanOne({ code, mode, during }) {
  if (takeSaving) { await takeSaving.done; await new Promise((r) => setTimeout(r)); } // a save has just finished: let its screen change happen first
  const onScreen = $("#stock").classList.contains("on") && $("#takeMain").style.display !== "none";
  if (!onScreen || takeMode !== mode) return false;
  const found = await findCode(code);
  if (found === undefined) return false;
  const item = found && found.item;
  if (!item) {
    overlay("Not in the stock app", `Nothing has the code ${code}.`, false, false, { label: "Add it as a new item", run: () => openNewItem({ barcode: code }) });
    return true;
  }
  if (item.tracking_type === "serial") { takeStart(item); return true; }
  if (takeItem && takeItem.id === item.id) { takeCount++; takeCounted = true; drawTake(); poke(); return true; }
  if (takeItem && !(await takeSave(true))) return false;
  takeStart(item, true, during && during.id === item.id && during.mode === mode ? during.count : null);
  return true;
}
const hhmm = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** Save the item being counted. Returns false if it couldn't be saved. */
async function takeSave(auto = false) {
  if (takeSaving) return takeSaving.done;
  if (!takeItem) return true;
  const saving = { id: takeItem.id, count: takeCount, mode: takeMode };
  takeSaving = saving;
  saving.done = takeSaveNow(auto).finally(() => { if (takeSaving === saving) takeSaving = null; });
  return saving.done;
}
async function takeSaveNow(auto) {
  const item = takeItem, n = takeCount, mode = takeMode, loc = takeLoc.trim(), saveId = takeSaveId;
  const moveTo = takeMoved() ? loc : "";
  const action = saveAction({ mode, count: n, counted: takeCounted, moved: !!moveTo });
  if (action === "nothing") {
    if (takeCounted) takeSession.unshift({ name: item.name, what: `${MODE_TEXT[mode].name}: no change (${recorded(item)})`, time: hhmm() });
    takeItem = null; drawTake(); return true;
  }
  overlay("Saving…", item.name, false, true);
  try {
    if (action === "move") {
      await S.setLocation(item.id, moveTo);
      takeSession.unshift({ name: item.name, what: `Moved to ${moveTo} (stock not counted)`, time: hhmm() });
      takeItem = null; drawTake(); hideOverlay(); return true;
    }
    const r = mode === "take" ? await S.saveCount(item, n) : mode === "add" ? await S.addStock(item, n, saveId) : await S.removeStock(item, n, saveId);
    let moved = "";
    if (moveTo) {
      try { await S.setLocation(item.id, moveTo); moved = ` · moved to ${moveTo}`; } catch (e) { moved = ` · location not changed (${friendlyError(e)})`; }
    }
    const change = r.oldQty === r.newQty ? `no change (${n})` : `${r.oldQty} \u2192 ${r.newQty}`;
    takeSession.unshift({ name: item.name, what: `${MODE_TEXT[mode].name}: ${change}${moved}`, time: hhmm(),
      undo: r.oldQty === r.newQty ? null : { kind: "adjust", itemId: item.id, delta: r.newQty - r.oldQty, label: `${MODE_TEXT[mode].name} ${r.oldQty} \u2192 ${r.newQty}` } });
    takeItem = null; drawTake();
    // An earlier try had saved (only its answer was lost), and the count was changed since
    if (r.already !== undefined && Math.abs(r.already) !== n) {
      overlay("Your first try did save", `${item.name}: ${Math.abs(r.already)} ${r.already < 0 ? "removed" : "added"}, not ${n}. Stock is now ${r.newQty}. Put the difference right with Stock take.`, true);
      return false;
    }
    overlay("Saved \u2713", `${item.name}: ${change}${moved}`, false, true);
    hideOverlaySoon(auto ? 700 : 1000);
    return true;
  } catch (e) {
    overlay("Couldn't save", `${item.name}: ${friendlyError(e)}`, true);
    return false;
  }
}
/** Back to the list of stock jobs, saving any count first. */
async function leaveJob() {
  if ((takeItem && !(await takeSave(true))) || !(await dlvSave())) return;
  setJob(""); drawTake(); poke();
}
$("#takeJobChange").onclick = leaveJob;
$("#takeFind").onclick = () => { pickForTake = true; stockSearch = ""; openStock("take"); };
$("#takeNew").onclick = () => openNewItem({});
// Leaving the stock screens saves any count in progress first.
async function leaveToHome() { if ((takeItem && !(await takeSave(true))) || !(await dlvSave())) return; dlv = dlvFresh(); pickForTake = false; home(); }

// New item form
let niNewId = ""; // the new item's id: the same one if its save has to be tried again
let niTracking = "quantity", niPrintAfter = true, niEditId = null, niPhoto = "";
const NEW_OPT = "__new__";
function fillSelect(sel, options, current) {
  sel.innerHTML = options.map((o) => `<option${o === current ? " selected" : ""}>${esc(o)}</option>`).join("") +
    `<option value="${NEW_OPT}">+ New…</option>`;
}
function openNewItem(prefill) { openItemForm(null, prefill); }
function openEditItem(item) { openItemForm(item, {}); }
// One form for adding a new item and for editing an existing one.
function openItemForm(item, prefill) {
  niEditId = item ? item.id : null;
  niNewId = "itm_" + Math.random().toString(36).slice(2, 11);
  $("#hdrTitle").textContent = item ? "Edit stock item" : "New stock item"; show("newitem"); poke();
  document.querySelectorAll("#newitem .newonly").forEach((el) => (el.style.display = item ? "none" : ""));
  $("#niSave").textContent = item ? "SAVE CHANGES" : "SAVE TO STOCK";
  $("#niName").value = item ? item.name || "" : prefill.name || "";
  $("#niSku").value = item ? item.SKU || "" : S.suggestSku();
  $("#niBarcode").value = item ? item.barcode || "" : prefill.barcode || "";
  const cats = S.categories.length ? S.categories : ["General"], locs = S.locations.length ? S.locations : ["Bin A-1"];
  const withCurrent = (list, v) => (v && !list.includes(v) ? [...list, v].sort() : list);
  fillSelect($("#niCat"), withCurrent(cats, item && item.category), item ? item.category : cats.includes("General") ? "General" : cats[0]);
  fillSelect($("#niLoc"), withCurrent(locs, item && item.location), item ? item.location : locs[0]);
  niPhoto = item ? item.image_url || "" : "";
  $("#niCatNew").style.display = $("#niLocNew").style.display = "none";
  $("#niCatNew").value = $("#niLocNew").value = "";
  $("#niQty").value = "0"; $("#niReorder").value = "5"; $("#niNotes").value = item ? item.notes || "" : "";
  niTracking = "quantity"; drawNewItem();
  setTimeout(() => $("#niName").focus(), 50);
}
const pick = (sel, other) => (sel.value === NEW_OPT ? other.value.trim() : sel.value);
function newItemInput() {
  return {
    name: $("#niName").value, SKU: $("#niSku").value, barcode: $("#niBarcode").value,
    category: pick($("#niCat"), $("#niCatNew")), location: pick($("#niLoc"), $("#niLocNew")),
    tracking_type: niTracking, quantity_on_hand: $("#niQty").value, reorder_threshold: $("#niReorder").value, notes: $("#niNotes").value,
    image_url: niPhoto,
  };
}
function drawNewItem() {
  // A serial-tracked product starts at 0: its units are booked in by serial afterwards
  $("#niQty").disabled = niTracking === "serial";
  if (niTracking === "serial") $("#niQty").value = "0";
  $("#niPhoto").style.backgroundImage = niPhoto ? `url("${niPhoto}")` : "";
  $("#niPhoto").textContent = niPhoto ? "" : "No photo";
  $("#niPhotoBtn").innerHTML = niPhoto ? "&#128247; Change photo" : "&#128247; Add photo";
  $("#niPhotoDel").style.display = niPhoto ? "" : "none";
  document.querySelectorAll("#niTrack button").forEach((b) => b.classList.toggle("on", b.dataset.v === niTracking));
  $("#niPrintAfter button").classList.toggle("on", niPrintAfter);
  $("#niPrintAfter button").textContent = niPrintAfter ? "\u2713 Print label after saving" : "Don't print a label";
  const v = newItemInput();
  $("#niPreview").replaceChildren(makeLabel("stock", { name: v.name, location: v.location, code: (v.barcode || v.SKU).trim() }).canvas);
}
["niName", "niSku", "niBarcode", "niCatNew", "niLocNew", "niQty", "niReorder"].forEach((id) => ($("#" + id).oninput = () => { poke(); drawNewItem(); }));
$("#niBarcode").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("#niQty").focus(); } }; // scanner presses Enter
[["niCat", "niCatNew"], ["niLoc", "niLocNew"]].forEach(([sel, other]) => ($("#" + sel).onchange = () => {
  const isNew = $("#" + sel).value === NEW_OPT;
  $("#" + other).style.display = isNew ? "" : "none";
  if (isNew) $("#" + other).focus();
  drawNewItem();
}));
document.querySelectorAll("#niTrack button").forEach((b) => (b.onclick = (e) => { e.preventDefault(); niTracking = b.dataset.v; drawNewItem(); }));
$("#niPrintAfter button").onclick = (e) => { e.preventDefault(); niPrintAfter = !niPrintAfter; drawNewItem(); };
$("#niScan").onclick = (e) => { e.preventDefault(); scanWithCamera((code) => { $("#niBarcode").value = code.trim(); drawNewItem(); }); };
// Photos: the same size and format the stock app uses (up to 600 x 600, JPEG 80%).
function shrinkPhoto(dataUrl, side = 600, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, side / img.width, side / img.height);
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => reject(new Error("That picture couldn't be read."));
    img.src = dataUrl;
  });
}
/** The camera, for a photo of a packed order. "" if they came back without taking one. */
function takePicture(title) {
  if (NATIVE && window.Capacitor.Plugins.Camera)
    return window.Capacitor.Plugins.Camera.getPhoto({ quality: 80, resultType: "dataUrl", source: "CAMERA", width: 1600, correctOrientation: true, promptLabelHeader: title })
      .then((p) => (p && p.dataUrl) || "", (e) => { if (/cancel/i.test(e && e.message)) return ""; throw e; });
  return new Promise((resolve, reject) => {
    const f = document.createElement("input");
    f.type = "file"; f.accept = "image/*"; f.capture = "environment";
    f.oncancel = () => resolve("");
    f.onchange = () => { if (!f.files[0]) return resolve(""); const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error("That picture couldn't be read.")); r.readAsDataURL(f.files[0]); };
    f.click();
  });
}
async function usePhoto(dataUrl) {
  try { niPhoto = await shrinkPhoto(dataUrl); drawNewItem(); }
  catch (e) { overlay("Couldn't use that photo", e.message, true); }
}
$("#niPhotoBtn").onclick = async (e) => {
  e.preventDefault(); poke();
  if (NATIVE && window.Capacitor.Plugins.Camera) {
    try {
      const photo = await window.Capacitor.Plugins.Camera.getPhoto({
        quality: 80, resultType: "dataUrl", source: "PROMPT", width: 1200, correctOrientation: true,
        promptLabelHeader: "Product photo", promptLabelPhoto: "Choose from the gallery", promptLabelPicture: "Take a photo",
      });
      if (photo && photo.dataUrl) usePhoto(photo.dataUrl);
    } catch (err) { if (!/cancel/i.test(err && err.message)) overlay("Camera not available", (err && err.message) || "", true); }
    return;
  }
  $("#niPhotoFile").value = ""; $("#niPhotoFile").click();
};
$("#niPhotoFile").onchange = () => {
  const f = $("#niPhotoFile").files[0]; if (!f) return;
  const r = new FileReader(); r.onload = () => usePhoto(r.result); r.readAsDataURL(f);
};
$("#niPhotoDel").onclick = (e) => { e.preventDefault(); niPhoto = ""; drawNewItem(); };

$("#niSave").onclick = async () => {
  const input = newItemInput();
  const problem = S.check(input, niEditId) || (!input.category ? "Type the new category name." : !input.location ? "Type the new location name." : null);
  if (problem) { overlay("Check the details", problem, true); return; }
  overlay(niEditId ? "Saving changes to Payaz Stock…" : "Saving to Payaz Stock…", "", false, true);
  let item;
  if (niEditId) {
    try { item = await withTimeout(S.updateItem(niEditId, input), 20000); }
    catch (e) { overlay("Couldn't save", friendlyError(e), true); return; }
    if (niPrintAfter) {
      if (await doPrint("stock", stockLabelValues(item), 1)) overlay("Saved and printed \u2713", `${item.name} is updated in the stock app.`, false, true);
      else return;
    } else overlay("Changes saved \u2713", `${item.name} is updated in the stock app.`, false, true);
    setTimeout(() => { hideOverlay(); stockSearch = ""; openStock(); }, 1400);
    return;
  }
  try { item = await withTimeout(S.addItem({ ...input, id: niNewId }), 20000); }
  catch (e) { overlay("Not saved yet", `${friendlyError(e)}${isNetworkError(e) ? "\n\nWhat you typed is still here. Tap Save again when the internet is back: it won't be added twice." : ""}`, true); return; }
  takeSession.unshift({ name: item.name, what: `New item added (${item.quantity_on_hand} in stock)`, time: hhmm() });
  if (niPrintAfter) {
    if (await doPrint("stock", stockLabelValues(item), 1)) overlay("Saved and printed \u2713", `${item.name} is in the stock app.`, false, true);
    else return; // print error is showing; the item is saved
  } else overlay("Saved to Payaz Stock \u2713", `${item.name} (SKU ${item.SKU})`, false, true);
  setTimeout(() => { hideOverlay(); stockSearch = ""; openStock(); }, 1400);
};

/* ---------- log screen ---------- */
let search = "";
function openLog() { search = ""; $("#hdrTitle").textContent = "Label log"; show("log"); drawLog(); poke(); syncLabels().then(() => { if ($("#log").classList.contains("on")) drawLog(); }); }
/* ---------- updates: a newer version of this app on GitHub ---------- */
// Checked at start-up and every 3 hours. "Update now" downloads the new app in Chrome;
// Android then asks to install it (settings, sign-ins and PINs are kept).
const RELEASES = "https://api.github.com/repos/Payaz-Ops/payaz-label-station/releases/latest";
const APK_URL = "https://github.com/Payaz-Ops/payaz-label-station/releases/latest/download/payaz-labels.apk";
let update = { latest: 0, checked: 0, error: "" };
async function checkUpdate(force = false) {
  if (!NATIVE || !APP_VERSION) return; // a test or website copy has no version to compare
  if (!force && Date.now() - update.checked < 3 * 3600000) return;
  try {
    const r = await fetch(RELEASES, { headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub said ${r.status}`);
    const m = /v?\d+\.\d+\.(\d+)/.exec((await r.json()).tag_name || "");
    update = { latest: m ? Number(m[1]) : 0, checked: Date.now(), error: "" };
  } catch (e) { update = { ...update, checked: Date.now(), error: friendlyError(e) }; }
  drawUpdate();
}
const updateReady = () => update.latest > APP_VERSION;
function drawUpdate() {
  const b = $("#updateBtn");
  b.style.display = updateReady() && $("#home").classList.contains("on") ? "" : "none";
  b.textContent = `\u2b07 Update to 1.0.${update.latest}`;
  if ($("#settings").classList.contains("on")) drawThisTablet();
}
function startUpdate() {
  overlay(`Update to version 1.0.${update.latest}`,
    "1. Tap Download: Chrome downloads the new app.\n2. Tap Open (or the download notification), then Install.\n   The first time, Android may ask to allow installs from Chrome: allow it, then tap back.\n3. Open Payaz Labels again. Settings, sign-ins and PINs are kept.", false, false,
    { label: "Download", closeLabel: "Not now", run: () => { location.href = APK_URL; } });
}
$("#updateBtn").onclick = startUpdate;
setInterval(() => checkUpdate(), 30 * 60000);
setTimeout(() => checkUpdate(), 5000);
function drawThisTablet() {
  $("#tabletName").textContent = S.deviceName || "Not named (tap to name it, e.g. Tablet 1)";
  $("#appVersion").textContent = APP_VERSION ? `Version 1.0.${APP_VERSION}` : "Test copy (no version number)";
  $("#updateStatus").textContent = !NATIVE || !APP_VERSION ? "" : updateReady() ? `Version 1.0.${update.latest} is available.` : update.error ? `Couldn't check for updates: ${update.error}` : update.checked ? "This is the latest version." : "Checking for updates…";
  $("#updateNow").style.display = updateReady() ? "" : "none";
}
$("#updateNow").onclick = startUpdate;
$("#checkUpdate").onclick = async () => { $("#updateStatus").textContent = "Checking…"; await checkUpdate(true); drawThisTablet(); };
$("#tabletNameBtn").onclick = () => { searchTarget = "tabletname"; drawTyper(); $("#typer").classList.add("on"); };

/* ---------- the shared Log: every tablet's Order Labels, kept in Payaz Stock ---------- */
// Labels printed here are uploaded straight away (or when the internet is back), and
// the Log is refreshed from Payaz Stock, so both tablets show the same list.
let labelsBusy = null, logStale = false; // logStale: the other tablets' labels couldn't be fetched
function syncLabels() {
  if (!S.person || !navigator.onLine) { logStale = true; return Promise.resolve(false); }
  if (labelsBusy) return labelsBusy;
  labelsBusy = (async () => {
    try {
      const done = [];
      for (const e of loadLog().filter((x) => !x.synced)) {
        try { await S.saveLabel(e); done.push(e.id); } catch (x) { if (isNetworkError(x)) break; }
      }
      if (done.length) markLogSynced(done);
      mergeRemoteLog(await S.loadLabels());
      logStale = false;
      return true;
    } catch (x) { logStale = true; return false; } finally { labelsBusy = null; }
  })();
  return labelsBusy;
}
setInterval(() => syncLabels(), 5 * 60000);
S.watch(() => syncLabels());
function setSearch(v) { search = v.slice(0, 40); drawLog(); poke(); }
function drawLog() {
  const q = search.trim().toLowerCase();
  const all = loadLog().slice().reverse(); // newest first
  const rows = all.filter((e) => !q || [e.order, e.sumup, e.tablet].some((v) => (v || "").toLowerCase().includes(q)));
  $("#searchText").innerHTML = search ? `<b>${esc(search)}</b>` : '<span class="ph">Scan or tap to search (order, reader or tablet)</span>';
  $("#clearSearch").style.display = search ? "" : "none";
  $("#logCount").textContent = q ? `${rows.length} of ${all.length} labels` : `${all.length} label${all.length === 1 ? "" : "s"} printed`;
  if (logStale) $("#logCount").textContent += " \u00b7 \u26a0 Couldn't reach Payaz Stock: labels from other tablets may be missing";
  const starts = warrantyStarts(all);
  $("#logBody").innerHTML = rows.map((e) => {
    const r = logRow(e, starts[e.id]);
    return `<tr class="row${r.cancelled ? " cancelled" : ""}" data-id="${esc(e.id)}"><td>${esc(r.order || "-")}${r.custom ? '<small class="logby">Custom label</small>' : ""}</td><td>${r.date}${r.by || r.device ? `<small class="logby">${esc([r.by, r.device].filter(Boolean).join(" \u00b7 "))}${e.synced ? "" : " \u00b7 not uploaded yet"}</small>` : ""}</td><td>${esc(r.sumup || "-")}</td>` +
      `<td>${esc(r.tablet || "-")}</td>` + (r.cancelled ? `<td class="exp">Cancelled ${esc(r.cancelled)}</td></tr>` : r.custom ? `<td>Custom label</td></tr>` : `<td class="${r.expired ? "exp" : ""}">${r.warranty}${r.expired ? " (expired)" : ""}</td></tr>`);
  }).join("");
  $("#logEmpty").textContent = rows.length ? "" : all.length ? "Nothing matches that search." : logStale ? "The Log couldn't be loaded. Check the internet." : "No labels printed yet. Order labels appear here when you print them.";
  $("#logBody").querySelectorAll("tr").forEach((tr) => (tr.onclick = () => {
    const e = all.find((x) => x.id === tr.dataset.id), r = logRow(e, starts[e.id]);
    const what = r.custom ? "Custom label" : "Order";
    // Deleting takes it off every tablet's Log, so managers only (e.g. a test print)
    const del = S.isManager ? { label: "Delete this entry", run: () => overlay(`Delete order ${r.order || ""} from the Log?`, "It goes from the Log on every tablet. To undo an order and put its units back in stock, use Cancel order instead.", false, false,
      { label: "Delete", run: async () => {
        try { if (e.synced) await S.deleteLabel(e.id); deleteLogEntry(e.id); drawLog(); } catch (x) { overlay("Couldn't delete it", friendlyError(x), true); }
      } }) } : null;
    const info = `Printed ${r.date}${r.by ? ` by ${r.by}` : ""}${r.device ? ` (${r.device})` : ""} \u00b7 Reader ${r.sumup || "-"} \u00b7 Tablet ${r.tablet || "-"}`;
    if (r.custom) {
      const sn = r.sumup || r.tablet;
      overlay(`Custom label: ${r.order || "(no text)"}${r.cancelled ? " (cancelled)" : ""}`, `Printed ${r.date}${r.by ? ` by ${r.by}` : ""}${r.device ? ` (${r.device})` : ""} \u00b7 Serial ${sn || "-"}${r.cancelled ? `\nCancelled ${r.cancelled}.` : sn ? "\n\nIts product was taken off stock when this label was printed." : ""}`, false, false,
        S.isManager && !r.cancelled && sn ? { label: "Put back in stock", run: () => confirmCancelOrder(e), second: del } : del);
      return;
    }
    if (r.cancelled) { overlay(`Order ${r.order || "(none)"} (cancelled)`, `${info}\nCancelled ${r.cancelled}.`, false, false, del); return; }
    if (!S.isManager) { overlay(`Order ${r.order || "(none)"}`, `${info} \u00b7 Warranty until ${r.warranty}\n\nTo cancel this order and put its units back in stock, ask a manager.`, false, false, del); return; }
    overlay(`Order ${r.order || "(none)"}`, `${info} \u00b7 Warranty until ${r.warranty}`, false, false,
      { label: "Cancel order", run: () => confirmCancelOrder(e), second: del });
  }));
}
/* ---------- cancel an order after its label was printed (managers) ---------- */
// Its card reader and tablet go back into stock in Payaz Stock (+1 each, history
// entry "Order … cancelled"), and the Log entry is marked cancelled.
function confirmCancelOrder(e) {
  const units = [["Card reader", e.sumup], ["Tablet", e.tablet]].filter(([, sn]) => sn);
  if (e.kind === "custom") {
    overlay(`Put ${units.map(([, sn]) => sn).join(" and ")} back in stock?`, `It was taken off stock with the Custom Label "${e.order}". It goes back into stock and the Log keeps this entry, marked cancelled.`, false, false,
      { label: "Yes, put back", closeLabel: "Keep as it is", run: () => cancelOrder(e) });
    return;
  }
  overlay(`Cancel order ${e.order}?`, units.length
    ? `${units.map(([n, sn]) => `${n} ${sn}`).join(" and ")} will go back into stock, ready for another order. The Log keeps this entry, marked cancelled.`
    : "The Log keeps this entry, marked cancelled. (No units were scanned on it.)", false, false,
    { label: "Yes, cancel order", closeLabel: "Keep order", run: () => cancelOrder(e) });
}
async function cancelOrder(e) {
  const nm = e.kind === "custom" ? `Custom label "${e.order}"` : `Order ${e.order}`;
  const units = [["Card reader", e.sumup], ["Tablet", e.tablet]].filter(([, sn]) => sn);
  if (!navigator.onLine) { overlay("No internet", "Cancelling an order needs the internet (it puts the units back in Payaz Stock and updates the Log on every tablet).", true); return; }
  overlay(`Cancelling ${nm}…`, "", false, true);
  const done = [], problems = [];
  let failed = false; // something went wrong (e.g. lost connection): leave the Log entry as it is
  for (const [name, sn] of units) {
    try {
      const r = await S.cancelDispatch(sn, e.order);
      if (r.kind === "returned") done.push(`${r.unit.item_name || name} ${sn} back in stock${r.newQty !== null ? ` (now ${r.newQty})` : ""}`);
      else if (r.kind === "not_on_order") problems.push(`${name} ${sn} wasn't on this order any more (${serialStatusText(r.unit)}), so it was left as it is.`);
      else problems.push(`${name} ${sn} isn't in Payaz Stock.`);
    } catch (err) { failed = true; problems.push(`${name} ${sn} wasn't put back: ${friendlyError(err)}. Try again.`); }
  }
  // Anything still waiting to send for this order is no longer needed
  queueSave(queueLoad().filter((y) => String(y.order) !== String(e.order)));
  if (!failed) {
    // The shared Log: mark it cancelled for every tablet
    try { if (!e.synced) { await S.saveLabel(e); markLogSynced([e.id]); } await S.cancelLabel(e.id); cancelLogEntry(e.id, S.userName); }
    catch (x) { failed = true; problems.push(`The Log still shows it as not cancelled: ${friendlyError(x)} Tap Cancel order again.`); }
  }
  drawLog();
  overlay(failed ? `${nm} isn't fully cancelled` : problems.length ? `${nm}: check this` : `${nm} cancelled \u2713`, [...done, ...problems].join("\n") || "Marked cancelled in the Log.", problems.length > 0);
}
$("#clearSearch").onclick = () => setSearch("");
$("#exportBtn").onclick = async () => {
  if (!loadLog().length) { overlay("Nothing to export yet", "Print an order label first."); return; }
  try { await exportCsv(); }
  catch (e) { if (!/cancel/i.test(e && e.message)) overlay("Couldn't export", (e && e.message) || String(e), true); }
};
// Search typing pop-up
let searchTarget = "log", serialTyped = "";
const typerValue = () => (searchTarget === "delivery" ? String(dlv.counts[dlv.item] || "") : searchTarget === "look" || searchTarget === "ret" ? serialTyped : String(searchTarget).startsWith("mo_") ? moTyped(searchTarget) : searchTarget === "tabletname" ? settings.tabletName || "" : searchTarget === "offtaken" ? off.takenBy || "" : searchTarget === "offplace" ? off.place : searchTarget === "offserial" ? serialTyped : searchTarget === "dmgnote" ? dmg.note : searchTarget === "dmgserial" ? serialTyped : searchTarget === "spot" ? String(spot.count) : searchTarget === "location" ? locTyped : searchTarget === "bookref" ? bookRef : searchTarget === "serial" ? serialTyped : searchTarget === "count" ? (takeCounted ? String(takeCount) : "") : searchTarget === "stock" ? stockSearch : search);
const typerSet = (v) => {
  if (String(searchTarget).startsWith("mo_")) return moSet(searchTarget, v);
  if (searchTarget === "look" || searchTarget === "ret") { serialTyped = v.toUpperCase().slice(0, 40); return; }
  if (searchTarget === "offplace") { off.place = v.slice(0, 60); drawTake(); return; }
  if (searchTarget === "tabletname") { saveSettings({ tabletName: v.slice(0, 30) }); drawThisTablet(); return; }
  if (searchTarget === "offtaken") { off.takenBy = v.slice(0, 60); drawTake(); return; }
  if (searchTarget === "serial" || searchTarget === "dmgserial" || searchTarget === "offserial") { serialTyped = v.toUpperCase().slice(0, 40); return; }
  if (searchTarget === "dmgnote") { dmg.note = v.slice(0, 200); drawTake(); return; }
  if (searchTarget === "location") { locTyped = v.slice(0, 60); return; }
  if (searchTarget === "spot") { spot.count = Math.min(99999, parseInt(v.replace(/\D/g, ""), 10) || 0); drawTake(); return; }
  if (searchTarget === "delivery") { dlvSet(dlv.item, parseInt(v.replace(/\D/g, ""), 10) || 0); drawTake(); return; }
  if (searchTarget === "bookref") { bookRef = v.toUpperCase().slice(0, 60); drawTake(); return; }
  if (searchTarget === "count") { const d = v.replace(/\D/g, ""); takeCounted = d !== ""; takeCount = Math.min(99999, parseInt(d, 10) || 0); drawTake(); return; }
  return searchTarget === "stock" ? setStockSearch(v) : setSearch(v);
};
$("#searchBtn").onclick = () => { searchTarget = "log"; drawTyper(); $("#typer").classList.add("on"); };
function drawTyper() {
  $("#typerShown").textContent = typerValue() || " ";
  buildKbd($("#typerKbd"), { doneKey: true, current: typerValue() });
}
onKey($("#typerKbd"), (b) => {
  const k = b.dataset.k, c = b.dataset.c;
  if (k === "DONE") {
    $("#typer").classList.remove("on");
    if (searchTarget === "look" && serialTyped.trim()) lookUp(serialTyped.trim());
    if (searchTarget === "ret" && serialTyped.trim()) retScan(serialTyped.trim());
    if (searchTarget === "serial" && serialTyped.trim()) { if (takeMode === "delivery") dlvScan(serialTyped, true); else bookScan(serialTyped, true); }
    if (searchTarget === "offserial" && serialTyped.trim()) offScan(serialTyped.trim());
    if (searchTarget === "dmgserial") { if (serialTyped.trim()) dmgScan(serialTyped.trim()); else if (dmg.item && !dmg.unit) { dmg.serialText = ""; drawTake(); } }
    if (searchTarget === "location" && locTyped.trim() && locDone) locDone(locTyped.trim());
    return;
  }
  const cur = typerValue();
  if (k === "CASE") caseMode = nextCase();
  else if (k === "DEL") typerSet(cur.slice(0, -1));
  else if (k === "SPACE") typerSet(cur + " ");
  else typerSet(cur + (capsNext(cur) ? c : c.toLowerCase()));
  drawTyper();
});
$("#typer").onclick = (e) => { if (e.target.id === "typer") $("#typer").classList.remove("on"); };
$("#backBtn").onclick = async () => {
  if ($("#addme").classList.contains("on")) { await S.cancelPerson(); return showWho(); }
  if ($("#newitem").classList.contains("on")) return openStock();
  if ($("#stock").classList.contains("on") && pickForTake) { pickForTake = false; return openStock("take"); }
  if ($("#stock").classList.contains("on") && stockView === "take" && takeMode && takeMode !== "damage") return leaveJob();
  if ($("#stock").classList.contains("on")) return leaveToHome();
  if ($("#pick").classList.contains("on")) return pausePick();
  if ($("#batch").classList.contains("on")) return openOrders();
  if ($("#units").classList.contains("on")) return leaveUnits();
  if ($("#make").classList.contains("on")) return pauseMake();
  if ($("#morder").classList.contains("on")) return openOrders();
  if ($("#tcheck").classList.contains("on")) return openSettings();
  home();
};
$("#setBtn").onclick = openSettings;

/* ---------- tablet niceties ---------- */
let lockTimer = null;
// Untouched for the sign-out time (Settings, 60 min by default): sign out to "Who's using the
// tablet?". Until then the tablet stays on whatever screen it's on, so a job left for a few
// minutes is still there. A tap, a key or a scan counts as using it.
function poke() {
  clearTimeout(lockTimer);
  if (S.person) lockTimer = setTimeout(() => lockNow(true), settings.lockMins * 60000);
}
document.addEventListener("pointerdown", poke);
document.addEventListener("keydown", poke, true);
document.addEventListener("contextmenu", (e) => e.preventDefault());
// Keep the screen on while the app is open
async function keepAwake() {
  try {
    if (NATIVE && window.Capacitor.Plugins.KeepAwake) await window.Capacitor.Plugins.KeepAwake.keepAwake();
    else if ("wakeLock" in navigator) await navigator.wakeLock.request("screen");
  } catch (e) {}
}
keepAwake();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
// Work offline once loaded
if (!NATIVE && "serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

// Load the label font before drawing any label
const face = new FontFace(LABEL_FONT, "url(fonts/AtkinsonHyperlegible-Bold.ttf)");
face.load().then((f) => document.fonts.add(f)).catch(() => {}).finally(() => { if (active) render(); });

/* ---------- Orders: paid website orders to pick (then make and label) ----------
   Payaz Stock copies paid WooCommerce orders in (it only ever reads the website).
   The parts to pick come from the parts lists set on the website (Website orders >
   Parts lists). Picking only counts the parts (which tablet or card reader goes
   with which order is decided when its Order Label is printed in the make room) and
   moves the order to "To make". Payaz Stock takes the parts off stock as they're picked
   (order.parts_off says what has come off). Orders can be picked one at a time, or together from the combined pick list. */
let oData = { orders: [], recipes: {}, loaded: false, at: 0, failed: false, doneFailed: false }, oTab = "to_pick", oBusy = false, oTimer = null;
const PICK_STALE = 20 * 60000;
const ICONS = [[/card reader/i, "\u{1F4B3}"], [/tablet|lenovo|tab /i, "\u{1F4F1}"], [/box/i, "\u{1F4E6}"], [/lead|cable|plug|charg/i, "\u{1F50C}"], [/screw|washer|insert/i, "\u{1F529}"], [/security|lock/i, "\u{1F512}"], [/sim/i, "\u{1F4F6}"], [/tape|glue/i, "\u{1F9F7}"]];
const partIcon = (it) => {
  if (it && it.image_url && /^(https?:|data:image\/)/i.test(it.image_url)) return `<img src="${esc(it.image_url)}" alt="" onerror="this.replaceWith(document.createTextNode('\u{1F4E6}'))">`;
  const text = it ? `${it.category || ""} ${it.name || ""}` : "";
  return (ICONS.find(([re]) => re.test(text)) || [0, "\u{1F9E9}"])[1];
};
const dayMonth = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
const daysOld = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));
const itemOf = (id) => S.items.find((i) => i.id === id) || null;
const prioRank = (o) => ({ urgent: 0, high: 1 })[o.priority] ?? 2;
/** "4 units" tag on the Orders list for orders done unit by unit (unit tags). */
function unitsTag(o) {
  if (o.stage === "done" && !(o.unit_total > 1)) return "";
  const up = unitPlan(o);
  if (up.total < 2) return "";
  const tagged = (o.units || []).filter((u) => u.reader).length, labelled = (o.units || []).filter((u) => u.labelled_at).length;
  const more = o.stage === "to_make" ? ` \u00b7 ${tagged} of ${up.total} tagged` : o.stage === "to_label" ? ` \u00b7 ${labelled} of ${up.total} labelled` : "";
  return `<span class="o-units">${up.total} units${more}</span> `;
}
const sourceTag = (o) => o.source === "invoice" ? `<b style="color:#0E7C86">Invoice${o.priority === "urgent" ? " \u00b7 URGENT" : o.priority === "high" ? " \u00b7 High" : ""}${o.paid ? "" : " \u00b7 Unpaid"} \u00b7</b> ` : o.source === "manual" ? `<b style="color:#0E7C86">Manual \u00b7</b> ` : o.source === "repair" ? `<b style="color:#7a3fb0">${o.repair_kind === "replacement" ? "Replacement" : o.repair_kind === "exchange" ? "Exchange" : "Repair"} \u00b7</b> ` : "";
const optionText = (o) => (o.lines || []).map((l) => `<b>${l.qty > 1 ? `${l.qty} × ` : ""}${esc(l.name)}</b>${l.options.length ? " · " + l.options.map((x) => esc(/^(yes|no)\b/i.test(x.value) ? `${x.key}: ${x.value}` : x.value)).join(" · ") : ""}`).join(" + ");

async function refreshOrderCounts() {
  if (!S.person) return;
  try {
    await Promise.race([S.syncOrders(), new Promise((r) => setTimeout(r, 8000))]);
    const list = await S.webOrders();
    $("#hoPick").textContent = list.filter((o) => o.stage === "to_pick" && !o.on_hold).length;
    $("#hoMake").textContent = list.filter((o) => o.stage === "to_make" || o.stage === "to_label").length;
  } catch (e) { $("#hoPick").textContent = "–"; $("#hoMake").textContent = "–"; }
}
$("#goOrders").onclick = () => openOrders();
document.querySelectorAll("[data-otab]").forEach((b) => (b.onclick = () => { oTab = b.dataset.otab; drawOrders(); poke(); }));
$("#oRefresh").onclick = () => loadOrders(true, true);

function openOrders(tab) {
  if (tab) oTab = tab === "to_label" ? "to_make" : tab; // made and waiting for labels: shown under To make
  $("#hdrTitle").textContent = "Orders"; show("orders"); poke();
  drawOrders(); loadOrders(!oData.loaded);
  clearInterval(oTimer);
  oTimer = setInterval(() => { if ($("#orders").classList.contains("on")) loadOrders(false); else clearInterval(oTimer); }, 60000);
}
async function loadOrders(showLoading, force = false) {
  if (oBusy) return;
  oBusy = true;
  if (showLoading) overlay("Loading orders…", "", false, true);
  try {
    await Promise.race([S.syncOrders(force), new Promise((r) => setTimeout(r, 15000))]);
    const [orders, recipes, done] = await Promise.all([S.webOrders(), S.orderRecipes(), S.ordersDoneToday().catch(() => null), freshStock(300000)]);
    oData = { orders: [...orders.filter((o) => o.stage !== "done"), ...(done || oData.orders.filter((o) => o.stage === "done"))], recipes, loaded: true, at: Date.now(), failed: false, doneFailed: !done };
    if (showLoading) hideOverlay();
  } catch (e) {
    oData.failed = true;
    if (showLoading) overlay("Couldn't load the orders", friendlyError(e), true);
  } finally { oBusy = false; drawOrders(); }
}
function pickedQty(o) { return (o.picked || []).reduce((n, x) => n + (x.qty || 0), 0); }
const tabOf = (o) => (o.stage === "to_label" ? "to_make" : o.stage === "to_pick" && o.on_hold ? "hold" : o.stage);
const busyOther = (p) => p && p.uid !== (S.user && S.user.uid) && Date.now() - Date.parse(p.at) < PICK_STALE;
const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
function orderStatus(o) {
  const plan = planOrder(o, oData.recipes);
  if (o.stage === "done" && o.outside_flow) return { cls: "ok", text: `Done \u2713 label printed ${timeOf(o.label && o.label.at)} (no pick/make)`, plan };
  if (o.stage === "done") return { cls: "ok", text: o.label && o.label.none ? `Done \u2713 no label ${timeOf(o.label.at)}` : `Done \u2713 label printed ${timeOf(o.label && o.label.at)}`, plan };
  if (o.stage === "to_label") return { cls: "ok", text: isMultiUnit(o) ? "Made: label each unit" : "Made: print its Order Label", plan };
  if (o.stage === "to_make") {
    if (busyOther(o.making)) return { cls: "busy", text: `${o.making.name.split(" ")[0]} is making${o.making.device ? ` (${o.making.device})` : ""}`, plan };
    const n = (o.steps_done || []).length;
    if (n && n >= plan.steps.length) return { cls: "busy", text: "Steps done: tap Made", plan };
    return n ? { cls: "busy", text: `Started: ${Math.min(n, plan.steps.length)} of ${plan.steps.length} steps`, plan } : { cls: "go", text: "Ready to make", plan };
  }
  if (o.on_hold) return { cls: "busy", text: `\u23F8 ${o.on_hold.label}`, plan };
  if (plan.missing.length) return { cls: "bad", text: `Parts not set: ${plan.missing[0]}`, plan, missing: true };
  const p = o.picking;
  if (busyOther(p)) return { cls: "busy", text: `${p.name.split(" ")[0]} is picking${p.device ? ` (${p.device})` : ""}`, plan };
  const short = plan.parts.find((x) => { const it = itemOf(x.item_id); return !it || onSite(it) < x.qty; });
  const total = plan.parts.reduce((n, x) => n + x.qty, 0), done = pickedQty(o);
  if (done > 0) return { cls: "busy", text: `Started: ${Math.min(done, total)} of ${total} picked`, plan };
  if (short) return { cls: "bad", text: `Short: ${(itemOf(short.item_id) || { name: "a deleted item" }).name}`, plan };
  if (!plan.parts.length) return { cls: "go", text: "Nothing to pick", plan };
  return { cls: "go", text: "Ready to pick", plan };
}
const first = (p) => (p && p.name ? esc(p.name.split(" ")[0]) : "?");
function drawOrders() {
  const list = oData.orders.filter((o) => tabOf(o) === oTab)
    .sort((a, b) => oTab === "done" ? ((b.label && b.label.at) || "").localeCompare((a.label && a.label.at) || "") : prioRank(a) - prioRank(b) || (a.date_created || "").localeCompare(b.date_created || ""));
  $("#oCntPick").textContent = oData.orders.filter((o) => tabOf(o) === "to_pick").length;
  $("#oCntHold").textContent = oData.orders.filter((o) => tabOf(o) === "hold").length;
  $("#oCntMake").textContent = oData.orders.filter((o) => tabOf(o) === "to_make").length;
  $("#oCntDone").textContent = oData.orders.filter((o) => o.stage === "done").length;
  document.querySelectorAll("[data-otab]").forEach((b) => b.classList.toggle("on", b.dataset.otab === oTab));
  $("#oHint").textContent = oTab === "to_make" ? "Picked and ready to build" : oTab === "done" ? "Order Label printed today" : oTab === "hold" ? "Waiting for artwork or parts: tap one to release it" : "Oldest first · tap Refresh for the newest orders";
  const old = oData.loaded && oData.failed;
  if (old) $("#oHint").textContent = `\u26a0 Couldn't update: this is the list from ${timeOf(new Date(oData.at).toISOString())}`;
  $("#oHint").classList.toggle("bad", old);
  const nb = oData.loaded ? batchEligible().length : 0;
  $("#oBatch").textContent = `\u{1F9FE} Pick list${nb ? ` (${nb} order${nb === 1 ? "" : "s"})` : ""}`;
  $("#oBatch").style.display = oTab === "to_pick" ? "" : "none";
  if (!oData.loaded) { $("#oList").innerHTML = `<div class="o-empty">${oData.failed ? "Couldn't load the orders. Check the internet, then tap Refresh." : "Loading…"}</div>`; return; }
  $("#oList").innerHTML = list.length ? list.map((o) => {
    const st = orderStatus(o), age = daysOld(o.date_created);
    const right = o.stage === "done" && o.outside_flow ? `Label printed by ${first(o.label)}${o.label && o.label.sumup ? ` \u00b7 reader ${esc(o.label.sumup)}` : ""}` : o.stage === "done" ? `Picked by ${first(o.picked_by)} · made by ${first(o.made_by)}${o.label && o.label.sumup ? ` · reader ${esc(o.label.sumup)}` : ""}`
      : o.stage === "to_label" ? `Made by ${first(o.made_by)}, ${timeOf(o.made_by && o.made_by.at)}`
      : o.stage === "to_make" ? `Picked by ${first(o.picked_by)}, ${dayMonth(o.picked_by && o.picked_by.at)}`
      : `Ordered ${dayMonth(o.date_created)} · ${age} day${age === 1 ? "" : "s"}`;
    return `<button class="o-row" data-oid="${esc(o.id)}"><div class="n">#${esc(o.number)}</div><div class="c">${esc(o.customer || "(no name)")}</div><span class="o-st ${st.cls}">${esc(st.text)}</span>` +
      `<div class="p">${unitsTag(o)}${sourceTag(o)}${optionText(o)}</div><span class="o-age ${age > 14 && o.stage === "to_pick" ? "old" : ""}">${right}</span></button>`;
  }).join("") : `<div class="o-empty">${oTab === "to_make" ? "Nothing waiting to be made." : oTab === "done" ? (oData.doneFailed ? "Couldn't load today's finished orders. Tap Refresh." : "No website orders finished today yet.") : oTab === "hold" ? "No orders on hold." : "No website orders waiting to be picked."}</div>`;
  $("#oList").querySelectorAll("[data-oid]").forEach((b) => (b.onclick = () => {
    const o = oData.orders.find((x) => x.id === b.dataset.oid);
    if (!o) return;
    if (o.stage === "done" && o.label && o.label.none) return overlay(`Order #${o.number} is done`, `Marked done without a label at ${timeOf(o.label.at)} by ${o.label.name || "?"}.${photosText(o)}`, false, false, photoChoice(o));
    if (o.stage === "done") return overlay(`Order #${o.number} is done`, `Order Label printed at ${timeOf(o.label && o.label.at)} by ${(o.label && o.label.name) || "?"}.\nCard reader: ${(o.label && o.label.sumup) || "none"} · Tablet: ${(o.label && o.label.tablet) || "none"}${photosText(o)}`, false, false, photoChoice(o));
    if (o.stage === "to_label") return overlay(`#${o.number} is made`, `Made by ${(o.made_by && o.made_by.name) || "?"} at ${timeOf(o.made_by && o.made_by.at)}. ${isMultiUnit(o) ? "Label each unit next: scan its tag, then its tablet." : "Print its Order Label next."}`, false, false,
      { label: isMultiUnit(o) ? "Label units" : "Print its Order Label", closeLabel: "Cancel", run: () => openOrderLabelFor(o, "", true), second: { label: "Mark as done", run: () => markDoneFlow(o) }, third: { label: "Undo Made", run: () => undoMadeFlow(o) } });
    if (tabOf(o) === "hold") return overlay(`#${o.number} is on hold`, `${o.on_hold.label}. Put on hold by ${o.on_hold.name} on ${dayMonth(o.on_hold.at)}.\nRelease it when it's ready to pick: it goes back to To pick and onto the pick list.`, false, false,
      { label: "Release: ready to pick", closeLabel: "Leave on hold", run: () => setHold(o, false) });
    if (o.stage === "to_make") return openMake(o);
    if (o.source === "manual" && !pickedQty(o) && !busyOther(o.picking)) return manualMenu(o);
    openPick(o);
  }));
}
/** The order on the left of the pick and make screens. */
function orderCardHtml(o, extra = "") {
  return `<div class="o-card"><div class="o-num">#${esc(o.number)}</div><div class="o-cust" style="margin-top:6px">${esc(o.customer || "")}</div>` +
    `<div class="o-small">${esc([o.town, o.shipping_method, `ordered ${dayMonth(o.date_created)}`].filter(Boolean).join(" · "))}</div>` +
    (o.source === "invoice" ? `<div class="o-note" style="background:#e3f6f7;color:#00727c">Invoiced order \u00b7 ${o.paid ? "Paid" : "Not paid yet"}${o.priority && o.priority !== "medium" ? ` \u00b7 ${o.priority === "urgent" ? "URGENT" : o.priority[0].toUpperCase() + o.priority.slice(1)} priority` : ""}</div>` : "") +
    (o.lines || []).map((l) => `<div class="o-prod">${esc(l.name)} × ${l.qty}</div>` + l.options.map((x) => `<div class="o-opt"><b>${esc(x.key)}:</b> ${esc(x.value)}</div>`).join("")).join("") +
    (o.customer_note ? `<div class="o-note">Note: ${esc(o.customer_note)}</div>` : "") + extra + `</div>`;
}

/* ---------- making one order ---------- */
async function openMake(o, takeOver = false) {
  overlay(`Opening #${o.number}…`, "", false, true);
  let r;
  try { r = await S.startMake(o.id, takeOver); }
  catch (e) {
    if (e.code === "busy") return overlay(friendlyError(e), "Only take over if they've stopped. The steps they've ticked are kept.", true, false, { label: "Take over", run: () => openMake(o, true), closeLabel: "Leave it" });
    if (e.code === "moved") { loadOrders(false); return overlay(friendlyError(e), "", true); }
    return overlay("Couldn't open the order", friendlyError(e), true);
  }
  hideOverlay();
  if (r.order.stage === "to_label") return openOrderLabelFor(r.order);
  mk.order = r.order;
  mk.steps = planOrder(r.order, oData.recipes).steps.map((x) => ({ ...x, key: `${x.line_id}|${x.why}|${x.text}` }));
  const keys = new Set(mk.steps.map((x) => x.key)), kept = unsavedFor(o.id, "make"), theirs = r.order.steps_done || [];
  const mine = !!kept && canSend(kept, theirs); // ticked on this tablet without internet
  if (kept && !mine) dropUnsaved(o.id);
  mk.base = theirs; mk.unsaved = mine;
  mk.done = (mine ? kept.list : theirs).filter((k) => keys.has(k));
  mk.msg = mk.steps.length ? ["info", `Build #${r.order.number}, ticking each step as you go.`, "The parts picked for it are in its tray."] : ["info", "No build steps are set for this product.", "Build it as normal, then tap Made."];
  $("#hdrTitle").textContent = `Making #${r.order.number}`; show("make"); poke();
  drawMake(); drawQueue();
  if (mine) queueMakeSave();
}
function drawMake() {
  const o = mk.order;
  if (!o) return;
  const parts = sumByItem(o.picked || []);
  const used = Object.entries(parts).map(([id, q]) => `${q} × ${esc((itemOf(id) || { name: "deleted item" }).name)}`).join(", ");
  $("#mkLeft").innerHTML = orderCardHtml(o, used ? `<div class="o-used"><b>Picked for it:</b> ${used}</div>` : "");
  const n = mk.done.length, total = mk.steps.length;
  $("#mkProg").innerHTML = total ? `Build steps · ${n} of ${total} done <div class="o-bar"><i style="width:${(n / total) * 100}%"></i></div>` : "No build steps set";
  if (mk.unsaved) $("#mkProg").insertAdjacentHTML("beforeend", NOT_SENT);
  $("#mkMsg").innerHTML = mk.msg ? `<div class="o-msg ${mk.msg[0]}">${esc(mk.msg[1])}${mk.msg[2] ? `<small>${esc(mk.msg[2])}</small>` : ""}</div>` : "";
  $("#mkSteps").innerHTML = mk.steps.map((x, i) => {
    const d = mk.done.includes(x.key);
    return `<button class="o-step ${d ? "done" : ""}" data-step="${i}"><div class="bx">${d ? "✓" : ""}</div><div><span class="tx">${esc(x.text)}</span><span class="why">${esc(x.why)}</span></div></button>`;
  }).join("");
  $("#mkSteps").querySelectorAll("[data-step]").forEach((b) => (b.onclick = () => {
    const k = mk.steps[+b.dataset.step].key;
    mk.done = mk.done.includes(k) ? mk.done.filter((x) => x !== k) : [...mk.done, k];
    mk.msg = mk.done.length === mk.steps.length ? ["ok", "All steps done.", "Tap Made, then print the Order Label."] : null;
    drawMake(); poke(); queueMakeSave();
  }));
  const up = unitPlan(o);
  if (up.readers > 1) {
    const tagged = (o.units || []).filter((u) => u.reader).length;
    $("#mkUnits").style.display = ""; $("#mkUnits").textContent = tagged >= up.total ? `Readers tagged ✓ (${tagged})` : `Tag readers · ${tagged} of ${up.total}`;
  } else $("#mkUnits").style.display = "none";
  const left = total - n;
  $("#mkDone").disabled = left > 0;
  $("#mkDone").textContent = left > 0 ? `Tick ${left} more step${left === 1 ? "" : "s"}` : "Made ✓ Next: Order Label";
}
const NOT_SENT = `<span class="o-unsent">No internet: kept on this tablet, sent when it's back</span>`;
function queueMakeSave() {
  if (mk.order) keepUnsaved({ id: mk.order.id, number: mk.order.number, kind: "make", list: mk.done, base: mk.base });
  clearTimeout(mk.saveTimer); mk.saveTimer = setTimeout(() => saveMakeNow({}).catch(() => {}), 700);
}
function saveMakeNow(opts, o = mk.order) {
  clearTimeout(mk.saveTimer);
  if (!o) return Promise.resolve();
  const done = [...mk.done];
  keepUnsaved({ id: o.id, number: o.number, kind: "make", list: done, base: mk.base });
  const run = async () => {
    const here = () => mk.order === o;
    try {
      await S.saveMake(o.id, done, opts);
      unsavedSent(o.id, "make", done);
      if (here()) { mk.base = done; mk.unsaved = false; drawMake(); }
    } catch (e) {
      if (isNetworkError(e)) { if (here()) { mk.unsaved = true; drawMake(); } }
      else if (here()) { mk.msg = ["bad", "That step wasn't saved.", friendlyError(e)]; drawMake(); }
      throw e;
    }
  };
  mk.saving = (mk.saving || Promise.resolve()).catch(() => {}).then(run);
  return mk.saving;
}
async function pauseMake() {
  const o = mk.order;
  mk.order = null;
  if (o) { overlay("Saving…", "", false, true); try { await saveMakeNow({ pause: true }, o); hideOverlay(); } catch (e) { notSaved(e, "ticked"); } drawQueue(); }
  loadOrders(false); openOrders("to_make");
}
$("#mkPause").onclick = () => pauseMake();
$("#mkDone").onclick = () => {
  const o = mk.order;
  if (!o || $("#mkDone").disabled) return;
  const parts = Object.entries(sumByItem(o.picked || [])).filter(([id]) => !(itemOf(id) && itemOf(id).tracking_type === "serial"));
  const list = parts.map(([id, q]) => `${q} × ${(itemOf(id) || { name: "deleted item" }).name}`).join(", ");
  overlay(`Mark #${o.number} as made?`, `${list && !o.parts_off ? `This takes these parts off stock: ${list}.\n` : ""}Tablets and card readers come off stock when you print the Order Label${isMultiUnit(o) ? "s (one per unit)" : ""} next.${isMultiUnit(o) && (o.units || []).filter((u) => u.reader).length < unitPlan(o).total ? `\n\nNot every reader has a unit tag yet: tag them first (Tag readers), or untagged units can't be labelled.` : ""}`, false, false, { label: "Made ✓", closeLabel: "Not yet", run: async () => {
    overlay("Saving…", "", false, true);
    try {
      await saveMakeNow({}, o).catch(() => {});
      const r = await S.madeOrder(o.id);
      mk.order = null; o.stage = "to_label"; dropUnsaved(o.id);
      openOrderLabelFor(o, r.short && r.short.length ? `Stock record was short, so less came off: ${r.short.join("; ")}. Tell a manager.` : "");
    } catch (e) { overlay("Couldn't mark it made", friendlyError(e), true); }
  } });
};
/** Open the Order Label with the website order's number filled in, ready to scan its card reader and tablet. */
function openOrderLabelFor(o, note = "", quiet = false) {
  if (isMultiUnit(o)) {
    openUnits(o, "label", note ? ["bad", "Check this first:", note] : null);
    if (quiet) return;
    return overlay(`#${o.number} made ✓`, `${unitPlan(o).total} units. Scan each unit's tag${unitPlan(o).tablets ? ", then the tablet going in it" : ""}, and its Order Label prints.${note ? `\n\n${note}` : ""}`, !!note,
      false, { label: "Undo Made", closeLabel: "OK", run: () => undoMadeFlow(o) });
  }
  const serialParts = Object.keys(sumByItem(o.picked || [])).map(itemOf).filter((it) => it && it.tracking_type === "serial");
  const reader = serialParts.some((it) => /reader|sumup|stripe|wisepad|solo/i.test(`${it.category} ${it.name}`));
  const tab = serialParts.some((it) => /tablet|lenovo|tab\b/i.test(`${it.category} ${it.name}`));
  openMode("order");
  vals.order = String(o.number); vals.sumup = ""; vals.tablet = "";
  Object.keys(serialInfo).forEach((k) => (serialInfo[k] = null));
  setActive(reader ? "sumup" : tab ? "tablet" : "sumup");
  render();
  const what = [reader ? "the card reader" : "", tab ? "the tablet" : ""].filter(Boolean).join(" and ");
  if (quiet) return;
  overlay(`#${o.number} made ✓`, `${what ? `Now scan ${what} going in this box, then press PRINT.` : "Press PRINT for its Order Label."}${note ? `\n\n${note}` : ""}`, !!note,
    false, { label: "Undo Made", closeLabel: "OK", run: () => undoMadeFlow(o), ...(serialPartsOf(o).length ? {} : { second: { label: "Mark as done (no label)", run: () => markDoneFlow(o) } }) });
}
/** "Add a photo" under a message about an order that's done, if Payaz Stock can take one */
const photoChoice = (o) => { const p = photoButton(o.number); return p && { ...p, closeLabel: "OK" }; };
const photosText = (o) => (o.photo_count ? `\n${o.photo_count} photo${o.photo_count === 1 ? "" : "s"} of it packed` : "");
const serialPartsOf = (o) => Object.keys(sumByItem(o.picked || [])).map(itemOf).filter((it) => it && it.tracking_type === "serial");
/** Mark a made order done without an Order Label (items that don't need one). */
function markDoneFlow(o) {
  const serial = serialPartsOf(o);
  if (serial.length) return overlay(`#${o.number} needs its Order Label`, `It has ${serial.map((it) => it.name).join(" and ")}. The Order Label is where its serial number is recorded and it comes off stock, so print the label instead.`, true, false,
    { label: "Print its Order Label", closeLabel: "Cancel", run: () => openOrderLabelFor(o, "", true) });
  overlay(`Mark #${o.number} as done?`, `No Order Label will be printed. It moves to Done today${o.source === "invoice" ? ", and is marked Done (Shipped) in the Ops dashboard" : ""}.`, false, false, { label: "Mark as done", closeLabel: "Cancel", run: async () => {
    overlay("Saving\u2026", "", false, true);
    try {
      await S.markDone(o.id);
      vals.order = ""; vals.sumup = ""; vals.tablet = ""; Object.keys(serialInfo).forEach((k) => (serialInfo[k] = null));
      openOrders("done"); loadOrders(false);
      overlay(`#${o.number} done \u2713`, "No label needed. It's on the Done today list.", false, false, photoChoice(o));
    } catch (e) { overlay("Couldn't mark it done", friendlyError(e), true); }
  } });
}
/** Undo Made: the order goes back to To make (before its label is printed). Its parts came off
 *  stock when picked and stay with it; an order made before that was so gets them back. */
function undoMadeFlow(o) {
  const parts = Object.entries(sumByItem(o.picked || [])).filter(([id]) => !(itemOf(id) && itemOf(id).tracking_type === "serial"));
  const list = parts.map(([id, q]) => `${q} × ${(itemOf(id) || { name: "deleted item" }).name}`).join(", ");
  overlay(`Undo Made for #${o.number}?`, `${list && !o.parts_off ? `The parts go back into stock: ${list}.\n` : ""}The order goes back to To make, with its ticked steps kept.${list && o.parts_off ? " Keep its parts with it." : ""}`, true, false, { label: "Undo Made", closeLabel: "Keep it made", run: async () => {
    overlay("Undoing…", "", false, true);
    try {
      await S.undoMade(o.id);
      vals.order = ""; vals.sumup = ""; vals.tablet = ""; Object.keys(serialInfo).forEach((k) => (serialInfo[k] = null));
      openOrders("to_make"); loadOrders(false);
      overlay(`Made undone for #${o.number} ✓`, o.parts_off ? "It's on the To make list again. Keep its parts with it." : "Its parts are back in stock and it's on the To make list again.");
    } catch (e) { overlay("Couldn't undo Made", friendlyError(e), true); }
  } });
}

/* ---------- multi-unit orders: unit tags ----------
   An order with more than one card reader (e.g. 4 GivingStations for one church) is done
   unit by unit, so readers and tablets can't get mixed up:
   1. Tag readers (while fitting them): scan each reader's box; a unit tag prints
      ("53228PZ · Unit 1 of 4 · Reader …48433") to stick on that unit.
   2. Label units (after Made): scan a unit's tag, then its tablet; that unit's Order Label
      prints. When every unit is labelled the order is done. */
const isReaderItem = (it) => /reader|sum ?up|stripe|wisepad|solo/i.test(`${it.category || ""} ${it.name || ""}`);
const isTabletItem = (it) => /tablet|lenovo|tab\b/i.test(`${it.category || ""} ${it.name || ""}`);
/** How many units an order has: its card readers (counted from what was picked, else its parts list). */
function unitPlan(o) {
  // Before it's picked (or part-picked) count from its parts list; after, from what was picked
  let parts = o.stage === "to_pick" ? {} : sumByItem(o.picked || []);
  if (!Object.keys(parts).length) parts = sumByItem(planOrder(o, oData.recipes).parts);
  const out = { readers: 0, tablets: 0, readerIds: [], tabletIds: [] };
  for (const [id, q] of Object.entries(parts)) {
    const it = itemOf(id);
    if (!it || it.tracking_type !== "serial") continue;
    if (isReaderItem(it)) { out.readers += q; out.readerIds.push(id); } else if (isTabletItem(it)) { out.tablets += q; out.tabletIds.push(id); }
  }
  out.total = Math.max(out.readers, (o.unit_total || 0));
  return out;
}
const isMultiUnit = (o) => unitPlan(o).readers > 1;
const unitCode = (number, n) => `UNIT-${String(number).trim().toUpperCase()}-${n}`;
function parseUnitCode(code) {
  const m = /^UNIT-(.+)-(\d{1,2})$/i.exec(String(code).trim());
  return m ? { number: m[1].toUpperCase(), n: +m[2] } : null;
}

let un = { order: null, plan: null, phase: "tag", units: [], pending: 0, msg: null, busy: false };
function openUnits(o, phase, msg = null) {
  un.order = o; un.plan = unitPlan(o); un.phase = phase; un.units = withWaiting(o.id, o.units || []); un.pending = 0; un.busy = false;
  un.msg = msg || (phase === "tag"
    ? ["info", "Fit a card reader, then scan the barcode on its box.", "A unit tag prints: stick it on that unit and leave it on until its Order Label goes over it."]
    : ["info", "Scan a unit's tag.", un.plan.tablets ? "Then scan the tablet going in that unit, and its Order Label prints." : "Its Order Label prints."]);
  $("#hdrTitle").textContent = `${phase === "tag" ? "Tag readers" : "Label units"} · #${o.number}`; show("units"); poke();
  drawUnits();
}
function drawUnits() {
  const o = un.order;
  if (!o) return;
  const N = un.plan.total, tagged = un.units.filter((u) => u.reader).length, labelled = un.units.filter((u) => u.labelled_at).length;
  $("#unLeft").innerHTML = orderCardHtml(o, `<div class="o-used"><b>${N} units:</b> ${un.plan.readers} card reader${un.plan.readers === 1 ? "" : "s"}${un.plan.tablets ? `, ${un.plan.tablets} tablet${un.plan.tablets === 1 ? "" : "s"}` : ""}</div>`);
  const n = un.phase === "tag" ? tagged : labelled;
  $("#unProg").innerHTML = `${un.phase === "tag" ? "Readers tagged" : "Units labelled"} · ${n} of ${N} <div class="o-bar"><i style="width:${(n / N) * 100}%"></i></div>`;
  $("#unMsg").innerHTML = un.msg ? `<div class="o-msg ${un.msg[0]}">${esc(un.msg[1])}${un.msg[2] ? `<small>${esc(un.msg[2])}</small>` : ""}</div>` : "";
  const rows = [];
  for (let i = 1; i <= N; i++) {
    const u = un.units.find((x) => x.n === i);
    const done = un.phase === "tag" ? !!(u && u.reader) : !!(u && u.labelled_at);
    const now = un.phase === "label" && un.pending === i;
    const desc = !u || !u.reader ? (un.phase === "tag" ? "Waiting for its card reader" : "<b>Not tagged yet</b>")
      : `Reader <b>${esc(u.reader)}</b>${u.tablet ? ` · Tablet <b>${esc(u.tablet)}</b>` : ""}${u.labelled_at ? " · labelled ✓" : now ? (un.plan.tablets ? " · scan its tablet" : "") : ""}`;
    const btns = u && u.reader && !u.labelled_at
      ? `<button data-reprint="${i}">Reprint tag</button>${un.phase === "tag" ? `<button data-untag="${i}">Remove</button>` : ""}` : "";
    rows.push(`<div class="u-row ${done ? "done" : ""} ${now ? "now" : ""}"><div class="un">Unit ${i}</div><div class="ud">${desc}</div>${btns}</div>`);
  }
  $("#unList").innerHTML = rows.join("");
  $("#unList").querySelectorAll("[data-reprint]").forEach((b) => (b.onclick = () => printUnitTag(+b.dataset.reprint, true)));
  $("#unList").querySelectorAll("[data-untag]").forEach((b) => (b.onclick = () => untagUnit(+b.dataset.untag)));
  $("#unBack").textContent = un.phase === "tag" && mk.order && o.stage !== "to_label" ? "Back to build steps" : "Back to Orders";
  const next = $("#unNext");
  const made = o.stage === "to_label";
  if (un.phase === "tag") { next.textContent = tagged >= N ? (made ? "All tagged ✓ Label units" : "All tagged ✓ Back to build steps") : `Tag ${N - tagged} more`; next.disabled = tagged < N; }
  else if (tagged < N) { next.textContent = `Tag the other ${N - tagged} reader${N - tagged === 1 ? "" : "s"}`; next.disabled = false; }
  else { next.textContent = labelled >= N ? "Done ✓" : `${N - labelled} unit${N - labelled === 1 ? "" : "s"} to label`; next.disabled = true; }
}
function setUnitMsg(tone, a, b = "") { un.msg = [tone, a, b]; drawUnits(); poke(); }
async function printUnitTag(n, again = false) {
  const u = un.units.find((x) => x.n === n);
  if (!u) return;
  const ok = await doPrint("unit", { order: String(un.order.number), n, total: un.plan.total, reader: u.reader, code: unitCode(un.order.number, n) }, 1, false);
  if (ok) { hideOverlay(); setUnitMsg("ok", `✓ Unit ${n} tag ${again ? "printed again" : "printed"}.`, again ? "Stick it on the unit." : `Stick it on unit ${n} (reader …${u.reader.slice(-5)}), then fit the next reader.`); }
}
async function saveUnit(action, n, extra = {}) {
  const r = await S.unitOrder(un.order.id, action, n, un.plan.total, extra.reader || "", extra.tablet || "");
  un.units = r.units ? withWaiting(un.order.id, r.units) : un.units; un.order.units = un.units; un.order.unit_total = un.plan.total;
  return r;
}
function untagUnit(n) {
  const u = un.units.find((x) => x.n === n);
  if (!u) return;
  overlay(`Remove reader ${u.reader} from unit ${n}?`, "Throw that unit tag away. The next reader you scan becomes unit " + n + ".", true, false, { label: "Remove", closeLabel: "Keep it", run: async () => {
    overlay("Saving…", "", false, true);
    try { await saveUnit("untag", n); hideOverlay(); setUnitMsg("info", `Unit ${n} is free again.`, "Throw its old tag away, then scan the reader for it."); }
    catch (e) { overlay("Couldn't save", friendlyError(e), true); }
  } });
}
/** A unit's reader or tablet: look it up and check it can go in this order. kind "reader" | "tablet". */
async function checkUnitSerial(code, kind) {
  const word = kind === "reader" ? "card reader" : "tablet";
  const known = S.findByCode(code);
  if (known) return { bad: [`That's the ${known.name} product barcode.`, `Scan the barcode with the ${word}'s serial number.`] };
  let u = null;
  try { u = await S.lookupSerial(code); } catch (e) { return { bad: ["Couldn't check that serial number.", friendlyError(e)] }; }
  const serial = (u && u.serial_number) || S.normaliseSerial(code);
  if (!u && looksLikeProductBarcode(code)) return { bad: [`${code} looks like a product barcode, not a serial number.`, "Scan the barcode marked S/N or Serial. If it really is the serial, book it in first (Stock, Book in serials)."] };
  if (!u) return { serial, note: `${serial} isn't booked in to Payaz Stock. It will still be recorded on this order. Check it's the ${word}.` };
  const isReader = boxForUnit(u) === "sumup";
  if (kind === "reader" && !isReader) return { bad: [`That's a ${u.item_name || "tablet"}, not a card reader.`, "Scan the card reader's box."] };
  if (kind === "tablet" && isReader) return { bad: [`That's a ${u.item_name || "card reader"}, not a tablet.`, "Scan the tablet's barcode."] };
  if (u.status === "dispatched" && u.order_number && String(u.order_number).toUpperCase() === String(un.order.number).toUpperCase()) return { serial, note: "" };
  if (u.status !== "in_stock") return { bad: [`${serial} (${u.item_name}) is recorded as ${serialStatusText(u)}, not in stock.`, "Use a different one, and tell a manager."] };
  const ids = kind === "reader" ? un.plan.readerIds : un.plan.tabletIds;
  if (ids.length && u.item_id && !ids.includes(u.item_id)) return { bad: [`✗ That's a ${u.item_name}.`, `This order needs ${ids.map((id) => (itemOf(id) || { name: "?" }).name).join(" or ")}.`] };
  return { serial, note: "" };
}
async function unitsScan(code) {
  if (!un.order || !code || un.busy) return;
  poke();
  const tag = parseUnitCode(code);
  if (un.phase === "tag") {
    if (tag) return setUnitMsg("bad", "That's a unit tag.", "Scan the barcode on the card reader's box.");
    const N = un.plan.total;
    const free = [...Array(N).keys()].map((i) => i + 1).find((i) => !un.units.some((u) => u.n === i && u.reader));
    if (!free) return setUnitMsg("bad", `All ${N} readers are tagged.`, "Remove one first if a reader needs swapping.");
    un.busy = true;
    try {
      const c = await checkUnitSerial(code, "reader");
      if (c.bad) return setUnitMsg("bad", ...c.bad);
      const dup = un.units.find((u) => u.reader === c.serial);
      if (dup) return setUnitMsg("bad", `Reader ${c.serial} is already unit ${dup.n}.`, "Scan a different reader's box.");
      try { await saveUnit("tag", free, { reader: c.serial }); }
      catch (e) { return setUnitMsg("bad", "Couldn't save that.", friendlyError(e)); }
      await printUnitTag(free);
      if (c.note) setUnitMsg("info", `✓ Unit ${free} tag printed.`, c.note);
    } finally { un.busy = false; drawUnits(); }
    return;
  }
  // Label units
  if (tag) {
    if (tag.number !== String(un.order.number).toUpperCase()) return setUnitMsg("bad", `✗ That tag is for order ${tag.number}, not #${un.order.number}.`, "Put that unit back with its own order.");
    const u = un.units.find((x) => x.n === tag.n);
    if (!u || !u.reader) return setUnitMsg("bad", `Unit ${tag.n} hasn't been tagged.`, "Check the tag.");
    if (u.labelled_at) return setUnitMsg("bad", `Unit ${tag.n} has already had its Order Label.`, `Reader ${u.reader}${u.tablet ? `, tablet ${u.tablet}` : ""}. Scan the next unit's tag.`);
    un.pending = tag.n;
    if (!un.plan.tablets) return labelUnit(tag.n, "");
    return setUnitMsg("info", `Unit ${tag.n}: reader …${u.reader.slice(-5)}.`, "Now scan the tablet going in this unit.");
  }
  if (!un.pending) return setUnitMsg("bad", "Scan the unit's tag first.", "Then its tablet.");
  un.busy = true;
  try {
    const c = await checkUnitSerial(code, "tablet");
    if (c.bad) return setUnitMsg("bad", ...c.bad);
    const dup = un.units.find((u) => u.tablet === c.serial && u.n !== un.pending);
    if (dup) return setUnitMsg("bad", `Tablet ${c.serial} is already in unit ${dup.n}.`, "Scan a different tablet.");
    un.busy = false;
    await labelUnit(un.pending, c.serial, c.note);
  } finally { un.busy = false; }
}
/** Save that a unit's label has printed. Without internet it's kept and sent later, so the next
 *  unit can carry on. Anything else offers to try again: null if they leave it. */
async function saveLabelled(n, tablet) {
  const waiting = queueAddUnit(un.order, n, un.plan.total, tablet);
  const sent = () => queueSave(queueLoad().filter((y) => !queueSame(waiting, y)));
  for (;;) {
    try {
      const r = await withTimeout(saveUnit("label", n, { tablet }), 35000);
      sent(); return r;
    } catch (e) {
      // It had saved already and only the answer was lost: the order is done
      if (e.code === "done") { sent(); return { done: true }; }
      if (isNetworkError(e)) {
        un.units = withWaiting(un.order.id, un.units); un.order.units = un.units;
        return { queued: true, done: un.units.length >= un.plan.total && un.units.every((u) => u.labelled_at) };
      }
      sent();
      const again = await new Promise((resolve) => {
        const answer = (yes) => { $("#ovBtn").onclick = hideOverlay; hideOverlay(); resolve(yes); };
        overlay(`Unit ${n}'s label printed, but isn't saved yet`, `${friendlyError(e)}\n\nDon't print it again. Tap Try again, or tell a manager.`, true, false, { label: "Try again", closeLabel: "Leave it", run: () => answer(true) });
        $("#ovBtn").onclick = () => answer(false);
      });
      if (!again) return null;
      overlay("Saving\u2026", "", false, true);
    }
  }
}
async function labelUnit(n, tablet, note = "") {
  const u = un.units.find((x) => x.n === n), o = un.order;
  const values = { order: String(o.number), sumup: u.reader, ...(tablet ? { tablet } : {}) };
  un.busy = true;
  try {
    if (!(await doPrint("all", values, 1, true))) return;
    overlay("Printed ✓", "Recording in Payaz Stock…", false, true);
    const d = await recordDispatch(values);
    if (d.queued.length) d.problems.push(`No internet: ${d.queued.join(" and ")} will be recorded in Payaz Stock automatically as soon as it's back.`);
    const r = await saveLabelled(n, tablet);
    if (!r) return;
    un.pending = 0;
    if (r.queued && !d.queued.length) d.problems.push(`No internet: unit ${n} will be marked labelled in Payaz Stock automatically as soon as it's back. Don't print it again.`);
    if (r.done) {
      oData.loaded && loadOrders(false);
      const fin = () => { un.order = null; openOrders("done"); };
      const photo = photoButton(o.number, fin, () => { $("#ovBtn").onclick = hideOverlay; });
      overlay(`#${o.number} done ✓`, [`All ${un.plan.total} units labelled. ${r.queued ? "It moves to the Done today list" : "It's on the Done today list"}${o.source === "invoice" ? " and marked Done (Shipped) in the Ops dashboard" : ""}.`, ...d.problems].join("\n"), !!d.problems.length, false, photo && { ...photo, closeLabel: "OK" });
      $("#ovBtn").onclick = () => { hideOverlay(); $("#ovBtn").onclick = hideOverlay; fin(); };
      return;
    }
    if (d.problems.length) overlay(`Unit ${n} printed, but check this`, d.problems.join("\n"), true); else hideOverlay();
    setUnitMsg("ok", `✓ Unit ${n} labelled.${note ? "" : ""}`, `${note ? note + " " : ""}Stick its Order Label over the unit tag, then scan the next unit's tag.`);
  } finally { un.busy = false; drawUnits(); }
}
$("#unBack").onclick = () => leaveUnits();
$("#unNext").onclick = () => {
  if ($("#unNext").disabled || !un.order) return;
  if (un.phase === "label") return openUnits(un.order, "tag"); // some readers not tagged yet
  if (un.order.stage === "to_label") return openUnits(un.order, "label");
  leaveUnits();
};
function leaveUnits() {
  const o = un.order;
  un.order = null;
  if (un.phase === "tag" && mk.order && o && o.stage !== "to_label") { $("#hdrTitle").textContent = `Making #${mk.order.number}`; if (o) mk.order.units = o.units; show("make"); return drawMake(); }
  loadOrders(false); openOrders("to_make");
}
$("#mkUnits").onclick = () => { if (mk.order) openUnits(mk.order, "tag"); };

/* ---------- picking one order ---------- */
async function openPick(o, takeOver = false) {
  if (!o) return;
  const st = orderStatus(o);
  if (st.missing) return overlay(`Parts not set for ${st.plan.missing.join(", ")}`, "A manager can set them on the website: Payaz Stock > Orders > Parts lists.", true);
  overlay(`Opening #${o.number}…`, "", false, true);
  let r;
  try { r = await S.startPick(o.id, takeOver); }
  catch (e) {
    if (e.code === "busy") return overlay(friendlyError(e), "Only take over if they've stopped. Their picked items so far are kept.", true, false, { label: "Take over", run: () => openPick(o, true), closeLabel: "Leave it" });
    if (e.code === "moved" || e.code === "closed") { loadOrders(false); return overlay(friendlyError(e), "", true); }
    return overlay("Couldn't open the order", friendlyError(e), true);
  }
  hideOverlay();
  pk.order = r.order;
  pk.rows = planOrder(r.order, oData.recipes).parts.map((x) => ({ ...x, item: itemOf(x.item_id) }));
  const keys = new Set(pk.rows.map((x) => x.key));
  const theirs = r.order.picked || [], kept = unsavedFor(o.id, "pick");
  const mine = !!kept && canSend(kept, theirs); // picked on this tablet without internet
  if (kept && !mine) dropUnsaved(o.id);
  pk.picked = (mine ? kept.list : theirs).filter((x) => keys.has(x.key)).map(({ serial, ...x }) => x);
  pk.base = theirs;
  pk.seen = [];
  pk.unsaved = mine;
  pk.msg = pk.picked.length ? ["info", `Carrying on: ${pk.picked.length} already picked.`, "Scan the next part."] : ["info", `Put everything in a tray marked ${r.order.number}.`, "Go to the highlighted shelf and scan the part."];
  if (kept && !mine) pk.msg = ["bad", "Someone else has carried on with this order since.", `This tablet's own list (${workText(kept)} without internet) wasn't used. Check the tray against the list.`];
  $("#hdrTitle").textContent = `Picking #${r.order.number}`; show("pick"); poke();
  drawPick(); drawQueue();
  if (mine) queuePickSave();
}
/** How many more of a part this order needs from the shelf (what was picked before has already come off stock). */
const stillNeeded = (id) => pk.rows.filter((x) => x.item_id === id).reduce((n, x) => n + x.qty, 0) - (((pk.order.parts_off || {})[id] || {}).want || 0);
const rowDone = (row) => pk.picked.filter((x) => x.key === row.key).reduce((n, x) => n + x.qty, 0);
const rowLeft = (row) => Math.max(0, row.qty - rowDone(row));
function drawPick() {
  const o = pk.order;
  if (!o) return;
  $("#pkLeft").innerHTML = orderCardHtml(o);
  const total = pk.rows.reduce((n, x) => n + x.qty, 0), done = pk.rows.reduce((n, x) => n + Math.min(x.qty, rowDone(x)), 0);
  $("#pkProg").innerHTML = `${done} of ${total} picked <div class="o-bar"><i style="width:${total ? (done / total) * 100 : 100}%"></i></div>${pk.unsaved ? NOT_SENT : ""}`;
  $("#pkMsg").innerHTML = pk.msg ? `<div class="o-msg ${pk.msg[0]}">${esc(pk.msg[1])}${pk.msg[2] ? `<small>${esc(pk.msg[2])}</small>` : ""}</div>` : "";
  const next = pk.rows.findIndex((x) => rowLeft(x) > 0);
  $("#pkParts").innerHTML = pk.rows.length ? pk.rows.map((row, i) => {
    const it = row.item, d = rowDone(row), full = d >= row.qty, serial = it && it.tracking_type === "serial";
    const have = it ? onSite(it) : 0;
    const how = !it ? `<span class="short">This item has been deleted from Payaz Stock. Tell a manager.</span>`
      : `${it.location ? `Shelf <span class="o-loc">${esc(it.location)}</span> · ` : ""}${serial ? "tap ✓ (serial is scanned at Make)" : "scan the barcode, or tap ✓"}${!full && have < stillNeeded(row.item_id) ? ` · <span class="short">only ${have} on site</span>` : ""}`;
    return `<button class="o-part ${full ? "got" : i === next ? "next" : ""}" data-row="${i}"><div class="ic">${partIcon(it)}</div><div style="min-width:0">` +
      `<div class="why">${esc(row.why)}</div><div class="nm">${esc(it ? it.name : "Deleted item")}</div><div class="how">${how}</div></div>` +
      `<div class="o-qty">${Math.min(d, row.qty)} / ${row.qty}<small>${full ? "picked ✓" : "to pick"}</small></div></button>`;
  }).join("") : `<div class="o-empty">Nothing to pick for this order (its products are set as "Nothing to pick").</div>`;
  $("#pkParts").querySelectorAll("[data-row]").forEach((b) => (b.onclick = () => tapRow(+b.dataset.row)));
  const left = total - done;
  $("#pkDone").disabled = left > 0;
  $("#pkDone").textContent = left > 0 ? `Pick ${left} more` : "Picked ✓ Send to Make";
  const nb = $("#pkParts").querySelector(".next");
  if (nb) nb.scrollIntoView({ block: "nearest" });
}
function setPickMsg(kind, text, sub) { pk.msg = [kind, text, sub || ""]; drawPick(); }
function tapRow(i) {
  const row = pk.rows[i];
  if (!row || !row.item) return;
  poke();
  if (rowLeft(row) === 0) {
    return overlay(`Put one ${row.item.name} back?`, "Only if it was picked by mistake.", false, false, { label: "Put one back", closeLabel: "Keep it", run: () => {
      const idx = pk.picked.map((x) => x.key).lastIndexOf(row.key);
      if (idx >= 0) { pk.picked.splice(idx, 1); pk.seen = []; setPickMsg("info", `Taken off: one ${row.item.name}.`, "Put it back on the shelf."); queuePickSave(); }
    } });
  }
  // Serial-tracked parts (card readers, tablets) are ticked here too: their serial numbers
  // are scanned later, at Make / Order Label, not while picking.
  addPicked(row, "");
}
function addPicked(row, serial) {
  pk.picked.push({ key: row.key, item_id: row.item_id, qty: 1, at: new Date().toISOString() });
  if (serial) pk.seen.push(serial); // only to catch the same unit scanned twice; not attached to the order
  const nxt = pk.rows.find((x) => rowLeft(x) > 0);
  setPickMsg("ok", `✓ ${row.item ? row.item.name : "Part"}${serial ? ` ${serial}` : ""} picked.`,
    nxt ? `Next: ${nxt.item ? nxt.item.name : "deleted item"}${nxt.item && nxt.item.location ? ` from shelf ${nxt.item.location}` : ""}.` : "Everything is picked. Tap Send to Make.");
  queuePickSave();
}
async function pickScan(code) {
  if (!pk.order || !code) return;
  poke();
  let item = S.findByCode(code), serial = ""; // a serial item's box barcode counts as picking one
  if (!item) {
    let unit = null;
    try { unit = await S.lookupSerial(code); } catch (e) { return setPickMsg("bad", "Couldn't check that serial number.", friendlyError(e)); }
    if (!unit) return setPickMsg("bad", `${code} isn't in Payaz Stock.`, "Scan again, or check it has been booked in.");
    item = itemOf(unit.item_id) || { id: unit.item_id, name: unit.item_name, category: "" };
    serial = unit.serial_number || S.normaliseSerial(code);
    if (pk.seen.includes(serial)) return setPickMsg("bad", `You've already scanned ${serial}.`, "Scan a different one.");
    if (unit.status !== "in_stock") return setPickMsg("bad", `${serial} (${item.name}) is recorded as ${String(unit.status).replace("_", " ")}, not in stock.`, "Use a different one, and tell a manager.");
  }
  const rows = pk.rows.filter((x) => x.item_id === item.id);
  const row = rows.find((x) => rowLeft(x) > 0);
  if (!row) {
    const back = item.location ? ` Put it back on shelf ${item.location}.` : " Put it back.";
    if (rows.length) return setPickMsg("bad", `You already have every ${item.name} this order needs.`, back.trim());
    const similar = item.tracking_type === "serial" && pk.rows.find((x) => rowLeft(x) > 0 && x.item && x.item.tracking_type === "serial" && item.category && x.item.category === item.category);
    return setPickMsg("bad", similar ? `✗ That's a ${item.name}, not a ${similar.item.name}.` : `✗ This order doesn't need a ${item.name}.`,
      (similar ? `This order needs a ${similar.item.name}.` : "") + back);
  }
  addPicked(row, serial);
}
function queuePickSave() {
  if (pk.order) keepUnsaved({ id: pk.order.id, number: pk.order.number, kind: "pick", list: pk.picked, base: pk.base });
  clearTimeout(pk.saveTimer);
  pk.saveTimer = setTimeout(() => savePickNow({}).catch(() => {}), 700);
}
async function savePickNow(opts, o = pk.order) {
  clearTimeout(pk.saveTimer);
  if (!o) return;
  const picked = [...pk.picked]; // as it is now: another order may be open by the time this runs
  keepUnsaved({ id: o.id, number: o.number, kind: "pick", list: picked, base: pk.base });
  const run = async () => {
    const here = () => pk.order === o;
    try {
      const r = await S.savePick(o.id, picked, opts);
      unsavedSent(o.id, "pick", picked);
      if (opts.finish || opts.pause) S.loadedAt = 0; // parts have come off stock: load the new counts
      if (here()) { pk.base = picked; pk.unsaved = false; drawPick(); }
      return r;
    } catch (e) {
      if (isNetworkError(e)) { if (here()) { pk.unsaved = true; drawPick(); } }
      else if (here()) setPickMsg("bad", "That part wasn't saved.", friendlyError(e));
      throw e;
    }
  };
  pk.saving = (pk.saving || Promise.resolve()).catch(() => {}).then(run);
  return pk.saving;
}
$("#pkDone").onclick = async () => {
  const o = pk.order;
  if (!o || $("#pkDone").disabled) return;
  overlay("Saving…", "", false, true);
  try {
    const r = await savePickNow({ finish: true });
    pk.order = null;
    const short = (r && r.short) || [];
    overlay(`Order #${o.number} picked ✓`, `It's now on the To make list on both tablets. Take the tray to the make area.${short.length ? `\n\nPayaz Stock's count was too low for: ${short.join("; ")}. Tell a manager so it can be counted.` : ""}`);
    loadOrders(false); openOrders("to_pick");
  } catch (e) {
    overlay("Couldn't finish picking", friendlyError(e), true);
  }
};
/** Pausing an order without an answer from Payaz Stock: say truthfully where the work is. */
function notSaved(e, did) {
  if (isNetworkError(e)) overlay("No internet: kept on this tablet", `What you've ${did} is safe here and is sent by itself when the internet is back. Until then, carry on with this order on this tablet only.`);
  else overlay("Couldn't save", friendlyError(e), true);
}
async function pausePick() {
  const o = pk.order;
  pk.order = null;
  if (o) { overlay("Saving…", "", false, true); try { await savePickNow({ pause: true }, o); hideOverlay(); } catch (e) { notSaved(e, "picked"); } drawQueue(); }
  loadOrders(false); openOrders();
}
$("#pkPause").onclick = () => pausePick();
$("#pkHold").onclick = () => {
  const o = pk.order;
  if (!o) return;
  overlay(`Put #${o.number} on hold?`, "It comes off To pick and the pick list until you release it (Orders > On hold). Anything already picked for it is kept.", false, false, {
    label: "Waiting for artwork", closeLabel: "Cancel", run: () => holdFromPick("artwork"),
    second: { label: "Waiting for parts", run: () => holdFromPick("parts") },
  });
};
async function holdFromPick(reason) {
  const o = pk.order;
  if (!o) return;
  overlay("Saving\u2026", "", false, true);
  try {
    await savePickNow({ pause: true }, o);
    await S.holdOrder(o.id, true, reason);
    pk.order = null;
    openOrders("to_pick"); loadOrders(false);
    overlay(`#${o.number} is on hold`, `${reason === "artwork" ? "Waiting for artwork" : "Waiting for parts"}. Find it under Orders > On hold, and release it when it's ready.`);
  } catch (e) { overlay("Couldn't put it on hold", friendlyError(e), true); }
}
async function setHold(o, hold) {
  overlay("Saving\u2026", "", false, true);
  try {
    await S.holdOrder(o.id, hold);
    await loadOrders(false);
    overlay(hold ? `#${o.number} is on hold` : `#${o.number} released \u2713`, hold ? "" : "It's back in To pick and on the pick list.");
  } catch (e) { overlay("Couldn't change it", friendlyError(e), true); }
}

/* ---------- combined pick list: pick the parts for several orders in one go ----------
   Totals of every part needed for the orders on the list, in shelf order. Each scan
   (or tap, for parts with no barcode) counts one. When finished, every order that is
   fully covered (oldest first) moves to To make; the rest stay in To pick. Counts are
   kept on this tablet until finished, so a sleep or a power cut doesn't lose them. */
const BT_KEY = "payaz-picklist";
let bt = { ids: [], counts: {}, seen: [], msg: null, started: "" };
function btSave() { try { localStorage.setItem(BT_KEY, JSON.stringify({ ...bt, msg: null, uid: S.user && S.user.uid })); } catch (e) {} }
function btRestore() {
  try {
    const j = JSON.parse(localStorage.getItem(BT_KEY) || "null");
    if (j && j.uid === (S.user && S.user.uid) && Date.now() - Date.parse(j.started) < 12 * 3600000) return j;
  } catch (e) {}
  return null;
}
/** Orders that can go on a pick list: waiting, parts set, not started or being picked on their own. */
function batchEligible() {
  return oData.orders.filter((o) => {
    if (o.stage !== "to_pick" || o.on_hold || pickedQty(o) > 0) return false;
    const p = o.picking;
    if (p && Date.now() - Date.parse(p.at) < PICK_STALE) return false;
    return !planOrder(o, oData.recipes).missing.length;
  }).sort((a, b) => prioRank(a) - prioRank(b) || (a.date_created || "").localeCompare(b.date_created || ""));
}
const sumByItem = (parts) => parts.reduce((m, x) => { m[x.item_id] = (m[x.item_id] || 0) + x.qty; return m; }, {});
function btState() {
  const orders = batchEligible().filter((o) => bt.ids.includes(o.id)).map((o) => ({ o, plan: planOrder(o, oData.recipes) }));
  const need = {}, forOrders = {};
  for (const { plan } of orders) for (const [id, q] of Object.entries(sumByItem(plan.parts))) { need[id] = (need[id] || 0) + q; forOrders[id] = (forOrders[id] || 0) + 1; }
  // Which orders the counted parts cover, oldest first
  const left = { ...bt.counts }, covered = new Set(), missing = {};
  for (const { o, plan } of orders) {
    const n = sumByItem(plan.parts), short = Object.entries(n).find(([id, q]) => (left[id] || 0) < q);
    if (short) { missing[o.id] = short; continue; }
    Object.entries(n).forEach(([id, q]) => (left[id] -= q));
    covered.add(o.id);
  }
  const locOf = (id) => (itemOf(id) && itemOf(id).location) || "~";
  const rows = Object.keys({ ...need, ...bt.counts }).filter((id) => need[id] || bt.counts[id])
    .sort((a, b) => locOf(a).localeCompare(locOf(b), "en", { numeric: true }) || ((itemOf(a) || {}).name || "").localeCompare((itemOf(b) || {}).name || ""));
  return { orders, need, forOrders, covered, missing, rows };
}
function openBatch() {
  if (!oData.loaded) return;
  const saved = btRestore(), eligible = batchEligible().map((o) => o.id);
  if (!eligible.length) return overlay("Nothing for a pick list", "Every waiting order is already being picked, or still needs its parts set on the website (Orders > Parts lists).");
  if (saved) bt = { ...saved, ids: saved.ids.filter((id) => eligible.includes(id)), msg: ["info", "Carrying on with your pick list.", "Scan the next part."] };
  else bt = { ids: eligible, counts: {}, seen: [], started: new Date().toISOString(), msg: ["info", "Pick every part on the list, in shelf order.", "Scan each one, or tap it to tick it off. No serial numbers needed until Make."] };
  $("#hdrTitle").textContent = "Pick list"; show("batch"); poke();
  btSave(); drawBatch();
}
$("#oBatch").onclick = () => openBatch();
function drawBatch() {
  const st = btState(), eligible = batchEligible();
  $("#btOrders").innerHTML = eligible.map((o) => {
    const on = bt.ids.includes(o.id), m = st.missing[o.id];
    const sub = !on ? "Left out" : st.covered.has(o.id) ? "✓ All its parts are picked" : m ? `Still needs ${(itemOf(m[0]) || { name: "a part" }).name}` : "";
    return `<button class="o-bo ${on ? "on" : "off"}" data-bo="${esc(o.id)}"><div class="bx">${on ? "✓" : ""}</div><div class="t">#${esc(o.number)} ${esc(o.customer || "")}</div>` +
      `<div class="s ${on && st.covered.has(o.id) ? "ok" : on && m ? "bad" : ""}">${esc(sub)}</div></button>`;
  }).join("");
  $("#btOrders").querySelectorAll("[data-bo]").forEach((b) => (b.onclick = () => {
    const id = b.dataset.bo; bt.ids = bt.ids.includes(id) ? bt.ids.filter((x) => x !== id) : [...bt.ids, id]; btSave(); drawBatch(); poke();
  }));
  const held = oData.orders.filter((o) => o.stage === "to_pick" && o.on_hold).length;
  const other = oData.orders.filter((o) => o.stage === "to_pick" && !o.on_hold).length - eligible.length;
  $("#btOther").textContent = [held ? `${held} order${held === 1 ? " is" : "s are"} on hold.` : "",
    other > 0 ? `${other} other order${other === 1 ? " isn't" : "s aren't"} on this list (parts not set, or being picked on their own).` : ""].filter(Boolean).join(" ");
  const total = Object.values(st.need).reduce((a, b) => a + b, 0);
  const done = Object.entries(st.need).reduce((n, [id, q]) => n + Math.min(q, bt.counts[id] || 0), 0);
  $("#btProg").innerHTML = `${done} of ${total} parts picked <div class="o-bar"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div>${st.covered.size} of ${st.orders.length} orders ready`;
  $("#btMsg").innerHTML = bt.msg ? `<div class="o-msg ${bt.msg[0]}">${esc(bt.msg[1])}${bt.msg[2] ? `<small>${esc(bt.msg[2])}</small>` : ""}</div>` : "";
  const next = st.rows.find((id) => (bt.counts[id] || 0) < (st.need[id] || 0));
  $("#btParts").innerHTML = st.rows.length ? st.rows.map((id) => {
    const it = itemOf(id), need = st.need[id] || 0, got = bt.counts[id] || 0, serial = it && it.tracking_type === "serial";
    const cls = got > need ? "extra" : got >= need ? "got" : id === next ? "next" : "";
    const have = it ? onSite(it) : 0;
    const how = !it ? `<span class="short">Deleted from Payaz Stock. Tell a manager.</span>`
      : `${it.location ? `Shelf <span class="o-loc">${esc(it.location)}</span> · ` : ""}${serial ? "tap ✓ (serial is scanned at Make)" : "scan the barcode, or tap ✓"}` +
        (got > need ? ` · <span class="short">${got - need} too many: put back</span>` : need > got && have < need ? ` · <span class="short">only ${have} on site</span>` : "");
    return `<button class="o-part ${cls}" data-bi="${esc(id)}"><div class="ic">${partIcon(it)}</div><div style="min-width:0">` +
      `<div class="why">For ${st.forOrders[id] || 0} order${st.forOrders[id] === 1 ? "" : "s"}</div><div class="nm">${esc(it ? it.name : "Deleted item")}</div><div class="how">${how}</div></div>` +
      `<div class="o-qty">${got} / ${need}<small>${got >= need && need ? "picked ✓" : "to pick"}</small></div></button>`;
  }).join("") : `<div class="o-empty">Tick some orders on the left.</div>`;
  $("#btParts").querySelectorAll("[data-bi]").forEach((b) => (b.onclick = () => batchTap(b.dataset.bi)));
  $("#btDone").disabled = st.covered.size === 0;
  $("#btDone").textContent = st.covered.size ? `Send ${st.covered.size} order${st.covered.size === 1 ? "" : "s"} to Make` : "Pick a whole order first";
  const nx = $("#btParts").querySelector(".next");
  if (nx) nx.scrollIntoView({ block: "nearest" });
}
function btMsg(kind, text, sub) { bt.msg = [kind, text, sub || ""]; drawBatch(); }
function btCount(id, serial) {
  bt.counts[id] = (bt.counts[id] || 0) + 1;
  if (serial) bt.seen.push({ serial, item_id: id }); // only to catch the same unit scanned twice
  btSave();
  const st = btState(), it = itemOf(id), nxt = st.rows.find((x) => (bt.counts[x] || 0) < (st.need[x] || 0));
  btMsg("ok", `✓ ${it ? it.name : "Part"}: ${bt.counts[id]} of ${st.need[id] || 0}`,
    nxt ? `Next: ${(itemOf(nxt) || {}).name || "part"}${itemOf(nxt) && itemOf(nxt).location ? ` from shelf ${itemOf(nxt).location}` : ""}.` : "Everything is picked. Tap Send to Make.");
}
function batchTap(id) {
  const it = itemOf(id), st = btState(), got = bt.counts[id] || 0, need = st.need[id] || 0;
  if (!it) return;
  poke();
  if (got >= need && got > 0) {
    return overlay(`Put one ${it.name} back?`, got > need ? `You have ${got - need} more than the orders need.` : "Only if it was picked by mistake.", false, false, { label: "Put one back", closeLabel: "Keep it", run: () => {
      bt.counts[id] = got - 1;
      const i = bt.seen.map((x) => x.item_id).lastIndexOf(id); if (i >= 0) bt.seen.splice(i, 1);
      btSave(); btMsg("info", `Taken off: one ${it.name}.`, "Put it back on the shelf.");
    } });
  }
  // Serial-tracked parts are ticked too: serial numbers are scanned at Make, not while picking.
  btCount(id, "");
}
async function batchScan(code) {
  if (!code || !$("#batch").classList.contains("on")) return;
  poke();
  let item = S.findByCode(code), serial = ""; // a serial item's box barcode counts as picking one
  if (!item) {
    let unit = null;
    try { unit = await S.lookupSerial(code); } catch (e) { return btMsg("bad", "Couldn't check that serial number.", friendlyError(e)); }
    if (!unit) return btMsg("bad", `${code} isn't in Payaz Stock.`, "Scan again, or check it has been booked in.");
    item = itemOf(unit.item_id) || { id: unit.item_id, name: unit.item_name, category: "" };
    serial = unit.serial_number || S.normaliseSerial(code);
    if (bt.seen.some((x) => x.serial === serial)) return btMsg("bad", `You've already scanned ${serial}.`, "Scan a different one.");
    if (unit.status !== "in_stock") return btMsg("bad", `${serial} (${item.name}) is recorded as ${String(unit.status).replace("_", " ")}, not in stock.`, "Use a different one, and tell a manager.");
  }
  const st = btState(), need = st.need[item.id] || 0, got = bt.counts[item.id] || 0;
  const back = item.location ? ` Put it back on shelf ${item.location}.` : " Put it back.";
  if (!need) {
    const similar = item.tracking_type === "serial" && st.rows.find((id) => (bt.counts[id] || 0) < (st.need[id] || 0) && itemOf(id) && itemOf(id).tracking_type === "serial" && item.category && itemOf(id).category === item.category);
    return btMsg("bad", similar ? `✗ That's a ${item.name}, not a ${itemOf(similar).name}.` : `✗ None of these orders need a ${item.name}.`, (similar ? `These orders need ${itemOf(similar).name}.` : "") + back);
  }
  if (got >= need) return btMsg("bad", `You already have all ${need} ${item.name} needed.`, back.trim());
  btCount(item.id, serial);
}
$("#btClear").onclick = () => overlay("Start the pick list again?", "All the counts go back to zero. Put the parts you've picked back first, or count them again.", false, false, {
  label: "Start again", closeLabel: "Cancel", run: () => { bt.counts = {}; bt.seen = []; btSave(); btMsg("info", "Counts cleared.", "Scan each part again."); },
});
$("#btDone").onclick = () => {
  const st = btState();
  if (!st.covered.size) return;
  const send = st.orders.filter(({ o }) => st.covered.has(o.id));
  const stay = st.orders.filter(({ o }) => !st.covered.has(o.id));
  const used = {};
  send.forEach(({ plan }) => Object.entries(sumByItem(plan.parts)).forEach(([id, q]) => (used[id] = (used[id] || 0) + q)));
  const extra = Object.entries(bt.counts).filter(([id, n]) => n > (used[id] || 0)).map(([id, n]) => `${n - (used[id] || 0)} × ${(itemOf(id) || { name: "deleted item" }).name}`);
  const sub = [`Orders: ${send.map(({ o }) => o.number).join(", ")}.`, stay.length ? `${stay.length} order${stay.length === 1 ? " stays" : "s stay"} in To pick (not all parts picked).` : "", extra.length ? `Put back on the shelf: ${extra.join(", ")}.` : ""].filter(Boolean).join("\n");
  overlay(`Send ${send.length} order${send.length === 1 ? "" : "s"} to Make?`, sub, false, false, { label: "Send to Make", closeLabel: "Not yet", run: async () => {
    overlay("Saving…", "", false, true);
    const at = new Date().toISOString();
    try {
      const r = await S.batchPick(send.map(({ o, plan }) => ({ orderId: o.id, picked: plan.parts.map((x) => ({ key: x.key, item_id: x.item_id, qty: x.qty, at })) })));
      try { localStorage.removeItem(BT_KEY); } catch (e) {}
      S.loadedAt = 0; // parts have come off stock: load the new counts
      bt = { ids: [], counts: {}, seen: [], msg: null, started: "" };
      const skipped = (r.skipped || []).map((x) => `#${x.number}: ${x.reason}`);
      openOrders("to_pick");
      overlay(`${r.moved.length} order${r.moved.length === 1 ? "" : "s"} sent to Make ✓`,
        [r.moved.length ? `They're on the To make list on both tablets: ${r.moved.join(", ")}.` : "", skipped.length ? `Not sent: ${skipped.join("; ")}. Put their parts back.` : "", extra.length ? `Put back on the shelf: ${extra.join(", ")}.` : "",
          r.short && r.short.length ? `Payaz Stock's count was too low for: ${r.short.join("; ")}. Tell a manager so it can be counted.` : ""].filter(Boolean).join("\n"), !!skipped.length);
    } catch (e) { overlay("Couldn't save the pick list", `${friendlyError(e)}\nYour counts are kept: try again.`, true); }
  } });
};

/* ---------- manual orders: added here, then picked, made and labelled like website orders ---------- */
let mo = { number: "", customer: "", town: "", note: "", search: "", lines: [], products: [], msg: null, state: "" };
function moTyped(t) { return t === "mo_number" ? mo.number : t === "mo_customer" ? mo.customer : t === "mo_town" ? mo.town : t === "mo_note" ? mo.note : mo.search; }
function moSet(t, v) {
  if (t === "mo_number") mo.number = v.toUpperCase().replace(/\s+/g, "").slice(0, 20);
  else if (t === "mo_customer") mo.customer = v.slice(0, 80);
  else if (t === "mo_town") mo.town = v.slice(0, 40);
  else if (t === "mo_note") mo.note = v.slice(0, 200);
  else mo.search = v.slice(0, 40);
  drawManual();
}
async function openManual() {
  mo = { number: "", customer: "", town: "", note: "", search: "", lines: [], products: [], state: "", msg: ["info", "Fill in the order, then add its products.", ""] };
  $("#hdrTitle").textContent = "Manual order"; show("morder"); poke();
  drawManual();
  try {
    let failed = false;
    const woo = await S.wooProducts().catch(() => { failed = true; return []; });
    const m = new Map();
    const add = (id, name) => { if (!m.has(id)) m.set(id, { product_id: id, name, options: new Map() }); return m.get(id); };
    for (const w of woo) { const p = add(Number(w.id), w.name); (w.attributes || []).forEach((a) => { const s = p.options.get(a.name) || new Set(); (a.options || []).forEach((x) => s.add(x)); p.options.set(a.name, s); }); }
    Object.values(oData.recipes || {}).filter((r) => Number(r.product_id) > 0).forEach((r) => { const p = add(Number(r.product_id), r.name); (r.options || []).forEach((o) => { const s = p.options.get(o.key) || new Set(); s.add(o.value); p.options.set(o.key, s); }); });
    mo.products = [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
    mo.state = failed ? "failed" : "ok";
  } catch (e) { mo.state = "failed"; }
  drawManual();
}
$("#oManual").onclick = () => openManual();
document.querySelectorAll("#morder [data-mf]").forEach((b) => (b.onclick = () => { searchTarget = b.dataset.mf; drawTyper(); $("#typer").classList.add("on"); poke(); }));
function drawManual() {
  const val = (id, v, ph) => { const e = $(id); e.textContent = v || ph; e.classList.toggle("ph", !v); };
  val("#moNumber", mo.number, "Tap to type, e.g. RR123456"); val("#moCustomer", mo.customer, "Tap to type the name");
  val("#moTown", mo.town, "Tap to type"); val("#moNote", mo.note, "Tap to type");
  $("#moMsg").innerHTML = mo.msg ? `<div class="o-msg ${mo.msg[0]}">${esc(mo.msg[1])}${mo.msg[2] ? `<small>${esc(mo.msg[2])}</small>` : ""}</div>` : "";
  $("#moLines").innerHTML = mo.lines.length ? mo.lines.map((l, i) => {
    const p = mo.products.find((x) => x.product_id === l.product_id), keys = p ? [...p.options.keys()] : [];
    const plan = planOrder({ lines: [{ id: 1, product_id: l.product_id, name: l.name, qty: l.qty, options: Object.entries(l.opts).map(([key, value]) => ({ key, value })) }] }, oData.recipes);
    return `<div class="o-mline"><div class="top"><div class="nm">${esc(l.name)}</div><div class="q"><button data-mq="${i}" data-d="-1">−</button>${l.qty}<button data-mq="${i}" data-d="1">+</button></div><button class="rm" data-mrm="${i}" aria-label="Remove">✕</button></div>` +
      keys.map((k) => `<div class="o-chips"><span class="ok">${esc(k)}:</span>${[...p.options.get(k)].map((v) => `<button class="o-chip ${l.opts[k] === v ? "on" : ""}" data-mo="${i}" data-k="${esc(k)}" data-v="${esc(v)}">${esc(v)}</button>`).join("")}</div>`).join("") +
      `<div class="ok">${plan.missing.length ? "⚠ No parts list for this product yet: it can't be picked until one is set on the website." : plan.parts.length ? `To pick: ${plan.parts.map((x) => `${x.qty} × ${(itemOf(x.item_id) || { name: "deleted item" }).name}`).join(", ")}` : "Nothing to pick"}</div></div>`;
  }).join("") : `<div class="o-empty">No products yet. Tap one below to add it.</div>`;
  const q = mo.search.trim().toLowerCase();
  const list = mo.products.filter((p) => !q || p.name.toLowerCase().includes(q));
  $("#moSearch").textContent = mo.search ? `\u{1F50D} ${mo.search}` : "\u{1F50D} Find a product";
  $("#moProducts").innerHTML = list.length ? list.map((p) => `<button class="o-prodbtn" data-mp="${p.product_id}"><span>${esc(p.name)}</span><small>${oData.recipes[String(p.product_id)] ? "parts set" : "no parts list"}</small></button>`).join("")
    : `<div class="o-empty">${mo.products.length ? "No products match." : mo.state === "failed" ? "Couldn't load the products. Check the internet, then tap Cancel and open this again." : !mo.state ? "Loading…" : "No products yet. A manager can bring them in on the website: Orders > Parts lists."}</div>`;
  $("#moProducts").querySelectorAll("[data-mp]").forEach((b) => (b.onclick = () => {
    const p = mo.products.find((x) => x.product_id === Number(b.dataset.mp));
    mo.lines.push({ product_id: p.product_id, name: p.name, qty: 1, opts: {} });
    mo.msg = p.options.size ? ["info", `Added ${p.name}.`, "Tap its options above."] : ["ok", `Added ${p.name}.`, ""];
    drawManual(); poke();
  }));
  $("#moLines").querySelectorAll("[data-mq]").forEach((b) => (b.onclick = () => { const l = mo.lines[+b.dataset.mq]; l.qty = Math.max(1, Math.min(99, l.qty + Number(b.dataset.d))); drawManual(); poke(); }));
  $("#moLines").querySelectorAll("[data-mrm]").forEach((b) => (b.onclick = () => { mo.lines.splice(+b.dataset.mrm, 1); drawManual(); poke(); }));
  $("#moLines").querySelectorAll("[data-mo]").forEach((b) => (b.onclick = () => {
    const l = mo.lines[+b.dataset.mo], k = b.dataset.k, v = b.dataset.v;
    if (l.opts[k] === v) delete l.opts[k]; else l.opts[k] = v;
    drawManual(); poke();
  }));
  $("#moSave").disabled = !mo.number || !mo.customer || !mo.lines.length;
}
$("#moCancel").onclick = () => openOrders();
$("#moSave").onclick = async () => {
  if ($("#moSave").disabled) return;
  overlay("Adding the order…", "", false, true);
  try {
    const r = await S.addManualOrder({ number: mo.number, customer: mo.customer, town: mo.town, note: mo.note,
      lines: mo.lines.map((l) => ({ product_id: l.product_id, name: l.name, qty: l.qty, options: Object.entries(l.opts).map(([key, value]) => ({ key, value })) })) });
    openOrders("to_pick"); loadOrders(false);
    overlay(`Order ${r.order.number} added ✓`, "It's on the To pick list on both tablets. Pick, make and label it like a website order.");
  } catch (e) { overlay("Couldn't add the order", friendlyError(e), true); }
};
function manualMenu(o) {
  overlay(`Manual order #${o.number}`, `Added by ${(o.created_by && o.created_by.name) || "?"}. Pick it, or delete it if it was added by mistake.`, false, false, {
    label: "Pick it", closeLabel: "Cancel", run: () => openPick(o),
    second: { label: "Delete order", run: () => overlay(`Delete manual order #${o.number}?`, "It comes off the Orders list on both tablets. Nothing has been picked for it.", true, false, { label: "Delete", closeLabel: "Keep it", run: async () => {
      overlay("Deleting…", "", false, true);
      try { await S.deleteManualOrder(o.id); loadOrders(false); overlay(`Order #${o.number} deleted`, ""); } catch (e) { overlay("Couldn't delete it", friendlyError(e), true); }
    } }) },
  });
}

/* ---------- Production (Payaz Stock's Production Floor tiles) ---------- */
// The same tiles as the website. Tap one (e.g. Giving Station), choose how many and
// Build: all its parts come off stock under your name. Tablets and card readers aren't
// in tiles: they go out on the Order Label (Next: Order Label).
let prodFailed = false;
let prodTiles = [], bsTile = null, bsQty = 1, bsBusy = false;
const prodSession = [];
const canBuild = (t) => {
  const r = (t.recipe || []).filter((x) => x && x.item_id && Number(x.quantity_per_unit) > 0);
  if (!r.length || r.some((x) => { const it = S.items.find((i) => i.id === x.item_id); return !it || it.tracking_type === "serial"; })) return 0;
  return Math.max(0, Math.min(...r.map((x) => { const it = S.items.find((i) => i.id === x.item_id); return Math.floor(onSite(it) / x.quantity_per_unit); })));
};
async function openProd() {
  $("#hdrTitle").textContent = "Production"; show("prod"); poke();
  overlay("Loading…", "", false, true);
  try {
    const [tiles] = await Promise.all([S.productionTiles(), freshStock(15000)]);
    prodTiles = tiles; prodFailed = false; hideOverlay();
  } catch (e) { prodFailed = true; overlay("Couldn't load Production Floor", friendlyError(e), true); }
  drawProd();
}
function drawProd() {
  $("#prodGrid").className = `prodgrid size-${settings.prodSize}`;
  $("#prodSmaller").disabled = settings.prodSize <= 1; $("#prodBigger").disabled = settings.prodSize >= 4;
  $("#prodGrid").innerHTML = prodTiles.map((t) => {
    const n = canBuild(t), hasParts = (t.recipe || []).length > 0;
    const serialPart = (t.recipe || []).some((x) => { const it = S.items.find((i) => i.id === x.item_id); return it && it.tracking_type === "serial"; });
    const badge = !hasParts ? `<div class="cb none">No parts set up</div>` : serialPart ? `<div class="cb warn">Has a tablet or card reader: ask a manager</div>` : `<div class="cb ${n ? "" : "none"}">${n} ready</div>`;
    return `<button class="ptile" data-id="${esc(t.id)}"><div class="pic">${tilePic(t)}</div><div class="nm">${esc(t.name || "(no name)")}</div>${badge}</button>`;
  }).join("");
  $("#prodEmpty").textContent = prodTiles.length ? "" : prodFailed ? "Couldn't load Production Floor. Check the internet, then tap Refresh." : "No Production Floor tiles yet. Set them up on the website: Payaz Stock > Production Floor.";
  $("#prodGrid").querySelectorAll("[data-id]").forEach((b) => (b.onclick = () => openBuild(prodTiles.find((t) => t.id === b.dataset.id))));
  $("#prodSession").innerHTML = `<h4>BUILT THIS SESSION</h4>` + (prodSession.length ? prodSession.map((x, i) =>
    `<div class="it${x.undone ? " undone" : ""}"><div class="itrow"><span>${x.qty} \u00d7 ${esc(x.name)}<small>${esc(x.what)} \u00b7 ${x.time}</small></span>` +
    (x.undone ? "" : `<button class="undo" data-undo="${i}">Undo</button>`) + `</div></div>`).join("") : `<div class="it"><small>Nothing built yet.</small></div>`);
  $("#prodSession").querySelectorAll("[data-undo]").forEach((b) => (b.onclick = () => undoBuildEntry(prodSession[+b.dataset.undo])));
}
// The tile's picture from Payaz Stock (a box if it has none or it won't load)
const tilePic = (t) => t.image_url && /^(https?:|data:image\/)/i.test(t.image_url)
  ? `<img src="${esc(t.image_url)}" alt="" onerror="this.replaceWith(document.createTextNode('\u{1F4E6}'))">` : "&#128230;";
function openBuild(t) {
  if (!t) return;
  bsTile = t; bsQty = 1; drawBuild(); $("#buildSheet").classList.add("on"); poke();
  // The parts as they are now: a delivery may have come in since the list was loaded
  S.refreshItems((t.recipe || []).map((x) => x && x.item_id).filter(Boolean))
    .then(() => { if (bsTile === t && $("#buildSheet").classList.contains("on")) drawBuild(); }).catch(() => {});
}
function drawBuild() {
  const t = bsTile, recipe = (t.recipe || []).filter((x) => x && x.item_id && Number(x.quantity_per_unit) > 0);
  let short = false, serial = false;
  $("#bsName").textContent = t.name || "(no name)";
  $("#bsPic").innerHTML = tilePic(t);
  $("#bsMeta").textContent = recipe.length ? `${recipe.length} part${recipe.length === 1 ? "" : "s"} \u00b7 ${canBuild(t)} ready with the stock there is now` : "";
  $("#bsParts").innerHTML = recipe.map((x) => {
    const it = S.items.find((i) => i.id === x.item_id), have = onSite(it), need = x.quantity_per_unit * bsQty;
    const bad = !it || have < need || (it && it.tracking_type === "serial");
    if (bad) short = true; if (it && it.tracking_type === "serial") serial = true;
    return `<tr class="${bad ? "short" : ""}"><td>${esc(it ? it.name : "Part no longer in the stock app")}</td><td class="n">${x.quantity_per_unit}</td><td class="n">${need}</td><td class="n">${it ? have : "-"}</td></tr>`;
  }).join("");
  $("#bsQty").textContent = bsQty;
  $("#bsMsg").className = "bookmsg" + (short || !recipe.length ? " bad" : "");
  $("#bsMsg").textContent = !recipe.length ? "No parts set up for this tile yet. Add them on the website: Payaz Stock > Production Floor."
    : serial ? "A part tracked by serial number is in this tile. Those go out on the Order Label: ask a manager to take it out of the tile."
    : short ? `Not enough of the parts in red to build ${bsQty}.` : `Tapping Build takes these parts off stock under ${S.userName}.`;
  $("#bsBuild").disabled = short || !recipe.length || bsBusy;
}
$("#bsMinus").onclick = () => { bsQty = Math.max(1, bsQty - 1); drawBuild(); poke(); };
$("#bsPlus").onclick = () => { bsQty = Math.min(99, bsQty + 1); drawBuild(); poke(); };
$("#bsCancel").onclick = () => $("#buildSheet").classList.remove("on");
$("#buildSheet").onclick = (e) => { if (e.target.id === "buildSheet") $("#buildSheet").classList.remove("on"); };
$("#bsBuild").onclick = async () => {
  if (bsBusy || !bsTile) return;
  bsBusy = true; drawBuild();
  overlay(`Building ${bsQty} \u00d7 ${bsTile.name}…`, "", false, true);
  try {
    const log = await S.buildTile(bsTile, bsQty);
    $("#buildSheet").classList.remove("on");
    prodSession.unshift({ id: log.id, name: log.tile_name, qty: log.quantity_built, what: `${log.deductions.length} parts off stock`, time: hhmm() });
    drawProd();
    overlay(`Built ${log.quantity_built} \u00d7 ${log.tile_name} \u2713`, `Saved: these parts have been taken off stock and the build is logged.\n${log.deductions.map((d) => `${d.item_name} \u2212${d.quantity_deducted}`).join("\n")}\n\nBuild more, or go on to the tablet and card reader on the Order Label.`, false, false,
      { label: "Next: Order Label", closeLabel: "Back to Production", run: () => openMode("order") });
  } catch (e) {
    overlay("Couldn't build", friendlyError(e), true);
    try { await S.refresh(); } catch (e2) {}
    drawProd(); if ($("#buildSheet").classList.contains("on")) drawBuild();
  } finally { bsBusy = false; }
};
async function undoBuildEntry(x) {
  if (!x || x.undone) return;
  overlay(`Undo ${x.qty} \u00d7 ${x.name}?`, "Its parts go back into stock.", false, false, { label: "Undo", run: async () => {
    overlay("Undoing…", "", false, true);
    try { await S.undoBuild(x.id); x.undone = true; x.what = "Undone: parts back in stock"; overlay("Undone \u2713", "", false, true); setTimeout(hideOverlay, 900); }
    catch (e) { overlay("Couldn't undo", friendlyError(e), true); }
    drawProd();
  } });
}
$("#prodRefresh").onclick = () => openProd();
$("#prodSmaller").onclick = () => { saveSettings({ prodSize: Math.max(1, settings.prodSize - 1) }); drawProd(); poke(); };
$("#prodBigger").onclick = () => { saveSettings({ prodSize: Math.min(4, settings.prodSize + 1) }); drawProd(); poke(); };
$("#prodOrder").onclick = () => openMode("order");

/* ---------- who's using the tablet (PIN sign-in) ---------- */
// Each person adds themselves once (email + password, then a 4-digit PIN). After
// that they tap their name and enter their PIN, and everything they do is saved
// under their name. The tablet locks after a few minutes untouched.
let pin = { mode: "unlock", id: null, name: "", digits: "", first: "", msg: "", bad: false, forgot: false };
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
function showWho() {
  $("#pinPad").classList.remove("on"); $("#typer").classList.remove("on"); $("#locPick").classList.remove("on"); $("#buildSheet").classList.remove("on");
  closeSheet(); closeCamera();
  $("#hdrTitle").textContent = "Label Station";
  show("who"); drawWho();
  // Names added on other tablets (shared sign-in)
  S.refreshPeople().then(() => { if ($("#who").classList.contains("on")) drawWho(); });
}
function drawWho() {
  const people = S.people();
  $("#whoGrid").innerHTML = people.map((p) => `<button class="whoname" data-id="${esc(p.id)}"><span class="av">${esc(initials(p.name))}</span>${esc(p.name)}</button>`).join("") +
    `<button class="whoname add" id="whoAdd"><span class="av">+</span>Add me</button>`;
  $("#whoGrid").querySelectorAll("[data-id]").forEach((b) => (b.onclick = () => {
    const p = people.find((x) => x.id === b.dataset.id);
    openPin("unlock", { id: p.id, name: p.name, email: p.email });
  }));
  $("#whoAdd").onclick = () => openAddMe();
  $("#whoConnectBox").style.display = S.connected ? "none" : "flex";
}
$("#whoConnect").onclick = () => openAddMe("", "", "connect");
/** Lock the tablet: save any count in progress, then "Who's using the tablet?". */
async function lockNow(idle = false) {
  if (!S.person) return;
  if (takeItem && !(await takeSave(true))) { if (!idle) return; }
  if (!(await dlvSave())) { if (!idle) return; queueNote(`The count for delivery ${dlv.order.number} may not have been saved. Check the order in Payaz Stock before counting it again.`); }
  // Serials scanned a moment ago save in turn: let them finish under this person's name
  let saved = false;
  const saving = Promise.all([bookQueue, dlvQueue]).then(() => { saved = true; });
  await Promise.race([saving, new Promise((done) => setTimeout(done, 250))]);
  if (!saved) {
    overlay("Saving the last serials\u2026", "", false, true);
    await Promise.race([saving, new Promise((done) => setTimeout(done, 20000))]);
    if (!saved) queueNote("The last serials scanned may not have been saved. Scan them again: any already booked in will say so.");
  }
  dlv = dlvFresh();
  takeItem = null; bookItem = null; pickForTake = false;
  if (printAsk) { // nobody said whether that label came out: leave a note for whoever is next
    const v = printAsk.values;
    if (v.order || v.serial || v.sumup || v.tablet) queueNote(`The label for ${v.order ? `order ${v.order}` : v.text || v.serial || "a unit"} may have printed, but nobody said if it did, so nothing was recorded. Check it.`);
    printAsk.answer(false);
  }
  if (idle) { closeCamera(); closeSheet(); $("#buildSheet").classList.remove("on"); }
  if (takeMode === "damage") dmg = dmgFresh(); else takeMode = "";
  off = offFresh();
  Object.keys(vals).forEach((k) => (vals[k] = ""));
  hideOverlay();
  S.lock();
  showWho();
}
$("#whoBtn").onclick = () => lockNow();
function openPin(mode, extra = {}) {
  pin = { ...pin, mode, digits: "", msg: "", bad: false, ...extra };
  drawPin(); $("#pinPad").classList.add("on");
}
function drawPin() {
  $("#ppName").textContent = pin.mode === "unlock" ? pin.name : pin.mode === "choose" ? "Choose a 4-digit PIN" : "Enter the same PIN again";
  $("#ppMsg").textContent = pin.msg || (pin.mode === "unlock" ? "Enter your PIN" : pin.mode === "choose" ? `For ${pin.name}. Don't use 1234 or your birthday.` : "");
  $("#ppMsg").className = "pinmsg" + (pin.bad ? " bad" : "");
  $("#ppDots").innerHTML = [0, 1, 2, 3].map((i) => `<span class="${i < pin.digits.length ? "on" : ""}"></span>`).join("");
  $("#ppKeys [data-k=FORGOT]").style.visibility = pin.mode === "unlock" ? "visible" : "hidden";
}
function pinShake(msg) {
  pin.digits = ""; pin.msg = msg; pin.bad = true; drawPin();
  const d = $("#ppDots"); d.classList.remove("shake"); void d.offsetWidth; d.classList.add("shake");
}
let pinBusy = false;
onKey($("#ppKeys"), async (b) => {
  if (pinBusy) return;
  const k = b.dataset.k || b.textContent.trim();
  if (k === "FORGOT") { $("#pinPad").classList.remove("on"); openAddMe(pin.email, "Forgot your PIN? Sign in with your password to choose a new one."); return; }
  if (k === "DEL") { pin.digits = pin.digits.slice(0, -1); drawPin(); return; }
  if (!/^\d$/.test(k) || pin.digits.length >= 4) return;
  pin.digits += k; pin.bad = false; drawPin();
  if (pin.digits.length < 4) return;
  pinBusy = true;
  try { await pinEntered(); } finally { pinBusy = false; }
});
async function pinEntered() {
  if (pin.mode === "unlock") {
    pin.msg = "Checking…"; drawPin();
    try {
      await S.unlock(pin.id, pin.digits);
      $("#pinPad").classList.remove("on"); home(); poke();
    } catch (e) {
      if (e.code === "needs-password") { $("#pinPad").classList.remove("on"); openAddMe(pin.email, e.message); }
      else if (e.code === "wrong-pin") pinShake(e.message);
      else { $("#pinPad").classList.remove("on"); overlay("Couldn't sign in", friendlyError(e), true); drawWho(); }
    }
    return;
  }
  if (pin.mode === "choose") {
    if (/^(\d)\1{3}$/.test(pin.digits) || ["1234", "4321", "0123"].includes(pin.digits)) { pinShake("That PIN is too easy to guess. Choose another."); return; }
    pin.first = pin.digits; pin.mode = "confirm"; pin.digits = ""; pin.msg = ""; drawPin(); return;
  }
  if (pin.digits !== pin.first) { pin.mode = "choose"; pinShake("Those didn't match. Choose your PIN again."); return; }
  try {
    const p = await S.finishPerson(pin.digits);
    await S.unlock(p.id, pin.digits);
    $("#pinPad").classList.remove("on");
    overlay(`Hello ${p.name.split(" ")[0]} \u2713`, "Next time, just tap your name and enter your PIN.", false, true);
    setTimeout(hideOverlay, 1600);
    home(); poke();
  } catch (e) {
    $("#pinPad").classList.remove("on"); overlay("Couldn't save your PIN", friendlyError(e), true); showWho();
  }
}
$("#ppCancel").onclick = async () => {
  $("#pinPad").classList.remove("on");
  if (pin.mode !== "unlock") { await S.cancelPerson(); showWho(); }
};
let addMode = "person"; // "person": add yourself / new PIN; "connect": a manager connects this tablet
function openAddMe(email = "", note = "", mode = "person") {
  addMode = mode;
  $("#amTitle").textContent = mode === "connect" ? "Connect this tablet" : email ? "Sign in with your password" : "Add yourself to this tablet";
  $("#amSub").textContent = mode === "connect"
    ? "A manager (an admin, or someone ticked for the damage box) signs in once with their Payaz Stock email and password. After that, everyone with a PIN can use it on this tablet too."
    : note || "Sign in once with your Payaz Stock email and password. Then you choose a 4-digit PIN to use from now on, on every connected tablet.";
  $("#amNext").textContent = mode === "connect" ? "Connect this tablet" : "Next: choose your PIN";
  $("#amEmail").value = email; $("#amEmail").readOnly = !!email; $("#amPass").value = "";
  $("#hdrTitle").textContent = mode === "connect" ? "Connect tablet" : email ? "New PIN" : "Add me";
  show("addme");
  setTimeout(() => (email ? $("#amPass") : $("#amEmail")).focus(), 50);
}
$("#amNext").onclick = async () => {
  const email = $("#amEmail").value.trim(), pass = $("#amPass").value;
  if (!email || !pass) { overlay("Enter your email and password", "", true); return; }
  if (addMode === "connect") {
    overlay("Connecting this tablet…", "", false, true);
    try {
      await S.connectTablet(email, pass, "Label Station tablet");
      $("#amPass").value = ""; addMode = "person";
      showWho();
      overlay("Tablet connected \u2713", "Everyone with a PIN now shows here. People added on this tablet before are shared the next time they enter their PIN.", false, false);
    } catch (e) { overlay("Couldn't connect the tablet", friendlyError(e), true); }
    return;
  }
  overlay("Checking…", "", false, true);
  try {
    const p = await S.checkPerson(email, pass);
    $("#amPass").value = ""; hideOverlay();
    openPin("choose", { name: p.name, email, first: "" });
  } catch (e) { overlay("Couldn't sign in", friendlyError(e), true); }
};
$("#amPass").onkeydown = (e) => { if (e.key === "Enter") $("#amNext").click(); };
$("#amForgot").onclick = async () => {
  const email = $("#amEmail").value.trim();
  if (!email) { overlay("Type your email first", "Then tap this again and we'll email you a link to set a password.", true); return; }
  try { await S.resetPassword(email); overlay("Check your email", `If ${email} has a Payaz Stock login, a link to set a password is on its way.`); }
  catch (e) { overlay("Couldn't send the email", friendlyError(e), true); }
};
// Settings: how soon it locks, and who's on this tablet
function drawPeopleSettings() {
  $("#shareHint").textContent = S.connected
    ? "Shared sign-in is on: everyone's PIN works on every connected tablet, and removing someone takes them off every tablet."
    : "Shared sign-in isn't set up on this tablet: a manager can connect it from \"Who's using the tablet?\".";
  $("#lockChips").innerHTML = [5, 15, 30, 60].map((m) => `<button class="chip ${settings.lockMins === m ? "on" : ""}" data-lock="${m}">Sign out after ${m} min</button>`).join("");
  $("#lockChips").querySelectorAll("[data-lock]").forEach((b) => (b.onclick = () => { saveSettings({ lockMins: +b.dataset.lock }); drawPeopleSettings(); poke(); }));
  const people = S.people();
  $("#peopleList").innerHTML = people.map((p) => `<div class="prow"><span><b>${esc(p.name)}</b> <small style="color:var(--muted)">${esc(p.email)}</small></span><button class="chip" data-rm="${esc(p.id)}">Remove</button></div>`).join("") || `<div class="hint">Nobody yet.</div>`;
  $("#peopleList").querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => {
    const p = people.find((x) => x.id === b.dataset.rm);
    overlay(`Take ${p.name} off this tablet?`, "They can add themselves again with their email and password.", false, false,
      { label: "Remove", run: async () => {
        const me = S.person && S.person.id === p.id;
        try { await S.removePerson(p.id); } catch (e) { overlay("Couldn't remove them", friendlyError(e), true); return; }
        if (me) showWho(); else drawPeopleSettings();
      } });
  }));
}
S.forgetOldSignIn();
showWho();

// For automated tests
window.__payaz = { renderLabel, printer, vals, loadLog, S };
