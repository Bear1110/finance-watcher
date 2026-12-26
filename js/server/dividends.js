// Cash dividends, Yahoo-based suggestions (cash and 台股配股) and per-symbol totals.

import * as db from './db.js';
import { route } from './router.js';
import { fetchDividendHistory, MarketUnavailableError } from './market.js';
import { normalizeTxn, replaySymbol } from './ledger.js';
import { isTwEtf } from './lots.js';
import { amountField } from './amount.js';
import { addDate, addDays, isDateOnly } from './twr_calc.js';
import {
  HttpError, badRequest, body, cmp, daysBetween, isBonusShares, isCounted, normalizeSymbolMarket, round4, saveSettingSet, settingFloat, settingSet,
  storedUSDTWDRate, toTWD,
} from './util.js';

function normalizeDividend(d) {
  normalizeSymbolMarket(d);
  d.amount = amountField(d.amount, '實收金額');
  d.withheld = amountField(d.withheld, '已扣稅費');
  if (!(d.amount > 0)) throw badRequest('股利金額必須大於 0');
  if (d.ex_date && !isDateOnly(d.ex_date)) throw badRequest('除息日格式錯誤');
  if (d.ex_date && d.ex_date > d.date) throw badRequest('除息日不能晚於入帳日期');
  return d;
}

function insertDividend(d) {
  return db.insert('dividends', {
    symbol: d.symbol, market: d.market, currency: d.currency, amount: d.amount,
    withheld: d.withheld, date: d.date, ex_date: d.ex_date || '', note: d.note || '', estimated: d.estimated ? 1 : 0,
  });
}

/** Dividends, optionally limited to one year ('' = all), date DESC, id DESC. */
export function queryDividends(year = '') {
  return db.where('dividends', (d) => year === '' || d.date.slice(0, 4) === year)
    .sort((a, b) => cmp(b.date, a.date) || b.id - a.id);
}

route('GET', '/api/dividends', ({ query }) => {
  const rate = storedUSDTWDRate();
  const mixOf = payoutMixes();
  return queryDividends(query.get('year') || '')
    .map(d => {
      const mix = mixOf(d);
      return { ...d, amount_twd: toTWD(d.amount, d.currency, rate), unverified: isUnverified(d, mix), mix: mix && { ...mix, ...premiumByMix(d, mix) } };
    });
});

route('POST', '/api/dividends', (req) => {
  return insertDividend({ ...normalizeDividend({ ...body(req) }), estimated: 0 });
});

/** A 配股 suggestion as a zero-cost BUY dated the ex-date (Yahoo's prices are adjusted from then on). */
function stockDividendTxn(d) {
  const t = normalizeTxn({
    symbol: d.symbol, market: d.market, currency: d.currency, action: 'BUY', shares: d.shares, price: 0,
    date: d.ex_date, note: d.note || '配股',
  });
  if (!Number.isInteger(t.shares)) throw badRequest('配股股數必須是整數');
  return { ...t, kind: 'stock' };
}

// All-or-nothing import (used by the Yahoo suggestions list): cash rows become dividends,
// kind 'stock' rows (配股) zero-cost BUYs.
route('POST', '/api/dividends/batch', async (req) => {
  const list = body(req);
  if (!Array.isArray(list)) throw badRequest('invalid JSON: expected an array');
  const items = list.map((raw) => {
    const d = { ...raw };
    try {
      return d.kind === 'stock' ? stockDividendTxn(d) : normalizeDividend(d);
    } catch (e) {
      throw badRequest(`${d.symbol}: ${e.message}`);
    }
  });
  await db.transaction(async () => {
    for (const d of items) {
      if (d.kind !== 'stock') insertDividend({ ...d, estimated: 1 });
      else {
        db.insert('stock_transactions', {
          symbol: d.symbol, market: d.market, action: 'BUY', shares: d.shares, price: 0, fee: 0, tax: 0,
          currency: d.currency, date: d.date, realized_pl: 0, note: d.note,
        });
      }
    }
    for (const sym of new Set(items.filter((d) => d.kind === 'stock').map((d) => d.symbol))) replaySymbol(sym);
  });
  return { created: items.length };
});

route('PUT', '/api/dividends/{id}', (req) => {
  const d = normalizeDividend({ ...body(req) });
  const before = db.get('dividends', req.params.id);
  if (!before) throw new HttpError(404, 'dividend not found');
  const typed = d.amount !== before.amount || d.withheld !== before.withheld;
  const after = db.update('dividends', before.id, {
    symbol: d.symbol, market: d.market, currency: d.currency, amount: d.amount,
    withheld: d.withheld, date: d.date, note: d.note || '', ...(typed && { estimated: 0 }),
    ...(d.ex_date !== undefined && { ex_date: d.ex_date }),
  });
  // its 組成 goes by the ex-date, else the record's date: it follows when that changes
  const mix = after.symbol === before.symbol && payoutDate(after) !== payoutDate(before) && payoutMixes()(before);
  if (mix && !payoutMixes()(after)) db.insert('etf_payout_mix', { ...mix, id: null, date: payoutDate(after) });
  return { status: 'updated' };
});

route('DELETE', '/api/dividends/{id}', ({ params }) => {
  db.remove('dividends', params.id);
  return { status: 'deleted' };
});

/** The date a year before today ('YYYY-MM-DD'): the start of 近 12 個月. */
const yearAgo = (today) => addDate(today, -1, 0, 0);

/** Dividends received per symbol in its own currency: all-time and trailing 12 months. */
export function dividendsBySymbol() {
  const cutoff = yearAgo(db.today());
  const groups = new Map();
  for (const d of db.all('dividends')) {
    const k = `${d.symbol}\u0000${d.currency}`;
    const it = groups.get(k) || { symbol: d.symbol, currency: d.currency, total: 0, ttm: 0, count: 0, last_date: '' };
    it.total += d.amount;
    it.count++;
    if (d.date > it.last_date) it.last_date = d.date;
    if (d.date >= cutoff) it.ttm += d.amount;
    groups.set(k, it);
  }
  return [...groups.values()].sort((a, b) => cmp(a.symbol, b.symbol) || cmp(a.currency, b.currency));
}

/** Symbols shown on their own in 股利來源; the rest are lumped into 其他. */
const SOURCE_TOP = 5;
export const OTHER_SOURCE = '其他';

/** Total `amount(row)` per `key(row)`. */
const sumBy = (rows, key, amount) => {
  const m = new Map();
  for (const r of rows) m.set(key(r), (m.get(key(r)) || 0) + amount(r));
  return m;
};
/** A sumBy map as [{ symbol, amount }], biggest first. */
const sourceParts = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([symbol, amount]) => ({ symbol, amount }));

/**
 * 股利來源: each year's dividends (TWD at rate) split by stock, how much each stock added or lost
 * against the year before, and how concentrated the last 12 months are. The biggest payers overall
 * keep their own color across years; the rest are 其他.
 */
export function dividendSources(rows, rate, today) {
  const twd = (d) => toTWD(d.amount, d.currency, rate);
  const total = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const symbols = sourceParts(sumBy(rows, (d) => d.symbol, twd)).slice(0, SOURCE_TOP).map((p) => p.symbol);
  const label = (sym) => (symbols.includes(sym) ? sym : OTHER_SOURCE);

  const byYear = new Map();
  for (const d of rows) byYear.set(d.date.slice(0, 4), [...(byYear.get(d.date.slice(0, 4)) || []), d]);
  const yearsAsc = [...byYear].sort((a, b) => cmp(a[0], b[0]));
  let prev = null; // the year before, per real symbol: what moved the total
  const years = yearsAsc.map(([year, list]) => {
    const exact = sumBy(list, (d) => d.symbol, twd);
    const y = {
      year,
      total: total(exact),
      parts: sourceParts(sumBy(list, (d) => label(d.symbol), twd)),
      change: prev ? total(exact) - total(prev) : null,
      drivers: prev ? [...new Set([...exact.keys(), ...prev.keys()])]
        .map((symbol) => ({ symbol, delta: (exact.get(symbol) || 0) - (prev.get(symbol) || 0) }))
        .filter((x) => Math.abs(x.delta) >= 1)
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
        .slice(0, 3) : [],
    };
    prev = exact;
    return y;
  });

  const cutoff = yearAgo(today);
  const ttm = sourceParts(sumBy(rows.filter((d) => d.date >= cutoff && d.date <= today), (d) => d.symbol, twd));
  const ttmTotal = ttm.reduce((a, p) => a + p.amount, 0);
  const between = (from, to) => rows.reduce((a, d) => (d.date >= from && d.date <= to ? a + twd(d) : a), 0);
  const year = today.slice(0, 4);
  const ytd = between(`${year}-01-01`, today);
  return {
    // `change` from last year up to the same day, null without records from last year
    ytd: { total: ytd, change: byYear.has(String(year - 1)) ? ytd - between(`${year - 1}-01-01`, cutoff) : null },
    all: { total: rows.reduce((a, d) => a + twd(d), 0), count: rows.length, since: yearsAsc[0]?.[0] || '' },
    years: years.reverse(),
    symbols,
    has_other: years.some((y) => y.parts.some((p) => p.symbol === OTHER_SOURCE)),
    ttm: { total: ttmTotal, monthly: ttmTotal / 12, parts: ttm, top_share: ttmTotal > 0 ? ttm[0].amount / ttmTotal * 100 : null },
  };
}

route('GET', '/api/dividends/sources', () => dividendSources(db.all('dividends'), storedUSDTWDRate(), db.today()));

route('GET', '/api/dividends/by-symbol', () => ({ items: dividendsBySymbol() }));

/** 二代健保補充保費: rate, and the single payment (NT$) from which it is charged. */
export const NHI_RATE = 0.0211;
export const NHI_THRESHOLD = 20000;

/** What a payout goes by in etf_payout_mix: its ex-date, else the date it was recorded on. */
export const payoutDate = (d) => d.ex_date || d.date;

/** Looks up a payout's ETF 組成 (etfmix.js): mixOf(d) → its row or null (`latest`: else that ETF's newest one). */
export function payoutMixes({ latest = false } = {}) {
  const rows = db.all('etf_payout_mix').sort((a, b) => cmp(a.date, b.date));
  const byPayout = new Map(rows.map((r) => [`${r.symbol}|${r.date}`, r]));
  const newest = new Map(latest ? rows.map((r) => [r.symbol, r]) : []);
  return (d) => byPayout.get(`${d.symbol}|${payoutDate(d)}`) || newest.get(d.symbol) || null;
}

/**
 * The 股利所得 and 利息所得 in a 台股 cash payout (`gross`): all the premium and 綜合所得稅 count. A stock's
 * payout is all 股利所得; an ETF's follows its 組成, null when that hasn't been looked up.
 */
export function taxedIncome(symbol, gross, mix) {
  if (!isTwEtf(symbol)) return { dividend: gross, interest: 0 };
  return mix && { dividend: gross * mix.dividend_pct / 100, interest: gross * mix.interest_pct / 100 };
}

/** A taxedIncome as [{ label, pct, amount }], `pct` of the payout (null for a stock, or an ETF without its 組成). */
export const incomeParts = (income, mix) => [
  { label: '股利所得', pct: mix ? mix.dividend_pct : null, amount: income.dividend },
  { label: '利息所得', pct: mix ? mix.interest_pct : null, amount: income.interest },
].filter((p) => p.amount > 0);

/** The premium on a taxedIncome: each kind on its own, only when it reaches the threshold. 0 for an unknown (null) one. */
export const nhiPremium = (income) => (income ? [income.dividend, income.interest] : [])
  .reduce((s, v) => s + (v >= NHI_THRESHOLD ? v * NHI_RATE : 0), 0);

/** How an ETF record's premium comes out of its 組成: what the 股利紀錄 list and the lookup preview show. */
export function premiumByMix(d, mix) {
  const gross = d.amount + d.withheld;
  const income = taxedIncome(d.symbol, gross, mix);
  return { gross, parts: incomeParts(income, mix), premium: Math.round(nhiPremium(income)), rate_pct: NHI_RATE * 100, threshold: NHI_THRESHOLD };
}

/** Whether `withheld` is what the premium comes to (within NT$1 of rounding; not when none is due). */
export function matchesPremium(withheld, income) {
  const p = nhiPremium(income);
  return p > 0 && Math.abs(withheld - p) <= 1;
}

/**
 * Whether an ETF record's 已扣稅費 was worked out here rather than typed by the user. Records from before
 * `estimated` was kept: the premium on the whole payout is how ETFs were estimated then.
 */
export const isPremiumEstimate = (d) => (d.estimated == null
  ? matchesPremium(d.withheld, { dividend: d.amount + d.withheld, interest: 0 }) : d.estimated === 1);

/** An ETF record whose estimate needs its 組成 looked up: it may owe the premium, or isn't what its 組成 gives (an old backup put back). */
export function isUnverified(d, mix) {
  if (!isTwEtf(d.symbol) || !isPremiumEstimate(d)) return false;
  const gross = d.amount + d.withheld;
  return mix ? Math.abs(d.withheld - nhiPremium(taxedIncome(d.symbol, gross, mix))) > 1 : gross >= NHI_THRESHOLD;
}

/**
 * Estimated withholding on one payout of a stock ({ symbol, market, currency }): US uses the configured
 * withholding rate, TW the NHI premium (an ETF's by its 組成, `mix`; `unsure`: not known, so nothing
 * is deducted though the payout is big enough). Rounded: TWD to whole dollars, else cents.
 */
export function estimateDividend({ symbol, market, currency }, gross, usWithholding, mix = null) {
  const income = market === 'US' ? null : taxedIncome(symbol, gross, mix);
  const withheld = market === 'US' ? gross * usWithholding : nhiPremium(income);
  const p = currency === 'TWD' ? 1 : 100;
  const rnd = (v) => Math.round(v * p) / p;
  return {
    gross: rnd(gross), amount: rnd(gross - withheld), withheld: rnd(withheld),
    unsure: market !== 'US' && !income && gross >= NHI_THRESHOLD,
  };
}

/** The US withholding rate used for estimates (setting us_div_withholding, default 30%). */
const usWithholdingRate = () => settingFloat('us_div_withholding', 0.30, (v) => v >= 0 && v < 1);

/** A payout recorded by hand counts for an ex-date when dated 3 days before to 60 days after it. */
export const nearExDate = (exDate, date, within = 60) => {
  const days = daysBetween(exDate, date);
  return days >= -3 && days <= within;
};
/** The same payout: an ex-date typed by hand may be a day or so off Yahoo's. */
export const sameExDate = (a, b) => Math.abs(daysBetween(a, b)) <= 3;

/**
 * Matches an imported record by ex_date, or a manually entered one (no ex_date)
 * paid between 3 days before and 60 days after the ex-date.
 */
export function dividendAlreadyRecorded(existing, symbol, exDate) {
  return existing.some((d) => d.symbol === symbol && (d.ex_date ? sameExDate(d.ex_date, exDate) : nearExDate(exDate, d.date)));
}

/** A zero-cost BUY of the symbol (an imported or hand-entered 配股) dated -3..60 days from the ex-date. */
export function stockDividendRecorded(txns, symbol, exDate) {
  return txns.some((t) => t.symbol === symbol && isBonusShares(t) && nearExDate(exDate, t.date));
}

/**
 * 台股配股 as Yahoo reports it: a split whose ratio is under 2 (a real split, e.g. 0050's 1→4,
 * is ≥ 2 and left alone; AI 匯入 already converts trades across those).
 */
export const isStockDividend = (market, ratio) => market === 'TW' && ratio > 1 && ratio < 2;

/** The 配股 after an ex-date: what to multiply Yahoo's figures by to undo them (they are trades here). */
export const bonusFactor = (splits, market, exDate) => splits.reduce((k, sp) => (sp.ex_date > exDate && isStockDividend(market, sp.ratio) ? k * sp.ratio : k), 1);

/** Shares of `trades` ({ date, action, shares }) held going into an ex-date. */
export const sharesBefore = (trades, exDate) => trades.reduce((n, t) => (t.date < exDate ? n + (t.action === 'BUY' ? t.shares : -t.shares) : n), 0);

/** Where a symbol's Yahoo history starts: at least two years back, so every reader shares one cached copy. */
export function historyStart(first, today) {
  const twoYears = addDate(today, -2, 0, 0);
  return new Date(`${first < twoYears ? first : twoYears}T00:00:00Z`);
}

/** Run fns with at most n in flight. */
export async function pool(fns, n) {
  const out = new Array(fns.length);
  let i = 0;
  const worker = async () => {
    while (i < fns.length) {
      const k = i++;
      out[k] = await fns[k]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, fns.length) }, worker));
  return out;
}

/** Payouts the user chose not to record (setting, a JSON list of payoutKey): not suggested, not waited for. */
const SKIPPED = 'dividends_skipped';
const payoutKey = (p) => `${p.symbol}|${p.ex_date}|${p.kind}`;

route('POST', '/api/dividend-skips', (req) => {
  const keys = body(req);
  if (!Array.isArray(keys)) throw badRequest('invalid JSON: expected an array');
  saveSettingSet(SKIPPED, new Set([...settingSet(SKIPPED), ...keys]));
  return { status: 'ok' };
});

route('DELETE', '/api/dividend-skips', () => {
  db.setSetting(SKIPPED, '');
  return { status: 'ok' };
});

/**
 * Estimates unrecorded dividends from Yahoo events × shares held before each ex-date, newest first.
 * 台股 also gets 配股 rows (kind 'stock': whole new shares, fractions are paid in cash) and cash amounts
 * restored from Yahoo's split-adjusted figures; a suggested 配股 counts toward later ex-dates even before
 * it is imported. Returns { suggestions, errors, skipped }: each with its estimated `pay_date` (`due`: not
 * after today), errors lists symbols Yahoo failed for, skipped counts the ones the user doesn't want listed.
 * Throws MarketUnavailableError when no market source is configured.
 *
 * opts.fetchHistory(symbol, sinceDate) → { cash, splits } and opts.today ('YYYY-MM-DD') are
 * injectable for tests.
 */
export async function dividendSuggestions(opts = {}) {
  const fetchHistory = opts.fetchHistory || fetchDividendHistory;
  const today = opts.today || db.today();

  const counted = db.where('stock_transactions', isCounted);
  const events = new Map(); // symbol -> [{date, action, shares}]
  const meta = new Map(); // symbol -> [market, currency]
  const firstBuy = new Map();
  for (const t of counted) {
    if (!events.has(t.symbol)) events.set(t.symbol, []);
    events.get(t.symbol).push({ date: t.date, action: t.action, shares: t.shares });
    meta.set(t.symbol, [t.market, t.currency]);
    if (t.action === 'BUY' && (!firstBuy.get(t.symbol) || t.date < firstBuy.get(t.symbol))) {
      firstBuy.set(t.symbol, t.date);
    }
  }

  const existing = queryDividends('');
  const usWithholding = usWithholdingRate();
  const mixOf = payoutMixes();

  const jobs = [];
  for (const [sym, fb] of firstBuy) {
    const since = historyStart(fb, today);
    if (Number.isNaN(since.getTime())) continue;
    jobs.push(async () => {
      try {
        return { symbol: sym, evs: (await fetchHistory(sym, since)) || {} };
      } catch (err) {
        return { symbol: sym, err };
      }
    });
  }
  const results = await pool(jobs, 4); // be polite to Yahoo

  const unavailable = results.find((r) => r.err instanceof MarketUnavailableError);
  if (unavailable) throw unavailable.err;

  const suggestions = [];
  const errors = [];
  const skips = settingSet(SKIPPED);
  let skipped = 0;
  const lags = payLags(existing, new Map(results.filter((r) => !r.err).map((r) => [r.symbol, r.evs])));
  const suggest = (s) => {
    const pay_date = payDate(lags, s, s.ex_date);
    suggestions.push({ ...s, key: payoutKey(s), pay_date, due: pay_date <= today });
  };
  for (const res of results) {
    if (res.err) {
      errors.push(`${res.symbol}: ${res.err.message || res.err}`);
      continue;
    }
    const [market, currency] = meta.get(res.symbol);
    const splits = (res.evs.splits || []).filter((sp) => isStockDividend(market, sp.ratio));
    // Entitled shares = bought before the ex-date and not sold before it; suggested 配股 join the history.
    const hist = [...events.get(res.symbol)];
    const timeline = [
      ...(res.evs.cash || []).map((ev) => ({ ...ev, symbol: res.symbol, kind: 'cash' })),
      ...splits.map((ev) => ({ ...ev, symbol: res.symbol, kind: 'stock' })),
    ].filter((ev) => ev.ex_date <= today).sort((a, b) => cmp(a.ex_date, b.ex_date));
    for (const ev of timeline) {
      const shares = sharesBefore(hist, ev.ex_date);
      if (shares <= 1e-9) continue;
      if (ev.kind === 'stock') {
        const add = Math.floor(shares * (ev.ratio - 1) + 1e-6);
        if (add < 1 || stockDividendRecorded(counted, res.symbol, ev.ex_date)) continue;
        if (skips.has(payoutKey(ev))) { skipped++; continue; }
        hist.push({ date: ev.ex_date, action: 'BUY', shares: add });
        suggest({
          kind: 'stock', symbol: res.symbol, market, currency, ex_date: ev.ex_date,
          per_thousand: round4((ev.ratio - 1) * 1000), shares, new_shares: add,
        });
        continue;
      }
      if (dividendAlreadyRecorded(existing, res.symbol, ev.ex_date)) continue;
      if (skips.has(payoutKey(ev))) { skipped++; continue; }
      // Yahoo divides a dividend by every later split; undo that for the 配股 we count as shares.
      const perShare = Math.round(ev.per_share * bonusFactor(splits, market, ev.ex_date) * 1e6) / 1e6;
      const est = estimateDividend({ symbol: res.symbol, market, currency }, shares * perShare, usWithholding, mixOf({ symbol: res.symbol, ex_date: ev.ex_date }));
      suggest({
        kind: 'cash', symbol: res.symbol, market, currency, ex_date: ev.ex_date,
        per_share: perShare, shares,
        ...est,
      });
    }
  }
  suggestions.sort((a, b) => cmp(b.ex_date, a.ex_date) || cmp(a.symbol, b.symbol) || cmp(a.kind, b.kind));
  errors.sort(cmp);
  return { suggestions, errors, skipped };
}

// ---------------------------------------------------------------- 接下來的股利（未來 12 個月）

/** Days from ex-date to payment when a stock has no record saying otherwise. */
export const DEFAULT_PAY_LAG = { TW: 30, US: 14 };

/**
 * The usual days from ex-date to payment per symbol: the median over its records, each matched to
 * its ex-date (stored, else the latest Yahoo ex-date it was paid near). A record dated on the ex-date
 * itself says nothing: 建議匯入 fills that in until the user changes it to the real payment date.
 */
function payLags(recorded, history) {
  const lags = new Map();
  for (const d of recorded) {
    const ex = d.ex_date || (history.get(d.symbol)?.cash || []).map((ev) => ev.ex_date).filter((e) => nearExDate(e, d.date)).sort().pop();
    const n = ex && d.date ? daysBetween(ex, d.date) : -1;
    if (n > 0 && n <= 120) lags.set(d.symbol, [...(lags.get(d.symbol) || []), n]);
  }
  return new Map([...lags].map(([sym, ns]) => [sym, ns.sort((a, b) => a - b)[Math.floor(ns.length / 2)]]));
}

/** When a payout of a stock ({ symbol, market }) should arrive. */
const payDate = (lags, { symbol, market }, exDate) => addDays(exDate, lags.get(symbol) ?? DEFAULT_PAY_LAG[market]);

/**
 * 接下來的股利: every payout expected up to a year from today, net of the estimated withholding, dated
 * the stock's usual days after its ex-date:
 * - 待入帳: `pending`, the unrecorded cash payouts 建議匯入 found (shares held on the ex-date); from the
 *   estimated payment date on it is one to record (`due`), not one to come
 * - 已公告: an announced ex-date, with the shares held now
 * - each payout of the last year repeated a year later with the shares held now (Yahoo's per-share
 *   amounts are in today's shares after splits and 配股), unless a real ex-date is within half the
 *   usual gap between its payouts: that is the same payout (announced, or this year's came early)
 * Returns { items, none, unsure }: items by pay date (`days` from today), none = holdings Yahoo knows no
 * payout of in the last year. No total: next year's amounts aren't known, the dates are the point.
 */
export function forecastDividends({ holdings, history, pending, recorded, today, usWithholding, rate, mixOf = () => null }) {
  const from = yearAgo(today);
  const until = addDate(today, 1, 0, 0);
  const lags = payLags(recorded, history);
  const unsure = new Set(); // ETFs whose premium isn't deducted: 組成 never looked up
  const items = [];
  const add = (h, ex_date, per_share, shares, status) => {
    const pay_date = payDate(lags, h, ex_date);
    if (pay_date <= today || pay_date > until) return;
    const est = estimateDividend(h, shares * per_share, usWithholding, mixOf({ symbol: h.symbol, ex_date }));
    if (est.unsure) unsure.add(h.symbol);
    items.push({
      symbol: h.symbol, currency: h.currency, ex_date, pay_date, days: daysBetween(today, pay_date), status,
      per_share, shares, amount: est.amount, amount_twd: toTWD(est.amount, h.currency, rate),
    });
  };
  for (const s of pending) add(s, s.ex_date, s.per_share, s.shares, 'pending');
  const none = [];
  for (const h of holdings) {
    if (!history.has(h.symbol)) continue; // Yahoo failed for it: listed in errors, not as paying nothing
    const cash = (history.get(h.symbol).cash || []).filter((ev) => ev.ex_date > from && ev.ex_date <= until);
    const past = cash.filter((ev) => ev.ex_date <= today);
    if (!cash.length) none.push(h.symbol);
    const tolerance = 365 / Math.max(past.length, 1) / 2;
    for (const ev of cash) {
      if (ev.ex_date > today) {
        add(h, ev.ex_date, ev.per_share, h.shares, 'announced');
        continue;
      }
      const next = addDate(ev.ex_date, 1, 0, 0);
      if (!cash.some((e) => Math.abs(daysBetween(e.ex_date, next)) < tolerance)) add(h, next, ev.per_share, h.shares, 'projected');
    }
  }
  items.sort((a, b) => cmp(a.pay_date, b.pay_date) || cmp(a.symbol, b.symbol));

  return { items, none: none.sort(cmp), unsure: [...unsure].sort(cmp) };
}

/** 待記錄的股利 and 接下來的股利: both come out of the same comparison with Yahoo. */
route('GET', '/api/dividends/forecast', async () => {
  const today = db.today();
  // 建議匯入's Yahoo history (the same cache) and its unrecorded cash payouts: the ones still to be paid
  const history = new Map();
  const fetchHistory = async (sym, since) => {
    const evs = await fetchDividendHistory(sym, since);
    history.set(sym, evs);
    return evs;
  };
  const { suggestions, errors, skipped } = await dividendSuggestions({ fetchHistory, today });
  return {
    ...forecastDividends({
      holdings: db.where('stock_holdings', (h) => h.shares > 0), history, pending: suggestions.filter((s) => s.kind === 'cash'),
      recorded: queryDividends(''), today, usWithholding: usWithholdingRate(), rate: storedUSDTWDRate(), mixOf: payoutMixes({ latest: true }),
    }),
    suggestions, errors, skipped,
  };
});
