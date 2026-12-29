// Shared helpers for the route handlers.

import { getSetting, setSetting, today } from '../db.js';
import { fetchUSDTWDRate } from './market.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const badRequest = (msg) => new HttpError(400, msg);

/** Self trades that are real ledger activity. */
export const isCounted = (t) => t.account_id == null && !isHistorySell(t);

/** Imported-history SELLs: fixed realized_pl, no lots. */
export const isHistorySell = (t) => t.action === 'SELL' && t.pl_manual === 1 && t.lots_consumed === 0;

/** Self-account history SELLs (the ones performance estimates as a round trip). */
export const isSelfHistorySell = (t) => t.account_id == null && isHistorySell(t);

/** What the shares of a SELL cost to buy (buy fee included): proceeds − sell fee − tax − realized P&L. */
export const sellCostBasis = (t) => t.shares * t.price - (t.fee || 0) - (t.tax || 0) - t.realized_pl;

/**
 * % return of one SELL, or null when the shares cost (next to) nothing — e.g. bonus shares from a
 * stock dividend (配股), where P&L ≈ proceeds and a percentage would be meaningless (+23900%).
 */
export function sellReturnPct(t) {
  const cost = sellCostBasis(t);
  return cost > t.shares * t.price * 0.01 ? (t.realized_pl / cost) * 100 : null;
}

/** Numeric setting: def when missing, unparsable or rejected by valid. */
export function settingFloat(key, def, valid = () => true) {
  const s = getSetting(key);
  if (s === '') return def;
  const v = Number(s);
  return Number.isFinite(v) && valid(v) ? v : def;
}

/** A synced setting holding a JSON list, as a Set of strings (empty when missing or broken). */
export function settingSet(key) {
  try {
    const a = JSON.parse(getSetting(key) || '[]');
    return new Set(Array.isArray(a) ? a.map(String) : []);
  } catch {
    return new Set();
  }
}
export const saveSettingSet = (key, set) => setSetting(key, set.size ? JSON.stringify([...set]) : '');

export const storedUSDTWDRate = () => settingFloat('usd_twd_rate', 32.0, (v) => v > 0);

/** The user's Taiwan brokerage fee discount (設定), 1 = no discount. */
export const twFeeDiscount = () => settingFloat('tw_fee_discount', 1.0, (v) => v > 0 && v <= 1);

export const toTWD = (v, currency, rate) => (currency === 'USD' ? v * rate : v);

/** Sum of realized P&L of SELLs, in TWD. */
export const realizedTWD = (sells, rate) => sells.reduce((s, t) => s + toTWD(t.realized_pl, t.currency, rate), 0);

/** Yahoo's .TW / .TWO suffixes mean Taiwan, anything else US. */
export const marketForSymbol = (symbol) => (symbol.endsWith('.TW') || symbol.endsWith('.TWO') ? 'TW' : 'US');

export const currencyForMarket = (market) => (market === 'TW' ? 'TWD' : 'USD');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real day from 1970 on: a year being typed (0202-…) isn't one. */
export const isDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s) || s < '1970') return false;
  const [y, m, d] = s.split('-').map(Number); // no Date round trip: 績效 checks thousands of dates
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
};

/**
 * Upper-cases the symbol, defaults market from the symbol and currency from the
 * market, and checks the date (empty = today). Mutates obj; throws 400.
 */
export function normalizeSymbolMarket(obj) {
  obj.symbol = String(obj.symbol || '').trim().toUpperCase();
  if (!obj.symbol) throw badRequest('股票代號不可為空');
  if (!obj.market) obj.market = marketForSymbol(obj.symbol);
  if (obj.market !== 'US' && obj.market !== 'TW') throw badRequest('market must be US or TW');
  if (!obj.currency) obj.currency = currencyForMarket(obj.market);
  if (!obj.date) obj.date = today();
  else if (!isDate(obj.date)) throw badRequest('日期格式需為 YYYY-MM-DD');
  return obj;
}

/** Cash a trade moves, in its own currency: a buy pays price + fee, a sell gets price − fee − tax. */
export const tradeCash = (t) => (t.action === 'BUY'
  ? -(t.shares * t.price + (t.fee || 0))
  : t.shares * t.price - (t.fee || 0) - (t.tax || 0));

/** part as a % of base; 0 when there is no base. */
export const pctOf = (part, base) => (base > 0 ? part / base * 100 : 0);

export const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0);

/** A filter: rows dated in one year. */
export const inYear = (year) => (r) => typeof r.date === 'string' && r.date.startsWith(`${year}-`);

export const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; // m is 1-based
export const daysInMonth = (y, m) => new Date(y, m, 0).getDate(); // m is 1-based
/** The month i months before today's: [y, m (1-based), 'YYYY-MM']. */
export function monthBack(today, i) {
  const [y, m] = today.split('-').map(Number);
  const d = new Date(y, m - 1 - i, 1);
  const [my, mm] = [d.getFullYear(), d.getMonth() + 1];
  return [my, mm, ymd(my, mm, 1).slice(0, 7)];
}

/** 'YYYY-MM-DD HH:MM:SS' in local time. */
export function fmtLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${today(d)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Store a fetched USD/TWD rate; returns the timestamp string. */
export function persistRate(rate, at) {
  const ts = fmtLocal(at);
  setSetting('usd_twd_rate', rate.toFixed(4));
  setSetting('usd_twd_rate_updated_at', ts);
  return ts;
}

/**
 * Fetch the live USD/TWD rate, persist it to settings and return it. Falls back
 * to the stored rate on failure.
 */
export async function refreshAndPersistRate() {
  try {
    const { rate, at } = await fetchUSDTWDRate();
    persistRate(rate, at);
    return rate;
  } catch (e) {
    console.warn('[forex] refresh failed, using stored rate:', e.message);
    return storedUSDTWDRate();
  }
}

/** Round half away from zero (Math.round(-2.5) is -2). */
export const goRound = (v) => (v < 0 ? -Math.round(-v) : Math.round(v));
export const round4 = (v) => goRound(v * 1e4) / 1e4;
export const round2 = (v) => goRound(v * 100) / 100;

/** Whole days between two YYYY-MM-DD dates. */
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

/** Bonus shares from a stock dividend (配股): a BUY at price 0 — no money in, not a market price. */
export const isBonusShares = (t) => t.action === 'BUY' && t.price === 0 && !(t.transfer || t.is_transfer);

/** Compare helpers for ORDER BY */
export const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Parse a JSON request body ('invalid JSON' → 400). */
export function body(req) {
  if (req.body == null || req.body === '') return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch (e) {
    throw badRequest('invalid JSON: ' + e.message);
  }
}

/** A JSON file to hand to the browser (backups). */
export function download(filename, content) {
  return { __download: true, filename, content, type: 'application/json' };
}
