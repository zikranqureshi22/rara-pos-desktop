/* RARA POS — Direct Return (v1.1.15)
   Perfume 2-3 din pehle bika ho, aaj return ho — bill dhoondhna zaroori
   nahi. Product chunein, qty, return amount (sale price default, badal
   sakte hain), customer/reason optional, Save. Stock wapas badh jata
   hai, amount aaj ki sale se minus hota hai (Dashboard + Daily Report),
   aur Returns History mein record rehta hai. Salesman sirf apni branch. */
(function () {
  'use strict';
  var DB;
  try { DB = require('./db.js'); } catch (e) { DB = require('./src/db.js'); }
  window.Screens = window.Screens || {};
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>\"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return 'Rs ' + (Number(n) || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 }); }
  function sameDay(a, b) { var d1 = new Date(a), d2 = new Date(b); return d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth() && d1.getDate() === d2.getDate(); }

  Screens.returns = function render(containerEl) {
    var st = DB.state;
    var user = (window.App && App.user) || {};
    var isOwner = user.role === 'Owner';
    var branchId = App.currentBranchId();
    var products = (st.products || []).filter(function (p) { return String(p.status || 'active').toLowerCase() !== 'inactive'; });

    var history = (st.directReturns || []).filter(function (r) {
      return isOwner || String(r.branchId) === String(branchId);
    }).slice().sort(function (a, b) { return new Date(b.date || 0) - new Date(a.date || 0); });
    var todayTotal = history.filter(function (r) { return sameDay(r.date, new Date()); })
      .reduce(function (a, r) { return a + (Number(r.amount) || 0); }, 0);

    containerEl.innerHTML =
      '<h2>Return</h2>' +
      '<p class="muted">Purani sale ka perfume aaj return karein — bill dhoondhna zaroori nahi. Stock wapas badh jayega aur raqam dashboard par Purani Sale Return mein alag dikhegi aur Net Cash se minus hogi.</p>' +
      '<div class="card" style="border-radius:22px"><h3>Naya Return</h3>' +
      '<div class="form-row">' +
      '<label>Product <select id="ret-product">' + products.map(function (p) {
        return '<option value="' + esc(p.id) + '" data-price="' + (Number(p.price) || 0) + '">' + esc(p.name) + ' — ' + esc(money(p.price)) + '</option>';
      }).join('') + '</select></label>' +
      '<label>Qty <input type="number" id="ret-qty" value="1" min="1" step="1" style="width:90px"></label>' +
      '<label>Return Amount (Rs) <input type="number" id="ret-amount" min="0" step="1" style="width:140px"></label>' +
      (isOwner
        ? '<label>Branch <select id="ret-branch">' + (st.branches || []).map(function (b) {
            return '<option value="' + esc(b.id) + '"' + (String(b.id) === String(branchId) ? ' selected' : '') + '>' + esc(b.name) + '</option>';
          }).join('') + '</select></label>'
        : '') +
      '</div><div class="form-row">' +
      '<label>Customer (optional) <input type="text" id="ret-customer" placeholder="Naam"></label>' +
      '<label>Reason (optional) <input type="text" id="ret-reason" placeholder="Wajah"></label>' +
      '</div>' +
      '<div class="btn-row"><button class="btn btn-primary" id="ret-save" style="border-radius:16px;padding:12px 22px;font-size:16px">Return Save Karein</button></div>' +
      '<p class="muted">Amount sale price se khud bhar jayega — agar kam/zyada wapas diye hain to badal dein.</p></div>' +
      '<div class="card" style="border-radius:22px"><h3>Returns History</h3>' +
      '<p>Aaj ke returns total: <b>' + esc(money(todayTotal)) + '</b></p>' +
      (history.length
        ? '<table class="tbl"><thead><tr><th>Date</th><th>Product</th><th>Qty</th><th>Amount</th><th>Customer</th><th>Reason</th><th>Branch</th></tr></thead><tbody>' +
          history.map(function (r) {
            var b = (st.branches || []).find(function (x) { return String(x.id) === String(r.branchId); });
            return '<tr><td>' + esc(new Date(r.date).toLocaleString('en-GB')) + '</td><td>' + esc(r.productName) + '</td><td>' + esc(r.qty) + '</td><td>-' + esc(money(r.amount)) + '</td><td>' + esc(r.customerName || '-') + '</td><td>' + esc(r.reason || '-') + '</td><td>' + esc(b ? b.name : r.branchId) + '</td></tr>';
          }).join('') + '</tbody></table>'
        : '<p>Abhi koi direct return nahi hai.</p>') +
      '</div>';

    var sel = containerEl.querySelector('#ret-product');
    var qtyEl = containerEl.querySelector('#ret-qty');
    var amtEl = containerEl.querySelector('#ret-amount');
    function fillAmount() {
      var opt = sel.options[sel.selectedIndex];
      var price = opt ? Number(opt.getAttribute('data-price')) || 0 : 0;
      amtEl.value = Math.round(price * (Number(qtyEl.value) || 0));
    }
    if (sel) { sel.addEventListener('change', fillAmount); fillAmount(); }
    if (qtyEl) qtyEl.addEventListener('input', fillAmount);

    var saveBtn = containerEl.querySelector('#ret-save');
    if (saveBtn) saveBtn.addEventListener('click', function () {
      var product = products.find(function (p) { return String(p.id) === String(sel.value); });
      var qty = Math.floor(Number(qtyEl.value) || 0);
      var amount = Math.round(Number(amtEl.value) || 0);
      if (!product || qty <= 0) { App.notify('Product aur qty sahi chunein', 'error'); return; }
      if (amount < 0) { App.notify('Amount sahi likhein', 'error'); return; }
      var bid = isOwner ? App.normBranchId(containerEl.querySelector('#ret-branch').value) : branchId;
      App.adjustStock(product, bid, qty, 'Return', 'Direct Return');
      st.directReturns = st.directReturns || [];
      st.directReturns.push({
        id: 'dret_' + Date.now().toString(36), date: new Date().toISOString(),
        branchId: bid, productId: product.id, productName: product.name,
        qty: qty, amount: amount, unitPrice: Number(product.price) || 0,
        customerName: containerEl.querySelector('#ret-customer').value.trim(),
        reason: containerEl.querySelector('#ret-reason').value.trim(),
        method: 'Cash', user: user.name || ''
      });
      try { DB.save(); } catch (e) { App.notify('Save nahi hua: ' + e.message, 'error'); return; }
      App.notify('Return save ho gaya — ' + product.name + ' x' + qty + ', ' + money(amount) + ' Purani Sale Return mein minus', 'success');
      render(containerEl);
    });
  };
})();
