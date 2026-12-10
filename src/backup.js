/* RARA POS — Daily Backup on WhatsApp (v1.1.13).
 *
 * User ki instruction: backup (daily ya jo bhi ho) salesman Owner ko
 * WhatsApp par bheje. Ye feature v1.1.12 mein NAHI tha.
 *
 * Design (Shift PDF WhatsApp share wala pattern, shifts.js):
 *   - Owner Settings mein Daily Backup: auto daily backup ON/OFF + time.
 *   - "WhatsApp par Bhejo" button: pehle naya verified backup banta hai
 *     (DB.backup — poora data: logins, products, stock, sales), phir
 *     file Downloads folder mein copy hoti hai (attach karna aasan ho),
 *     phir Owner ke WhatsApp number par wa.me summary text khulta hai.
 *     File wa.me link se attach NAHI hoti — Downloads folder se khud
 *     attach karni hoti hai (PDF share ka bhi yahi pattern hai).
 *   - Salesman dashboard par bhi yehi button hai — salesman backup
 *     bana kar Owner (0336 8347648) ko bhej sakta hai.
 *   - Auto backup: app khula ho (login ki zaroorat nahi) to set time
 *     par khud backup ban jata hai — rozana aik dafa.
 *   - Data bilkul nahi badalta: products, stock, prices, logins, sales
 *     history sab waisi hi rehti hain. Backup file wohi JSON hoti hai
 *     jo pehle se banti thi (Export / auto-backup) — koi naya format
 *     nahi, koi naya data nahi.
 *   - Summary text mein sirf counts aur totals hote hain — cost,
 *     profit, PIN, credentials ya CNIC kabhi nahi aate (salesman bhi
 *     yehi text bhejta hai, is liye text mein cost/profit nahi).
 */
(function () {
'use strict';

let DB;
try { DB = require('./db.js'); } catch (e) { try { DB = require('./src/db.js'); } catch (e2) { DB = null; } }

function normalizeWaNumber(raw) {
  // shifts.js waNumber() wala pattern: 0336... -> 92336..., +92... -> 92...
  const d = String(raw == null ? '' : raw).replace(/\D/g, '');
  if (d.length >= 11 && d.indexOf('92') === 0) return d;
  if (d.length === 11 && d.charAt(0) === '0') return '92' + d.slice(1);
  if (d.length === 10) return '92' + d;
  return d;
}

function backupDefaults() {
  return { enabled: false, time: '21:00', lastAutoAt: null, lastSentAt: null, lastSentFile: null };
}

function getBackupSettings(state) {
  const d = backupDefaults();
  const s = state && state.settings && state.settings.backup;
  if (!s || typeof s !== 'object') return d;
  if (typeof s.enabled === 'boolean') d.enabled = s.enabled;
  if (typeof s.time === 'string' && isValidBackupTime(s.time)) d.time = s.time;
  if (typeof s.lastAutoAt === 'string' || s.lastAutoAt === null) d.lastAutoAt = s.lastAutoAt || null;
  if (typeof s.lastSentAt === 'string' || s.lastSentAt === null) d.lastSentAt = s.lastSentAt || null;
  if (typeof s.lastSentFile === 'string' || s.lastSentFile === null) d.lastSentFile = s.lastSentFile || null;
  return d;
}

function isValidBackupTime(t) {
  return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}

function dayKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d)) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function shouldAutoBackupNow(settings, now) {
  // settings: getBackupSettings() ka result. now: Date (default: abhi).
  // True sirf tab jab: auto ON ho, set time aaj guzar chuka ho, aur aaj
  // ka auto backup pehle se na bana ho (lastAutoAt aaj ki date na ho).
  const s = settings || backupDefaults();
  if (!s.enabled) return false;
  if (!isValidBackupTime(s.time)) return false;
  const at = now instanceof Date ? now : new Date();
  if (isNaN(at)) return false;
  const parts = s.time.split(':');
  const target = new Date(at.getFullYear(), at.getMonth(), at.getDate(), Number(parts[0]), Number(parts[1]), 0, 0);
  if (at.getTime() < target.getTime()) return false;
  if (s.lastAutoAt && String(s.lastAutoAt).slice(0, 10) === dayKey(at)) return false;
  return true;
}

function backupFileNameFor(date) {
  const d = date instanceof Date ? date : new Date(date);
  return 'rara-pos-backup-' + dayKey(isNaN(d) ? new Date() : d) + '.json';
}

function fmtDateTime(iso) {
  try {
    return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || ''); }
}

function buildBackupSummary(state, backup) {
  // backup: { name, at } (DB.backup() ka result). Summary mein sirf
  // counts/totals — cost, profit, PIN, credentials ya CNIC nahi.
  const st = state || {};
  const sales = (st.sales || []).filter(function (s) {
    const t = String(s.status || '').toLowerCase();
    return t !== 'cancelled' && t !== 'canceled';
  });
  const today = dayKey(new Date());
  const todaySales = sales.filter(function (s) {
    const d = String(s.createdAt || s.date || s.timestamp || s.time || '').slice(0, 10);
    return d === today;
  });
  function netTotal(s) {
    const total = Number(s.total) || 0;
    const refund = (s.returns || []).reduce(function (a, r) { return a + (Number(r.refund) || 0); }, 0);
    return Math.max(0, total - refund);
  }
  const todayNet = todaySales.reduce(function (a, s) { return a + netTotal(s); }, 0);
  const fileName = (backup && backup.name) || backupFileNameFor(new Date());
  const at = (backup && backup.at) || new Date().toISOString();
  const lines = [];
  lines.push('RARA POS — Daily Backup');
  lines.push('Date: ' + fmtDateTime(at));
  lines.push('Branch: ' + ((st.branches || []).map(function (b) { return b.name; }).join(', ') || 'RARA'));
  lines.push('------------------------------');
  lines.push('Products: ' + (st.products || []).length + ' | Logins: ' + (st.appUsers || []).length);
  lines.push('Total Sales: ' + sales.length + ' bill(s)');
  lines.push('Aaj ki Sales: ' + todaySales.length + ' bill(s) — Rs ' + Math.round(todayNet).toLocaleString('en-US'));
  lines.push('Backup file: ' + fileName);
  lines.push('------------------------------');
  lines.push('File Downloads folder mein hai — is message ke saath attach kar ke bhejein.');
  return lines.join('\n');
}

function backupWaUrl(number, text) {
  return 'https://wa.me/' + normalizeWaNumber(number) + '?text=' + encodeURIComponent(text);
}

// WhatsApp par backup bhejo — Owner aur Salesman dono ke liye aik hi flow.
// deps (tests ke liye inject kiye ja sakte hain; renderer mein asal
// modules istemal hote hain):
//   { DB, ipc, notify, getOwnerNumber, save, now }
// Returns { ok, fileName, path, url } ya { ok: false, error }.
async function sendBackupWhatsApp(deps) {
  const d = deps || {};
  const db = d.DB || DB;
  const ipc = d.ipc || null;
  const notify = typeof d.notify === 'function' ? d.notify : function () {};
  const now = d.now instanceof Date ? d.now : new Date();
  function fail(msg) { notify(msg, 'error'); return { ok: false, error: msg }; }
  if (!db || typeof db.backup !== 'function') return fail('Backup system available nahi hai — dobara koshish karein');
  let res;
  try { res = db.backup(); } catch (e) { res = { ok: false, error: 'Backup nahi ban saka' }; }
  if (!res || !res.ok) return fail('Backup nahi ban saka — ' + ((res && res.error) || 'dobara koshish karein'));
  // File Downloads folder mein copy karein taake WhatsApp mein attach
  // karna aasan ho (backup folder app-data ke andar chhupa hota hai).
  let fileName = res.name || backupFileNameFor(now);
  let filePath = res.path || '';
  if (ipc) {
    try {
      const copied = await Promise.race([
        ipc.invoke('backup-copy-to-downloads', { path: res.path, fileName: fileName }),
        new Promise(function (resolve) { setTimeout(function () { resolve({ ok: false, error: 'timeout' }); }, 30000); })
      ]);
      if (copied && copied.ok) { fileName = copied.fileName || fileName; filePath = copied.path || filePath; }
      else return fail('Backup ban gaya, lekin Downloads folder mein copy nahi ho saka — ' + ((copied && copied.error) || 'dobara koshish karein'));
    } catch (e) {
      return fail('Backup ban gaya, lekin Downloads folder mein copy nahi ho saka — dobara koshish karein');
    }
  }
  const st = db.state || {};
  const ownerNumber = typeof d.getOwnerNumber === 'function' ? d.getOwnerNumber() : String((st.settings && st.settings.reportWhatsApp) || '03368347648');
  const text = buildBackupSummary(st, { name: fileName, at: now.toISOString() });
  const url = backupWaUrl(ownerNumber, text);
  if (ipc) {
    try { await ipc.invoke('open-external', { url: url }); }
    catch (e) {
      try { if (typeof window !== 'undefined' && window.open) window.open(url, '_blank'); } catch (e2) { return fail('WhatsApp link nahi khula — dobara koshish karein'); }
    }
  } else if (typeof window !== 'undefined' && window.open) {
    window.open(url, '_blank');
  }
  // Last sent record karein (Settings mein dikhega).
  try {
    st.settings = st.settings || {};
    const cur = getBackupSettings(st);
    cur.lastSentAt = now.toISOString();
    cur.lastSentFile = fileName;
    st.settings.backup = cur;
    if (typeof d.save === 'function') d.save();
    else if (db && typeof db.save === 'function') db.save();
  } catch (e) { /* record na ho to bhi send ho gaya — ignore */ }
  notify('WhatsApp khul gayi — backup file Downloads folder mein hai, attach kar ke Owner ko bhejein', 'info');
  return { ok: true, fileName: fileName, path: filePath, url: url };
}

// Auto daily backup watcher — app khula ho to set time par khud backup
// banata hai (login ki zaroorat nahi). Har minute check karta hai.
// deps: { DB, notify, intervalMs, nowFn, save }. Returns stop function.
function startAutoBackupWatcher(deps) {
  const d = deps || {};
  const db = d.DB || DB;
  if (!db || typeof db.backup !== 'function') return function () {};
  const intervalMs = Number(d.intervalMs) || 60000;
  const nowFn = typeof d.nowFn === 'function' ? d.nowFn : function () { return new Date(); };
  const notify = typeof d.notify === 'function' ? d.notify : function () {};
  function tick() {
    try {
      const st = db.state || {};
      const settings = getBackupSettings(st);
      if (!shouldAutoBackupNow(settings, nowFn())) return;
      const res = db.backup();
      if (res && res.ok) {
        st.settings = st.settings || {};
        const cur = getBackupSettings(st);
        cur.lastAutoAt = dayKey(nowFn());
        st.settings.backup = cur;
        if (typeof d.save === 'function') d.save();
        else if (typeof db.save === 'function') db.save();
        notify('Daily backup ban gaya — ' + (res.name || ''), 'success');
      }
    } catch (e) { /* auto backup kabhi app ko nahi rokta */ }
  }
  tick();
  const id = setInterval(tick, intervalMs);
  return function stop() { try { clearInterval(id); } catch (e) { /* ignore */ } };
}

// Renderer wiring — window.App par expose karein (Salesman dashboard
// aur Settings card dono yahi function istemal karte hain).
if (typeof window !== 'undefined' && window.App) {
  try {
    window.App.sendBackupWhatsApp = function () {
      let ipc = null;
      try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
      return sendBackupWhatsApp({
        DB: DB,
        ipc: ipc,
        notify: function (m, t) { try { window.App.notify(m, t); } catch (e) { /* ignore */ } },
        save: function () { try { if (window.App && window.App.save) window.App.save(); } catch (e) { /* ignore */ } }
      });
    };
    window.App.startBackupWatcher = function () {
      return startAutoBackupWatcher({
        DB: DB,
        notify: function (m, t) { try { if (window.App && window.App.user) window.App.notify(m, t); } catch (e) { /* ignore */ } },
        save: function () { try { if (window.App && window.App.save) window.App.save(); } catch (e) { /* ignore */ } }
      });
    };
  } catch (e) { /* wiring is optional in tests */ }
}

// Expose pure helpers for testing (node).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeWaNumber: normalizeWaNumber,
    backupDefaults: backupDefaults,
    getBackupSettings: getBackupSettings,
    isValidBackupTime: isValidBackupTime,
    shouldAutoBackupNow: shouldAutoBackupNow,
    backupFileNameFor: backupFileNameFor,
    buildBackupSummary: buildBackupSummary,
    backupWaUrl: backupWaUrl,
    sendBackupWhatsApp: sendBackupWhatsApp,
    startAutoBackupWatcher: startAutoBackupWatcher
  };
}
})();
