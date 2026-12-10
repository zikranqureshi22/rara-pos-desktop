/* RARA POS — Owner-login email alert (v1.1.13).
 *
 * User ki instruction (Email / Gmail chuna gaya — WhatsApp/Telegram
 * nahi): jab koi Owner username (Zikran Zahid) se login try kare — PIN
 * sahi ho ya ghalat — to POS foran Owner ke Gmail par email bhej de
 * (iPhone par notification aaye). Email mein: kaunsa login try hua,
 * time, kamyab ya nakam, aur 5 ghalat PIN par lockout laga to wo bhi.
 * Ye security feature hai — salesman Owner login try kare to Owner ko
 * foran pata chale.
 *
 * Design (JazzCash credentials wala pattern):
 *   - Credentials (Gmail address + Gmail App Password) sirf is laptop
 *     par <userData>/login-alert-credentials.json mein save hote hain
 *     — kabhi data file, backup, bill, PDF ya WhatsApp mein nahi.
 *     Password kabhi wapas display nahi hota (sirf masked Gmail).
 *   - Email Gmail SMTP (smtp.gmail.com:465, implicit TLS) se jata hai.
 *     App Password Google Account mein banta hai (2-Step Verification
 *     ON kar ke) — ye Gmail login password NAHI hai.
 *   - Laptop par internet lazmi hai us waqt; offline ho to email
 *     queue file (<userData>/login-alert-queue.json) mein save ho jata
 *     hai aur internet aate hi (app start / har 5 minute / agla alert)
 *     bhej diya jata hai.
 *   - Email SIRF Owner-login attempts par jata hai (har login par nahi).
 *   - Login kabhi email ka wait nahi karta — alert fire-and-forget
 *     hai (renderer ipc.send, main process async bhejta hai).
 *   - Koi nayi dependency nahi — SMTP Node ke built-in `tls` se hai.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const tls = require('tls');

const SMTP_HOST = 'smtp.gmail.com';
const SMTP_PORT = 465;
const MAX_QUEUE = 20;

function validateGmail(email) {
  const v = String(email == null ? '' : email).trim().toLowerCase();
  if (!v) return { ok: false, value: '', error: 'Gmail address lazmi hai' };
  if (!/^[a-z0-9._%+-]+@gmail\.com$/.test(v)) return { ok: false, value: v, error: 'Gmail address theek nahi hai (masalan: zikranqureshi22@gmail.com)' };
  return { ok: true, value: v };
}

function maskGmail(email) {
  const v = String(email || '').trim();
  const at = v.indexOf('@');
  if (at <= 0) return v ? v.charAt(0) + '***' : '';
  return v.charAt(0) + '***' + v.slice(at);
}

function fmtDateTime(iso) {
  try {
    return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || ''); }
}

// alert: { name, username, role, result: 'success'|'failed'|'locked',
//   attempts, locked, remainingMinutes, branch, time }
// Returns { subject, text } — subject ASCII-only rakha gaya hai (koi
// encoded-word header nahi chahiye); body UTF-8 plain text hai.
function buildAlertEmail(alert) {
  const a = alert || {};
  const name = String(a.name || 'Owner');
  const username = String(a.username || '');
  const branch = String(a.branch || '');
  const time = fmtDateTime(a.time || new Date().toISOString());
  const result = String(a.result || 'failed');
  let subject, resultLine;
  if (result === 'success') {
    subject = 'RARA POS - Owner Login: Kamyab';
    resultLine = 'Result: Kamyab - Owner login ho gaya';
  } else if (result === 'locked') {
    subject = 'RARA POS - Owner Login: Lock Hai';
    resultLine = 'Result: Login lock hai - try kiya gaya (PIN check nahi hua)';
  } else if (a.locked) {
    subject = 'RARA POS - Owner Login: LOCKOUT';
    resultLine = 'Result: Ghalat PIN - 5 ghalat PIN, login 15 minute ke liye LOCK ho gaya hai';
  } else {
    subject = 'RARA POS - Owner Login: Ghalat PIN';
    resultLine = 'Result: Ghalat PIN (nakam)';
  }
  const lines = [
    'RARA POS - Owner Login Alert',
    '',
    'Login: ' + name + ' (Owner' + (username ? ' - username: ' + username : '') + ')',
    'Time: ' + time,
    branch ? 'Branch: ' + branch : null,
    resultLine,
    'Ghalat koshishein: ' + (Number(a.attempts) || 0),
    a.locked
      ? 'Lockout: Haan - 15 minute ke liye lock'
      : 'Lockout: Nahi - 5 ghalat PIN par 15 minute lock lagega',
    '',
    'Note: Ye email is liye aaya hai kyunke kisi ne Owner login try kiya hai. Agar ye aap nahi thay to foran apna PIN badal dein (Settings > Logins).'
  ].filter(function (x) { return x !== null; });
  return { subject: subject, text: lines.join('\n') };
}

/* ---------------- Minimal SMTP client (no dependency) ----------------
 * Implicit TLS (port 465): greeting 220 -> EHLO -> AUTH LOGIN (base64
 * user, base64 pass) -> MAIL FROM -> RCPT TO -> DATA -> message -> QUIT.
 * connectFn inject kiya ja sakta hai (tests fake socket dete hain);
 * default Node ka tls.connect hai. Har step ka timeout hota hai aur
 * koi bhi error reject karta hai — caller decide karta hai (queue).
 */
function sendSmtpMail(opts, connectFn) {
  return new Promise(function (resolve, reject) {
    const o = opts || {};
    const host = o.host || SMTP_HOST;
    const port = o.port || SMTP_PORT;
    const timeoutMs = Number(o.timeoutMs) || 30000;
    const connect = typeof connectFn === 'function'
      ? connectFn
      : function (h, p) { return tls.connect({ host: h, port: p, servername: h }); };
    let socket = null;
    let buf = '';
    let waiters = [];
    let done = false;
    const timer = setTimeout(function () { fail(new Error('SMTP timeout')); }, timeoutMs);
    function fail(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (socket) socket.destroy(); } catch (e) { /* ignore */ }
      reject(err instanceof Error ? err : new Error(String(err || 'SMTP failed')));
    }
    function ok(value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (socket) socket.end(); } catch (e) { /* ignore */ }
      resolve(value);
    }
    // Aik poora SMTP reply parhein: "NNN " (space) wali line reply ka
    // aakhri hissa hoti hai; "NNN-" wali lines multi-line ka hissa hain.
    function readReply() {
      return new Promise(function (res, rej) {
        waiters.push({ res: res, rej: rej });
        pumpWaiters();
      });
    }
    function pumpWaiters() {
      while (waiters.length) {
        const idx = buf.indexOf('\n');
        if (idx === -1) return;
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue; // garbage line — skip
        if (m[2] === '-') continue; // multi-line — aakhri line ka wait karein
        waiters.shift().res({ code: Number(m[1]), text: m[3] || '' });
      }
    }
    function expectCode(reply, code, what) {
      if (!reply || reply.code !== code) throw new Error(what + ' (server: ' + (reply ? reply.code : 'no reply') + ')');
    }
    let runPromise;
    try {
      socket = connect(host, port);
    } catch (e) { fail(e); return; }
    if (!socket || typeof socket.on !== 'function' || typeof socket.write !== 'function') {
      fail(new Error('SMTP connection nahi ban saki'));
      return;
    }
    socket.on('data', function (chunk) {
      buf += chunk.toString('utf8');
      pumpWaiters();
    });
    socket.on('error', function (err) { fail(err); });
    socket.on('close', function () { if (!done) fail(new Error('SMTP connection band ho gayi')); });
    runPromise = (async function () {
      const g = await readReply();
      expectCode(g, 220, 'SMTP greeting nahi mili');
      socket.write('EHLO RARA-POS\r\n');
      const e = await readReply();
      expectCode(e, 250, 'SMTP EHLO nahi hua');
      socket.write('AUTH LOGIN\r\n');
      const a1 = await readReply();
      expectCode(a1, 334, 'SMTP AUTH shuru nahi hua');
      socket.write(Buffer.from(String(o.user || ''), 'utf8').toString('base64') + '\r\n');
      const a2 = await readReply();
      expectCode(a2, 334, 'SMTP username reject ho gaya');
      socket.write(Buffer.from(String(o.pass || ''), 'utf8').toString('base64') + '\r\n');
      const a3 = await readReply();
      expectCode(a3, 235, 'SMTP password reject ho gaya (App Password check karein)');
      socket.write('MAIL FROM:<' + String(o.from || o.user || '') + '>\r\n');
      const mf = await readReply();
      expectCode(mf, 250, 'SMTP MAIL FROM reject ho gaya');
      socket.write('RCPT TO:<' + String(o.to || '') + '>\r\n');
      const rc = await readReply();
      expectCode(rc, 250, 'SMTP RCPT reject ho gaya');
      socket.write('DATA\r\n');
      const dt = await readReply();
      expectCode(dt, 354, 'SMTP DATA reject ho gaya');
      const body = 'From: ' + String(o.from || o.user || '') + '\r\n' +
        'To: ' + String(o.to || '') + '\r\n' +
        'Subject: ' + String(o.subject || '') + '\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n\r\n' +
        String(o.text || '').replace(/\r?\n/g, '\r\n') + '\r\n.\r\n';
      socket.write(body);
      const dd = await readReply();
      expectCode(dd, 250, 'SMTP message reject ho gaya');
      socket.write('QUIT\r\n');
      try { await readReply(); } catch (e) { /* QUIT ka jawab best-effort hai */ }
      ok({ ok: true });
    })();
    runPromise.catch(fail);
  });
}

/* ---------------- Offline queue (file, <userData>) ---------------- */
function loadQueue(queuePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
}

function saveQueue(queuePath, items) {
  try {
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });
    fs.writeFileSync(queuePath, JSON.stringify((items || []).slice(-MAX_QUEUE)), 'utf8');
    return true;
  } catch (e) { return false; }
}

function enqueueAlert(queuePath, alert) {
  const q = loadQueue(queuePath);
  q.push(Object.assign({}, alert, { queuedAt: new Date().toISOString() }));
  saveQueue(queuePath, q);
  return q.length;
}

// Queue khaali karein: har alert bhejne ki koshish karein; jo na bheja
// ja sake wo queue mein rehta hai. sendFn(alert) -> Promise<{ok}>.
async function flushQueue(queuePath, sendFn) {
  const q = loadQueue(queuePath);
  if (!q.length) return { sent: 0, remaining: 0 };
  let sent = 0;
  const remaining = [];
  for (const item of q) {
    try {
      const r = await sendFn(item);
      if (r && r.ok) { sent++; continue; }
    } catch (e) { /* neeche remaining mein jayega */ }
    remaining.push(item);
  }
  saveQueue(queuePath, remaining);
  return { sent: sent, remaining: remaining.length };
}

// Aik Owner-login alert bhejo. creds na hon to feature OFF hai (silent).
// Send fail ho to queue mein daal dein (internet aate hi flush hoga).
// opts: { creds: { gmail, appPassword }, alert, queuePath, connectFn }
async function sendLoginAlert(opts) {
  const o = opts || {};
  const creds = o.creds || null;
  const alert = o.alert || {};
  if (!creds || !creds.gmail || !creds.appPassword) return { ok: false, reason: 'no-creds' };
  const sendFn = async function (a) {
    const em = buildAlertEmail(a);
    return sendSmtpMail({
      user: creds.gmail, pass: creds.appPassword,
      from: creds.gmail, to: creds.gmail,
      subject: em.subject, text: em.text
    }, o.connectFn);
  };
  try {
    await sendFn(alert);
    return { ok: true };
  } catch (e) {
    if (o.queuePath) { try { enqueueAlert(o.queuePath, alert); } catch (e2) { /* ignore */ } }
    return { ok: false, queued: !!o.queuePath, error: (e && e.message) || 'send failed' };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SMTP_HOST: SMTP_HOST,
    SMTP_PORT: SMTP_PORT,
    validateGmail: validateGmail,
    maskGmail: maskGmail,
    buildAlertEmail: buildAlertEmail,
    sendSmtpMail: sendSmtpMail,
    loadQueue: loadQueue,
    saveQueue: saveQueue,
    enqueueAlert: enqueueAlert,
    flushQueue: flushQueue,
    sendLoginAlert: sendLoginAlert
  };
}
