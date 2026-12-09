/* RARA POS — Shift Management + Payment Verification + Returns list +
 * Shift/Daily PDF Report (v1.1.12).
 *
 * Library artifact (rara-pos-inventory-management-2) wale chaaron
 * features ka desktop port — wahi behaviour, wahi hisaab:
 *
 *   Shift: subah Start Shift (opening cash / float), shaam Close Shift
 *   (counted cash, expected vs counted, farq). Aik user ki aik hi open
 *   shift. Shift sale ke liye LAZMI NAHI — sale baghair shift ke bhi
 *   ho jati hai aur sirf khuli shift se jurti hai (shiftId null jab
 *   koi shift khuli na ho). Doosri branch ki khuli shift ho to sale
 *   block hoti hai (pos.js dekhta hai).
 *
 *   Payment verification: non-cash sale (JazzCash/Easypaisa/Card/Bank)
 *   par Receiving Account + Sender Naam/Number + Transaction ID lazmi;
 *   sale Pending rehti hai jab tak OWNER apne account mein check karke
 *   Verify na kare — screenshot proof nahi. Verify SIRF Owner kar
 *   sakta hai (Library mein ye gap tha — wahan koi bhi verify kar
 *   sakta tha; yahan Owner-only hai).
 *
 *   Returns: bill number ya phone se dhoondhein, 7 din ki window
 *   (Owner Settings mein 1–365 din badal sakta hai), reason lazmi,
 *   refund usi payment method se, stock wapas, delivery charges kabhi
 *   refund nahi hote (processReturn, pos.js).
 *
 *   PDF report: har shift ki apni report — band shift ki report hi
 *   din ki (Daily) report hai. PDF sirf Owner ko milti hai (download,
 *   Downloads folder mein), WhatsApp share Owner ke number
 *   0336 8347648 par summary text ke saath khulta hai — file wa.me
 *   link se attach nahi hoti, is liye PDF Downloads folder se khud
 *   attach karni hoti hai (Library wala fallback bhi yahi hai).
 *
 * Theme/design wahi hai — koi redesign nahi; sirf zaroori UI joda
 * gaya hai (card / tbl / stat-grid / badge / btn classes, styles.css).
 */
(function () {
'use strict';
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
DB.load();
window.Screens = window.Screens || {};

function S() { return (window.App && window.App.state) || DB.state; }
function save() { if (window.App) window.App.save(); else { try { DB.save(); } catch (e) { /* ignore */ } } }
function money(n) { return window.App.money(n); }
function notify(m, t) { window.App.notify(m, t); }
function isOwner() { return !!(window.App && window.App.user && window.App.user.role === 'Owner'); }
function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || ''); }
}
function fmtDay(iso) {
  try { return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch (e) { return String(iso || ''); }
}
function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function saleDate(s) { return s.createdAt || s.date || s.timestamp || s.time || ''; }
function saleBillNo(s) { return s.billNo || ('R-' + String(s.id == null ? '' : s.id).padStart(4, '0')); }
function waNumber() {
  const raw = String((S().settings && S().settings.reportWhatsApp) || '03368347648').replace(/\D/g, '');
  if (raw.startsWith('92')) return raw;
  if (raw.startsWith('0')) return '92' + raw.slice(1);
  return '92' + raw;
}

/* ---------------- Shift data ---------------- */
// Shift record: { id, userId, userName, branchId, branchName,
//   openedAt, openingCash, status: 'open'|'closed',
//   closedAt, closingCash, expectedCash, difference }
function openShiftForUser(userId) {
  return DB.openShiftForUser ? DB.openShiftForUser(userId) : undefined;
}
function openShift() {
  if (!window.App || !window.App.user) return undefined;
  return openShiftForUser(window.App.user.id);
}
window.App.openShift = openShift;
window.App.openShiftForUser = openShiftForUser;

function startShift(openingCash) {
  const user = window.App.user;
  if (!user) return { ok: false, message: 'Pehle login karein' };
  const existing = openShiftForUser(user.id);
  if (existing) return { ok: false, message: 'Aap ki shift pehle se khuli hai (' + (existing.branchName || '') + ') — pehle use close karein' };
  const branchId = window.App.currentBranchId();
  const branchName = window.App.branchName(branchId);
  const st = S();
  st.shifts = st.shifts || [];
  const shift = {
    id: DB.nextId ? DB.nextId('shifts') : (st.shifts.length + 1),
    userId: user.id, userName: user.name,
    branchId: branchId, branchName: branchName,
    openedAt: new Date().toISOString(),
    openingCash: Math.max(0, Number(openingCash) || 0),
    status: 'open', closedAt: null, closingCash: null, expectedCash: null, difference: null
  };
  st.shifts.unshift(shift);
  save();
  return { ok: true, shift: shift };
}

function isCashMethod(m) { return String(m || '').trim().toLowerCase() === 'cash'; }
function saleIsCancelled(s) { return DB.isCancelledSale ? DB.isCancelledSale(s) : String(s.status || '').toLowerCase() === 'cancelled'; }
function saleIsSuccessful(s) { return DB.isSuccessfulSale ? DB.isSuccessfulSale(s) : !saleIsCancelled(s); }

/* Shift report — sirf is shift se juri sales (shiftId). Cancelled
 * sales totals mein nahi aatein; partial return sirf returned hissa
 * minus karta hai (DB.netSaleTotal / DB.returnsRefund, v1.1.6 rules).
 * Expected cash = opening + cash sales − cash refunds. */
function computeShiftReport(state, shift) {
  const sales = (state.sales || []).filter((s) => String(s.shiftId) === String(shift.id));
  const successful = sales.filter((s) => saleIsSuccessful(s));
  const gross = successful.reduce((a, s) => a + (DB.saleTotalOf ? DB.saleTotalOf(s) : (Number(s.total) || 0)), 0);
  const returnsRefund = sales.reduce((a, s) => a + (DB.returnsRefund ? DB.returnsRefund(s) : 0), 0);
  const net = Math.max(0, gross - returnsRefund);
  let cashIn = 0, cashRefunds = 0;
  const byMethod = {};
  successful.forEach((s) => {
    const m = s.paymentMethod || 'Cash';
    const netTotal = DB.netSaleTotal ? DB.netSaleTotal(s) : Math.max(0, (Number(s.total) || 0) - (DB.returnsRefund ? DB.returnsRefund(s) : 0));
    byMethod[m] = (byMethod[m] || 0) + netTotal;
    if (isCashMethod(m)) cashIn += netTotal;
  });
  sales.forEach((s) => {
    (DB.returnsOf ? DB.returnsOf(s) : (s.returns || [])).forEach((r) => {
      const rm = String(r.method || s.paymentMethod || '').trim().toLowerCase();
      if (rm === 'cash') cashRefunds += Number(r.refund) || 0;
    });
  });
  const opening = Number(shift.openingCash) || 0;
  const expected = opening + cashIn - cashRefunds;
  const pending = successful.filter((s) =>
    String(s.paymentMethod || 'Cash') !== 'Cash' &&
    String(s.paymentStatus || '') === 'pending');
  const verified = successful.filter((s) =>
    String(s.paymentMethod || 'Cash') !== 'Cash' &&
    String(s.paymentStatus || '') === 'verified');
  const returns = [];
  sales.forEach((s) => {
    (DB.returnsOf ? DB.returnsOf(s) : (s.returns || [])).forEach((r) => {
      returns.push({
        billNo: saleBillNo(s), saleId: s.id, date: r.date || saleDate(s),
        items: r.items || [], refund: Number(r.refund) || 0,
        method: r.method || s.paymentMethod || '', reason: r.reason || '', user: r.user || ''
      });
    });
  });
  return {
    shift: shift, sales: sales, successful: successful,
    bills: successful.length, gross: gross, returnsRefund: returnsRefund, net: net,
    byMethod: byMethod, cashIn: cashIn, cashRefunds: cashRefunds,
    opening: opening, expected: expected,
    pending: pending, verified: verified, returns: returns
  };
}

/* ---------------- PDF report (HTML + WhatsApp text) ---------------- */
function shiftReportHtml(state, shift, rep) {
  const closed = String(shift.status || '') === 'closed';
  const branch = shift.branchName || '';
  const m = function (n) { return 'Rs ' + (Number(n) || 0).toLocaleString('en-US'); };
  const methodRows = Object.keys(rep.byMethod).map(function (k) {
    return '<tr><td>' + esc(k) + '</td><td style="text-align:right">' + m(rep.byMethod[k]) + '</td></tr>';
  }).join('') || '<tr><td colspan="2">Koi sale nahi</td></tr>';
  const returnRows = rep.returns.map(function (r) {
    return '<tr><td>' + esc(r.billNo) + '</td><td>' + esc((r.items || []).map(function (i) { return (i.productName || i.name || 'Item') + ' x' + (Number(i.qty) || 0); }).join(', ')) + '</td><td>' + esc(r.reason || '—') + '</td><td style="text-align:right">' + m(r.refund) + '</td></tr>';
  }).join('') || '<tr><td colspan="4">Koi return nahi</td></tr>';
  const saleRows = rep.sales.map(function (s) {
    const nonCash = String(s.paymentMethod || 'Cash') !== 'Cash';
    // v1.1.12 JazzCash auto: sender/txn khaali hote hain — JazzCash
    // txn ref + JazzCash reference dikhayein (bill/PDF par credentials
    // ya CNIC kabhi nahi aate).
    const jzExtra = (s.jazzcash && String(s.jazzcash.mode || '') === 'auto')
      ? ' — JazzCash Auto' + (s.jazzcash.txnRefNo ? ' — Ref: ' + esc(s.jazzcash.txnRefNo) : '') + (s.jazzcash.ref ? ' — JazzCash Ref: ' + esc(s.jazzcash.ref) : '')
      : '';
    const extra = nonCash
      ? '<br><small>' + esc(s.paymentAccountName || s.paymentMethod) + (s.senderName ? ' — ' + esc(s.senderName) : '') + (s.txnId ? ' — Txn: ' + esc(s.txnId) : '') + jzExtra + '</small>'
      : '';
    return '<tr><td>' + esc(saleBillNo(s)) + '</td><td>' + esc(fmtDate(saleDate(s))) + '</td><td>' + esc(s.paymentMethod || 'Cash') + extra + '</td><td style="text-align:right">' + m(DB.netSaleTotal ? DB.netSaleTotal(s) : (Number(s.total) || 0)) + '</td><td>' + esc(s.status || '') + (nonCash ? ' (' + (String(s.paymentStatus || '') === 'verified' ? 'Verified' : 'Pending') + ')' : '') + '</td></tr>';
  }).join('') || '<tr><td colspan="5">Koi sale nahi</td></tr>';
  const diff = closed ? (Number(shift.difference) || 0) : null;
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>RARA Shift Report</title><style>' +
    'body{font-family:Arial,sans-serif;color:#111;margin:32px}h1{font-size:22px;margin:0}h2{font-size:16px;margin:24px 0 8px;border-bottom:2px solid #0e7c86;padding-bottom:4px}' +
    '.sub{color:#555;margin:4px 0 16px}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{border:1px solid #ccc;padding:6px 8px;font-size:13px;text-align:left}th{background:#eef6f6}' +
    '.tot{display:flex;justify-content:space-between;font-size:14px;padding:4px 0}.tot b{font-size:15px}.foot{margin-top:24px;color:#555;font-size:12px;text-align:center}' +
    '</style></head><body>' +
    '<h1>RARA — Fragrance / Fashions</h1>' +
    '<div class="sub">' + esc(closed ? 'Shift Closing Report (Daily Report)' : 'Shift Report') + ' — ' + esc(branch) + '</div>' +
    '<table><tr><th>Shift</th><td>#' + esc(shift.id) + ' — ' + esc(shift.userName || '') + '</td><th>Opened</th><td>' + esc(fmtDate(shift.openedAt)) + '</td></tr>' +
    (closed ? '<tr><th>Closed</th><td>' + esc(fmtDate(shift.closedAt)) + '</td><th>Status</th><td>Closed</td></tr>' : '<tr><th>Status</th><td>Open</td><th></th><td></td></tr>') + '</table>' +
    '<h2>Cash Hisab</h2>' +
    '<div class="tot"><span>Opening Cash</span><span>' + m(rep.opening) + '</span></div>' +
    '<div class="tot"><span>Cash Sales</span><span>' + m(rep.cashIn) + '</span></div>' +
    '<div class="tot"><span>Cash Refunds (Returns)</span><span>-' + m(rep.cashRefunds) + '</span></div>' +
    '<div class="tot"><span><b>Expected Cash</b></span><span><b>' + m(rep.expected) + '</b></span></div>' +
    (closed
      ? '<div class="tot"><span>Counted Cash</span><span>' + m(shift.closingCash) + '</span></div>' +
        '<div class="tot"><span><b>Farq (Counted − Expected)</b></span><span><b>' + m(diff) + (diff === 0 ? ' (Barabar)' : (diff > 0 ? ' (Zyada)' : ' (Kam)')) + '</b></span></div>'
      : '') +
    '<h2>Sales Summary</h2>' +
    '<div class="tot"><span>Total Bills</span><span>' + rep.bills + '</span></div>' +
    '<div class="tot"><span>Gross Sales</span><span>' + m(rep.gross) + '</span></div>' +
    '<div class="tot"><span>Returns</span><span>-' + m(rep.returnsRefund) + '</span></div>' +
    '<div class="tot"><span><b>Net Sales</b></span><span><b>' + m(rep.net) + '</b></span></div>' +
    '<div class="tot"><span>Payment Verified (non-cash)</span><span>' + rep.verified.length + ' sale(s)</span></div>' +
    '<div class="tot"><span>Payment Pending (non-cash)</span><span>' + rep.pending.length + ' sale(s)</span></div>' +
    '<h2>Payment Method ke hisaab se</h2><table><tr><th>Method</th><th style="text-align:right">Amount</th></tr>' + methodRows + '</table>' +
    '<h2>Returns</h2><table><tr><th>Bill</th><th>Items</th><th>Reason</th><th style="text-align:right">Refund</th></tr>' + returnRows + '</table>' +
    '<h2>Sales List</h2><table><tr><th>Bill</th><th>Time</th><th>Payment</th><th style="text-align:right">Total</th><th>Status</th></tr>' + saleRows + '</table>' +
    '<div class="foot">RARA POS — Shift #' + esc(shift.id) + ' — ' + esc(fmtDay(shift.openedAt)) + '</div>' +
    '</body></html>';
}

function shiftReportText(state, shift, rep) {
  const closed = String(shift.status || '') === 'closed';
  const diff = closed ? (Number(shift.difference) || 0) : null;
  const lines = [];
  lines.push('RARA — Shift ' + (closed ? 'Closing Report (Daily Report)' : 'Report') + ' #' + shift.id);
  lines.push('Branch: ' + (shift.branchName || '') + ' | ' + (shift.userName || ''));
  lines.push('Opened: ' + fmtDate(shift.openedAt) + (closed ? ' | Closed: ' + fmtDate(shift.closedAt) : ''));
  lines.push('------------------------------');
  lines.push('Opening Cash: Rs ' + (Number(rep.opening) || 0).toLocaleString('en-US'));
  lines.push('Cash Sales: Rs ' + (Number(rep.cashIn) || 0).toLocaleString('en-US'));
  lines.push('Cash Refunds: Rs ' + (Number(rep.cashRefunds) || 0).toLocaleString('en-US'));
  lines.push('Expected Cash: Rs ' + (Number(rep.expected) || 0).toLocaleString('en-US'));
  if (closed) lines.push('Counted Cash: Rs ' + (Number(shift.closingCash) || 0).toLocaleString('en-US') + ' | Farq: Rs ' + (Number(diff) || 0).toLocaleString('en-US') + (diff === 0 ? ' (Barabar)' : (diff > 0 ? ' (Zyada)' : ' (Kam)')));
  lines.push('------------------------------');
  lines.push('Total Bills: ' + rep.bills + ' | Net Sales: Rs ' + (Number(rep.net) || 0).toLocaleString('en-US'));
  lines.push('Returns: Rs ' + (Number(rep.returnsRefund) || 0).toLocaleString('en-US') + ' (' + rep.returns.length + ')');
  lines.push('Payment Verified: ' + rep.verified.length + ' | Payment Pending: ' + rep.pending.length);
  Object.keys(rep.byMethod).forEach(function (k) {
    lines.push(k + ': Rs ' + (Number(rep.byMethod[k]) || 0).toLocaleString('en-US'));
  });
  lines.push('------------------------------');
  lines.push('PDF file Downloads folder mein hai — is message ke saath attach kar ke bhejein.');
  return lines.join('\n');
}

function getIpc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }

async function makeShiftPdf(shift) {
  const st = S();
  const rep = computeShiftReport(st, shift);
  const html = shiftReportHtml(st, shift, rep);
  const datePart = String(fmtDay(shift.openedAt)).replace(/[^0-9]/g, '-');
  const fileName = 'RARA-Shift-Report-' + (shift.openedAt || '').slice(0, 10) + '-shift' + shift.id + '.pdf';
  const ipc = getIpc();
  if (ipc) {
    try {
      const res = await Promise.race([
        ipc.invoke('save-report-pdf', { html: html, fileName: fileName }),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'timeout' }), 30000))
      ]);
      if (res && res.ok) {
        notify('PDF ban gayi — Downloads folder mein: ' + fileName, 'success');
        return { ok: true, path: res.path, fileName: fileName };
      }
      notify('PDF nahi ban saki — ' + ((res && res.error) || 'dobara koshish karein'), 'error');
      return { ok: false };
    } catch (e) {
      notify('PDF nahi ban saki — dobara koshish karein', 'error');
      return { ok: false };
    }
  }
  // Fallback (no Electron IPC): report aik nayi window mein khol kar
  // print dialog se PDF save karein.
  try {
    const w = window.open('', '_blank');
    if (!w) { notify('Popup block hai — PDF nahi khul saki', 'error'); return { ok: false }; }
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(function () { try { w.print(); } catch (e) { /* ignore */ } }, 400);
    notify('Print dialog se PDF save karein (Save as PDF)', 'info');
    return { ok: true, path: '', fileName: fileName };
  } catch (e) {
    notify('PDF nahi ban saki', 'error');
    return { ok: false };
  }
}

async function shareShiftWhatsApp(shift) {
  const st = S();
  const rep = computeShiftReport(st, shift);
  const text = shiftReportText(st, shift, rep);
  const url = 'https://wa.me/' + waNumber() + '?text=' + encodeURIComponent(text);
  const ipc = getIpc();
  if (ipc) {
    try { await ipc.invoke('open-external', { url: url }); }
    catch (e) { window.open(url, '_blank'); }
  } else {
    window.open(url, '_blank');
  }
  notify('WhatsApp khul gayi — summary text tayyar hai; PDF file Downloads folder se attach kar ke bhejein', 'info');
}
window.App.makeShiftPdf = makeShiftPdf;
window.App.shareShiftWhatsApp = shareShiftWhatsApp;

/* ---------------- Payment verification (Owner only) ---------------- */
function verifyPayment(saleId) {
  if (!isOwner()) { notify('Payment sirf Owner verify kar sakta hai', 'error'); return { ok: false }; }
  const st = S();
  const sale = DB.saleById ? DB.saleById(saleId) : (st.sales || []).find((s) => String(s.id) === String(saleId));
  if (!sale) { notify('Sale nahi mili', 'error'); return { ok: false }; }
  if (String(sale.paymentStatus || '') === 'verified') { notify('Ye payment pehle se Verified hai', 'info'); return { ok: true }; }
  sale.paymentStatus = 'verified';
  sale.verifiedBy = window.App.user ? window.App.user.name : 'Owner';
  sale.verifiedAt = new Date().toISOString();
  save();
  notify('Payment Verified — Bill ' + saleBillNo(sale), 'success');
  return { ok: true };
}
window.App.verifyPayment = verifyPayment;

/* ---------------- Shift screen ---------------- */
function closeShift(shift, countedCash) {
  const st = S();
  const rep = computeShiftReport(st, shift);
  shift.closedAt = new Date().toISOString();
  shift.closingCash = Math.max(0, Number(countedCash) || 0);
  shift.expectedCash = rep.expected;
  shift.difference = shift.closingCash - rep.expected;
  shift.status = 'closed';
  save();
  return { ok: true, shift: shift, report: rep };
}

function shiftsVisible() {
  const st = S();
  const user = window.App.user;
  const all = (st.shifts || []).slice().sort((a, b) => String(b.openedAt || '').localeCompare(String(a.openedAt || '')));
  if (!user) return [];
  if (user.role === 'Owner') return all;
  if (user.role === 'Franchise') return all.filter((s) => String(s.branchId) === String(user.branchId));
  return all.filter((s) => String(s.userId) === String(user.id));
}

function reportBlock(container, shift) {
  const st = S();
  const rep = computeShiftReport(st, shift);
  const closed = String(shift.status || '') === 'closed';
  const diff = closed ? (Number(shift.difference) || 0) : null;
  const methodRows = Object.keys(rep.byMethod).map(function (k) {
    return '<tr><td>' + esc(k) + '</td><td>' + money(rep.byMethod[k]) + '</td></tr>';
  }).join('') || '<tr><td colspan="2">Koi sale nahi</td></tr>';
  const returnRows = rep.returns.map(function (r) {
    return '<tr><td>' + esc(r.billNo) + '</td><td>' + esc((r.items || []).map(function (i) { return (i.productName || i.name || 'Item') + ' x' + (Number(i.qty) || 0); }).join(', ')) + '</td><td>' + esc(r.reason || '—') + '</td><td>' + money(r.refund) + '</td></tr>';
  }).join('') || '<tr><td colspan="4">Koi return nahi</td></tr>';
  const box = el('<div class="card"><h3>' + (closed ? 'Shift Closing Report (Daily Report)' : 'Shift Report') + ' — Shift #' + esc(shift.id) + '</h3>' +
    '<p>' + esc(shift.branchName || '') + ' | ' + esc(shift.userName || '') + ' | Opened: ' + esc(fmtDate(shift.openedAt)) + (closed ? ' | Closed: ' + esc(fmtDate(shift.closedAt)) : '') + '</p>' +
    '<div class="stat-grid">' +
    '<div class="stat"><div class="stat-label">Total Bills</div><div class="stat-value">' + rep.bills + '</div></div>' +
    '<div class="stat"><div class="stat-label">Net Sales</div><div class="stat-value">' + money(rep.net) + '</div></div>' +
    '<div class="stat"><div class="stat-label">Returns</div><div class="stat-value">' + money(rep.returnsRefund) + '</div></div>' +
    '<div class="stat"><div class="stat-label">Payment Pending</div><div class="stat-value">' + rep.pending.length + '</div></div>' +
    '<div class="stat"><div class="stat-label">Expected Cash</div><div class="stat-value">' + money(rep.expected) + '</div></div>' +
    (closed ? '<div class="stat"><div class="stat-label">Counted Cash</div><div class="stat-value">' + money(shift.closingCash) + '</div></div>' +
      '<div class="stat"><div class="stat-label">Farq</div><div class="stat-value">' + money(diff) + '</div><div class="stat-sub">' + (diff === 0 ? 'Barabar' : (diff > 0 ? 'Zyada' : 'Kam')) + '</div></div>' : '') +
    '</div>' +
    '<div class="card"><h3>Payment Method ke hisaab se</h3><table class="tbl"><thead><tr><th>Method</th><th>Amount</th></tr></thead><tbody>' + methodRows + '</tbody></table></div>' +
    '<div class="card"><h3>Returns</h3><table class="tbl"><thead><tr><th>Bill</th><th>Items</th><th>Reason</th><th>Refund</th></tr></thead><tbody>' + returnRows + '</tbody></table></div>' +
    (isOwner()
      ? '<div class="btn-row"><button type="button" class="btn btn-primary" id="sh-pdf">PDF Report</button>' +
        '<button type="button" class="btn btn-whatsapp" id="sh-wa">WhatsApp par Bhejo</button></div>' +
        '<p style="font-size:12px;opacity:.75">PDF Downloads folder mein save hogi. WhatsApp par summary text khulega — PDF file khud chat mein attach karni hogi.</p>'
      : '<p class="muted">PDF Report aur WhatsApp share sirf Owner ke liye hai.</p>') +
    '</div>');
  container.appendChild(box);
  if (isOwner()) {
    const pdfBtn = box.querySelector('#sh-pdf');
    if (pdfBtn) pdfBtn.addEventListener('click', async () => { await makeShiftPdf(shift); });
    const waBtn = box.querySelector('#sh-wa');
    if (waBtn) waBtn.addEventListener('click', async () => { await shareShiftWhatsApp(shift); });
  }
  return box;
}

Screens.shift = function render(container) {
  container.innerHTML = '';
  const st = S();
  const user = window.App.user;
  const myOpen = openShift();
  const head = el('<div class="screen-head"><h1>Shift</h1></div>');
  container.appendChild(head);

  if (myOpen) {
    const rep = computeShiftReport(st, myOpen);
    const card = el('<div class="card"><h3>Shift Khuli Hai — #' + esc(myOpen.id) + '</h3>' +
      '<p>Branch: <b>' + esc(myOpen.branchName || '') + '</b> &nbsp; Opened: ' + esc(fmtDate(myOpen.openedAt)) + ' &nbsp; Opening Cash: <b>' + money(myOpen.openingCash) + '</b></p>' +
      '<p>Ab tak: ' + rep.bills + ' bill(s) — Net Sales <b>' + money(rep.net) + '</b> — Expected Cash <b>' + money(rep.expected) + '</b> — Payment Pending: <b>' + rep.pending.length + '</b></p>' +
      '<div class="form-row"><label>Counted Closing Cash (Rs) <input class="input" type="number" id="sh-counted" min="0" step="1" placeholder="Gina hua cash"></label></div>' +
      '<p id="sh-diff" class="muted"></p>' +
      '<div class="btn-row"><button type="button" class="btn btn-primary" id="sh-close">Close Shift</button>' +
      '<button type="button" class="btn" id="sh-report">Report Dekhein</button></div></div>');
    container.appendChild(card);
    const countedInput = card.querySelector('#sh-counted');
    const diffEl = card.querySelector('#sh-diff');
    const updateDiff = () => {
      const v = Number(countedInput.value);
      if (!countedInput.value || isNaN(v)) { diffEl.textContent = ''; return; }
      const d = v - rep.expected;
      diffEl.textContent = 'Farq: ' + money(d) + (d === 0 ? ' (Barabar)' : (d > 0 ? ' (Zyada)' : ' (Kam)')) + ' — Expected ' + money(rep.expected);
    };
    countedInput.addEventListener('input', updateDiff);
    card.querySelector('#sh-close').addEventListener('click', async () => {
      if (!countedInput.value || countedInput.value === '') { notify('Counted Closing Cash dalein', 'warning'); return; }
      const counted = Number(countedInput.value);
      if (isNaN(counted) || counted < 0) { notify('Counted cash 0 ya zyada hona chahiye', 'error'); return; }
      const ok = await window.App.confirmDialog('Shift Close Karein?', 'Shift close hogi aur closing report save ho jayegi. Counted cash: ' + money(counted) + ', Expected: ' + money(rep.expected) + '.');
      if (!ok) return;
      const res = closeShift(myOpen, counted);
      notify('Shift close ho gayi — Expected ' + money(res.report.expected) + ', Counted ' + money(counted) + ', Farq ' + money(res.shift.difference), res.shift.difference === 0 ? 'success' : 'info');
      Screens.shift(container);
      // Band shift ki report foran dikhayein — PDF/WhatsApp (Owner) wahi se milega.
      setTimeout(() => {
        const boxes = container.querySelectorAll('[data-shift-report]');
        if (boxes.length) boxes[boxes.length - 1].scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    });
    card.querySelector('#sh-report').addEventListener('click', () => {
      const old = container.querySelector('#sh-live-report');
      if (old) old.remove();
      const wrap = el('<div id="sh-live-report" data-shift-report="1"></div>');
      container.appendChild(wrap);
      reportBlock(wrap, myOpen);
      wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  } else {
    const card = el('<div class="card"><h3>Start Shift</h3>' +
      '<p>Subah shift shuru karein — din ki sales is shift se jur jayengi. Shaam ko Close Shift se cash ka hisaab milega.</p>' +
      '<div class="form-row"><label>Opening Cash / Float (Rs) <input class="input" type="number" id="sh-opening" min="0" step="1" value="0"></label></div>' +
      '<div class="btn-row"><button type="button" class="btn btn-primary" id="sh-start">Start Shift</button></div></div>');
    container.appendChild(card);
    card.querySelector('#sh-start').addEventListener('click', () => {
      const opening = Number(card.querySelector('#sh-opening').value) || 0;
      if (opening < 0) { notify('Opening cash 0 ya zyada hona chahiye', 'error'); return; }
      const res = startShift(opening);
      if (!res.ok) { notify(res.message, 'error'); return; }
      notify('Shift shuru ho gayi — Opening Cash ' + money(res.shift.openingCash), 'success');
      Screens.shift(container);
    });
  }

  // Shift History — Owner sab, Franchise apni branch, baaki apni shifts.
  const list = shiftsVisible();
  const hist = el('<div class="card" style="margin-top:12px"><h3>Shift History</h3>' +
    (list.length ? '<table class="tbl"><thead><tr><th>Shift</th><th>User</th><th>Branch</th><th>Opened</th><th>Closed</th><th>Opening</th><th>Expected</th><th>Counted</th><th>Farq</th><th>Status</th><th></th></tr></thead><tbody>' +
      list.map(function (sh) {
        const rep = computeShiftReport(st, sh);
        const closed = String(sh.status || '') === 'closed';
        const diff = closed ? (Number(sh.difference) || 0) : null;
        return '<tr><td><b>#' + esc(sh.id) + '</b></td><td>' + esc(sh.userName || '') + '</td><td>' + esc(sh.branchName || '') + '</td>' +
          '<td>' + esc(fmtDate(sh.openedAt)) + '</td><td>' + (closed ? esc(fmtDate(sh.closedAt)) : '—') + '</td>' +
          '<td>' + money(sh.openingCash) + '</td><td>' + money(closed ? sh.expectedCash : rep.expected) + '</td>' +
          '<td>' + (closed ? money(sh.closingCash) : '—') + '</td>' +
          '<td>' + (diff == null ? '—' : money(diff)) + '</td>' +
          '<td>' + (closed ? '<span class="badge badge-grey">Closed</span>' : '<span class="badge badge-green">Open</span>') + '</td>' +
          '<td><button type="button" class="btn btn-sm" data-report="' + esc(sh.id) + '">Report</button></td></tr>';
      }).join('') + '</tbody></table>' : '<p>Abhi tak koi shift nahi hai.</p>') + '</div>');
  container.appendChild(hist);
  hist.querySelectorAll('[data-report]').forEach(function (b) {
    b.addEventListener('click', () => {
      const sh = DB.shiftById ? DB.shiftById(b.getAttribute('data-report')) : (st.shifts || []).find((x) => String(x.id) === String(b.getAttribute('data-report')));
      if (!sh) return;
      const old = container.querySelector('#sh-hist-report');
      if (old) old.remove();
      const wrap = el('<div id="sh-hist-report" data-shift-report="1"></div>');
      container.appendChild(wrap);
      reportBlock(wrap, sh);
      wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
};

/* ---------------- Returns screen ---------------- */
// Bill number ya phone se sale dhoondhein (saari dates), phir return
// karein. Returns ki alag list bhi yahi hai.
function returnsVisible() {
  const st = S();
  const user = window.App.user;
  const all = [];
  (st.sales || []).forEach(function (s) {
    (DB.returnsOf ? DB.returnsOf(s) : (s.returns || [])).forEach(function (r) {
      all.push({ sale: s, ret: r });
    });
  });
  all.sort(function (a, b) { return String(b.ret.date || '').localeCompare(String(a.ret.date || '')); });
  if (!user) return [];
  if (user.role === 'Owner') return all;
  if (user.role === 'Franchise') return all.filter((x) => String(x.sale.branchId) === String(user.branchId));
  return all.filter((x) => String(x.sale.branchId) === String(window.App.currentBranchId()));
}

function returnWindowOk(sale) {
  const days = DB.returnWindowDays ? DB.returnWindowDays() : 7;
  const t = new Date(saleDate(sale)).getTime();
  if (!t) return { ok: true, days: days };
  const ageMs = Date.now() - t;
  if (ageMs > days * 24 * 60 * 60 * 1000) return { ok: false, days: days };
  return { ok: true, days: days };
}

function openReturnModal(container, sale, onDone) {
  const st = S();
  const win = returnWindowOk(sale);
  if (!win.ok) {
    notify('Return window khatam — ye sale ' + win.days + ' din se zyada purani hai', 'error');
    return;
  }
  const box = el('<div class="card" id="ret-modal" style="border:2px solid var(--accent)"><h3>Return — Bill ' + esc(saleBillNo(sale)) + '</h3>' +
    '<p>' + esc(sale.customerName || 'Walk-in Customer') + (sale.customerPhone ? ' — ' + esc(sale.customerPhone) : '') + ' | ' + esc(fmtDate(saleDate(sale))) + ' | Payment: ' + esc(sale.paymentMethod || 'Cash') + '</p></div>');
  const rows = el('<div></div>');
  const inputs = {};
  (sale.items || []).forEach((line) => {
    const already = DB.returnedQty ? DB.returnedQty(sale, line.productId) : 0;
    const maxQty = (Number(line.qty) || 0) - already;
    if (maxQty <= 0) return;
    const row = el('<div class="form-row"><div><label>' + esc(line.productName || line.name || 'Item') + ' (max ' + maxQty + ')</label>' +
      '<input class="input" type="number" min="0" max="' + maxQty + '" value="0"></div></div>');
    rows.appendChild(row);
    inputs[line.productId] = row.querySelector('input');
  });
  if (Object.keys(inputs).length === 0) {
    notify('Is bill ki tamam items pehle se return ho chuki hain', 'warning');
    return;
  }
  box.appendChild(rows);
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
    const result = window.App.processReturn(sale, items, sale.paymentMethod, reason);
    if (!result) { notify('Return process nahi ho saka', 'error'); return; }
    notify('Return kamyab — Refund ' + money(result.refund), 'success');
    box.remove();
    if (typeof onDone === 'function') onDone();
  });
  container.prepend(box);
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.App.openReturnModal = openReturnModal;

Screens.returns = function render(container) {
  container.innerHTML = '';
  const st = S();
  container.appendChild(el('<div class="screen-head"><h1>Returns</h1></div>'));
  const searchCard = el('<div class="card"><h3>Naya Return — Sale Dhoondhein</h3>' +
    '<div class="form-row"><label>Bill Number ya Phone <input class="input" id="rt-q" type="text" placeholder="Masalan: R-0005 ya 0336..."></label></div>' +
    '<div class="btn-row"><button type="button" class="btn btn-primary" id="rt-find">Sale Dhoondhein</button></div>' +
    '<div id="rt-found"></div></div>');
  container.appendChild(searchCard);
  const foundBox = searchCard.querySelector('#rt-found');
  searchCard.querySelector('#rt-find').addEventListener('click', () => {
    const q = searchCard.querySelector('#rt-q').value.trim();
    foundBox.innerHTML = '';
    if (!q) { notify('Bill number ya phone likhein', 'warning'); return; }
    const digits = q.replace(/\D/g, '');
    const matches = (st.sales || []).filter((s) => {
      // Branch scope: Owner sab, baaki apni branch.
      const user = window.App.user;
      if (user && user.role !== 'Owner' && user.role !== 'Franchise') {
        if (String(s.branchId) !== String(window.App.currentBranchId()) && s.branchId != null) return false;
      }
      if (user && user.role === 'Franchise' && String(s.branchId) !== String(user.branchId)) return false;
      if (String(saleBillNo(s)).toLowerCase() === q.toLowerCase()) return true;
      if (digits.length >= 3 && String(s.customerPhone || '').replace(/\D/g, '').includes(digits)) return true;
      if (String(s.customerName || '').toLowerCase().includes(q.toLowerCase()) && q.length >= 3) return true;
      return false;
    }).sort((a, b) => String(saleDate(b)).localeCompare(String(saleDate(a))));
    if (matches.length === 0) {
      foundBox.appendChild(el('<p class="muted">Koi sale nahi mili.</p>'));
      return;
    }
    matches.slice(0, 10).forEach((s) => {
      const row = el('<div class="card" style="margin-top:8px"><b>' + esc(saleBillNo(s)) + '</b> — ' + esc(fmtDate(saleDate(s))) + ' — ' + esc(s.customerName || 'Walk-in') + ' — Total ' + money(DB.netSaleTotal ? DB.netSaleTotal(s) : (Number(s.total) || 0)) + ' — ' + esc(s.status || '') +
        ' <button type="button" class="btn btn-sm" style="margin-left:8px">Return Karein</button></div>');
      row.querySelector('button').addEventListener('click', () => openReturnModal(container, s, () => Screens.returns(container)));
      foundBox.appendChild(row);
    });
  });

  const list = returnsVisible();
  const totalRefund = list.reduce((a, x) => a + (Number(x.ret.refund) || 0), 0);
  const listCard = el('<div class="card" style="margin-top:12px"><h3>Returns History</h3>' +
    '<p>Total Returns: <b>' + list.length + '</b> &nbsp;|&nbsp; Total Refund: <b>' + money(totalRefund) + '</b></p>' +
    (list.length ? '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Bill</th><th>Items</th><th>Reason</th><th>Refund Method</th><th>Refund</th><th>Processed By</th></tr></thead><tbody>' +
      list.map((x) => '<tr><td>' + esc(fmtDate(x.ret.date || '')) + '</td><td><b>' + esc(saleBillNo(x.sale)) + '</b></td><td>' +
        esc((x.ret.items || []).map((i) => (i.productName || i.name || 'Item') + ' x' + (Number(i.qty) || 0)).join(', ')) + '</td><td>' +
        esc(x.ret.reason || '—') + '</td><td>' + esc(x.ret.method || x.sale.paymentMethod || '') + '</td><td>' + money(x.ret.refund) + '</td><td>' + esc(x.ret.user || '') + '</td></tr>').join('') +
      '</tbody></table></div>' : '<p>Abhi tak koi return nahi hai.</p>') + '</div>');
  container.appendChild(listCard);
};

// Expose pure helpers for testing (node): computeShiftReport needs no DOM.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { computeShiftReport: computeShiftReport, shiftReportText: shiftReportText, shiftReportHtml: shiftReportHtml };
}
})();
