// Daily Report tests against the v1.1.11-based copy.
const { computeDailyReport, buildReportHtml, buildThermalHtml, summaryText } = require('/home/hatch/workspace/rara-pos-desktop-1111-report/src/daily-report.js');
let pass = 0, fail = 0;
function eq(name, a, b) { const ok = a === b; ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + ' | got=' + a + ' want=' + b); }

// Branch 2, day 2026-12-13. B4 Berry: start 100, sold 3, returned 1, transfer-in 10 => remaining 108.
// Ghazal: start 50, sold 2 => 48. A later-day sale (14th) moves B4 to 107 current.
const state = {
  branches: [
    { id: 2, name: 'RARA Outlet BANNU CITY', address: 'RARA Outlet Near Lady Park, Railway bannu city' },
    { id: 3, name: 'RARA Township', address: 'RARA Outlet 2, Khan Plaza, Link Road Chowk, Township, Bannu' }
  ],
  products: [
    { id: 1, name: 'B4 Berry', stock: 107, branchStocks: [{ branchId: 2, qty: 107 }, { branchId: 3, qty: 0 }] },
    { id: 2, name: 'GHAZAL By RARA', stock: 48, branchStocks: [{ branchId: 2, qty: 48 }, { branchId: 3, qty: 0 }] }
  ],
  sales: [
    { id: 1, billNo: 'R-0001', date: '2026-12-13T10:00:00', branchId: 2, discount: 200, deliveryCharges: 500, customerName: 'Ali', customerPhone: '0300', total: 0, status: 'completed',
      items: [
        { productId: 1, productName: 'B4 Berry', qty: 3, unitPrice: 3000, lineDiscount: 0, lineTotal: 9000 },
        { productId: 2, productName: 'GHAZAL By RARA', qty: 2, unitPrice: 3199, lineDiscount: 0, lineTotal: 6398 }
      ],
      returns: [{ id: 'ret_1', date: '2026-12-13T15:00:00', refund: 3000, items: [{ productId: 1, productName: 'B4 Berry', qty: 1, amount: 3000 }] }] },
    { id: 2, billNo: 'R-0002', date: '2026-12-13T11:00:00', branchId: 3, discount: 0, deliveryCharges: 0, status: 'completed',
      items: [{ productId: 1, productName: 'B4 Berry', qty: 5, unitPrice: 3000, lineTotal: 15000 }], returns: [] },
    { id: 3, billNo: 'R-0003', date: '2026-12-13T12:00:00', branchId: 2, status: 'cancelled',
      items: [{ productId: 2, productName: 'GHAZAL By RARA', qty: 9, unitPrice: 3199, lineTotal: 28791 }], returns: [] }
  ],
  stockMovements: [
    { id: 1, productId: 1, branchId: 2, qty: -3, date: '2026-12-13T10:00:00', reason: 'Sale' },
    { id: 2, productId: 2, branchId: 2, qty: -2, date: '2026-12-13T10:00:00', reason: 'Sale' },
    { id: 3, productId: 1, branchId: 2, qty: 1, date: '2026-12-13T15:00:00', reason: 'Return' },
    { id: 4, productId: 1, branchId: 2, qty: 10, date: '2026-12-13T16:00:00', reason: 'Transfer In' },
    { id: 5, productId: 1, branchId: 2, qty: -1, date: '2026-12-14T10:00:00', reason: 'Sale' }
  ]
};

const r = computeDailyReport(state, '2026-12-13', 2);
eq('bills (branch 2, cancelled excluded)', r.bills, 1);
eq('product rows', r.productRows.length, 2);
eq('B4 qty', r.productRows.find(p => p.id === 1).qty, 3);
eq('product total = sum rows', r.productTotal, 9000 + 6398);
eq('refund total', r.refundTotal, 3000);
eq('grand = products - discount + delivery - refund', r.grandTotal, 15398 - 200 + 500 - 3000);
const b4 = r.stockRows.find(s => s.id === 1), gh = r.stockRows.find(s => s.id === 2);
eq('B4 start', b4.start, 100);
eq('B4 remaining end-of-day (not current 107)', b4.remaining, 108);
eq('B4 other (transfer in)', b4.other, 10);
eq('B4 start-sold+returned+other=remaining', b4.start - b4.sold + b4.returned + b4.other, b4.remaining);
eq('Ghazal start', gh.start, 50);
eq('Ghazal remaining', gh.remaining, 48);

const all = computeDailyReport(state, '2026-12-13', 'all');
eq('all-branches bills', all.bills, 2);
eq('all-branches B4 qty', all.productRows.find(p => p.id === 1).qty, 8);

const empty = computeDailyReport(state, '2026-12-01', 2);
eq('empty day grand total', empty.grandTotal, 0);
eq('empty day no returns section rows', empty.returnRows.length, 0);

const html = buildReportHtml(r, {owner:true});
eq('html has logo data uri', html.includes('data:image/png;base64,'), true);
eq('html has Fragrance / Fashions', html.includes('Fragrance / Fashions'), true);
eq('html has branch address', html.includes('Near Lady Park'), true);
eq('html has Returns section', html.includes('<h2>Returns</h2>'), true);
eq('html grand total', html.includes('Rs 12,698'), true);
eq('html no cost/profit leak', /purchasePrice|profit|cost/i.test(html), false);
eq('summary has grand total', summaryText(r,{owner:true}).includes('Net Cash: Rs 12,698'), true);

eq('delivery total', r.deliveryCharges, 500);
eq('delivery rows count', r.deliveryRows.length, 1);
eq('delivery row bill', r.deliveryRows[0].billNo, 'R-0001');
eq('delivery row customer', r.deliveryRows[0].customer, 'Ali');
eq('delivery row amount', r.deliveryRows[0].amount, 500);
eq('html delivery section', html.includes('<h2>Delivery Charges</h2>'), true);
eq('html delivery bill-wise', html.includes('R-0001') && html.includes('Ali'), true);
eq('html delivery total row', html.includes('Total Delivery Charges'), true);
eq('summary delivery total', summaryText(r,{owner:true}).includes('Delivery Charges Total: Rs 500'), true);
eq('empty delivery rows', empty.deliveryRows.length, 0);
const src = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/daily-report.js','utf8');
eq('date one-click picker', src.includes('showPicker'), true);
eq('date change auto report', src.includes("dateInput.addEventListener('change', draw)"), true);
eq('delivery click toggle', src.includes('dr-delivery-toggle'), true);
const htmlSalesman = buildReportHtml(r);
eq('salesman no delivery section', htmlSalesman.includes('Delivery Charges'), false);
eq('salesman no discount line', htmlSalesman.includes('Bill Discount'), false);
eq('salesman summary no delivery', summaryText(r).includes('Delivery Charges'), false);
eq('owner html rounded', html.includes('border-radius:16px'), true);
const dash = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/dashboard.js','utf8');
eq('dashboard discount owner only', dash.includes('ownerPrivateHtml = owner ?') && dash.includes("Today's Discount"), true);
eq('dashboard delivery owner only', dash.includes("Today's Delivery Charges"), true);
eq('dashboard discount bill-wise toggle', dash.includes('dash-discount-toggle'), true);
const css = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/styles.css','utf8');
eq('cards rounded 22px', css.includes('border-radius: 22px'), true);

// Direct return: perfume sold days ago, returned 2026-12-13, not sold that day at branch 3 scenario via branch 2 extra
const state2 = JSON.parse(JSON.stringify(state));
state2.directReturns = [{ id:'dret_1', date:'2026-12-13T18:00:00', branchId:2, productId:2, productName:'GHAZAL By RARA', qty:1, amount:3199, customerName:'Bilal', reason:'pasand nahi' },
  { id:'dret_2', date:'2026-12-12T18:00:00', branchId:2, productId:1, productName:'B4 Berry', qty:1, amount:3000 },
  { id:'dret_3', date:'2026-12-13T18:00:00', branchId:3, productId:1, productName:'B4 Berry', qty:1, amount:3000 }];
const rd = computeDailyReport(state2, '2026-12-13', 2);
eq('direct return refund added', rd.refundTotal, 3000 + 3199);
eq('direct return grand minus today', rd.grandTotal, 12698 - 3199);
eq('direct return row present', rd.returnRows.some(x => x.billNo.indexOf('Direct Return') === 0 && x.refund === 3199), true);
eq('direct return returned qty', rd.productRows.find(p => p.id === 2).returnedQty, 1);
eq('other branch direct excluded', computeDailyReport(state2,'2026-12-13',3).refundTotal, 3000);
eq('html direct return', buildReportHtml(rd,{owner:true}).includes('Direct Return'), true);
const retSrc = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/returns.js','utf8');
eq('returns screen registered', retSrc.includes('Screens.returns'), true);
eq('returns stock back', retSrc.includes("adjustStock(product, bid, qty, 'Return'"), true);
eq('returns history', retSrc.includes('Returns History'), true);
eq('returns amount editable default price', retSrc.includes('data-price') && retSrc.includes('ret-amount'), true);
const uiSrc = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/ui.js','utf8');
eq('nav return for salesman roles', uiSrc.includes("{ id: 'returns', label: 'Return', action: 'return' }"), true);
const dash2 = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/dashboard.js','utf8');
eq('dashboard today minus direct returns', dash2.includes('Purani Sale Return') && dash2.includes('Aaj ki Sale') && dash2.includes('Net Cash'), true);

// Expenses + thermal bill + iPhone summary (owner)
const state3 = JSON.parse(JSON.stringify(state2));
state3.expenses = [
  { id:1, title:'Chai pani', category:'Food & Tea', amount:500, date:'2026-12-13', method:'Cash', branchId:2, branchName:'RARA Outlet BANNU CITY' },
  { id:2, title:'Bijli bill', category:'Electricity', amount:4000, date:'2026-12-13T09:00:00', method:'JazzCash', description:'December', branchId:2 },
  { id:3, title:'Chai', category:'Food & Tea', amount:300, date:'2026-12-13', method:'Cash', branchId:2 },
  { id:4, title:'Rent', category:'Rent', amount:30000, date:'2026-12-01', method:'Bank', branchId:2 },
  { id:5, title:'Township kharcha', category:'Other', amount:999, date:'2026-12-13', method:'Cash', branchId:3 }
];
const re = computeDailyReport(state3, '2026-12-13', 2);
eq('expenses total branch/date', re.expensesTotal, 4800);
eq('expense rows', re.expenseRows.length, 3);
eq('expense category grouping two places', re.expenseByCategory.length, 2);
eq('expense category Food & Tea grouped', re.expenseByCategory.find(g=>g.category==='Food & Tea').amount, 800);
eq('net after expenses', re.netAfterExpenses, re.grandTotal - 4800);
eq('grand unchanged by expenses', re.grandTotal, rd.grandTotal);
const htmlE = buildReportHtml(re, {owner:true});
eq('html expenses section', htmlE.includes('Expenses (Paisa Kahan Gaya)'), true);
eq('html expense detail where money went', htmlE.includes('Bijli bill') && htmlE.includes('Electricity') && htmlE.includes('JazzCash'), true);
eq('html expenses total + net', htmlE.includes('Total Expenses') && htmlE.includes('Net (Expenses ke baad)'), true);
eq('salesman no expenses section', buildReportHtml(re).includes('Expenses (Paisa'), false);
eq('salesman summary no expenses', summaryText(re).includes('Expenses Total'), false);
const sumE = summaryText(re, {owner:true});
eq('whatsapp summary expenses detail', sumE.includes('Expenses Total: -Rs 4,800') && sumE.includes('Bijli bill (Electricity, JazzCash)'), true);
eq('whatsapp summary discount+returns+delivery', sumE.includes('Discount Total: -Rs 200') && sumE.includes('Return:') && sumE.includes('Delivery Charges Total: Rs 500'), true);
eq('whatsapp summary net', sumE.includes('Net (Expenses ke baad):'), true);
const th = buildThermalHtml(re, {owner:true});
eq('thermal logo + brand', th.includes('data:image/png;base64,') && th.includes('Fragrance / Fashions'), true);
eq('thermal daily report title/date', th.includes('DAILY SALES REPORT') && th.includes('13 December 2026'), true);
eq('thermal product qty/amount', th.includes('B4 Berry') && th.includes('Qty: 3'), true);
eq('thermal delivery/discount owner', th.includes('Delivery Charges') && th.includes('Discount'), true);
eq('thermal returns', th.includes('Returns') && th.includes('Total Refund'), true);
eq('thermal expenses detail', th.includes('Expenses (Paisa Kahan Gaya)') && th.includes('Bijli bill'), true);
eq('thermal grand + net', th.includes('NET CASH') && th.includes('AAJ KI SALE') && th.includes('NET (Expenses ke baad)'), true);
const thS = buildThermalHtml(re);
eq('thermal salesman no delivery/discount/expenses', !thS.includes('Delivery Charges') && !thS.includes('Paisa Kahan') && !thS.includes('>Discount<'), true);
const srcT = require('fs').readFileSync('/home/hatch/workspace/rara-pos-desktop-1111-report/src/daily-report.js','utf8');
eq('thermal button', srcT.includes('dr-thermal') && srcT.includes('Thermal Print (XP-D1 Bill)'), true);
eq('thermal uses existing print path', srcT.includes('App.printReceiptHtml(html)'), true);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
