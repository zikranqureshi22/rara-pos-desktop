/* RARA POS — Settings (Agent C, Owner only)
   Contract: const DB = require('./db.js'); window.App helpers; window.Screens registry.
   Business details (printed on the bill), defaults, Backup Export / Import (JSON). */
(function () {
  'use strict';
  // Contract path './db.js' works when the file is required as a Node
  // module; under index.html's <script> tags Electron resolves relative
  // require() against the HTML file's folder (the app root), so fall
  // back to './src/db.js' there. Either way DB is the same module.
  let DB;
  try { DB = require('./db.js'); } catch (e) { DB = require('./src/db.js'); }
  const state = DB.state;
  window.Screens = window.Screens || {};

  function S() { return DB.state || state; }
  function save() { try { if (DB && DB.save) DB.save(); else if (window.App && App.save) App.save(); } catch (e) {} }
  function notify(msg, type) { try { if (window.App && App.notify) { App.notify(msg, type || 'info'); return; } } catch (e) {} alert(msg); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function isOwner() { try { if (window.App && App.canSeeCost) return !!App.canSeeCost(); } catch (e) {} return !!(window.App && App.user && App.user.role === 'Owner'); }
  function val(id, root) { var el = (root || document).querySelector('#' + id); return el ? el.value : ''; }
  // <select> values are strings but branch ids in state are numbers;
  // return the branch's real id so stored ids keep their type.
  function branchIdOf(v) {
    var b = (S().branches || []).find(function (x) { return String(x.id) === String(v); });
    return b ? b.id : v;
  }
  function confirmDlg(title, text) {
    try { if (window.App && App.confirmDialog) return App.confirmDialog(title, text); } catch (e) {}
    return Promise.resolve(window.confirm(text || title));
  }
  // Backup section (item 9): last auto-backup time, how many are kept,
  // and Backup Now / Restore Latest buttons. Backups are verified on
  // write (read back + parse) and the last 7 are kept.
  function backupCardHtml() {
    var info = { lastBackup: null, count: 0 };
    try { if (DB.backupInfo) info = DB.backupInfo(); } catch (e) { info = { lastBackup: null, count: 0 }; }
    var last = info.lastBackup ? new Date(info.lastBackup).toLocaleString('en-GB') : 'Abhi tak koi backup nahi bana';
    return '<div class="card" style="margin-top:12px"><h3>Backup &amp; Restore</h3>' +
      '<p>Data is stored on this laptop in the app data folder and survives closing the app. Auto-backup har roz login par aur har dafa app band karne par banta hai (aakhri 7 rakhe jate hain).</p>' +
      '<p>Last auto-backup: <b>' + esc(last) + '</b> &nbsp;|&nbsp; Saved backups: <b>' + (info.count || 0) + '</b></p>' +
      '<button class="btn btn-primary" id="st-backup-now">Backup Now</button> ' +
      '<button class="btn" id="st-restore">Restore Latest Backup</button> ' +
      '<button class="btn" id="st-export">Export Data (JSON)</button> ' +
      '<button class="btn" id="st-import-btn">Import Data (JSON)</button>' +
      '<input type="file" id="st-import-file" accept=".json,application/json" style="display:none">' +
      '<p style="font-size:12px;opacity:.75">Import replaces all current data (products, sales, customers, suppliers, expenses, employees, logins and settings) with the file you choose. Export a backup first. Restore Latest Backup sab se naye verified backup se data wapas lata hai.</p></div>';
  }
  // v1.1.13: Daily Backup — WhatsApp. Auto daily backup (ON/OFF +
  // time) aur "WhatsApp par Bhejo" button — naya backup ban kar Owner
  // ke WhatsApp number par wa.me summary khulta hai; file Downloads
  // folder se khud attach karni hoti hai (wa.me file attach nahi
  // karta — PDF share ka bhi yahi pattern hai). Salesman dashboard
  // par bhi yehi button hai.
  function backupWhatsAppCardHtml() {
    var bk = { enabled: false, time: '21:00', lastAutoAt: null, lastSentAt: null, lastSentFile: null };
    try {
      var raw = S().settings && S().settings.backup;
      if (raw && typeof raw === 'object') {
        if (typeof raw.enabled === 'boolean') bk.enabled = raw.enabled;
        if (typeof raw.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time)) bk.time = raw.time;
        bk.lastAutoAt = raw.lastAutoAt || null;
        bk.lastSentAt = raw.lastSentAt || null;
        bk.lastSentFile = raw.lastSentFile || null;
      }
    } catch (e) { /* defaults stand */ }
    var lastAuto = bk.lastAutoAt ? new Date(bk.lastAutoAt).toLocaleString('en-GB') : 'Abhi tak nahi bana';
    var lastSent = bk.lastSentAt ? (new Date(bk.lastSentAt).toLocaleString('en-GB') + (bk.lastSentFile ? ' — ' + bk.lastSentFile : '')) : 'Abhi tak nahi bheja';
    return '<div class="card" style="margin-top:12px"><h3>Daily Backup — WhatsApp par Bhejo</h3>' +
      '<p>Rozana backup khud banega aur salesman / Owner is button se backup file Owner ke WhatsApp par bhej sakta hai. Backup mein poora data hota hai (products, stock, sales, logins) — file WhatsApp mein khud attach karni hoti hai, link se attach nahi hoti.</p>' +
      '<div class="form-row"><label><input type="checkbox" id="bk-auto" ' + (bk.enabled ? 'checked' : '') + '> Rozana auto backup ON karein</label>' +
      '<label>Backup Time <input type="time" id="bk-time" value="' + esc(bk.time) + '"></label></div>' +
      '<button class="btn btn-primary" id="bk-save-auto">Backup Setting Save Karein</button> ' +
      '<button class="btn" id="bk-now">Backup Abhi Banao</button> ' +
      '<button class="btn btn-whatsapp" id="bk-wa">WhatsApp par Bhejo</button>' +
      '<p style="margin-top:8px">Last auto-backup: <b>' + esc(lastAuto) + '</b> &nbsp;|&nbsp; Last WhatsApp send: <b>' + esc(lastSent) + '</b></p>' +
      '<p style="font-size:12px;opacity:.75">Owner WhatsApp number (Defaults mein) par backup summary khulegi. Backup file Downloads folder mein copy hogi — wahan se chat mein attach kar ke bhejein. Backup file mein poora data hota hai, is liye sirf Owner ke apne number par bhejein.</p></div>';
  }
  // Self auto-update: the app checks GitHub Releases for a new version
  // and installs it itself — no manual reinstall. The repo is PRIVATE,
  // so a read-only GitHub token is needed once (see the steps below).
  // The token is stored only on this laptop (app-data folder), never in
  // the repo and never shown back — only "token saved hai / nahi" is shown.
  function updatesCardHtml() {
    var autoOn = true;
    try { if (window.App && App.update && App.update.state && typeof App.update.state.autoCheck === 'boolean') autoOn = App.update.state.autoCheck; } catch (e) { /* default ON */ }
    return '<div class="card" style="margin-top:12px"><h3>Updates — Khud Update Ho Jayega</h3>' +
      '<p>App khud naya version check karta hai aur download kar ke install kar deta hai — dobara install karne ki zaroorat nahi. Naya version aane par restart karne ka notice aayega.</p>' +
      '<p>Current version: <b id="upd-version">…</b> &nbsp;|&nbsp; Status: <b id="upd-status">…</b> &nbsp;|&nbsp; Last check: <b id="upd-last-check">…</b></p>' +
      '<div class="form-row"><label><input type="checkbox" id="upd-auto" ' + (autoOn ? 'checked' : '') + '> App khulte hi update check karein (automatic)</label></div>' +
      '<div class="form-row"><label>GitHub Token (sirf ek dafa, Owner) <input type="password" id="upd-token" autocomplete="off" placeholder="Token yahan dalein — save karne ke baad nazar nahi aayega"></label></div>' +
      '<button class="btn btn-primary" id="upd-save-token">Token Save Karein</button> ' +
      '<button class="btn" id="upd-clear-token">Token Hatayein</button> ' +
      '<button class="btn" id="upd-check">Update Check Karein</button> ' +
      '<button class="btn btn-primary" id="upd-restart" style="display:none">Restart Karein aur Update Lagayein</button>' +
      '<p style="font-size:12px;opacity:.75">Token kaise banayein (sirf ek dafa): GitHub kholein → apni photo → Settings → Developer settings → Personal access tokens → Fine-grained tokens → "Generate new token" → sirf <b>rara-pos-desktop</b> repo select karein → Permissions me <b>Contents: Read-only</b> dein → token banayein aur yahan dalein. Token sirf is laptop par save hota hai, kahin aur nahi jata, aur GitHub se kabhi bhi revoke/rotate kar sakte hain. Token ke baghair update check nahi chalega — app phir bhi normal kaam karega.</p></div>';
  }
  // Thermal printer (v1.1.2): the Owner picks the receipt printer once.
  // Bills print on it with the measured receipt height, so the roll
  // stops after the bill instead of feeding a full page. No printer
  // picked = the old print dialog (window.print) is used instead.
  function printerCardHtml() {
    var name = '';
    try { name = (S().settings && S().settings.printerName) || ''; } catch (e) {}
    return '<div class="card" style="margin-top:12px"><h3>Printer — Thermal Receipt</h3>' +
      '<p>Bill isi printer par print hoga. Printer select karein aur Save karein — bill ki lambai bill ke mutabiq hogi, poora roll nahi niklega.</p>' +
      '<div class="form-row"><label>Thermal Printer <select id="st-printer"><option value="">Printer dhoond rahe hain…</option></select></label></div>' +
      '<p id="st-printer-note" style="font-size:12px;opacity:.75">Current printer: <b>' + (name ? esc(name) : 'koi nahi — abhi tak select nahi hua') + '</b></p>' +
      '<button class="btn btn-primary" id="st-save-printer">Printer Save Karein</button> ' +
      '<button class="btn" id="st-test-printer">Test Print</button> ' +
      '<button class="btn" id="st-refresh-printer">Printer List Dobara Dekhein</button></div>';
  }
  // Data check (item 3): report any duplicates that already exist.
  // Nothing is deleted here — the Owner decides what to fix.
  function dataCheckHtml() {
    var dups = { products: [], customers: [], suppliers: [], appUsers: [], branches: [] };
    try { if (DB.findDuplicates) dups = DB.findDuplicates(); } catch (e) { /* ignore */ }
    var total = dups.products.length + dups.customers.length + dups.suppliers.length + dups.appUsers.length + dups.branches.length;
    if (total === 0) {
      return '<div class="card" style="margin-top:12px"><h3>Data Check</h3><p>Koi duplicate record nahi mila — SKU, barcode, customer phone, supplier aur username sab unique hain.</p></div>';
    }
    var rows = [];
    ['products', 'customers', 'suppliers', 'appUsers', 'branches'].forEach(function (coll) {
      dups[coll].forEach(function (d) {
        rows.push('<tr><td>' + esc(coll) + '</td><td>' + esc(d.field) + ': ' + esc(d.value) + '</td><td>' + esc(d.names.join(', ')) + '</td></tr>');
      });
    });
    return '<div class="card" style="margin-top:12px"><h3>Data Check — Duplicates Mile (' + total + ')</h3>' +
      '<p>Ye records duplicate hain. Kuch delete nahi kiya gaya — inhein Products / Customers / Suppliers / Logins screen se theek karein.</p>' +
      '<table class="tbl"><thead><tr><th>Section</th><th>Duplicate</th><th>Records</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }

  // v1.1.12: Payment Receiving Accounts — Owner ke apne JazzCash /
  // Easypaisa / Card / Bank accounts. List KHAALI se start hoti hai.
  // Non-cash sale tabhi hogi jab us method ka account yahan add ho —
  // sale par sender number + Transaction ID bhi lazmi hain, aur sale
  // Pending rehti hai jab tak Owner apne account mein check karke
  // Verify na kare (screenshot proof nahi). Sirf Owner add/delete
  // kar sakta hai (ye screen hi Owner-only hai).
  function paymentAccountsCardHtml() {
    var st2 = S();
    var accs = (st2.settings && st2.settings.paymentAccounts) || [];
    var rows = accs.map(function (a) {
      return '<tr><td>' + esc(a.method || '') + '</td><td>' + esc(a.name || '') + '</td><td>' + esc(a.number || '') + '</td>' +
        '<td><button type="button" class="btn btn-sm btn-danger" data-del-acc="' + esc(a.id) + '">Delete</button></td></tr>';
    }).join('');
    return '<div class="card" style="margin-top:12px"><h3>Payment Receiving Accounts</h3>' +
      '<p style="font-size:13px">Apne woh accounts yahan add karein jin mein customer ki payment aati hai. Non-cash sale (JazzCash / Easypaisa / Card / Bank) par isi account ka naam sale par dikhega aur Owner usi account mein payment check karke Verify karega.</p>' +
      (accs.length
        ? '<table class="tbl"><thead><tr><th>Method</th><th>Account Naam</th><th>Account Number</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<p style="color:#b45309"><b>Abhi koi account add nahi hai</b> — us ke baghair JazzCash / Easypaisa / Bank / Card ki sale nahi hogi.</p>') +
      '<div class="form-row" style="margin-top:10px">' +
      '<label>Method <select id="pa-method"><option>JazzCash</option><option>Easypaisa</option><option>Card</option><option>Bank</option></select></label>' +
      '<label>Account Naam * <input id="pa-name" type="text" maxlength="80" placeholder="Masalan: RARA JazzCash"></label>' +
      '<label>Account Number * <input id="pa-number" type="text" maxlength="60" placeholder="Masalan: 0336 8347648"></label></div>' +
      '<button type="button" class="btn btn-primary" id="pa-add">Account Add Karein</button></div>';
  }

  // v1.1.12: JazzCash merchant auto-verification — Owner ke JazzCash
  // Merchant credentials (Merchant ID / Password / Integrity Salt).
  // Screenshot proof nahi hota (fake ho sakta hai), is liye JazzCash
  // khud confirm karta hai: POS customer ke JazzCash number par
  // payment request bhejta hai, customer apne phone par MPIN se
  // approve karta hai, POS JazzCash se poochh kar foran Verified tick
  // lagata hai. Credentials sirf is laptop par save hote hain
  // (<userData>/jazzcash-credentials.json — data file mein NAHI, is
  // liye backup export mein kabhi nahi aate), password/salt kabhi
  // poori nazar nahi aate, aur sirf JazzCash ke official servers ko
  // bheje jate hain. Ye aap ke JazzCash wallet ka PIN ya account
  // password NAHI hain — inse aap ke wallet se paise nahi nikalte;
  // paise sirf tab move hote hain jab CUSTOMER apne phone par khud
  // approve kare. Pehle Sandbox par test karein, phir Live par jayein.
  function jazzcashCardHtml() {
    return '<div class="card" style="margin-top:12px"><h3>JazzCash Auto Verify — Merchant Account</h3>' +
      '<p style="font-size:13px">JazzCash khud payment confirm karega — counter ko Owner ko call karne ki zaroorat nahi, aur screenshot ki zaroorat nahi (fake ho sakta hai). Sale par customer ka JazzCash number aur CNIC ke aakhri 6 digits dalein — POS request bhejega, customer apne phone par approve karega, aur JazzCash ke jawab par foran Verified tick lag jayega.</p>' +
      '<p id="jz-status-line" style="font-size:13px">Status: <b>check ho raha hai…</b></p>' +
      '<div class="form-row">' +
      '<label>Merchant ID * <input id="jz-merchant-id" type="text" maxlength="60" autocomplete="off" placeholder="Masalan: MC12345"></label>' +
      '<label>Merchant Password * <input id="jz-password" type="password" maxlength="120" autocomplete="off" placeholder="Merchant portal password"></label></div>' +
      '<div class="form-row">' +
      '<label>Integrity Salt * <input id="jz-salt" type="password" maxlength="200" autocomplete="off" placeholder="Integrity Salt"></label>' +
      '<label>Environment <select id="jz-env"><option value="sandbox">Sandbox (test)</option><option value="live">Live (asal payment)</option></select></label></div>' +
      '<button type="button" class="btn btn-primary" id="jz-save">JazzCash Save Karein</button> ' +
      '<button type="button" class="btn" id="jz-test">Connection Test Karein</button> ' +
      '<button type="button" class="btn btn-danger" id="jz-clear">Credentials Hatayein</button>' +
      '<p style="font-size:12px;opacity:.75">Credentials kahan se milenge: JazzCash merchant portal (merchant account) — wahan se Merchant ID, Password aur Integrity Salt copy karein aur yahan dalein. Ye aap ke JazzCash wallet ka PIN ya account password NAHI hain. Credentials sirf is laptop par save hote hain — backup export mein nahi aate, aur kahin aur nahi bheje jate. Pehle Sandbox par test karein (koi asal payment nahi hogi), phir Live par jayein.</p></div>';
  }

  // v1.1.13: Owner-login email alert — jab koi Owner username se login
  // try kare (PIN sahi ya ghalat) to Owner ke Gmail par foran email.
  // Gmail + App Password sirf is laptop par save hote hain
  // (<userData>/login-alert-credentials.json — data file / backup mein
  // NAHI), password kabhi wapas display nahi hota. Offline ho to email
  // queue ho jata hai aur internet aate hi bhej diya jata hai.
  function loginAlertCardHtml() {
    return '<div class="card" style="margin-top:12px"><h3>Login Alert (Email) — Owner Login ki Khabar</h3>' +
      '<p style="font-size:13px">Jab koi Owner login (Zikran Zahid) try kare — PIN sahi ho ya ghalat — to aap ke Gmail par foran email aayega (iPhone par notification). Salesman Owner login try kare to aap ko foran pata chal jayega. 5 ghalat PIN par lockout ki khabar bhi isi email mein aayegi.</p>' +
      '<p id="la-status-line" style="font-size:13px">Status: <b>check ho raha hai…</b></p>' +
      '<div class="form-row">' +
      '<label>Gmail Address * <input id="la-gmail" type="text" maxlength="80" autocomplete="off" placeholder="zikranqureshi22@gmail.com"></label>' +
      '<label>Gmail App Password * <input id="la-password" type="password" maxlength="30" autocomplete="off" placeholder="16 characters ka App Password"></label></div>' +
      '<button type="button" class="btn btn-primary" id="la-save">Login Alert Save Karein</button> ' +
      '<button type="button" class="btn" id="la-test">Test Email Bhejein</button> ' +
      '<button type="button" class="btn btn-danger" id="la-clear">Alert Band Karein</button>' +
      '<p style="font-size:12px;opacity:.75">App Password kaise banayein: Google Account kholein → Security → 2-Step Verification ON karein → App passwords → Mail select karein → 16 characters ka password milega, use yahan dalein. Ye aap ke Gmail login ka password NAHI hai — sirf is app ke liye banta hai aur kabhi bhi revoke kar sakte hain. Credentials sirf is laptop par save hote hain — backup export mein nahi aate. Email bhejne ke liye laptop par internet lazmi hai; offline ho to email queue ho jayega aur internet aate hi bhej diya jayega.</p></div>';
  }

  Screens.settings = function render(containerEl) {
    if (!isOwner()) {
      containerEl.innerHTML = '<div class="card"><h2>Access denied</h2><p>Only the Owner can change settings.</p><button class="btn" id="st-back">Back to Dashboard</button></div>';
      containerEl.querySelector('#st-back').addEventListener('click', function () { try { App.go('dashboard'); } catch (e) {} });
      return;
    }
    var st = S();
    var settings = st.settings || {};
    var low = settings.lowStockThreshold != null ? settings.lowStockThreshold : (settings.lowStockDefault != null ? settings.lowStockDefault : 10);

    containerEl.innerHTML = '<h2>Settings</h2>' +
      '<div class="card"><h3>Business Details (printed on the bill)</h3>' +
      '<div class="form-row"><label>Business Name <input id="st-name" value="' + esc(settings.businessName || 'RARA') + '"></label>' +
      '<label>Phone <input id="st-phone" value="' + esc(settings.phone || '') + '"></label></div>' +
      '<div class="form-row"><label>Address <input id="st-address" value="' + esc(settings.address || '') + '"></label></div>' +
      '<button class="btn btn-primary" id="st-save-business">Save Business Details</button></div>' +
      '<div class="card" style="margin-top:12px"><h3>Defaults</h3>' +
      '<div class="form-row"><label>Low-Stock Threshold (default) <input type="number" id="st-low" min="0" step="1" value="' + esc(low) + '"></label>' +
      '<label>Default Branch <select id="st-branch">' + (st.branches || []).map(function (b) { return '<option value="' + esc(b.id) + '"' + (String(b.id) === String(settings.defaultBranchId) ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('') + '</select></label>' +
      '<label>Session Timeout (minutes) <input type="number" id="st-timeout" min="5" max="120" step="1" value="' + esc(settings.sessionTimeoutMinutes != null ? settings.sessionTimeoutMinutes : 15) + '"></label>' +
      '<label><input type="checkbox" id="st-neg" ' + (settings.allowNegativeStock ? 'checked' : '') + '> Allow negative stock</label></div>' +
      '<div class="form-row"><label>Return Window (din) <input type="number" id="st-retwin" min="1" max="365" step="1" value="' + esc(settings.returnWindowDays != null ? settings.returnWindowDays : 7) + '"></label>' +
      '<label>Owner WhatsApp — Shift Report <input id="st-wa" type="tel" placeholder="0336 8347648" value="' + esc(settings.reportWhatsApp || '03368347648') + '"></label></div>' +
      '<p style="font-size:12px;opacity:.75">Return Window: sale ke baad itne din tak return hoga (default 7 din). Owner WhatsApp: Shift Closing Report (Daily Report) ki PDF/WhatsApp share is number par jayegi.</p>' +
      '<div style="margin-top:10px"><label style="margin:0"><input type="checkbox" id="st-live-bg" ' + (settings.liveBackground !== false ? 'checked' : '') + '> Live Background (video) — Dark theme me background video chalaye</label></div>' +
      '<p style="font-size:12px;opacity:.75">Session Timeout: itne minute tak koi activity na ho to app lock ho jayega aur PIN dobara mangega (data aur branch waisi ki waisi rehti hai). 1 minute pehle warning notice aata hai.</p>' +
      '<p style="font-size:12px;opacity:.75">Live Background: ON ho to Dark theme me video background chalta hai; OFF ho to plain dark background rehta hai aur video pause ho jata hai. Light theme me video kabhi nahi chalta.</p>' +
      '<button class="btn btn-primary" id="st-save-defaults">Save Defaults</button></div>' +
      paymentAccountsCardHtml() + jazzcashCardHtml() + loginAlertCardHtml() + backupCardHtml() + backupWhatsAppCardHtml() + printerCardHtml() + updatesCardHtml() + dataCheckHtml();

    containerEl.querySelector('#st-save-business').addEventListener('click', function () {
      var name = val('st-name', containerEl).trim();
      if (!name) { notify('Business name is required.', 'error'); return; }
      st.settings = st.settings || {};
      st.settings.businessName = name;
      st.settings.phone = val('st-phone', containerEl).trim();
      st.settings.address = val('st-address', containerEl).trim();
      save(); notify('Business details saved. They will appear on the bill.', 'success');
    });
    containerEl.querySelector('#st-save-defaults').addEventListener('click', function () {
      var lowVal = parseInt(val('st-low', containerEl), 10);
      if (isNaN(lowVal) || lowVal < 0) { notify('Low-stock threshold must be 0 or more.', 'error'); return; }
      var timeoutVal = parseInt(val('st-timeout', containerEl), 10);
      if (isNaN(timeoutVal) || timeoutVal < 5 || timeoutVal > 120) { notify('Session timeout 5 se 120 minute ke darmiyan hona chahiye.', 'error'); return; }
      // v1.1.12: Return window (1–365 din) + Owner WhatsApp number.
      var retWin = parseInt(val('st-retwin', containerEl), 10);
      if (isNaN(retWin) || retWin < 1 || retWin > 365) { notify('Return window 1 se 365 din ke darmiyan hona chahiye.', 'error'); return; }
      var waNum = val('st-wa', containerEl).replace(/[^0-9]/g, '');
      if (waNum.length < 10 || waNum.length > 13) { notify('Owner WhatsApp number theek nahi hai (10–13 digits).', 'error'); return; }
      st.settings = st.settings || {};
      st.settings.lowStockThreshold = lowVal;
      st.settings.lowStockDefault = lowVal;
      st.settings.defaultBranchId = branchIdOf(val('st-branch', containerEl)) || settings.defaultBranchId;
      st.settings.allowNegativeStock = !!containerEl.querySelector('#st-neg').checked;
      st.settings.sessionTimeoutMinutes = timeoutVal;
      st.settings.returnWindowDays = retWin;
      st.settings.reportWhatsApp = waNum;
      st.settings.liveBackground = !!containerEl.querySelector('#st-live-bg').checked;
      save(); notify('Defaults saved.', 'success');
      // The new timeout applies from the next login / activity reset.
      try { if (window.App && App.resetIdleTimer) App.resetIdleTimer(); } catch (e) { /* ignore */ }
      try { if (window.App && App.applyLiveBackground) App.applyLiveBackground(); } catch (e) { /* ignore */ }
    });
    // v1.1.12: Payment Receiving Accounts — add / delete (Owner only).
    containerEl.querySelector('#pa-add').addEventListener('click', function () {
      var method = val('pa-method', containerEl);
      var name = val('pa-name', containerEl).trim();
      var number = val('pa-number', containerEl).trim();
      if (!name) { notify('Account Naam lazmi hai.', 'error'); return; }
      if (!number) { notify('Account Number lazmi hai.', 'error'); return; }
      st.settings = st.settings || {};
      st.settings.paymentAccounts = st.settings.paymentAccounts || [];
      st.settings.paymentAccounts.push({ id: 'acc_' + Date.now().toString(36), method: method, name: name, number: number });
      save(); notify(method + ' account add ho gaya — ' + name, 'success');
      Screens.settings(containerEl);
    });
    containerEl.querySelectorAll('[data-del-acc]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-del-acc');
        var acc = ((st.settings && st.settings.paymentAccounts) || []).find(function (a) { return String(a.id) === String(id); });
        var ok = await App.confirmDialog('Account Delete Karein?', acc ? ('Ye account delete hoga: ' + acc.method + ' — ' + acc.name + ' (' + (acc.number || '') + ').') : 'Ye account delete hoga.');
        if (!ok) return;
        st.settings.paymentAccounts = (st.settings.paymentAccounts || []).filter(function (a) { return String(a.id) !== String(id); });
        save(); notify('Account delete ho gaya.', 'success');
        Screens.settings(containerEl);
      });
    });
    // v1.1.12: JazzCash merchant credentials — Save / Clear / Test.
    // Password aur Salt kabhi wapas display nahi hote (input khaali
    // rehta hai; status line sirf masked Merchant ID dikhati hai).
    // Credentials main process mein <userData>/jazzcash-credentials.json
    // mein save hote hain — data file / backup export mein NAHI.
    (function wireJazzcash() {
      var ipc = null;
      try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
      var statusEl = containerEl.querySelector('#jz-status-line');
      var envSel = containerEl.querySelector('#jz-env');
      function showStatus(state) {
        if (!statusEl) return;
        if (!state) { statusEl.innerHTML = 'Status: <b>check nahi ho saka</b>'; return; }
        if (state.configured) {
          statusEl.innerHTML = 'Status: <b>Saved hai</b> — Merchant ID ' + esc(state.merchantIdMasked || '') + ' (' + esc(state.env === 'live' ? 'Live' : 'Sandbox') + ')';
          if (envSel) envSel.value = state.env === 'live' ? 'live' : 'sandbox';
        } else {
          statusEl.innerHTML = 'Status: <b>Abhi save nahi hai</b> — JazzCash auto verify band hai, manual verify chalega';
        }
      }
      async function refreshState() {
        if (!ipc) { showStatus(null); return; }
        try { showStatus(await ipc.invoke('jazzcash-get-state')); }
        catch (e) { showStatus(null); }
      }
      refreshState();
      var saveBtn = containerEl.querySelector('#jz-save');
      if (saveBtn) saveBtn.addEventListener('click', async function () {
        if (!ipc) { notify('Masla: JazzCash save nahi ho saka', 'error'); return; }
        var mid = val('jz-merchant-id', containerEl).trim();
        var pw = val('jz-password', containerEl);
        var salt = val('jz-salt', containerEl);
        var env = val('jz-env', containerEl) === 'live' ? 'live' : 'sandbox';
        if (!mid || !pw || !salt) { notify('Merchant ID, Password aur Integrity Salt — teeno lazmi hain', 'error'); return; }
        try {
          var res = await ipc.invoke('jazzcash-save-creds', { merchantId: mid, password: pw, salt: salt, env: env });
          if (res && res.ok) {
            notify('JazzCash credentials save ho gaye (' + (env === 'live' ? 'Live' : 'Sandbox') + ') — pehle Connection Test karein', 'success');
            Screens.settings(containerEl);
          } else { notify('Masla: ' + ((res && res.error) || 'save nahi ho sake'), 'error'); }
        } catch (e) { notify('Masla: JazzCash save nahi ho sake', 'error'); }
      });
      var testBtn = containerEl.querySelector('#jz-test');
      if (testBtn) testBtn.addEventListener('click', async function () {
        if (!ipc) { notify('Masla: Test nahi ho saka', 'error'); return; }
        notify('JazzCash connection test ho raha hai…', 'info');
        try {
          var res = await ipc.invoke('jazzcash-test');
          if (res && res.ok) notify(res.message || 'JazzCash se rabta ho gaya', 'success');
          else notify('Masla: ' + ((res && res.message) || 'test nahi ho saka'), 'error');
        } catch (e) { notify('Masla: JazzCash test nahi ho saka — internet check karein', 'error'); }
      });
      var clearBtn = containerEl.querySelector('#jz-clear');
      if (clearBtn) clearBtn.addEventListener('click', async function () {
        var ok = await confirmDlg('JazzCash Credentials Hatayein?', 'Merchant ID, Password aur Integrity Salt is laptop se delete ho jayenge. Auto verify band ho jayega — manual verify chalega.');
        if (!ok) return;
        if (!ipc) { notify('Masla: Credentials hataye nahi ja sake', 'error'); return; }
        try {
          var res = await ipc.invoke('jazzcash-clear-creds');
          if (res && res.ok) { notify('JazzCash credentials hata diye gaye', 'success'); Screens.settings(containerEl); }
          else notify('Masla: Credentials hataye nahi ja sake', 'error');
        } catch (e) { notify('Masla: Credentials hataye nahi ja sake', 'error'); }
      });
    })();
    // v1.1.13: Owner-login email alert — Save / Test / Clear.
    // Gmail aur App Password kabhi wapas display nahi hote (input
    // khaali rehta hai; status line sirf masked Gmail dikhati hai).
    // Credentials main process mein <userData>/login-alert-credentials.json
    // mein save hote hain — data file / backup export mein NAHI.
    (function wireLoginAlert() {
      var ipc = null;
      try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
      var statusEl = containerEl.querySelector('#la-status-line');
      function showStatus(state) {
        if (!statusEl) return;
        if (!state) { statusEl.innerHTML = 'Status: <b>check nahi ho saka</b>'; return; }
        if (state.configured) statusEl.innerHTML = 'Status: <b>ON hai</b> — Email ' + esc(state.gmailMasked || '') + ' par jayega';
        else statusEl.innerHTML = 'Status: <b>OFF hai</b> — Owner login ki khabar email par nahi aayegi';
      }
      async function refreshState() {
        if (!ipc) { showStatus(null); return; }
        try { showStatus(await ipc.invoke('login-alert-get-state')); }
        catch (e) { showStatus(null); }
      }
      refreshState();
      var saveBtn = containerEl.querySelector('#la-save');
      if (saveBtn) saveBtn.addEventListener('click', async function () {
        if (!ipc) { notify('Masla: Login Alert save nahi ho saka', 'error'); return; }
        var gm = val('la-gmail', containerEl).trim();
        var pw = val('la-password', containerEl);
        if (!gm || !pw) { notify('Gmail address aur App Password — dono lazmi hain', 'error'); return; }
        try {
          var res = await ipc.invoke('login-alert-save-creds', { gmail: gm, appPassword: pw });
          if (res && res.ok) { notify('Login Alert save ho gaya — Test Email se check karein', 'success'); Screens.settings(containerEl); }
          else notify('Masla: ' + ((res && res.error) || 'save nahi ho sake'), 'error');
        } catch (e) { notify('Masla: Login Alert save nahi ho saka', 'error'); }
      });
      var testBtn = containerEl.querySelector('#la-test');
      if (testBtn) testBtn.addEventListener('click', async function () {
        if (!ipc) { notify('Masla: Test email nahi bheji ja saki', 'error'); return; }
        notify('Test email bheji ja rahi hai…', 'info');
        try {
          var res = await ipc.invoke('login-alert-test');
          if (res && res.ok) notify(res.message || 'Test email bhej di gayi', 'success');
          else notify('Masla: ' + ((res && res.message) || 'test email nahi bheji ja saki'), 'error');
        } catch (e) { notify('Masla: Test email nahi bheji ja saki — internet check karein', 'error'); }
      });
      var clearBtn = containerEl.querySelector('#la-clear');
      if (clearBtn) clearBtn.addEventListener('click', async function () {
        var ok = await confirmDlg('Login Alert Band Karein?', 'Gmail aur App Password is laptop se delete ho jayenge. Owner login ki email khabar band ho jayegi.');
        if (!ok) return;
        if (!ipc) { notify('Masla: Alert band nahi ho saka', 'error'); return; }
        try {
          var res = await ipc.invoke('login-alert-clear-creds');
          if (res && res.ok) { notify('Login Alert band kar diya gaya', 'success'); Screens.settings(containerEl); }
          else notify('Masla: Alert band nahi ho saka', 'error');
        } catch (e) { notify('Masla: Alert band nahi ho saka', 'error'); }
      });
    })();
    // Live Background toggle applies immediately (no need to press Save).
    containerEl.querySelector('#st-live-bg').addEventListener('change', function () {
      var on = !!containerEl.querySelector('#st-live-bg').checked;
      try {
        if (window.App && App.setLiveBackground) {
          App.setLiveBackground(on);
          notify(on ? 'Live Background ON hai — video background chal raha hai' : 'Live Background OFF hai — plain dark background', 'info');
          return;
        }
      } catch (e) { /* fall through to plain save */ }
      st.settings = st.settings || {};
      st.settings.liveBackground = on;
      save();
    });
    containerEl.querySelector('#st-backup-now').addEventListener('click', function () {
      var res = { ok: false };
      try { res = DB.backup ? DB.backup() : { ok: false }; } catch (e) { res = { ok: false, error: e && e.message ? e.message : 'Backup nahi ban saka' }; }
      if (res.ok) { notify('Backup ban gaya aur verify ho gaya — ' + (res.name || ''), 'success'); }
      else { notify('Masla: Backup nahi ban saka — ' + (res.error || 'dobara koshish karein'), 'error'); return; }
      Screens.settings(containerEl);
    });
    // v1.1.13: Daily Backup — WhatsApp (auto setting + send).
    containerEl.querySelector('#bk-save-auto').addEventListener('click', function () {
      var on = !!containerEl.querySelector('#bk-auto').checked;
      var tm = val('bk-time', containerEl).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(tm)) { notify('Backup time theek nahi hai (HH:MM, masalan 21:00).', 'error'); return; }
      st.settings = st.settings || {};
      st.settings.backup = st.settings.backup || {};
      st.settings.backup.enabled = on;
      st.settings.backup.time = tm;
      save();
      notify(on ? ('Rozana auto backup ON hai — har roz ' + tm + ' par backup banega') : 'Rozana auto backup OFF hai', 'success');
      Screens.settings(containerEl);
    });
    containerEl.querySelector('#bk-now').addEventListener('click', function () {
      var res = { ok: false };
      try { res = DB.backup ? DB.backup() : { ok: false }; } catch (e) { res = { ok: false, error: e && e.message ? e.message : 'Backup nahi ban saka' }; }
      if (res.ok) { notify('Backup ban gaya aur verify ho gaya — ' + (res.name || ''), 'success'); }
      else { notify('Masla: Backup nahi ban saka — ' + (res.error || 'dobara koshish karein'), 'error'); return; }
      Screens.settings(containerEl);
    });
    containerEl.querySelector('#bk-wa').addEventListener('click', async function () {
      try {
        if (window.App && App.sendBackupWhatsApp) {
          var res = await App.sendBackupWhatsApp();
          if (res && res.ok) Screens.settings(containerEl);
          return;
        }
      } catch (e) { /* fall through */ }
      notify('Masla: WhatsApp share shuru nahi ho saka — dobara koshish karein', 'error');
    });
    // Updates card: token save/clear, manual check, restart-to-install,
    // auto-check toggle. The token value itself is never displayed back
    // and never stored in the data file — main process keeps it in
    // <userData>/update-token.json only.
    (function wireUpdates() {
      var ipc = null;
      try { ipc = (window.App && App._updateIpc) ? App._updateIpc : require('electron').ipcRenderer; } catch (e) { ipc = null; }
      var tokenInput = containerEl.querySelector('#upd-token');
      var saveBtn = containerEl.querySelector('#upd-save-token');
      if (saveBtn) saveBtn.addEventListener('click', function () {
        var t = tokenInput ? tokenInput.value.trim() : '';
        if (!t) { notify('Pehle token dalein', 'warning'); return; }
        try { if (ipc) ipc.send('update-save-token', t); } catch (e) { notify('Masla: Token save nahi ho saka', 'error'); return; }
        if (tokenInput) tokenInput.value = '';
        notify('Token save ho gaya — ab update check chalega', 'success');
        try { if (window.App && App._refreshUpdateState) App._refreshUpdateState(); } catch (e) { /* ignore */ }
      });
      var clearBtn = containerEl.querySelector('#upd-clear-token');
      if (clearBtn) clearBtn.addEventListener('click', function () {
        try { if (ipc) ipc.send('update-clear-token'); } catch (e) { /* ignore */ }
        if (tokenInput) tokenInput.value = '';
        notify('Token hata diya gaya — update check band ho jayega jab tak naya token na dalein', 'info');
        try { if (window.App && App._refreshUpdateState) App._refreshUpdateState(); } catch (e) { /* ignore */ }
      });
      var checkBtn = containerEl.querySelector('#upd-check');
      if (checkBtn) checkBtn.addEventListener('click', function () {
        try { if (window.App && App.checkForUpdates) App.checkForUpdates(); } catch (e) { notify('Masla: Update check shuru nahi ho saka', 'error'); }
      });
      var restartBtn = containerEl.querySelector('#upd-restart');
      if (restartBtn) restartBtn.addEventListener('click', function () {
        try { if (window.App && App.installUpdate) App.installUpdate(); } catch (e) { /* ignore */ }
      });
      var autoBox = containerEl.querySelector('#upd-auto');
      if (autoBox) autoBox.addEventListener('change', function () {
        try { if (ipc) ipc.send('update-set-auto-check', !!autoBox.checked); } catch (e) { /* ignore */ }
        notify(autoBox.checked ? 'Automatic update check ON hai' : 'Automatic update check OFF hai — manual check se update karein', 'info');
      });
      try { if (window.App && App.renderUpdateStatus) App.renderUpdateStatus(); } catch (e) { /* ignore */ }
      try { if (window.App && App._refreshUpdateState) App._refreshUpdateState(); } catch (e) { /* ignore */ }
    })();
    // Printer card: load the system printer list, save the Owner's
    // pick in settings.printerName, and test-print on it. Works even
    // with no printers installed — it says so instead of crashing.
    (function wirePrinter() {
      var ipc = null;
      try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
      var sel = containerEl.querySelector('#st-printer');
      var note = containerEl.querySelector('#st-printer-note');
      if (!sel) return;
      function loadPrinters() {
        if (!ipc) { sel.innerHTML = '<option value="">Printer list nahi mil saki</option>'; return; }
        sel.innerHTML = '<option value="">Printer dhoond rahe hain…</option>';
        ipc.invoke('printer-list').then(function (list) {
          var current = '';
          try { current = (S().settings && S().settings.printerName) || ''; } catch (e) {}
          if (!list || !list.length) {
            sel.innerHTML = '<option value="">Koi printer nahi mila</option>';
            // Note is left alone on purpose: it always shows the SAVED
            // printer (if any), even when no printer is currently found
            // — e.g. the printer is off — so the Owner can still see
            // which printer the app will use.
            return;
          }
          sel.innerHTML = '<option value="">— Printer chunein —</option>' + list.map(function (p) {
            return '<option value="' + esc(p.name) + '"' + (p.name === current ? ' selected' : '') + '>' + esc(p.displayName || p.name) + (p.isDefault ? ' (Default)' : '') + '</option>';
          }).join('');
        }).catch(function () {
          sel.innerHTML = '<option value="">Printer list nahi mil saki</option>';
        });
      }
      loadPrinters();
      containerEl.querySelector('#st-refresh-printer').addEventListener('click', loadPrinters);
      containerEl.querySelector('#st-save-printer').addEventListener('click', function () {
        var v = sel.value || '';
        if (!v) { notify('Pehle printer chunein', 'warning'); return; }
        st.settings = st.settings || {};
        st.settings.printerName = v;
        save();
        notify('Printer save ho gaya — ' + v, 'success');
        if (note) note.innerHTML = 'Current printer: <b>' + esc(v) + '</b>';
      });
      containerEl.querySelector('#st-test-printer').addEventListener('click', function () {
        var current = '';
        try { current = (S().settings && S().settings.printerName) || ''; } catch (e) {}
        if (!current) { notify('Pehle printer chunein aur Save karein', 'warning'); return; }
        try {
          if (window.App && App.testPrintReceipt) { App.testPrintReceipt(); return; }
        } catch (e) { /* fall through */ }
        notify('Masla: Test print shuru nahi ho saka', 'error');
      });
    })();
    containerEl.querySelector('#st-restore').addEventListener('click', function () {
      confirmDlg('Restore Latest Backup?', 'Sab se naya backup restore hoga. Current data ki pehle aik safety backup ban jayegi, phir data backup se replace ho jayega.').then(function (ok) {
        if (!ok) return;
        var res = { ok: false };
        try { res = DB.restoreLatestBackup ? DB.restoreLatestBackup() : { ok: false, message: 'Restore available nahi hai' }; } catch (e) { res = { ok: false, message: e && e.message ? e.message : 'Restore nahi ho saka' }; }
        if (res.ok) { notify('Backup restore ho gaya — ' + (res.at || ''), 'success'); }
        else { notify('Masla: ' + (res.message || 'Restore nahi ho saka'), 'error'); return; }
        Screens.settings(containerEl);
      });
    });
    containerEl.querySelector('#st-export').addEventListener('click', function () {
      var blob = new Blob([JSON.stringify(S(), null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      var d = new Date();
      a.download = 'rara-pos-backup-' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      notify('Backup exported as a JSON file.', 'success');
    });
    var fileInput = containerEl.querySelector('#st-import-file');
    containerEl.querySelector('#st-import-btn').addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var parsed;
        try { parsed = JSON.parse(reader.result); } catch (e) { notify('That file is not valid JSON.', 'error'); return; }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.products) || !Array.isArray(parsed.branches)) {
          notify('That file does not look like a RARA POS backup (it must contain products and branches). Nothing was changed.', 'error');
          return;
        }
        confirmDlg('Import backup?', 'Import this backup? ALL current data will be replaced with the data in this file. This cannot be undone.').then(function (ok) {
          if (!ok) { fileInput.value = ''; return; }
          // Replace in place so other modules holding a reference to DB.state keep working.
          Object.keys(DB.state).forEach(function (k) { delete DB.state[k]; });
          Object.keys(parsed).forEach(function (k) { DB.state[k] = parsed[k]; });
          if (!DB.state.settings) DB.state.settings = {};
          if (DB.state.settings.sessionTimeoutMinutes == null) DB.state.settings.sessionTimeoutMinutes = 15;
          try { if (DB.buildIndexes) DB.buildIndexes(); } catch (e) { /* ignore */ }
          save();
          notify('Backup imported. All data was replaced with the file.', 'success');
          Screens.settings(containerEl);
        });
      };
      reader.onerror = function () { notify('Could not read that file.', 'error'); };
      reader.readAsText(file);
      fileInput.value = '';
    });
  };
})();
