/* RARA POS — Sale screen + Sales History (returns / cancel / reprint).
 * Wrapped in an IIFE so the `const DB / const state` contract snippet does
 * not collide with the same names in the other classic <script> files.
 */
(function () {
'use strict';
/* Renderer relative-require quirk: './db.js' resolves against index.html
 * (project root), not this file — fall back to './src/db.js'. See ui.js. */
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
DB.load();
/* RARA receipt logo (v1.1.3): the EXACT supplied black RARA serif logo as
 * a base64 data URL (src/receipt-logo.js) — prints offline, no file
 * read at print time. Missing module = no logo; the business-name text
 * line is used instead so the bill never loses its header. */
let RECEIPT_LOGO = '';
try { RECEIPT_LOGO = require('./receipt-logo.js'); } catch (e1) { try { RECEIPT_LOGO = require('./src/receipt-logo.js'); } catch (e2) { RECEIPT_LOGO = ''; } }
/* JazzCash merchant auto-verification (v1.1.12): pure module — signing,
 * request building, response classification. The merchant credentials
 * themselves never enter this file: main.js holds them and talks to
 * JazzCash; this file only sends payment parameters (amount, customer
 * mobile, CNIC last 6, txn ref) over IPC and listens for the result. */
let JazzCash = null;
try { JazzCash = require('./jazzcash.js'); } catch (e1) { try { JazzCash = require('./src/jazzcash.js'); } catch (e2) { JazzCash = null; } }
function getJazzcashIpc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }
const state = DB.state;
if (window.App) window.App.state = DB.state;

/* Live state accessor: App.state is re-synced on every App.save(). */
function S() { return (window.App && window.App.state) || state; }
function save() { if (window.App) window.App.save(); else { try { DB.save(); } catch (e) { /* ignore */ } } }
function money(n) { return window.App.money(n); }
function notify(m, t) { window.App.notify(m, t); }
function fmtDate(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || ''); }
}
// Fast page loading (item 1): heavy filtering never runs on every
// keystroke — the search waits 150 ms after the last keypress.
function debounce(fn, ms) {
  let t = null;
  return function () {
    const args = arguments, ctx = this;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(ctx, args), ms || 150);
  };
}
function productImage(p) { return p.imageData || p.image || ''; }
function thumbHtml(p) {
  const img = productImage(p);
  if (img) return '<img class="thumb" src="' + esc(img) + '" alt="">';
  return '<span class="thumb-ph">' + esc(String(p.name || '?').slice(0, 12)) + '</span>';
}
/* Seed-shaped sale/item accessors (other modules read the same fields):
 * sale: createdAt/date, paidAmount/paid, balanceDue/balance,
 * billNo (derived 'R-<id>' when absent), status.
 * item: productName/name, unitPrice/price, lineDiscount/discount, cost. */
function saleDate(s) { return s.createdAt || s.date || s.timestamp || s.time || ''; }
function saleBillNo(s) { return s.billNo || ('R-' + String(s.id == null ? '' : s.id).padStart(4, '0')); }
function salePaid(s) { return Number(s.paidAmount != null ? s.paidAmount : (s.paid || 0)) || 0; }
function saleBalance(s) { return Number(s.balanceDue != null ? s.balanceDue : (s.balance || 0)) || 0; }
function saleTotal(s) { return Number(s.total != null ? s.total : 0) || 0; }
function itemName(it) { return it.productName || it.name || 'Item'; }
function itemPrice(it) { return Number(it.unitPrice != null ? it.unitPrice : (it.price || 0)) || 0; }
function itemDiscount(it) { return Number(it.lineDiscount != null ? it.lineDiscount : (it.discount || 0)) || 0; }
function itemQty(it) { return Number(it.qty != null ? it.qty : (it.quantity || 0)) || 0; }
function itemCost(it) { return Number(it.cost != null ? it.cost : (it.purchasePrice || 0)) || 0; }
function itemLineTotal(it) {
  if (it.lineTotal != null) return Number(it.lineTotal) || 0;
  return itemQty(it) * itemPrice(it) - itemDiscount(it);
}
function nextBillNo() {
  const next = DB.nextId ? DB.nextId('sales') : ((S().sales || []).length + 1);
  return 'R-' + String(next).padStart(4, '0');
}

/* ---------------- Receipt ---------------- */
function receiptText(sale) {
  const st = S();
  const branch = (DB.branchById ? DB.branchById(sale.branchId) : (st.branches || []).find((b) => String(b.id) === String(sale.branchId))) || null;
  const lines = [];
  lines.push((st.settings.businessName || 'RARA') + ' — Fragrance / Fashions');
  // v1.1.5: same rule as the printed bill — only the branch's address
  // line, no branch name.
  if (branch && branch.address) lines.push(branch.address);
  lines.push('Bill No: ' + saleBillNo(sale));
  lines.push('Date: ' + fmtDate(saleDate(sale)));
  lines.push('Cashier: ' + (sale.cashier || ''));
  if (sale.customerName) lines.push('Customer: ' + sale.customerName + (sale.customerPhone ? ' (' + sale.customerPhone + ')' : ''));
  lines.push('--------------------------------');
  (sale.items || []).forEach((it) => {
    lines.push(itemQty(it) + ' x ' + itemName(it) + ' @ ' + money(itemPrice(it)) + ' = ' + money(itemLineTotal(it)));
    if (itemDiscount(it)) lines.push('  Discount: -' + money(itemDiscount(it)));
  });
  lines.push('--------------------------------');
  lines.push('Subtotal: ' + money(sale.subtotal));
  if (sale.discount) lines.push('Bill Discount: -' + money(sale.discount));
  // v1.1.11: delivery charges show only when charged; they are never
  // refunded on a return, so the line stays on the bill as charged.
  if (DB.deliveryChargesOf(sale)) lines.push('Delivery Charges: +' + money(DB.deliveryChargesOf(sale)));
  lines.push('Total: ' + money(saleTotal(sale)));
  lines.push('Payment: ' + (sale.paymentMethod || 'Cash'));
  lines.push('Paid: ' + money(salePaid(sale)));
  lines.push('Balance: ' + money(saleBalance(sale)));
  if (saleBalance(sale) > 0) lines.push('Balance due — please pay soon. Shukriya!');
  lines.push('Thank you for shopping at RARA!');
  return lines.join('\n');
}
function receiptHtml(sale) {
  const st = S();
  const branch = (DB.branchById ? DB.branchById(sale.branchId) : (st.branches || []).find((b) => String(b.id) === String(sale.branchId))) || null;
  const branchAddr = branch ? (branch.address || '') : '';
  // v1.1.5: the exact supplied RARA logo on top, then the subtitle, then
  // ONLY the sale branch's address line — no branch name. The address is
  // branch-specific (Outlet: "RARA Outlet Near Lady Park, Railway bannu
  // city"; Township: "RARA Outlet 2, Khan Plaza, Link Road Chowk,
  // Township, Bannu"), set in seed.json + a one-time migration in
  // DB.load(), so the old "RARA Outlet Bannu City Railway Road" name
  // never appears on a bill again. Without the logo module, the
  // business-name text line is used instead so the header is never blank.
  const logoHtml = RECEIPT_LOGO
    ? '<div class="r-center"><img class="r-logo" src="' + RECEIPT_LOGO + '" alt="RARA"></div>'
    : '<div class="r-center r-bold">' + esc(st.settings.businessName || 'RARA') + '</div>';
  const rows = (sale.items || []).map((it) =>
    '<tr><td style="white-space:nowrap">' + esc(itemName(it)) + '<br><small>' + itemQty(it) + ' x ' + money(itemPrice(it)) + (itemDiscount(it) ? ' (Disc -' + money(itemDiscount(it)) + ')' : '') + '</small></td>' +
    '<td class="r-right">' + money(itemLineTotal(it)) + '</td></tr>'
  ).join('');
  return '' +
    logoHtml +
    '<div class="r-center">Fragrance / Fashions</div>' +
    (branchAddr ? '<div class="r-center">' + esc(branchAddr) + '</div>' : '') +
    '<div class="r-line"></div>' +
    '<div>Bill No: <b>' + esc(saleBillNo(sale)) + '</b></div>' +
    '<div>Date: ' + esc(fmtDate(saleDate(sale))) + '</div>' +
    '<div>Cashier: ' + esc(sale.cashier || '') + '</div>' +
    (sale.customerName ? '<div>Customer: ' + esc(sale.customerName) + (sale.customerPhone ? ' (' + esc(sale.customerPhone) + ')' : '') + '</div>' : '') +
    '<div class="r-line"></div>' +
    '<table>' + rows + '</table>' +
    '<div class="r-line"></div>' +
    '<table>' +
    '<tr><td>Subtotal</td><td class="r-right">' + money(sale.subtotal) + '</td></tr>' +
    (sale.discount ? '<tr><td>Bill Discount</td><td class="r-right">-' + money(sale.discount) + '</td></tr>' : '') +
    (DB.deliveryChargesOf(sale) ? '<tr><td>Delivery Charges</td><td class="r-right">+' + money(DB.deliveryChargesOf(sale)) + '</td></tr>' : '') +
    '<tr><td class="r-bold">Total</td><td class="r-right r-bold">' + money(saleTotal(sale)) + '</td></tr>' +
    '<tr><td>Payment (' + esc(sale.paymentMethod || 'Cash') + ')</td><td class="r-right">' + money(salePaid(sale)) + '</td></tr>' +
    '<tr><td class="r-bold">Balance</td><td class="r-right r-bold">' + money(saleBalance(sale)) + '</td></tr>' +
    '</table>' +
    '<div class="r-line"></div>' +
    '<div class="r-center">Thank you for shopping at RARA!</div>';
}
/* ---------------- Thermal receipt printing (v1.1.2) ----------------
 * CSS alone cannot make the printed page match the bill length
 * (measured: @page size:80mm auto is invalid in Blink; a square 80mm
 * page splits a 3-item bill across 2 pages mid-bill). So the receipt
 * height is measured here at 72mm width (v1.1.3) and the main process prints
 * one page of exactly that height on the Owner-picked thermal printer.
 * Anything that fails falls back to the print dialog, so printing
 * never fully breaks. */
function getPrintIpc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }
function measureReceiptHeightPx() {
  const area = document.getElementById('receipt-print');
  if (!area) return 0;
  // The real area is display:none, so its own height is 0. Temporarily
  // show it off-screen (visibility:hidden keeps layout measurable
  // without flashing on screen), measure, then restore exactly.
  const prev = { display: area.style.display, visibility: area.style.visibility, position: area.style.position, left: area.style.left, top: area.style.top, width: area.style.width };
  area.style.display = 'block'; area.style.visibility = 'hidden'; area.style.position = 'absolute'; area.style.left = '-9999px'; area.style.top = '0'; area.style.width = '72mm';
  const h = area.getBoundingClientRect().height;
  area.style.display = prev.display; area.style.visibility = prev.visibility; area.style.position = prev.position; area.style.left = prev.left; area.style.top = prev.top; area.style.width = prev.width;
  return h;
}
function fallbackPrintDialog() { try { window.print(); } catch (e) { /* ignore */ } }
async function printReceiptHtml(html) {
  const area = document.getElementById('receipt-print');
  if (!area) { notify('Print area nahi mila', 'error'); return false; }
  area.innerHTML = html;
  const printerName = (S().settings && S().settings.printerName) || '';
  if (!printerName) {
    notify('Printer select nahi hai — Settings → Printer me printer chunein, phir dobara print karein', 'warning');
    fallbackPrintDialog();
    return false;
  }
  // 1 CSS px = 25.4/96 mm; +6mm trailing feed so the cutter has paper.
  const heightMicrons = Math.round((measureReceiptHeightPx() * 25.4 / 96 + 6) * 1000);
  const ipc = getPrintIpc();
  if (!ipc) { fallbackPrintDialog(); return false; }
  let res = null;
  try {
    // A stuck printer must never hang the POS: 12s timeout, then fail.
    res = await Promise.race([
      ipc.invoke('print-receipt', { heightMicrons, deviceName: printerName }),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'timeout' }), 12000))
    ]);
  } catch (e) { res = { ok: false, error: 'print-failed' }; }
  if (res && res.ok) { notify('Bill print ho gaya', 'success'); return true; }
  if (res && res.error === 'timeout') {
    // The silent job may still come out of the printer — do NOT open
    // the dialog as well, or the bill would print twice.
    notify('Print ka jawab nahi mila — printer check karein, bill nikal aaye to dobara print na karein', 'error');
    return false;
  }
  notify('Print nahi ho saka — print dialog se dobara koshish karein', 'error');
  fallbackPrintDialog();
  return false;
}
function printReceipt(sale) {
  return printReceiptHtml(receiptHtml(sale));
}
function testPrintReceipt() {
  const now = new Date();
  const logoHtml = RECEIPT_LOGO
    ? '<div class="r-center"><img class="r-logo" src="' + RECEIPT_LOGO + '" alt="RARA"></div>'
    : '<div class="r-center r-bold">' + esc((S().settings && S().settings.businessName) || 'RARA') + '</div>';
  const html = logoHtml +
    '<div class="r-center">Fragrance / Fashions</div>' +
    '<div class="r-line"></div>' +
    '<div class="r-center">TEST PRINT</div>' +
    '<div>Date: ' + esc(now.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</div>' +
    '<div class="r-line"></div>' +
    '<div class="r-center">Printer theek kaam kar raha hai!</div>' +
    '<div class="r-center">Thank you for shopping at RARA!</div>';
  return printReceiptHtml(html);
}
window.App.printReceipt = printReceipt;
window.App.printReceiptHtml = printReceiptHtml;
window.App.receiptText = receiptText;
window.App.measureReceiptHeightPx = measureReceiptHeightPx;
window.App.testPrintReceipt = testPrintReceipt;

/* ---------------- Bill preview (v1.1.2) ----------------
 * The bill is SHOWN first, then printed. The preview renders the SAME
 * receiptHtml(sale) that printing uses, so preview and printed bill
 * always match. Print uses the measured-height print path; Close
 * dismisses without printing. */
let previewSale = null;
let previewPrintFn = null;
function showBillPreview(sale) {
  const overlay = document.getElementById('bill-preview-overlay');
  const body = document.getElementById('bill-preview-body');
  if (!overlay || !body || !sale) return false;
  previewSale = sale;
  previewPrintFn = function () { return printReceipt(sale); };
  body.innerHTML = receiptHtml(sale);
  overlay.hidden = false;
  return true;
}
/* Generic bill preview (v1.1.7): any bill HTML — e.g. a Stock Transfer
 * Bill — can be previewed in the same modal with its own print
 * function. The sales flow above is unchanged. */
function showBillPreviewHtml(html, printFn) {
  const overlay = document.getElementById('bill-preview-overlay');
  const body = document.getElementById('bill-preview-body');
  if (!overlay || !body || !html) return false;
  previewSale = null;
  previewPrintFn = typeof printFn === 'function' ? printFn : null;
  body.innerHTML = html;
  overlay.hidden = false;
  return true;
}
function hideBillPreview() {
  const overlay = document.getElementById('bill-preview-overlay');
  if (overlay) overlay.hidden = true;
  const body = document.getElementById('bill-preview-body');
  if (body) body.innerHTML = '';
  previewSale = null;
  previewPrintFn = null;
}
function wireBillPreview() {
  const overlay = document.getElementById('bill-preview-overlay');
  const printBtn = document.getElementById('bill-preview-print');
  const closeBtn = document.getElementById('bill-preview-close');
  const xBtn = document.getElementById('bill-preview-x');
  if (printBtn) printBtn.onclick = async () => {
    if (previewPrintFn) {
      const ok = await previewPrintFn();
      if (ok) hideBillPreview();
      // If printing failed, the modal stays open so the user can retry
      // from the print dialog or close it without printing.
      return;
    }
    if (!previewSale) return;
    const ok = await printReceipt(previewSale);
    if (ok) hideBillPreview();
    // If printing failed, the modal stays open so the user can retry
    // from the print dialog or close it without printing.
  };
  if (closeBtn) closeBtn.onclick = hideBillPreview;
  if (xBtn) xBtn.onclick = hideBillPreview;
  if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay) hideBillPreview(); });
}
wireBillPreview();
window.App.showBillPreview = showBillPreview;
window.App.showBillPreviewHtml = showBillPreviewHtml;
window.App.hideBillPreview = hideBillPreview;

/* ---------------- JazzCash auto-verify (v1.1.12) ----------------
 * The sale record is owned HERE (renderer/DB); main.js only talks to
 * JazzCash and reports events. A sale is marked Verified ONLY on a
 * signed JazzCash '000' answer (main verifies pp_SecureHash first).
 * Anything else leaves the sale Pending for manual Owner verify. */
function updateJazzcashStatusLine(saleId, html) {
  try {
    const elx = document.getElementById('jz-status-' + saleId);
    if (elx) elx.innerHTML = html;
  } catch (e) { /* sale-done box already closed — status lives on the sale record */ }
}
function markJazzcashVerified(saleId, ref) {
  const sale = DB.saleById ? DB.saleById(saleId) : (S().sales || []).find((s) => String(s.id) === String(saleId));
  if (!sale) return false;
  if (String(sale.paymentStatus || '') === 'verified') return true;
  sale.paymentStatus = 'verified';
  sale.verifiedBy = 'JazzCash (auto)';
  sale.verifiedAt = new Date().toISOString();
  sale.jazzcash = sale.jazzcash || {};
  sale.jazzcash.status = 'verified';
  if (ref) sale.jazzcash.ref = String(ref);
  save();
  updateJazzcashStatusLine(saleId, '<b style="color:green">JazzCash Payment Verified ✓</b> — JazzCash ne confirm kiya' + (ref ? ' (Ref: ' + esc(ref) + ')' : ''));
  notify('JazzCash payment confirm ho gaya — Bill ' + saleBillNo(sale) + ' ✓', 'success');
  return true;
}
function markJazzcashFailed(saleId, status, message) {
  const sale = DB.saleById ? DB.saleById(saleId) : (S().sales || []).find((s) => String(s.id) === String(saleId));
  if (!sale) return false;
  sale.jazzcash = sale.jazzcash || {};
  sale.jazzcash.status = status || 'failed';
  sale.jazzcash.failReason = String(message || '');
  save();
  const label = status === 'cancelled' ? 'Customer ne payment cancel kar di'
    : status === 'expired' ? 'Payment request ki muddat khatam ho gayi'
    : status === 'timeout' ? 'Customer ne 3 minute mein approve nahi kiya'
    : 'JazzCash payment confirm nahi hui';
  updateJazzcashStatusLine(saleId, '<b style="color:#b45309">' + esc(label) + '</b> — Payment Pending hai, Owner manual verify karega');
  notify(label + ' — Bill ' + saleBillNo(sale) + ' Pending hai', 'warning');
  return true;
}
// One-shot re-check ("Dobara Check Karein"): a single inquiry for a
// sale whose customer says they approved. Verified → tick, else the
// sale stays Pending with the JazzCash message.
async function recheckJazzcash(sale) {
  const ipc = getJazzcashIpc();
  const ref = sale && sale.jazzcash ? sale.jazzcash.txnRefNo : '';
  if (!ipc || !ref) { notify('JazzCash dobara check nahi ho saka', 'error'); return; }
  notify('JazzCash se dobara check ho raha hai…', 'info');
  try {
    const res = await ipc.invoke('jazzcash-inquire', { txnRefNo: ref });
    if (res && res.ok && res.status === 'verified') { markJazzcashVerified(sale.id, res.ref); return; }
    if (res && res.ok) { notify('JazzCash: ' + (res.message || 'abhi Pending hai'), 'info'); updateJazzcashStatusLine(sale.id, 'JazzCash: ' + esc(res.message || 'abhi Pending hai')); return; }
    notify('Masla: ' + ((res && res.message) || 'dobara check nahi ho saka'), 'error');
  } catch (e) { notify('Masla: JazzCash dobara check nahi ho saka — internet check karein', 'error'); }
}
function startJazzcashAuto(sale, params) {
  const ipc = getJazzcashIpc();
  if (!ipc) { markJazzcashFailed(sale.id, 'failed', 'JazzCash start nahi ho saka'); return; }
  try {
    ipc.send('jazzcash-start', {
      saleId: sale.id,
      billNo: sale.billNo,
      amountPaisa: JazzCash ? JazzCash.toPaisa(sale.total) : Math.round((Number(sale.total) || 0) * 100),
      mobile: params.mobile,
      cnicLast6: params.cnicLast6,
      txnRefNo: sale.jazzcash ? sale.jazzcash.txnRefNo : ''
    });
  } catch (e) { markJazzcashFailed(sale.id, 'failed', 'JazzCash request nahi bheji ja saki'); }
}
// Main se aane wale JazzCash events — aik dafa register hote hain.
(function wireJazzcashEvents() {
  if (window.__raraJazzcashWired) return;
  window.__raraJazzcashWired = true;
  const ipc = getJazzcashIpc();
  if (!ipc || typeof ipc.on !== 'function') return;
  ipc.on('jazzcash-event', (_event, ev) => {
    try {
      const saleId = ev && ev.saleId;
      if (!saleId) return;
      const type = String(ev.type || '');
      if (type === 'verified') { markJazzcashVerified(saleId, ev.ref || ''); return; }
      if (type === 'failed' || type === 'cancelled' || type === 'expired' || type === 'timeout') {
        markJazzcashFailed(saleId, type, ev.message || '');
        return;
      }
      if (type === 'requested') {
        updateJazzcashStatusLine(saleId, 'JazzCash: request bhej di gayi — customer apne phone par approve karein…');
        return;
      }
      if (type === 'waiting') {
        updateJazzcashStatusLine(saleId, 'JazzCash: customer ke approve ka intezar hai…');
        return;
      }
    } catch (e) { /* a JazzCash event must never break the POS */ }
  });
})();

/* ---------------- Sale processing ---------------- */
// v1.1.12: reason (4th arg) lazmi hai — UI dono jagah (Sales History
// return form + Returns screen) check karta hai. Delivery charges
// kabhi refund nahi hote (refund sirf items ka hissa hai).
function processReturn(sale, returnItems, refundMethod, reason) {
  // returnItems: [{productId, qty}] — restocks + records refund.
  const st = S();
  const branchId = sale.branchId;
  let refund = 0;
  const applied = [];
  returnItems.forEach((ri) => {
    const qty = Number(ri.qty) || 0;
    if (qty <= 0) return;
    const line = (sale.items || []).find((i) => String(i.productId) === String(ri.productId));
    if (!line) return;
    const already = (sale.returns || []).reduce((a, r) => a + (r.items || []).filter((x) => String(x.productId) === String(ri.productId)).reduce((b, x) => b + (Number(x.qty) || 0), 0), 0);
    const maxQty = itemQty(line) - already;
    const q = Math.min(qty, maxQty);
    if (q <= 0) return;
    const product = DB.productById ? DB.productById(ri.productId) : (st.products || []).find((p) => String(p.id) === String(ri.productId));
    if (product) window.App.adjustStock(product, branchId, q, 'Return', saleBillNo(sale));
    const lineTotal = itemPrice(line) * q - itemDiscount(line) * (q / (itemQty(line) || 1));
    refund += lineTotal;
    applied.push({ productId: ri.productId, productName: itemName(line), name: itemName(line), qty: q, amount: Math.round(lineTotal) });
  });
  if (applied.length === 0) return null;
  sale.returns = sale.returns || [];
  sale.returns.push({ id: 'ret_' + Date.now().toString(36), date: new Date().toISOString(), items: applied, refund: Math.round(refund), method: refundMethod || sale.paymentMethod, reason: String(reason || '').trim(), user: window.App.user ? window.App.user.name : '' });
  const totalReturned = (sale.returns || []).reduce((a, r) => a + (r.items || []).reduce((b, x) => b + (Number(x.qty) || 0), 0), 0);
  const totalSold = (sale.items || []).reduce((a, i) => a + itemQty(i), 0);
  sale.status = totalReturned >= totalSold ? 'returned' : 'partial-return';
  save();
  return { refund: Math.round(refund), items: applied };
}
window.App.processReturn = processReturn;

/* ---------------- POS screen ---------------- */
let cart = [];            // [{productId, qty, discount}]
let billDiscount = 0;
let deliveryCharges = 0;  // v1.1.11: charged below the cart lines, added to the total
let paymentMethod = 'Cash';
// v1.1.12: non-cash payment details (JazzCash/Easypaisa/Card/Bank) —
// Receiving Account (Owner ke Settings accounts mein se) + Sender
// Naam/Number + Transaction ID. Sale ke baad reset hote hain.
let senderName = '';
let senderNumber = '';
let txnId = '';
let paymentAccountId = '';
// v1.1.12 JazzCash auto-verify: customer ka JazzCash number + CNIC ke
// aakhri 6 digits (sirf request ke liye — sale record mein CNIC kabhi
// save nahi hota). paymentScreenshot: manual non-cash sale ke saath
// attach ki gayi screenshot (downscaled data URL, sale record mein).
let customerJazzMobile = '';
let customerCnicLast6 = '';
let useJazzcashAuto = true;
let paymentScreenshot = '';
// Cached JazzCash merchant state (main se — configured? env? masked
// merchant id). Password/salt kabhi renderer mein nahi aate.
let jazzcashState = null;
async function refreshJazzcashState() {
  const ipc = getJazzcashIpc();
  if (!ipc) { jazzcashState = { configured: false, env: 'sandbox', merchantIdMasked: '' }; return jazzcashState; }
  try { jazzcashState = await ipc.invoke('jazzcash-get-state'); }
  catch (e) { jazzcashState = { configured: false, env: 'sandbox', merchantIdMasked: '' }; }
  return jazzcashState;
}
let paidAmount = '';
let selectedCustomerId = '';
let newCustomerName = '';
let newCustomerPhone = '';

function cartProduct(line) { return DB.productById ? DB.productById(line.productId) : (S().products || []).find((p) => String(p.id) === String(line.productId)); }
function lineTotal(line) {
  const p = cartProduct(line);
  const price = p ? Number(p.price) || 0 : 0;
  return price * line.qty - (Number(line.discount) || 0);
}
function cartSubtotal() { return cart.reduce((a, l) => a + lineTotal(l), 0); }
// v1.1.11: Total = items subtotal − bill discount + delivery charges.
function cartTotal() { return Math.max(0, cartSubtotal() - (Number(billDiscount) || 0) + (Number(deliveryCharges) || 0)); }

function addToCart(product, qty) {
  const branchId = window.App.currentBranchId();
  const avail = window.App.stockOf(product, branchId);
  const inCart = cart.filter((l) => String(l.productId) === String(product.id)).reduce((a, l) => a + l.qty, 0);
  const allowNeg = !!(S().settings && S().settings.allowNegativeStock);
  if (!allowNeg && avail - inCart < (qty || 1)) {
    notify('Stock khatam — ' + product.name + ' (' + avail + ' mojood)', 'error');
    return false;
  }
  const line = cart.find((l) => String(l.productId) === String(product.id));
  if (line) line.qty += (qty || 1);
  else cart.push({ productId: product.id, qty: qty || 1, discount: 0 });
  return true;
}

function renderPos(container) {
  container.innerHTML = '';
  const branchId = window.App.currentBranchId();
  const st = S();
  const head = el('<div class="screen-head"><h1>Sale — ' + esc(window.App.branchName(branchId)) + '</h1>' +
    '<div class="btn-row"><button type="button" class="btn" id="pos-clear">Cart Clear Karein</button></div></div>');
  container.appendChild(head);
  head.querySelector('#pos-clear').addEventListener('click', () => {
    cart = []; billDiscount = 0; deliveryCharges = 0; paidAmount = ''; renderPos(container);
  });
  // v1.1.12: Shift banner — sale baghair shift ke bhi hoti hai, lekin
  // shift khuli ho to sale us se jur jati hai. Shift band ho to yaad
  // dilayein (Library wala banner).
  if (window.App && window.App.openShift && !window.App.openShift()) {
    const banner = el('<p class="muted" style="margin:2px 0 10px">Shift band hai — din ki sales shift se jodne ke liye Shift screen se <b>Start Shift</b> karein.</p>');
    container.appendChild(banner);
  }

  const layout = el('<div class="pos-layout"></div>');
  const left = el('<div class="card"></div>');
  const searchRow = el('<div class="pos-search-row"></div>');
  const searchInput = el('<input class="input" type="text" placeholder="Search — naam / SKU / barcode">');
  const barcodeInput = el('<input id="barcode-input" class="input" type="text" placeholder="Barcode scan karein aur Enter dabayein" style="max-width:260px">');
  searchRow.appendChild(searchInput);
  searchRow.appendChild(barcodeInput);
  left.appendChild(searchRow);
  const grid = el('<div class="product-grid"></div>');
  left.appendChild(grid);
  layout.appendChild(left);

  function drawGrid(filter) {
    grid.innerHTML = '';
    const q = String(filter || '').trim().toLowerCase();
    const products = (st.products || []).filter((p) => {
      if (!q) return true;
      return [p.name, p.sku, p.barcode].some((v) => String(v || '').toLowerCase().includes(q));
    });
    if (products.length === 0) {
      grid.appendChild(el('<p class="muted">Koi product nahi mila.</p>'));
      return;
    }
    products.forEach((p) => {
      const stock = window.App.stockOf(p, branchId);
      const img = productImage(p);
      const card = el('<div class="product-card' + (stock <= 0 ? ' out' : '') + '" role="button" tabindex="0">' +
        (img ? '<img src="' + esc(img) + '" alt="">' : '<div class="product-ph">' + esc(p.name || '') + '</div>') +
        '<div class="p-name">' + esc(p.name || '') + '</div>' +
        '<div class="p-price">' + money(p.price) + '</div>' +
        '<div class="p-stock">' + (stock <= 0 ? 'Stock khatam' : 'Stock: ' + stock) + '</div></div>');
      const add = () => { if (addToCart(p, 1)) refreshPos(); };
      card.addEventListener('click', add);
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
      grid.appendChild(card);
    });
  }
  drawGrid('');
  searchInput.addEventListener('input', debounce(() => drawGrid(searchInput.value), 150));
  barcodeInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const code = barcodeInput.value.trim();
    barcodeInput.value = '';
    if (!code) return;
    // O(1) barcode/SKU lookup from the DB index (item 2).
    const p = DB.productByBarcodeOrSku ? DB.productByBarcodeOrSku(code)
      : (st.products || []).find((x) => String(x.barcode || '') === code || String(x.sku || '') === code);
    if (!p) { notify('Product nahi mila: ' + code, 'error'); barcodeInput.focus(); return; }
    if (addToCart(p, 1)) { notify(p.name + ' add ho gaya', 'success'); refreshPos(); }
    else refreshPos();
    // v1.1.5: stay ready for the next scan — re-focus after every scan
    // so a USB scanner (keyboard-wedge: types the code + Enter) can scan
    // product after product with no click or manual search. refreshPos()
    // only redraws the grid + cart, so this input is never destroyed.
    barcodeInput.focus();
  });

  /* ---- Cart panel (v1.1.10: sticky side cart) ---- */
  // Two-column layout: products on the left, cart on the right. The
  // cart panel sticks to the top of the screen while the product grid
  // scrolls, and the Complete Sale button is pinned at the panel's
  // bottom so it is always visible without scrolling the screen.
  // Cart lines + customer + payment live in the panel's own scroll
  // area (.pos-cart-scroll), so a long cart never pushes the button
  // out of view. Nothing else on the Sale screen is removed.
  const right = el('<div class="card pos-cart"></div>');
  right.appendChild(el('<h2>Cart</h2>'));
  const cartScroll = el('<div class="pos-cart-scroll"></div>');
  right.appendChild(cartScroll);
  const cartBox = el('<div></div>');
  cartScroll.appendChild(cartBox);
  function drawCart() {
    cartBox.innerHTML = '';
    if (cart.length === 0) {
      cartBox.appendChild(el('<p class="cart-empty">Cart khaali hai — product chunein.</p>'));
    }
    cart.forEach((line, idx) => {
      const p = cartProduct(line);
      if (!p) return;
      const row = el('<div class="cart-line"></div>');
      row.appendChild(el('<div><div class="cl-name">' + esc(p.name) + '</div>' +
        '<div class="muted">' + money(p.price) + ' each</div>' +
        '<div class="qty-ctl"><button type="button" class="btn btn-sm" data-act="minus">−</button>' +
        '<input class="input" type="number" min="1" value="' + line.qty + '" data-act="qty">' +
        '<button type="button" class="btn btn-sm" data-act="plus">+</button>' +
        '<button type="button" class="btn btn-sm btn-danger" data-act="remove">Remove</button></div>' +
        '<label style="margin-top:6px">Item Discount (Rs)</label>' +
        '<input class="input" type="number" min="0" value="' + (Number(line.discount) || 0) + '" data-act="discount" style="max-width:140px"></div>' +
        '<div class="cl-price">' + money(lineTotal(line)) + '</div>'));
      row.querySelector('[data-act="minus"]').addEventListener('click', () => { line.qty = Math.max(1, line.qty - 1); refreshPos(); });
      row.querySelector('[data-act="plus"]').addEventListener('click', () => { if (addToCart(p, 1)) refreshPos(); });
      row.querySelector('[data-act="remove"]').addEventListener('click', () => { cart.splice(idx, 1); refreshPos(); });
      row.querySelector('[data-act="qty"]').addEventListener('change', (e) => {
        const v = Math.max(1, parseInt(e.target.value, 10) || 1);
        const allowNeg = !!(S().settings && S().settings.allowNegativeStock);
        if (!allowNeg && v > window.App.stockOf(p, branchId)) { notify('Stock khatam — sirf ' + window.App.stockOf(p, branchId) + ' mojood', 'error'); refreshPos(); return; }
        line.qty = v; refreshPos();
      });
      row.querySelector('[data-act="discount"]').addEventListener('change', (e) => {
        line.discount = Math.max(0, Number(e.target.value) || 0);
        refreshPos();
      });
      cartBox.appendChild(row);
    });
    const subtotal = cartSubtotal();
    const total = cartTotal();
    const paid = Number(paidAmount) || 0;
    const balance = Math.max(0, total - paid);
    const change = Math.max(0, paid - total);
    const totals = el('<div style="margin-top:12px">' +
      '<div class="totals-row"><span>Subtotal</span><span>' + money(subtotal) + '</span></div>' +
      '<div class="totals-row"><span>Bill Discount (Rs)</span><span><input class="input" id="bill-discount" type="number" min="0" value="' + (Number(billDiscount) || 0) + '" style="width:130px;text-align:right"></span></div>' +
      '<div class="totals-row"><span>Delivery Charges (Rs)</span><span><input class="input" id="delivery-charges" type="number" min="0" value="' + (Number(deliveryCharges) || 0) + '" style="width:130px;text-align:right"></span></div>' +
      '<div class="totals-row grand"><span>Total</span><span>' + money(total) + '</span></div>' +
      '<div class="totals-row"><span>Paid</span><span>' + money(paid) + '</span></div>' +
      '<div class="totals-row"><span>Balance Due</span><span>' + money(balance) + '</span></div>' +
      (change > 0 ? '<div class="totals-row"><span>Change (wapas)</span><span>' + money(change) + '</span></div>' : '') +
      '</div>');
    cartBox.appendChild(totals);
    const bd = totals.querySelector('#bill-discount');
    bd.addEventListener('change', () => { billDiscount = Math.max(0, Math.min(subtotal, Number(bd.value) || 0)); refreshPos(); });
    // v1.1.11: same change-on-blur pattern as Bill Discount — empty = 0.
    const dc = totals.querySelector('#delivery-charges');
    dc.addEventListener('change', () => { deliveryCharges = Math.max(0, Number(dc.value) || 0); refreshPos(); });
  }
  drawCart();

  // Targeted refresh (item 1): cart/qty changes redraw only the product
  // grid and the cart panel — never the whole screen. Full renderPos is
  // only for state resets (clear cart / sale complete).
  container._refreshPos = function () {
    try { drawGrid(searchInput.value); } catch (e) { /* grid stays as-is */ }
    try { drawCart(); } catch (e) { /* cart stays as-is */ }
  };
  function refreshPos() {
    if (container._refreshPos) container._refreshPos();
    else renderPos(container);
  }

  /* ---- Customer + payment (inside the cart panel's scroll area) ---- */
  const custLabel = el('<label>Customer (optional — balance ho to zaroori)</label>');
  cartScroll.appendChild(custLabel);
  const custSel = el('<select class="input"><option value="">Walk-in Customer</option>' +
    (st.customers || []).map((c) => '<option value="' + esc(c.id) + '"' + (String(c.id) === String(selectedCustomerId) ? ' selected' : '') + '>' + esc(c.name) + (c.phone ? ' — ' + esc(c.phone) : '') + '</option>').join('') + '</select>');
  custSel.addEventListener('change', () => { selectedCustomerId = custSel.value; });
  cartScroll.appendChild(custSel);
  const newCust = el('<div class="form-row"><div><label>Naya Customer — Naam</label><input class="input" id="nc-name" type="text" placeholder="Naam" value="' + esc(newCustomerName) + '"></div>' +
    '<div><label>Phone</label><input class="input" id="nc-phone" type="tel" placeholder="03xx-xxxxxxx" value="' + esc(newCustomerPhone) + '"></div></div>');
  cartScroll.appendChild(newCust);
  newCust.querySelector('#nc-name').addEventListener('input', (e) => { newCustomerName = e.target.value; });
  newCust.querySelector('#nc-phone').addEventListener('input', (e) => { newCustomerPhone = e.target.value; });

  cartScroll.appendChild(el('<label>Payment Method</label>'));
  const paySel = el('<select class="input">' + ['Cash', 'JazzCash', 'Easypaisa', 'Card', 'Bank'].map((m) =>
    '<option' + (m === paymentMethod ? ' selected' : '') + '>' + m + '</option>').join('') + '</select>');
  paySel.addEventListener('change', () => { paymentMethod = paySel.value; renderPayExtra(); });
  cartScroll.appendChild(paySel);
  // v1.1.12: non-cash payment details — Receiving Account + Sender
  // Naam/Number + Transaction ID (teeno lazmi). Cash par chhupay.
  const payExtra = el('<div id="payExtra"></div>');
  cartScroll.appendChild(payExtra);
  // v1.1.12: payment screenshot attach — file ko 1024px tak chhota
  // karke JPEG banayein, taaki data file kabhi balloon na kare.
  // Screenshot sirf sale record mein local save hota hai; Owner
  // Sales History mein dekh sakta hai. Screenshot proof nahi hota —
  // sirf record ke liye hai (fake ho sakta hai).
  function downscaleScreenshot(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        try {
          const maxDim = 1024;
          let w = img.naturalWidth || 0, h = img.naturalHeight || 0;
          if (!w || !h) throw new Error('image');
          const scale = Math.min(1, maxDim / Math.max(w, h));
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }
  function screenshotFieldHtml(wrap) {
    const box = el('<div style="margin-top:8px"></div>');
    box.appendChild(el('<label>Payment Screenshot (optional)</label>'));
    if (paymentScreenshot) {
      box.appendChild(el('<div><img src="' + esc(paymentScreenshot) + '" alt="Payment screenshot" style="max-width:100%;max-height:140px;border:1px solid #ccc;border-radius:6px"></div>'));
      const rm = el('<button type="button" class="btn btn-sm" style="margin-top:4px">Screenshot Hatayein</button>');
      rm.addEventListener('click', () => { paymentScreenshot = ''; renderPayExtra(); });
      box.appendChild(rm);
    } else {
      const input = el('<input class="input" type="file" accept="image/*">');
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try {
          const dataUrl = await downscaleScreenshot(file);
          if (!JazzCash || !JazzCash.validateScreenshotDataUrl) { paymentScreenshot = dataUrl; renderPayExtra(); return; }
          const chk = JazzCash.validateScreenshotDataUrl(dataUrl);
          if (!chk.ok) { notify(chk.error || 'Screenshot attach nahi ho saka', 'error'); input.value = ''; return; }
          paymentScreenshot = dataUrl;
          renderPayExtra();
        } catch (e) { notify('Screenshot attach nahi ho saka — dobara koshish karein', 'error'); input.value = ''; }
      });
      box.appendChild(input);
    }
    box.appendChild(el('<p class="muted" style="font-size:12px;margin:4px 0 0">Sirf record ke liye — screenshot proof nahi hota (fake ho sakta hai).</p>'));
    wrap.appendChild(box);
  }
  function renderPayExtra() {
    payExtra.innerHTML = '';
    if (paymentMethod === 'Cash') return;
    const wrap = el('<div style="margin-top:8px"></div>');
    // v1.1.12 JazzCash auto-verify: merchant credentials save hon to
    // POS khud JazzCash se confirm karta hai — receiving account /
    // sender / Transaction ID ki zaroorat nahi. Customer ka JazzCash
    // number + CNIC ke aakhri 6 digits dalein; customer apne phone par
    // approve karega aur JazzCash ke jawab par foran Verified tick
    // lagega. Manual tareeqa ab bhi maujood hai (toggle se).
    const jcConfigured = !!(jazzcashState && jazzcashState.configured);
    if (paymentMethod === 'JazzCash' && jcConfigured && useJazzcashAuto) {
      wrap.appendChild(el('<p style="color:green;font-size:13px;margin:4px 0"><b>JazzCash Auto Verify ON</b> — JazzCash khud confirm karega (Merchant: ' + esc(jazzcashState.merchantIdMasked || '') + ', ' + esc(jazzcashState.env === 'live' ? 'Live' : 'Sandbox') + ')</p>'));
      wrap.appendChild(el('<label>Customer JazzCash Number *</label>'));
      const mobInput = el('<input class="input" type="tel" placeholder="03xx-xxxxxxx" value="' + esc(customerJazzMobile) + '">');
      mobInput.addEventListener('input', (e) => { customerJazzMobile = e.target.value; });
      wrap.appendChild(mobInput);
      wrap.appendChild(el('<label style="margin-top:6px">Customer CNIC — Aakhri 6 Digits *</label>'));
      const cnicInput = el('<input class="input" type="text" inputmode="numeric" maxlength="6" placeholder="123456" value="' + esc(customerCnicLast6) + '">');
      cnicInput.addEventListener('input', (e) => { customerCnicLast6 = e.target.value; });
      wrap.appendChild(cnicInput);
      wrap.appendChild(el('<p class="muted" style="font-size:12px;margin:6px 0 0">POS customer ke number par payment request bhejega — customer apne phone par MPIN se approve karega. JazzCash ke confirm karte hi sale Verified ho jayegi. CNIC digits sale record mein save nahi hote.</p>'));
      const manualBtn = el('<button type="button" class="btn btn-sm" style="margin-top:6px">Manual Tareeqa Use Karein (Screenshot / Transaction ID)</button>');
      manualBtn.addEventListener('click', () => { useJazzcashAuto = false; renderPayExtra(); });
      wrap.appendChild(manualBtn);
      payExtra.appendChild(wrap);
      return;
    }
    const accs = ((st.settings && st.settings.paymentAccounts) || []).filter((a) => String(a.method) === String(paymentMethod));
    if (accs.length === 0) {
      wrap.appendChild(el('<p style="color:var(--danger,#c0392b);font-size:13px;margin:4px 0">Is method (' + esc(paymentMethod) + ') ka koi Receiving Account Settings mein add nahi hai — Owner se add karwayein, us ke baghair sale nahi hogi.</p>'));
    } else {
      if (!paymentAccountId || !accs.some((a) => String(a.id) === String(paymentAccountId))) paymentAccountId = String(accs[0].id);
      wrap.appendChild(el('<label>Receiving Account (kis account mein payment aayi) *</label>'));
      const accSel = el('<select class="input">' + accs.map((a) => '<option value="' + esc(a.id) + '"' + (String(a.id) === String(paymentAccountId) ? ' selected' : '') + '>' + esc(a.name) + (a.number ? ' — ' + esc(a.number) : '') + '</option>').join('') + '</select>');
      accSel.addEventListener('change', () => { paymentAccountId = accSel.value; });
      wrap.appendChild(accSel);
    }
    wrap.appendChild(el('<label>Sender Naam *</label>'));
    const sNameInput = el('<input class="input" type="text" placeholder="Sender ka naam" value="' + esc(senderName) + '">');
    sNameInput.addEventListener('input', (e) => { senderName = e.target.value; });
    wrap.appendChild(sNameInput);
    wrap.appendChild(el('<label style="margin-top:6px">Sender Number *</label>'));
    const sNumInput = el('<input class="input" type="tel" placeholder="Sender ka number (03xx-xxxxxxx)" value="' + esc(senderNumber) + '">');
    sNumInput.addEventListener('input', (e) => { senderNumber = e.target.value; });
    wrap.appendChild(sNumInput);
    wrap.appendChild(el('<label style="margin-top:6px">Transaction ID / Reference Number *</label>'));
    const txnInput = el('<input class="input" type="text" placeholder="Transaction ID" value="' + esc(txnId) + '">');
    txnInput.addEventListener('input', (e) => { txnId = e.target.value; });
    wrap.appendChild(txnInput);
    screenshotFieldHtml(wrap);
    if (paymentMethod === 'JazzCash' && jcConfigured && !useJazzcashAuto) {
      const autoBtn = el('<button type="button" class="btn btn-sm" style="margin-top:6px">JazzCash Auto Verify Use Karein</button>');
      autoBtn.addEventListener('click', () => { useJazzcashAuto = true; renderPayExtra(); });
      wrap.appendChild(autoBtn);
    }
    if (paymentMethod === 'JazzCash' && !jcConfigured) {
      wrap.appendChild(el('<p class="muted" style="font-size:12px;margin:6px 0 0">Auto verify ke liye Settings mein JazzCash Merchant credentials add karein — phir POS khud JazzCash se confirm karega.</p>'));
    }
    wrap.appendChild(el('<p class="muted" style="font-size:12px;margin:6px 0 0">Sale <b>Pending</b> rahegi jab tak Owner apne account mein check karke Verify na kare. Screenshot proof nahi.</p>'));
    payExtra.appendChild(wrap);
  }
  renderPayExtra();
  // JazzCash merchant state (main se) — aate hi panel dobara banayein
  // taaki Auto Verify tabhi dikhe jab credentials save hon.
  refreshJazzcashState().then(() => { if (paymentMethod === 'JazzCash') renderPayExtra(); });
  cartScroll.appendChild(el('<label>Paid Amount (Rs)</label>'));
  const paidInput = el('<input class="input" type="number" min="0" placeholder="Paid amount" value="' + esc(paidAmount) + '">');
  paidInput.addEventListener('input', () => { paidAmount = paidInput.value; drawCart(); });
  cartScroll.appendChild(paidInput);

  // Pinned at the panel's bottom (outside the scroll area) — always
  // visible without scrolling, even with a long cart.
  const completeBtn = el('<button type="button" class="btn btn-primary btn-block pos-cart-complete" style="margin-top:12px;font-size:17px;padding:13px">Sale Complete Karein</button>');
  completeBtn.addEventListener('click', () => completeSale(container));
  right.appendChild(completeBtn);
  layout.appendChild(right);
  container.appendChild(layout);
  // v1.1.5: the scanner input is auto-focused when the Sale screen
  // opens, so a connected scanner works plug-and-play immediately.
  // NOTE: this must run AFTER container.appendChild(layout) — focus()
  // on an element that is not in the document yet is a silent no-op.
  try { barcodeInput.focus(); } catch (e) { /* focus is best-effort */ }
}

function completeSale(container) {
  // Every failure here is a user-facing notice, never a crash (item 4).
  try { return completeSaleInner(container); }
  catch (e) {
    if (window.App && window.App.handleError) window.App.handleError(e, 'sale');
    else notify('Masla: Sale complete nahi ho saki — dobara koshish karein', 'error');
  }
}

function completeSaleInner(container) {
  const st = S();
  if (cart.length === 0) { notify('Cart khaali hai', 'warning'); return; }
  const branchId = window.App.currentBranchId();
  const allowNeg = !!(st.settings && st.settings.allowNegativeStock);
  for (const line of cart) {
    const p = cartProduct(line);
    if (!p) continue;
    if (!allowNeg && window.App.stockOf(p, branchId) < line.qty) {
      notify('Stock khatam — ' + p.name + ' (mojood: ' + window.App.stockOf(p, branchId) + ')', 'error');
      return;
    }
  }
  const subtotal = cartSubtotal();
  const total = cartTotal();
  let paid = Number(paidAmount) || 0;
  if (paid <= 0) paid = total; // full payment by default
  const balance = Math.max(0, total - paid);
  // v1.1.12: Shift — khuli shift ho to sale us se jur jati hai; doosri
  // branch ki khuli shift ho to sale block hoti hai (Library behaviour).
  // Shift khuli na ho to bhi sale hoti hai (shiftId null).
  let shiftId = null;
  if (window.App && window.App.openShift) {
    const open = window.App.openShift();
    if (open) {
      if (String(open.branchId) !== String(branchId)) {
        notify('Aap ki shift ' + (open.branchName || 'doosri branch') + ' ki khuli hai — pehle use close karein, phir is branch mein sale karein', 'error');
        return;
      }
      shiftId = open.id;
    }
  }
  // v1.1.12: non-cash sale — Receiving Account + Sender Naam/Number +
  // Transaction ID teeno lazmi; koi ek bhi missing ho to sale nahi hoti.
  // JazzCash auto-verify: credentials save hon aur Auto mode on ho to
  // is ki jagah customer ka JazzCash number + CNIC ke aakhri 6 digits
  // lazmi hain. CNIC digits sale record mein save NAHI hote.
  let jazzcashAuto = false;
  let jazzcashMobile = '';
  let jazzcashCnicLast6 = '';
  let payAccount = null;
  if (paymentMethod === 'JazzCash' && jazzcashState && jazzcashState.configured && useJazzcashAuto) {
    if (!JazzCash) { notify('Masla: JazzCash auto verify band hai — manual tareeqa use karein', 'error'); return; }
    const mob = JazzCash.normalizeMobile(customerJazzMobile);
    if (!mob.ok) { notify(mob.error || 'Customer ka JazzCash number theek nahi hai', 'error'); return; }
    const cn = JazzCash.validateCnicLast6(customerCnicLast6);
    if (!cn.ok) { notify(cn.error || 'CNIC ke aakhri 6 digits theek nahi hain', 'error'); return; }
    jazzcashAuto = true;
    jazzcashMobile = mob.value;
    jazzcashCnicLast6 = cn.value;
  } else if (paymentMethod !== 'Cash') {
    const accs = ((st.settings && st.settings.paymentAccounts) || []).filter((a) => String(a.method) === String(paymentMethod));
    payAccount = accs.find((a) => String(a.id) === String(paymentAccountId)) || null;
    if (!payAccount) { notify(paymentMethod + ' ka koi Receiving Account Settings mein add nahi hai — Owner se add karwayein', 'error'); return; }
    if (!senderName.trim() || !senderNumber.trim()) { notify('Sender ka naam aur number lazmi hai', 'error'); return; }
    if (!txnId.trim()) { notify('Transaction ID lazmi hai', 'error'); return; }
  }
  let customer = (st.customers || []).find((c) => String(c.id) === String(selectedCustomerId));
  if (balance > 0) {
    const name = customer ? customer.name : newCustomerName.trim();
    const phone = customer ? (customer.phone || '') : newCustomerPhone.trim();
    if (!name || !phone) { notify('Balance baaqi hai — customer ka naam aur phone zaroori hai (credit sale)', 'error'); return; }
    if (!customer) {
      // Data-layer duplicate guard (item 3): same phone = same customer.
      const dup = DB.customerByPhone ? DB.customerByPhone(phone) : null;
      if (dup) { customer = dup; }
      else {
        customer = { id: (DB.nextId ? DB.nextId('customers') : Date.now()), name, phone, address: '', balance: 0 };
        st.customers.push(customer);
      }
    }
  } else if (!customer && newCustomerName.trim()) {
    const dup = DB.customerByPhone ? DB.customerByPhone(newCustomerPhone.trim()) : null;
    if (dup) { customer = dup; }
    else {
      customer = { id: (DB.nextId ? DB.nextId('customers') : Date.now()), name: newCustomerName.trim(), phone: newCustomerPhone.trim(), address: '', balance: 0 };
      st.customers.push(customer);
    }
  }
  if (customer && balance > 0) customer.balance = (Number(customer.balance) || 0) + balance;
  const saleId = DB.nextId ? DB.nextId('sales') : ((st.sales || []).length + 1);
  const items = cart.map((line) => {
    const p = cartProduct(line);
    const unitPrice = Number(p.price) || 0;
    const lineDiscount = Number(line.discount) || 0;
    return {
      productId: p.id, productName: p.name, name: p.name,
      qty: line.qty, unitPrice, price: unitPrice,
      lineDiscount, discount: lineDiscount,
      lineTotal: unitPrice * line.qty - lineDiscount,
      // Cost snapshot at sale time — Owner only; cashiers record 0 so
      // cost never leaks into a sale record (item 7).
      cost: DB.costOf ? DB.costOf(p, window.App.user) : (Number(p.purchasePrice) || 0),
    };
  });
  const nowIso = new Date().toISOString();
  const sale = {
    id: saleId, billNo: 'R-' + String(saleId).padStart(4, '0'),
    // Idempotency key (item 3): a double-click / retry with the same
    // clientRef can never create a second sale or deduct stock twice.
    clientRef: 'sale-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    date: nowIso, createdAt: nowIso, branchId,
    branchName: window.App.branchName(branchId),
    cashier: window.App.user ? window.App.user.name : '',
    userId: window.App.user ? window.App.user.id : '',
    items, subtotal, discount: Number(billDiscount) || 0,
    // v1.1.11: delivery charges on this sale (0 when none was set).
    deliveryCharges: Number(deliveryCharges) || 0, total,
    paymentMethod, paid: paid, paidAmount: paid, balance: balance, balanceDue: balance,
    // v1.1.12: shift link + payment verification. Cash = verified;
    // non-cash = pending jab tak Owner apne account mein check karke
    // Verify na kare (screenshot proof nahi).
    shiftId: shiftId,
    senderName: paymentMethod === 'Cash' ? '' : senderName.trim(),
    senderNumber: paymentMethod === 'Cash' ? '' : senderNumber.trim(),
    txnId: paymentMethod === 'Cash' ? '' : txnId.trim(),
    paymentAccountId: payAccount ? payAccount.id : null,
    paymentAccountName: payAccount ? payAccount.name : '',
    paymentStatus: paymentMethod === 'Cash' ? 'verified' : 'pending',
    // v1.1.12: manual non-cash sale ke saath attach ki gayi screenshot
    // (Owner Sales History mein dekh sakta hai — sirf record ke liye);
    // JazzCash auto sale ka txn ref + customer mobile. CNIC ke digits
    // sale record mein kabhi save nahi hote.
    paymentScreenshot: paymentMethod === 'Cash' ? '' : (paymentScreenshot || ''),
    jazzcash: jazzcashAuto ? { mode: 'auto', status: 'requested', txnRefNo: JazzCash.makeTxnRefNo('R-' + String(saleId).padStart(4, '0')), mobile: jazzcashMobile } : null,
    customerId: customer ? customer.id : null, customerName: customer ? customer.name : '',
    customerPhone: customer ? (customer.phone || '') : '',
    status: balance > 0 ? 'partial' : 'completed', returns: [],
  };
  // Idempotent insert: if this clientRef already exists, the sale was
  // already recorded — do NOT deduct stock again.
  const inserted = DB.createSale ? DB.createSale(sale) : { sale, created: true };
  if (!inserted.created) {
    notify('Ye sale pehle se record ho chuki hai — dobara add nahi hui (' + saleBillNo(inserted.sale) + ')', 'warning');
    cart = []; billDiscount = 0; deliveryCharges = 0; paidAmount = ''; selectedCustomerId = ''; newCustomerName = ''; newCustomerPhone = '';
    senderName = ''; senderNumber = ''; txnId = ''; paymentAccountId = '';
    customerJazzMobile = ''; customerCnicLast6 = ''; paymentScreenshot = '';
    renderPos(container);
    showSaleDone(container, inserted.sale);
    return;
  }
  // Deduct branch stock + log movements (first creation only).
  items.forEach((it) => {
    const p = DB.productById ? DB.productById(it.productId) : (st.products || []).find((x) => String(x.id) === String(it.productId));
    if (p) window.App.adjustStock(p, branchId, -it.qty, 'Sale', sale.billNo);
  });
  save();
  // v1.1.12: JazzCash auto-verify — request bhej kar poll shuru karein.
  // Sale pehle se Pending record ho chuki hai; JazzCash ka jawab
  // aate hi (verified / fail / timeout) sale update ho jayegi.
  if (jazzcashAuto) startJazzcashAuto(sale, { mobile: jazzcashMobile, cnicLast6: jazzcashCnicLast6 });
  notify('Sale kamyab — Bill ' + sale.billNo + ' (' + money(total) + ')' + (sale.paymentStatus === 'pending' ? ' — Payment Pending (Owner verify karega)' : ''), 'success');
  cart = []; billDiscount = 0; deliveryCharges = 0; paidAmount = ''; selectedCustomerId = ''; newCustomerName = ''; newCustomerPhone = '';
  senderName = ''; senderNumber = ''; txnId = ''; paymentAccountId = '';
  customerJazzMobile = ''; customerCnicLast6 = ''; paymentScreenshot = '';
  renderPos(container);
  showSaleDone(container, sale);
}

function showSaleDone(container, sale) {
  const box = el('<div class="card" style="border:2px solid var(--accent)"><h2>Sale Complete — ' + esc(saleBillNo(sale)) + '</h2>' +
    '<p>Total: <b>' + money(saleTotal(sale)) + '</b> &nbsp;|&nbsp; Paid: ' + money(salePaid(sale)) + ' &nbsp;|&nbsp; Balance: <b>' + money(saleBalance(sale)) + '</b></p>' +
    // v1.1.12: non-cash sale Pending hai — order tabhi confirm samjhein
    // jab Owner verify kar de.
    // v1.1.12 JazzCash auto-verify: sale-done box mein live status —
    // request bhej di gayi / customer approve ka intezar / Verified.
    // Verified hote hi ye line (event se) update ho jati hai.
    (String(sale.paymentMethod || '') === 'JazzCash' && sale.jazzcash && String(sale.jazzcash.mode || '') === 'auto'
      ? (String(sale.paymentStatus || '') === 'verified'
          ? '<p id="jz-status-' + esc(String(sale.id)) + '"><b style="color:green">JazzCash Payment Verified ✓</b> — JazzCash ne confirm kiya' + (sale.jazzcash.ref ? ' (Ref: ' + esc(sale.jazzcash.ref) + ')' : '') + '</p>'
          : '<p id="jz-status-' + esc(String(sale.id)) + '">JazzCash: request bhej di gayi — customer apne phone par approve karein…</p><p><button type="button" class="btn btn-sm" id="sd-jz-recheck">Status Dobara Check Karein</button></p>')
      : (String(sale.paymentMethod || 'Cash') !== 'Cash' && String(sale.paymentStatus || '') === 'pending'
          ? '<p style="color:#b45309"><b>Payment Pending</b> — ' + esc(sale.paymentAccountName || sale.paymentMethod) + ' | Sender: ' + esc(sale.senderName || '') + ' ' + esc(sale.senderNumber || '') + ' | Txn: ' + esc(sale.txnId || '') + '. Owner apne account mein check karke Verify karega, tabhi order confirm hoga.</p>'
          : '')) +
    '<div class="btn-row">' +
    '<button type="button" class="btn btn-primary" id="sd-print">Print Bill</button>' +
    '<a class="btn btn-whatsapp" id="sd-wa" target="_blank" rel="noopener">WhatsApp Receipt</a>' +
    '<button type="button" class="btn btn-ghost" id="sd-close">Band Karein</button>' +
    '</div></div>');
  container.prepend(box);
  box.querySelector('#sd-print').addEventListener('click', () => printReceipt(sale));
  const wa = box.querySelector('#sd-wa');
  const phone = String(sale.customerPhone || '').replace(/\D/g, '');
  const text = encodeURIComponent(receiptText(sale));
  wa.href = phone ? 'https://wa.me/' + (phone.startsWith('92') ? phone : '92' + phone.replace(/^0/, '')) + '?text=' + text
                  : 'https://wa.me/?text=' + text;
  box.querySelector('#sd-close').addEventListener('click', () => box.remove());
  const jzRecheck = box.querySelector('#sd-jz-recheck');
  if (jzRecheck) jzRecheck.addEventListener('click', () => recheckJazzcash(sale));
  // Bill preview (v1.1.2): show the bill first, then print from the preview.
  showBillPreview(sale);
}

/* ---------------- Sales History screen ---------------- */
function renderSales(container) {
  container.innerHTML = '';
  const st = S();
  const isOwner = window.App.user && window.App.user.role === 'Owner';
  const head = el('<div class="screen-head"><h1>Sales History</h1></div>');
  container.appendChild(head);
  const filters = el('<div class="card"><div class="toolbar">' +
    '<div class="field"><label>Branch</label><select class="input" id="f-branch">' +
    (isOwner ? '<option value="">Sab Branches</option>' : '') +
    (st.branches || []).filter((b) => isOwner || String(b.id) === String(window.App.currentBranchId()))
      .map((b) => '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>').join('') +
    '</select></div>' +
    '<div class="field"><label>From Date</label><input class="input" type="date" id="f-from"></div>' +
    '<div class="field"><label>To Date</label><input class="input" type="date" id="f-to"></div>' +
    '<div class="field"><label>&nbsp;</label><button type="button" class="btn btn-primary" id="f-apply">Filter Karein</button></div>' +
    '</div></div>');
  container.appendChild(filters);
  const listWrap = el('<div></div>');
  container.appendChild(listWrap);

  function drawList() {
    listWrap.innerHTML = '';
    const fb = filters.querySelector('#f-branch').value;
    const from = filters.querySelector('#f-from').value;
    const to = filters.querySelector('#f-to').value;
    // Indexed report query (item 8): branch+date filter uses the
    // salesByBranch index instead of scanning every sale.
    let sales;
    if (DB.salesInRange && (from || to || fb)) {
      sales = DB.salesInRange(from || null, to || null, isOwner ? (fb || 'all') : window.App.currentBranchId());
    } else {
      sales = (st.sales || []).slice();
      // Legacy seed sales have branchId null (unassigned) — visible to all roles.
      if (!isOwner) sales = sales.filter((s) => s.branchId === null || s.branchId === undefined || String(s.branchId) === String(window.App.currentBranchId()));
      else if (fb) sales = sales.filter((s) => String(s.branchId) === String(fb));
      if (from) sales = sales.filter((s) => String(saleDate(s)).slice(0, 10) >= from);
      if (to) sales = sales.filter((s) => String(saleDate(s)).slice(0, 10) <= to);
    }
    sales.sort((a, b) => String(saleDate(b)).localeCompare(String(saleDate(a))));
    if (sales.length === 0) {
      listWrap.appendChild(el('<div class="card"><p class="muted">Koi sale nahi mili.</p></div>'));
      return;
    }
    // v1.1.6: totals count only successful sales, net of returns. A
    // partial return subtracts only the returned product's amount; a
    // fully returned or cancelled sale never counts again. The table
    // still lists every sale (history is never changed or deleted) —
    // each row now shows its net total and what was returned on it.
    const successfulSales = sales.filter((s) => DB.isSuccessfulSale(s));
    const total = successfulSales.reduce((a, s) => a + DB.netSaleTotal(s), 0);
    const returnsTotal = sales.reduce((a, s) => a + DB.returnsRefund(s), 0);
    const returnsCount = sales.filter((s) => DB.returnsRefund(s) > 0).length;
    // v1.1.12: Payment Pending — non-cash sales jo Owner ke Verify ka
    // intezar kar rahi hain (is list mein, successful sales mein se).
    const pendingSales = successfulSales.filter((s) => String(s.paymentMethod || 'Cash') !== 'Cash' && String(s.paymentStatus || '') === 'pending');
    const pendingStat = '<div class="stat"><div class="stat-label">Payment Pending</div><div class="stat-value">' + pendingSales.length + '</div><div class="stat-sub">' + money(pendingSales.reduce((a, s) => a + DB.netSaleTotal(s), 0)) + ' — Owner verify karega</div></div>';
    // v1.1.8: profit stats next to the existing stats — same filtered
    // list (so they follow the same date selection), same v1.1.6 rules
    // via DB.productWise, so they match the Dashboard exactly for the
    // same date. Owner sees purchasePrice-based cost/profit; Franchise
    // sees franchisePrice-based cost/profit (his own cost). Salesman,
    // Cashier and every other role see NO cost/profit here at all.
    const role = window.App.user && window.App.user.role;
    const profitBasis = role === 'Owner' ? 'owner' : (role === 'Franchise' ? 'franchise' : null);
    let profitStats = '';
    if (profitBasis) {
      const pw = DB.productWise(successfulSales, st.products || [], profitBasis);
      profitStats = '<div class="stat"><div class="stat-label">Total Cost</div><div class="stat-value">' + money(pw.totals.cost) + '</div><div class="stat-sub">' + (profitBasis === 'franchise' ? 'cost = Franchise Price' : 'cost = Purchase Price') + '</div></div>' +
        '<div class="stat"><div class="stat-label">Total Profit</div><div class="stat-value">' + money(pw.netProfit) + '</div><div class="stat-sub">sales − cost</div></div>';
      listWrap.appendChild(el('<div class="stat-grid"><div class="stat"><div class="stat-label">Total Sales</div><div class="stat-value">' + successfulSales.length + '</div><div class="stat-sub">' + sales.length + ' total record(s)</div></div>' +
        '<div class="stat"><div class="stat-label">Total Amount</div><div class="stat-value">' + money(total) + '</div><div class="stat-sub">successful sales, returns minus</div></div>' +
        '<div class="stat"><div class="stat-label">Returns</div><div class="stat-value">' + money(returnsTotal) + '</div><div class="stat-sub">' + returnsCount + ' sale(s) returned</div></div>' + profitStats + pendingStat + '</div>'));
      if (pw.costZero) {
        listWrap.appendChild(el(profitBasis === 'franchise'
          ? '<p style="font-size:12px;color:#f59e0b;margin-top:8px">Note: jin products ki Cost Rs 0 hai, unki Franchise Price Owner ne abhi set nahi ki — Products &gt; Edit &gt; Franchise Price se set karwayein, warna cost 0 aur profit zyada dikhega.</p>'
          : '<p style="font-size:12px;color:#f59e0b;margin-top:8px">Note: kuch products ki Purchase Price (cost) abhi 0 hai — unka profit sales ke barabar dikh raha hai. Products &gt; Edit mein asal cost enter karein, phir profit sahi hoga.</p>'));
      }
    } else {
      listWrap.appendChild(el('<div class="stat-grid"><div class="stat"><div class="stat-label">Total Sales</div><div class="stat-value">' + successfulSales.length + '</div><div class="stat-sub">' + sales.length + ' total record(s)</div></div>' +
        '<div class="stat"><div class="stat-label">Total Amount</div><div class="stat-value">' + money(total) + '</div><div class="stat-sub">successful sales, returns minus</div></div>' +
        '<div class="stat"><div class="stat-label">Returns</div><div class="stat-value">' + money(returnsTotal) + '</div><div class="stat-sub">' + returnsCount + ' sale(s) returned</div></div>' + pendingStat + '</div>'));
    }
    const card = el('<div class="card"><div class="table-wrap"><table><thead><tr><th>Bill</th><th>Date</th><th>Branch</th><th>Cashier</th><th>Items</th><th>Total</th><th>Returned</th><th>Paid</th><th>Balance</th><th>Status</th><th>Actions</th></tr></thead><tbody></tbody></table></div></div>');
    const tbody = card.querySelector('tbody');
    sales.forEach((sale) => {
      const tr = document.createElement('tr');
      const itemsCount = (sale.items || []).reduce((a, i) => a + itemQty(i), 0);
      const statusBadge = sale.status === 'cancelled' ? '<span class="badge badge-red">Cancelled</span>'
        : sale.status === 'returned' ? '<span class="badge badge-amber">Returned</span>'
        : sale.status === 'partial-return' ? '<span class="badge badge-amber">Partial Return</span>'
        : sale.status === 'partial' ? '<span class="badge badge-teal">Partial / Credit</span>'
        : '<span class="badge badge-green">Completed</span>';
      // v1.1.12: payment verification badge — non-cash sale ka status.
      // JazzCash Auto sales par "JazzCash Auto" tag bhi dikhta hai.
      const payBadge = String(sale.paymentMethod || 'Cash') !== 'Cash'
        ? (String(sale.paymentStatus || '') === 'verified' ? ' <span class="badge badge-green">Payment Verified</span>' : ' <span class="badge badge-amber">Payment Pending</span>')
          + (sale.jazzcash && String(sale.jazzcash.mode || '') === 'auto' ? ' <span class="badge badge-teal">JazzCash Auto</span>' : '')
        : '';
      tr.innerHTML = '<td><b>' + esc(saleBillNo(sale)) + '</b></td><td>' + esc(fmtDate(saleDate(sale))) + '</td>' +
        '<td>' + esc(sale.branchName || window.App.branchName(sale.branchId)) + '</td><td>' + esc(sale.cashier || '') + '</td>' +
        '<td>' + itemsCount + '</td><td>' + money(DB.netSaleTotal(sale)) + '</td><td>' + (DB.returnsRefund(sale) ? money(DB.returnsRefund(sale)) : '—') + '</td><td>' + money(salePaid(sale)) + '</td>' +
        '<td>' + money(saleBalance(sale)) + '</td><td>' + statusBadge + payBadge + '</td><td></td>';
      const td = tr.lastElementChild;
      const btnRow = el('<div class="btn-row"></div>');
      const details = el('<button type="button" class="btn btn-sm">Details</button>');
      details.addEventListener('click', () => showBillPreview(sale));
      btnRow.appendChild(details);
      const reprint = el('<button type="button" class="btn btn-sm">Reprint</button>');
      reprint.addEventListener('click', () => printReceipt(sale));
      btnRow.appendChild(reprint);
      if (sale.status !== 'cancelled' && window.App.can('return')) {
        const ret = el('<button type="button" class="btn btn-sm">Return</button>');
        ret.addEventListener('click', () => openReturnForm(container, sale));
        btnRow.appendChild(ret);
      }
      // v1.1.12: Payment Verify — SIRF Owner. Salesman/township apni
      // pending sale bhi verify nahi kar sakta (Library gap fix).
      if (String(sale.paymentMethod || 'Cash') !== 'Cash' && String(sale.paymentStatus || '') === 'pending' &&
          sale.status !== 'cancelled' && window.App.user && window.App.user.role === 'Owner') {
        const verify = el('<button type="button" class="btn btn-sm btn-primary">Payment Verified Karein</button>');
        verify.addEventListener('click', async () => {
          // JazzCash auto sale: sender/txn khaali hote hain — JazzCash
          // mobile + txn ref dikhayein.
          const verifyDetail = sale.jazzcash && String(sale.jazzcash.mode || '') === 'auto'
            ? 'JazzCash Auto — customer mobile ' + esc(sale.jazzcash.mobile || '') + ', JazzCash Txn Ref ' + esc(sale.jazzcash.txnRefNo || '') + (sale.jazzcash.failReason ? ', aakhri jawab: ' + esc(sale.jazzcash.failReason) : '') + '. Apne JazzCash account mein payment check karke verify karein.'
            : 'Sender: ' + esc(sale.senderName || '') + ' ' + esc(sale.senderNumber || '') + ', Txn: ' + esc(sale.txnId || '') + '.';
          const ok = await window.App.confirmDialog('Payment Verify Karein?', 'Bill ' + saleBillNo(sale) + ' — apne ' + esc(sale.paymentAccountName || sale.paymentMethod) + ' account mein payment check karke verify karein. ' + verifyDetail);
          if (!ok) return;
          const res = window.App.verifyPayment ? window.App.verifyPayment(sale.id) : { ok: false };
          if (res && res.ok) renderSales(container);
        });
        btnRow.appendChild(verify);
      }
      // v1.1.12: JazzCash auto pending sale — Owner JazzCash se dobara
      // check kar sakta hai (customer kehta hai approve kar diya).
      if (sale.jazzcash && String(sale.jazzcash.mode || '') === 'auto' && String(sale.paymentStatus || '') === 'pending' &&
          sale.status !== 'cancelled' && window.App.user && window.App.user.role === 'Owner') {
        const recheck = el('<button type="button" class="btn btn-sm">JazzCash Dobara Check</button>');
        recheck.addEventListener('click', async () => { await recheckJazzcash(sale); renderSales(container); });
        btnRow.appendChild(recheck);
      }
      // v1.1.12: payment screenshot — SIRF Owner dekh sakta hai. Sirf
      // record ke liye hai; screenshot proof nahi hota (fake ho sakta
      // hai) — verify sirf apne account se karein.
      if (sale.paymentScreenshot && window.App.user && window.App.user.role === 'Owner') {
        const shot = el('<button type="button" class="btn btn-sm">Screenshot Dekhein</button>');
        shot.addEventListener('click', () => {
          const box = el('<div class="card" style="border:2px solid var(--accent);margin-bottom:12px"><h3>Payment Screenshot — ' + esc(saleBillNo(sale)) + '</h3>' +
            '<p class="muted" style="font-size:12px">Sirf record ke liye — screenshot proof nahi hota (fake ho sakta hai). Verify sirf apne ' + esc(sale.paymentAccountName || sale.paymentMethod) + ' account se karein.</p>' +
            '<img src="' + esc(sale.paymentScreenshot) + '" alt="Payment screenshot" style="max-width:100%;border:1px solid #ccc;border-radius:6px">' +
            '<div class="btn-row"><button type="button" class="btn btn-ghost" id="shot-close">Band Karein</button></div></div>');
          listWrap.prepend(box);
          box.querySelector('#shot-close').addEventListener('click', () => box.remove());
          box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        btnRow.appendChild(shot);
      }
      if (sale.status !== 'cancelled' && window.App.can('sale-cancel')) {
        const cancel = el('<button type="button" class="btn btn-sm btn-danger">Cancel Sale</button>');
        cancel.addEventListener('click', async () => {
          const ok = await window.App.confirmDialog('Sale Cancel Karein?', 'Bill ' + saleBillNo(sale) + ' cancel hogi aur stock wapas aa jayega. Ye action wapas nahi hoga.');
          if (!ok) return;
          cancelSale(sale);
          notify('Sale cancel ho gayi — stock wapas aa gaya', 'success');
          renderSales(container);
        });
        btnRow.appendChild(cancel);
      }
      td.appendChild(btnRow);
      tbody.appendChild(tr);
    });
    listWrap.appendChild(card);
  }
  filters.querySelector('#f-apply').addEventListener('click', drawList);
  filters.querySelector('#f-branch').addEventListener('change', drawList);
  drawList();
}

function cancelSale(sale) {
  const st = S();
  // Restore stock for quantities not already returned.
  (sale.items || []).forEach((line) => {
    const already = (sale.returns || []).reduce((a, r) => a + (r.items || []).filter((x) => String(x.productId) === String(line.productId)).reduce((b, x) => b + (Number(x.qty) || 0), 0), 0);
    const restock = itemQty(line) - already;
    if (restock <= 0) return;
    const p = DB.productById ? DB.productById(line.productId) : (st.products || []).find((x) => String(x.id) === String(line.productId));
    if (p) window.App.adjustStock(p, sale.branchId, restock, 'Sale Cancel', saleBillNo(sale));
  });
  sale.status = 'cancelled';
  save();
}

function openReturnForm(container, sale) {
  const existing = document.getElementById('return-form-box');
  if (existing) existing.remove();
  // v1.1.12: return window — sale purani ho to return nahi (default
  // 7 din, Owner Settings mein badal sakta hai).
  const winDays = DB.returnWindowDays ? DB.returnWindowDays() : 7;
  const saleTime = new Date(saleDate(sale)).getTime();
  if (saleTime && Date.now() - saleTime > winDays * 24 * 60 * 60 * 1000) {
    notify('Return window khatam — ye sale ' + winDays + ' din se zyada purani hai', 'error');
    return;
  }
  const box = el('<div class="card return-form" id="return-form-box"><h3>Return — Bill ' + esc(saleBillNo(sale)) + '</h3>' +
    '<p>' + esc(sale.customerName || 'Walk-in Customer') + (sale.customerPhone ? ' — ' + esc(sale.customerPhone) : '') + ' | Payment: ' + esc(sale.paymentMethod || 'Cash') + '</p></div>');
  const rows = el('<div></div>');
  const inputs = {};
  (sale.items || []).forEach((line) => {
    const already = (sale.returns || []).reduce((a, r) => a + (r.items || []).filter((x) => String(x.productId) === String(line.productId)).reduce((b, x) => b + (Number(x.qty) || 0), 0), 0);
    const maxQty = itemQty(line) - already;
    if (maxQty <= 0) return;
    const row = el('<div class="form-row"><div><label>' + esc(itemName(line)) + ' (max ' + maxQty + ')</label>' +
      '<input class="input" type="number" min="0" max="' + maxQty + '" value="0"></div></div>');
    rows.appendChild(row);
    inputs[line.productId] = row.querySelector('input');
  });
  if (Object.keys(inputs).length === 0) {
    notify('Is bill ki tamam items pehle se return ho chuki hain', 'warning');
    return;
  }
  box.appendChild(rows);
  // v1.1.12: reason lazmi hai. Refund usi payment method se hoga;
  // delivery charges kabhi refund nahi hote.
  const reasonWrap = el('<div style="margin-top:10px"><label>Return ki Wajah (Reason) — lazmi</label>' +
    '<input class="input" type="text" id="ret-reason" placeholder="Masalan: size theek nahi, khushboo pasand nahi aayi" maxlength="300"></div>');
  box.appendChild(reasonWrap);
  box.appendChild(el('<p class="muted">Refund usi payment method se hoga (' + esc(sale.paymentMethod || 'Cash') + '). Delivery Charges refund nahi hote.</p>'));
  const actions = el('<div class="form-actions"><button type="button" class="btn btn-primary" id="ret-submit">Return Process Karein</button>' +
    '<button type="button" class="btn btn-ghost" id="ret-close">Band Karein</button></div>');
  box.appendChild(actions);
  actions.querySelector('#ret-close').addEventListener('click', () => box.remove());
  actions.querySelector('#ret-submit').addEventListener('click', async () => {
    const items = Object.keys(inputs).map((pid) => ({ productId: pid, qty: Number(inputs[pid].value) || 0 })).filter((x) => x.qty > 0);
    if (items.length === 0) { notify('Kam az kam aik item ki quantity dalein', 'warning'); return; }
    const reason = box.querySelector('#ret-reason').value.trim();
    if (!reason) { notify('Return ki wajah lazmi hai', 'warning'); return; }
    const ok = await window.App.confirmDialog('Return Confirm Karein?', 'Selected items ka stock wapas aayega aur refund (' + esc(sale.paymentMethod || 'Cash') + ') record hoga.');
    if (!ok) return;
    const result = processReturn(sale, items, sale.paymentMethod, reason);
    if (!result) { notify('Return process nahi ho saka', 'error'); return; }
    notify('Return kamyab — Refund ' + money(result.refund), 'success');
    box.remove();
    renderSales(container);
  });
  container.prepend(box);
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

window.Screens.pos = renderPos;
window.Screens.sales = renderSales;
})();
