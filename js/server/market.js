// Market data: quotes, USD/TWD rate, daily price history and dividend history.
//
// Every request is a Yahoo Finance chart call. Browsers cannot call Yahoo
// directly (no CORS), so requests go through a pass-through proxy
// (worker/yahoo-proxy.js) whose URL is in config.js. Without a
// proxy, quotes and the USD/TWD rate fall back to a provider registered by the
// cloud layer (GOOGLEFINANCE in the user's sheet); history and dividends are
// then unavailable.
//
// US prices: Yahoo only has the regular session plus pre/post-market, not the
// overnight session (23-hour trading since 2026-12-06). The proxy's /live route
// (Tiingo's 24x5 feed) has every session, so US quotes take their price from it
// when it answers; without it (worker has no Tiingo token) they stay Yahoo's.

import { DEFAULT_YAHOO_PROXY } from '../config.js';
import { dataEpoch, today } from '../db.js';
import { saveQuotes, savedQuotes } from './device.js';
import { addDays } from './twr_calc.js';

const QUOTE_TTL_MS = 5 * 60 * 1000;
const FOREX_TTL_MS = 30 * 60 * 1000;
const DIVIDEND_TTL_MS = 6 * 60 * 60 * 1000;
export const USDTWD_SYMBOL = 'USDTWD=X';

export class MarketUnavailableError extends Error {
  constructor(msg = '沒有設定行情代理（設定 → 行情來源），無法取得 Yahoo 歷史資料') {
    super(msg);
    this.name = 'MarketUnavailableError';
  }
}

export function proxyURL() {
  const u = (DEFAULT_YAHOO_PROXY || '').trim();
  return u.replace(/\/+$/, '');
}

export function hasProxy() {
  return proxyURL() !== '';
}

// Fallback for quotes when there is no proxy: async (symbols) => { [symbol]: { price, prevClose, name, currency } }
let quoteFallback = null;
export function setQuoteFallback(fn) {
  quoteFallback = fn;
}

/** GET a path on the proxy (Yahoo chart `/v8/finance/chart/SYM?...`, `/tw-names?...`) as JSON. */
async function proxyGetJSON(path, label) {
  const base = proxyURL();
  if (!base) throw new MarketUnavailableError();
  let resp;
  try {
    resp = await fetch(base + path, { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
  } catch (e) {
    throw new Error(`fetch ${label}: ${e.message}`);
  }
  if (!resp.ok) throw new Error(`proxy returned ${resp.status} for ${label}`);
  return resp.json();
}

/** 台股中文名稱 { '2330': '台積電' } for the given codes, from the proxy's /tw-names (TWSE open data). */
export const fetchTWNames = (codes) => proxyGetJSON(`/tw-names?codes=${codes.map(encodeURIComponent).join(',')}`, 'tw-names');

const chartPath = (symbol, query) => `/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;

// ---------------------------------------------------------------- quotes

const quoteCache = new Map(); // symbol -> quote
const inflight = new Map(); // symbol -> Promise
let lastFetchAt = null;

export function lastFetchTime() {
  return lastFetchAt;
}

export function invalidateCache() {
  quoteCache.clear();
  lastFetchAt = null;
}

function cached(symbol) {
  const q = quoteCache.get(symbol);
  if (!q) return null;
  if (Date.now() - Date.parse(q.fetched_at) > QUOTE_TTL_MS) return null;
  return q;
}

// Yahoo exchange code -> Google Finance's, for the quote page link (Taiwan ones are derived from the symbol)
const GOOGLE_EXCHANGE = {
  NMS: 'NASDAQ', NGM: 'NASDAQ', NCM: 'NASDAQ', NAS: 'NASDAQ',
  NYQ: 'NYSE', PCX: 'NYSEARCA', ASE: 'NYSEAMERICAN', BTS: 'BATS',
};

function makeQuote(symbol, price, prevClose, currency, name, exchange, type) {
  const q = {
    symbol, price, change: 0, change_percent: 0,
    currency: currency || '', name: name || '', exchange: GOOGLE_EXCHANGE[exchange] || '',
    type: type || '', // Yahoo instrumentType: 'EQUITY' | 'ETF' | 'MUTUALFUND' | …; '' when unknown (no proxy)
    fetched_at: new Date().toISOString(),
  };
  if (prevClose > 0) {
    q.change = price - prevClose;
    q.change_percent = q.change / prevClose * 100;
  }
  return q;
}

async function fetchQuoteYahoo(symbol) {
  const yr = await proxyGetJSON(chartPath(symbol, 'interval=1d&range=1d'), symbol);
  if (yr.chart?.error) throw new Error(`yahoo API error for ${symbol}: ${yr.chart.error.description}`);
  const res = yr.chart?.result?.[0];
  if (!res) throw new Error(`no results for ${symbol}`);
  const m = res.meta;
  return makeQuote(symbol, m.regularMarketPrice, m.chartPreviousClose, m.currency, m.shortName, m.exchangeName, m.instrumentType);
}

export async function fetchQuote(symbol) {
  const c = cached(symbol);
  if (c) return c;
  if (inflight.has(symbol)) return inflight.get(symbol);
  const p = (async () => {
    let q;
    if (hasProxy()) {
      q = await fetchQuoteYahoo(symbol);
    } else {
      const m = await fallbackQuotes([symbol]);
      q = m[symbol];
      if (!q) throw new Error(`no quote for ${symbol}`);
    }
    quoteCache.set(symbol, q);
    lastFetchAt = new Date();
    return q;
  })();
  inflight.set(symbol, p);
  try {
    return await p;
  } finally {
    inflight.delete(symbol);
  }
}

async function fallbackQuotes(symbols) {
  if (!quoteFallback) throw new MarketUnavailableError('沒有設定行情代理，也尚未登入 Google（GOOGLEFINANCE 報價需要登入）');
  const raw = await quoteFallback(symbols);
  const out = {};
  for (const [sym, r] of Object.entries(raw || {})) {
    if (r && r.price > 0) out[sym] = makeQuote(sym, r.price, r.prevClose, r.currency, r.name);
  }
  return out;
}

/**
 * The last quotes this device saw, to show something while fetchQuotes asks for new ones; symbols
 * never seen are absent. null when that gains nothing: none was seen, or fetchQuotes won't ask.
 */
export function lastQuotes(symbols) {
  if (symbols.every(cached)) return null;
  const seen = { ...savedQuotes(), ...Object.fromEntries(quoteCache) };
  const known = symbols.filter((s) => seen[s]?.price > 0);
  return known.length ? Object.fromEntries(known.map((s) => [s, seen[s]])) : null;
}

/** Fault-tolerant batch fetch: missing symbols are simply absent from the result. */
export async function fetchQuotes(symbols) {
  const results = {};
  const toFetch = [];
  for (const s of symbols) {
    const c = cached(s);
    if (c) results[s] = c; else toFetch.push(s);
  }
  if (!toFetch.length) return results;
  const epoch = dataEpoch();
  const keep = () => { if (epoch === dataEpoch()) saveQuotes(results); }; // wiped meanwhile (sign-out): leave nothing behind
  if (!hasProxy()) {
    try {
      const m = await fallbackQuotes(toFetch);
      for (const [s, q] of Object.entries(m)) { quoteCache.set(s, q); results[s] = q; }
      lastFetchAt = new Date();
      keep();
    } catch (e) {
      console.warn('quote fallback failed', e);
    }
    return results;
  }
  const [, live] = await Promise.all([
    Promise.all(toFetch.map(async (s) => {
      try {
        results[s] = await fetchQuote(s);
      } catch (e) {
        console.warn(`failed to fetch quote for ${s}:`, e.message);
      }
    })),
    fetchLiveUS(toFetch),
  ]);
  // The quote objects are the cached ones, so the live price stays for the cache's lifetime
  for (const [s, l] of Object.entries(live)) if (results[s]) applyLive(results[s], l);
  keep();
  return results;
}

// ---------------------------------------------------------------- US live price (every session)

// Yahoo's US symbols have no exchange suffix (2330.TW, USDTWD=X and ^GSPC are not US stocks)
const isUSTicker = (s) => /^[A-Z][A-Z0-9-]*$/.test(s);

const ET_CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** US trading session at a time: 'pre' 04:00–09:30, 'regular' to 16:00, 'post' to 20:00, else 'overnight' (New York time). */
export function usSession(ms) {
  const [h, m] = ET_CLOCK.format(ms).split(':').map(Number);
  const t = h * 60 + m;
  if (t >= 4 * 60 && t < 9 * 60 + 30) return 'pre';
  if (t >= 9 * 60 + 30 && t <= 16 * 60) return 'regular'; // the closing print is stamped 16:00
  if (t > 16 * 60 && t < 20 * 60) return 'post';
  return 'overnight';
}

/** Latest US prices from the proxy's /live route: { SYM: { price, prevClose, at } }; {} when unavailable. */
function fetchLiveUS(symbols) {
  const tickers = symbols.filter(isUSTicker).join(',');
  if (!tickers) return {};
  if (!liveInflight.has(tickers)) liveInflight.set(tickers, askLiveUS(tickers).finally(() => liveInflight.delete(tickers)));
  return liveInflight.get(tickers);
}
const liveInflight = new Map(); // tickers -> Promise: 總覽 and 績效 ask at the same time

async function askLiveUS(tickers) {
  let rows;
  try {
    rows = await proxyGetJSON(`/live?tickers=${tickers}`, 'live');
  } catch {
    return {}; // proxy without a Tiingo token (404), rate limit or network: Yahoo's price stays
  }
  const out = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const at = Date.parse(r.timestamp);
    if (r.tngoLast > 0 && !Number.isNaN(at)) out[String(r.ticker).toUpperCase()] = { price: r.tngoLast, prevClose: r.prevClose, at };
  }
  return out;
}

/** Puts a live price on a Yahoo quote: price, change vs the last regular close, and its session. */
function applyLive(q, l) {
  const prevClose = l.prevClose > 0 ? l.prevClose : q.price - q.change;
  q.price = l.price;
  q.change = prevClose > 0 ? l.price - prevClose : 0;
  q.change_percent = prevClose > 0 ? q.change / prevClose * 100 : 0;
  q.session = usSession(l.at);
  q.price_at = new Date(l.at).toISOString();
}

// ---------------------------------------------------------------- forex

let cachedRate = 0;
let cachedRateAt = null;

/** Live USD/TWD rate: { rate, at: Date }. Cached 30 minutes. */
export async function fetchUSDTWDRate() {
  if (cachedRateAt && Date.now() - cachedRateAt.getTime() < FOREX_TTL_MS && cachedRate > 0) {
    return { rate: cachedRate, at: cachedRateAt };
  }
  const rate = hasProxy()
    ? (await fetchQuoteYahoo(USDTWD_SYMBOL)).price
    : (await fallbackQuotes([USDTWD_SYMBOL]))[USDTWD_SYMBOL]?.price;
  if (!(rate > 0)) throw new Error(`invalid rate: ${rate}`);
  cachedRate = rate;
  cachedRateAt = new Date();
  return { rate, at: cachedRateAt };
}

export function invalidateForexCache() {
  cachedRate = 0;
  cachedRateAt = null;
}

// ---------------------------------------------------------------- daily closes

const unix = (d) => Math.floor(d.getTime() / 1000);

// End of the current UTC hour: a stable period2 lets the proxy's edge cache
// answer repeat history requests instead of every call missing.
const periodEnd = () => Math.ceil(Date.now() / 3600000) * 3600;

/**
 * Daily closes for symbol from `since` (Date) to `until` (Date, default now), oldest first:
 * [{ date, close, adj_close }]. close is split-adjusted, adj_close also folds
 * in dividends. The last bar may be today's in-progress price.
 */
export async function fetchDailyCloses(symbol, since, until = null) {
  const body = await proxyGetJSON(
    chartPath(symbol, `interval=1d&period1=${unix(since)}&period2=${until ? unix(until) : periodEnd()}`),
    `${symbol} history`);
  if (body.chart?.error) throw new Error(`yahoo history error for ${symbol}: ${body.chart.error.description}`);
  const res = body.chart?.result?.[0];
  if (!res || !res.indicators?.quote?.length) return [];
  const closes = res.indicators.quote[0].close || [];
  const adj = res.indicators.adjclose?.[0]?.adjclose || [];
  const offset = res.meta?.gmtoffset || 0;
  const out = [];
  (res.timestamp || []).forEach((ts, i) => {
    const c = closes[i];
    if (c == null || !(c > 0)) return;
    // Bars are stamped at market open; the exchange's offset keeps the date right.
    const date = new Date((ts + offset) * 1000).toISOString().slice(0, 10);
    const bar = { date, close: c, adj_close: adj[i] > 0 ? adj[i] : c };
    if (out.length && out[out.length - 1].date === date) out[out.length - 1] = bar;
    else out.push(bar);
  });
  return out;
}

// ---------------------------------------------------------------- forex on a date

const fxCache = new Map(); // `${currency}|${date}` -> { rate, date }

/**
 * Market rate of 1 `currency` in TWD on `date` (YYYY-MM-DD): that day's close, or the last
 * trading day before it (weekends, holidays). Without a proxy only today's rate is
 * available (GOOGLEFINANCE in the sheet), so that is used for any date.
 */
export async function fetchFxRate(currency, date) {
  const proxy = hasProxy();
  const key = `${currency}|${proxy ? date : today()}`; // no proxy: one (today's) rate for every date
  if (fxCache.has(key)) return fxCache.get(key);
  const symbol = `${currency}TWD=X`;
  let out;
  if (proxy) {
    const utc = (d) => new Date(`${d}T00:00:00Z`);
    // { onOrBefore: that day's or the last trading day's bar, any: the first bar } (nulls if none)
    const closesNear = async (sym) => {
      const bars = await fetchDailyCloses(sym, utc(addDays(date, -10)), utc(addDays(date, 1)));
      return { onOrBefore: bars.filter((b) => b.date <= date).pop() || null, any: bars[0] || null };
    };
    // A direct pair with no data (empty, 404 or a Yahoo error) still tries the US dollar route
    let direct = { onOrBefore: null, any: null };
    let directErr = null;
    try {
      direct = await closesNear(symbol);
    } catch (err) {
      directErr = err;
    }
    let bar = direct.onOrBefore;
    if (!bar && currency !== 'USD') {
      // Yahoo keeps almost no history for some pairs (CNYTWD=X has only the latest day):
      // go through the US dollar, 1 CNY = (TWD per USD) / (CNY per USD)
      try {
        const [usd, cur] = await Promise.all([closesNear(USDTWD_SYMBOL), closesNear(`${currency}=X`)]);
        if (usd.onOrBefore && cur.onOrBefore) {
          const d = usd.onOrBefore.date < cur.onOrBefore.date ? usd.onOrBefore.date : cur.onOrBefore.date;
          bar = { close: usd.onOrBefore.close / cur.onOrBefore.close, date: d };
        }
      } catch (err) {
        if (!direct.any) throw directErr || err; // offline: keep the network error
      }
    }
    bar ||= direct.any; // last resort: the direct pair's nearest bar after the date
    if (!bar) throw directErr || new Error(`查不到 ${currency} 匯率`);
    out = { rate: bar.close, date: bar.date };
  } else {
    const price = (await fallbackQuotes([symbol]))[symbol]?.price;
    if (!(price > 0)) throw new MarketUnavailableError(`查不到 ${currency} 匯率（沒有行情代理時需要登入），請手動填寫`);
    out = { rate: price, date: today() };
  }
  fxCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- dividends

const dividendCache = new Map(); // symbol|since -> { at, evs: a promise }

/** Yahoo's event time as a calendar date in fixed UTC+8, so it doesn't shift with the browser's timezone. */
const eventDate = (t) => new Date((t + 8 * 3600) * 1000).toISOString().slice(0, 10);

/**
 * Ex-dividend and split events since `since` (Date) up to a year ahead (announced ones), unordered:
 * { cash: [{ ex_date, per_share }], splits: [{ ex_date, ratio }] }. ratio is new shares per old share
 * (台股配股 1030:1000 → 1.03). per_share is as Yahoo reports it: divided by every later split.
 */
export function fetchDividendHistory(symbol, since) {
  const key = `${symbol}|${since.toISOString().slice(0, 10)}`;
  const e = dividendCache.get(key);
  if (e && Date.now() - e.at < DIVIDEND_TTL_MS) return e.evs;
  const evs = readDividendHistory(symbol, since); // the promise: two readers at once share one request
  dividendCache.set(key, { at: Date.now(), evs });
  evs.catch(() => dividendCache.delete(key));
  return evs;
}

async function readDividendHistory(symbol, since) {
  const body = await proxyGetJSON(
    chartPath(symbol, `interval=1mo&events=div,splits&period1=${unix(since)}&period2=${periodEnd() + 366 * 86400}`),
    `${symbol} dividends`);
  const events = body.chart?.result?.[0]?.events || {};
  return {
    cash: Object.values(events.dividends || {}).filter((d) => d.amount > 0)
      .map((d) => ({ ex_date: eventDate(d.date), per_share: d.amount })),
    splits: Object.values(events.splits || {}).filter((d) => d.numerator > 0 && d.denominator > 0)
      .map((d) => ({ ex_date: eventDate(d.date), ratio: d.numerator / d.denominator })),
  };
}

// ---------------------------------------------------------------- ETF holdings

const HOLDINGS_TTL_MS = 6 * 60 * 60 * 1000;
const holdingsCache = new Map(); // symbol -> { at, info }

/**
 * Yahoo's top holdings for symbol (quoteSummary topHoldings, usually the top 10):
 * { is_fund, holdings: [{ symbol, name, weight }], bond } with weights (and bond, the fund's
 * bond share) as fractions of the fund. is_fund is false for a plain stock.
 */
export async function fetchFundHoldings(symbol) {
  const e = holdingsCache.get(symbol);
  if (e && Date.now() - e.at < HOLDINGS_TTL_MS) return e.info;
  const body = await proxyGetJSON(`/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=quoteType,topHoldings`, `${symbol} holdings`);
  const res = body.quoteSummary?.result?.[0];
  if (!res) throw new Error(body.quoteSummary?.error?.description || `no holdings for ${symbol}`);
  const type = res.quoteType?.quoteType || '';
  const th = res.topHoldings;
  const raw = (v) => (typeof v?.raw === 'number' ? v.raw : 0);
  const info = {
    is_fund: (type === 'ETF' || type === 'MUTUALFUND') && !!th,
    holdings: (th?.holdings || [])
      .filter((x) => x.symbol && raw(x.holdingPercent) > 0)
      .map((x) => ({ symbol: x.symbol, name: x.holdingName || '', weight: raw(x.holdingPercent) })),
    bond: raw(th?.bondPosition),
  };
  holdingsCache.set(symbol, { at: Date.now(), info });
  return info;
}
