// 年度總覽: one calendar year's numbers (淨資產 and where its change came from, 收支 and 儲蓄率, 投資報酬
// against the benchmarks, 交易成本, 股利, 已實現損益), 報稅資料 (annual_tax.js), a prompt for the user's own
// AI (annual_prompt.js), and the review the user pastes back. Reviews are kept one per year (annual_reviews, synced to the
// sheet) with the numbers they were based on, and next year's prompt hands the AI last year's review so it
// can check how the plans went.

import * as db from '../db.js';
import { route } from './router.js';
import { badRequest, body, storedUSDTWDRate, round2, inYear, isBonusShares, sum, sumBy } from './util.js';
import { USDTWD_SYMBOL } from './market.js';
import { queryDividends, isUnverified, payoutMixes } from './dividends.js';
import { buildOverview } from './overview.js';
import { performance, perfBenchmarks, loadPriceHistory, holdingsOn } from './twr.js';
import { rateOn } from './twr_calc.js';
import { allRecords, pctChange, savingRate, spendingInsights, catName, WORK_INCOME } from './spending.js';
import { itemKey } from './recurring.js';
import { dividendChoice, taxSummary, usdGainsTWD, yearSalary } from './annual_tax.js';
import { annualPrompt } from './annual_prompt.js';
import { goalProgress, goalsOf, keepDone, splitGoals } from './annual_goals.js';
import { yearRecap } from './annual_recap.js';
import { isFundSymbol } from './portfolio.js';
import { listSnapshots } from './networth.js';
import { includeOtherAssets } from './other_assets.js';
import { allNames } from './names.js';
import { getProfile } from './profile.js';

const TABLE = 'annual_reviews';
const REVIEW_MAX = 40000; // a sheet cell holds 50,000 characters
const LARGEST = 5; // biggest single expenses listed
const FIXED_MONTHS = 6; // the same expense (recurring.js itemKey) in this many months of the year: a fixed cost
const PAR_VALUE = 10; // 配股 counts as 股利所得 at its 面額

/**
 * 收支 of one year against the year before: totals, 儲蓄率, categories, the biggest single expenses, fixed costs.
 * A year still in progress counts up to today (not entries planned after it) against the same days of last year.
 */
export function yearCashflow(records, year, today) {
  const upTo = String(year) === today.slice(0, 4) ? today.slice(5) : '12-31';
  const span = (y) => (r) => inYear(y)(r) && r.date.slice(5, 10) <= upTo;
  const cur = records.filter(span(year));
  const prev = records.filter(span(year - 1));
  const totals = (rows) => {
    const income = sum(rows.filter((e) => e.type === 'income'), (e) => e.amount_twd);
    const work = sum(rows.filter((e) => e.type === 'income' && WORK_INCOME.has(e.category)), (e) => e.amount_twd);
    const expense = sum(rows.filter((e) => e.type !== 'income'), (e) => e.amount_twd);
    const tagged = sum(rows.filter((e) => e.type !== 'income' && e.tags.length), (e) => e.amount_twd);
    return { income, work_income: work, expense, net: income - expense, tagged, plain_expense: expense - tagged, saving_rate: savingRate(income, expense), work_saving_rate: savingRate(work, expense), months: new Set(rows.map((e) => e.date.slice(0, 7))).size };
  };
  // Fixed costs: the same expense (type, category, currency, amount) in FIXED_MONTHS months or more of the year
  const items = new Map();
  for (const e of cur) {
    if (e.type === 'income' || e.tags.length) continue;
    const k = itemKey(e);
    if (!items.has(k)) items.set(k, { months: new Set(), total: 0, latest: e });
    const it = items.get(k);
    it.months.add(e.date.slice(0, 7));
    it.total += e.amount_twd;
    if (e.date > it.latest.date) it.latest = e;
  }
  const fixedKeys = new Set([...items].filter(([, it]) => it.months.size >= FIXED_MONTHS).map(([k]) => k));
  const fixed = [...fixedKeys].map((k) => items.get(k))
    .map((it) => ({ category: catName(it.latest.category), note: it.latest.note || '', months: it.months.size, total: it.total }))
    .sort((a, b) => b.total - a.total);
  const incomeBy = (rows) => sumBy(rows.filter((e) => e.type === 'income'), (e) => catName(e.category), (e) => e.amount_twd);
  const income = incomeBy(cur);
  const incomeBefore = incomeBy(prev);
  const now = totals(cur);
  const before = prev.length ? totals(prev) : null;
  return {
    ...now,
    up_to: upTo === '12-31' ? null : upTo, // 'MM-DD': both years cut there
    prev: before,
    income_change: before && pctChange(now.income, before.income),
    expense_change: before && pctChange(now.expense, before.expense),
    plain_change: before && pctChange(now.plain_expense, before.plain_expense), // #標籤 left out of both years
    // every category either year had, biggest first (one that stopped is worth seeing too)
    income_categories: [...new Set([...income.keys(), ...incomeBefore.keys()])]
      .map((category) => ({ category, amount: income.get(category) || 0, prev: incomeBefore.get(category) || 0 })).sort((a, b) => b.amount - a.amount || b.prev - a.prev),
    // the 收支 page's own comparison: `prev` and `change` leave out #標籤 records on both sides (`plain`)
    categories: spendingInsights(records, { year, today, history: false }).categories.filter((c) => c.type === 'expense' && c.amount > 0)
      .map(({ category, amount, plain, prev, change }) => ({ category: catName(category), amount, plain, prev, change })),
    largest: cur.filter((e) => e.type !== 'income' && !fixedKeys.has(itemKey(e))).sort((a, b) => b.amount_twd - a.amount_twd).slice(0, LARGEST)
      .map((e) => ({ date: e.date, category: catName(e.category), note: e.note || '', amount: e.amount_twd })),
    fixed,
    fixed_months: FIXED_MONTHS,
    fixed_total: sum(fixed, (r) => r.total),
  };
}

/** Total per stock, biggest first: [{ symbol, amount }]. */
const perSymbol = (rows, value) => [...sumBy(rows, (r) => r.symbol, value)]
  .map(([symbol, amount]) => ({ symbol, amount })).sort((a, b) => b.amount - a.amount);

/**
 * Trades, 已實現損益 and 股利 of one year (own account only), per market, in TWD at each day's rate
 * (`fxAt(date)`); 已實現損益 is the ledger's, at the sale day's rate like the 績效 page. 交易成本 comes
 * from performance().
 */
export function yearInvesting(year, fxAt) {
  const trades = db.where('stock_transactions', (t) => t.account_id == null && inYear(year)(t) && !t.is_transfer);
  const divs = queryDividends(String(year));
  const tw = (v, r) => (r.currency === 'USD' ? v * fxAt(r.date) : v);
  const gross = (d) => tw((d.amount || 0) + (d.withheld || 0), d);
  const byMarket = (m) => {
    const ts = trades.filter((t) => t.market === m);
    const ds = divs.filter((d) => d.market === m);
    return {
      buys: sum(ts.filter((t) => t.action === 'BUY' && !isBonusShares(t)), (t) => tw(t.shares * t.price, t)),
      sells: sum(ts.filter((t) => t.action === 'SELL'), (t) => tw(t.shares * t.price, t)),
      trades: ts.length,
      realized: sum(ts.filter((t) => t.action === 'SELL'), (t) => tw(t.realized_pl || 0, t)),
      dividends: sum(ds, (d) => tw(d.amount || 0, d)),
      withheld: sum(ds, (d) => tw(d.withheld || 0, d)),
      // before withholding: what a 二代健保 threshold looks at
      biggest_dividend: ds.reduce((mx, d) => Math.max(mx, gross(d)), 0),
      // per stock before withholding: what a 扣繳憑單 / 1042-S lists
      gross_symbols: perSymbol(ds, gross),
    };
  };
  const TW = byMarket('TW');
  const mixOf = payoutMixes();
  const twPayouts = divs.filter((d) => d.market === 'TW').map((d) => {
    const mix = mixOf(d);
    return { symbol: d.symbol, date: d.date, gross: gross(d), withheld: tw(d.withheld, d), mix, unverified: isUnverified(d, mix) };
  }).reverse(); // oldest first
  const US = byMarket('US');
  const both = (k) => TW[k] + US[k];
  return {
    TW,
    US,
    tw_payouts: twPayouts, // each 台股 cash payout, for taxSummary
    tw_bonus: sum(trades.filter((t) => t.market === 'TW' && isBonusShares(t)), (t) => t.shares * PAR_VALUE), // 配股 as income
    total: { dividends: both('dividends'), withheld: both('withheld'), realized: both('realized') },
    dividend_symbols: perSymbol(divs, (d) => tw(d.amount || 0, d)),
  };
}

/** Return of one calendar year from the performance series (growth index): ALL / TW / US and the benchmarks. */
export function yearReturns(perf, year) {
  const s = perf && perf.series;
  if (!s || !s.dates?.length) return null;
  const startIdx = s.dates.findLastIndex((d) => d <= `${year - 1}-12-31`);
  const endIdx = s.dates.findLastIndex((d) => d <= `${year}-12-31`);
  if (endIdx < 0 || endIdx <= startIdx) return null;
  const ret = (vals) => {
    if (!vals) return null;
    let b = Math.max(startIdx, 0);
    let e = endIdx;
    while (b < e && vals[b] == null) b++; // started during the year: from its first value
    while (e > b && vals[e] == null) e--; // sold out during the year: up to its last value
    return e > b && vals[b] && vals[e] != null ? round2((vals[e] / vals[b] - 1) * 100) : null;
  };
  return {
    to: s.dates[endIdx],
    partial: startIdx < 0,
    markets: Object.fromEntries(['ALL', 'TW', 'US'].map((m) => [m, ret(s.growth[m])])),
    bench: perfBenchmarks.map(({ symbol, label }) => ({ label, pct: ret(s.bench[symbol]) })).filter((b) => b.pct != null),
  };
}

/** 現金、股票、其他資產 at the year's last snapshot, as net worth counts them (TWD at its rate); null without one. */
function snapshotAssets(year) {
  const s = listSnapshots().find((x) => inYear(year)(x));
  return s ? { date: s.date, cash: s.total_asset - s.stock_value_twd, tw: s.stock_tw_value, us: s.stock_value_twd - s.stock_tw_value, other: includeOtherAssets() ? s.other_assets : 0 } : null;
}

/** Everything the 年度總覽 shows and the prompt is built from. */
export async function annualFacts(year) {
  const today = db.today();
  const rate = storedUSDTWDRate();
  const soft = (p) => Promise.resolve(p).catch(() => null);
  const [built, perf] = await Promise.all([soft(buildOverview()), soft(performance())]);
  const ov = built && built.overview;
  const growth = (y) => {
    const g = ov && ov.years.find((x) => x.year === y);
    if (!g) return null;
    const end = g.start + g.change;
    return { ...g, end, change_pct: pctChange(end, g.start) };
  };
  const current = String(year) === today.slice(0, 4);
  // Each day's USD→TWD close (kept since the first trade); today's rate when there is none
  const fx = loadPriceHistory([USDTWD_SYMBOL])[USDTWD_SYMBOL] || [];
  const fxAt = rateOn(fx.map((r) => r.date), fx.map((r) => r.close), rate);
  const investing = yearInvesting(year, fxAt);
  const own = db.where('stock_transactions', (t) => t.account_id == null);
  const usGains = usdGainsTWD(own, year, fxAt);
  const records = allRecords();
  const cashflow = yearCashflow(records, year, today);
  const tax = taxSummary(investing, usGains);
  const recap = yearRecap({
    records, year, today, fxAt,
    trades: own.filter((t) => inYear(year)(t) && !t.is_transfer && !isBonusShares(t)),
    dividends: queryDividends(String(year)),
  });
  // What is held now, or at the end of a year that is over
  const held = current
    ? (built?.portfolio?.rows || []).filter((h) => h.value > 0).map(({ symbol, value, weight }) => ({ symbol, value, pct: weight }))
    : holdingsOn(`${year}-12-31`, own, loadPriceHistory([...new Set(own.map((t) => t.symbol))]), fxAt);
  const names = allNames();
  const fund = ({ symbol }) => isFundSymbol(symbol, built?.stocks?.holdings.find((h) => h.symbol === symbol), names[symbol]);
  const parts = current && ov?.cash ? ov.parts : null;
  return {
    year,
    today,
    current,
    rate,
    fx_daily: fx.length > 0,
    net_worth: growth(year),
    prev_net_worth: growth(year - 1),
    cashflow,
    investing,
    recap,
    tax,
    dividend_choice: dividendChoice(year, tax.tw.taxed.dividend, yearSalary(cashflow.work_income, getProfile(), current)),
    returns: yearReturns(perf, year),
    // 交易成本 as the 績效 page counts it (from the 起算日, at each day's rate)
    costs: perf?.costs?.years.find((c) => c.year === String(year)) || null,
    holdings: held?.slice(0, 10) ?? null,
    // the biggest single company's share (a fund's weight says nothing about concentration); only funds: 0
    top_stock_pct: held?.length ? held.find((h) => !fund(h))?.pct ?? 0 : null,
    assets: current ? parts && { date: today, cash: parts.cash_twd + parts.cash_usd, tw: parts.tw, us: parts.us, other: parts.other } : snapshotAssets(year),
  };
}

/** The numbers kept with a saved review (what the AI saw), small enough for one sheet cell. */
const keepFacts = (f) => ({
  net_worth: f.net_worth && { start: f.net_worth.start, change: f.net_worth.change, price: f.net_worth.price, dividends: f.net_worth.dividends, other: f.net_worth.other, savings: f.net_worth.savings },
  income: f.cashflow.income, expense: f.cashflow.expense, saving_rate: f.cashflow.saving_rate,
  returns: f.returns && f.returns.markets,
  ...f.investing.total,
  costs: f.costs && f.costs.total,
});

// The last facts worked out (opening the page): saving a review keeps them without computing it all again
let lastFacts = null;
async function factsFor(year) {
  if (lastFacts?.year !== year || lastFacts.today !== db.today()) lastFacts = await annualFacts(year);
  return lastFacts;
}

// ---------------------------------------------------------------- saved reviews

export const listReviews = () => db.all(TABLE).sort((a, b) => b.year - a.year);
const reviewOf = (year) => db.findBy(TABLE, 'year', year);

function yearParam(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 1990 || y > Number(db.today().slice(0, 4))) throw badRequest('年份不對');
  return y;
}

/** Saved reviews, newest first; `goals`: how many it set for the year after. */
route('GET', '/api/annual/reviews', () => listReviews().map((r) => ({ ...r, goals: goalsOf(r).length })));

/** Years with anything recorded (收支, trades, dividends, snapshots, a review), newest first, always including this one. */
route('GET', '/api/annual/years', () => {
  const thisYear = Number(db.today().slice(0, 4));
  const years = new Set([thisYear]);
  for (const t of ['expenses', 'stock_transactions', 'dividends', 'asset_snapshots']) {
    for (const r of db.all(t)) {
      const y = Number(String(r.date).slice(0, 4));
      if (y >= 1990 && y <= thisYear) years.add(y);
    }
  }
  for (const r of db.all(TABLE)) years.add(r.year);
  const list = [...years].sort((a, b) => b - a);
  // Early in the year the one to look back on is last year
  const early = Number(db.today().slice(5, 7)) <= 2 && list.includes(thisYear - 1);
  return { years: list, default: early ? thisYear - 1 : thisYear };
});

/** What the page shows of a year: its numbers, the goals set a year before with how they are going, and the prompt. */
function yearPage(facts) {
  const previous = reviewOf(facts.year - 1);
  const goals = goalProgress(goalsOf(previous), facts);
  return { facts, goals, prompt: annualPrompt(facts, { profile: getProfile(), names: allNames(), previous, goals }) };
}

route('GET', '/api/annual/{year}', async (req) => {
  lastFacts = await annualFacts(yearParam(req.params.year));
  return yearPage(lastFacts);
});

/** Saves the AI's reply; the goals at its end are next year's. A reply without them leaves the list that was there. */
route('PUT', '/api/annual/{year}', async (req) => {
  const year = yearParam(req.params.year);
  const text = String(body(req).review ?? '').trim();
  if (!text) throw badRequest('請貼上 AI 的回覆');
  if (text.length > REVIEW_MAX) throw badRequest(`回覆太長（${text.length} 字），最多 ${REVIEW_MAX} 字`);
  const { review, goals, broken } = splitGoals(text);
  if (!review) throw badRequest('只有目標清單，沒有回顧：請貼上 AI 回覆的整段內容');
  const facts = await factsFor(year);
  const kept = goalsOf(reviewOf(year));
  const row = db.upsert(TABLE, {
    year, review, facts_json: JSON.stringify(keepFacts(facts)), updated_at: db.nowSQL(),
    ...(goals && { goals_json: JSON.stringify(keepDone(goals, kept)) }),
  });
  return { ...row, goals: goals?.length ?? 0, goals_broken: broken };
});

/** 勾選 a goal of `year` the app can't measure: { text, done }. Returns the page's goals and prompt again. */
route('PUT', '/api/annual/{year}/goals', async (req) => {
  const year = yearParam(req.params.year);
  const { text, done } = body(req);
  const row = reviewOf(year - 1);
  const goals = goalsOf(row);
  const goal = goals.find((g) => g.metric === 'manual' && g.text === text);
  if (!goal) throw badRequest('找不到這個目標，請重新整理');
  goal.done = !!done;
  db.upsert(TABLE, { year: row.year, goals_json: JSON.stringify(goals) });
  return yearPage(await factsFor(year));
});

// Returns the removed row, for 復原 (POST /api/annual/restore puts it back unless that year has a new one)
route('DELETE', '/api/annual/{year}', (req) => {
  const year = yearParam(req.params.year);
  return { rows: db.takeWhere(TABLE, (r) => r.year === year) };
});

route('POST', '/api/annual/restore', (req) => {
  const rows = body(req).rows;
  if (!Array.isArray(rows)) throw badRequest('invalid JSON: expected rows');
  const free = rows.filter((r) => !reviewOf(Number(r.year)));
  return { restored: db.insertMissing(TABLE, free).length };
});
