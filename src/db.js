// RARA POS — database layer (THE DATABASE CONTRACT).
//
// Single local JSON store. In Electron the data file lives in the app's
// userData folder (<userData>/rara-pos-data.json). When required outside
// Electron (plain node, e.g. tests) it falls back to a ./data folder next
// to this file.
//
// Other renderer modules depend on this exact API — do not change the
// exported method names or the state shape without updating every caller:
//
//   DB.load()            load from disk, or seed from ./seed.json on first run
//   DB.save()            persist state to disk (atomic: temp file + rename)
//   DB.state             the in-memory state object
//   DB.nextId(collection)  max id in state[collection] + 1 (cached, O(1))
//   DB.hashPin(pin)      sha256(pin + ':rara-pos-salt') hex
//   DB.checkPin(user, pin)  compare a user's stored pinHash with a PIN
//   DB.stockOf(product, branchId)
//   DB.setStock(product, branchId, qty)
//   DB.addMovement({productId, productName, branchId, qty, reason, user, reference})
//   DB.recalcProductStock(product)
//
// Performance / safety additions (Nov 2026 — software-performance work):
//   DB.buildIndexes()    rebuild all in-memory indexes from state
//   DB.productById(id) / DB.productBySku(sku) / DB.productByBarcode(code)
//   DB.branchById(id) / DB.customerById(id) / DB.customerByPhone(phone)
//   DB.supplierById(id) / DB.saleById(id) / DB.saleByClientRef(ref)
//   DB.userByUsername(username)
//   DB.checkUniqueness(collection, record, excludeId)
//                        data-layer duplicate guard (Roman Urdu message)
//   DB.findDuplicates()  report existing duplicates (never deletes data)
//   DB.createSale(sale)  idempotent sale insert via clientRef
//   DB.salesInRange(fromISO, toISO, branchId)
//                        branch+date indexed report query
//   DB.backup()          verified timestamped backup, keeps last 7
//   DB.backupInfo()      { lastBackup, count, files[] }
//   DB.newestGoodBackup()  newest backup that actually holds data
//                        (products, else logins) — never the newest
//                        empty one (v1.1.9, 2026-11-15 incident)
//   DB.restoreLatestBackup()  restores the newest GOOD backup, with
//                        { ok, at, name, products, sales, logins }
//   DB.costOf(product, user)  purchase price only for Owner, else 0
//   DB.sanitizeState(user)    role-filtered copy — no cost/supplier/
//                        purchase/login data for roles that may not see it
//   DB.requireRole(user, roles, action)  data-layer role check
//   DB.load() now recovers from <data>.bak when the main file is corrupt,
//   and DB.save() keeps that .bak copy of the last good save. v1.1.9:
//   load() also auto-recovers from the newest GOOD backup when the data
//   file is corrupt (and .bak fails) or parses but is empty, and never
//   trusts the newest backup blindly.
//
// State shape:
//   products, branches, sales, purchases, customers, suppliers, expenses,
//   employees, transfers, stockMovements, cashSessions, appUsers, settings
// See src/seed.json for the exact per-record fields.
// Indexes are in-memory only and are never written to the JSON file, so
// the on-disk format is unchanged.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Resolve the data directory. Inside Electron use app.getPath('userData');
// outside Electron (plain node) fall back to ./data next to this file.
//
// The renderer process cannot call app.getPath() itself (app lives in
// the main process and electron.remote was removed), so main.js sets
// RARA_DATA_DIR in the environment before the window is created and
// the renderer inherits it. That is the first choice; the direct
// app.getPath() call below only works if db.js is ever required from
// the main process, and ./data is only for plain-node tests.
let dataDir;
if (process.env.RARA_DATA_DIR) {
  dataDir = process.env.RARA_DATA_DIR;
} else {
  try {
    const electron = require('electron');
    const app = electron.app || (electron.remote && electron.remote.app);
    if (app && typeof app.getPath === 'function') {
      dataDir = app.getPath('userData');
    }
  } catch (e) {
    // Not running under Electron (or electron not installed) — fall through.
  }
}
if (!dataDir) {
  dataDir = path.join(__dirname, 'data');
}

const DATA_FILE = path.join(dataDir, 'rara-pos-data.json');
const BAK_FILE = DATA_FILE + '.bak';
const BACKUP_DIR = path.join(dataDir, 'backups');
const SEED_FILE = path.join(__dirname, 'seed.json');
const MAX_BACKUPS = 7;

function emptyState() {
  return {
    products: [],
    branches: [],
    sales: [],
    purchases: [],
    customers: [],
    suppliers: [],
    expenses: [],
    employees: [],
    transfers: [],
    stockMovements: [],
    cashSessions: [],
    // v1.1.12: per-user shifts (Start/Close Shift) — one open shift per
    // user at a time; sales link to the cashier's open shift when there
    // is one (shiftId on the sale, null when the sale was rung without
    // a shift — shifts are never mandatory for a sale).
    shifts: [],
    appUsers: [],
    // PIN brute-force protection (v1.1.5): per-username
    // { attempts, lockedUntil } — persisted here so restarting the app
    // does NOT reset the counter or the lock.
    loginSecurity: {},
    settings: {
      businessName: 'RARA Perfumes & Fashion',
      phone: '',
      address: '',
      defaultBranchId: 2,
      allowNegativeStock: false,
      sessionTimeoutMinutes: 15,
      printerName: '',
      // v1.1.12: Payment Receiving Accounts — Owner ke apne JazzCash /
      // Easypaisa / Card / Bank accounts [{id, method, name, number}].
      // Khaali se start hota hai; non-cash sale tabhi hogi jab us
      // method ka account add ho. Return window (din) aur Owner ka
      // WhatsApp number (shift PDF report bhejne ke liye).
      paymentAccounts: [],
      returnWindowDays: 7,
      reportWhatsApp: '03368347648',
      // v1.1.13: Daily Backup on WhatsApp — auto daily backup ON/OFF +
      // time; lastAutoAt/lastSentAt/lastSentFile sirf record ke liye.
      backup: { enabled: false, time: '21:00', lastAutoAt: null, lastSentAt: null, lastSentFile: null }
    }
  };
}

function saleDateOf(s) {
  return s.createdAt || s.date || s.timestamp || s.time || '';
}

const DB = {
  state: emptyState(),
  dataFile: DATA_FILE,
  backupDir: BACKUP_DIR,
  // Set by load(): 'bak' when the main file was corrupt and the .bak copy
  // was used, 'fresh' when neither file existed and seed/empty was used.
  recoveredFromBackup: false,
  loadError: null,
  // In-memory indexes (never serialised). Rebuilt by buildIndexes().
  indexes: null,

  /* ---------- indexes ---------- */
  buildIndexes() {
    const st = this.state;
    const idx = {
      productById: new Map(),
      productBySku: new Map(),
      productByBarcode: new Map(),
      branchById: new Map(),
      customerById: new Map(),
      customerByPhone: new Map(),
      supplierById: new Map(),
      supplierByName: new Map(),
      saleById: new Map(),
      saleByClientRef: new Map(),
      userByUsername: new Map(),
      maxId: {},
      // branch key ('all' + per-branch) -> sales sorted by date asc
      salesByBranch: new Map(),
      // branch key -> stock movements sorted by date asc
      movementsByBranch: new Map()
    };
    const trackMax = (coll, id) => {
      if (typeof id === 'number' && (!idx.maxId[coll] || id > idx.maxId[coll])) idx.maxId[coll] = id;
    };
    const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
    (st.products || []).forEach((p) => {
      idx.productById.set(String(p.id), p);
      if (p.sku && String(p.sku).trim()) idx.productBySku.set(norm(p.sku), p);
      if (p.barcode && String(p.barcode).trim()) idx.productByBarcode.set(String(p.barcode).trim(), p);
      trackMax('products', p.id);
    });
    (st.branches || []).forEach((b) => { idx.branchById.set(String(b.id), b); trackMax('branches', b.id); });
    (st.customers || []).forEach((c) => {
      idx.customerById.set(String(c.id), c);
      if (c.phone && String(c.phone).trim()) idx.customerByPhone.set(String(c.phone).replace(/\D/g, ''), c);
      trackMax('customers', c.id);
    });
    (st.suppliers || []).forEach((s) => {
      idx.supplierById.set(String(s.id), s);
      if (s.name && String(s.name).trim()) idx.supplierByName.set(norm(s.name), s);
      trackMax('suppliers', s.id);
    });
    (st.sales || []).forEach((s) => {
      idx.saleById.set(String(s.id), s);
      if (s.clientRef) idx.saleByClientRef.set(String(s.clientRef), s);
      trackMax('sales', s.id);
      const key = s.branchId == null ? 'all' : String(s.branchId);
      if (!idx.salesByBranch.has(key)) idx.salesByBranch.set(key, []);
      idx.salesByBranch.get(key).push(s);
      // 'all' holds every sale once — a sale whose branch is already
      // 'all' (unassigned) must not be pushed a second time.
      if (key !== 'all') {
        if (!idx.salesByBranch.has('all')) idx.salesByBranch.set('all', []);
        idx.salesByBranch.get('all').push(s);
      }
    });
    idx.salesByBranch.forEach((arr) => arr.sort((a, b) => String(saleDateOf(a)).localeCompare(String(saleDateOf(b)))));
    (st.stockMovements || []).forEach((m) => {
      trackMax('stockMovements', m.id);
      const key = m.branchId == null ? 'all' : String(m.branchId);
      if (!idx.movementsByBranch.has(key)) idx.movementsByBranch.set(key, []);
      idx.movementsByBranch.get(key).push(m);
      if (key !== 'all') {
        if (!idx.movementsByBranch.has('all')) idx.movementsByBranch.set('all', []);
        idx.movementsByBranch.get('all').push(m);
      }
    });
    idx.movementsByBranch.forEach((arr) => arr.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
    (st.appUsers || []).forEach((u) => {
      if (u.username) idx.userByUsername.set(norm(u.username), u);
      trackMax('appUsers', u.id);
    });
    ['purchases', 'expenses', 'employees', 'transfers', 'cashSessions', 'shifts'].forEach((coll) => {
      (st[coll] || []).forEach((r) => trackMax(coll, r.id));
    });
    this.indexes = idx;
    return idx;
  },

  _idx() {
    return this.indexes || this.buildIndexes();
  },

  /* O(1) lookups — fall back to a scan only if indexes are unavailable. */
  productById(id) {
    if (id == null) return undefined;
    const hit = this._idx().productById.get(String(id));
    if (hit) return hit;
    return (this.state.products || []).find((p) => String(p.id) === String(id));
  },
  productBySku(sku) {
    if (!sku || !String(sku).trim()) return undefined;
    const hit = this._idx().productBySku.get(String(sku).trim().toLowerCase());
    if (hit) return hit;
    return (this.state.products || []).find((p) => p.sku && String(p.sku).trim().toLowerCase() === String(sku).trim().toLowerCase());
  },
  productByBarcode(code) {
    if (!code || !String(code).trim()) return undefined;
    const hit = this._idx().productByBarcode.get(String(code).trim());
    if (hit) return hit;
    return (this.state.products || []).find((p) => p.barcode && String(p.barcode).trim() === String(code).trim());
  },
  productByBarcodeOrSku(code) {
    return this.productByBarcode(code) || this.productBySku(code);
  },
  branchById(id) {
    if (id == null) return undefined;
    return this._idx().branchById.get(String(id)) ||
      (this.state.branches || []).find((b) => String(b.id) === String(id));
  },
  customerById(id) {
    if (id == null) return undefined;
    return this._idx().customerById.get(String(id)) ||
      (this.state.customers || []).find((c) => String(c.id) === String(id));
  },
  customerByPhone(phone) {
    if (!phone || !String(phone).trim()) return undefined;
    const digits = String(phone).replace(/\D/g, '');
    if (!digits) return undefined;
    return this._idx().customerByPhone.get(digits) ||
      (this.state.customers || []).find((c) => c.phone && String(c.phone).replace(/\D/g, '') === digits);
  },
  supplierById(id) {
    if (id == null) return undefined;
    return this._idx().supplierById.get(String(id)) ||
      (this.state.suppliers || []).find((s) => String(s.id) === String(id));
  },
  saleById(id) {
    if (id == null) return undefined;
    return this._idx().saleById.get(String(id)) ||
      (this.state.sales || []).find((s) => String(s.id) === String(id));
  },
  saleByClientRef(ref) {
    if (!ref) return undefined;
    return this._idx().saleByClientRef.get(String(ref));
  },
  // v1.1.12: shift lookups. openShiftForUser returns the user's single
  // open shift (status 'open', no closedAt), or undefined.
  shiftById(id) {
    if (id == null) return undefined;
    return (this.state.shifts || []).find((s) => String(s.id) === String(id));
  },
  openShiftForUser(userId) {
    if (userId == null) return undefined;
    return (this.state.shifts || []).find((s) =>
      String(s.userId) === String(userId) &&
      (String(s.status || '').toLowerCase() === 'open' || !s.closedAt));
  },
  paymentAccountById(id) {
    if (id == null) return undefined;
    const accs = (this.state.settings && this.state.settings.paymentAccounts) || [];
    return accs.find((a) => String(a.id) === String(id));
  },
  // v1.1.12: return window in days (Owner can change it in Settings,
  // 1–365). Old data files have no value — default 7.
  returnWindowDays() {
    const d = Number(this.state.settings && this.state.settings.returnWindowDays);
    if (!d || d < 1 || d > 365) return 7;
    return Math.floor(d);
  },
  userByUsername(username) {
    if (!username || !String(username).trim()) return undefined;
    return this._idx().userByUsername.get(String(username).trim().toLowerCase());
  },

  /* ---------- load / save (atomic + .bak recovery) ---------- */
  load() {
    // v1.1.9: the recovery flags are STICKY on purpose — load() runs
    // once per renderer module at startup (ui.js, pos.js, products.js,
    // stock.js, transfer-bill.js all call it on the same DB object),
    // so a later clean re-read of the just-recovered file must NOT
    // wipe the first load's recovery report before init() shows it.
    // A load that recovers or fails overwrites the flags with its own
    // report; a clean load leaves them exactly as they were.
    const readState = (file) => {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      return Object.assign(emptyState(), parsed);
    };
    // v1.1.9 (2026-11-15 incident): the newest backup can itself be the
    // empty state, so a recovery never trusts it blindly — it takes the
    // newest backup that actually has products (or, failing that, logins).
    const recoverFromGoodBackup = (why) => {
      const good = this.newestGoodBackup();
      if (!good.ok) return false;
      this.state = good.state;
      this.recoveredFromBackup = true;
      this.loadError = why + ' — backup "' + good.name + '" se data wapas laya gaya hai.';
      try { this._saveRecovered(); } catch (saveErr) { /* keep running on the recovered state */ }
      return true;
    };
    // v1.1.9 one-time fresh-seed migration: the user chose a fresh start
    // for this release, so the first launch on a lost or empty state
    // loads the new seed (12 products, logins) instead of starting
    // empty. Flag-guarded (settings.v119FreshSeedApplied) — once
    // applied, later losses auto-recover from a good backup instead of
    // re-seeding. The write uses _saveRecovered() (atomic, no .bak
    // touch): the file on disk is empty/corrupt and must never become
    // the last-good .bak copy (same rule as recoverFromGoodBackup).
    const applyFreshSeed = () => {
      try {
        if (!fs.existsSync(SEED_FILE)) return false;
        const raw = fs.readFileSync(SEED_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        delete parsed._note;
        // v1.1.9 fix (2026-11-15): the user's laptop already has an
        // Owner login he created after the data loss (0 products, 1
        // user), so the migration must keep logins he already has —
        // replacing the user list would delete his Owner. Existing
        // users WIN over seed users: they go first, a seed user is
        // skipped when its username already exists, and the seed
        // Owner is skipped when an existing user already has the
        // Owner role (his PIN wins, so there is never a second Owner).
        const existingUsers = (this.state.appUsers || []).slice();
        const oldSettings = Object.assign({}, this.state.settings || {});
        this.state = Object.assign(emptyState(), parsed);
        const seedUsers = this.state.appUsers || [];
        const merged = existingUsers.slice();
        for (const s of seedUsers) {
          const nameTaken = merged.some((m) => String(m.username || '').toLowerCase() === String(s.username || '').toLowerCase());
          if (nameTaken) continue;
          if (s.role === 'Owner' && merged.some((m) => m.role === 'Owner')) continue;
          merged.push(s);
        }
        this.state.appUsers = merged;
        this.state.settings = Object.assign({}, parsed.settings || {}, oldSettings, { v119FreshSeedApplied: true });
        this.recoveredFromBackup = true;
        this.loadError = 'Naya data load ho gaya hai — 12 products aur logins tayyar hain.';
        try { this._saveRecovered(); } catch (saveErr) { /* keep running on the seeded state */ }
        return true;
      } catch (e) {
        return false;
      }
    };
    if (fs.existsSync(DATA_FILE)) {
      try {
        this.state = readState(DATA_FILE);
        // The file parses but holds no products — the 2026-11-15
        // empty-state start. v1.1.9 fresh seed FIRST (the fresh start
        // the user chose): first launch with no products becomes the
        // new seed. Only if the seed cannot be applied (already
        // applied, or no seed file) fall back to auto-recovery from a
        // good backup. NOTE: the trigger is products == 0 alone, not
        // products == 0 AND users == 0 — the user's laptop already
        // has an Owner login he created after the data loss, and
        // applyFreshSeed merges existing users so his Owner survives.
        if ((this.state.products || []).length === 0) {
          const seeded = !((this.state.settings || {}).v119FreshSeedApplied) && applyFreshSeed();
          if (!seeded && !recoverFromGoodBackup('Khaali data mila')) {
            this.recoveredFromBackup = false;
            this.loadError = 'Khaali data mila aur koi acha backup nahi mila — Backup se restore karein ya naya data add karein.';
          }
        }
      } catch (e) {
        // Main file is corrupt — try the last-good backup copy.
        try {
          this.state = readState(BAK_FILE);
          this.recoveredFromBackup = true;
          this.loadError = 'Main data file kharab thi — pichli achi copy (.bak) se data wapas laya gaya hai.';
          try { this.save(); } catch (saveErr) { /* keep running on the recovered state */ }
        } catch (bakErr) {
          // v1.1.9: .bak also failed — try the newest GOOD backup
          // before giving up and starting empty.
          if (!recoverFromGoodBackup('Data file kharab thi')) {
            // v1.1.9 one-time fresh seed (same rule as the empty
            // state): only when the migration has not been applied yet.
            const seeded = !((this.state.settings || {}).v119FreshSeedApplied) && applyFreshSeed();
            if (!seeded) {
              this.state = emptyState();
              this.recoveredFromBackup = false;
              this.loadError = 'Data file kharab thi aur backup bhi nahi mila — khaali data se shuru kiya gaya hai. Backup se restore karein.';
            }
          }
        }
      }
    } else if (fs.existsSync(SEED_FILE)) {
      const raw = fs.readFileSync(SEED_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      delete parsed._note;
      this.state = Object.assign(emptyState(), parsed);
      if (!this.state.settings) this.state.settings = {};
      // v1.1.9: a seed load counts as the fresh seed being applied, so
      // a later data-loss empty state auto-recovers from a good backup
      // instead of re-seeding.
      this.state.settings.v119FreshSeedApplied = true;
      this.save();
    } else {
      this.state = emptyState();
      this.save();
    }
    // Settings defaults for older data files.
    if (!this.state.settings) this.state.settings = {};
    if (this.state.settings.sessionTimeoutMinutes == null) this.state.settings.sessionTimeoutMinutes = 15;
    // v1.1.12 defaults for older data files (no re-seed, no data loss).
    if (!Array.isArray(this.state.shifts)) this.state.shifts = [];
    if (!Array.isArray(this.state.settings.paymentAccounts)) this.state.settings.paymentAccounts = [];
    if (this.state.settings.returnWindowDays == null) this.state.settings.returnWindowDays = 7;
    if (!this.state.settings.reportWhatsApp) this.state.settings.reportWhatsApp = '03368347648';
    // v1.1.13 defaults for older data files (no re-seed, no data loss).
    if (!this.state.settings.backup || typeof this.state.settings.backup !== 'object') {
      this.state.settings.backup = { enabled: false, time: '21:00', lastAutoAt: null, lastSentAt: null, lastSentFile: null };
    } else {
      if (this.state.settings.backup.enabled == null) this.state.settings.backup.enabled = false;
      if (!this.state.settings.backup.time) this.state.settings.backup.time = '21:00';
      if (!('lastAutoAt' in this.state.settings.backup)) this.state.settings.backup.lastAutoAt = null;
      if (!('lastSentAt' in this.state.settings.backup)) this.state.settings.backup.lastSentAt = null;
      if (!('lastSentFile' in this.state.settings.backup)) this.state.settings.backup.lastSentFile = null;
    }
    // v1.1.3 one-time migration: existing installs were seeded before the
    // RARA Township franchise login existed, so seed.json alone never
    // reaches them. Add the login once (username 'township', default PIN
    // 1234, Franchise, branch 3) and remember it with a flag — the flag
    // stops the login coming back if the Owner later deletes or disables
    // it on purpose. Fresh installs get the same login from seed.json.
    if (!this.state.settings.townshipLoginSeeded) {
      this.state.settings.townshipLoginSeeded = true;
      const hasTownship = (this.state.appUsers || []).some((u) => String(u.username || '').toLowerCase() === 'township');
      const townshipBranch = (this.state.branches || []).find((b) => String(b.id) === '3');
      if (!hasTownship && townshipBranch) {
        this.state.appUsers = this.state.appUsers || [];
        this.state.appUsers.push({
          id: this.nextId('appUsers'),
          name: 'RARA Township', username: 'township',
          pinHash: this.hashPin('1234'),
          role: 'Franchise', branchId: townshipBranch.id, branchName: townshipBranch.name,
          isActive: true,
        });
        try { this.save(); } catch (e) { /* migration runs again next load */ }
      }
    }
    // v1.1.5 one-time migration: existing installs were seeded before the
    // RARA Outlet salesman login existed, so seed.json alone never
    // reaches them. Add the login once (username 'salesman', default PIN
    // 1234, Salesman, branch 2) and remember it with a flag — the flag
    // stops the login coming back if the Owner later deletes or disables
    // it on purpose. Fresh installs get the same login from seed.json.
    if (!this.state.settings.salesmanLoginSeeded) {
      this.state.settings.salesmanLoginSeeded = true;
      const hasSalesman = (this.state.appUsers || []).some((u) => String(u.username || '').toLowerCase() === 'salesman');
      const outletBranch = (this.state.branches || []).find((b) => String(b.id) === '2');
      if (!hasSalesman && outletBranch) {
        this.state.appUsers = this.state.appUsers || [];
        this.state.appUsers.push({
          id: this.nextId('appUsers'),
          name: 'Outlet Salesman', username: 'salesman',
          pinHash: this.hashPin('1234'),
          role: 'Salesman', branchId: outletBranch.id, branchName: outletBranch.name,
          isActive: true,
        });
        try { this.save(); } catch (e) { /* migration runs again next load */ }
      }
    }
    // v1.1.5 one-time migration: the bill location is branch-specific —
    // the receipt prints ONLY the sale branch's address line (no branch
    // name). Set the Outlet (branch 2) and Township (branch 3) addresses
    // to the Owner's exact texts. Branch 1 (Main Warehouse) keeps its
    // existing address. Guarded by a flag so an Owner edit afterwards is
    // never overwritten. Fresh installs get the same addresses from
    // seed.json.
    if (!this.state.settings.billAddressesSeeded) {
      this.state.settings.billAddressesSeeded = true;
      const setAddr = (id, address) => {
        const b = (this.state.branches || []).find((x) => String(x.id) === String(id));
        if (b) b.address = address;
      };
      setAddr(2, 'RARA Outlet Near Lady Park, Railway bannu city');
      setAddr(3, 'RARA Outlet 2, Khan Plaza, Link Road Chowk, Township, Bannu');
      try { this.save(); } catch (e) { /* migration runs again next load */ }
    }
    this.buildIndexes();
    return this.state;
  },

  // Atomic save: keep a .bak copy of the last good file, write to a temp
  // file in the same folder, then rename over the real file, so a crash
  // mid-write never leaves a half file. Indexes are rebuilt first so
  // they always match the state that was just saved.
  save() {
    fs.mkdirSync(dataDir, { recursive: true });
    this.buildIndexes();
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    // Preserve the previous good file as .bak before replacing it.
    try {
      if (fs.existsSync(DATA_FILE)) {
        const prev = fs.readFileSync(DATA_FILE, 'utf8');
        JSON.parse(prev); // only back up a file that parses
        fs.writeFileSync(BAK_FILE, prev, 'utf8');
      }
    } catch (e) { /* a corrupt previous file is not worth backing up */ }
    fs.renameSync(tmpFile, DATA_FILE);
  },

  // Atomic write of the current state WITHOUT touching the .bak copy.
  // Used after a recovery (v1.1.9): the file on disk is corrupt or
  // empty, and it must never become the "last good" .bak copy.
  _saveRecovered() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  },

  nextId(collection) {
    const idx = this._idx();
    if (typeof idx.maxId[collection] === 'number') return idx.maxId[collection] + 1;
    const rows = this.state[collection] || [];
    let max = 0;
    for (const row of rows) {
      if (typeof row.id === 'number' && row.id > max) max = row.id;
    }
    return max + 1;
  },

  hashPin(pin) {
    return crypto.createHash('sha256').update(String(pin) + ':rara-pos-salt').digest('hex');
  },

  checkPin(user, pin) {
    if (!user || !user.pinHash) return false;
    return user.pinHash === this.hashPin(pin);
  },

  /* ---------- PIN brute-force protection (v1.1.5) ---------- */
  // After LOCKOUT_AFTER consecutive wrong PINs for one username, that
  // login is locked for LOCKOUT_MINUTES minutes. The counter and the
  // lock live in state.loginSecurity (the local data file), so restarting
  // the app does NOT reset them. A successful login clears the counter.
  // There is NO reset path except waiting out the lock (or a successful
  // Owner login resetting that Owner's own counter) — a locked-out Owner
  // cannot be unlocked by any non-Owner user.
  LOCKOUT_AFTER: 5,
  LOCKOUT_MINUTES: 15,
  _loginSecurity() {
    if (!this.state.loginSecurity || typeof this.state.loginSecurity !== 'object') this.state.loginSecurity = {};
    return this.state.loginSecurity;
  },
  _loginSecKey(username) { return String(username == null ? '' : username).trim().toLowerCase(); },
  // { locked: bool, attempts: n, remainingMs, remainingMinutes }
  isLoginLocked(username) {
    const sec = this._loginSecurity();
    const rec = sec[this._loginSecKey(username)];
    if (!rec) return { locked: false, attempts: 0, remainingMs: 0, remainingMinutes: 0 };
    if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
      delete sec[this._loginSecKey(username)];
      try { this.save(); } catch (e) { /* lock clears on next load */ }
      return { locked: false, attempts: 0, remainingMs: 0, remainingMinutes: 0 };
    }
    if (rec.lockedUntil) {
      const remainingMs = rec.lockedUntil - Date.now();
      return { locked: true, attempts: rec.attempts || 0, remainingMs: remainingMs, remainingMinutes: Math.max(1, Math.ceil(remainingMs / 60000)) };
    }
    return { locked: false, attempts: rec.attempts || 0, remainingMs: 0, remainingMinutes: 0 };
  },
  // Call after a wrong PIN. Returns { locked: bool, attempts: n }.
  recordFailedLogin(username) {
    const sec = this._loginSecurity();
    const key = this._loginSecKey(username);
    const rec = sec[key] || { attempts: 0, lockedUntil: null };
    rec.attempts = (rec.attempts || 0) + 1;
    let locked = false;
    if (rec.attempts >= this.LOCKOUT_AFTER) {
      rec.lockedUntil = Date.now() + this.LOCKOUT_MINUTES * 60 * 1000;
      locked = true;
    }
    sec[key] = rec;
    try { this.save(); } catch (e) { /* counter lives in memory until the next save */ }
    return { locked: locked, attempts: rec.attempts };
  },
  // Call after a successful login — resets the counter to zero.
  recordSuccessfulLogin(username) {
    const sec = this._loginSecurity();
    const key = this._loginSecKey(username);
    if (sec[key]) {
      delete sec[key];
      try { this.save(); } catch (e) { /* cleared on next load */ }
    }
  },

  /* ---------- uniqueness (data layer — never UI-only) ---------- */
  // Returns { ok: true } or { ok: false, message } (Roman Urdu).
  // Empty values are ignored — e.g. a product without a barcode is never
  // a "duplicate barcode". excludeId skips the record being edited.
  checkUniqueness(collection, record, excludeId) {
    const same = (a, b) => String(a) === String(b);
    if (collection === 'products') {
      if (record.sku && String(record.sku).trim()) {
        const hit = this.productBySku(record.sku);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye SKU pehle se mojood hai (' + (hit.name || '') + ') — duplicate SKU allow nahi hai.' };
      }
      if (record.barcode && String(record.barcode).trim()) {
        const hit = this.productByBarcode(record.barcode);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye Barcode pehle se mojood hai (' + (hit.name || '') + ') — duplicate barcode allow nahi hai.' };
      }
    }
    if (collection === 'customers') {
      if (record.phone && String(record.phone).trim()) {
        const hit = this.customerByPhone(record.phone);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Is phone number par customer pehle se mojood hai (' + (hit.name || '') + ').' };
      }
    }
    if (collection === 'suppliers') {
      if (record.name && String(record.name).trim()) {
        const hit = this._idx().supplierByName.get(String(record.name).trim().toLowerCase());
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Is naam ka supplier pehle se mojood hai.' };
      }
    }
    if (collection === 'appUsers') {
      if (record.username && String(record.username).trim()) {
        const hit = this.userByUsername(record.username);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye username pehle se mojood hai — koi aur username chunein.' };
      }
    }
    if (collection === 'branches') {
      if (record.name && String(record.name).trim()) {
        const hit = (this.state.branches || []).find((b) => String(b.name).trim().toLowerCase() === String(record.name).trim().toLowerCase());
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Is naam ki branch pehle se mojood hai.' };
      }
    }
    return { ok: true };
  },

  // Scan the current data for duplicates. Reports only — never deletes
  // or changes user data. Returns { products: [], customers: [], ... }
  // where each entry is { field, value, ids: [], names: [] }.
  findDuplicates() {
    const out = { products: [], customers: [], suppliers: [], appUsers: [], branches: [] };
    const collect = (rows, keyFn, label) => {
      const seen = new Map();
      (rows || []).forEach((r) => {
        const key = keyFn(r);
        if (key == null || String(key).trim() === '') return;
        const k = String(key).trim().toLowerCase();
        if (!seen.has(k)) seen.set(k, []);
        seen.get(k).push(r);
      });
      const dups = [];
      seen.forEach((rowsForKey, k) => {
        if (rowsForKey.length > 1) dups.push({ field: label, value: k, ids: rowsForKey.map((r) => r.id), names: rowsForKey.map((r) => r.name || r.username || '') });
      });
      return dups;
    };
    out.products = out.products.concat(collect(this.state.products, (p) => p.sku, 'SKU'));
    out.products = out.products.concat(collect(this.state.products, (p) => p.barcode, 'Barcode'));
    out.customers = collect(this.state.customers, (c) => (c.phone || '').replace(/\D/g, ''), 'Phone');
    out.suppliers = collect(this.state.suppliers, (s) => s.name, 'Name');
    out.appUsers = collect(this.state.appUsers, (u) => u.username, 'Username');
    out.branches = collect(this.state.branches, (b) => b.name, 'Name');
    return out;
  },

  /* ---------- idempotent sales ---------- */
  // Insert a sale exactly once. If a sale with the same clientRef already
  // exists (double-submit / retry / double-click), the existing sale is
  // returned and nothing is inserted — so stock is never deducted twice.
  // Returns { sale, created: true|false }.
  createSale(sale) {
    if (sale.clientRef) {
      const existing = this.saleByClientRef(sale.clientRef);
      if (existing) return { sale: existing, created: false };
    }
    if (sale.id == null) sale.id = this.nextId('sales');
    this.state.sales = this.state.sales || [];
    this.state.sales.unshift(sale);
    this.buildIndexes();
    return { sale, created: true };
  },

  /* ---------- sales netting + product-wise profit (v1.1.6) ---------- */
  // Feature 3 rule, in ONE place so the Owner Dashboard, Sales History
  // and the franchise/salesman dashboards all count the same way:
  //   * a sale counts ("successful") unless it was cancelled or fully
  //     returned. A partial return still counts — only the returned
  //     part is subtracted.
  //   * returned money is the refund recorded on the sale's returns
  //     entries; a sale's net total is gross minus refunds, never below
  //     0 (a fully returned discounted bill must not go negative).
  // These helpers only READ — no sale record is ever changed by them.
  isSuccessfulSale(sale) {
    if (!sale) return false;
    var t = String(sale.status || '').toLowerCase();
    if (t === 'cancelled' || t === 'canceled' || t === 'returned' || t === 'refunded') return false;
    if (sale.isReturned) return false;
    return true;
  },
  isCancelledSale(sale) {
    if (!sale) return false;
    var t = String(sale.status || '').toLowerCase();
    return t === 'cancelled' || t === 'canceled' || !!sale.isCancelled;
  },
  returnsOf(sale) {
    return (sale && Array.isArray(sale.returns)) ? sale.returns : [];
  },
  returnsRefund(sale) {
    return this.returnsOf(sale).reduce(function (a, r) {
      return a + (Number(r && r.refund != null ? r.refund : 0) || 0);
    }, 0);
  },
  returnedQty(sale, productId) {
    var q = 0;
    this.returnsOf(sale).forEach(function (r) {
      (r.items || []).forEach(function (it) {
        if (String(it.productId) === String(productId)) q += Number(it.qty) || 0;
      });
    });
    return q;
  },
  saleTotalOf(sale) {
    return Number(sale && sale.total != null ? sale.total : 0) || 0;
  },
  // Delivery charges on a sale (v1.1.11): the amount charged for
  // delivery on this sale, stored on the sale record by the Sale
  // screen. Old sales (before v1.1.11) have no field — they charged
  // no delivery, so they read as 0. Delivery is part of sale.total,
  // so netSaleTotal() already includes it; a return refunds only the
  // returned items' amounts (processReturn in pos.js), never the
  // delivery charge.
  deliveryChargesOf(sale) {
    return Number(sale && sale.deliveryCharges != null ? sale.deliveryCharges : 0) || 0;
  },
  netSaleTotal(sale) {
    return Math.max(0, this.saleTotalOf(sale) - this.returnsRefund(sale));
  },
  // Owner cost basis (v1.1.6): the product's CURRENT purchasePrice.
  // franchisePrice is the franchisee's cost and is never used here.
  // For a product that no longer exists, fall back to the cost snapshot
  // recorded on the sale line at sale time.
  ownerUnitCost(item, product) {
    if (product) return Number(product.purchasePrice) || 0;
    if (item) return Number(item.cost != null ? item.cost : (item.purchasePrice || 0)) || 0;
    return 0;
  },
  // Franchise cost basis (v1.1.8): the product's CURRENT franchisePrice
  // — the rate the Owner charges the franchise per unit. Never the
  // Owner's purchasePrice. A product that no longer exists contributes
  // cost 0 (same as the franchise dashboard's math, which uses only
  // the product's franchisePrice).
  franchiseUnitCost(item, product) {
    if (product) return Number(product.franchisePrice) || 0;
    return 0;
  },
  // Per-product sales / cost / profit for a list of sales. Only
  // successful sales count in the money totals; cancelled sales are
  // excluded entirely, and partial returns subtract only the returned
  // product's amount. A fully returned product still gets a row (qty 0,
  // its returned qty shown) so the return stays visible; a cancelled
  // product gets no row at all. Costs are never invented: a product
  // with purchasePrice 0 contributes cost 0 (profit = sales) and sets
  // the costZero flag so the UI can say so plainly. costBasis (v1.1.8):
  // 'owner' (default) uses purchasePrice; 'franchise' uses
  // franchisePrice — the same numbers the Sales History profit stats
  // show, so they match the Dashboard exactly for the same date.
  // Returns { rows: [{productId, name, qty, returned, revenue, cost,
  // profit, unitCost, costZero}], totals: {qty, returned, revenue,
  // cost, profit}, netSales, netProfit, costZero, orders, returns }.
  // netSales/netProfit are the accurate sale totals (net of returns,
  // successful sales only); the rows' revenue is the same number when
  // no bill-level discounts exist.
  productWise(sales, products, costBasis) {
    var self = this;
    var basis = costBasis === 'franchise' ? 'franchise' : 'owner';
    var byId = {};
    (products || []).forEach(function (p) { byId[String(p.id)] = p; });
    var map = {};
    var orders = 0, returnsMoney = 0, netSales = 0;
    (sales || []).forEach(function (s) {
      returnsMoney += self.returnsRefund(s);
      if (self.isCancelledSale(s)) return;
      if (self.isSuccessfulSale(s)) {
        orders += 1;
        netSales += self.netSaleTotal(s);
      }
      var items = Array.isArray(s.items) ? s.items : [];
      items.forEach(function (it) {
        var pid = it.productId != null ? String(it.productId) : null;
        var prod = pid != null ? byId[pid] : null;
        var name = it.name || it.productName || (prod && prod.name) || 'Product';
        var key = pid != null ? pid : name;
        if (!map[key]) map[key] = { productId: pid, name: name, qty: 0, returned: 0, revenue: 0, cost: 0, profit: 0, unitCost: 0, costZero: false };
        var row = map[key];
        var unitCost = basis === 'franchise' ? self.franchiseUnitCost(it, prod) : self.ownerUnitCost(it, prod);
        row.unitCost = unitCost;
        if (!unitCost) row.costZero = true;
        var retQ = pid != null ? self.returnedQty(s, pid) : 0;
        var netQ = (Number(it.qty) || 0) - retQ;
        var price = Number(it.unitPrice != null ? it.unitPrice : (it.price || 0)) || 0;
        row.qty += netQ;
        row.returned += retQ;
        row.revenue += netQ * price;
        row.cost += netQ * unitCost;
      });
    });
    var rows = Object.keys(map).map(function (k) { return map[k]; });
    rows.forEach(function (r) { r.profit = r.revenue - r.cost; });
    rows.sort(function (a, b) { return b.revenue - a.revenue; });
    var totals = { qty: 0, returned: 0, revenue: 0, cost: 0, profit: 0 };
    rows.forEach(function (r) {
      totals.qty += r.qty; totals.returned += r.returned;
      totals.revenue += r.revenue; totals.cost += r.cost; totals.profit += r.profit;
    });
    var costZero = rows.some(function (r) { return r.qty > 0 && r.costZero; });
    return { rows: rows, totals: totals, netSales: netSales, netProfit: netSales - totals.cost, costZero: costZero, orders: orders, returns: returnsMoney };
  },

  /* ---------- Stock Transfer Bill values (v1.1.7) ---------- */
  // Per-item franchise + sale values for a transfer, from the product's
  // CURRENT prices — franchisePrice is what the Owner charges the
  // franchise/branch per unit, price is the retail sale price. No price
  // is ever invented: a product with franchisePrice 0 contributes
  // franchise value 0 and sets the franchiseZero flag so the UI can say
  // so plainly (same pattern as the v1.1.6 cost-0 note). The bill is
  // about stock GIVEN, so quantities are the dispatched qty (not the
  // received qty). Read-only — no transfer record is ever changed.
  // Returns { rows: [{productId, name, qty, franchisePrice, salePrice,
  // franchiseValue, saleValue, franchiseZero}], totals: {qty,
  // franchiseValue, saleValue}, franchiseZero }.
  transferBillValues(transfer, products) {
    var byId = {};
    (products || []).forEach(function (p) { byId[String(p.id)] = p; });
    var rows = [];
    var totals = { qty: 0, franchiseValue: 0, saleValue: 0 };
    var franchiseZero = false;
    (transfer && Array.isArray(transfer.items) ? transfer.items : []).forEach(function (it) {
      var prod = it.productId != null ? byId[String(it.productId)] : null;
      var qty = Number(it.qty) || 0;
      var fPrice = prod ? (Number(prod.franchisePrice) || 0) : 0;
      var sPrice = prod ? (Number(prod.price) || 0) : 0;
      if (qty > 0 && !fPrice) franchiseZero = true;
      var row = {
        productId: it.productId != null ? String(it.productId) : null,
        name: (prod && prod.name) || it.name || it.productName || 'Product',
        qty: qty, franchisePrice: fPrice, salePrice: sPrice,
        franchiseValue: qty * fPrice, saleValue: qty * sPrice,
        franchiseZero: !fPrice
      };
      rows.push(row);
      totals.qty += qty;
      totals.franchiseValue += row.franchiseValue;
      totals.saleValue += row.saleValue;
    });
    return { rows: rows, totals: totals, franchiseZero: franchiseZero };
  },

  /* ---------- indexed report query ---------- */
  // Sales in a date range for one branch ('all' for every branch), using
  // the branch+date index instead of scanning every sale. Dates are
  // 'YYYY-MM-DD' strings; the range is inclusive. Legacy sales with a
  // null branchId are included for every branch filter (they are
  // unassigned), matching the previous scan behaviour.
  salesInRange(fromISO, toISO, branchId) {
    const idx = this._idx();
    const key = branchId == null || branchId === 'all' ? 'all' : String(branchId);
    let arr = idx.salesByBranch.get(key) || [];
    if (key !== 'all') {
      const unassigned = idx.salesByBranch.get('all') || [];
      // 'all' holds every sale; unassigned ones are those with null branch.
      const extra = unassigned.filter((s) => s.branchId == null);
      arr = arr.concat(extra);
    }
    const from = fromISO ? String(fromISO).slice(0, 10) : null;
    const to = toISO ? String(toISO).slice(0, 10) : null;
    if (!from && !to) return arr.slice();
    return arr.filter((s) => {
      const d = String(saleDateOf(s)).slice(0, 10);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  },

  movementsInRange(fromISO, toISO, branchId) {
    const idx = this._idx();
    const key = branchId == null || branchId === 'all' ? 'all' : String(branchId);
    let arr = idx.movementsByBranch.get(key) || [];
    if (key !== 'all') {
      const extra = (idx.movementsByBranch.get('all') || []).filter((m) => m.branchId == null);
      arr = arr.concat(extra);
    }
    const from = fromISO ? String(fromISO).slice(0, 10) : null;
    const to = toISO ? String(toISO).slice(0, 10) : null;
    if (!from && !to) return arr.slice();
    return arr.filter((m) => {
      const d = String(m.date || '').slice(0, 10);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  },

  /* ---------- backup (verified, keeps last 7) ---------- */
  backup() {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const now = new Date();
      const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') +
        '_' + String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0') + '-' + String(now.getSeconds()).padStart(2, '0') +
        '-' + String(now.getMilliseconds()).padStart(3, '0');
      const file = path.join(BACKUP_DIR, 'rara-pos-backup-' + stamp + '.json');
      // Two backups in the same millisecond must never overwrite each
      // other — suffix until the name is free.
      let dest = file, n = 0;
      while (fs.existsSync(dest)) { n += 1; dest = path.join(BACKUP_DIR, 'rara-pos-backup-' + stamp + '-' + n + '.json'); }
      const payload = JSON.stringify(this.state, null, 2);
      fs.writeFileSync(dest, payload, 'utf8');
      // Verify: read it back and parse it. A backup that cannot be read
      // back is not a backup.
      const check = JSON.parse(fs.readFileSync(dest, 'utf8'));
      if (!check || !Array.isArray(check.products)) throw new Error('Backup verify nahi hua');
      // Prune to the newest MAX_BACKUPS files.
      const files = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith('rara-pos-backup-') && f.endsWith('.json'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      files.slice(MAX_BACKUPS).forEach((f) => { try { fs.unlinkSync(path.join(BACKUP_DIR, f.name)); } catch (e) { /* ignore */ } });
      return { ok: true, path: dest, name: path.basename(dest), at: now.toISOString() };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  },

  backupInfo() {
    try {
      if (!fs.existsSync(BACKUP_DIR)) return { lastBackup: null, count: 0, files: [] };
      const files = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith('rara-pos-backup-') && f.endsWith('.json'))
        .map((f) => {
          const st = fs.statSync(path.join(BACKUP_DIR, f));
          return { name: f, path: path.join(BACKUP_DIR, f), at: st.mtime.toISOString(), size: st.size };
        })
        .sort((a, b) => (b.at < a.at ? -1 : 1));
      return { lastBackup: files.length ? files[0].at : null, count: files.length, files };
    } catch (e) {
      return { lastBackup: null, count: 0, files: [], error: e && e.message ? e.message : String(e) };
    }
  },

  // v1.1.9 (2026-11-15 incident): the NEWEST backup is not trusted
  // blindly — after the data loss it was itself the empty state, so
  // "Restore Latest" kept restoring nothing. Scan backups newest-first
  // and take the first one that actually holds data: products present
  // (a real backup always has products and branches). If no backup has
  // products, fall back to the newest backup that at least has logins.
  // Returns { ok, name, at, state, products, sales, logins } or { ok: false }.
  newestGoodBackup() {
    const info = this.backupInfo();
    let loginFallback = null;
    for (const f of info.files) {
      let parsed = null;
      try { parsed = JSON.parse(fs.readFileSync(f.path, 'utf8')); } catch (e) { continue; }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.products) || !Array.isArray(parsed.branches)) continue;
      const logins = Array.isArray(parsed.appUsers) ? parsed.appUsers.length : 0;
      const sales = Array.isArray(parsed.sales) ? parsed.sales.length : 0;
      if (parsed.products.length > 0) {
        return { ok: true, name: f.name, at: f.at, state: Object.assign(emptyState(), parsed),
          products: parsed.products.length, sales, logins };
      }
      if (!loginFallback && logins > 0) {
        loginFallback = { ok: true, name: f.name, at: f.at, state: Object.assign(emptyState(), parsed),
          products: 0, sales, logins };
      }
    }
    return loginFallback || { ok: false };
  },

  // Replace current data with the newest GOOD backup (v1.1.9: the newest
  // backup can itself be the empty state — it is skipped, never
  // restored). Returns { ok, at, name, products, sales, logins } or
  // { ok: false, message } (Roman Urdu).
  restoreLatestBackup() {
    const info = this.backupInfo();
    if (!info.files.length) return { ok: false, message: 'Koi backup nahi mila — pehle backup banayein.' };
    // Read the good backup into memory FIRST: the safety backup below
    // writes a new file and prunes to the last 7, which must never be
    // able to push the good backup out before it is read.
    const good = this.newestGoodBackup();
    if (!good.ok) return { ok: false, message: 'Koi acha backup nahi mila — tamam backups khaali hain ya kharab hain.' };
    try {
      // Keep a safety copy of the current (possibly broken) state first.
      try { this.backup(); } catch (e) { /* ignore */ }
      this.state = good.state;
      if (!this.state.settings) this.state.settings = {};
      if (this.state.settings.sessionTimeoutMinutes == null) this.state.settings.sessionTimeoutMinutes = 15;
      // v1.1.12 defaults (same as load()).
      if (!Array.isArray(this.state.shifts)) this.state.shifts = [];
      if (!Array.isArray(this.state.settings.paymentAccounts)) this.state.settings.paymentAccounts = [];
      if (this.state.settings.returnWindowDays == null) this.state.settings.returnWindowDays = 7;
      if (!this.state.settings.reportWhatsApp) this.state.settings.reportWhatsApp = '03368347648';
      // v1.1.13 defaults (same as load()).
      if (!this.state.settings.backup || typeof this.state.settings.backup !== 'object') {
        this.state.settings.backup = { enabled: false, time: '21:00', lastAutoAt: null, lastSentAt: null, lastSentFile: null };
      } else {
        if (this.state.settings.backup.enabled == null) this.state.settings.backup.enabled = false;
        if (!this.state.settings.backup.time) this.state.settings.backup.time = '21:00';
        if (!('lastAutoAt' in this.state.settings.backup)) this.state.settings.backup.lastAutoAt = null;
        if (!('lastSentAt' in this.state.settings.backup)) this.state.settings.backup.lastSentAt = null;
        if (!('lastSentFile' in this.state.settings.backup)) this.state.settings.backup.lastSentFile = null;
      }
      this.save();
      return { ok: true, at: good.at, name: good.name, products: good.products, sales: good.sales, logins: good.logins };
    } catch (e) {
      return { ok: false, message: 'Backup restore nahi ho saka: ' + (e && e.message ? e.message : 'unknown error') };
    }
  },

  /* ---------- security: role-aware data access ---------- */
  // Purchase price is Owner-only. Every other role gets 0, so cost can
  // never leak into a sale record, a report or the dashboard for a
  // cashier/manager.
  costOf(product, user) {
    if (user && user.role === 'Owner') return Number(product && product.purchasePrice) || 0;
    return 0;
  },

  requireRole(user, roles, action) {
    const role = user && user.role;
    if (!user || roles.indexOf(role) === -1) {
      throw new Error('Is kaam ki permission nahi hai' + (action ? ' — ' + action : ''));
    }
    return true;
  },

  // A copy of the state safe to hand to a renderer for this role:
  // non-Owners never receive purchase/wholesale/franchise prices,
  // suppliers, purchases or logins (and non-Owner/non-Manager roles also
  // lose expenses, employees and cash sessions). PIN hashes are never
  // included for any role — logins are only ever checked via checkPin.
  //
  // FRANCHISE exception (v1.1.3, at the user's explicit instruction):
  // the RARA Township franchise login DOES see its OWN branch's profit,
  // so its copy KEEPS purchasePrice (profit = revenue - cost needs it)
  // and its OWN branch's sales, expenses, stock movements and transfers.
  // It still never receives suppliers, purchases, logins, employees or
  // cash sessions, and never any other branch's rows. Showing profit
  // necessarily reveals margins — that is the Owner's call.
  sanitizeState(user) {
    const role = user && user.role;
    const copy = JSON.parse(JSON.stringify(this.state));
    const ownBranch = user && user.branchId != null ? String(user.branchId) : null;
    copy.products = (copy.products || []).map((p) => {
      if (role !== 'Owner' && role !== 'Franchise') { p.purchasePrice = 0; p.wholesalePrice = 0; p.franchisePrice = 0; }
      return p;
    });
    if (role === 'Franchise' && ownBranch) {
      const own = (rows) => (rows || []).filter((r) => String(r.branchId) === ownBranch);
      const ownTransfer = (rows) => (rows || []).filter((r) => String(r.fromBranchId) === ownBranch || String(r.toBranchId) === ownBranch);
      copy.sales = own(copy.sales);
      copy.expenses = own(copy.expenses);
      copy.stockMovements = own(copy.stockMovements);
      copy.transfers = ownTransfer(copy.transfers);
      copy.branches = (copy.branches || []).filter((b) => String(b.id) === ownBranch);
    }
    if (role !== 'Owner') {
      copy.suppliers = [];
      copy.purchases = [];
      copy.appUsers = [];
    }
    if (role !== 'Owner' && role !== 'Manager' && role !== 'Franchise') {
      copy.expenses = [];
      copy.employees = [];
      copy.cashSessions = [];
    }
    if (role === 'Franchise') {
      copy.employees = [];
      copy.cashSessions = [];
    }
    return copy;
  },

  /* ---------- stock ---------- */
  // Total stock of a product across branches when branchId is omitted;
  // the stock held at one branch when it is given.
  stockOf(product, branchId) {
    if (!product) return 0;
    if (branchId === undefined || branchId === null) {
      if (typeof product.stock === 'number') return product.stock;
      return (product.branchStocks || []).reduce((sum, b) => sum + (b.qty || 0), 0);
    }
    const row = (product.branchStocks || []).find(b => b.branchId === branchId);
    return row ? row.qty : 0;
  },

  setStock(product, branchId, qty) {
    if (!product) return;
    qty = Math.max(0, Number(qty) || 0);
    product.branchStocks = product.branchStocks || [];
    const row = product.branchStocks.find(b => b.branchId === branchId);
    if (row) {
      row.qty = qty;
    } else {
      product.branchStocks.push({ branchId, qty });
    }
    this.recalcProductStock(product);
  },

  addMovement(movement) {
    const now = new Date().toISOString();
    const record = {
      id: this.nextId('stockMovements'),
      productId: movement.productId,
      productName: movement.productName || '',
      branchId: movement.branchId !== undefined ? movement.branchId : null,
      qty: movement.qty,
      date: movement.date || now,
      reason: movement.reason || '',
      user: movement.user || '',
      reference: movement.reference || ''
    };
    this.state.stockMovements.push(record);
    // Keep the movement index in step without a full rebuild.
    const idx = this.indexes;
    if (idx) {
      const key = record.branchId == null ? 'all' : String(record.branchId);
      const keys = key === 'all' ? ['all'] : [key, 'all'];
      keys.forEach((k) => {
        if (!idx.movementsByBranch.has(k)) idx.movementsByBranch.set(k, []);
        idx.movementsByBranch.get(k).push(record);
      });
      if (typeof idx.maxId.stockMovements !== 'number' || record.id > idx.maxId.stockMovements) idx.maxId.stockMovements = record.id;
    }
    return record;
  },

  // Recompute a product's total stock from its per-branch stocks.
  recalcProductStock(product) {
    if (!product) return 0;
    product.stock = (product.branchStocks || []).reduce((sum, b) => sum + (b.qty || 0), 0);
    return product.stock;
  }
};

module.exports = DB;
