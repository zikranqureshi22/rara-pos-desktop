/* RARA POS — Daily Outlet Sales Report (added on v1.1.11 base)
   One day's outlet sales as a bill-style document: RARA logo header,
   product-wise qty + amount, returns, grand total, and stock summary
   (start of day / sold / remaining). PDF saved to Downloads via main
   process printToPDF; WhatsApp share opens wa.me to the Owner with a
   summary (the PDF file itself is attached manually in WhatsApp).
   No cost/profit is shown, so every role may open it; non-Owner roles
   are locked to their own branch. */
(function () {
  'use strict';
  var DB = null, LOGO = '';
  try { DB = require('./db.js'); } catch (e) { try { DB = require('./src/db.js'); } catch (e2) {} }
  try { LOGO = require('./receipt-logo.js'); } catch (e) { try { LOGO = require('./src/receipt-logo.js'); } catch (e2) {} }
  if (typeof window !== 'undefined') window.Screens = window.Screens || {};

  var OWNER_WHATSAPP = '923368347648'; // 0336 8347648

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return 'Rs ' + (Number(n) || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 }); }
  function isoDay(d) { var t = new Date(d); if (isNaN(t)) return ''; return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }
  function todayIso() { return isoDay(new Date()); }
  function itemQty(it) { return Number(it.qty != null ? it.qty : (it.quantity != null ? it.quantity : 1)) || 0; }
  function itemPrice(it) { return Number(it.unitPrice != null ? it.unitPrice : (it.price != null ? it.price : (it.salePrice != null ? it.salePrice : 0))) || 0; }
  function itemDiscount(it) { return Number(it.lineDiscount != null ? it.lineDiscount : (it.discount || 0)) || 0; }
  function itemAmount(it) { return it.lineTotal != null ? Number(it.lineTotal) || 0 : itemQty(it) * itemPrice(it) - itemDiscount(it); }
  function isCancelled(s) { var t = String(s.status || '').toLowerCase(); return t === 'cancelled' || t === 'canceled'; }

  /* Pure computation — also used by the node test harness.
     branchId: a branch id, or 'all' for every branch (Owner only in UI).
     Stock start/end are derived from the signed stockMovements log
     (every stock change in this app logs a movement: Sale, Return,
     Transfer In/Out, Purchase, Correction, Opening Stock...):
       endOfDay = currentStock - sum(movements after that day)
       startOfDay = endOfDay - sum(movements on that day)
     Exact as long as the movement log is complete. */
  function computeDailyReport(state, dateISO, branchId) {
    var st = state || {};
    var all = branchId == null || branchId === 'all';
    function branchOk(rec) { return all || rec.branchId == null || String(rec.branchId) === String(branchId); }
    var branch = all ? null : (st.branches || []).find(function (b) { return String(b.id) === String(branchId); });

    var sales = (st.sales || []).filter(function (s) {
      return !isCancelled(s) && branchOk(s) && isoDay(s.date || s.createdAt) === dateISO;
    });

    var products = {}; // key -> {id,name,qty,amount,returnedQty,refund}
    function row(id, name) {
      var k = id != null ? String(id) : String(name);
      if (!products[k]) products[k] = { id: id, name: name || 'Product', qty: 0, amount: 0, returnedQty: 0, refund: 0 };
      return products[k];
    }
    var billDiscount = 0, deliveryCharges = 0, bills = sales.length, deliveryRows = [], discountRows = [];
    sales.forEach(function (s) {
      var disc = (Number(s.discount) || 0) + (s.items || []).reduce(function (a, it) { return a + itemDiscount(it); }, 0);
      billDiscount += Number(s.discount) || 0;
      if (disc > 0) discountRows.push({ billNo: s.billNo || ('R-' + String(s.id == null ? '' : s.id).padStart(4, '0')), customer: s.customerName || '', phone: s.customerPhone || '', amount: disc });
      var dc = Number(s.deliveryCharges) || 0;
      deliveryCharges += dc;
      if (dc > 0) deliveryRows.push({ billNo: s.billNo || ('R-' + String(s.id == null ? '' : s.id).padStart(4, '0')), customer: s.customerName || '', phone: s.customerPhone || '', amount: dc });
      (s.items || []).forEach(function (it) {
        var r = row(it.productId, it.productName || it.name);
        r.qty += itemQty(it);
        r.amount += itemAmount(it);
      });
    });

    // Returns recorded ON that day (the sale itself may be older).
    var returnRows = [], refundTotal = 0, billReturnTotal = 0, puraniReturnTotal = 0, directReturnTotal = 0;
    (st.sales || []).forEach(function (s) {
      if (!branchOk(s)) return;
      (s.returns || []).forEach(function (ret) {
        if (isoDay(ret.date || s.date || s.createdAt) !== dateISO) return;
        var items = ret.items || [];
        var itemValue = items.reduce(function (a, it) { return a + (Number(it.amount) || 0); }, 0);
        var refund = Number(ret.refund) || 0;
        refundTotal += refund;
        // Aaj ke bill ka return alag, purani sale ka return alag —
        // CEO ko aaj ki asal sale kam na lage.
        var isPurani = isoDay(s.date || s.createdAt) !== dateISO;
        if (isPurani) puraniReturnTotal += refund; else billReturnTotal += refund;
        items.forEach(function (it) {
          var share = itemValue > 0 ? refund * ((Number(it.amount) || 0) / itemValue) : refund / (items.length || 1);
          var r = row(it.productId, it.productName || it.name);
          r.returnedQty += Number(it.qty) || 0;
          r.refund += share;
          returnRows.push({ name: it.productName || it.name || 'Product', qty: Number(it.qty) || 0, refund: share, billNo: s.billNo || ('#' + s.id), type: isPurani ? 'purani' : 'bill', productId: it.productId });
        });
      });
    });

    // Direct returns recorded that day (purani sale, bill zaroori nahi).
    (st.directReturns || []).forEach(function (ret) {
      if (!branchOk(ret) || isoDay(ret.date) !== dateISO) return;
      var refund = Number(ret.amount) || 0;
      refundTotal += refund;
      directReturnTotal += refund;
      puraniReturnTotal += refund; // direct return hamesha purani sale ka hai
      var r = row(ret.productId, ret.productName);
      r.returnedQty += Number(ret.qty) || 0;
      r.refund += refund;
      returnRows.push({ name: ret.productName || 'Product', qty: Number(ret.qty) || 0, refund: refund, billNo: 'Direct Return' + (ret.customerName ? ' — ' + ret.customerName : ''), type: 'direct', productId: ret.productId });
    });

    // Bill-wise sales (iPhone Bills section / thermal bill view).
    // Sirf bill ki maloomat — cost/profit/PIN kabhi nahi.
    var salesRows = sales.slice().sort(function (a, b) {
      return String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || ''));
    }).map(function (s) {
      var br = (st.branches || []).find(function (b) { return String(b.id) === String(s.branchId); });
      var lineDisc = (s.items || []).reduce(function (a, it) { return a + itemDiscount(it); }, 0);
      var items = (s.items || []).map(function (it) {
        return { name: it.productName || it.name || 'Product', qty: itemQty(it),
          price: itemPrice(it), discount: itemDiscount(it), amount: itemAmount(it) };
      });
      var subtotal = s.subtotal != null ? Number(s.subtotal) || 0
        : items.reduce(function (a, it) { return a + it.qty * it.price; }, 0);
      return {
        billNo: s.billNo || ('R-' + String(s.id == null ? '' : s.id).padStart(4, '0')),
        date: s.createdAt || s.date || '',
        customer: s.customerName || '', phone: s.customerPhone || '',
        cashier: s.cashier || '', items: items, subtotal: subtotal,
        discount: (Number(s.discount) || 0) + lineDisc,
        deliveryCharges: Number(s.deliveryCharges) || 0,
        total: Number(s.total) || 0, grandTotal: Number(s.total) || 0,
        paymentMethod: s.paymentMethod || 'Cash',
        paid: Number(s.paidAmount != null ? s.paidAmount : (s.paid || 0)) || 0,
        balance: Number(s.balanceDue != null ? s.balanceDue : (s.balance || 0)) || 0,
        branchId: s.branchId, branchName: s.branchName || (br ? br.name : ''),
        branchAddress: br ? (br.address || '') : '', status: s.status || ''
      };
    });

    var productRows = Object.keys(products).map(function (k) { return products[k]; })
      .filter(function (r) { return r.qty > 0 || r.returnedQty > 0; })
      .sort(function (a, b) { return b.amount - a.amount || String(a.name).localeCompare(String(b.name)); });
    var productTotal = productRows.reduce(function (a, r) { return a + r.amount; }, 0);
    var totalQty = productRows.reduce(function (a, r) { return a + r.qty; }, 0);
    var grossSale = productTotal - billDiscount + deliveryCharges; // aaj ke bills ka kul, return katne se pehle
    var grandTotal = grossSale - refundTotal; // Net Cash

    // Expenses us din ke (paisa kahan gaya): title/category/method/branch.
    // Category-wise grouping bhi, taake do jagah/category alag nazar aayein.
    var expenseRows = (st.expenses || []).filter(function (e) {
      return branchOk(e) && isoDay(e.date) === dateISO;
    }).map(function (e) {
      var br = (st.branches || []).find(function (b) { return String(b.id) === String(e.branchId); });
      return { title: e.title || 'Expense', category: e.category || 'Other', amount: Number(e.amount) || 0,
        method: e.method || e.paymentMethod || '', description: e.description || '',
        branchName: e.branchName || (br ? br.name : '') };
    }).sort(function (a, b) { return String(a.category).localeCompare(String(b.category)) || b.amount - a.amount; });
    var expensesTotal = expenseRows.reduce(function (a, e) { return a + e.amount; }, 0);
    var expenseByCategory = [];
    expenseRows.forEach(function (e) {
      var g = expenseByCategory.find(function (x) { return x.category === e.category; });
      if (!g) { g = { category: e.category, amount: 0, count: 0 }; expenseByCategory.push(g); }
      g.amount += e.amount; g.count++;
    });
    expenseByCategory.sort(function (a, b) { return b.amount - a.amount; });
    var netAfterExpenses = grandTotal - expensesTotal;

    // Stock summary for every product (start / sold-net / other movements / remaining).
    var movements = (st.stockMovements || []).filter(branchOk);
    var stockRows = (st.products || []).map(function (p) {
      var current = all
        ? (typeof p.stock === 'number' ? p.stock : (p.branchStocks || []).reduce(function (a, b) { return a + (Number(b.qty) || 0); }, 0))
        : ((p.branchStocks || []).find(function (b) { return String(b.branchId) === String(branchId); }) || {}).qty || 0;
      var onDay = 0, afterDay = 0;
      movements.forEach(function (m) {
        if (String(m.productId) !== String(p.id)) return;
        var d = isoDay(m.date);
        if (d === dateISO) onDay += Number(m.qty) || 0;
        else if (d > dateISO) afterDay += Number(m.qty) || 0;
      });
      var end = current - afterDay;
      var start = end - onDay;
      var soldRow = products[String(p.id)] || { qty: 0, returnedQty: 0 };
      var netSold = soldRow.qty - soldRow.returnedQty;
      // Everything else that moved stock that day (transfer/purchase/correction).
      var other = onDay + netSold;
      return { id: p.id, name: p.name, start: start, sold: soldRow.qty, returned: soldRow.returnedQty, other: other, remaining: end };
    }).filter(function (r) { return r.start !== 0 || r.sold !== 0 || r.returned !== 0 || r.other !== 0 || r.remaining !== 0; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });

    return {
      date: dateISO, branchId: all ? 'all' : branchId,
      branchName: all ? 'All Branches' : (branch ? branch.name : String(branchId)),
      branchAddress: branch ? (branch.address || '') : '',
      bills: bills, productRows: productRows, productTotal: productTotal, totalQty: totalQty,
      billDiscount: billDiscount, discountRows: discountRows, deliveryCharges: deliveryCharges, deliveryRows: deliveryRows,
      returnRows: returnRows, refundTotal: refundTotal, grandTotal: grandTotal,
      grossSale: grossSale, billReturnTotal: billReturnTotal,
      puraniReturnTotal: puraniReturnTotal, directReturnTotal: directReturnTotal,
      expenseRows: expenseRows, expensesTotal: expensesTotal,
      expenseByCategory: expenseByCategory, netAfterExpenses: netAfterExpenses,
      stockRows: stockRows, salesRows: salesRows
    };
  }

  function buildReportHtml(r, opts) { var ownerView = !!(opts && opts.owner);
    var prodRows = r.productRows.map(function (p, i) {
      return '<tr><td>' + (i + 1) + '</td><td>' + esc(p.name) + '</td><td class="n">' + p.qty + '</td><td class="n">' + esc(money(p.amount)) + '</td></tr>';
    }).join('') || '<tr><td colspan="4" class="c">Is din koi sale nahi hui.</td></tr>';
    var retSection = r.returnRows.length
      ? '<h2>Returns</h2><table><thead><tr><th>#</th><th>Product</th><th class="n">Qty</th><th class="n">Refund</th></tr></thead><tbody>' +
        r.returnRows.map(function (x, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(x.name) + ' <span class="muted">(' + esc(x.billNo) + ')</span></td><td class="n">' + x.qty + '</td><td class="n">-' + esc(money(x.refund)) + '</td></tr>'; }).join('') +
        '<tr class="tot"><td colspan="3">Total Refund</td><td class="n">-' + esc(money(r.refundTotal)) + '</td></tr></tbody></table>'
      : '';
    var stockRows = r.stockRows.map(function (s, i) {
      return '<tr><td>' + (i + 1) + '</td><td>' + esc(s.name) + '</td><td class="n">' + s.start + '</td><td class="n">' + s.sold + '</td><td class="n">' + s.returned + '</td><td class="n">' + (s.other > 0 ? '+' : '') + s.other + '</td><td class="n"><b>' + s.remaining + '</b></td></tr>';
    }).join('') || '<tr><td colspan="7" class="c">Stock record nahi hai.</td></tr>';
    var deliverySection = !ownerView ? '' : '<h2>Delivery Charges</h2><table><thead><tr><th>#</th><th>Bill No</th><th>Customer</th><th class="n">Delivery Charges</th></tr></thead><tbody>' +
      ((r.deliveryRows || []).map(function (x, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(x.billNo) + '</td><td>' + esc(x.customer || '-') + (x.phone ? ' <span class="muted">(' + esc(x.phone) + ')</span>' : '') + '</td><td class="n">' + esc(money(x.amount)) + '</td></tr>'; }).join('') || '<tr><td colspan="4" class="c">Is din delivery charges nahi liye gaye.</td></tr>') +
      '<tr class="tot"><td colspan="3">Total Delivery Charges</td><td class="n">' + esc(money(r.deliveryCharges)) + '</td></tr></tbody></table>';
    var expenseSection = !ownerView ? '' : '<h2>Expenses (Paisa Kahan Gaya)</h2>' +
      ((r.expenseByCategory || []).length ? '<p class="muted">Category-wise: ' + r.expenseByCategory.map(function (g) { return esc(g.category) + ': <b>' + esc(money(g.amount)) + '</b>'; }).join(' &nbsp;|&nbsp; ') + '</p>' : '') +
      '<table><thead><tr><th>#</th><th>Title</th><th>Category</th><th>Method</th><th class="n">Amount</th></tr></thead><tbody>' +
      ((r.expenseRows || []).map(function (x, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(x.title) + (x.description ? ' <span class="muted">(' + esc(x.description) + ')</span>' : '') + (x.branchName ? ' <span class="muted">— ' + esc(x.branchName) + '</span>' : '') + '</td><td>' + esc(x.category) + '</td><td>' + esc(x.method || '-') + '</td><td class="n">-' + esc(money(x.amount)) + '</td></tr>'; }).join('') || '<tr><td colspan="5" class="c">Is din koi expense nahi hua.</td></tr>') +
      '<tr class="tot"><td colspan="4">Total Expenses</td><td class="n">-' + esc(money(r.expensesTotal || 0)) + '</td></tr></tbody></table>';
    var niceDate = new Date(r.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>RARA Daily Sales Report ' + esc(r.date) + '</title><style>' +
      'body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:32px} .head{text-align:center;border-bottom:3px double #111;padding-bottom:12px}' +
      '.head img{max-height:64px} .brand{font-size:30px;letter-spacing:6px;font-weight:700} .sub{font-size:13px;letter-spacing:2px}' +
      'h1{font-size:19px;text-align:center;margin:16px 0 4px} .meta{text-align:center;color:#444;font-size:13px;margin-bottom:14px}' +
      'h2{font-size:15px;margin:20px 0 6px} table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;border:1px solid #bbb;border-radius:16px;overflow:hidden} .grand{border-radius:16px}' +
      'th,td{border:1px solid #bbb;padding:6px 8px;text-align:left} th{background:#111;color:#fff} .n{text-align:right} .c{text-align:center;color:#555}' +
      '.tot td{font-weight:700;background:#eee} .grand{margin-top:18px;border:2px solid #111;padding:12px;text-align:right;font-size:17px}' +
      '.muted{color:#666;font-size:11px} .foot{margin-top:22px;text-align:center;color:#666;font-size:11px}' +
      '@media print{body{margin:12px}}</style></head><body>' +
      '<div class="head">' + (LOGO ? '<img src="' + LOGO + '" alt="RARA">' : '<div class="brand">RARA</div>') +
      '<div class="sub">Fragrance / Fashions</div>' +
      (r.branchAddress ? '<div class="muted">' + esc(r.branchAddress) + '</div>' : '') + '</div>' +
      '<h1>Daily Outlet Sales Report</h1><div class="meta">' + esc(r.branchName) + ' &nbsp;|&nbsp; ' + esc(niceDate) + ' &nbsp;|&nbsp; ' + r.bills + ' bill(s)</div>' +
      '<h2>Product-wise Sale</h2><table><thead><tr><th>#</th><th>Product</th><th class="n">Qty Sold</th><th class="n">Amount</th></tr></thead><tbody>' + prodRows +
      '<tr class="tot"><td colspan="2">Total</td><td class="n">' + r.totalQty + '</td><td class="n">' + esc(money(r.productTotal)) + '</td></tr></tbody></table>' +
      retSection + deliverySection + expenseSection +
      '<div class="grand">' +
      (ownerView && r.billDiscount ? 'Bill Discount: -' + esc(money(r.billDiscount)) + '<br>' : '') +
      (ownerView && r.deliveryCharges ? 'Delivery Charges: +' + esc(money(r.deliveryCharges)) + '<br>' : '') +
      '<b>Aaj ki Sale: ' + esc(money(r.grossSale != null ? r.grossSale : r.grandTotal + r.refundTotal)) + '</b><br>' +
      (r.billReturnTotal ? 'Aaj ke bill return: -' + esc(money(r.billReturnTotal)) + '<br>' : '') +
      (r.puraniReturnTotal ? 'Purani sale return: -' + esc(money(r.puraniReturnTotal)) + '<br>' : '') +
      '<b>Net Cash: ' + esc(money(r.grandTotal)) + '</b>' +
      (ownerView ? '<br>Expenses: -' + esc(money(r.expensesTotal || 0)) + '<br><b>Net (Expenses ke baad): ' + esc(money(r.netAfterExpenses != null ? r.netAfterExpenses : r.grandTotal)) + '</b>' : '') + '</div>' +
      '<h2>Stock Summary</h2><table><thead><tr><th>#</th><th>Product</th><th class="n">Din Start Qty</th><th class="n">Sold</th><th class="n">Returned</th><th class="n">Stock In/Out</th><th class="n">Baqi Qty</th></tr></thead><tbody>' + stockRows + '</tbody></table>' +
      '<p class="muted">Din Start Qty aur Baqi Qty stock movement record se nikali gayi hain (Start − Sold + Returned + Stock In/Out = Baqi).</p>' +
      '<div class="foot">RARA — Fragrance / Fashions &nbsp;|&nbsp; WhatsApp: 0336 8347648 &nbsp;|&nbsp; Report bani: ' + esc(new Date().toLocaleString('en-GB')) + '</div>' +
      '</body></html>';
  }

  function summaryText(r, opts) { var ownerView = !!(opts && opts.owner);
    var lines = ['RARA Daily Sales Report', r.branchName + ' — ' + r.date, 'Bills: ' + r.bills];
    r.productRows.forEach(function (p, i) { lines.push((i + 1) + '. ' + p.name + ' — ' + p.qty + ' pcs — ' + money(p.amount)); });
    if (ownerView) lines.push('Delivery Charges Total: ' + money(r.deliveryCharges));
    (ownerView ? (r.deliveryRows || []) : []).forEach(function (x) { lines.push('  ' + x.billNo + (x.customer ? ' (' + x.customer + ')' : '') + ' — ' + money(x.amount)); });
    if (ownerView && r.billDiscount) lines.push('Discount Total: -' + money(r.billDiscount));
    lines.push('Aaj ki Sale: ' + money(r.grossSale != null ? r.grossSale : r.grandTotal + r.refundTotal));
    if (r.billReturnTotal) lines.push('Aaj ke bill return: -' + money(r.billReturnTotal));
    if (r.puraniReturnTotal) lines.push('Purani sale return: -' + money(r.puraniReturnTotal));
    (r.returnRows || []).forEach(function (x) { lines.push('  Return: ' + x.name + ' x' + x.qty + ' — -' + money(x.refund) + ' (' + x.billNo + ')'); });
    lines.push('Net Cash: ' + money(r.grandTotal));
    if (ownerView) {
      lines.push('Expenses Total: -' + money(r.expensesTotal || 0));
      (r.expenseRows || []).forEach(function (x) { lines.push('  ' + x.title + ' (' + x.category + (x.method ? ', ' + x.method : '') + ') — -' + money(x.amount)); });
      lines.push('Net (Expenses ke baad): ' + money(r.netAfterExpenses != null ? r.netAfterExpenses : r.grandTotal));
    }
    lines.push('(PDF file Downloads mein save hai, yahan attach kar dein)');
    return lines.join('\n');
  }

  /* Thermal (XP-D1, 72mm) bill-style Daily Report — same r-* classes and
     measured-height print path as the sales bill (pos.js printReceiptHtml). */
  function buildThermalHtml(r, opts) { var ownerView = !!(opts && opts.owner);
    function line(label, val, bold) { return '<tr><td' + (bold ? ' class="r-bold"' : '') + '>' + label + '</td><td class="r-right' + (bold ? ' r-bold' : '') + '">' + val + '</td></tr>'; }
    var niceDate = new Date(r.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    var prod = r.productRows.map(function (p, i) {
      return '<tr><td>' + (i + 1) + '. ' + esc(p.name) + '<br><small>Qty: ' + p.qty + '</small></td><td class="r-right">' + esc(money(p.amount)) + '</td></tr>';
    }).join('') || '<tr><td colspan="2" class="r-center">Is din koi sale nahi hui.</td></tr>';
    var rets = r.returnRows.length
      ? '<div class="r-line"></div><div class="r-bold">Returns</div><table>' +
        r.returnRows.map(function (x) { return '<tr><td>' + esc(x.name) + ' x' + x.qty + '<br><small>' + esc(x.billNo) + '</small></td><td class="r-right">-' + esc(money(x.refund)) + '</td></tr>'; }).join('') +
        line('Total Refund', '-' + esc(money(r.refundTotal)), true) + '</table>'
      : '';
    var exps = !ownerView ? '' : '<div class="r-line"></div><div class="r-bold">Expenses (Paisa Kahan Gaya)</div>' +
      ((r.expenseByCategory || []).length ? '<div><small>Category-wise: ' + r.expenseByCategory.map(function (g) { return esc(g.category) + ': ' + esc(money(g.amount)); }).join(' | ') + '</small></div>' : '') +
      '<table>' + ((r.expenseRows || []).map(function (x) { return '<tr><td>' + esc(x.title) + '<br><small>' + esc(x.category) + (x.method ? ' — ' + esc(x.method) : '') + '</small></td><td class="r-right">-' + esc(money(x.amount)) + '</td></tr>'; }).join('') || '<tr><td colspan="2" class="r-center">Is din koi expense nahi hua.</td></tr>') +
      line('Total Expenses', '-' + esc(money(r.expensesTotal || 0)), true) + '</table>';
    return (LOGO ? '<div class="r-center"><img class="r-logo" src="' + LOGO + '" alt="RARA"></div>' : '<div class="r-center r-bold">RARA</div>') +
      '<div class="r-center">Fragrance / Fashions</div>' +
      (r.branchAddress ? '<div class="r-center">' + esc(r.branchAddress) + '</div>' : '') +
      '<div class="r-line"></div>' +
      '<div class="r-center r-bold">DAILY SALES REPORT</div>' +
      '<div>Branch: ' + esc(r.branchName) + '</div>' +
      '<div>Date: ' + esc(niceDate) + '</div>' +
      '<div>Bills: ' + r.bills + '</div>' +
      '<div class="r-line"></div><table>' + prod +
      line('Total Qty', String(r.totalQty), true) +
      line('Product Total', esc(money(r.productTotal)), true) + '</table>' +
      rets + exps +
      '<div class="r-line"></div><table>' +
      (ownerView && r.billDiscount ? line('Discount', '-' + esc(money(r.billDiscount))) : '') +
      (ownerView && r.deliveryCharges ? line('Delivery Charges', '+' + esc(money(r.deliveryCharges))) : '') +
      line('AAJ KI SALE', esc(money(r.grossSale != null ? r.grossSale : r.grandTotal + r.refundTotal)), true) +
      (r.billReturnTotal ? line('Aaj ke bill return', '-' + esc(money(r.billReturnTotal))) : '') +
      (r.puraniReturnTotal ? line('Purani sale return', '-' + esc(money(r.puraniReturnTotal))) : '') +
      line('NET CASH', esc(money(r.grandTotal)), true) +
      (ownerView ? line('Expenses', '-' + esc(money(r.expensesTotal || 0))) +
        line('NET (Expenses ke baad)', esc(money(r.netAfterExpenses != null ? r.netAfterExpenses : r.grandTotal)), true) : '') +
      '</table><div class="r-line"></div>' +
      '<div class="r-center">RARA — Fragrance / Fashions</div>' +
      '<div class="r-center">WhatsApp: 0336 8347648</div>';
  }

  function render(containerEl) {
    var st = DB.state;
    var user = (window.App && App.user) || {};
    var isOwner = user.role === 'Owner';
    var dateVal = containerEl._drDate || todayIso();
    var branchVal = isOwner ? (containerEl._drBranch || String(App.currentBranchId())) : String(user.branchId != null ? user.branchId : App.currentBranchId());

    containerEl.innerHTML = '<h2>Daily Sales Report</h2>' +
      '<div class="card"><div class="form-row">' +
      '<label>Date (ek click mein calendar khulega) <input type="date" id="dr-date" value="' + esc(dateVal) + '" style="font-size:18px;padding:10px;cursor:pointer;min-width:210px"></label>' +
      (isOwner
        ? '<label>Branch <select id="dr-branch"><option value="all">All Branches</option>' + (st.branches || []).map(function (b) { return '<option value="' + esc(b.id) + '"' + (String(b.id) === String(branchVal) ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('') + '</select></label>'
        : '<label>Branch <input type="text" disabled value="' + esc(((st.branches || []).find(function (b) { return String(b.id) === String(branchVal); }) || {}).name || branchVal) + '"></label>') +
      '</div><div class="btn-row">' +
      '<button class="btn btn-primary" id="dr-run">Report Banayein</button>' +
      '<button class="btn" id="dr-pdf">PDF File Save Karein (Downloads)</button>' +
      '<button class="btn btn-whatsapp" id="dr-wa">WhatsApp par Bhejein (Owner)</button>' +
      '<button class="btn" id="dr-print">Print</button>' +
      '<button class="btn" id="dr-thermal">Thermal Print (XP-D1 Bill)</button></div>' +
      '<p class="muted">WhatsApp par summary text jayega; PDF file pehle save karke WhatsApp mein khud attach karni hogi.</p></div>' +
      '<div id="dr-delivery"></div><div id="dr-result"></div>';

    function current() {
      var d = containerEl.querySelector('#dr-date').value || todayIso();
      var b = isOwner ? containerEl.querySelector('#dr-branch').value : branchVal;
      containerEl._drDate = d; containerEl._drBranch = b;
      return computeDailyReport(DB.state, d, b);
    }
    function draw() {
      var r = current();
      containerEl._drLast = r;
      var open = !!containerEl._drDeliveryOpen;
      containerEl.querySelector('#dr-delivery').innerHTML = !isOwner ? '' :
        '<div class="card"><button class="btn" id="dr-delivery-toggle" style="width:100%;text-align:left;font-size:16px;padding:14px">Delivery Charges — Total: <b>' + esc(money(r.deliveryCharges)) + '</b> &nbsp; ' + (open ? '▲ bill-wise chhupayein' : '▼ bill-wise dekhein (click karein)') + '</button>' +
        (open ? '<table style="width:100%;margin-top:10px"><thead><tr><th>#</th><th>Bill No</th><th>Customer</th><th style="text-align:right">Delivery Charges</th></tr></thead><tbody>' +
          ((r.deliveryRows || []).map(function (x, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(x.billNo) + '</td><td>' + esc(x.customer || '-') + (x.phone ? ' (' + esc(x.phone) + ')' : '') + '</td><td style="text-align:right">' + esc(money(x.amount)) + '</td></tr>'; }).join('') || '<tr><td colspan="4">Is din delivery charges nahi liye gaye.</td></tr>') +
          '<tr><td colspan="3"><b>Total</b></td><td style="text-align:right"><b>' + esc(money(r.deliveryCharges)) + '</b></td></tr></tbody></table>' : '') + '</div>';
      var _dt=containerEl.querySelector('#dr-delivery-toggle'); if(_dt)_dt.addEventListener('click', function () { containerEl._drDeliveryOpen = !containerEl._drDeliveryOpen; draw(); });
      var frame = '<iframe id="dr-frame" style="width:100%;height:720px;border:1px solid #888;background:#fff;border-radius:8px"></iframe>';
      containerEl.querySelector('#dr-result').innerHTML = frame;
      var doc = containerEl.querySelector('#dr-frame').contentWindow.document;
      doc.open(); doc.write(buildReportHtml(r, { owner: isOwner })); doc.close();
    }
    draw();
    var dateInput = containerEl.querySelector('#dr-date');
    dateInput.addEventListener('click', function () { try { if (dateInput.showPicker) dateInput.showPicker(); } catch (e) {} });
    dateInput.addEventListener('change', draw);
    var branchSel = containerEl.querySelector('#dr-branch');
    if (branchSel) branchSel.addEventListener('change', draw);
    containerEl.querySelector('#dr-run').addEventListener('click', draw);
    containerEl.querySelector('#dr-print').addEventListener('click', function () {
      draw();
      var w = containerEl.querySelector('#dr-frame').contentWindow;
      w.focus(); w.print();
    });
    containerEl.querySelector('#dr-thermal').addEventListener('click', function () {
      var r = current();
      var html = buildThermalHtml(r, { owner: isOwner });
      if (window.App && App.printReceiptHtml) App.printReceiptHtml(html);
      else { var w = window.open('', '_blank'); if (w) { w.document.write('<div style="width:72mm;font-family:Arial">' + html + '</div>'); w.document.close(); w.focus(); w.print(); } }
    });
    containerEl.querySelector('#dr-wa').addEventListener('click', function () {
      var r = current();
      var url = 'https://wa.me/' + OWNER_WHATSAPP + '?text=' + encodeURIComponent(summaryText(r, { owner: isOwner }));
      try { require('electron').shell.openExternal(url); } catch (e) { window.open(url, '_blank'); }
    });
    containerEl.querySelector('#dr-pdf').addEventListener('click', function () {
      var r = current();
      var html = buildReportHtml(r, { owner: isOwner });
      var fileName = 'RARA-Daily-Report-' + r.date + '-' + String(r.branchName).replace(/[^A-Za-z0-9]+/g, '-') + '.pdf';
      var done = function (msg, type) { try { App.notify(msg, type || 'success'); } catch (e) { alert(msg); } };
      try {
        var ipc = require('electron').ipcRenderer;
        ipc.invoke('save-report-pdf', { html: html, fileName: fileName }).then(function (res) {
          if (res && res.ok) done('PDF save ho gayi: Downloads/' + fileName);
          else done('PDF nahi ban saki — Print button se PDF bana lein.', 'error');
        }).catch(function () { done('PDF nahi ban saki — Print button se PDF bana lein.', 'error'); });
      } catch (e) {
        // Non-Electron fallback: download the same document as HTML.
        var blob = new Blob([html], { type: 'text/html' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fileName.replace(/\.pdf$/, '.html');
        document.body.appendChild(a); a.click(); a.remove();
        done('Report file download ho gayi (HTML).');
      }
    });
  }

  if (typeof window !== 'undefined' && window.Screens) window.Screens['daily-report'] = render;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { computeDailyReport: computeDailyReport, buildReportHtml: buildReportHtml, buildThermalHtml: buildThermalHtml, summaryText: summaryText };
  }
})();
