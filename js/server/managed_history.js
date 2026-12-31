// 代管帳戶的走勢: what an account was worth on each day, worked out from its records, so nobody has to
// take snapshots. Stocks are priced like 績效 (twr_calc.js: each day's holdings × that day's close).

import * as db from '../db.js';
import { route } from './router.js';
import { USDTWD_SYMBOL } from './market.js';
import { cmp, goRound, storedUSDTWDRate, tradeCash, twFeeDiscount } from './util.js';
import { accountMoves, accountTrades, cashColumn, computeHoldings, getAccount, moveCash, parseID } from './managed.js';
import { perfTxn, syncPriceHistory } from './twr.js';
import { computePerformance, rateOn } from './twr_calc.js';
import { addDays, isDate } from './dates.js';
import { netWorthOf } from './networth.js';

/**
 * The cash held at the end of each day, from today's balance back: a day's trades and movements are
 * taken out again to get the day before. So correcting the balance by hand moves the whole line.
 * days: consecutive, oldest first; flows: [{ date, currency, amount }]. Returns [{ cash_twd, cash_usd }].
 */
export function cashByDay(days, balance, flows) {
  const byDate = new Map();
  for (const f of flows) {
    const day = byDate.get(f.date) || byDate.set(f.date, { cash_twd: 0, cash_usd: 0 }).get(f.date);
    day[cashColumn(f.currency)] += f.amount;
  }
  const out = new Array(days.length);
  let cash = balance;
  for (let i = days.length - 1; i >= 0; i--) {
    out[i] = cash;
    const f = byDate.get(days[i]);
    if (f) cash = { cash_twd: cash.cash_twd - f.cash_twd, cash_usd: cash.cash_usd - f.cash_usd };
  }
  return out;
}

/**
 * GET /api/managed/accounts/{id}/history: { dates, total, stock, missing } in TWD, daily from the account's first
 * record to today; the last day uses the same live prices as the summary. missing: stocks with no daily
 * closes, priced at what they traded at.
 */
async function valueHistory(req) {
  const id = parseID(req.params.id);
  const acc = getAccount(id);
  const trades = accountTrades(id).filter((t) => isDate(t.date)).sort((a, b) => cmp(a.date, b.date) || a.id - b.id);
  const flows = [
    ...trades.map((t) => ({ date: t.date, currency: t.currency, amount: tradeCash(t) })),
    ...accountMoves(id).filter((m) => isDate(m.date)).map((m) => ({ date: m.date, currency: m.currency, amount: moveCash(m) })),
  ];
  const today = db.today();
  const first = [...flows.map((f) => f.date), db.dateOfSQL(acc.created_at)].filter(isDate).sort()[0] || today;
  const days = [];
  for (let d = first; d <= today; d = addDays(d, 1)) days.push(d);

  const need = { [USDTWD_SYMBOL]: first };
  for (const t of trades) need[t.symbol] ||= t.date;
  const [closes, holdings] = await Promise.all([syncPriceHistory(need), computeHoldings(id)]);
  const rate = storedUSDTWDRate();
  const perf = computePerformance({
    txns: trades.map(perfTxn), closes, live: Object.fromEntries(holdings.map((h) => [h.symbol, h.current_price])),
    liveRate: rate, today, twFeeDiscount: twFeeDiscount(),
  });
  const stockOn = new Map(perf.days.map((d, i) => [d, perf.series.ALL.value[i]]));
  const fx = [...(closes[USDTWD_SYMBOL] || []), { date: today, close: rate }]; // today at the live rate, like the summary
  const rateAt = rateOn(fx.map((c) => c.date), fx.map((c) => c.close), rate);

  const stock = days.map((d) => stockOn.get(d) || 0);
  const cash = cashByDay(days, acc, flows);
  return {
    dates: days,
    stock: stock.map(goRound),
    total: stock.map((v, i) => goRound(netWorthOf({ cashTWD: cash[i].cash_twd, cashUSD: cash[i].cash_usd, rate: rateAt(days[i]), stocks: v }))),
    missing: perf.missing,
  };
}

route('GET', '/api/managed/accounts/{id}/history', valueHistory);
