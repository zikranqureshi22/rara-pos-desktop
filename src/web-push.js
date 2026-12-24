/* RARA POS — Web Push (CEO iPhone, app band ho tab bhi notification).
   Koi bahar ki library nahi: Node crypto se VAPID (ES256 JWT) aur
   RFC 8291 aes128gcm payload encryption. VAPID private key sirf
   laptop ke <userData> mein rehti hai — chat/repo/bill mein kabhi
   nahi. Sirf public key snapshot mein jati hai (wo secret nahi).
   Notification mein customer naam/phone kabhi nahi — sirf bill no,
   amount, product/stock naam. */
'use strict';
const crypto = require('crypto');
const https = require('https');

function b64u(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function b64uDecode(s) { return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }

function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([0x04]), b64uDecode(pubJwk.x), b64uDecode(pubJwk.y)]);
  return { publicKey: b64u(raw), privateKeyJwk: privJwk };
}

function vapidJwt(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64u(Buffer.from(JSON.stringify({
    aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject || 'mailto:zikranqureshi22@gmail.com'
  })));
  const input = header + '.' + payload;
  const key = crypto.createPrivateKey({ key: keys.privateKeyJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return input + '.' + b64u(sig);
}

function hmac(key, data) { return crypto.createHmac('sha256', key).update(data).digest(); }

// RFC 8291 aes128gcm encryption of payload for a push subscription.
function encryptPayload(subscription, payloadText) {
  const uaPublic = b64uDecode(subscription.keys.p256dh);
  const authSecret = b64uDecode(subscription.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);
  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([0x01])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), Buffer.from([0x01])])).slice(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([0x01])])).slice(0, 12);
  const plain = Buffer.concat([Buffer.from(payloadText, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext]);
}

function sendPush(subscription, payloadObj, keys) {
  return new Promise((resolve) => {
    let body;
    try { body = encryptPayload(subscription, JSON.stringify(payloadObj)); }
    catch (e) { resolve({ ok: false, error: 'encrypt fail' }); return; }
    const url = new URL(subscription.endpoint);
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const req = https.request({
      hostname: url.hostname, path: url.pathname + url.search, method: 'POST',
      headers: {
        'Authorization': 'vapid t=' + vapidJwt(subscription.endpoint, keys) + ', k=' + keys.publicKey,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        'TTL': '86400', 'Urgency': 'high'
      }
    }, (res) => { res.resume(); res.on('end', () => finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode })); });
    const timer = setTimeout(() => { try { req.destroy(); } catch (e) {} finish({ ok: false, status: 0 }); }, 20000);
    req.on('error', () => finish({ ok: false, status: 0 }));
    req.write(body); req.end();
  });
}

const LOW_STOCK_QTY = 5;
function money(n) { return 'Rs ' + (Number(n) || 0).toLocaleString('en-PK', { maximumFractionDigits: 0 }); }

// Snapshot se naye events nikalo. prevState laptop par save rehta hai
// taake ek bill ki notification dobara na jaye. Pehli dafa sirf
// state banta hai, purane bills ki notification nahi jati.
function detectEvents(snapshot, prevState) {
  const prev = prevState || {};
  const today = snapshot && snapshot.toDate;
  const rep = ((snapshot && snapshot.reports) || []).find(r => r.date === today && String(r.branchId) === 'all') || {};
  const bills = Array.isArray(rep.salesRows) ? rep.salesRows : [];
  const returns = Array.isArray(rep.returnRows) ? rep.returnRows : [];
  const stock = Array.isArray(rep.stockRows) ? rep.stockRows : [];
  const billKey = b => String(b.billNo) + '|' + String(b.date || today);
  const retKey = r => [today, r.billNo || '', r.name || '', r.qty || '', r.refund || ''].join('|');
  const lowNow = stock.filter(s => s && s.name && Number(s.remaining) <= LOW_STOCK_QTY).map(s => String(s.name));
  const nextState = {
    initialized: true,
    seenBills: bills.map(billKey).slice(-500),
    seenReturns: returns.map(retKey).slice(-500),
    lowStock: lowNow
  };
  if (!prev.initialized) return { events: [], nextState };
  const seenB = new Set(prev.seenBills || []);
  const seenR = new Set(prev.seenReturns || []);
  const prevLow = new Set(prev.lowStock || []);
  const events = [];
  const newBills = bills.filter(b => !seenB.has(billKey(b)));
  if (newBills.length > 3) {
    const total = newBills.reduce((a, b) => a + (Number(b.total) || 0), 0);
    events.push({ title: 'RARA POS — ' + newBills.length + ' naye bill', body: 'Kul ' + money(total) + ' ki sale hui hai', tag: 'rara-bills', view: 'bills', date: today, url: './?view=bills&date=' + today });
  } else {
    newBills.forEach(b => events.push({
      title: 'RARA POS — Naya bill ' + b.billNo,
      body: money(b.total) + ' · ' + (b.paymentMethod || 'Cash'),
      tag: 'rara-bill-' + b.billNo, view: 'bill', billNo: String(b.billNo), date: String(b.date || today).slice(0, 10),
      url: './?view=bill&bill=' + encodeURIComponent(b.billNo) + '&date=' + String(b.date || today).slice(0, 10)
    }));
  }
  returns.filter(r => !seenR.has(retKey(r))).forEach(r => events.push({
    title: 'RARA POS — Return hua',
    body: (r.name || 'Product') + ' x' + (r.qty || 1) + ' · Refund ' + money(r.refund),
    tag: 'rara-return', view: r.billNo ? 'bill' : 'returns', billNo: r.billNo ? String(r.billNo) : '', date: today,
    url: r.billNo ? './?view=bill&bill=' + encodeURIComponent(r.billNo) + '&date=' + today : './?view=returns&date=' + today
  }));
  lowNow.filter(n => !prevLow.has(n)).forEach(n => {
    const row = stock.find(s => String(s.name) === n);
    const qty = row ? Number(row.remaining) : 0;
    events.push({
      title: qty <= 0 ? 'RARA POS — Stock khatam' : 'RARA POS — Low stock',
      body: n + ' — baqi sirf ' + qty,
      tag: 'rara-lowstock-' + n, view: 'stock', date: today, url: './?view=stock&date=' + today
    });
  });
  return { events: events.slice(0, 10), nextState };
}

module.exports = { generateVapidKeys, vapidJwt, encryptPayload, sendPush, detectEvents, LOW_STOCK_QTY, _b64u: b64u, _b64uDecode: b64uDecode };
