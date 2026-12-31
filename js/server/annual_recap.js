// 年度總覽的「這一年的你」: fun facts about one year (like the year-end recaps music and video apps do), as
// plain numbers; the page turns them into bullets and leaves out what is null. A year still in progress
// counts up to today.

import { toTWD } from './util.js';
import { catName } from './spending.js';
import { TAG_RE, typeOf } from './expenses.js';
import { addDays, weekday } from './dates.js';

const NOTE_MIN = 3; // a note seen fewer times isn't a habit

const isWeekend = (d) => [0, 6].includes(weekday(d));
const tally = (rows, key, value = () => 1) => rows.reduce((m, r) => m.set(key(r), (m.get(key(r)) || 0) + value(r)), new Map());
/** The entry of a Map with the largest value (`sign` -1: the smallest), as { [k]: key, [v]: value }; null when empty. */
function top(map, k, v, sign = 1) {
  let best = null;
  for (const [key, value] of map) if (!best || sign * (value - best[1]) > 0) best = [key, value];
  return best && { [k]: best[0], [v]: best[1] };
}

/** The longest run of days in a row among sorted unique dates: { days, from, to }. */
function longestStreak(dates) {
  let best = null;
  let run = null;
  for (const d of dates) {
    run = run && addDays(run.to, 1) === d ? { ...run, days: run.days + 1, to: d } : { days: 1, from: d, to: d };
    if (!best || run.days > best.days) best = run;
  }
  return best;
}

/**
 * records: allRecords() ({ type, category, date, amount_twd, note }); trades: own-account stock transactions
 * of the year; dividends: the year's payouts; trades' realized in TWD at `fxAt(date)`.
 */
export function yearRecap({ records, trades: allTrades, dividends: allDivs, year, today, fxAt }) {
  const end = String(year) === today.slice(0, 4) ? today : `${year}-12-31`;
  // The span starts on Jan 1, or on the very first record when the user began during this year
  const firstEver = records.length ? records.reduce((min, r) => (r.date < min ? r.date : min), records[0].date) : '';
  const start = firstEver > `${year}-01-01` ? firstEver : `${year}-01-01`;
  const mine = records.filter((r) => r.date >= start && r.date <= end);
  const spent = mine.filter((r) => typeOf(r) === 'expense');
  const dates = [...new Set(mine.map((r) => r.date))].sort();
  const upToEnd = (r) => r.date <= end; // not trades or payouts dated after today
  const trades = allTrades.filter(upToEnd);
  const dividends = allDivs.filter(upToEnd);

  // Average spending per day, weekends against weekdays, over every day of the span (days without records count as 0)
  const days = { true: 0, false: 0 };
  for (let d = start; d <= end; d = addDays(d, 1)) days[isWeekend(d)]++;
  const spentOn = tally(spent, (r) => isWeekend(r.date), (r) => r.amount_twd);
  const perDay = (weekend) => (days[weekend] ? (spentOn.get(weekend) || 0) / days[weekend] : null);

  // Every month with a record, spending or not (a month of only income spent 0)
  const byMonth = tally(mine, (r) => r.date.slice(0, 7), (r) => (typeOf(r) === 'income' ? 0 : r.amount_twd));
  // The month going on isn't over: it doesn't count as the thriftiest
  const fullMonths = new Map([...byMonth].filter(([m]) => m < end.slice(0, 7) || end.endsWith('-12-31')));
  const notes = tally(spent.filter((r) => r.note), (r) => r.note.replace(TAG_RE, '').trim());
  notes.delete('');
  const note = top(notes, 'note', 'count');
  const byDay = tally(spent, (r) => r.date, (r) => r.amount_twd);
  const day = top(byDay, 'date', 'amount');

  const realized = tally(trades.filter((t) => t.action === 'SELL'), (t) => t.symbol, (t) => toTWD(t.realized_pl || 0, t.currency, fxAt(t.date)));
  const best = top(realized, 'symbol', 'amount');
  const worst = top(realized, 'symbol', 'amount', -1);
  const traded = top(tally(trades, (t) => t.symbol), 'symbol', 'count');
  const streak = longestStreak(dates);
  const payoutMonths = new Set(dividends.map((d) => d.date.slice(5, 7))).size;
  const weekendAvg = perDay(true);
  const weekdayAvg = perDay(false);

  return {
    records: mine.length,
    days: dates.length,
    span_days: days.true + days.false,
    first: dates[0] || null,
    streak: streak?.days > 1 ? streak : null,
    top_category: top(tally(spent, (r) => catName(r.category)), 'category', 'count'),
    top_note: note?.count >= NOTE_MIN ? note : null,
    priciest_day: day && { ...day, count: spent.filter((r) => r.date === day.date).length },
    busiest_month: top(byMonth, 'month', 'amount'),
    quietest_month: fullMonths.size > 1 ? top(fullMonths, 'month', 'amount', -1) : null,
    // both or neither: one alone has nothing to compare with
    per_day: spent.length && weekendAvg != null && weekdayAvg != null ? { weekend: weekendAvg, weekday: weekdayAvg } : null,
    trades: trades.length,
    top_traded: traded?.count > 1 ? traded : null,
    best_sale: best?.amount > 0 ? best : null,
    worst_sale: worst?.amount < 0 ? worst : null,
    payouts: dividends.length,
    payout_months: payoutMonths > 1 ? payoutMonths : null,
  };
}
