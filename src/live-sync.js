/* RARA POS — Live Report sync (CEO iPhone app).
   Har save ke baad (20s check) report snapshot private GitHub repo
   (rara-live-report) mein bhejta hai. Token sirf main process mein
   <userData>/live-sync-token.json mein rehta hai — data file, bill,
   PDF ya chat mein kabhi nahi. Snapshot mein sirf report totals/rows
   hain (cost/profit/PIN kabhi nahi). Internet na ho to chup chaap
   ruk jata hai, agli dafa dobara bhej deta hai. */
(function () {
  'use strict';
  let DB, DR;
  try { DB = require('./db.js'); } catch (e) { try { DB = require('./src/db.js'); } catch (e2) { DB = null; } }
  try { DR = require('./daily-report.js'); } catch (e) { try { DR = require('./src/daily-report.js'); } catch (e2) { DR = null; } }

  function isoDay(d) { var t = new Date(d); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }

  function buildSnapshot(state, days) {
    var st = state || {};
    var n = days || 14;
    var branches = [{ id: 'all', name: 'All Branches' }].concat((st.branches || []).map(function (b) { return { id: b.id, name: b.name }; }));
    var reports = [];
    for (var i = 0; i < n; i++) {
      var d = new Date(); d.setDate(d.getDate() - i);
      var date = isoDay(d);
      branches.forEach(function (b) {
        var r = DR.computeDailyReport(st, date, b.id);
        reports.push({
          date: r.date, branchId: r.branchId, branchName: r.branchName, bills: r.bills,
          productRows: r.productRows, productTotal: r.productTotal, totalQty: r.totalQty,
          billDiscount: r.billDiscount, discountRows: r.discountRows || [],
          deliveryCharges: r.deliveryCharges, deliveryRows: r.deliveryRows,
          returnRows: r.returnRows, refundTotal: r.refundTotal, grandTotal: r.grandTotal,
          expenseRows: r.expenseRows, expensesTotal: r.expensesTotal,
          expenseByCategory: r.expenseByCategory, netAfterExpenses: r.netAfterExpenses,
          stockRows: r.stockRows, salesRows: r.salesRows || []
        });
      });
    }
    // Sirf report data jata hai (bill-wise salesRows samet) —
    // cost/profit/PIN kabhi nahi. Private repo main.js confirm karta hai.
    return { app: 'RARA POS Live Report', version: 3, updatedAt: new Date().toISOString(), branches: branches, reports: reports };
  }

  var lastSeq = -1, timer = null, syncing = false;
  function ipc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }

  function syncNow(force) {
    var ch = ipc();
    if (!ch || !DB || !DR || syncing) return Promise.resolve({ ok: false, error: 'sync available nahi' });
    var seq = Number(DB.state && DB.state._saveSeq) || 0;
    if (!force && seq === lastSeq) return Promise.resolve({ ok: true, skipped: true });
    syncing = true;
    var snapshot;
    try { snapshot = buildSnapshot(DB.state, 14); } catch (e) { syncing = false; return Promise.resolve({ ok: false, error: 'report nahi ban saki' }); }
    return ch.invoke('live-sync-push', snapshot).then(function (res) {
      syncing = false;
      if (res && res.ok) lastSeq = seq;
      return res || { ok: false };
    }).catch(function () { syncing = false; return { ok: false, error: 'internet nahi hai' }; });
  }

  function start() {
    if (timer || typeof window === 'undefined') return;
    setTimeout(function () { syncNow(true); }, 4000);
    timer = setInterval(function () { syncNow(false); }, 20000);
  }

  if (typeof window !== 'undefined') {
    window.LiveSync = { buildSnapshot: buildSnapshot, syncNow: syncNow, start: start };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { buildSnapshot: buildSnapshot };
})();
