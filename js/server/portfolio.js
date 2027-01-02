// 分析: concentration, USD share of net worth and what the holdings paid in dividends.
// The math is pure (portfolioStats) so it is tested without quotes.

import { route } from './router.js';
import { storedUSDTWDRate, toTWD } from './util.js';
import { isTwEtf } from './lots.js';
import { listHoldings } from './stocks.js';
import { carriedCash, netWorthOf } from './networth.js';
import { countedOtherAssets } from './other_assets.js';

/** Concentration by market-value weight (%): '' | 'warn' (≥ 25) | 'danger' (≥ 40). */
export const concentrationLevel = (pct) => (pct >= 40 ? 'danger' : pct >= 25 ? 'warn' : '');

/** 等效持股: 1 ÷ Σ(weight²) over weights in %; equals the count when all weigh the same. */
export const effectiveCount = (weights) => {
  const hhi = weights.reduce((s, w) => s + (w / 100) ** 2, 0);
  return hhi > 0 ? 1 / hhi : 0;
};

/** A fund spreads its money over many companies: its own weight says nothing about concentration (lookthrough.js does).
 * The quote says what it is; without one (offline) a 台股 ETF still shows by its code. */
export const isFund = (h) => (h.type ? h.type === 'ETF' || h.type === 'MUTUALFUND' : isTwEtf(h.symbol));

/** isFund by `holding` while it is held; one sold since has no quote left: its code and name say so. */
export const isFundSymbol = (symbol, holding, name = '') => isFund(holding || { symbol }) || (!holding && /\b(ETF|Fund|QQQ)\b/i.test(name));

/**
 * holdings: as /api/stocks returns them; cash: carriedCash() or null; rate: USD/TWD; other: 其他資產 counted in net worth (TWD). TW/US split is by market, USD exposure by currency.
 */
export function portfolioStats({ holdings, cash, rate, other = 0 }) {
  const totalValue = holdings.reduce((s, h) => s + h.market_value_twd, 0);
  if (!(totalValue > 0)) return null;
  const totalCost = holdings.reduce((s, h) => s + h.cost_twd, 0);

  const rows = holdings.map((h) => {
    const weight = h.market_value_twd / totalValue * 100;
    return {
      symbol: h.symbol,
      value: h.market_value_twd,
      weight,
      cost_weight: totalCost > 0 ? h.cost_twd / totalCost * 100 : 0,
      level: isFund(h) ? '' : concentrationLevel(weight),
    };
  }).sort((a, b) => b.weight - a.weight);

  const sumBy = (pred) => holdings.filter(pred).reduce((s, h) => s + h.market_value_twd, 0);
  const tw = sumBy((h) => h.market === 'TW');
  const usdStock = sumBy((h) => h.currency === 'USD');
  const usdCash = cash ? cash.usd * rate : 0;
  const netWorth = netWorthOf({ cashTWD: cash ? cash.twd : 0, cashUSD: cash ? cash.usd : 0, rate, stocks: totalValue, other });
  const ttm = holdings.reduce((s, h) => s + toTWD(h.div_ttm || 0, h.currency, rate), 0); // the last 12 months' dividends of the stocks still held

  return {
    rows,
    top3: rows.slice(0, 3).reduce((s, r) => s + r.weight, 0),
    effective: effectiveCount(rows.map((r) => r.weight)),
    usd: { stock: usdStock, cash: cash ? usdCash : null, pct: netWorth > 0 ? (usdStock + usdCash) / netWorth * 100 : null },
    dividends: { ttm, yield_cost: ttm > 0 && totalCost > 0 ? ttm / totalCost * 100 : null },
    split: { tw, us: totalValue - tw },
    // For 股市大跌時 (profile.js stressTest)
    stock_value: totalValue,
    cash_twd: cash ? cash.twd + usdCash : null,
    net_worth: netWorth,
  };
}

export async function portfolioData() {
  return portfolioStats({
    holdings: (await listHoldings()).holdings,
    cash: carriedCash(),
    rate: storedUSDTWDRate(),
    other: countedOtherAssets(),
  });
}

route('GET', '/api/stocks/portfolio', portfolioData);
