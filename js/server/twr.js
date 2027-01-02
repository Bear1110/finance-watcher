// Loads the inputs for the time-weighted-return math
// (twr_calc.js), keeps the local daily-close cache, and serves
// GET /api/stocks/performance and /api/stocks/{symbol}/history.

import * as db from '../db.js';
import { route } from './router.js';
import { isCounted, isHistorySell, pctOf, sellCostBasis, storedUSDTWDRate, sum, toTWD, twFeeDiscount, cmp, round4, goRound } from './util.js';
import { ledgerOrder } from './ledger.js';
import { fetchDailyCloses, fetchQuotes, hasProxy, MarketUnavailableError, USDTWD_SYMBOL } from './market.js';
import { queryDividends } from './dividends.js';
import {
  computePerformance, perfSegments, benchValues, benchReturn, entryIndex, versusBench, rollingYear, rollingSummary, yearlyCosts,
} from './twr_calc.js';
import { ownTrades, txnJSON } from './stocks.js';
import { includeOtherAssets } from './other_assets.js';
import { addDate, addDays, isDate } from './dates.js';
import { listSnapshots, netWorthSeries } from './networth.js';

// How long cached daily closes are trusted before the last week is refetched
// (the latest bar may have been an intraday price).
const PRICE_SYNC_TTL_MS = 30 * 60 * 1000;

// Optional settings date (YYYY-MM-DD) before which records are known to be
// incomplete; "全部", the chart and the heatmap start there.
export const PERF_START_KEY = 'perf_start_date';

// Offered as comparison lines, priced with dividend-adjusted closes so they are
// total returns like the portfolio's TWR.
export const perfBenchmarks = [
  { symbol: '0050.TW', label: '台灣50 (0050)', currency: 'TWD' },
  { symbol: 'SPY', label: 'S&P 500 (SPY)', currency: 'USD' },
  { symbol: 'QQQ', label: 'Nasdaq 100 (QQQ)', currency: 'USD' },
];

const utcDate = (s) => new Date(s + 'T00:00:00Z');

// Concurrent syncs (e.g. two dashboard loads at startup) run one after another,
// so the second reads the first one's cache instead of refetching everything.
let priceSyncChain = Promise.resolve();

/**
 * Makes sure price_history covers [need[sym], today] for each symbol, fetching
 * from Yahoo only what is missing or stale, and returns every symbol's closes,
 * oldest first. need: { symbol: 'YYYY-MM-DD' }. Fetch errors are logged; the
 * caller falls back to trade prices for symbols with no closes.
 */
export function syncPriceHistory(need) {
  const run = priceSyncChain.then(() => doSyncPriceHistory(need));
  priceSyncChain = run.catch(() => {});
  return run;
}

async function doSyncPriceHistory(need) {
  const jobs = [];
  const symbols = Object.keys(need);
  const nowMs = Date.now();
  for (const sym of symbols) {
    const from = need[sym];
    const sync = db.findBy('price_history_sync', 'symbol', sym);
    if (!sync || from < sync.from_date) {
      jobs.push({ sym, since: utcDate(addDays(from, -10)), from, reset: true });
      continue;
    }
    const t = Date.parse(sync.synced_at);
    if (!Number.isNaN(t) && nowMs - t < PRICE_SYNC_TTL_MS) continue;
    let since = new Date(nowMs - 7 * 86400000);
    const last = lastPriceDate(sym);
    if (isDate(last)) {
      const lt = utcDate(addDays(last, -7));
      if (lt < since) since = lt;
    }
    jobs.push({ sym, since, from: sync.from_date, last });
  }

  const results = await Promise.all(jobs.map(async (j) => {
    try {
      const closes = await fetchDailyCloses(j.sym, j.since);
      if (j.reset) return { closes, resetFrom: j.from };
      if (!rescaled(j.sym, closes, j.last)) return { closes, resetFrom: '' };
      return { closes: await fetchDailyCloses(j.sym, utcDate(addDays(j.from, -10))), resetFrom: j.from };
    } catch (err) {
      return { err };
    }
  }));

  const now = new Date().toISOString();
  jobs.forEach((j, i) => {
    const r = results[i];
    if (r.err) {
      console.warn(`price history for ${j.sym}:`, r.err.message);
      return;
    }
    savePriceHistory(j.sym, r.closes, r.resetFrom, now);
  });
  return loadPriceHistory(symbols);
}

/**
 * Whether Yahoo has divided its history since it was cached (a split or 配股): a day both have now closes
 * elsewhere. Not the `last` cached day, which may have been an intraday price.
 */
function rescaled(sym, closes, last) {
  const fresh = new Map(closes.map((c) => [c.date, c.close]));
  return db.where('price_history', (x) => x.symbol === sym && x.date < last && fresh.has(x.date))
    .some((x) => Math.abs(fresh.get(x.date) / x.close - 1) > 0.005);
}

function lastPriceDate(sym) {
  let last = '';
  for (const r of db.where('price_history', (x) => x.symbol === sym)) if (r.date > last) last = r.date;
  return last;
}

/** Cached closes without touching Yahoo: { symbol: [{date, close, adj_close}] }. */
export function loadPriceHistory(symbols) {
  const want = new Set(symbols);
  const out = {};
  for (const r of db.where('price_history', (x) => want.has(x.symbol))) {
    (out[r.symbol] ||= []).push({ date: r.date, close: r.close, adj_close: r.adj_close });
  }
  for (const list of Object.values(out)) list.sort((a, b) => cmp(a.date, b.date));
  return out;
}

/**
 * What was held at the end of `date`, biggest first: [{ symbol, value, pct }] in TWD at that day's close and rate
 * (a stock without any close: its last trade price, like the 績效 page). null without any price history: an old
 * trade price for everything says nothing.
 */
export function holdingsOn(date, trades, closes, fxAt) {
  const held = new Map();
  for (const t of trades.filter((x) => isCounted(x) && x.date <= date).sort(ledgerOrder)) {
    const h = held.get(t.symbol) || { symbol: t.symbol, currency: t.currency, shares: 0, price: 0 };
    h.shares += t.action === 'BUY' ? t.shares : -t.shares;
    if (t.price > 0) h.price = t.price;
    held.set(t.symbol, h);
  }
  const rows = [...held.values()].filter((h) => h.shares > 1e-9);
  const closeOf = (h) => closes[h.symbol]?.findLast((c) => c.date <= date)?.close;
  if (rows.length && !rows.some(closeOf)) return null;
  const valued = rows.map((h) => ({ symbol: h.symbol, value: toTWD(h.shares * (closeOf(h) || h.price), h.currency, fxAt(date)) }));
  const total = sum(valued, (h) => h.value);
  return valued.map((h) => ({ ...h, pct: pctOf(h.value, total) })).sort((a, b) => b.value - a.value);
}

/**
 * Stores fetched closes. A non-empty resetFrom replaces the symbol's whole
 * series and records the new start; empty merges into the existing series.
 */
export function savePriceHistory(sym, closes, resetFrom, syncedAt) {
  if (resetFrom) {
    db.removeWhere('price_history', (x) => x.symbol === sym);
  } else {
    const dates = new Set(closes.map((c) => c.date));
    db.removeWhere('price_history', (x) => x.symbol === sym && dates.has(x.date));
  }
  for (const c of closes) {
    db.insert('price_history', { symbol: sym, date: c.date, close: c.close, adj_close: c.adj_close });
  }
  const prev = db.findBy('price_history_sync', 'symbol', sym);
  db.upsert('price_history_sync', {
    symbol: sym,
    from_date: resetFrom || (prev ? prev.from_date : ''),
    synced_at: syncedAt,
  });
}

/** A stored trade in the shape twr_calc.js takes. */
export const perfTxn = (t) => ({
  id: t.id, symbol: t.symbol, market: t.market, action: t.action, shares: t.shares, price: t.price,
  fee: t.fee, tax: t.tax, currency: t.currency, date: t.date, transfer: t.is_transfer === 1,
  ...(t.action === 'SELL' ? { realized_pl: t.realized_pl } : {}),
});

/**
 * Self trades for performance and XIRR, oldest first (perfTxn shape): the
 * counted trades, plus each imported-history SELL (「歷史已實現損益」, no BUY on
 * record) as a one-day round trip, bought the day before at the cost its stored
 * realized_pl implies. Both legs are marked `history` (not a trade of that year)
 * and the BUY `synthetic` (its price is made up);
 * the ledger and holdings never see it.
 */
export function loadPerfTxns() {
  const out = [];
  for (const t of db.where('stock_transactions', (r) => r.account_id == null)) {
    const p = perfTxn(t);
    if (!isHistorySell(t)) {
      out.push(p);
      continue;
    }
    const cost = sellCostBasis(t);
    if (!isDate(t.date) || !(t.shares > 0) || !(cost > 0)) continue;
    out.push({ ...p, action: 'BUY', date: addDays(t.date, -1), price: cost / t.shares, fee: 0, tax: 0, synthetic: true, history: true }, { ...p, history: true });
  }
  // Date, then id; a round trip's BUY sorts on the day before.
  return out.sort((a, b) => cmp(a.date, b.date) || a.id - b.id);
}

/**
 * Dividends dated on the ex-date when known: that is when the price drops, so
 * the cash belongs to that day's return.
 */
export function loadPerfDivs() {
  return queryDividends().map((d) => ({
    market: d.market, currency: d.currency, date: d.ex_date || d.date, amount: d.amount,
  }));
}

/** Symbols with shares left (kept current by the ledger replay). */
export function heldSymbols() {
  return db.where('stock_holdings', (h) => h.shares > 0).map((h) => h.symbol);
}

/**
 * The day performance starts: the first trade, or the perf_start_date setting
 * when it is a valid later date. Returns { setting, origin } (origin '' with no trades).
 */
export function perfOrigin(txns) {
  const setting = db.getSetting(PERF_START_KEY);
  if (txns.length === 0) return { setting, origin: '' };
  let origin = txns[0].date;
  if (isDate(setting) && setting > origin) origin = setting;
  return { setting, origin };
}

/**
 * GET /api/stocks/{symbol}/history
 * 個股 window's chart: daily closes since the first trade (a year at least), each trade on the bar of its
 * day (the last one before it on a day off), and the average cost of what is held (0 when none is).
 */
export async function stockHistory(symbol) {
  const trades = ownTrades(symbol).filter((t) => isDate(t.date)).reverse();
  const yearAgo = addDate(db.today(), -1, 0, 0);
  const from = trades.length && trades[0].date < yearAgo ? trades[0].date : yearAgo;
  const bars = (await syncPriceHistory({ [symbol]: from }))[symbol] || [];
  const holding = db.findBy('stock_holdings', 'symbol', symbol);
  return {
    dates: bars.map((b) => b.date),
    closes: bars.map((b) => b.close),
    avg_cost: holding?.shares > 0 ? holding.avg_cost : 0,
    trades: bars.length ? trades.map((t) => ({ ...txnJSON(t), bar: Math.max(bars.findLastIndex((b) => b.date <= t.date), 0) })) : [],
  };
}

/**
 * GET /api/stocks/performance
 * Time-weighted return of the self stock portfolio in TWD per period and
 * market, with drawdown, volatility, a monthly heatmap, the daily series for
 * the chart, and benchmark returns.
 */
export async function performance() {
  const txns = loadPerfTxns();
  const divs = loadPerfDivs();
  const { setting: startSetting, origin } = perfOrigin(txns);
  const today = db.today();
  if (txns.length === 0 || txns[0].date > today) {
    return { as_of: today, periods: [], start_setting: startSetting };
  }
  if (!hasProxy()) {
    throw new MarketUnavailableError('投資績效需要 Yahoo 歷史股價，但這個網站沒有設定行情代理（js/config.js 的 DEFAULT_YAHOO_PROXY）');
  }
  const first = txns[0].date;

  // Symbols to price, each from its first trade; benchmarks from the origin.
  const need = { [USDTWD_SYMBOL]: first };
  for (const t of txns) {
    if (!(t.symbol in need) && isDate(t.date)) need[t.symbol] = t.date;
  }
  for (const b of perfBenchmarks) {
    if (!(b.symbol in need) || origin < need[b.symbol]) need[b.symbol] = origin;
  }
  const closes = await syncPriceHistory(need);

  // Today uses the same live quotes and rate as the holdings page.
  const live = {};
  for (const [sym, q] of Object.entries(await fetchQuotes(heldSymbols()))) live[sym] = q.price;
  const res = computePerformance({
    txns, divs, closes, live, liveRate: storedUSDTWDRate(), today, twFeeDiscount: twFeeDiscount(),
  });

  // Everything starts at the close of the day before the origin.
  const o = res.baseIndex(addDays(origin, -1));
  const bench = {};
  for (const b of perfBenchmarks) {
    bench[b.symbol] = benchValues(closes[b.symbol], res.days, res.fx, b.currency === 'USD');
  }

  const periodDefs = [
    { key: '1M', label: '1 個月', start: addDate(today, 0, -1, 0) },
    { key: '3M', label: '3 個月', start: addDate(today, 0, -3, 0) },
    { key: '6M', label: '6 個月', start: addDate(today, 0, -6, 0) },
    { key: 'YTD', label: '今年', start: `${Number(today.slice(0, 4)) - 1}-12-31` },
    { key: '1Y', label: '1 年', start: addDate(today, -1, 0, 0) },
    { key: 'ALL', label: '全部', start: '' },
  ];
  const last = res.days.length - 1;
  const periods = periodDefs.map((p) => {
    const b = Math.max(res.baseIndex(p.start), o);
    const pp = {
      key: p.key, label: p.label, start: res.days[b], days: last - b,
      markets: {}, bench: {},
    };
    for (const seg of perfSegments) {
      const r = res.stats(seg, b);
      const from = r.twr == null ? b : entryIndex(res.series[seg].active, b);
      pp.markets[seg] = { ...r, from: res.days[from], vs: versusBench(r.twr, bench, from) };
    }
    for (const [sym, v] of Object.entries(bench)) pp.bench[sym] = benchReturn(v, b);
    return pp;
  });

  // Daily series from the origin for the charts (the client rebases growth to
  // 0% at a period's start). Growth is null until the day before a segment
  // first has capital at work; benchmarks are null before their first bar.
  const series = { dates: res.days.slice(o) };
  const growth = {};
  const value = {};
  const cost = {};
  const unrealized = {};
  const realized = {};
  const benchOut = {};
  for (const seg of perfSegments) {
    const ps = res.series[seg];
    const g = [];
    const v = [];
    for (let i = o; i <= last; i++) {
      g.push(i + 1 > last || ps.active[i + 1] > 0 ? goRound(ps.growth[i] * 1e6) / 1e6 : null);
      v.push(goRound(ps.value[i]));
    }
    growth[seg] = g;
    value[seg] = v;
    // Cost of what is held and cumulative realized P&L (from the first trade, not the period start)
    cost[seg] = ps.cost.slice(o, last + 1).map(goRound);
    unrealized[seg] = ps.unrealized.slice(o, last + 1).map(goRound); // net of 台股 sell fee + tax
    realized[seg] = ps.realized.slice(o, last + 1).map(goRound);
  }
  for (const [sym, vals] of Object.entries(bench)) {
    benchOut[sym] = vals.slice(o).map((x) => (x > 0 ? round4(x) : null));
  }
  series.growth = growth;
  series.value = value;
  series.cost = cost;
  series.unrealized = unrealized;
  series.realized = realized;
  series.bench = benchOut;
  series.fx = res.fx.slice(o).map(round4);
  // 滾動一年報酬: every 1-year window ending on each day, for the markets and the benchmarks
  series.rolling = {};
  const rolling = {};
  for (const [k, vals] of [...perfSegments.map((seg) => [seg, growth[seg]]), ...Object.entries(benchOut)]) {
    series.rolling[k] = rollingYear(series.dates, vals);
    rolling[k] = rollingSummary(series.dates, series.rolling[k]);
  }
  series.net_worth = netWorthSeries(series, [...listSnapshots()].reverse(), includeOtherAssets());

  const monthly = {};
  for (const seg of perfSegments) monthly[seg] = res.monthlyReturns(seg, o);

  return {
    as_of: today,
    inception: res.days[Math.min(o + 1, last)],
    start_setting: startSetting,
    periods,
    // Markets ever held: the UI hides the others (not everyone has US stocks)
    markets: ['TW', 'US'].filter((m) => res.series[m].value.some((v) => v > 0)),
    monthly,
    rolling,
    benchmarks: perfBenchmarks.map(({ symbol, label }) => ({ symbol, label })),
    missing: res.missing,
    // 匯入持倉 start at that day's market price, not the average cost 持倉 compares with: 總覽 says so
    has_imported: txns.some((t) => t.transfer),
    costs: yearlyCosts(txns, series.dates, series.value.ALL, series.fx),
    series,
  };
}

route('GET', '/api/stocks/{symbol}/history', (req) => stockHistory(req.params.symbol));
route('GET', '/api/stocks/performance', performance);
