// The single source of truth for self-account
// positions. replaySymbol rebuilds FIFO lots from stock_transactions and
// rewrites each SELL's realized_pl plus the stock_holdings row. Record/Update/
// Delete all go through it, so backdated or edited trades can never leave
// holdings stale.

import * as db from '../db.js';
import { isBonusShares, isCounted, isHistorySell, normalizeSymbolMarket, twFeeDiscount, round4, badRequest, cmp } from './util.js';
import { amountField } from './amount.js';
import { lotFromBuy, takeLots, lotsTotal, twTradeCost } from './lots.js';

const actionOrder = (a) => (a === 'BUY' ? 0 : 1);

/** ORDER BY date ASC, BUY before SELL, id ASC */
export const ledgerOrder = (a, b) => cmp(a.date, b.date) || actionOrder(a.action) - actionOrder(b.action) || a.id - b.id;

/**
 * The FIFO walk every ledger uses, with no writes: onSell(t, cost, left) for each SELL in ledgerOrder,
 * with the cost of the lots it took and the shares no lot covered. Returns the lots left.
 * `costOf(t)`: a BUY's cost per share (default: price plus its fee, lotFromBuy).
 */
export function walkFIFO(txns, onSell, costOf = (t) => lotFromBuy(t).cost) {
  const lots = [];
  for (const t of [...txns].sort(ledgerOrder)) {
    if (t.action === 'BUY') {
      if (t.shares > 0) lots.push({ shares: t.shares, cost: costOf(t) });
      continue;
    }
    const { cost, left } = takeLots(lots, t.shares);
    onSell(t, cost, left);
  }
  return lots;
}

/**
 * A SELL's realized P&L after the walk: its stored one when pl_manual or when no lot covered it,
 * else on the covered shares less fee and tax. `rate` converts its price and costs when the lots'
 * `cost` is in another currency (TWD lots for a USD sale); 1 keeps the trade's own currency.
 */
export const sellPL = (t, cost, left, rate = 1) => (t.pl_manual === 1 || left >= t.shares - 1e-9
  ? t.realized_pl * rate
  : ((t.shares - left) * t.price - t.fee - t.tax) * rate - cost);

/**
 * FIFO replay of one symbol's trades (any account): the one rule every ledger uses.
 * Must run inside db.transaction. Writes each SELL's realized_pl when it changed.
 *
 * Cost basis per lot includes the BUY fee. A SELL's realized_pl is
 * sum((price - lotCost) * consumed) - fee - tax.
 * pl_manual SELLs consume lots (so holdings stay right) but keep their stored realized_pl;
 * a SELL that no lot covers at all keeps its stored realized_pl too.
 *
 * Returns { lots, hasBuys, market, currency, uncovered: Map(sellId -> shares) }.
 */
export function replayTrades(txns) {
  const out = { lots: [], hasBuys: false, market: '', currency: '', uncovered: new Map() };
  const updates = [];
  const lastBuy = txns.filter((t) => t.action === 'BUY').sort(ledgerOrder).at(-1);
  if (lastBuy) Object.assign(out, { hasBuys: true, market: lastBuy.market, currency: lastBuy.currency });
  out.lots = walkFIFO(txns, (t, cost, left) => {
    if (t.pl_manual === 1) return; // consumed what it could; realized_pl is fixed
    if (left > 1e-9) out.uncovered.set(t.id, left);
    if (left >= t.shares - 1e-9) return; // nothing consumed: legacy import, keep stored realized_pl
    const newPL = round4(sellPL(t, cost, left));
    if (Math.abs(newPL - t.realized_pl) > 1e-6) updates.push({ id: t.id, pl: newPL });
  });
  for (const u of updates) db.update('stock_transactions', u.id, { realized_pl: u.pl });
  return out;
}

/** Whether some SELL is left uncovered when the (sorted) counted trades plus the `promoted` history SELLs are replayed. */
function anyUncovered(sorted, promoted) {
  const lots = [];
  for (const t of sorted) {
    if (t.action === 'BUY') {
      if (t.shares > 0) lots.push(lotFromBuy(t));
    } else if (isCounted(t) || promoted.has(t.id)) {
      if (takeLots(lots, t.shares).left > 1e-9) return true;
    }
  }
  return false;
}

/**
 * A history SELL (fixed realized_pl, no lots) was saved that way because no BUY covered it then.
 * Once BUYs that cover it are recorded (配股 from 待記錄的股利, a back-filled buy), its shares
 * would otherwise stay in holdings forever — so let it consume lots (lots_consumed 1), keeping its
 * stored realized_pl like any pl_manual SELL. Skipped when that would leave another SELL uncovered
 * (the shares came from trades never recorded) or when a 匯入持倉 is dated on or before it (that
 * stands for today's holdings, not what was sold then). One way only: deleting the covering BUY
 * later leaves an uncovered SELL (warned), not a history SELL again.
 * `sorted`: the symbol's self-account trades in ledgerOrder; promoted rows are updated in place.
 */
function promoteHistorySells(sorted) {
  const history = sorted.filter(isHistorySell);
  if (!history.length) return;
  const firstTransfer = sorted.find((t) => t.action === 'BUY' && t.is_transfer === 1)?.date;
  const promoted = new Set();
  for (const s of history) {
    if (firstTransfer && firstTransfer <= s.date) break; // history is in date order
    promoted.add(s.id);
    if (anyUncovered(sorted, promoted)) promoted.delete(s.id);
  }
  for (const s of history) {
    if (!promoted.has(s.id)) continue;
    s.lots_consumed = 1;
    db.update('stock_transactions', s.id, { lots_consumed: 1 });
  }
}

/**
 * Replay one symbol of the self account (counted txns) and rewrite its stock_holdings row.
 * With no BUY left (all deleted, or only imported history SELLs) the holding row is removed.
 * Returns { shares, avgCost, hasBuys, uncovered }.
 */
export function replaySymbol(symbol) {
  const own = db.where('stock_transactions', (t) => t.symbol === symbol && t.account_id == null).sort(ledgerOrder);
  promoteHistorySells(own);
  const r = replayTrades(own.filter(isCounted));
  const res = { shares: 0, avgCost: 0, hasBuys: r.hasBuys, uncovered: r.uncovered };
  const { lots, market, currency } = r;

  if (!res.hasBuys) {
    const stale = db.findBy('stock_holdings', 'symbol', symbol);
    if (stale) db.remove('stock_holdings', stale.id);
    return res;
  }

  let { shares: totalShares, cost: totalCost } = lotsTotal(lots);
  if (totalShares < 1e-9) totalShares = 0;
  res.shares = totalShares;
  if (totalShares > 0) res.avgCost = totalCost / totalShares;

  const existing = db.findBy('stock_holdings', 'symbol', symbol);
  if (existing) {
    db.update('stock_holdings', existing.id, {
      shares: res.shares,
      avg_cost: res.shares > 0 ? res.avgCost : existing.avg_cost,
      market,
      currency,
    });
  } else {
    db.insert('stock_holdings', { symbol, market, shares: res.shares, avg_cost: res.avgCost, currency, note: '' });
  }
  return res;
}

/** "0050" → "0050.TW" (".TWO" when that symbol is the one already in use); US tickers upper-cased. */
export function fullSymbol(v, market) {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '');
  if (!s || /\.(TW|TWO)$/.test(s)) return s;
  if (market === 'TW' || /^\d{4,6}[A-Z]?$/.test(s)) {
    const two = `${s}.TWO`;
    const used = db.findBy('stock_holdings', 'symbol', two) || db.where('stock_transactions', (t) => t.symbol === two).length;
    return used ? two : `${s}.TW`;
  }
  return s;
}

/** Validate and fill defaults (mutates txn). Throws 400 with a user-facing message. */
export function normalizeTxn(txn) {
  normalizeSymbolMarket(txn);
  if (txn.action !== 'BUY' && txn.action !== 'SELL') throw badRequest('action must be BUY or SELL');
  txn.shares = Number(txn.shares) || 0;
  txn.price = Number(txn.price) || 0;
  txn.fee = amountField(txn.fee, '手續費'); // the forms may send a sum
  txn.tax = amountField(txn.tax, '證交稅');
  txn.realized_pl = Number(txn.realized_pl) || 0;
  txn.note = txn.note == null ? '' : String(txn.note);
  if (!(txn.shares > 0)) throw badRequest('股數必須大於 0');
  if (!(txn.price > 0) && !isBonusShares(txn)) throw badRequest('價格必須大於 0（配股的買入可填 0）');
  return txn;
}

/**
 * Estimate Taiwan brokerage fee (0.1425% x discount) and, on SELL, securities
 * transaction tax (0.3%, ETFs whose code starts with 00: 0.1%). Only when
 * requested, market is TW, neither fee nor tax was entered and it is not 配股 (price 0).
 */
export function applyAutoFee(txn) {
  if (!txn.auto_fee || txn.market !== 'TW' || txn.fee !== 0 || txn.tax !== 0 || isBonusShares(txn)) return;
  Object.assign(txn, twTradeCost(txn.symbol, txn.action, txn.shares, txn.price, twFeeDiscount()));
}

/** %.4g-style formatting for share counts. */
export function fmtShares(v) {
  return String(Number(v.toPrecision(4)));
}

/**
 * SELLs left without BUY records after a change. Only symbols with BUYs warn:
 * a symbol made purely of imported SELLs is expected.
 */
export function uncoveredWarnings(res, symbol) {
  const w = [];
  if (!res || !res.hasBuys) return w;
  for (const [id, sh] of res.uncovered) w.push(`${symbol} 的賣出 #${id} 有 ${fmtShares(sh)} 股沒有對應的買入紀錄`);
  return w;
}
