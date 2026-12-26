// 年度總覽: one calendar year's numbers (淨資產 and where its change came from, 收支 and 儲蓄率, 投資報酬
// against the benchmarks, 交易成本, 股利, 已實現損益), a prompt for the user's own AI (nothing is sent from
// here), and the review the user pastes back. Reviews are kept one per year (annual_reviews, synced to the
// sheet) with the numbers they were based on, and next year's prompt hands the AI last year's review so it
// can check how the plans went.

import * as db from './db.js';
import { route } from './router.js';
import { badRequest, body, storedUSDTWDRate, round2, isBonusShares, isCounted, isHistorySell } from './util.js';
import { lotFromBuy, isTwEtf } from './lots.js';
import { walkFIFO, sellPL } from './ledger.js';
import { USDTWD_SYMBOL } from './market.js';
import { queryDividends, NHI_RATE, NHI_THRESHOLD, incomeParts, isUnverified, matchesPremium, payoutMixes, taxedIncome } from './dividends.js';
import { dividendTax } from './incometax.js';
import { buildOverview } from './overview.js';
import { performance, perfBenchmarks, loadPriceHistory } from './twr.js';
import { rateOn } from './twr_calc.js';
import { allRecords, savingRate, catName, WORK_INCOME } from './spending.js';
import { itemKey } from './recurring.js';
import { profileSection, money, smoney, pct } from './llm.js';
import { allNames } from './names.js';
import { getProfile } from './profile.js';

const TABLE = 'annual_reviews';
const REVIEW_MAX = 40000; // a sheet cell holds 50,000 characters
const LARGEST = 5; // biggest single expenses listed
const FIXED_MONTHS = 6; // the same expense (recurring.js itemKey) in this many months of the year: a fixed cost
const PAR_VALUE = 10; // 配股 counts as 股利所得 at its 面額
const PREVIOUS_MAX = 6000; // last year's review in the prompt: its plans, not every word

const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0);
const inYear = (year) => (r) => typeof r.date === 'string' && r.date.startsWith(`${year}-`);
/** % change against a base; null without a base */
const changePct = (cur, prev) => (prev > 0 ? round2((cur / prev - 1) * 100) : null);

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
    return { income, work_income: work, expense, tagged, saving_rate: savingRate(income, expense), months: new Set(rows.map((e) => e.date.slice(0, 7))).size };
  };
  const cats = new Map();
  for (const [rows, i] of [[cur, 0], [prev, 1]]) {
    for (const e of rows) {
      if (e.type === 'income') continue;
      const c = catName(e.category);
      if (!cats.has(c)) cats.set(c, [0, 0]);
      cats.get(c)[i] += e.amount_twd;
    }
  }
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
  const now = totals(cur);
  const before = prev.length ? totals(prev) : null;
  return {
    ...now,
    up_to: upTo === '12-31' ? null : upTo, // 'MM-DD': both years cut there
    prev: before,
    income_change: before && changePct(now.income, before.income),
    expense_change: before && changePct(now.expense, before.expense),
    categories: [...cats].map(([category, [amount, before]]) => ({ category, amount, prev: before })).filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount),
    largest: cur.filter((e) => e.type !== 'income' && !fixedKeys.has(itemKey(e))).sort((a, b) => b.amount_twd - a.amount_twd).slice(0, LARGEST)
      .map((e) => ({ date: e.date, category: catName(e.category), note: e.note || '', amount: e.amount_twd })),
    fixed,
  };
}

/** Total per stock, biggest first: [{ symbol, amount }]. */
const perSymbol = (rows, value) => [...rows.reduce((m, r) => m.set(r.symbol, (m.get(r.symbol) || 0) + value(r)), new Map())]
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

/**
 * 已實現損益 of a year's USD sales in TWD, as a tax return counts 財產交易所得: the proceeds at the sale
 * day's rate less each lot's cost at its buy day's rate, so the dollar's move is part of it. The
 * ledger's FIFO walk and rules (walkFIFO / sellPL): a pl_manual sale or one no lot covered keeps its
 * stored P&L, at the sale day's rate. `txns`: own trades of every year.
 */
export function usdGainsTWD(txns, year, fxAt) {
  const counts = inYear(year);
  const usd = txns.filter((t) => t.currency === 'USD' && t.date <= `${year}-12-31`);
  let gain = 0;
  for (const t of usd) if (isHistorySell(t) && counts(t)) gain += (t.realized_pl || 0) * fxAt(t.date); // no lots: kept out of the walk
  const bySymbol = new Map();
  for (const t of usd.filter(isCounted)) bySymbol.set(t.symbol, [...(bySymbol.get(t.symbol) || []), t]);
  for (const list of bySymbol.values()) {
    walkFIFO(list, (t, cost, left) => {
      if (counts(t)) gain += sellPL(t, cost, left, fxAt(t.date));
    }, (t) => lotFromBuy(t).cost * fxAt(t.date));
  }
  return gain;
}

/** 股利所得 (with `bonus`: 配股 at 面額) and 利息所得 of a year's 台股; ETFs without their 組成 only in `unknown`. */
function twTaxed(payouts, bonus) {
  const known = payouts.map((d) => taxedIncome(d.symbol, d.gross, d.mix));
  const unknown = payouts.filter((d, i) => !known[i]);
  const dividend = sum(known, (k) => k?.dividend || 0) + bonus;
  const interest = sum(known, (k) => k?.interest || 0);
  return { dividend, bonus, interest, total: dividend + interest, unknown: { count: unknown.length, amount: sum(unknown, (d) => d.gross) } };
}

/**
 * One premium behind 已扣二代健保補充保費. `parts` ({ label, pct, amount }): what the rate was applied to
 * (an ETF not looked up: the whole payout, as it was estimated), null when that doesn't give the
 * record's amount (within NT$1 of rounding).
 */
function nhiItem({ symbol, date, gross, withheld, mix, unverified }) {
  const income = taxedIncome(symbol, gross, mix) || { dividend: gross, interest: 0 };
  const parts = matchesPremium(withheld, income) ? incomeParts(income, mix).filter((p) => p.amount >= NHI_THRESHOLD) : null;
  return { symbol, date, gross, withheld, unverified, parts };
}

/**
 * 報稅資料 of a year (TWD at each day's rate), from yearInvesting and usdGainsTWD:
 * - 國內 (綜合所得稅): 台股 cash payouts before the 二代健保 premium, the premium paid (the 已扣稅費 of
 *   the records) with each payout behind it, and `taxed`: the 股利所得 (配股 too) and 利息所得 in them (an ETF's by
 *   its 組成; the ones not looked up are left out and counted in `unknown`)
 * - 海外所得 (最低稅負制): 美股股利 before the US withholding, plus the USD sales' gains in TWD (a net
 *   loss counts as 0: losses only offset gains of the same year), and the US tax withheld (creditable
 *   with a 1042-S)
 * `any`: something to show.
 */
export function taxSummary(inv, usGains) {
  const gross = (m) => inv[m].dividends + inv[m].withheld;
  const tw = {
    any: gross('TW') > 0 || inv.tw_bonus > 0, dividends: gross('TW'), nhi: inv.TW.withheld, symbols: inv.TW.gross_symbols,
    nhi_rate_pct: NHI_RATE * 100, nhi_threshold: NHI_THRESHOLD,
    nhi_items: inv.tw_payouts.filter((d) => d.withheld).map(nhiItem),
    has_etf: inv.tw_payouts.some((d) => isTwEtf(d.symbol)), taxed: twTaxed(inv.tw_payouts, inv.tw_bonus),
  };
  const counted = Math.max(0, usGains);
  const us = {
    any: gross('US') > 0 || usGains !== 0, dividends: gross('US'), withheld: inv.US.withheld,
    realized: usGains, realized_counted: counted, overseas: gross('US') + counted, symbols: inv.US.gross_symbols,
  };
  return { any: tw.any || us.any, tw, us };
}

/**
 * A year's salary for the tax estimate: `recorded` (薪資、獎金 in 收支) or 關於你 (稅後月收入 × 12 ＋ 獎金).
 * The year still in progress is not all recorded yet: the larger one. Both are take-home pay, so a little low.
 */
export function yearSalary(recorded, profile, current) {
  const typed = profile.income ? profile.income * 12 + (profile.bonus || 0) : 0;
  const useTyped = current ? typed > recorded : !recorded;
  return { amount: useTyped ? typed : recorded, source: useTyped ? 'profile' : 'records' };
}

/** 股利 合併 or 分開計稅 of the year (incometax.js); null without 股利所得, `est` null for a year without its brackets. Salary 0: not known, `est` isn't to be shown. */
function dividendChoice(year, dividend, salary) {
  if (!(dividend > 0)) return null;
  return { salary, est: dividendTax({ year, salary: salary.amount, dividend }) };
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

/** Everything the 年度總覽 shows and the prompt is built from. */
export async function annualFacts(year) {
  const today = db.today();
  const rate = storedUSDTWDRate();
  const soft = (p) => Promise.resolve(p).catch(() => null);
  const [built, perf] = await Promise.all([soft(buildOverview()), soft(performance())]);
  const ov = built && built.overview;
  const growth = (y) => {
    const g = ov && ov.years.find((x) => x.year === y);
    return g ? { ...g, end: g.start + g.change, investing: g.price + g.dividends } : null;
  };
  const current = String(year) === today.slice(0, 4);
  // Each day's USD→TWD close (kept since the first trade); today's rate when there is none
  const fx = loadPriceHistory([USDTWD_SYMBOL])[USDTWD_SYMBOL] || [];
  const fxAt = rateOn(fx.map((r) => r.date), fx.map((r) => r.close), rate);
  const investing = yearInvesting(year, fxAt);
  const usGains = usdGainsTWD(db.where('stock_transactions', (t) => t.account_id == null), year, fxAt);
  const cashflow = yearCashflow(allRecords(), year, today);
  const tax = taxSummary(investing, usGains);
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
    tax,
    dividend_choice: dividendChoice(year, tax.tw.taxed.dividend, yearSalary(cashflow.work_income, getProfile(), current)),
    returns: yearReturns(perf, year),
    // 交易成本 as the 績效 page counts it (from the 起算日, at each day's rate)
    costs: perf?.costs?.years.find((c) => c.year === String(year)) || null,
    // Holdings only exist as of today: listed for the year still in progress
    holdings: current && built ? built.stocks.holdings.filter((h) => h.market_value_twd > 0)
      .map((h) => ({ symbol: h.symbol, value: h.market_value_twd, pct: built.stocks.total_value_twd > 0 ? (h.market_value_twd / built.stocks.total_value_twd) * 100 : 0 }))
      .sort((a, b) => b.value - a.value).slice(0, 10) : null,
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

// ---------------------------------------------------------------- prompt

const rate1 = (v) => (v == null ? '--' : `${v.toFixed(1)}%`); // 儲蓄率: a share, no sign
const name = (names, sym) => (names[sym] ? `${sym} ${names[sym]}` : sym);
const change = (prev, p) => (p == null ? '' : `（去年 ${money(prev)}，${pct(p)}）`);

export function annualPrompt(f, { profile, names = {}, previous = null }) {
  const y = f.year;
  const cf = f.cashflow;
  const inv = f.investing;
  let sb = `你是一位專業的個人財務顧問。請幫使用者做 ${y} 年的年度財務回顧（使用者在台灣，資料來自使用者自己記錄的個人資產與記帳 App）。
金額單位為新台幣；美元在淨資產與持股依目前匯率 ${f.rate.toFixed(2)} 換算，股利、買賣與已實現損益依當天匯率換算；不含使用者替別人代管的資金與持股。
${f.current ? `今年還沒結束（資料到 ${f.today}），請把它當成「到目前為止」的回顧，並提醒年底前還能做的事。\n` : ''}回答使用繁體中文、數字用千分位。

`;
  const prof = profileSection({ profile, year: y });
  if (prof) sb += `# 使用者財務狀況\n\n${prof[1]}`;

  sb += '# 淨資產\n\n';
  const nw = f.net_worth;
  if (nw) {
    sb += `- ${nw.from} → ${nw.to}：NT$ ${money(nw.start)} → NT$ ${money(nw.end)}（${smoney(nw.change)}${nw.start > 0 ? `，${pct(nw.change / nw.start * 100)}` : ''}）${nw.partial ? '；年中才開始記錄' : ''}\n`;
    sb += `- 變化來源：股價漲跌 ${smoney(nw.price)}、股利 ${smoney(nw.dividends)}${nw.other ? `、其他資產 ${smoney(nw.other)}` : ''}、存入與其他 ${smoney(nw.savings)}（存入與其他＝淨資產變化扣掉投資賺的，大多是存下來的錢）\n`;
    if (f.prev_net_worth) sb += `- 去年：淨資產變化 ${smoney(f.prev_net_worth.change)}（股價 ${smoney(f.prev_net_worth.price)}、股利 ${smoney(f.prev_net_worth.dividends)}、存入與其他 ${smoney(f.prev_net_worth.savings)}）\n`;
  } else {
    sb += '- 這一年沒有足夠的資產快照，算不出淨資產變化。\n';
  }
  sb += '\n# 收支\n\n';
  if (cf.months) {
    sb += `- 有記帳的月份：${cf.months} 個月${cf.months < 12 && !f.current ? '（不完整，總額會偏低）' : ''}${cf.up_to ? `；跟去年比的都是去年 1/1 到 ${cf.up_to.replace('-', '/')} 同一段` : ''}\n`;
    sb += `- 收入 NT$ ${money(cf.income)}${change(cf.prev?.income, cf.income_change)}，其中工作收入（薪資、獎金）NT$ ${money(cf.work_income)}\n`;
    sb += `- 支出 NT$ ${money(cf.expense)}${change(cf.prev?.expense, cf.expense_change)}，其中 #標籤 的一次性支出 NT$ ${money(cf.tagged)}\n`;
    sb += `- 儲蓄率 ${rate1(cf.saving_rate)}${cf.prev ? `（去年${cf.up_to ? '同期' : ''} ${rate1(cf.prev.saving_rate)}）` : ''}\n\n`;
    sb += '| 支出分類 | 今年 | 去年 |\n|---|---|---|\n';
    for (const c of cf.categories) sb += `| ${c.category} | ${money(c.amount)} | ${c.prev ? money(c.prev) : '--'} |\n`;
    if (cf.largest.length) sb += `\n最大的 ${cf.largest.length} 筆支出（固定支出以外）：${cf.largest.map((e) => `${e.date} ${e.category}${e.note ? `「${e.note}」` : ''} ${money(e.amount)}`).join('；')}\n`;
    if (cf.fixed.length) sb += `\n固定支出（同一筆金額今年出現 ${FIXED_MONTHS} 個月以上）：${cf.fixed.map((r) => `${r.category}${r.note ? `「${r.note}」` : ''} ${r.months} 個月共 ${money(r.total)}`).join('；')}，合計 ${money(sum(cf.fixed, (r) => r.total))}\n`;
  } else {
    sb += '- 這一年沒有記帳紀錄。\n';
  }

  sb += '\n# 投資\n\n';
  const r = f.returns;
  if (r) {
    sb += `- 報酬率（時間加權，${r.partial ? '年中開始投資，' : ''}到 ${r.to}）：全部 ${pct(r.markets.ALL)}、台股 ${pct(r.markets.TW)}、美股 ${pct(r.markets.US)}\n`;
    if (r.bench.length) sb += `- 同期大盤：${r.bench.map((b) => `${b.label} ${pct(b.pct)}`).join('、')}\n`;
  }
  for (const [m, label] of [['TW', '台股'], ['US', '美股']]) {
    const x = inv[m];
    if (!x.trades && !x.dividends) continue;
    sb += `- ${label}：買進 ${money(x.buys)}、賣出 ${money(x.sells)}（${x.trades} 筆），已實現損益 ${smoney(x.realized)}，股利實收 ${money(x.dividends)}${x.withheld ? `（另被預扣 ${money(x.withheld)}）` : ''}，單筆最大股利（含預扣）${money(x.biggest_dividend)}\n`;
  }
  const c = f.costs;
  if (c) sb += `- 交易成本：手續費＋交易稅 ${money(c.total)}${c.cost_pct != null ? `，佔平均投資市值 ${c.cost_pct.toFixed(2)}%，週轉率 ${c.turnover_pct.toFixed(2)}%（買進與賣出取小者 ÷ 平均市值）` : ''}\n`;
  if (inv.dividend_symbols.length) sb += `- 股利來源：${inv.dividend_symbols.slice(0, 8).map((d) => `${name(names, d.symbol)} ${money(d.amount)}`).join('、')}\n`;
  if (f.holdings?.length) sb += `- 目前持股（市值佔股票比例）：${f.holdings.map((h) => `${name(names, h.symbol)} ${h.pct.toFixed(1)}%`).join('、')}\n`;

  const t = f.tax;
  if (t.any) {
    sb += `\n# 報稅資料（${y} 年度所得，${y + 1} 年 5 月申報；${f.fx_daily ? '依當天匯率' : '沒有每日匯率，依目前匯率'}估算，以券商年度報表為準）\n\n`;
    if (t.tw.any) sb += `- 台股現金配息合計（含被扣的補充保費）${money(t.tw.dividends)}；已扣二代健保補充保費 ${money(t.tw.nhi)}。要報稅的是股利所得 ${money(t.tw.taxed.dividend)}${t.tw.taxed.bonus ? `（含配股以面額計 ${money(t.tw.taxed.bonus)}）` : ''}、利息所得 ${money(t.tw.taxed.interest)}${t.tw.taxed.unknown.count ? `（另有 ${t.tw.taxed.unknown.count} 筆 ETF 配息共 ${money(t.tw.taxed.unknown.amount)} 還沒查組成，沒算進來）` : ''}，以扣繳憑單為準\n`;
    const ch = f.dividend_choice;
    if (ch?.est && ch.salary.amount) {
      sb += `- 股利計稅方式粗估（全年薪資以 ${money(ch.salary.amount)} 計，單身、無扶養親屬、標準扣除額）：${ch.est.best === 'combined' ? '合併計稅' : '分開計稅'}較划算；因股利增加的稅，合併計稅 ${smoney(ch.est.combined)}、分開計稅 ${smoney(ch.est.separate)}${ch.est.threshold ? `；股利所得超過約 ${money(ch.est.threshold)} 才是分開計稅較划算` : ''}\n`;
    }
    if (t.us.any) {
      sb += `- 海外所得（最低稅負制）${money(t.us.overseas)}：美股股利（預扣前）${money(t.us.dividends)}＋已實現損益（台幣計，含匯差）${smoney(t.us.realized)}${t.us.realized < 0 ? '（虧損以 0 計）' : ''}；只有這個申報戶自己的帳戶，配偶與受扶養親屬的海外所得要另外加\n`;
      if (t.us.withheld) sb += `- 美國已預扣的稅 ${money(t.us.withheld)}（有券商的 1042-S 可用來扣抵基本稅額）\n`;
    }
  }

  if (previous) {
    const text = previous.review.length > PREVIOUS_MAX ? `${previous.review.slice(0, PREVIOUS_MAX)}…（以下省略）` : previous.review;
    sb += `\n# 去年（${previous.year}）的年度回顧\n\n使用者去年存下的回顧，請對照今年的數字，逐項檢查去年的計畫和目標做到了沒有：\n\n"""\n${text}\n"""\n`;
  }

  sb += `
# 分析原則
- 只根據上面的資料；缺少會影響判斷的資訊時，說明你的假設或列出要問使用者的問題，不要捏造。
- 以使用者自己的去年為比較基準，不要只套用一般人的標準。
- 清楚區分「資料事實」「推論」「建議」；不要因為一年的漲跌就建議買賣。
- 稅務與健保的門檻、稅率每年可能修法：只列出「哪些數字可能跟報稅有關、要去確認什麼」，並提醒以財政部、健保署當年度公告為準，不要自己斷定要繳多少。

# 請依照下面的格式回答（之後會存起來，明年拿來對照）

## ${y} 年一句話總結
## 淨資產：增加多少、主要來自哪裡（投資還是存錢），跟去年比
## 收支與儲蓄率：花在哪裡、哪些變多變少、儲蓄率是否健康
## 投資：報酬跟大盤比、交易成本、股利、集中度，做得好與要改進的地方
## 報稅與年底檢查：跟報稅可能有關的數字（股利、美股收入與預扣稅、已實現損益），需要確認的事項
${previous ? '## 去年的計畫做到了沒有：逐項列出\n' : ''}## 明年的目標：3～5 個具體、可衡量的目標（金額、比例或日期），每個寫為什麼
## 明年要追蹤的指標：每季或每月看一次的數字
`;
  return sb;
}

// ---------------------------------------------------------------- saved reviews

export const listReviews = () => db.all(TABLE).sort((a, b) => b.year - a.year);
const reviewOf = (year) => db.findBy(TABLE, 'year', year);

function yearParam(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 1990 || y > Number(db.today().slice(0, 4))) throw badRequest('年份不對');
  return y;
}

route('GET', '/api/annual/reviews', () => listReviews());

/** Years with anything recorded (收支, trades, dividends, snapshots), newest first, always including this one. */
route('GET', '/api/annual/years', () => {
  const thisYear = Number(db.today().slice(0, 4));
  const years = new Set([thisYear]);
  for (const t of ['expenses', 'stock_transactions', 'dividends', 'asset_snapshots']) {
    for (const r of db.all(t)) {
      const y = Number(String(r.date).slice(0, 4));
      if (y >= 1990 && y <= thisYear) years.add(y);
    }
  }
  const list = [...years].sort((a, b) => b - a);
  // Early in the year the one to look back on is last year
  const early = Number(db.today().slice(5, 7)) <= 2 && list.includes(thisYear - 1);
  return { years: list, default: early ? thisYear - 1 : thisYear };
});

/** The year's numbers and its prompt, from one computation */
route('GET', '/api/annual/{year}', async (req) => {
  const year = yearParam(req.params.year);
  lastFacts = await annualFacts(year);
  return { facts: lastFacts, prompt: annualPrompt(lastFacts, { profile: getProfile(), names: allNames(), previous: reviewOf(year - 1) }) };
});

route('PUT', '/api/annual/{year}', async (req) => {
  const year = yearParam(req.params.year);
  const review = String(body(req).review ?? '').trim();
  if (!review) throw badRequest('請貼上 AI 的回覆');
  if (review.length > REVIEW_MAX) throw badRequest(`回覆太長（${review.length} 字），最多 ${REVIEW_MAX} 字`);
  const facts = await factsFor(year);
  return db.upsert(TABLE, { year, review, facts_json: JSON.stringify(keepFacts(facts)), updated_at: db.nowSQL() });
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
