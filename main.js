// RARA POS — Electron main process.
// Local-only offline desktop app. No remote content is ever loaded:
// the window only loads the bundled local index.html.
const { app, BrowserWindow, Menu, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Self auto-update (electron-updater, GitHub provider).
// The repo is PRIVATE, so GitHub Releases cannot be downloaded without
// authentication. The Owner pastes a read-only fine-grained token ONCE in
// the app (Settings > Updates); it is stored ONLY here, in a file inside
// the app-data folder — never in the repo, never in code, never in logs.
// The token is a fine-grained PAT with read-only access to this one repo
// (Contents: Read-only) and can be revoked/rotated anytime on GitHub.
// Without a token, update checks fail gracefully with a Roman Urdu
// notice telling the Owner the token is needed — never a crash.
// ---------------------------------------------------------------------------
const UPDATE_OWNER = 'zikranqureshi22';
const UPDATE_REPO = 'rara-pos-desktop';
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (e) { autoUpdater = null; }
// JazzCash merchant auto-verification (v1.1.12): pure module, no DOM.
let JazzCash = null;
try { JazzCash = require('./src/jazzcash.js'); } catch (e) { JazzCash = null; }
let mainWin = null;
let updateStateCache = { autoCheck: true, lastCheck: null, status: 'idle', downloadedVersion: null };
let lastProgressBucket = -1;

function updateTokenPath() { return path.join(app.getPath('userData'), 'update-token.json'); }
function updateStatePath() { return path.join(app.getPath('userData'), 'update-state.json'); }
function readUpdateToken() {
  try {
    const raw = fs.readFileSync(updateTokenPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const t = parsed && typeof parsed.token === 'string' ? parsed.token.trim() : '';
    return t || null;
  } catch (e) { return null; }
}
function writeUpdateToken(token) {
  fs.writeFileSync(updateTokenPath(), JSON.stringify({ token }), 'utf8');
}
function clearUpdateToken() {
  try { fs.unlinkSync(updateTokenPath()); } catch (e) { /* already gone */ }
}
function readUpdateState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(updateStatePath(), 'utf8'));
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.autoCheck === 'boolean') updateStateCache.autoCheck = parsed.autoCheck;
      if (parsed.lastCheck) updateStateCache.lastCheck = parsed.lastCheck;
    }
  } catch (e) { /* first run — defaults stand */ }
  return updateStateCache;
}
function writeUpdateState() {
  try { fs.writeFileSync(updateStatePath(), JSON.stringify({ autoCheck: updateStateCache.autoCheck, lastCheck: updateStateCache.lastCheck }), 'utf8'); } catch (e) { /* ignore */ }
}
function sendUpdateEvent(evt) {
  // evt carries only a type + safe fields (version, percent, message) —
  // the token is never put in an event or a log line.
  try { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('update-event', evt); } catch (e) { /* ignore */ }
}
function setUpdateStatus(status) {
  updateStateCache.status = status;
  if (status === 'downloaded' || status === 'available' || status === 'none' || status === 'error' || status === 'no-token') {
    updateStateCache.lastCheck = new Date().toISOString();
    writeUpdateState();
  }
  sendUpdateEvent({ type: 'status', status, version: updateStateCache.downloadedVersion, lastCheck: updateStateCache.lastCheck });
}
function configureUpdaterFeed() {
  if (!autoUpdater) return false;
  const token = readUpdateToken();
  if (!token) return false;
  try {
    autoUpdater.setFeedURL({ provider: 'github', owner: UPDATE_OWNER, repo: UPDATE_REPO, private: true, token });
    return true;
  } catch (e) { return false; }
}
function checkForUpdates(manual) {
  // Order matters: the token question is answered first, so a manual
  // check with no token saved always explains that clearly — even in a
  // development run, where the packaged-app check below would stop it.
  if (!autoUpdater) {
    setUpdateStatus('error');
    sendUpdateEvent({ type: 'error', message: 'Update system available nahi hai — dobara install karein' });
    return;
  }
  if (!readUpdateToken()) {
    setUpdateStatus('no-token');
    sendUpdateEvent({ type: 'no-token', message: 'Update ke liye token chahiye — Settings > Updates me GitHub token dalein' });
    return;
  }
  if (!app.isPackaged) {
    setUpdateStatus('error');
    sendUpdateEvent({ type: 'error', message: 'Ye development run hai — update check sirf install ki hui app me chalta hai' });
    return;
  }
  if (!configureUpdaterFeed()) {
    setUpdateStatus('error');
    sendUpdateEvent({ type: 'error', message: 'Update check shuru nahi ho saka — dobara koshish karein' });
    return;
  }
  updateStateCache.status = 'checking';
  sendUpdateEvent({ type: 'status', status: 'checking', lastCheck: updateStateCache.lastCheck });
  lastProgressBucket = -1;
  autoUpdater.checkForUpdates().catch(() => {
    // Errors are also reported through the 'error' event below; this
    // catch only stops an unhandled rejection from escaping.
  });
}
function setupAutoUpdater() {
  if (!autoUpdater) return;
  readUpdateState();
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('update-available', (info) => {
    updateStateCache.downloadedVersion = null;
    setUpdateStatus('available');
    sendUpdateEvent({ type: 'available', version: info && info.version ? String(info.version) : '' });
  });
  autoUpdater.on('update-not-available', () => {
    setUpdateStatus('none');
    sendUpdateEvent({ type: 'none', message: 'App pehle se latest version par hai' });
  });
  autoUpdater.on('download-progress', (p) => {
    const pct = Math.round((p && p.percent) || 0);
    const bucket = Math.floor(pct / 10);
    if (bucket === lastProgressBucket) return; // one notice per 10% step
    lastProgressBucket = bucket;
    sendUpdateEvent({ type: 'progress', percent: pct });
  });
  autoUpdater.on('update-downloaded', (info) => {
    updateStateCache.downloadedVersion = info && info.version ? String(info.version) : '';
    setUpdateStatus('downloaded');
    sendUpdateEvent({ type: 'downloaded', version: updateStateCache.downloadedVersion });
  });
  autoUpdater.on('error', (err) => {
    // Never surface raw errors (they can contain URLs/paths); the
    // renderer shows a short Roman Urdu notice instead.
    setUpdateStatus('error');
    const msg = (err && err.message) || '';
    const friendly = /404|not found/i.test(msg)
      ? 'Update nahi mila — token check karein (Settings > Updates)'
      : /ENOTFOUND|ECONN|network|offline/i.test(msg)
        ? 'Internet nahi hai — connection check kar ke dobara koshish karein'
        : 'Update check nahi ho saka — dobara koshish karein';
    sendUpdateEvent({ type: 'error', message: friendly });
  });
  ipcMain.handle('update-get-state', () => ({
    version: app.getVersion(),
    hasToken: !!readUpdateToken(),
    autoCheck: updateStateCache.autoCheck,
    lastCheck: updateStateCache.lastCheck,
    status: updateStateCache.status,
    downloadedVersion: updateStateCache.downloadedVersion,
    packaged: app.isPackaged,
  }));
  ipcMain.on('update-check-now', () => checkForUpdates(true));
  ipcMain.on('update-save-token', (_e, token) => {
    if (typeof token === 'string' && token.trim()) { writeUpdateToken(token.trim()); configureUpdaterFeed(); }
  });
  ipcMain.on('update-clear-token', () => { clearUpdateToken(); });
  ipcMain.on('update-set-auto-check', (_e, on) => {
    updateStateCache.autoCheck = !!on;
    writeUpdateState();
  });
  ipcMain.on('update-quit-install', () => {
    try { if (autoUpdater) autoUpdater.quitAndInstall(false, true); } catch (e) { /* ignore */ }
  });
}

// ---------------------------------------------------------------------------
// JazzCash merchant auto-verification (v1.1.12).
// The merchant credentials (Merchant ID, Password, Integrity Salt) live
// ONLY here, in <userData>/jazzcash-credentials.json — never in the
// data file (so a JSON backup export cannot leak them), never in a log,
// never in an event. The renderer only ever receives a safe state
// (configured? environment? masked merchant id) and sends payment
// parameters (amount, customer mobile, CNIC last 6, txn ref); the
// signing and the JazzCash API calls happen HERE, in main. These are
// NOT the Owner's JazzCash wallet PIN or account password — money only
// moves when the CUSTOMER approves on their own phone with their MPIN.
// ---------------------------------------------------------------------------
function jazzcashCredsPath() { return path.join(app.getPath('userData'), 'jazzcash-credentials.json'); }
function readJazzcashCreds() {
  try {
    const parsed = JSON.parse(fs.readFileSync(jazzcashCredsPath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const merchantId = typeof parsed.merchantId === 'string' ? parsed.merchantId.trim() : '';
    const password = typeof parsed.password === 'string' ? parsed.password : '';
    const salt = typeof parsed.salt === 'string' ? parsed.salt : '';
    const env = parsed.env === 'live' ? 'live' : 'sandbox';
    if (!merchantId || !password || !salt) return null;
    return { merchantId, password, salt, env };
  } catch (e) { return null; }
}
function writeJazzcashCreds(creds) {
  fs.writeFileSync(jazzcashCredsPath(), JSON.stringify({
    merchantId: String(creds.merchantId).trim(),
    password: String(creds.password),
    salt: String(creds.salt),
    env: creds.env === 'live' ? 'live' : 'sandbox'
  }), 'utf8');
}
function clearJazzcashCreds() {
  try { fs.unlinkSync(jazzcashCredsPath()); } catch (e) { /* already gone */ }
}
function sendJazzcashEvent(evt) {
  // evt carries only a type + safe fields (saleId, txnRefNo, ref,
  // message) — credentials are never put in an event.
  try { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('jazzcash-event', evt); } catch (e) { /* ignore */ }
}
// One active JazzCash payment flow per sale (saleId -> { cancelled }).
const jazzcashActive = new Map();
function setupJazzcashIpc() {
  if (!JazzCash) return;
  ipcMain.handle('jazzcash-get-state', () => {
    const creds = readJazzcashCreds();
    return JazzCash.safeCredsState(creds);
  });
  ipcMain.handle('jazzcash-save-creds', (_e, payload) => {
    try {
      const p = payload || {};
      const merchantId = typeof p.merchantId === 'string' ? p.merchantId.trim() : '';
      const password = typeof p.password === 'string' ? p.password : '';
      const salt = typeof p.salt === 'string' ? p.salt : '';
      const env = p.env === 'live' ? 'live' : 'sandbox';
      if (!merchantId) return { ok: false, error: 'Merchant ID lazmi hai' };
      if (!password) return { ok: false, error: 'Merchant Password lazmi hai' };
      if (!salt) return { ok: false, error: 'Integrity Salt lazmi hai' };
      writeJazzcashCreds({ merchantId, password, salt, env });
      return { ok: true, state: JazzCash.safeCredsState(readJazzcashCreds()) };
    } catch (e) { return { ok: false, error: 'Credentials save nahi ho sake' }; }
  });
  ipcMain.handle('jazzcash-clear-creds', () => {
    try { clearJazzcashCreds(); return { ok: true }; } catch (e) { return { ok: false, error: 'Credentials hataye nahi ja sake' }; }
  });
  // Harmless connection test (inquiry only — never moves money).
  ipcMain.handle('jazzcash-test', async () => {
    const creds = readJazzcashCreds();
    if (!creds) return { ok: false, message: 'Pehle JazzCash Merchant credentials save karein' };
    try { return await JazzCash.testConnection(creds); }
    catch (e) { return { ok: false, reachable: false, authOk: false, message: 'JazzCash se rabta nahi ho saka — internet check karein' }; }
  });
  // One-shot status re-check for a sale (salesman "Dobara Check Karein").
  ipcMain.handle('jazzcash-inquire', async (_e, payload) => {
    const creds = readJazzcashCreds();
    if (!creds) return { ok: false, message: 'JazzCash credentials save nahi hain' };
    const txnRefNo = String((payload && payload.txnRefNo) || '').trim();
    if (!txnRefNo) return { ok: false, message: 'Transaction reference nahi mila' };
    try {
      const resp = await JazzCash.inquireTransaction(creds, txnRefNo);
      const hashOk = JazzCash.verifyResponseHash(resp, creds.salt);
      const c = JazzCash.classifyInquiry(resp, hashOk);
      return { ok: true, status: c.status, code: c.code, message: c.message, ref: JazzCash.retrievalRef(resp) };
    } catch (e) {
      return { ok: false, message: 'JazzCash se rabta nahi ho saka — internet check karein' };
    }
  });
  // Start the auto-verify flow for a sale. Long-running (up to ~3
  // min); progress arrives as 'jazzcash-event' messages. The renderer
  // owns the sale record — main only talks to JazzCash and reports.
  ipcMain.on('jazzcash-start', (_e, payload) => {
    const p = payload || {};
    const saleId = String(p.saleId || '');
    const txnRefNo = String(p.txnRefNo || '').trim();
    const mobile = JazzCash.normalizeMobile(p.mobile || '');
    const cnic = JazzCash.validateCnicLast6(p.cnicLast6 || '');
    const amountPaisa = Math.round(Number(p.amountPaisa) || 0);
    if (!saleId || !txnRefNo || !mobile.ok || !cnic.ok || amountPaisa <= 0) {
      sendJazzcashEvent({ type: 'failed', saleId, txnRefNo, status: 'failed', message: 'JazzCash request ke liye number ya CNIC theek nahi hai' });
      return;
    }
    const creds = readJazzcashCreds();
    if (!creds) {
      sendJazzcashEvent({ type: 'failed', saleId, txnRefNo, status: 'failed', message: 'JazzCash credentials save nahi hain — Settings mein add karein' });
      return;
    }
    if (jazzcashActive.has(saleId)) return; // already running for this sale
    const job = { cancelled: false };
    jazzcashActive.set(saleId, job);
    const params = {
      txnRefNo: txnRefNo,
      amountPaisa: amountPaisa,
      mobileNumber: mobile.value,
      cnicLast6: cnic.value,
      billRef: String(p.billNo || txnRefNo),
      description: 'RARA POS Bill ' + String(p.billNo || txnRefNo),
      subMerchantName: 'RARA'
    };
    JazzCash.runJazzcashPayment(creds, params, {
      emit: (ev) => { sendJazzcashEvent(Object.assign({ saleId: saleId, txnRefNo: txnRefNo }, ev)); },
      isCancelled: () => job.cancelled || !mainWin || mainWin.isDestroyed()
    }).catch(() => {
      sendJazzcashEvent({ type: 'failed', saleId, txnRefNo, status: 'failed', message: 'JazzCash se rabta nahi ho saka — internet check karein' });
    }).finally(() => { jazzcashActive.delete(saleId); });
  });
  ipcMain.on('jazzcash-cancel', (_e, payload) => {
    const job = jazzcashActive.get(String((payload && payload.saleId) || ''));
    if (job) job.cancelled = true;
  });
}

// ---------------------------------------------------------------------------
// Owner-login email alert (v1.1.13).
// Jab koi Owner username se login try kare (PIN sahi ya ghalat), POS
// Owner ke Gmail par foran email bhejta hai (iPhone notification).
// Credentials (Gmail + App Password) sirf <userData>/
// login-alert-credentials.json mein hain — kabhi data file, backup,
// bill ya PDF mein nahi. Offline ho to alert queue file mein save ho
// jata hai aur internet aate hi bhej diya jata hai. Login kabhi email
// ka wait nahi karta (renderer ipc.send, fire-and-forget).
// ---------------------------------------------------------------------------
let LoginAlert = null;
try { LoginAlert = require('./src/login-alert.js'); } catch (e) { LoginAlert = null; }
function loginAlertCredsPath() { return path.join(app.getPath('userData'), 'login-alert-credentials.json'); }
function loginAlertQueuePath() { return path.join(app.getPath('userData'), 'login-alert-queue.json'); }
function readLoginAlertCreds() {
  try {
    const parsed = JSON.parse(fs.readFileSync(loginAlertCredsPath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const gmail = typeof parsed.gmail === 'string' ? parsed.gmail.trim().toLowerCase() : '';
    const appPassword = typeof parsed.appPassword === 'string' ? parsed.appPassword.replace(/\s+/g, '') : '';
    if (!gmail || !appPassword) return null;
    return { gmail, appPassword };
  } catch (e) { return null; }
}
function writeLoginAlertCreds(creds) {
  fs.writeFileSync(loginAlertCredsPath(), JSON.stringify({
    gmail: String(creds.gmail).trim().toLowerCase(),
    appPassword: String(creds.appPassword).replace(/\s+/g, '')
  }), 'utf8');
}
function clearLoginAlertCreds() {
  try { fs.unlinkSync(loginAlertCredsPath()); } catch (e) { /* already gone */ }
}
function loginAlertSafeState() {
  const creds = readLoginAlertCreds();
  if (!creds) return { configured: false, gmailMasked: '' };
  return { configured: true, gmailMasked: LoginAlert ? LoginAlert.maskGmail(creds.gmail) : creds.gmail };
}
async function flushLoginAlertQueue() {
  if (!LoginAlert) return { sent: 0, remaining: 0 };
  const creds = readLoginAlertCreds();
  if (!creds) return { sent: 0, remaining: 0 };
  try {
    return await LoginAlert.flushQueue(loginAlertQueuePath(), async (item) => {
      return LoginAlert.sendLoginAlert({ creds, alert: item, queuePath: null });
    });
  } catch (e) { return { sent: 0, remaining: 0 }; }
}
async function handleLoginAlert(payload) {
  if (!LoginAlert) return;
  const alert = payload || {};
  // Pehle purani queued emails bhejne ki koshish karein, phir nayi.
  try { await flushLoginAlertQueue(); } catch (e) { /* ignore */ }
  const creds = readLoginAlertCreds();
  if (!creds) return; // feature OFF — kuch nahi karna
  try {
    await LoginAlert.sendLoginAlert({ creds, alert, queuePath: loginAlertQueuePath() });
  } catch (e) { /* sendLoginAlert khud queue karta hai — kabhi crash nahi */ }
}
function setupLoginAlertIpc() {
  if (!LoginAlert) return;
  ipcMain.handle('login-alert-get-state', () => loginAlertSafeState());
  ipcMain.handle('login-alert-save-creds', (_e, payload) => {
    try {
      const p = payload || {};
      const v = LoginAlert.validateGmail(p.gmail || '');
      if (!v.ok) return { ok: false, error: v.error };
      const pw = String(p.appPassword || '').replace(/\s+/g, '');
      if (!pw) return { ok: false, error: 'Gmail App Password lazmi hai' };
      if (pw.length !== 16) return { ok: false, error: 'App Password 16 characters ka hota hai — poora dalein (space ke baghair bhi chalega)' };
      writeLoginAlertCreds({ gmail: v.value, appPassword: pw });
      return { ok: true, state: loginAlertSafeState() };
    } catch (e) { return { ok: false, error: 'Credentials save nahi ho sake' }; }
  });
  ipcMain.handle('login-alert-clear-creds', () => {
    try { clearLoginAlertCreds(); return { ok: true }; } catch (e) { return { ok: false, error: 'Credentials hataye nahi ja sake' }; }
  });
  ipcMain.handle('login-alert-test', async () => {
    const creds = readLoginAlertCreds();
    if (!creds) return { ok: false, message: 'Pehle Gmail aur App Password save karein' };
    try {
      await LoginAlert.sendSmtpMail({
        user: creds.gmail, pass: creds.appPassword,
        from: creds.gmail, to: creds.gmail,
        subject: 'RARA POS - Login Alert Test',
        text: 'Ye test email hai - RARA POS ka Owner Login Alert kaam kar raha hai.\n\nAgar ye email aap ko mila hai to setting theek hai: jab koi Owner login try karega to aap ko foran email aayega.'
      });
      return { ok: true, message: 'Test email bhej di gayi - Gmail check karein' };
    } catch (e) {
      const msg = String((e && e.message) || '');
      if (/password|AUTH|535/i.test(msg)) return { ok: false, message: 'App Password reject ho gaya - App Password dobara check karein (16 characters, space ke baghair)' };
      if (/timeout|ECONN|ENOTFOUND|network/i.test(msg)) return { ok: false, message: 'Internet nahi hai - connection check kar ke dobara koshish karein' };
      return { ok: false, message: 'Test email nahi bheji ja saki - dobara koshish karein' };
    }
  });
  // Fire-and-forget: renderer login ka wait nahi karta.
  ipcMain.on('login-alert', (_e, payload) => { handleLoginAlert(payload); });
  // Queue flush: app start ke thodi der baad + har 5 minute.
  setTimeout(() => { flushLoginAlertQueue(); }, 15000);
  setInterval(() => { flushLoginAlertQueue(); }, 5 * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Thermal receipt printing (v1.1.2): the printed receipt must be exactly one
// page whose length matches the bill content. CSS alone cannot do that
// (measured: @page size:80mm auto is invalid in Blink, and a square 80mm
// page splits a 3-item bill across 2 pages mid-bill). So the renderer
// measures the rendered receipt height and the main process prints it with
// Electron's pageSize option — 72mm wide (v1.1.3), content height, one copy, no
// margins. The token/auto-update code above is untouched.
// ---------------------------------------------------------------------------
ipcMain.handle('printer-list', async () => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return [];
    const printers = await mainWin.webContents.getPrintersAsync();
    return (printers || []).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
  } catch (e) { return []; }
});

// v1.1.12: Shift/Daily PDF report — renderer se bheja gaya print-
// friendly HTML aik chhupi window mein load karke PDF banata hai aur
// Downloads folder mein save karta hai. Returns { ok, path } ya
// { ok: false, error }.
ipcMain.handle('save-report-pdf', async (_event, payload) => {
  let win = null;
  try {
    const fileName = String((payload && payload.fileName) || 'RARA-Shift-Report.pdf').replace(/[\\/:*?"<>|]/g, '-');
    const html = String((payload && payload.html) || '');
    if (!html) return { ok: false, error: 'Report khaali hai' };
    win = new BrowserWindow({
      show: false, width: 794, height: 1123,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await win.webContents.printToPDF({
      printBackground: true, pageSize: 'A4',
      // printToPDF margins are in INCHES (12mm ≈ 0.5in); bigger
      // values than the page itself throw "margins must be less than
      // or equal to pageSize".
      margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 }
    });
    const downloadsDir = app.getPath('downloads');
    try { fs.mkdirSync(downloadsDir, { recursive: true }); } catch (e) { /* dir already exists */ }
    const outPath = path.join(downloadsDir, fileName);
    fs.writeFileSync(outPath, pdf);
    return { ok: true, path: outPath };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'PDF nahi ban saki' };
  } finally {
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* ignore */ }
  }
});

// v1.1.13: Daily Backup — WhatsApp share. Naya verified backup
// Downloads folder mein copy karta hai taake WhatsApp mein attach
// karna aasan ho (backup folder app-data ke andar chhupa hota hai).
// Returns { ok, path, fileName } ya { ok: false, error }.
ipcMain.handle('backup-copy-to-downloads', async (_event, payload) => {
  try {
    const srcPath = String((payload && payload.path) || '');
    if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: 'Backup file nahi mili' };
    const fileName = String((payload && payload.fileName) || '').replace(/[\\/:*?"<>|]/g, '-')
      || ('rara-pos-backup-' + new Date().toISOString().slice(0, 10) + '.json');
    if (!fileName.endsWith('.json')) return { ok: false, error: 'Backup file ka naam theek nahi hai' };
    const downloadsDir = app.getPath('downloads');
    try { fs.mkdirSync(downloadsDir, { recursive: true }); } catch (e) { /* dir already exists */ }
    const dest = path.join(downloadsDir, fileName);
    fs.copyFileSync(srcPath, dest);
    // Verify the copy parses — a backup that cannot be read is useless.
    JSON.parse(fs.readFileSync(dest, 'utf8'));
    return { ok: true, path: dest, fileName: fileName };
  } catch (e) {
    return { ok: false, error: 'Backup file copy nahi ho saki' };
  }
});

// v1.1.12: WhatsApp share — sirf wa.me link kholta hai (file attach
// nahi hoti; PDF Downloads folder se khud attach karni hoti hai).
ipcMain.handle('open-external', async (_event, payload) => {
  try {
    const url = String((payload && payload.url) || '');
    if (!url.startsWith('https://wa.me/')) return { ok: false, error: 'Sirf WhatsApp link khul sakta hai' };
    await shell.openExternal(url);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'Link nahi khula' };
  }
});

ipcMain.handle('show-item-in-folder', async (_event, payload) => {
  try {
    const filePath = String((payload && payload.path) || '');
    if (!filePath) return { ok: false };
    shell.showItemInFolder(filePath);
    return { ok: true };
  } catch (e) {
    return { ok: false };
  }
});
ipcMain.handle('print-receipt', async (_e, opts) => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return { ok: false, error: 'no-window' };
    const height = opts && Number(opts.heightMicrons);
    const deviceName = opts && typeof opts.deviceName === 'string' ? opts.deviceName.trim() : '';
    if (!deviceName) return { ok: false, error: 'no-printer' };
    if (!height || height < 20000 || height > 600000) return { ok: false, error: 'bad-height' };
    await mainWin.webContents.print({
      silent: true,
      deviceName,
      pageSize: { width: 72000, height: Math.round(height) },
      margins: { marginType: 'none' },
      printBackground: false,
      copies: 1
    });
    return { ok: true };
  } catch (e) {
    // Never surface raw errors (they can contain paths); the renderer
    // shows a short Roman Urdu notice and falls back to the dialog.
    return { ok: false, error: 'print-failed' };
  }
});

// Automatic backup on close: copy the live data file into
// <userData>/backups with a timestamp and verify it parses, so the
// last good state always survives a bad shutdown. Keeps the last 7.
// This runs synchronously in the window 'close' handler — it never
// blocks quitting for long (a few ms on a small JSON file) and any
// failure is swallowed, never shown to the user as a crash.
function backupOnClose() {
  try {
    const userData = app.getPath('userData');
    const dataFile = path.join(userData, 'rara-pos-data.json');
    if (!fs.existsSync(dataFile)) return;
    // v1.1.9 (2026-11-15 incident): NEVER back up an empty or corrupt
    // data file. An empty close-backup becomes the "newest" backup, so
    // the next restore brings back nothing — and pruning to the last 7
    // then pushes a good backup out. Parse first and skip the backup
    // when the file has 0 products AND 0 logins, or does not parse.
    let parsed = null;
    try { parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch (e) { return; }
    if (!parsed || typeof parsed !== 'object') return;
    const products = Array.isArray(parsed.products) ? parsed.products.length : 0;
    const logins = Array.isArray(parsed.appUsers) ? parsed.appUsers.length : 0;
    if (products === 0 && logins === 0) return;
    const backupDir = path.join(userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const now = new Date();
    const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') +
      '_' + String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0') + '-' + String(now.getSeconds()).padStart(2, '0') +
      '-' + String(now.getMilliseconds()).padStart(3, '0');
    const dest = path.join(backupDir, 'rara-pos-backup-' + stamp + '.json');
    fs.copyFileSync(dataFile, dest);
    // Verify the copy parses — a backup that cannot be read is useless.
    JSON.parse(fs.readFileSync(dest, 'utf8'));
    const files = fs.readdirSync(backupDir)
      .filter((f) => f.startsWith('rara-pos-backup-') && f.endsWith('.json'))
      .map((f) => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    files.slice(7).forEach((f) => { try { fs.unlinkSync(path.join(backupDir, f.name)); } catch (e) { /* ignore */ } });
  } catch (e) { /* backup failure must never stop the app closing */ }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  mainWin = win;

  win.on('close', () => { backupOnClose(); });

  win.loadFile(path.join(__dirname, 'index.html'));
  // Auto-update check, delayed so first paint is never blocked. Only
  // runs in the installed (packaged) app and only when the Owner left
  // auto-check ON (default). A missing token is reported, not fatal.
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      try {
        if (app.isPackaged && updateStateCache.autoCheck) checkForUpdates(false);
      } catch (e) { /* update check must never break startup */ }
    }, 8000);
  });
}

app.whenReady().then(() => {
  setupAutoUpdater();
  setupJazzcashIpc();
  setupLoginAlertIpc();
  // The renderer cannot call app.getPath() itself (app lives in the
  // main process), so hand it the data folder through the environment
  // before the window is created — src/db.js reads RARA_DATA_DIR
  // first and stores the live data in <userData>/rara-pos-data.json.
  // Without this, the renderer would fall back to ./data next to the
  // code, which is read-only inside the packaged app.
  process.env.RARA_DATA_DIR = app.getPath('userData');
  // No default application menu — the POS provides its own in-app navigation.
  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // On Windows (and Linux) quit when every window is closed.
  // On macOS apps conventionally stay alive; this app targets Windows.
  if (process.platform !== 'darwin') app.quit();
});
