// In-memory tables backed by localStorage.
//
// Every table lives in memory as an array of plain row objects and is saved to
// localStorage after each change. Tables marked `synced` are mirrored to one tab
// each in the user's Google Sheet (see js/cloud/sync.js); the others are local
// caches. Every change to a synced row is recorded in `pending` so the sync can
// merge this device's edits onto whatever the sheet currently holds.

const STORAGE_KEY = 'fw.db.v1';
const PENDING_KEY = 'fw.pending.v1';
const CACHE_KEY = 'fw.cache.v1';
const QUOTES_KEY = 'fw.quotes.v1'; // the last quotes seen; not in the cache blob, which can be megabytes

// Column types: int, real, text, nint (nullable int). `key` names the field
// that identifies a row across devices (default 'id').
export const SCHEMA = {
  asset_snapshots: {
    synced: true,
    columns: { id: 'int', date: 'text', cash_twd: 'real', cash_usd: 'real', stock_tw_value: 'real', stock_us_value: 'real', stock_value_twd: 'real', usd_twd_rate: 'real', total_asset: 'real', other_assets: 'real', note: 'text', created_at: 'text' },
    defaults: { usd_twd_rate: 32 },
  },
  stock_holdings: {
    synced: true, key: 'symbol',
    columns: { id: 'int', symbol: 'text', market: 'text', shares: 'real', avg_cost: 'real', currency: 'text', note: 'text' },
    defaults: { market: 'US', currency: 'USD' },
  },
  stock_transactions: {
    synced: true,
    columns: { id: 'int', symbol: 'text', market: 'text', action: 'text', shares: 'real', price: 'real', fee: 'real', tax: 'real', currency: 'text', date: 'text', realized_pl: 'real', pl_manual: 'int', lots_consumed: 'int', is_transfer: 'int', account_id: 'nint', note: 'text', created_at: 'text' },
    defaults: { market: 'US', currency: 'USD', lots_consumed: 1, account_id: null },
  },
  dividends: {
    synced: true,
    columns: { id: 'int', symbol: 'text', market: 'text', currency: 'text', amount: 'real', withheld: 'real', date: 'text', ex_date: 'text', note: 'text', created_at: 'text', estimated: 'nint' },
    defaults: { market: 'TW', currency: 'TWD' }, // estimated: 1 = 已扣稅費 worked out here, 0 = typed by the user, null = from before this was kept
  },
  expenses: {
    synced: true,
    columns: { id: 'int', type: 'text', amount: 'real', currency: 'text', fx_rate: 'real', fx_pending: 'int', category: 'text', date: 'text', note: 'text', created_at: 'text' },
    defaults: { type: 'expense', currency: 'TWD' },
  },
  other_assets: {
    synced: true,
    columns: { id: 'int', name: 'text', value: 'real', counted: 'int', updated: 'text', note: 'text', created_at: 'text' },
    defaults: { counted: 1 }, // counted: 0 = listed for the record only, never in net worth
  },
  managed_accounts: {
    synced: true,
    columns: { id: 'int', name: 'text', cash_twd: 'real', cash_usd: 'real', note: 'text', created_at: 'text' },
    defaults: {},
  },
  managed_snapshots: {
    synced: true,
    columns: { id: 'int', account_id: 'int', date: 'text', cash_twd: 'real', cash_usd: 'real', cash_total_twd: 'real', stock_tw_value_twd: 'real', stock_us_value_twd: 'real', stock_value_twd: 'real', cost_twd: 'real', unrealized_pl_twd: 'real', realized_pl_twd: 'real', total_value_twd: 'real', usd_twd_rate: 'real', detail_json: 'text', note: 'text', created_at: 'text' },
    defaults: { usd_twd_rate: 32, detail_json: '[]' },
  },
  managed_cash_movements: {
    synced: true,
    columns: { id: 'int', account_id: 'int', type: 'text', currency: 'text', amount: 'real', date: 'text', note: 'text', created_at: 'text' },
    defaults: {},
  },
  // ETF 配息組成 the user's AI looked up (etfmix.js), one per payout: date = its ex-date, else the record's date
  etf_payout_mix: {
    synced: true, key: (r) => `${r.symbol}|${r.date}`,
    columns: { id: 'int', symbol: 'text', date: 'text', dividend_pct: 'real', interest_pct: 'real', announced: 'text', source: 'text', created_at: 'text' },
    defaults: {},
  },
  // 年度總覽: the AI's review the user pasted back, one per year, with the numbers it was based on (annual.js)
  annual_reviews: {
    synced: true, key: 'year',
    columns: { id: 'int', year: 'int', review: 'text', facts_json: 'text', created_at: 'text', updated_at: 'text' },
    defaults: { facts_json: '{}' },
  },
  settings: {
    synced: true, key: 'key',
    columns: { id: 'int', key: 'text', value: 'text' },
    defaults: {},
  },
  // Local caches of Yahoo daily closes (filled and read by twr.js)
  price_history: {
    synced: false, key: (r) => `${r.symbol}|${r.date}`,
    columns: { symbol: 'text', date: 'text', close: 'real', adj_close: 'real' },
    defaults: {},
  },
  price_history_sync: {
    synced: false, key: 'symbol',
    columns: { symbol: 'text', from_date: 'text', synced_at: 'text' },
    defaults: {},
  },
  // Local cache of stock names shown next to symbols (filled by names.js)
  stock_names: {
    synced: false, key: 'symbol',
    columns: { symbol: 'text', name: 'text', fetched_at: 'text' },
    defaults: {},
  },
};

// Where device-only settings (a Gemini API key, a custom Yahoo proxy URL) used to be kept; both
// are gone, so load() deletes it — mostly so an old API key doesn't linger in the browser.
const RETIRED_LOCAL_SETTINGS_KEY = 'fw.localSettings.v1';

// Values reported for settings nobody has saved yet.
const SETTING_DEFAULTS = { usd_twd_rate: '32.0' };

export const SYNCED_TABLES = Object.keys(SCHEMA).filter((t) => SCHEMA[t].synced);

let tables = {};
let pending = {}; // table -> { up: Set(key), del: Set(key) }
let uploading = {}; // same shape: what the running sync took. Saved with pending until the sheet has it, so closing the page mid-sync loses nothing
const listeners = new Set();

function storage() {
  try { return window.localStorage; } catch { return null; }
}

export function rowKey(table, row) {
  const k = SCHEMA[table].key || 'id';
  return typeof k === 'function' ? k(row) : String(row[k]);
}

export function nowSQL() {
  // 'YYYY-MM-DD HH:MM:SS', UTC
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** Local calendar date 'YYYY-MM-DD' (today by default). */
export function today(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The local calendar date of a nowSQL() time ('' when there is none): 00:00–08:00 in Taiwan is still the day before in UTC. */
export function dateOfSQL(s) {
  const d = new Date(`${String(s || '').replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? '' : today(d);
}

/** Coerce a value to a column type, applying the table default for missing values. */
export function coerce(type, v, def) {
  if (v === undefined || v === null || v === '') {
    if (def !== undefined) return def;
    if (type === 'nint') return null;
    if (type === 'text') return '';
    return 0;
  }
  switch (type) {
    case 'int': case 'nint': {
      if (typeof v === 'boolean') return v ? 1 : 0;
      const n = Math.trunc(Number(v));
      return Number.isFinite(n) ? n : (type === 'nint' ? null : 0);
    }
    case 'real': {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }
    default:
      return String(v);
  }
}

export function normalizeRow(table, row) {
  const s = SCHEMA[table];
  const out = {};
  for (const [col, type] of Object.entries(s.columns)) {
    out[col] = coerce(type, row[col], s.defaults[col]);
  }
  return out;
}

function emptyTables() {
  const t = {};
  for (const name of Object.keys(SCHEMA)) t[name] = [];
  return t;
}

// ---------------------------------------------------------------- load / save

export function load() {
  tables = emptyTables();
  pending = {};
  uploading = {};
  const ls = storage();
  if (!ls) return;
  try { ls.removeItem(RETIRED_LOCAL_SETTINGS_KEY); } catch { /* ignore */ }
  try {
    const data = JSON.parse(ls.getItem(STORAGE_KEY) || '{}');
    const cache = JSON.parse(ls.getItem(CACHE_KEY) || '{}');
    for (const name of Object.keys(SCHEMA)) {
      const src = SCHEMA[name].synced ? data[name] : cache[name];
      if (Array.isArray(src)) tables[name] = src;
    }
    const p = JSON.parse(ls.getItem(PENDING_KEY) || '{}');
    for (const [name, v] of Object.entries(p)) {
      if (!SCHEMA[name]) continue; // a retired table (e.g. budgets): nothing syncs it any more
      pending[name] = { up: new Set(v.up || []), del: new Set(v.del || []) };
    }
  } catch (e) {
    console.error('db load failed', e);
  }
}

// Only the blobs that changed are rewritten: the price cache can be megabytes.
const dirty = new Set(); // 'data' | 'cache' | 'pending'
let saveTimer = null;
function scheduleSave(...what) {
  for (const w of what) dirty.add(w);
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 50);
}

function tablesWhere(synced) {
  const out = {};
  for (const name of Object.keys(SCHEMA)) if (SCHEMA[name].synced === synced) out[name] = tables[name];
  return out;
}

export function saveNow() {
  const ls = storage();
  if (!ls) return;
  try {
    if (dirty.has('data')) ls.setItem(STORAGE_KEY, JSON.stringify(tablesWhere(true)));
    if (dirty.has('pending')) {
      const p = {};
      for (const [name, v] of Object.entries(withKeys(pending, uploading))) {
        if (v.up.size || v.del.size) p[name] = { up: [...v.up], del: [...v.del] };
      }
      ls.setItem(PENDING_KEY, JSON.stringify(p));
    }
  } catch (e) {
    console.error('db save failed', e);
  }
  if (dirty.has('cache')) {
    try {
      ls.setItem(CACHE_KEY, JSON.stringify(tablesWhere(false)));
    } catch {
      // Price cache is rebuildable; drop it rather than fail.
      try { ls.removeItem(CACHE_KEY); } catch { /* ignore */ }
    }
  }
  dirty.clear();
}

// Listeners hear about each changed table once per task, not once per row.
const changedTables = new Set();
function notify(table) {
  if (!changedTables.size) {
    queueMicrotask(() => {
      const names = [...changedTables];
      changedTables.clear();
      for (const t of names) for (const fn of listeners) fn(t);
    });
  }
  changedTables.add(table);
}

function markChanged(table, key, deleted) {
  // Local caches (price history) change thousands of rows at a time and are
  // nobody's business but this device's.
  if (!SCHEMA[table].synced) { scheduleSave('cache'); return; }
  scheduleSave('data', 'pending');
  const p = (pending[table] ||= { up: new Set(), del: new Set() });
  if (deleted) { p.up.delete(key); p.del.add(key); } else { p.del.delete(key); p.up.add(key); }
  notify(table);
}

/** Subscribe to local changes (used by the sync scheduler). */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------------------------------------------------------------- queries

/** All rows of a table (shallow copies, safe to mutate). */
export function all(table) {
  return tables[table].map((r) => ({ ...r }));
}

/** Rows matching a predicate (copies). */
export function where(table, pred) {
  return tables[table].filter(pred).map((r) => ({ ...r }));
}

export function get(table, id) {
  const n = Number(id);
  const r = tables[table].find((x) => x.id === n);
  return r ? { ...r } : null;
}

export function findBy(table, field, value) {
  const r = tables[table].find((x) => x[field] === value);
  return r ? { ...r } : null;
}

function nextId(table) {
  // Time-based so two devices adding rows offline do not collide; always above
  // the current max so imported small integer ids keep sorting first.
  let max = 0;
  for (const r of tables[table]) if (r.id > max) max = r.id;
  const t = Date.now() * 10 + Math.floor(Math.random() * 10);
  return Math.max(max + 1, t);
}

/** Insert a row; fills id/created_at/defaults. Returns the stored copy. */
export function insert(table, row) {
  const s = SCHEMA[table];
  const r = normalizeRow(table, row);
  if ('id' in s.columns && !row.id) r.id = nextId(table);
  if ('created_at' in s.columns && !row.created_at) r.created_at = nowSQL();
  tables[table].push(r);
  markChanged(table, rowKey(table, r), false);
  return { ...r };
}

/** Patch the row with this id. Returns the updated copy, or null if missing. */
export function update(table, id, patch) {
  const n = Number(id);
  const i = tables[table].findIndex((x) => x.id === n);
  if (i < 0) return null;
  return replaceAt(table, i, { ...tables[table][i], ...patch });
}

/** Patch every row matching pred. Returns the number of rows changed. */
export function updateWhere(table, pred, patch) {
  let n = 0;
  tables[table].forEach((r, i) => {
    if (!pred(r)) return;
    replaceAt(table, i, { ...r, ...patch });
    n++;
  });
  return n;
}

function replaceAt(table, i, row) {
  const before = tables[table][i];
  const r = normalizeRow(table, row);
  const oldKey = rowKey(table, before);
  const newKey = rowKey(table, r);
  tables[table][i] = r;
  if (JSON.stringify(before) !== JSON.stringify(r)) {
    if (oldKey !== newKey) markChanged(table, oldKey, true);
    markChanged(table, newKey, false);
  }
  return { ...r };
}

/** Insert or replace by the table's identity key (stock_holdings: symbol, settings: key …). */
export function upsert(table, row) {
  const key = rowKey(table, normalizeRow(table, row));
  const i = tables[table].findIndex((x) => rowKey(table, x) === key);
  if (i < 0) return insert(table, row);
  const existing = tables[table][i];
  return replaceAt(table, i, { ...existing, ...row, id: existing.id ?? row.id });
}

export function remove(table, id) {
  const n = Number(id);
  return removeWhere(table, (x) => x.id === n);
}

export function removeWhere(table, pred) {
  const keep = [];
  let n = 0;
  for (const r of tables[table]) {
    if (pred(r)) { n++; markChanged(table, rowKey(table, r), true); } else keep.push(r);
  }
  tables[table] = keep;
  return n;
}

/** removeWhere that hands back copies of the removed rows (so the page can offer 復原). */
export function takeWhere(table, pred) {
  const taken = [];
  removeWhere(table, (r) => pred(r) && taken.push({ ...r }));
  return taken;
}

/** 復原: puts rows back with their own ids, skipping any id already there. Returns the ones inserted. */
export function insertMissing(table, rows) {
  const have = new Set(tables[table].map((r) => r.id));
  return rows.filter((r) => r?.id && !have.has(Number(r.id))).map((r) => insert(table, r));
}

// ---------------------------------------------------------------- transactions

/**
 * Run fn atomically: if it throws (or rejects), every table is restored.
 */
export async function transaction(fn) {
  // Rows are never mutated in place (every write stores a new object), so
  // copying the arrays is a complete snapshot.
  const snapT = {};
  for (const [k, v] of Object.entries(tables)) snapT[k] = v.slice();
  const snapP = {};
  for (const [k, v] of Object.entries(pending)) snapP[k] = { up: new Set(v.up), del: new Set(v.del) };
  try {
    return await fn();
  } catch (e) {
    tables = snapT;
    pending = snapP;
    scheduleSave('data', 'cache', 'pending');
    throw e;
  }
}

// ---------------------------------------------------------------- settings

/** A setting's stored value; when unset, its default (or ''). */
export function getSetting(key) {
  const r = tables.settings.find((x) => x.key === key);
  return r ? r.value : (SETTING_DEFAULTS[key] ?? '');
}

export function setSetting(key, value) {
  upsert('settings', { key, value: String(value) });
}

/** Every setting (defaults for the unset ones). */
export function allSettings() {
  const out = { ...SETTING_DEFAULTS };
  for (const r of tables.settings) out[r.key] = r.value;
  return out;
}

// ---------------------------------------------------------------- sync support

/** Take the set of changed keys (moves them out of pending). */
export function takePending() {
  uploading = pending;
  pending = {};
  return uploading;
}

/** The sync wrote everything it took. */
export function settlePending() {
  uploading = {};
  scheduleSave('pending');
}

/** Put keys back after a failed sync. */
export function restorePending() {
  pending = withKeys(pending, uploading);
  uploading = {};
  scheduleSave('pending');
}

/** `later` plus the keys of `earlier`; for a key in both, `later` says what happened to it. */
function withKeys(later, earlier) {
  const out = {};
  for (const name of new Set([...Object.keys(earlier), ...Object.keys(later)])) {
    const { up = [], del = [] } = later[name] ?? {};
    const cur = (out[name] = { up: new Set(up), del: new Set(del) });
    for (const k of earlier[name]?.up ?? []) if (!cur.del.has(k)) cur.up.add(k);
    for (const k of earlier[name]?.del ?? []) if (!cur.up.has(k)) cur.del.add(k);
  }
  return out;
}

export function hasPending() {
  return Object.values(pending).some((v) => v.up.size || v.del.size);
}

export function pendingCount() {
  return Object.values(pending).reduce((n, v) => n + v.up.size + v.del.size, 0);
}

/** Mark every synced row as changed (first push to a new sheet, after import). */
export function markAllPending() {
  for (const name of SYNCED_TABLES) {
    for (const r of tables[name]) markChanged(name, rowKey(name, r), false);
  }
}

/**
 * Merge sheet rows with local edits.
 *   remote: rows read from the sheet
 *   taken:  keys this sync is pushing (from takePending)
 *   live:   keys changed since the sync started (still in pending)
 * Replaces the local table with remote + taken edits + live edits. Returns
 * { toWrite: remote + taken edits, remoteDirty: toWrite differs from the sheet,
 *   localChanged: the local table's contents changed }.
 */
export function mergeTable(table, remote, taken) {
  const key = (r) => rowKey(table, r);
  const before = tables[table];
  const localByKey = new Map(before.map((r) => [key(r), r]));
  const remoteByKey = new Map(remote.map((r) => { const n = normalizeRow(table, r); return [key(n), n]; }));
  const merged = new Map(remoteByKey);
  const apply = (p) => {
    if (!p) return;
    for (const k of p.del) merged.delete(k);
    for (const k of p.up) {
      const r = localByKey.get(k);
      if (r) merged.set(k, r); else merged.delete(k);
    }
  };
  apply(taken);
  const toWrite = [...merged.values()];
  apply(pending[table]);
  tables[table] = [...merged.values()];
  const same = (a, b) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));
  const remoteDirty = toWrite.length !== remote.length || toWrite.some((r) => !same(r, remoteByKey.get(key(r))));
  const localChanged = tables[table].length !== before.length || tables[table].some((r) => !same(r, localByKey.get(key(r))));
  if (localChanged) scheduleSave('data');
  return { toWrite, remoteDirty, localChanged };
}

/** The last quotes this device saw: { symbol: quote }. */
export function savedQuotes() {
  try { return JSON.parse(storage()?.getItem(QUOTES_KEY)) || {}; } catch { return {}; }
}
/** Adds to them; ones not seen for a month (sold since) are dropped. */
export function saveQuotes(quotes) {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const kept = Object.entries({ ...savedQuotes(), ...quotes }).filter(([, q]) => q.fetched_at > since);
  try { storage()?.setItem(QUOTES_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* full: the next open waits for the quotes */ }
}

/** Wipe everything on this device (sign-out / switch account). */
let epoch = 0;
/** Bumped whenever this device's data is wiped (sign-out, another account, 清除): an old 復原 can't land in the new data. */
export const dataEpoch = () => epoch;

export function clearLocal() {
  epoch++;
  try { storage()?.removeItem('fw.gettingStartedHidden'); } catch { /* ignore */ } // empty again: 開始使用 may show again
  try { storage()?.removeItem(QUOTES_KEY); } catch { /* ignore */ }
  tables = emptyTables();
  pending = {};
  uploading = {};
  scheduleSave('data', 'cache', 'pending');
  saveNow();
}

/** For tests: replace state directly. */
export function _reset(data = {}) {
  tables = emptyTables();
  pending = {};
  uploading = {};
  for (const [k, v] of Object.entries(data)) tables[k] = v.map((r) => normalizeRow(k, r));
}
