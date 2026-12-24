// RARA POS — Electron main process.
// Local-only offline desktop app. No remote content is ever loaded:
// the window only loads the bundled local index.html.
const { app, BrowserWindow, Menu, ipcMain, Tray, nativeImage } = require('electron');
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
    isQuitting = true; // tray wala close rokna update install ko na roke
    try { if (autoUpdater) autoUpdater.quitAndInstall(false, true); } catch (e) { /* ignore */ }
  });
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

// Daily Sales Report PDF (added on v1.1.11 base): render the report
// HTML in a hidden window and save printToPDF output to Downloads.
ipcMain.handle('save-report-pdf', async (_e, opts) => {
  let win = null;
  try {
    const html = opts && typeof opts.html === 'string' ? opts.html : '';
    const fileName = String((opts && opts.fileName) || 'RARA-Daily-Report.pdf').replace(/[\\/:*?"<>|]/g, '-');
    if (!html || html.length > 5000000) return { ok: false, error: 'bad-html' };
    win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    const dest = path.join(app.getPath('downloads'), fileName);
    fs.writeFileSync(dest, pdf);
    return { ok: true, path: dest };
  } catch (e) {
    return { ok: false, error: 'pdf-failed' };
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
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

// ---------------------------------------------------------------------------
// Auto-start + tray (CEO demand 2026-12-24): CEO outlet mein nahi hota,
// use laptop app open/setting na karna pade — Windows login par POS khud
// khul jaye, khulte hi khud sync kare, aur window band ho jaye to tray
// mein chalta rahe taake mobile par direct update milta rahe.
// Dono default ON hain, Settings (Live Report card) se band ho sakte hain.
// Prefs sirf <userData>/app-prefs.json mein rehte hain, data file mein nahi.
// ---------------------------------------------------------------------------
let appPrefs = { autoStart: true, closeToTray: true };
let tray = null;
let isQuitting = false;
function appPrefsPath() { return path.join(app.getPath('userData'), 'app-prefs.json'); }
function loadAppPrefs() {
  try {
    const p = JSON.parse(fs.readFileSync(appPrefsPath(), 'utf8'));
    if (p && typeof p === 'object') {
      if (typeof p.autoStart === 'boolean') appPrefs.autoStart = p.autoStart;
      if (typeof p.closeToTray === 'boolean') appPrefs.closeToTray = p.closeToTray;
    }
  } catch (e) { /* pehli dafa — default ON */ }
  return appPrefs;
}
function saveAppPrefs() {
  try { fs.writeFileSync(appPrefsPath(), JSON.stringify(appPrefs), 'utf8'); } catch (e) { /* ignore */ }
}
function applyAutoStart() {
  // Sirf install ki hui app mein; development run mein login item nahi.
  if (!app.isPackaged) return;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!appPrefs.autoStart, path: process.execPath, args: [] });
  } catch (e) { /* auto-start fail ho to app phir bhi normal chale */ }
}
function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) { createWindow(); return; }
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}
function setupTray() {
  if (tray) return;
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
    if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip('RARA POS — Live Sync chal raha hai');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'POS Kholein', click: () => showMainWindow() },
      { label: 'Abhi Sync Karein', click: () => {
        try { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('live-sync-now-request'); } catch (e) { /* ignore */ }
      } },
      { type: 'separator' },
      { label: 'POS Band Karein', click: () => { isQuitting = true; app.quit(); } }
    ]));
    tray.on('click', () => showMainWindow());
  } catch (e) { tray = null; /* tray na bane to close par app band hoga, data mehfooz hai */ }
}
function setupAppPrefs() {
  loadAppPrefs();
  applyAutoStart();
  ipcMain.handle('app-prefs-get', () => ({ autoStart: appPrefs.autoStart, closeToTray: appPrefs.closeToTray }));
  ipcMain.on('app-prefs-set', (_e, patch) => {
    if (patch && typeof patch === 'object') {
      if (typeof patch.autoStart === 'boolean') appPrefs.autoStart = patch.autoStart;
      if (typeof patch.closeToTray === 'boolean') appPrefs.closeToTray = patch.closeToTray;
      saveAppPrefs();
      applyAutoStart();
    }
  });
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

  win.on('close', (e) => {
    backupOnClose();
    // Window band karne par app tray mein chalta rahe taake Live Sync
    // na ruke (CEO bahar hota hai). Asal band tray menu "POS Band
    // Karein" se hota hai, ya Settings mein ye option OFF kar dein.
    // Data pehle hi har save par disk par hota hai + upar backup ban
    // gaya, is liye tray mein jane se data ka koi nuqsan nahi.
    if (!isQuitting && appPrefs.closeToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });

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

// Single instance: a second POS window holding old in-memory data must
// never overwrite today's sales on save.
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { showMainWindow(); });
app.on('before-quit', () => { isQuitting = true; backupOnClose(); });

// ---------------------------------------------------------------------------
// Live Report sync (CEO iPhone app): report snapshot private GitHub repo
// zikranqureshi22/rara-live-report (live-report.json) mein jata hai.
// Token Owner Settings mein daalta hai, sirf <userData>/live-sync-token.json
// mein rehta hai, renderer ko kabhi wapas nahi milta. Repo PRIVATE hona
// zaroori hai — public repo mein sale data kabhi nahi bhejna.
// ---------------------------------------------------------------------------
const LIVE_OWNER = 'zikranqureshi22';
const LIVE_REPO = 'rara-live-report';
const LIVE_FILE = 'live-report.json';
let liveSyncState = { lastSync: null, status: 'idle', lastError: null };
function liveStatePath() { return path.join(app.getPath('userData'), 'live-sync-state.json'); }
function saveLiveState() { try { fs.writeFileSync(liveStatePath(), JSON.stringify(liveSyncState), 'utf8'); } catch (e) {} }
function loadLiveState() {
  try { const st = JSON.parse(fs.readFileSync(liveStatePath(), 'utf8'));
    if (st && typeof st === 'object') liveSyncState = { lastSync: st.lastSync || null, status: st.status || 'idle', lastError: st.lastError || null };
  } catch (e) {}
}
function setLiveState(patch) { liveSyncState = { ...liveSyncState, ...patch }; saveLiveState(); }
function liveTokenPath() { return path.join(app.getPath('userData'), 'live-sync-token.json'); }
function readLiveToken() {
  try { const t = JSON.parse(fs.readFileSync(liveTokenPath(), 'utf8')).token; return (typeof t === 'string' && t.trim()) ? t.trim() : null; }
  catch (e) { return null; }
}
// Web Push (CEO iPhone notification, app band ho tab bhi): VAPID keys
// sirf laptop <userData> mein; public key snapshot mein jati hai taake
// page subscribe kar sake, private key kabhi bahar nahi jati.
const WebPush = require('./src/web-push.js');
function vapidPath() { return path.join(app.getPath('userData'), 'vapid-keys.json'); }
function readVapidKeys() {
  try {
    const k = JSON.parse(fs.readFileSync(vapidPath(), 'utf8'));
    if (k && k.publicKey && k.privateKeyJwk) return k;
  } catch (e) {}
  const k = WebPush.generateVapidKeys();
  try { fs.writeFileSync(vapidPath(), JSON.stringify(k), 'utf8'); } catch (e) {}
  return k;
}
function pushStatePath() { return path.join(app.getPath('userData'), 'push-state.json'); }
async function sendPushEvents(snapshot, token) {
  try {
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(pushStatePath(), 'utf8')); } catch (e) {}
    const { events, nextState } = WebPush.detectEvents(snapshot, prev);
    try { fs.writeFileSync(pushStatePath(), JSON.stringify(nextState), 'utf8'); } catch (e) {}
    if (!events.length) return;
    // Page ne apni subscription private repo mein save ki hoti hai.
    const subRes = await ghRequest('GET', `/repos/${LIVE_OWNER}/${LIVE_REPO}/contents/push-subscription.json`, token);
    if (subRes.status !== 200 || !subRes.json || !subRes.json.content) return;
    const subscription = JSON.parse(Buffer.from(subRes.json.content, 'base64').toString('utf8'));
    if (!subscription || !subscription.endpoint || !subscription.keys) return;
    const keys = readVapidKeys();
    for (const ev of events) { await WebPush.sendPush(subscription, ev, keys); }
  } catch (e) { /* push fail ho to sync phir bhi kamyab hai */ }
}
function ghRequest(method, apiPath, token, body) {
  return new Promise((resolve) => {
    const https = require('https');
    const data = body ? JSON.stringify(body) : null;
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(hardTimer); resolve(v); } };
    const req = https.request({ hostname: 'api.github.com', path: apiPath, method,
      headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
        'User-Agent': 'RARA-POS', 'X-GitHub-Api-Version': '2022-11-28',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => { let buf = ''; res.on('data', (c) => { buf += c; }); res.on('end', () => {
        let json = null; try { json = JSON.parse(buf); } catch (e) {}
        finish({ status: res.statusCode, json });
      }); });
    // Hard timeout: DNS/connect latak jaye to bhi sync hamesha ke liye
    // atka na rahe — 25 second mein jawab lazmi milega.
    const hardTimer = setTimeout(() => { try { req.destroy(); } catch (e) {} finish({ status: 0, json: null }); }, 25000);
    req.on('error', () => finish({ status: 0, json: null }));
    req.setTimeout(20000, () => { try { req.destroy(); } catch (e) {} finish({ status: 0, json: null }); });
    if (data) req.write(data);
    req.end();
  });
}
async function pushLiveSnapshot(snapshot) {
  const fail = (status, error) => { setLiveState({ status, lastError: error }); return { ok: false, error }; };
  const token = readLiveToken();
  if (!token) return fail('no-token', 'Live Report token nahi hai — Settings mein dalein');
  // Safety: repo private confirm kiye baghair data nahi bhejna.
  const repo = await ghRequest('GET', `/repos/${LIVE_OWNER}/${LIVE_REPO}`, token);
  if (repo.status === 404) return fail('error', 'rara-live-report private repo nahi mila — pehle GitHub par private repo banayein');
  if (repo.status === 401 || repo.status === 403) return fail('error', 'Token ghalat hai ya permission nahi — Contents Read and write dein');
  if (repo.status !== 200 || !repo.json) return fail('offline', 'Internet nahi hai — baad mein khud bhej dega');
  if (!repo.json.private) return fail('error', 'Repo public hai — data nahi bheja. Repo ko PRIVATE karein');
  snapshot.pushPublicKey = readVapidKeys().publicKey;
  const content = Buffer.from(JSON.stringify(snapshot), 'utf8').toString('base64');
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await ghRequest('GET', `/repos/${LIVE_OWNER}/${LIVE_REPO}/contents/${LIVE_FILE}`, token);
    if (cur.status !== 200 && cur.status !== 404) {
      return fail(cur.status === 401 || cur.status === 403 ? 'error' : 'offline',
        cur.status === 401 || cur.status === 403 ? 'Token ghalat hai ya permission nahi — Contents Read and write dein' : 'Internet nahi hai — baad mein khud bhej dega');
    }
    const body = { message: 'Live report ' + new Date().toISOString(), content };
    if (cur.status === 200 && cur.json && cur.json.sha) body.sha = cur.json.sha;
    const put = await ghRequest('PUT', `/repos/${LIVE_OWNER}/${LIVE_REPO}/contents/${LIVE_FILE}`, token, body);
    if (put.status === 200 || put.status === 201) {
      setLiveState({ lastSync: new Date().toISOString(), status: 'ok', lastError: null });
      await sendPushEvents(snapshot, token);
      return { ok: true, lastSync: liveSyncState.lastSync };
    }
    // Sha purana ho gaya ho (doosra sync beech mein ho gaya) to fresh
    // sha le kar ek dafa dobara bhejo.
    if ((put.status === 409 || put.status === 422) && attempt === 0) continue;
    return fail('error', put.status === 401 || put.status === 403
      ? 'Token ghalat hai ya permission nahi — Contents Read and write dein'
      : 'Sync nahi ho saka (GitHub jawab ' + (put.status || 'internet band') + ') — dobara koshish karein');
  }
  return fail('error', 'Sync nahi ho saka — dobara koshish karein');
}
function setupLiveSync() {
  loadLiveState();
  ipcMain.handle('live-sync-status', () => ({ hasToken: !!readLiveToken(), lastSync: liveSyncState.lastSync, status: liveSyncState.status, lastError: liveSyncState.lastError, repo: LIVE_OWNER + '/' + LIVE_REPO }));
  ipcMain.on('live-sync-save-token', (_e, token) => {
    if (typeof token === 'string' && token.trim()) fs.writeFileSync(liveTokenPath(), JSON.stringify({ token: token.trim() }), 'utf8');
  });
  ipcMain.on('live-sync-clear-token', () => { try { fs.unlinkSync(liveTokenPath()); } catch (e) {} });
  ipcMain.handle('live-sync-push', async (_e, snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return { ok: false, error: 'report khaali hai' };
    return pushLiveSnapshot(snapshot);
  });
}

app.whenReady().then(() => {
  setupAutoUpdater();
  setupLiveSync();
  setupAppPrefs();
  setupTray();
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

  app.on('activate', () => { showMainWindow(); });
});

app.on('window-all-closed', () => {
  // On Windows (and Linux) quit when every window is closed.
  // On macOS apps conventionally stay alive; this app targets Windows.
  if (process.platform !== 'darwin') app.quit();
});
