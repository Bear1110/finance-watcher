// 代管帳戶 (accounts managed for someone else).
// Their trades live in stock_transactions with account_id set; holdings are
// derived from those trades and never touch stock_holdings. The value over time
// is managed_history.js.

import * as db from '../db.js';
import { route } from './router.js';
import { fetchQuotes } from './market.js';
import { HttpError, badRequest, body, cmp, pctOf, round2, storedUSDTWDRate, sum, tradeCash, twFeeDiscount, realizedTWD } from './util.js';
import { amountField } from './amount.js';
import { lotsTotal } from './lots.js';
import { applyAutoFee, replayTrades, uncoveredWarnings } from './ledger.js';
import { checkCovered, decodeTxn, priceHolding, tradeRow, txnJSON } from './stocks.js';
import { isDate } from './dates.js';
import { netWorthOf } from './networth.js';

export function parseID(s) {
  if (!/^-?\d+$/.test(String(s))) throw badRequest('invalid id');
  return Number(s);
}

const accountJSON = (a) => ({ id: a.id, name: a.name, cash_twd: a.cash_twd, cash_usd: a.cash_usd, note: a.note, created_at: a.created_at });

export function getAccount(id) {
  const a = db.get('managed_accounts', id);
  if (!a) throw new HttpError(404, 'account not found');
  return a;
}

export const cashColumn = (currency) => (currency === 'TWD' ? 'cash_twd' : 'cash_usd');

function adjustCash(accountID, currency, delta) {
  const col = cashColumn(currency);
  const a = db.get('managed_accounts', accountID);
  if (a) db.update('managed_accounts', accountID, { [col]: a[col] + delta });
}

export const accountTrades = (accountID) => db.where('stock_transactions', (t) => t.account_id === accountID);
export const accountMoves = (accountID) => db.where('managed_cash_movements', (m) => m.account_id === accountID);

// ---------------------------------------------------------------- accounts

function listAccounts() {
  return db.all('managed_accounts').sort((a, b) => a.id - b.id).map(accountJSON);
}

/** An account's cash from the form, which may be typed as sums; trades can take the stored cash below 0, which can be saved again as it is. */
const accountCash = (a, stored) => ({
  cash_twd: amountField(a.cash_twd, '台幣現金', stored?.cash_twd), cash_usd: amountField(a.cash_usd, '美金現金', stored?.cash_usd),
});

function accountName(a) {
  const name = String(a.name ?? '').trim();
  if (!name) throw badRequest('請輸入帳戶名稱');
  return name;
}

function createAccount(req) {
  const a = body(req);
  const name = accountName(a);
  const { cash_twd, cash_usd } = accountCash(a);
  const row = db.insert('managed_accounts', { name, cash_twd, cash_usd, note: a.note });
  // Echo the decoded request plus the new id (created_at stays empty)
  return { id: row.id, name, cash_twd, cash_usd, note: a.note || '', created_at: a.created_at || '' };
}

function updateAccount(req) {
  const a = body(req);
  const name = accountName(a);
  db.update('managed_accounts', req.params.id, { name, ...accountCash(a, db.get('managed_accounts', req.params.id)), note: a.note });
  return { status: 'updated' };
}

async function deleteAccount(req) {
  const id = parseID(req.params.id);
  const force = req.query.get('force') === '1';
  const count = accountTrades(id).length;
  if (count > 0 && !force) {
    throw new HttpError(409, `account has ${count} transactions; pass ?force=1 to delete with transactions`);
  }
  await db.transaction(async () => {
    db.removeWhere('stock_transactions', (t) => t.account_id === id);
    db.removeWhere('managed_cash_movements', (m) => m.account_id === id);
    db.removeWhere('managed_snapshots', (s) => s.account_id === id);
    db.remove('managed_accounts', id);
  });
  return { status: 'deleted' };
}

// ---------------------------------------------------------------- holdings

/**
 * Replay a managed account's trades per symbol with the main ledger's FIFO (ledger.js replayTrades),
 * rewriting SELLs' realized_pl, so a backdated or deleted trade fixes the later sells too.
 * Returns Map(symbol -> { lots, market, currency }).
 */
export function replayAccount(accountID) {
  const bySymbol = new Map();
  for (const t of accountTrades(accountID)) {
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, []);
    bySymbol.get(t.symbol).push(t);
  }
  return new Map([...bySymbol].map(([sym, txns]) => [sym, replayTrades(txns)]));
}

/** Current holdings of a managed account at live prices, biggest first. */
export async function computeHoldings(accountID) {
  const held = [];
  for (const [symbol, { lots, market, currency }] of replayAccount(accountID)) {
    const { shares, cost } = lotsTotal(lots);
    if (shares > 1e-9) held.push({ symbol, market, currency, shares, avg_cost: cost / shares });
  }
  const quotes = await fetchQuotes(held.map((h) => h.symbol));
  const rate = storedUSDTWDRate();
  const discount = twFeeDiscount();
  return held.map((h) => priceHolding(h, quotes[h.symbol], rate, discount)).sort((a, b) => b.market_value_twd - a.market_value_twd);
}

/** What a cash movement did to the account's cash, in its own currency. */
export const moveCash = (m) => (m.type === 'withdraw' ? -m.amount : m.amount);
const newestFirst = (a, b) => cmp(b.date, a.date) || b.id - a.id;

async function getSummary(req) {
  const id = parseID(req.params.id);
  const acc = getAccount(id);
  const holdings = await computeHoldings(id);
  const rate = storedUSDTWDRate();
  const trades = accountTrades(id).sort(newestFirst);
  const sells = trades.filter((t) => t.action === 'SELL');
  const total = (k) => sum(holdings, (h) => h[k]);

  const stock = total('market_value_twd');
  const worth = (stocks) => netWorthOf({ cashTWD: acc.cash_twd, cashUSD: acc.cash_usd, rate, stocks });
  const cost = total('cost_twd');
  const day = total('day_change_twd');
  const unrealized = total('unrealized_pl_twd');
  return {
    account: accountJSON(acc),
    holdings,
    transactions: trades.map(txnJSON),
    cash_movements: accountMoves(id).sort(newestFirst),
    cash_total_twd: worth(0),
    cash_usd_twd: acc.cash_usd * rate,
    stock_value_twd: stock,
    total_value_twd: worth(stock),
    day_change_twd: day,
    day_change_pct: pctOf(day, stock - day), // vs previous close
    unrealized_pl_twd: unrealized,
    unrealized_pl_pct: pctOf(unrealized, cost),
    realized_pl_twd: round2(realizedTWD(sells, rate)),
    sells: sells.length,
    missing_quotes: holdings.filter((h) => h.price_estimate).map((h) => ({ symbol: h.symbol, ...h.price_estimate })),
  };
}

// ---------------------------------------------------------------- cash movements

async function recordCashMovement(req) {
  const id = parseID(req.params.id);
  const m = body(req);
  if (m.type !== 'deposit' && m.type !== 'withdraw') throw badRequest('type must be deposit or withdraw');
  if (m.currency !== 'TWD' && m.currency !== 'USD') throw badRequest('currency must be TWD or USD');
  const amount = amountField(m.amount, '金額');
  if (amount <= 0) throw badRequest('金額必須大於 0');
  const date = m.date || db.today();
  if (!isDate(date)) throw badRequest('日期格式需為 YYYY-MM-DD');
  getAccount(id);

  return db.transaction(async () => {
    adjustCash(id, m.currency, moveCash({ type: m.type, amount }));
    const row = db.insert('managed_cash_movements', { account_id: id, type: m.type, currency: m.currency, amount, date, note: m.note });
    return { id: row.id, account_id: id, type: m.type, currency: m.currency, amount, date, note: m.note || '', created_at: m.created_at || '' };
  });
}

async function deleteCashMovement(req) {
  const id = parseID(req.params.id);
  const m = db.get('managed_cash_movements', id);
  if (!m) throw new HttpError(404, 'movement not found');
  await db.transaction(async () => {
    adjustCash(m.account_id, m.currency, -moveCash(m));
    db.remove('managed_cash_movements', id);
  });
  return { status: 'deleted' };
}

// ---------------------------------------------------------------- snapshots
// Taken by hand before the value over time was worked out from the records; nothing adds new ones.

/** What was held then: [{ symbol, shares }], from the details stored with the snapshot. */
function snapshotHoldings(detailJSON) {
  try {
    return JSON.parse(detailJSON || '[]').map(({ symbol, shares }) => ({ symbol, shares }));
  } catch {
    return [];
  }
}

function listSnapshots(req) {
  const id = parseID(req.params.id);
  return db.where('managed_snapshots', (s) => s.account_id === id).sort(newestFirst)
    .map(({ detail_json, ...s }) => ({ ...s, holdings: snapshotHoldings(detail_json) }));
}

function deleteSnapshot(req) {
  db.remove('managed_snapshots', req.params.id);
  return { status: 'deleted' };
}

// ---------------------------------------------------------------- transactions

/**
 * Records a trade (same checks, 台股 fee and tax estimate as your own trades). It moves the account's
 * cash; the realized P&L comes from replayAccount.
 */
async function recordTransaction(req) {
  const id = parseID(req.params.id);
  getAccount(id);
  const txn = decodeTxn(req, id);
  applyAutoFee(txn);
  return db.transaction(async () => {
    const row = db.insert('stock_transactions', { ...tradeRow(txn), realized_pl: 0, account_id: id });
    adjustCash(id, txn.currency, tradeCash(row));
    checkCovered(replayAccount(id).get(txn.symbol), row.id);
    return txnJSON(db.get('stock_transactions', row.id));
  });
}

function getTrade(id) {
  const t = db.get('stock_transactions', id);
  if (!t) throw new HttpError(404, 'transaction not found');
  if (t.account_id == null) throw badRequest('transaction is not a managed transaction');
  return t;
}

/** After a change to `symbols`: every SELL's P&L again, and the SELLs left without a BUY. */
function replayWarnings(accountID, symbols) {
  const replayed = replayAccount(accountID);
  return [...new Set(symbols)].flatMap((sym) => uncoveredWarnings(replayed.get(sym), sym));
}

/** Changes a trade: its old cash is taken back, then the new one's applied. */
async function updateTransaction(req) {
  const old = getTrade(parseID(req.params.id));
  const txn = decodeTxn(req, old.account_id);
  applyAutoFee(txn);
  return db.transaction(async () => {
    adjustCash(old.account_id, old.currency, -tradeCash(old));
    db.update('stock_transactions', old.id, tradeRow(txn));
    adjustCash(old.account_id, txn.currency, tradeCash(txn));
    return { status: 'updated', warnings: replayWarnings(old.account_id, [old.symbol, txn.symbol]) };
  });
}

async function deleteTransaction(req) {
  const t = getTrade(parseID(req.params.id));
  return db.transaction(async () => {
    adjustCash(t.account_id, t.currency, -tradeCash(t));
    db.remove('stock_transactions', t.id);
    return { status: 'deleted', warnings: replayWarnings(t.account_id, [t.symbol]) }; // later sells may have used this lot
  });
}

route('GET', '/api/managed/accounts', listAccounts);
route('POST', '/api/managed/accounts', createAccount);
route('PUT', '/api/managed/accounts/{id}', updateAccount);
route('DELETE', '/api/managed/accounts/{id}', deleteAccount);
route('GET', '/api/managed/accounts/{id}/summary', getSummary);
route('POST', '/api/managed/accounts/{id}/transactions', recordTransaction);
route('PUT', '/api/managed/transactions/{id}', updateTransaction);
route('DELETE', '/api/managed/transactions/{id}', deleteTransaction);
route('GET', '/api/managed/accounts/{id}/snapshots', listSnapshots);
route('DELETE', '/api/managed/snapshots/{id}', deleteSnapshot);
route('POST', '/api/managed/accounts/{id}/cash', recordCashMovement);
route('DELETE', '/api/managed/cash/{id}', deleteCashMovement);
