/* RARA POS — Live Report sync (CEO iPhone app).
   Har save ke baad (20s check) report snapshot private GitHub repo
   (rara-live-report) mein bhejta hai. Token sirf main process mein
   <userData>/live-sync-token.json mein rehta hai — data file, bill,
   PDF ya chat mein kabhi nahi. Snapshot mein sirf report totals/rows
   hain. CEO cost/profit bhi jata hai kyunke ye CEO ka apna setup hai
   aur data sirf private repo + CEO token se khulta hai; PIN kabhi nahi.
   Internet na ho to chup chaap
   ruk jata hai, agli dafa dobara bhej deta hai. */
(function () {
  'use strict';
  let DB, DR;
  try { DB = require('./db.js'); } catch (e) { try { DB = require('./src/db.js'); } catch (e2) { DB = null; } }
  try { DR = require('./daily-report.js'); } catch (e) { try { DR = require('./src/daily-report.js'); } catch (e2) { DR = null; } }

  function isoDay(d) { var t = new Date(d); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }

  // CEO cost/profit — laptop Owner Dashboard wala hi logic:
  // cost = product ki CURRENT purchasePrice (DB.ownerUnitCost),
  // returns net qty par katte hain, aur total profit =
  // net sale (discount/delivery/returns ke baad) - total cost
  // (DB.productWise ka netProfit). PIN kabhi snapshot mein nahi.
  function ceoProfit(st, date, branchId, r) {
    var all = branchId == null || branchId === 'all';
    function branchOk(rec) { return all || rec.branchId == null || String(rec.branchId) === String(branchId); }
    function isCancelled(sale) {
      if (DB && DB.isCancelledSale) return DB.isCancelledSale(sale);
      var t = String(sale.status || '').toLowerCase();
      return t === 'cancelled' || t === 'canceled' || !!sale.isCancelled;
    }
    var sales = (st.sales || []).filter(function (sale) {
      return !isCancelled(sale) && branchOk(sale) && isoDay(sale.date || sale.createdAt) === date;
    });
    var prodById = {};
    (st.products || []).forEach(function (prod) { prodById[String(prod.id)] = prod; });
    function unitCost(it) {
      var prod = it.productId != null ? prodById[String(it.productId)] : null;
      if (DB && DB.ownerUnitCost) return DB.ownerUnitCost(it, prod);
      if (prod) return Number(prod.purchasePrice) || 0;
      return Number(it.cost != null ? it.cost : (it.purchasePrice || 0)) || 0;
    }
    function returnedQty(sale, pid) {
      if (DB && DB.returnedQty) return DB.returnedQty(sale, pid);
      var q = 0;
      (sale.returns || []).forEach(function (ret) {
        (ret.items || []).forEach(function (it) {
          if (String(it.productId) === String(pid)) q += Number(it.qty) || 0;
        });
      });
      return q;
    }
    function itemQty(it) { return Number(it.qty != null ? it.qty : (it.quantity != null ? it.quantity : 1)) || 0; }

    var pw = (DB && DB.productWise)
      ? DB.productWise(sales, st.products || [], 'owner')
      : { rows: [], totals: { cost: 0 }, netProfit: 0, costZero: false };
    var pwByKey = {};
    (pw.rows || []).forEach(function (row) {
      pwByKey[row.productId != null ? String(row.productId) : String(row.name)] = row;
    });
    (r.productRows || []).forEach(function (row) {
      var key = row.id != null ? String(row.id) : String(row.name);
      var pwr = pwByKey[key];
      if (pwr) {
        row.unitCost = pwr.unitCost; row.cost = pwr.cost;
        row.profit = pwr.profit; row.costZero = !!pwr.costZero;
      } else {
        // Sirf direct return wala product (aaj sale nahi): stock wapas
        // aaya, is liye cost negative aur profit = -refund + cost wapas.
        var prod = row.id != null ? prodById[String(row.id)] : null;
        var uc = prod ? (Number(prod.purchasePrice) || 0) : 0;
        row.unitCost = uc;
        row.cost = -(Number(row.returnedQty) || 0) * uc;
        row.profit = ((Number(row.amount) || 0) - (Number(row.refund) || 0)) - row.cost;
        row.costZero = !uc && (Number(row.returnedQty) || 0) > 0;
      }
    });

    // Bill-wise cost/profit: salesRows wali hi tarteeb (date sort) —
    // daily-report.js salesRows bhi isi sort se banata hai.
    // salesRows daily-report.js ke filter se bante hain (sirf status
    // cancelled bahar), is liye bill matching ke liye wohi list lo —
    // warna isCancelled flag wali sale se tarteeb bigad jayegi.
    var billSales = (st.sales || []).filter(function (sale) {
      var t = String(sale.status || '').toLowerCase();
      return t !== 'cancelled' && t !== 'canceled' && branchOk(sale) &&
        isoDay(sale.date || sale.createdAt) === date;
    });
    var sorted = billSales.slice().sort(function (a, b) {
      return String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || ''));
    });
    (r.salesRows || []).forEach(function (bill, i) {
      var sale = sorted[i];
      if (!sale) { bill.cost = 0; bill.profit = 0; return; }
      var cost = 0;
      (sale.items || []).forEach(function (it) {
        var netQ = itemQty(it) - returnedQty(sale, it.productId);
        cost += netQ * unitCost(it);
      });
      var refund = (DB && DB.returnsRefund) ? DB.returnsRefund(sale)
        : (sale.returns || []).reduce(function (a, ret) { return a + (Number(ret.refund) || 0); }, 0);
      var netTotal = Math.max(0, (Number(sale.total) || 0) - refund);
      bill.cost = cost;
      bill.profit = netTotal - cost;
    });

    // Purani sale ke returns jo is din record hue (direct return +
    // purane bill ka return): refund profit se minus, wapas aaye
    // stock ki cost credit. Pehle ye kata hi nahi tha, profit zyada
    // dikhta tha. Aaj ke bill ka return pw mein pehle se kata hai.
    var puraniRefund = 0, puraniCostCredit = 0, puraniByProduct = {};
    function addPurani(pid, qty, refund) {
      puraniRefund += refund;
      var prod = pid != null ? prodById[String(pid)] : null;
      var credit = qty * (prod ? (Number(prod.purchasePrice) || 0) : 0);
      puraniCostCredit += credit;
      var k = pid != null ? String(pid) : '';
      if (!puraniByProduct[k]) puraniByProduct[k] = { refund: 0, credit: 0 };
      puraniByProduct[k].refund += refund; puraniByProduct[k].credit += credit;
    }
    (st.directReturns || []).forEach(function (ret) {
      if (!branchOk(ret) || isoDay(ret.date) !== date) return;
      addPurani(ret.productId, Number(ret.qty) || 0, Number(ret.amount) || 0);
    });
    (st.sales || []).forEach(function (sale) {
      if (!branchOk(sale) || isoDay(sale.date || sale.createdAt) === date) return;
      (sale.returns || []).forEach(function (ret) {
        if (isoDay(ret.date || sale.date || sale.createdAt) !== date) return;
        var items = ret.items || [];
        var itemValue = items.reduce(function (a, it) { return a + (Number(it.amount) || 0); }, 0);
        var refund = Number(ret.refund) || 0;
        if (!items.length) { addPurani(null, 0, refund); return; }
        items.forEach(function (it) {
          var share = itemValue > 0 ? refund * ((Number(it.amount) || 0) / itemValue) : refund / items.length;
          addPurani(it.productId, Number(it.qty) || 0, share);
        });
      });
    });
    // Product rows par bhi wahi adjustment (jo product aaj bika bhi
    // tha, us ka row pw se aaya tha aur purana return us mein nahi tha)
    (r.productRows || []).forEach(function (row) {
      var adj = row.id != null ? puraniByProduct[String(row.id)] : null;
      if (!adj || !pwByKey[String(row.id)]) return;
      row.cost = (Number(row.cost) || 0) - adj.credit;
      row.profit = (Number(row.profit) || 0) - adj.refund + adj.credit;
    });
    r.totalCost = (pw.totals ? (Number(pw.totals.cost) || 0) : 0) - puraniCostCredit;
    // Profit = Net Cash - Net Cost, taake dashboard ki teeno lines
    // (sale, return, net) profit se milti hon.
    r.totalProfit = (Number(r.grandTotal) || 0) - r.totalCost;
    r.costZero = !!pw.costZero;
    return r;
  }

  // Mukammal data: sab se purani sale (ya direct return/expense) ki
  // tareekh se aaj tak har date ki report — CEO purani tareekh select
  // karke us din ki sale/bills/profit dekh sake. Koi date miss nahi.
  function earliestDate(st) {
    var min = null;
    function consider(v) {
      var d = isoDay(v);
      if (d && (!min || d < min)) min = d;
    }
    (st.sales || []).forEach(function (sale) { consider(sale.date || sale.createdAt); });
    (st.directReturns || []).forEach(function (ret) { consider(ret.date); });
    (st.expenses || []).forEach(function (e) { consider(e.date); });
    return min;
  }

  function buildSnapshot(state, days) {
    var st = state || {};
    var today = isoDay(new Date());
    var earliest = earliestDate(st);
    var span = 1;
    if (earliest && earliest <= today) {
      span = Math.round((new Date(today + 'T00:00:00') - new Date(earliest + 'T00:00:00')) / 86400000) + 1;
    }
    // days param sirf kam-az-kam hai; asal span purani tareekh se banta hai.
    var n = Math.max(days || 1, span);
    var branches = [{ id: 'all', name: 'All Branches' }].concat((st.branches || []).map(function (b) { return { id: b.id, name: b.name }; }));
    var reports = [];
    for (var i = 0; i < n; i++) {
      var d = new Date(); d.setDate(d.getDate() - i);
      var date = isoDay(d);
      branches.forEach(function (b) {
        var r = ceoProfit(st, date, b.id, DR.computeDailyReport(st, date, b.id));
        reports.push({
          date: r.date, branchId: r.branchId, branchName: r.branchName, bills: r.bills,
          productRows: r.productRows, productTotal: r.productTotal, totalQty: r.totalQty,
          billDiscount: r.billDiscount, discountRows: r.discountRows || [],
          deliveryCharges: r.deliveryCharges, deliveryRows: r.deliveryRows,
          returnRows: r.returnRows, refundTotal: r.refundTotal, grandTotal: r.grandTotal,
          grossSale: r.grossSale, billReturnTotal: r.billReturnTotal,
          puraniReturnTotal: r.puraniReturnTotal, directReturnTotal: r.directReturnTotal,
          expenseRows: r.expenseRows, expensesTotal: r.expensesTotal,
          expenseByCategory: r.expenseByCategory, netAfterExpenses: r.netAfterExpenses,
          // Stock sirf aaj ki reports mein (page hamesha sab se nayi
          // report se current stock leta hai) — purani 150+ reports mein
          // stockRows dohrane se file ~200KB bari ho jati thi.
          stockRows: date === today ? r.stockRows : [],
          // File size: bill-wise salesRows sirf All Branches report mein
          // (har bill mein branchId hai, page branch filter wahi se karta
          // hai) — branch reports mein totals/product/profit sab hai.
          salesRows: b.id === 'all' ? (r.salesRows || []) : [],
          totalCost: r.totalCost, totalProfit: r.totalProfit, costZero: !!r.costZero
        });
      });
    }
    // Report data jata hai (bill-wise salesRows + CEO cost/profit samet).
    // Ye CEO ka apna setup hai: data sirf private repo mein jata hai
    // (main.js private confirm karta hai) aur CEO token se khulta hai.
    // PIN kabhi nahi jata.
    return { app: 'RARA POS Live Report', version: 6, updatedAt: new Date().toISOString(),
      fromDate: earliest && earliest <= today ? earliest : today, toDate: today,
      branches: branches, reports: reports };
  }

  var lastSeq = -1, timer = null, syncing = false, syncStartedAt = 0, syncGen = 0;
  var lastOkAt = 0, lastFailed = false;
  function ipc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }

  function syncNow(force) {
    var ch = ipc();
    if (!ch || !DB || !DR) return Promise.resolve({ ok: false, error: 'sync available nahi' });
    // Watchdog: ek sync atak jaye (internet latak jaye) to baad wale
    // sync hamesha ke liye band na hon — 90 second se purana atka sync
    // chhor kar naya shuru karo. Abhi Sync (force) 15 second baad bhi
    // naya sync shuru kar sakta hai.
    if (syncing) {
      var age = Date.now() - syncStartedAt;
      if (age < (force ? 15000 : 90000)) {
        return Promise.resolve(force
          ? { ok: false, error: 'Sync pehle se chal raha hai — thodi der baad dobara dabayein' }
          : { ok: true, skipped: true });
      }
    }
    var seq = Number(DB.state && DB.state._saveSeq) || 0;
    // Khud sync (CEO ko Abhi Sync dabana na pade): naya save ho, ya
    // pichla sync fail hua ho (internet gaya tha), ya 10 minute se
    // sync na hua ho (mobile par purana-data warning jhoota na aaye)
    // to interval wala check khud bhej deta hai.
    var stale = !lastOkAt || (Date.now() - lastOkAt > 10 * 60 * 1000);
    if (!force && seq === lastSeq && !lastFailed && !stale) return Promise.resolve({ ok: true, skipped: true });
    syncing = true; syncStartedAt = Date.now();
    var gen = ++syncGen;
    var snapshot;
    try { snapshot = buildSnapshot(DB.state, 14); } catch (e) { if (gen === syncGen) syncing = false; return Promise.resolve({ ok: false, error: 'report nahi ban saki' }); }
    return ch.invoke('live-sync-push', snapshot).then(function (res) {
      if (gen === syncGen) syncing = false;
      if (res && res.ok) { if (seq > lastSeq) lastSeq = seq; lastOkAt = Date.now(); lastFailed = false; }
      else lastFailed = true;
      return res || { ok: false };
    }).catch(function () { if (gen === syncGen) syncing = false; lastFailed = true; return { ok: false, error: 'internet nahi hai' }; });
  }

  function start() {
    if (timer || typeof window === 'undefined') return;
    // POS khulte hi khud sync — koi button dabana nahi.
    setTimeout(function () { syncNow(true); }, 3000);
    timer = setInterval(function () { syncNow(false); }, 20000);
    // Internet wapas aate hi khud sync.
    try { window.addEventListener('online', function () { syncNow(true); }); } catch (e) {}
    // Tray menu "Abhi Sync Karein" main process se yahan aata hai.
    try {
      var ch = ipc();
      if (ch && ch.on) ch.on('live-sync-now-request', function () { syncNow(true); });
    } catch (e) {}
  }

  if (typeof window !== 'undefined') {
    window.LiveSync = { buildSnapshot: buildSnapshot, syncNow: syncNow, start: start };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { buildSnapshot: buildSnapshot };
})();
