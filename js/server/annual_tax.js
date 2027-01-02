// 報稅資料 of the 年度總覽 (the page and the AI prompt share it): what a year's records say for the 綜合所得稅
// (台股 dividends, 二代健保 premium, 合併 or 分開計稅) and for 海外所得.

import { sum, inYear, isCounted, isHistorySell } from './util.js';
import { lotFromBuy, isTwEtf } from './lots.js';
import { walkFIFO, sellPL } from './ledger.js';
import { NHI_RATE, NHI_THRESHOLD, incomeParts, matchesPremium, taxedIncome } from './dividends.js';
import { dividendTax } from './incometax.js';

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

/** The ETFs of `payouts` whose 組成 is known, each with its year's payouts and the 股利所得 / 利息所得 in them. */
function etfIncome(payouts) {
  const out = new Map();
  for (const d of payouts) {
    const income = isTwEtf(d.symbol) && taxedIncome(d.symbol, d.gross, d.mix);
    if (!income) continue;
    const e = out.get(d.symbol) || { symbol: d.symbol, gross: 0, dividend: 0, interest: 0 };
    out.set(d.symbol, { ...e, gross: e.gross + d.gross, dividend: e.dividend + income.dividend, interest: e.interest + income.interest });
  }
  return [...out.values()].sort((a, b) => b.gross - a.gross);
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
    has_etf: inv.tw_payouts.some((d) => isTwEtf(d.symbol)), etfs: etfIncome(inv.tw_payouts), taxed: twTaxed(inv.tw_payouts, inv.tw_bonus),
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
export function dividendChoice(year, dividend, salary) {
  if (!(dividend > 0)) return null;
  return { salary, est: dividendTax({ year, salary: salary.amount, dividend }) };
}
