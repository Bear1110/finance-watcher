// 跟過去的自己比: each category against the user's own history — the usual monthly range (the last
// 12 months), months above it, last year's same period, the years so far. Records with a #標籤 (a trip,
// a project) are one-offs: they never count toward「平常」and every comparison leaves them out
// (except the whole-year estimate: it builds on everything already spent); the period's tagged
// spending is listed on its own. The 收支 page, 總覽's alerts and the AI prompt all use this.

import * as db from '../db.js';
import { route } from './router.js';
import { daysBetween, daysInMonth, ymd } from './util.js';
import { expenseTWD, noteTags } from './expenses.js';

/** Income that pays for daily life (股利、其他收入 aren't counted on to come back every year). */
export const WORK_INCOME = new Set(['薪資', '獎金']);
const BASE_MONTHS = 12; // 平常 = the 12 months before the month shown
const MIN_BASE_MONTHS = 3; // fewer months of records: no 平常 yet
const HIGH_RATIO = 1.3; // 高於平常: above the usual high, 30%+ over the median…
const HIGH_MIN = 1000; // …and NT$1,000+ over it (飲料 200 → 300 isn't news)
const STREAK_MIN = 3; // months in a row above the usual worth saying (fewer: streak 0)
const MOVE_PCT = 20; // a year's category moved: ±20%+ against last year…
const MOVE_MIN = 3000; // …and NT$3,000+
const CREEP_PTS = 5; // spending grew 5+ points faster than work income
const YEARLY_SHARE = 0.7; // last year's same month was also high and within 70%–143% of it: a yearly bill (tax, insurance)
const COUNT_RATIO = 2; // the two periods' record counts differ 2x+: recorded differently (a month as one record)
const MIN_PACE_DAYS = 60; // the year's pace from 2 months on
const VAGUE_PCT = 15; // 其他支出 + 未分類 at 15%+ of spending hide where it went
/** Categories that don't say what the money was for. */
const VAGUE = ['其他支出', ''];
/** The thresholds above, for the page's ⓘ and the AI prompt to explain them in their own words. */
export const RULES = {
  base_months: BASE_MONTHS, high_pct: Math.round((HIGH_RATIO - 1) * 100), high_min: HIGH_MIN,
  move_pct: MOVE_PCT, move_min: MOVE_MIN, yearly_pct: YEARLY_SHARE * 100,
};

const pad = (n) => String(n).padStart(2, '0');
const monthIndex = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthOf = (i) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
export const pctChange = (cur, prev) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);
/** 儲蓄率 %: what is left of the income (null without income). */
export const savingRate = (income, expense) => (income > 0 ? ((income - expense) / income) * 100 : null);

/**
 * What the 收支 page shows for one period of /api/expenses/stats (month 1–12, or 0 = the whole year):
 * totals, 儲蓄率, each type's categories largest first { category, amount, share % }, and either what the
 * month is compared with (`prev`: last month, or its same days while this month is still going) or the
 * year's monthly `average` over the months with records.
 */
export function expensePeriod(stats, month) {
  const months = month ? [stats.months[month - 1]] : stats.months;
  const total = (type) => months.reduce((s, m) => s + m[type], 0);
  const income = total('income');
  const expense = total('expense');
  const ranked = (type, all) => {
    const sums = new Map();
    for (const m of months) for (const [c, v] of Object.entries(m.by_category[type])) sums.set(c, (sums.get(c) || 0) + v);
    return [...sums].sort((a, b) => b[1] - a[1]).map(([category, amount]) => ({ category, amount, share: amount / all * 100 }));
  };
  const out = { income, expense, net: income - expense, saving_rate: savingRate(income, expense),
    categories: { income: ranked('income', income), expense: ranked('expense', expense) }, prev: null, average: null };
  if (month) {
    const same_days = stats.to_date?.month === month;
    const cur = same_days ? stats.to_date : out;
    const prev = same_days ? stats.to_date.prev : month > 1 ? stats.months[month - 2] : stats.prev_december;
    if (prev.income || prev.expense) {
      out.prev = { same_days, net: prev.income - prev.expense, saving_rate: savingRate(prev.income, prev.expense),
        income_change: pctChange(cur.income, prev.income), expense_change: pctChange(cur.expense, prev.expense) };
    }
  } else {
    const n = stats.months.filter((m) => !m.no_data).length;
    if (n) out.average = { months: n, income: income / n, expense: expense / n, net: out.net / n };
  }
  return out;
}

const isTagged = (e) => e.tags.length > 0;
/** How a category shows in text (the page has its own with an emoji). */
export const catName = (c) => c || '未分類';

/** Linear-interpolated quantile of an ascending list. */
function quantile(sorted, q) {
  const p = (sorted.length - 1) * q;
  const lo = Math.floor(p);
  return sorted[lo] + (sorted[Math.ceil(p)] - sorted[lo]) * (p - lo);
}

/**
 * 平常 of one category from its monthly amounts (one per month, 0 for none): the median and the
 * middle half (low–high). regular = spent in at least 2 of every 3 months; the others are occasional
 * (送禮、醫療), whose months are never 高於平常 — a gift month is not a habit changing.
 */
export function baselineOf(values) {
  const s = [...values].sort((a, b) => a - b);
  const active = values.filter((v) => v > 0).length;
  return {
    median: quantile(s, 0.5), low: quantile(s, 0.25), high: quantile(s, 0.75),
    active, months: values.length, kind: active * 3 >= values.length * 2 ? 'regular' : 'occasional',
  };
}

/** A month above the usual high and NT$1,000+ over the median (what a streak counts). */
const aboveUsual = (v, b) => v > b.high && v - b.median >= HIGH_MIN;
/** 高於平常: that, and 30%+ over the median; only for regular categories. */
export const isHigh = (v, b) => !!b && b.kind === 'regular' && aboveUsual(v, b) && v >= b.median * HIGH_RATIO;

/** Sum by `${type}\t${category}`: { amount, count, plain, plain_count } (plain = without #標籤). */
function sumByCategory(records) {
  const out = new Map();
  for (const e of records) {
    const k = `${e.type === 'income' ? 'income' : 'expense'}\t${e.category || ''}`;
    const s = out.get(k) || { amount: 0, count: 0, plain: 0, plain_count: 0 };
    s.amount += e.amount_twd;
    s.count++;
    if (!isTagged(e)) { s.plain += e.amount_twd; s.plain_count++; }
    out.set(k, s);
  }
  return out;
}

/** expense (plain = without #標籤), income and work income of a sumByCategory map. */
function totalsOf(sums) {
  const t = { expense: 0, plain: 0, income: 0, work: 0 };
  for (const [k, s] of sums) {
    const [type, category] = k.split('\t');
    if (type === 'expense') { t.expense += s.amount; t.plain += s.plain; continue; }
    t.income += s.amount;
    if (WORK_INCOME.has(category)) t.work += s.amount;
  }
  return t;
}

const inRange = (records, from, to) => records.filter((e) => e.date >= from && e.date <= to);
const isExpense = (e) => e.type !== 'income';
const earliest = (records) => records.reduce((mn, e) => (e.date < mn ? e.date : mn), '9999');

/**
 * The comparison for one period of the 收支 page: `month` 1–12, or 0 for the year.
 * records: { type, category, date, amount_twd, tags } (allRecords). in_progress: today is in the period.
 *
 * A month is compared with 平常 (base: the 12 months before it, from the first record on; null with
 * fewer than 3): per expense category its baseline, whether it is high, and how many months in a row
 * were above the usual (streak, when 3 or more, else 0) up to streak_to: this month, or last month while
 * this one is in progress and not above yet.
 * The year (up to today while it is this year) is compared with the same days of last year (prev;
 * partial when records started after its first month).
 * per expense category whether it moved (move up/down: ±20% and NT$3,000+; why: 'count' more often /
 * 'price' more each time; only when both years have about as many records: prev.counts_comparable), whether
 * spending outgrew work income (totals.creep) and, from the year's 60th day while it is in progress, the whole
 * year (totals.projected: spent so far + planned: recorded for a later date, both with #標籤, +
 * projected_rest: the days left at this year's pace without #標籤) against last year's (totals.prev_year,
 * projected_change).
 * A month that would be high but cost about as much the same month last year is a yearly bill (yearly: last
 * year's amount) instead. days: how far into a period in progress today is. totals.vague: 其他支出 and
 * 未分類 when they carry 15%+ of the spending (category: the bigger of the two, to look at).
 * Both: the period's #標籤 spending (tags) and, unless history is false, the expense per category of
 * each year so far (history).
 */
export function spendingInsights(records, { year, month = 0, today, history = true }) {
  const recs = records.filter((e) => e.date);
  const first = earliest(recs);
  const from = ymd(year, month || 1, 1);
  const end = month ? ymd(year, month, daysInMonth(year, month)) : `${year}-12-31`;
  const inProgress = today >= from && today <= end;
  const to = !month && inProgress ? today : end; // this year: so far, against the same days last year
  const cur = inRange(recs, from, to);
  const curSums = sumByCategory(cur);

  let prev = null;
  let prevSums = new Map();
  if (!month) {
    const pto = to.slice(5) === '02-29' ? `${year - 1}-02-28` : `${year - 1}${to.slice(4)}`;
    // partial: records began after its first month (someone who started on 1/10 still kept January)
    const partial = first.slice(0, 7) > `${year - 1}-01` && first <= pto;
    prevSums = sumByCategory(inRange(recs, `${year - 1}-01-01`, pto));
    prev = { from: `${year - 1}-01-01`, to: pto, partial, first: partial ? first : null, empty: !prevSums.size };
    // record counts only compare when both years were recorded alike (not some months as one record each)
    const count = (sums) => [...sums].reduce((n, [k, s]) => n + (k.startsWith('expense') ? s.plain_count : 0), 0);
    const [a, b] = [count(curSums), count(prevSums)];
    prev.counts_comparable = a > 0 && b > 0 ? Math.max(a, b) / Math.min(a, b) < COUNT_RATIO : null; // null: nothing to compare
  }

  // 平常: plain expense of each of the months before this one
  let base = null;
  const monthly = new Map(); // category -> Map(monthIndex -> plain amount)
  const m = year * 12 + month - 1;
  if (month) {
    const start = Math.max(m - BASE_MONTHS, monthIndex(first));
    const totalBy = new Map(); // monthIndex -> plain amount
    for (const e of recs) {
      const i = monthIndex(e.date);
      if (i < start || i > m || !isExpense(e) || isTagged(e)) continue;
      const c = e.category || '';
      if (!monthly.has(c)) monthly.set(c, new Map());
      monthly.get(c).set(i, (monthly.get(c).get(i) || 0) + e.amount_twd);
      totalBy.set(i, (totalBy.get(i) || 0) + e.amount_twd);
    }
    if (m - start >= MIN_BASE_MONTHS) {
      const totals = Array.from({ length: m - start }, (_, k) => totalBy.get(start + k) || 0).sort((a, b) => a - b);
      base = { from: monthOf(start), to: monthOf(m - 1), months: m - start, total_median: quantile(totals, 0.5) };
    }
  }
  // how far into the period today is (the page says「已過 23／31 天」, the year is projected from it)
  const days = inProgress ? { done: daysBetween(from, today) + 1, left: daysBetween(today, end), total: daysBetween(from, end) + 1 } : null;

  // Every category of the period, plus last year's (one dropped is the biggest decrease) and the usual
  // ones (a run up to last month still shows before this month has a record)
  const keys = new Set([...curSums.keys(), ...prevSums.keys(), ...[...monthly.keys()].map((c) => `expense\t${c}`)]);
  const none = { amount: 0, count: 0, plain: 0, plain_count: 0 };
  const categories = [...keys].map((k) => {
    const [type, category] = k.split('\t');
    const p = prevSums.get(k);
    const row = { type, category, ...(curSums.get(k) || none), move: null, why: null, prev: p ? p.plain : 0, prev_count: p ? p.plain_count : 0, change: null, base: null, high: false, streak: 0, streak_to: null };
    if (prev) {
      row.change = pctChange(row.plain, row.prev);
      const diff = row.plain - row.prev;
      if (type === 'expense' && Math.abs(diff) >= MOVE_MIN && (row.change == null || Math.abs(row.change) >= MOVE_PCT)) {
        row.move = diff > 0 ? 'up' : 'down';
        // spent more: more often, or more each time?
        if (diff > 0 && row.prev_count && prev.counts_comparable) row.why = row.plain_count / row.prev_count >= (row.plain / row.plain_count) / (row.prev / row.prev_count) ? 'count' : 'price';
      }
    }
    if (base && type === 'expense') {
      const byMonth = monthly.get(category) || new Map();
      const values = Array.from({ length: base.months }, (_, i) => byMonth.get(m - base.months + i) || 0);
      row.base = baselineOf(values);
      row.high = isHigh(row.plain, row.base);
      // the same month last year cost about as much: a yearly bill (tax, insurance), not a change
      const lastYear = m - 12 >= m - base.months ? byMonth.get(m - 12) || 0 : 0;
      // (last year's month was itself well above the usual: an ordinary month always looks like last year's)
      const similar = aboveUsual(lastYear, row.base) && lastYear >= row.plain * YEARLY_SHARE && lastYear * YEARLY_SHARE <= row.plain;
      if (row.high && similar) Object.assign(row, { high: false, yearly: lastYear });
      if (row.base.kind === 'regular') {
        // not merely above the median: 3 of those in a row happen by chance 1 time in 8
        // a yearly bill's month isn't part of a run
        const above = (i) => (i === m ? !row.yearly && aboveUsual(row.plain, row.base) : aboveUsual(byMonth.get(i) || 0, row.base));
        const end = (inProgress || row.yearly) && !above(m) ? m - 1 : m;
        let i = end;
        while (i >= m - base.months && above(i)) i--;
        if (end - i >= STREAK_MIN) Object.assign(row, { streak: end - i, streak_to: monthOf(end) });
      }
    }
    return row;
  }).filter((r) => r.count || r.prev || r.streak).sort((a, b) => b.amount - a.amount || b.prev - a.prev);

  // #標籤 spending in the period (a record with two tags counts under both)
  const tags = new Map();
  for (const e of cur) {
    if (!isExpense(e)) continue;
    const seen = new Set();
    for (const tag of e.tags) {
      const k = tag.toLowerCase(); // #Japan = #japan
      if (seen.has(k)) continue;
      seen.add(k);
      const s = tags.get(k) || { tag, amount: 0, count: 0 };
      s.amount += e.amount_twd;
      s.count++;
      tags.set(k, s);
    }
  }

  const totals = totalsOf(curSums);
  // 其他支出 / 未分類 carrying a big part of the spending: the comparisons can't see into it
  const vague = VAGUE.map((c) => [c, curSums.get(`expense\t${c}`)?.plain || 0]).sort((a, b) => b[1] - a[1]);
  const vagueSum = vague[0][1] + vague[1][1];
  const vaguePct = totals.plain > 0 ? (vagueSum / totals.plain) * 100 : 0;
  totals.vague = vaguePct >= VAGUE_PCT ? { amount: vagueSum, pct: vaguePct, category: vague[0][0] } : null;
  totals.saving_rate = savingRate(totals.income, totals.expense);
  totals.work_saving_rate = savingRate(totals.work, totals.expense);
  if (prev) {
    const p = totalsOf(prevSums);
    Object.assign(totals, { prev_expense: p.expense, prev_plain: p.plain, prev_work: p.work });
    totals.plain_change = pctChange(totals.plain, totals.prev_plain);
    totals.work_change = pctChange(totals.work, totals.prev_work);
    totals.prev_work_saving_rate = savingRate(totals.prev_work, totals.prev_expense);
    // lifestyle creep: spending grows clearly faster than the pay that funds it
    totals.creep = totals.plain_change > 0 && totals.work_change != null && totals.plain_change - totals.work_change >= CREEP_PTS;
    // some of the spending compared here has a #標籤: the page says which numbers include it
    const lastYear = totalsOf(sumByCategory(inRange(recs, `${year - 1}-01-01`, `${year - 1}-12-31`)));
    totals.tagged = totals.expense !== totals.plain || lastYear.expense !== lastYear.plain;
    // the whole year: only once there is enough of this year to go on (one January bill × 365 says
    // nothing) and when last year was recorded from its start
    if (days && days.done >= MIN_PACE_DAYS && days.left && first <= `${year - 1}-01-31`) {
      totals.projected_rest = (totals.plain / days.done) * days.left;
      totals.planned = totalsOf(sumByCategory(inRange(recs, today, end).filter((e) => e.date > today))).expense; // already recorded for later this year
      totals.projected = totals.expense + totals.planned + totals.projected_rest; // never below what is already recorded
      totals.prev_year = lastYear.expense;
      totals.projected_change = pctChange(totals.projected, totals.prev_year);
    }
  }

  return {
    year, month, from, to, in_progress: inProgress, days, prev, base, categories, totals, rules: RULES,
    tags: [...tags.values()].sort((a, b) => b.amount - a.amount),
    history: history ? yearHistory(recs, year, today, first) : null,
  };
}

/**
 * Expense per category and income of each year from the first record's (at most the last 5) up to
 * `year`; a year still in progress has partial_to = today, one whose records began after January partial_from.
 */
export function yearHistory(records, year, today, first = earliest(records)) {
  const firstYear = Math.min(Number(first.slice(0, 4)), year);
  const years = [];
  for (let y = Math.max(firstYear, year - 4); y <= year; y++) {
    years.push({
      year: y, expense: 0, income: 0,
      partial_from: first.startsWith(`${y}-`) && first.slice(5, 7) > '01' ? first : null, // records began mid-year
      partial_to: today.startsWith(`${y}-`) ? today : null,
    });
  }
  const rows = new Map();
  for (const e of records) {
    const i = Number(e.date.slice(0, 4)) - years[0].year;
    if (!(i >= 0 && i < years.length)) continue;
    if (e.type === 'income') { years[i].income += e.amount_twd; continue; }
    years[i].expense += e.amount_twd;
    const c = e.category || '';
    if (!rows.has(c)) rows.set(c, years.map(() => 0));
    rows.get(c)[i] += e.amount_twd;
  }
  for (const y of years) y.saving_rate = savingRate(y.income, y.expense);
  return {
    years,
    rows: [...rows].map(([category, amounts]) => ({ category, amounts })).sort((a, b) => b.amounts.at(-1) - a.amounts.at(-1) || (b.amounts.at(-2) ?? 0) - (a.amounts.at(-2) ?? 0)),
  };
}

/**
 * The 13 months up to `today`'s (the last one so far): each expense category's plain amount per month
 * and the #標籤 spending per month, for the AI to see seasons and one-offs.
 */
export function recentMonths(records, today, n = 13) {
  const last = monthIndex(today);
  const months = Array.from({ length: n }, (_, i) => monthOf(last - n + 1 + i));
  const rows = new Map();
  const tagged = months.map(() => 0);
  for (const e of records) {
    if (!isExpense(e) || !e.date) continue;
    const i = monthIndex(e.date) - (last - n + 1);
    if (i < 0 || i >= n) continue;
    if (isTagged(e)) { tagged[i] += e.amount_twd; continue; }
    const c = e.category || '';
    if (!rows.has(c)) rows.set(c, months.map(() => 0));
    rows.get(c)[i] += e.amount_twd;
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  return { months, rows: [...rows].map(([category, amounts]) => ({ category, amounts })).sort((a, b) => sum(b.amounts) - sum(a.amounts)), tagged };
}

/** What the AI prompt gets: this year against last year, this month against 平常, the recent months. */
export function spendingForPrompt(records, today) {
  const year = Number(today.slice(0, 4));
  return {
    today,
    year: spendingInsights(records, { year, month: 0, today }),
    month: spendingInsights(records, { year, month: Number(today.slice(5, 7)), today, history: false }),
    recent: recentMonths(records, today),
  };
}

/** Every record with its TWD value and #標籤 (parsed once), for spendingInsights and 總覽. */
export const allRecords = () => db.all('expenses').map((e) => ({ ...e, amount_twd: expenseTWD(e), tags: noteTags(e.note) }));

route('GET', '/api/expenses/insights', (req) => {
  const today = db.today();
  const y = Number(req.query.get('year'));
  const m = Number(req.query.get('month'));
  return spendingInsights(allRecords(), {
    year: Number.isInteger(y) && y > 0 ? y : Number(today.slice(0, 4)),
    month: Number.isInteger(m) && m >= 1 && m <= 12 ? m : 0,
    today,
  });
});
