// 單次殖利率: what each payout was worth against the close before its ex-date. Worked out when shown,
// never written to a record. (Not in dividends.js: the closes come from twr.js, which imports that.)

import * as db from './db.js';
import { route } from './router.js';
import { fetchDividendHistory, MarketUnavailableError } from './market.js';
import {
  bonusFactor, DEFAULT_PAY_LAG, historyStart, isStockDividend, nearExDate, pool, queryDividends, sameExDate, sharesBefore,
} from './dividends.js';
import { syncPriceHistory } from './twr.js';
import { addDays, isDateOnly } from './twr_calc.js';
import { cmp, daysBetween, isCounted, marketForSymbol } from './util.js';

/** How far before a record's date its form offers Yahoo's ex-dates. */
const NEAR_DAYS = 120;

/**
 * The payout in `cash` a record is for: its stored ex-date's; without one, the only payout it was paid
 * near, or among several (a monthly payer) the one whose shares × per share is the amount received (the
 * likeliest wait to be paid breaks a tie). null = can't tell.
 */
export function matchPayout(d, cash, trades) {
  if (d.ex_date) return cash.find((ev) => sameExDate(ev.ex_date, d.ex_date)) || null;
  const near = cash.filter((ev) => nearExDate(ev.ex_date, d.date));
  if (near.length < 2) return near[0] || null;
  const off = (ev) => Math.round(Math.abs((d.amount + d.withheld) / (sharesBefore(trades, ev.ex_date) * ev.per_share) - 1) * 100);
  const wait = (ev) => Math.abs(daysBetween(ev.ex_date, d.date) - DEFAULT_PAY_LAG[d.market]);
  return near.filter((ev) => off(ev) <= 10).sort((a, b) => off(a) - off(b) || wait(a) - wait(b))[0] || null;
}

/**
 * { events, records }: events['2330.TW|2026-09-16'] = { ex_date, per_share, close, close_date, pct, split },
 * before tax, for every past payout Yahoo knows; records[id] = { event, own, near }: `event` the record's
 * payout (null = can't tell; `own`: Yahoo lacks it, so it is the record's amount ÷ the shares held on its
 * ex-date), `near` the ex-dates its form offers. Symbols Yahoo failed for have no entry.
 *
 * per_share and close are in the units of the trades: Yahoo divides both by every later split; 配股 are
 * trades here, so that part is undone. `split`: a real split since, so both look lower than they were then.
 */
export function payoutYields({ dividends, trades, history, closes, today }) {
  const events = {};
  const records = {};
  for (const [symbol, { cash = [], splits = [] }] of history) {
    const mine = trades.filter((t) => t.symbol === symbol);
    const bars = closes[symbol] || [];
    const market = marketForSymbol(symbol);
    const bonus = (exDate) => bonusFactor(splits, market, exDate);
    const withYield = (ex_date, per_share) => {
      const from = addDays(ex_date, -15);
      const bar = bars.findLast((b) => b.date < ex_date && b.date >= from);
      const close = bar ? bar.close * bonus(ex_date) : null;
      return {
        ex_date, per_share, close, close_date: bar?.date || '', pct: close ? per_share / close * 100 : null,
        split: splits.some((sp) => sp.ex_date > ex_date && !isStockDividend(market, sp.ratio)),
      };
    };
    const past = cash.filter((ev) => ev.ex_date <= today).sort((a, b) => cmp(a.ex_date, b.ex_date))
      .map((ev) => withYield(ev.ex_date, ev.per_share * bonus(ev.ex_date)));
    for (const ev of past) events[`${symbol}|${ev.ex_date}`] = ev;
    for (const d of dividends.filter((x) => x.symbol === symbol)) {
      let event = matchPayout(d, past, mine);
      const held = !event && d.ex_date ? sharesBefore(mine, d.ex_date) : 0;
      if (held > 0) event = withYield(d.ex_date, (d.amount + d.withheld) / held);
      const near = past.filter((ev) => nearExDate(ev.ex_date, d.date, NEAR_DAYS));
      records[d.id] = { event, own: held > 0, near };
    }
  }
  return { events, records };
}

route('GET', '/api/dividends/yields', async () => {
  const today = db.today();
  const dividends = queryDividends('').filter((d) => isDateOnly(d.date));
  const trades = db.where('stock_transactions', isCounted);
  const first = new Map(); // each symbol's earliest trade, as 建議匯入 reads it (the same cached history)
  for (const t of trades) if (!first.has(t.symbol) || t.date < first.get(t.symbol)) first.set(t.symbol, t.date);
  for (const d of dividends) { // a record from before any trade: back to the ex-date it may be for
    const from = addDays(d.date, -NEAR_DAYS);
    if (!first.has(d.symbol) || (d.date < first.get(d.symbol) && from < first.get(d.symbol))) first.set(d.symbol, from);
  }
  const history = new Map();
  await pool([...first].map(([symbol, date]) => async () => {
    try {
      history.set(symbol, await fetchDividendHistory(symbol, historyStart(date, today)));
    } catch (err) {
      if (err instanceof MarketUnavailableError) throw err;
      console.warn(`dividends for ${symbol}:`, err.message);
    }
  }), 4);
  const dated = new Set(dividends.filter((d) => d.ex_date).map((d) => d.symbol)); // may be payouts Yahoo lacks
  const paying = [...history].filter(([symbol, h]) => h.cash.length || dated.has(symbol)).map(([symbol]) => symbol);
  const closes = await syncPriceHistory(Object.fromEntries(paying.map((symbol) => [symbol, first.get(symbol)])));
  return payoutYields({ dividends, trades, history, closes, today });
});
