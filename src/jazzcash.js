/* RARA POS — JazzCash merchant auto-verification (v1.1.12).
 *
 * WHY: the counter salesman cannot keep calling the Owner to ask if an
 * online payment arrived, and a customer screenshot is NOT proof (it
 * can be faked). So verification must come from JazzCash itself:
 *   1. The POS sends a Mobile Wallet payment request (DoMWalletTransaction)
 *      to the customer's JazzCash number (JazzCash Mobile Wallet REST
 *      API v2.0 / PGW v1.1).
 *   2. The customer approves on their OWN phone with their MPIN.
 *   3. The POS polls PaymentInquiry/Inquire; only a SIGNED JazzCash
 *      answer (response code 000 + pp_SecureHash verified) marks the
 *      sale Verified. Anything else leaves the sale Pending and the
 *      existing manual Owner-verify path applies.
 *
 * SECURITY: the merchant credentials (Merchant ID, Password, Integrity
 * Salt) live ONLY in the main process, in <userData>/jazzcash-
 * credentials.json (main.js — same pattern as the update token). They
 * are NEVER written to the data file (so a JSON backup export cannot
 * leak them), NEVER logged, NEVER shown in full, NEVER printed on a
 * bill/PDF, and NEVER sent anywhere except to JazzCash's official API
 * servers. The renderer never receives the password or salt. These
 * credentials are NOT the Owner's JazzCash wallet PIN or account
 * password — money only moves when the CUSTOMER approves on their own
 * phone; the merchant credentials only let the POS ask JazzCash for a
 * payment and check its status.
 *
 * Pure module: only Node built-ins (crypto, https). No DOM, no
 * Electron, no DB — so plain-node tests can require it directly.
 * The network transport is injectable (opts.transport) for tests.
 */
'use strict';

const crypto = require('crypto');
const https = require('https');

// JazzCash Mobile Wallet REST API v2.0 bases. PGW v1.1 also uses
// https://pgw.jazzcash.com.pk — the inquiry path below is the same
// on both generations; the DoMWallet path is the documented v2.0 one.
// If the sandbox answers that a path moved, change ONLY these two
// constants (they are the single source of truth for URLs).
const SANDBOX_BASE = 'https://sandbox.jazzcash.com.pk/ApplicationAPI/API';
const LIVE_BASE = 'https://payments.jazzcash.com.pk/ApplicationAPI/API';
const PGW_BASE = 'https://pgw.jazzcash.com.pk';

function endpointsFor(env) {
  const base = String(env || 'sandbox').toLowerCase() === 'live' ? LIVE_BASE : SANDBOX_BASE;
  return {
    base: base,
    doWallet: base + '/2.0/Purchase/DoMWalletTransaction',
    inquiry: base + '/PaymentInquiry/Inquire',
    pgwBase: PGW_BASE
  };
}

// HMAC-SHA256 signing (JazzCash Payaxis spec 14.2, as widely
// documented): take every non-empty pp_ field EXCEPT pp_SecureHash,
// sort by field name (alphabetical), join the VALUES with '&',
// prepend the Integrity Salt + '&', HMAC-SHA256 with the salt as the
// key, output UPPERCASE hex. The same method signs requests and
// verifies responses.
function signPayload(fields, integritySalt) {
  const salt = String(integritySalt == null ? '' : integritySalt);
  const names = Object.keys(fields || {})
    .filter((k) => k !== 'pp_SecureHash')
    .filter((k) => fields[k] != null && String(fields[k]).trim() !== '')
    .sort();
  const values = names.map((k) => String(fields[k]));
  const data = salt + '&' + values.join('&');
  return crypto.createHmac('sha256', salt).update(data, 'utf8').digest('hex').toUpperCase();
}

// Verify a JazzCash response: recompute the hash over its pp_ fields
// (excluding pp_SecureHash) and compare with the pp_SecureHash it
// sent. A missing or mismatched hash means the answer is NOT trusted.
function verifyResponseHash(resp, integritySalt) {
  if (!resp || typeof resp !== 'object') return false;
  const sent = resp.pp_SecureHash || resp.pp_secureHash || '';
  if (!sent || typeof sent !== 'string') return false;
  const expected = signPayload(resp, integritySalt);
  return expected === String(sent).trim().toUpperCase();
}

// Retrieval reference: JazzCash spells it pp_RetrievalReferenceNo in
// some docs and pp_RetreivalReferenceNo (typo) in others — accept both.
function retrievalRef(resp) {
  if (!resp || typeof resp !== 'object') return '';
  return String(resp.pp_RetrievalReferenceNo || resp.pp_RetreivalReferenceNo || resp.pp_TxnRefNo || '').trim();
}

// JazzCash response codes that matter here (Mobile Wallet API):
//   000 paid / completed        157 waiting for payer (pending)
//   112 cancelled by user       116 expired
//   199 system error            999 transaction failed
function classifyInquiry(resp, hashOk) {
  const code = String((resp && (resp.pp_ResponseCode || resp.pp_responseCode)) || '').trim();
  const message = String((resp && (resp.pp_ResponseMessage || resp.pp_responseMessage)) || '').trim();
  if (code === '000') {
    if (!hashOk) return { status: 'failed', code: code, message: 'JazzCash jawab ki tasdeeq nahi hui (hash match nahi hua) — payment verify nahi hui' };
    return { status: 'verified', code: code, message: message || 'Payment confirm ho gaya' };
  }
  if (code === '157') return { status: 'pending', code: code, message: message || 'Customer ke approve ka intezar hai' };
  if (code === '112') return { status: 'cancelled', code: code, message: message || 'Customer ne payment cancel kar di' };
  if (code === '116') return { status: 'expired', code: code, message: message || 'Payment request ki muddat khatam ho gayi' };
  if (code === '199' || code === '999') return { status: 'failed', code: code, message: message || 'JazzCash payment nakaam hui' };
  if (!code) return { status: 'failed', code: '', message: 'JazzCash se koi jawab nahi mila' };
  return { status: 'failed', code: code, message: message || ('JazzCash error — code ' + code) };
}

// yyyyMMddHHmmss (JazzCash wants local time, no separators).
function formatTxnDateTime(d) {
  const dt = d instanceof Date ? d : new Date(d);
  const p = (n) => String(n).padStart(2, '0');
  return String(dt.getFullYear()) + p(dt.getMonth() + 1) + p(dt.getDate()) + p(dt.getHours()) + p(dt.getMinutes()) + p(dt.getSeconds());
}

// Customer mobile → JazzCash format 03XXXXXXXXX (11 digits). Accepts
// 03xx, +92 3xx, 92 3xx, spaces/dashes. Returns { ok, value } or
// { ok: false, error } (Roman Urdu).
function normalizeMobile(raw) {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '');
  let local = digits;
  if (local.startsWith('92') && local.length === 12) local = '0' + local.slice(2); // 92 + 3xxxxxxxxx
  if (local.startsWith('92') && local.length === 13) local = local.slice(2); // 92 + 03xxxxxxxxx
  if (local.length === 11 && local.startsWith('03')) return { ok: true, value: local };
  if (local.length === 10 && local.startsWith('3')) return { ok: true, value: '0' + local };
  return { ok: false, error: 'Customer ka JazzCash number theek nahi hai — 03xx-xxxxxxx format mein dalein' };
}

// CNIC last 6 digits — exactly 6 digits, nothing else is kept.
function validateCnicLast6(raw) {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '');
  if (digits.length === 6) return { ok: true, value: digits };
  return { ok: false, error: 'CNIC ke aakhri 6 digits dalein (sirf 6 digits)' };
}

// Unique transaction reference for JazzCash (alphanumeric only).
// Bill number + time, so two sales can never share one.
// Unique per sale. Timestamp alone is NOT enough: two sales in the
// same millisecond would share a txn ref and JazzCash would treat the
// second as a duplicate — so a random suffix is always added.
function makeTxnRefNo(billNo) {
  const bill = String(billNo || 'R').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'R';
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return (bill + Date.now().toString(36).toUpperCase() + rand).slice(0, 20);
}

// Amount in paisa — JazzCash takes integer paisa (Rs x 100).
function toPaisa(rupees) {
  return Math.round((Number(rupees) || 0) * 100);
}

// Mask a Merchant ID for display (never show the whole thing back in
// a status line): first 3 + '...' + last 2.
function maskMerchantId(id) {
  const s = String(id || '').trim();
  if (s.length <= 5) return s ? '•••' : '';
  return s.slice(0, 3) + '...' + s.slice(-2);
}

// Safe credential state for the renderer: configured + environment +
// masked merchant id ONLY. Password and salt NEVER leave main.
function safeCredsState(creds) {
  const c = creds || {};
  const configured = !!(c.merchantId && c.password && c.salt);
  return {
    configured: configured,
    env: c.env === 'live' ? 'live' : 'sandbox',
    merchantIdMasked: configured ? maskMerchantId(c.merchantId) : ''
  };
}

// Sub-merchant name (PGW v1.1 requires it): alphabets only, no
// spaces or special characters.
function sanitizeSubMerchantName(name) {
  const clean = String(name || 'RARA').replace(/[^A-Za-z]/g, '');
  return clean || 'RARA';
}

// Build a DoMWalletTransaction request (Mobile Wallet REST API v2.0).
// params: { merchantId, password, txnRefNo, amountPaisa, mobileNumber,
//   cnicLast6, billRef, description, subMerchantName, now }
// Returns the full pp_ field object INCLUDING pp_SecureHash.
function buildDoWalletRequest(params, integritySalt) {
  const p = params || {};
  const now = p.now instanceof Date ? p.now : new Date();
  const expiry = new Date(now.getTime() + 3 * 60 * 1000); // request lives 3 minutes
  const fields = {
    pp_Version: '2.0',
    pp_TxnType: 'MWALLET',
    pp_Language: 'EN',
    pp_MerchantID: String(p.merchantId || ''),
    pp_Password: String(p.password || ''),
    pp_TxnRefNo: String(p.txnRefNo || ''),
    pp_Amount: String(Math.round(Number(p.amountPaisa) || 0)),
    pp_TxnCurrency: 'PKR',
    pp_TxnDateTime: formatTxnDateTime(now),
    pp_TxnExpiryDateTime: formatTxnDateTime(expiry),
    pp_BillReference: String(p.billRef || p.txnRefNo || ''),
    pp_Description: String(p.description || 'RARA POS Payment'),
    pp_MobileNumber: String(p.mobileNumber || ''),
    pp_CNIC: String(p.cnicLast6 || ''),
    pp_SubMerchantName: sanitizeSubMerchantName(p.subMerchantName || 'RARA')
  };
  fields.pp_SecureHash = signPayload(fields, integritySalt);
  return fields;
}

// Build a PaymentInquiry request. params: { merchantId, password,
// txnRefNo }. Returns the pp_ fields INCLUDING pp_SecureHash.
function buildInquiryRequest(params, integritySalt) {
  const p = params || {};
  const fields = {
    pp_Version: '2.0',
    pp_TxnType: 'INQUIRY',
    pp_Language: 'EN',
    pp_MerchantID: String(p.merchantId || ''),
    pp_Password: String(p.password || ''),
    pp_TxnRefNo: String(p.txnRefNo || '')
  };
  fields.pp_SecureHash = signPayload(fields, integritySalt);
  return fields;
}

// Default HTTPS transport: POST JSON, 15s timeout. Returns parsed
// JSON (or { _raw } when the body is not JSON). Never includes
// credentials in thrown errors.
function postJson(url, body, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || 15000;
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { reject(new Error('Ghalat JazzCash URL')); return; }
    const data = JSON.stringify(body || {});
    const req = https.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + (parsed.search || ''),
      method: 'POST',
      timeout: timeoutMs,
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { resolve({ _raw: raw, pp_ResponseCode: '', pp_ResponseMessage: 'JazzCash se samajh nahi aane wala jawab mila' }); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('JazzCash se jawab nahi mila (timeout)')); });
    req.on('error', (e) => { reject(new Error('JazzCash se rabta nahi ho saka — internet check karein')); });
    req.write(data);
    req.end();
  });
}

// Send a Mobile Wallet payment request. transport(url, body) is
// injectable for tests; default is postJson. Returns the parsed
// JazzCash response object.
async function doWalletTransaction(creds, params, transport) {
  const send = typeof transport === 'function' ? transport : postJson;
  const fields = buildDoWalletRequest({
    merchantId: creds.merchantId,
    password: creds.password,
    txnRefNo: params.txnRefNo,
    amountPaisa: params.amountPaisa,
    mobileNumber: params.mobileNumber,
    cnicLast6: params.cnicLast6,
    billRef: params.billRef || params.txnRefNo,
    description: params.description || 'RARA POS Payment',
    subMerchantName: params.subMerchantName || 'RARA',
    now: params.now
  }, creds.salt);
  const url = endpointsFor(creds.env).doWallet;
  return send(url, fields);
}

// One status inquiry for a txn ref. Returns the parsed response.
async function inquireTransaction(creds, txnRefNo, transport) {
  const send = typeof transport === 'function' ? transport : postJson;
  const fields = buildInquiryRequest({
    merchantId: creds.merchantId,
    password: creds.password,
    txnRefNo: txnRefNo
  }, creds.salt);
  const url = endpointsFor(creds.env).inquiry;
  return send(url, fields);
}

// Poll the inquiry until a terminal answer or the deadline.
// inquire(txnRefNo) -> parsed response (injectable for tests).
// onStatus(classification) is called on every answer. sleep defaults
// to a real timer; tests pass a no-op. Returns the final
// classification plus the retrieval reference when verified.
// Terminal: verified / cancelled / expired / failed. Pending (157)
// keeps polling. 3 transport errors in a row end as failed.
async function pollInquiry(opts) {
  const o = opts || {};
  const intervalMs = o.intervalMs || 5000;
  const maxWaitMs = o.maxWaitMs || 180000;
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const creds = o.creds || {};
  const isCancelled = typeof o.isCancelled === 'function' ? o.isCancelled : function () { return false; };
  const start = Date.now();
  let errors = 0;
  while (Date.now() - start < maxWaitMs) {
    if (isCancelled()) return { status: 'stopped', code: 'STOPPED', message: 'JazzCash check roka gaya — payment Pending hai' };
    let resp = null;
    try {
      resp = await o.inquire(o.txnRefNo);
      errors = 0;
    } catch (e) {
      errors += 1;
      if (errors >= 3) return { status: 'failed', code: 'NETWORK', message: 'JazzCash se rabta nahi ho saka — internet check karein' };
      await sleep(intervalMs);
      continue;
    }
    const hashOk = verifyResponseHash(resp, creds.salt || '');
    const c = classifyInquiry(resp, hashOk);
    if (typeof o.onStatus === 'function') { try { o.onStatus(c, resp); } catch (e) { /* status display must never break polling */ } }
    if (c.status === 'verified') return { status: 'verified', code: c.code, message: c.message, ref: retrievalRef(resp) };
    if (c.status === 'cancelled' || c.status === 'expired' || c.status === 'failed') return c;
    await sleep(intervalMs);
  }
  return { status: 'timeout', code: 'TIMEOUT', message: 'Customer ne 3 minute mein approve nahi kiya — payment Pending hai, Owner manual verify karega' };
}

// Full flow for one sale: send the wallet request, then poll.
// emit(event) reports progress: { type: 'requested' | 'waiting' |
// 'verified' | 'failed' | 'cancelled' | 'expired' | 'timeout', ... }.
// Returns the final classification.
async function runJazzcashPayment(creds, params, deps) {
  const d = deps || {};
  const emit = typeof d.emit === 'function' ? d.emit : function () {};
  const transport = d.transport;
  const sleep = d.sleep;
  let first;
  try {
    first = await doWalletTransaction(creds, params, transport);
  } catch (e) {
    const fail = { status: 'failed', code: 'NETWORK', message: (e && e.message) || 'JazzCash se rabta nahi ho saka' };
    emit(Object.assign({ type: 'failed' }, fail));
    return fail;
  }
  const firstHashOk = verifyResponseHash(first, creds.salt || '');
  const firstClass = classifyInquiry(first, firstHashOk);
  if (firstClass.status === 'verified') {
    const done = { status: 'verified', code: firstClass.code, message: firstClass.message, ref: retrievalRef(first) };
    emit(Object.assign({ type: 'verified' }, done));
    return done;
  }
  if (firstClass.status === 'cancelled' || firstClass.status === 'expired' || firstClass.status === 'failed') {
    emit(Object.assign({ type: firstClass.status }, firstClass));
    return firstClass;
  }
  // 157 (waiting) or anything pending-like: the customer still has to
  // approve on their phone — poll the inquiry.
  emit({ type: 'requested', status: 'pending', code: firstClass.code || '157', message: 'Request bhej di gayi — customer apne phone par approve karein' });
  const inquire = (txnRefNo) => inquireTransaction(creds, txnRefNo, transport);
  const final = await pollInquiry({
    creds: creds,
    txnRefNo: params.txnRefNo,
    inquire: inquire,
    intervalMs: (d && d.intervalMs) || 5000,
    maxWaitMs: (d && d.maxWaitMs) || 180000,
    sleep: sleep,
    isCancelled: d.isCancelled,
    onStatus: (c) => { if (c.status === 'pending') emit({ type: 'waiting', status: 'pending', code: c.code, message: c.message }); }
  });
  emit(Object.assign({ type: final.status }, final));
  return final;
}

// Harmless connection test: one inquiry for a dummy reference. A
// well-formed JazzCash answer (even "transaction not found") proves
// the credentials and the connection work; an auth error proves the
// credentials are wrong; a transport error proves no connection.
// No money moves — an inquiry never charges anyone.
async function testConnection(creds, transport) {
  try {
    const resp = await inquireTransaction(creds, 'TEST' + Date.now().toString(36).toUpperCase(), transport);
    if (!resp || typeof resp !== 'object' || Object.keys(resp).length === 0) {
      return { ok: false, reachable: false, authOk: false, message: 'JazzCash se koi jawab nahi mila' };
    }
    const code = String(resp.pp_ResponseCode || '').trim();
    // Auth / merchant errors come back as specific codes; anything
    // else structured means JazzCash heard us.
    if (code === '401' || code === '403' || /invalid merchant|authentication|unauthor/i.test(String(resp.pp_ResponseMessage || ''))) {
      return { ok: false, reachable: true, authOk: false, message: 'Merchant ID / Password / Salt ghalat hain — Settings mein dobara check karein' };
    }
    return { ok: true, reachable: true, authOk: true, message: 'JazzCash se rabta ho gaya (code ' + (code || '—') + ') — credentials theek lagte hain' };
  } catch (e) {
    return { ok: false, reachable: false, authOk: false, message: (e && e.message) || 'JazzCash se rabta nahi ho saka — internet check karein' };
  }
}

// Screenshot attach helper (pure): a payment screenshot must be an
// image data URL (jpeg/png/webp) and at most ~1.5 MB encoded, so the
// local data file never balloons. Returns { ok, error }.
function validateScreenshotDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl) return { ok: false, error: 'Screenshot nahi mila' };
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl)) return { ok: false, error: 'Screenshot sirf image hona chahiye (JPEG/PNG)' };
  if (dataUrl.length > 2000000) return { ok: false, error: 'Screenshot bohat bara hai — chhoti image chunein' };
  return { ok: true };
}

module.exports = {
  SANDBOX_BASE: SANDBOX_BASE,
  LIVE_BASE: LIVE_BASE,
  PGW_BASE: PGW_BASE,
  endpointsFor: endpointsFor,
  signPayload: signPayload,
  verifyResponseHash: verifyResponseHash,
  retrievalRef: retrievalRef,
  classifyInquiry: classifyInquiry,
  formatTxnDateTime: formatTxnDateTime,
  normalizeMobile: normalizeMobile,
  validateCnicLast6: validateCnicLast6,
  makeTxnRefNo: makeTxnRefNo,
  toPaisa: toPaisa,
  maskMerchantId: maskMerchantId,
  safeCredsState: safeCredsState,
  sanitizeSubMerchantName: sanitizeSubMerchantName,
  buildDoWalletRequest: buildDoWalletRequest,
  buildInquiryRequest: buildInquiryRequest,
  postJson: postJson,
  doWalletTransaction: doWalletTransaction,
  inquireTransaction: inquireTransaction,
  pollInquiry: pollInquiry,
  runJazzcashPayment: runJazzcashPayment,
  testConnection: testConnection,
  validateScreenshotDataUrl: validateScreenshotDataUrl
};
