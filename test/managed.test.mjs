// Managed account (代管帳戶) math: FIFO holdings, realized P&L, cash adjustments.
// Quotes are fixed and offline: fetch is stubbed to answer like the Yahoo proxy
// (used when config.js has DEFAULT_YAHOO_PROXY), and the GOOGLEFINANCE-style
// fallback hook answers the same prices when no proxy is configured.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// db.js reads window.localStorage; give it an in-memory one.
const mem = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  },
};

const db = await import('../js/server/db.js');
const market = await import('../js/server/market.js');
const { handle } = await import('../js/server/router.js');
const { computeHoldings } = await import('../js/server/managed.js');
const { cashByDay } = await import('../js/server/managed_history.js');
await import('../js/server/expenses.js');
await import('../js/server/settings.js');

const PRICES = { NVDA: 150, '2330.TW': 1000, 'USDTWD=X': 30 };
market.setQuoteFallback(async (symbols) => {
  const out = {};
  for (const s of symbols) if (PRICES[s]) out[s] = { price: PRICES[s], prevClose: PRICES[s] };
  return out;
});
globalThis.fetch = async (url) => {
  const m = String(url).match(/\/v8\/finance\/chart\/([^?]+)/);
  const sym = m && decodeURIComponent(m[1]);
  if (!PRICES[sym]) return new Response('not found', { status: 404 });
  const meta = { regularMarketPrice: PRICES[sym], chartPreviousClose: PRICES[sym], currency: '', shortName: sym };
  return Response.json({ chart: { result: [{ meta }], error: null } });
};

const post = (url, body) => handle(url, { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  mem.clear();
  market.invalidateCache();
  market.invalidateForexCache();
  db._reset({
    settings: [{ id: 1, key: 'usd_twd_rate', value: '30' }],
    managed_accounts: [{ id: 1, name: '弟弟', cash_twd: 100000, cash_usd: 10000, note: '' }],
  });
});

test('BUY/SELL adjust cash and SELL realizes FIFO P&L', async () => {
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 100, fee: 1, date: '2026-01-01' });
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 120, fee: 1, date: '2026-02-01' });
  // Same FIFO rule as the main ledger: a lot's cost includes its buy fee (100.1, 120.1).
  // Sells 15: 1950 - 2 - (10 × 100.1 + 5 × 120.1) = 346.5
  const sell = await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'SELL', shares: 15, price: 130, fee: 2, date: '2026-03-01' });
  assert.equal(sell.realized_pl, 346.5);
  assert.equal(sell.account_id, 1);

  const acc = db.get('managed_accounts', 1);
  assert.equal(acc.cash_usd, 10000 - 1001 - 1201 + (1950 - 2));

  // Second SELL starts after the lots the first one used: 5 left @120.1
  const sell2 = await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'SELL', shares: 5, price: 110, fee: 0, date: '2026-04-01' });
  assert.equal(sell2.realized_pl, -50.5);
});

test('deleting a BUY re-prices the later SELLs that used its lot', async () => {
  const b1 = await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 100, date: '2026-01-01' });
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 120, date: '2026-02-01' });
  const sell = await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'SELL', shares: 5, price: 130, date: '2026-03-01' });
  assert.equal(sell.realized_pl, 150); // from the 100 lot
  await handle(`/api/managed/transactions/${b1.id}`, { method: 'DELETE' });
  assert.equal(db.get('stock_transactions', sell.id).realized_pl, 50); // now from the 120 lot
});

test('holdings keep the cost of the unsold lots and price them in TWD', async () => {
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 100, date: '2026-01-01' });
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 10, price: 120, date: '2026-02-01' });
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'SELL', shares: 15, price: 130, date: '2026-03-01' });
  await post('/api/managed/accounts/1/transactions', { symbol: '2330.TW', market: 'TW', action: 'BUY', shares: 100, price: 900, date: '2026-01-05' });

  const hs = await computeHoldings(1);
  const nvda = hs.find((h) => h.symbol === 'NVDA');
  assert.equal(nvda.shares, 5);
  assert.equal(nvda.avg_cost, 120);
  assert.equal(nvda.market_value_twd, 5 * 150 * 30);
  assert.equal(nvda.cost_twd, 5 * 120 * 30);
  assert.equal(nvda.pl_percent, 25);

  const s = await handle('/api/managed/accounts/1/summary');
  assert.equal(s.stock_value_twd, 22500 + 100000);
  assert.equal(s.realized_pl_twd, ((130 - 100) * 10 + (130 - 120) * 5) * 30);
  assert.equal(s.cash_total_twd, s.account.cash_twd + s.account.cash_usd * 30);
  assert.equal(s.total_value_twd, s.cash_total_twd + s.stock_value_twd);
  assert.equal(s.transactions.length, 4);
  assert.equal(s.transactions[0].date, '2026-03-01');
});

test('deleting a trade or cash movement reverses its cash impact', async () => {
  const buy = await post('/api/managed/accounts/1/transactions', { symbol: '2330.TW', market: 'TW', action: 'BUY', shares: 10, price: 1000, fee: 20, date: '2026-01-01' });
  assert.equal(db.get('managed_accounts', 1).cash_twd, 100000 - 10020);
  await handle(`/api/managed/transactions/${buy.id}`, { method: 'DELETE' });
  assert.equal(db.get('managed_accounts', 1).cash_twd, 100000);

  const mv = await post('/api/managed/accounts/1/cash', { type: 'withdraw', currency: 'USD', amount: 500 });
  assert.equal(db.get('managed_accounts', 1).cash_usd, 9500);
  await handle(`/api/managed/cash/${mv.id}`, { method: 'DELETE' });
  assert.equal(db.get('managed_accounts', 1).cash_usd, 10000);
});

test('delete account refuses with trades unless forced', async () => {
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', action: 'BUY', shares: 1, price: 1 });
  await assert.rejects(handle('/api/managed/accounts/1', { method: 'DELETE' }), (e) => e.status === 409);
  await handle('/api/managed/accounts/1?force=1', { method: 'DELETE' });
  assert.equal(db.all('managed_accounts').length, 0);
  assert.equal(db.all('stock_transactions').length, 0);
});

test('snapshots taken by hand before are still listed, with what was held', async () => {
  db.insert('managed_snapshots', { account_id: 1, date: '2026-05-01', total_value_twd: 9000, detail_json: JSON.stringify([{ symbol: 'NVDA', shares: 2, pl_twd: 1 }]) });
  db.insert('managed_snapshots', { account_id: 1, date: '2026-06-01', total_value_twd: 9500, detail_json: 'broken' });
  const list = await handle('/api/managed/accounts/1/snapshots');
  assert.deepEqual(list.map((s) => [s.date, s.total_value_twd, s.holdings]), [['2026-06-01', 9500, []], ['2026-05-01', 9000, [{ symbol: 'NVDA', shares: 2 }]]]);
});

test('trades follow the same rules as your own: 台股 code, estimated fee and tax, no selling more than held', async () => {
  const buy = await post('/api/managed/accounts/1/transactions', { symbol: '00679b', action: 'BUY', shares: 1000, price: 30, auto_fee: true, date: '2026-01-02' });
  assert.equal(buy.symbol, '00679B.TW');
  assert.equal(buy.currency, 'TWD');
  assert.ok(buy.fee > 0);
  assert.equal(db.get('managed_accounts', 1).cash_twd, 100000 - 30000 - buy.fee);
  const cash = db.get('managed_accounts', 1).cash_twd;
  const sell = await post('/api/managed/accounts/1/transactions', { symbol: '00679B', action: 'SELL', shares: 400, price: 31, fee: 10, tax: 12, date: '2026-01-05' });
  assert.equal(db.get('managed_accounts', 1).cash_twd, cash + 12400 - 22);
  await assert.rejects(post('/api/managed/accounts/1/transactions', { symbol: '00679B', action: 'SELL', shares: 601, price: 31, date: '2026-01-06' }), (e) => e.status === 400);
  assert.equal(db.get('managed_accounts', 1).cash_twd, cash + 12400 - 22); // the refused one moved nothing
  assert.equal(db.all('stock_transactions').length, 2);

  // Editing takes the old cash back, applies the new; deleting the buy warns about the sell
  await handle(`/api/managed/transactions/${sell.id}`, { method: 'PUT', body: JSON.stringify({ symbol: '00679B', action: 'SELL', shares: 500, price: 32, fee: 0, tax: 0, date: '2026-01-05' }) });
  assert.equal(db.get('managed_accounts', 1).cash_twd, cash + 16000);
  assert.equal((await computeHoldings(1))[0].shares, 500);
  db.insert('stock_transactions', { symbol: 'NVDA', action: 'BUY', shares: 1, price: 1, date: '2026-01-01' });
  await assert.rejects(handle(`/api/managed/transactions/${db.all('stock_transactions').at(-1).id}`, { method: 'PUT', body: JSON.stringify({ symbol: 'NVDA', action: 'BUY', shares: 2, price: 1 }) }), (e) => e.status === 400); // your own trade
});

test('a 台股 kept under its bare code from before is still sold in NT$; blank names and half-typed dates are refused', async () => {
  db.insert('stock_transactions', { symbol: '00679B', market: 'TW', currency: 'TWD', action: 'BUY', shares: 100, price: 30, date: '2026-01-02', account_id: 1 });
  const sell = await post('/api/managed/accounts/1/transactions', { symbol: '00679B', action: 'SELL', shares: 50, price: 31, date: '2026-01-05' });
  assert.deepEqual([sell.symbol, sell.market, sell.currency], ['00679B', 'TW', 'TWD']);
  assert.equal(db.get('managed_accounts', 1).cash_twd, 100000 + 1550);
  await assert.rejects(post('/api/managed/accounts', { name: '  ' }), (e) => e.status === 400);
  await assert.rejects(post('/api/managed/accounts/1/cash', { type: 'deposit', currency: 'TWD', amount: 5, date: '0202-03-04' }), (e) => e.status === 400);
});

test('without a quote a holding is worth its last close or cost, not 0', async () => {
  await post('/api/managed/accounts/1/transactions', { symbol: 'ZZZ', market: 'US', action: 'BUY', shares: 2, price: 50, date: '2026-01-01' });
  const s = await handle('/api/managed/accounts/1/summary');
  assert.equal(s.stock_value_twd, 2 * 50 * 30);
  assert.deepEqual(s.missing_quotes.map((m) => [m.symbol, m.basis]), [['ZZZ', 'cost']]);
});

test('cash per day is worked back from the balance now', () => {
  const days = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'];
  const flows = [{ date: '2026-01-02', currency: 'TWD', amount: 500 }, { date: '2026-01-04', currency: 'TWD', amount: -200 }, { date: '2026-01-04', currency: 'USD', amount: 10 }];
  assert.deepEqual(cashByDay(days, { cash_twd: 1300, cash_usd: 10 }, flows).map((c) => [c.cash_twd, c.cash_usd]), [[1000, 0], [1500, 0], [1500, 0], [1300, 10]]);
});

test('value history: from the first record to today, ending at the total on the page', async () => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return db.today(d); };
  db.update('managed_accounts', 1, { created_at: '' });
  await post('/api/managed/accounts/1/cash', { type: 'deposit', currency: 'TWD', amount: 5000, date: day(20) });
  await post('/api/managed/accounts/1/transactions', { symbol: 'NVDA', market: 'US', action: 'BUY', shares: 2, price: 100, date: day(10) });
  const h = await handle('/api/managed/accounts/1/history');
  const s = await handle('/api/managed/accounts/1/summary');
  assert.equal(h.dates.length, 21);
  assert.equal(h.dates[0], day(20));
  assert.equal(h.stock[5], 0);
  assert.equal(h.stock[12], 2 * 100 * 30); // no daily closes here: the trade price
  assert.deepEqual(h.missing, ['NVDA']);
  assert.equal(h.total[0], 105000 + 10000 * 30); // the 200 USD spent later is still there
  assert.equal(h.total.at(-1), Math.round(s.total_value_twd));
  assert.equal(h.stock.at(-1), 2 * 150 * 30);
});

test('expense stats: actuals per month with USD converted', async () => {
  await post('/api/expenses', { type: 'income', amount: 100, currency: 'USD', category: '薪資', date: '2026-03-05' });
  await post('/api/expenses', { type: 'expense', amount: 500, category: '飲食', date: '2026-03-06' });
  const m = (await handle('/api/expenses/stats?year=2026')).months[2];
  assert.equal(m.income, 3000);
  assert.equal(m.expense, 500);
  await assert.rejects(post('/api/expenses', { amount: 0, date: '2026-01-01' }), (e) => e.status === 400);
});

test('settings are saved and included in the backup', async () => {
  await handle('/api/settings', { method: 'PUT', body: JSON.stringify({ usd_twd_rate: 31.5 }) });
  assert.equal((await handle('/api/settings')).usd_twd_rate, '31.5');
  const { buildBackup } = await import('../js/server/backup.js');
  const bk = buildBackup();
  assert.equal(bk.format, 'finance-watcher-backup');
  assert.ok(bk.tables.settings.some((r) => r.key === 'usd_twd_rate' && r.value === '31.5'));
});

test('an account is as old as the local date it was made, not the UTC one', () => {
  const at = new Date(2026, 4, 2, 0, 30); // half past midnight here
  assert.equal(db.dateOfSQL(at.toISOString().slice(0, 19).replace('T', ' ')), '2026-05-02');
  assert.equal(db.dateOfSQL(''), '');
});
