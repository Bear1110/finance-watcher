// FIFO replay, plus the transaction routes on top of it.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const db = await import('../js/server/db.js');
const { replaySymbol } = await import('../js/server/ledger.js');
const { handle } = await import('../js/server/router.js');
await import('../js/server/stocks.js');
await import('../js/server/twr.js');

beforeEach(() => db._reset());

let nextId = 1;
function insertTxns(symbol, ...rows) {
  return rows.map((r) => db.insert('stock_transactions', {
    id: nextId++, symbol, market: 'TW', currency: 'TWD',
    fee: 0, tax: 0, realized_pl: 0, pl_manual: 0, lots_consumed: 1, ...r,
  }).id);
}

const realizedPL = (id) => db.get('stock_transactions', id).realized_pl;
const holding = (symbol) => db.findBy('stock_holdings', 'symbol', symbol);

test('replay FIFO with fees', () => {
  const ids = insertTxns('A.TW',
    { action: 'BUY', shares: 10, price: 100, fee: 10, date: '2026-01-02' },
    { action: 'BUY', shares: 10, price: 120, date: '2026-01-03' },
    { action: 'SELL', shares: 15, price: 130, fee: 5, tax: 2, date: '2026-01-04' },
  );
  const res = replaySymbol('A.TW');
  // Lot 1 cost 101 (fee included): 10×29 + 5×10 − 5 − 2.
  assert.ok(Math.abs(realizedPL(ids[2]) - 333) < 1e-6);
  assert.equal(res.shares, 5);
  assert.ok(Math.abs(res.avgCost - 120) < 1e-9);
  const h = holding('A.TW');
  assert.equal(h.shares, 5);
  assert.ok(Math.abs(h.avg_cost - 120) < 1e-9);
});

test('replay: same-day BUYs fund SELLs', () => {
  // The SELL row is inserted first but the BUY on the same day must fund it.
  const ids = insertTxns('A.TW',
    { action: 'SELL', shares: 5, price: 110, date: '2026-01-02' },
    { action: 'BUY', shares: 5, price: 100, date: '2026-01-02' },
  );
  const res = replaySymbol('A.TW');
  assert.equal(res.uncovered.size, 0);
  assert.equal(realizedPL(ids[0]), 50);
});

test('replay: manual SELLs keep their P&L', () => {
  const ids = insertTxns('A.TW',
    { action: 'BUY', shares: 10, price: 100, date: '2026-01-02' },
    // Imported history: fixed P&L, never touched holdings.
    { action: 'SELL', shares: 100, price: 50, date: '2026-01-03', realized_pl: 777, pl_manual: 1, lots_consumed: 0 },
    // Fixed P&L but still reduces holdings.
    { action: 'SELL', shares: 4, price: 200, date: '2026-01-04', realized_pl: 123, pl_manual: 1, lots_consumed: 1 },
  );
  replaySymbol('A.TW');
  assert.equal(realizedPL(ids[1]), 777);
  assert.equal(realizedPL(ids[2]), 123);
  assert.equal(holding('A.TW').shares, 6);
});

test('replay reports oversell', () => {
  const ids = insertTxns('A.TW',
    { action: 'BUY', shares: 3, price: 100, date: '2026-01-02' },
    { action: 'SELL', shares: 5, price: 100, date: '2026-01-03' },
  );
  const res = replaySymbol('A.TW');
  assert.equal(res.uncovered.get(ids[1]), 2);
});

// --- routes

const call = (method, url, b) => handle(url, { method, body: b === undefined ? undefined : JSON.stringify(b) });

test('POST /api/transactions rejects oversell and rolls back', async () => {
  await call('POST', '/api/transactions', { symbol: '2330.tw', action: 'BUY', shares: 3, price: 100, date: '2026-01-02' });
  await assert.rejects(
    call('POST', '/api/transactions', { symbol: '2330.TW', action: 'SELL', shares: 5, price: 100, date: '2026-01-03' }),
    (e) => e.status === 400 && /缺少 2 股/.test(e.message));
  assert.equal(db.all('stock_transactions').length, 1);
  assert.equal(holding('2330.TW').shares, 3);
});

test('POST /api/transactions computes realized P&L and auto fee', async () => {
  await call('POST', '/api/transactions', { symbol: '2330.TW', action: 'BUY', shares: 1000, price: 100, date: '2026-01-02', auto_fee: true });
  const sell = await call('POST', '/api/transactions', { symbol: '2330.TW', action: 'SELL', shares: 1000, price: 110, date: '2026-01-03', auto_fee: true });
  // fee 142 each side, tax 330: 10000 - 142 - 142 - 330
  assert.equal(sell.fee, 156);
  assert.equal(sell.tax, 330);
  assert.equal(sell.realized_pl, 110000 - 100142 - 156 - 330);
  assert.equal(sell.market, 'TW');
  assert.equal(sell.currency, 'TWD');
});

test('PUT/DELETE /api/transactions replay and warn', async () => {
  const buy = await call('POST', '/api/transactions', { symbol: 'NVDA', action: 'BUY', shares: 10, price: 100, date: '2026-01-02' });
  await call('POST', '/api/transactions', { symbol: 'NVDA', action: 'SELL', shares: 4, price: 150, date: '2026-01-03' });
  const upd = await call('PUT', `/api/transactions/${buy.id}`, { symbol: 'NVDA', action: 'BUY', shares: 10, price: 50, date: '2026-01-02' });
  assert.equal(upd.warnings, null);
  const sell = db.where('stock_transactions', (t) => t.action === 'SELL')[0];
  assert.equal(sell.realized_pl, 400);
  const del = await call('DELETE', `/api/transactions/${buy.id}`);
  // No BUY left: nothing to warn about (pure imported SELLs are expected), and the holding is gone
  assert.equal(del.warnings, null);
  assert.equal(holding('NVDA'), null);
});

test('POST /api/transactions/delete removes the chosen trades and rebuilds each stock', async () => {
  const a1 = await call('POST', '/api/transactions', { symbol: '2330.TW', action: 'BUY', shares: 10, price: 100, date: '2026-01-02' });
  await call('POST', '/api/transactions', { symbol: '2330.TW', action: 'BUY', shares: 5, price: 120, date: '2026-01-03' });
  const b = await call('POST', '/api/transactions', { symbol: 'NVDA', action: 'BUY', shares: 3, price: 100, date: '2026-01-02' });
  const r = await call('POST', '/api/transactions/delete', { ids: [a1.id, b.id, 999] });
  assert.equal(r.deleted, 2);
  assert.equal(holding('2330.TW').shares, 5);
  assert.equal(holding('NVDA'), null);
  await assert.rejects(call('POST', '/api/transactions/delete', { ids: [] }), (e) => e.status === 400);
});

test('GET /api/transactions/summary groups sells by symbol', async () => {
  insertTxns('A.TW',
    { action: 'SELL', shares: 10, price: 110, realized_pl: 100, date: '2025-05-01' },
    { action: 'SELL', shares: 10, price: 90, realized_pl: -100, date: '2026-05-01' },
  );
  const all = await call('GET', '/api/transactions/summary');
  assert.deepEqual(all.years, ['2026', '2025']);
  assert.equal(all.by_stock[0].total_trades, 2);
  assert.equal(all.markets.ALL.win_rate, 50);
  assert.equal(all.markets.ALL.trades, 2);
  assert.equal(all.markets.TW.profit_factor, 1);
  assert.equal(all.markets.US.trades, 0);
  const y = await call('GET', '/api/transactions/summary?year=2025');
  assert.equal(y.markets.ALL.trades, 1);
  assert.equal(y.markets.ALL.best.pct, 10);
});

test('realized summary: markets add up in TWD, every year is listed, biggest gain first', async () => {
  db._reset({
    settings: [{ id: 1, key: 'usd_twd_rate', value: '30' }],
    stock_transactions: [
      { id: 1, symbol: 'A.TW', market: 'TW', currency: 'TWD', action: 'SELL', shares: 10, price: 90, fee: 0, tax: 0, realized_pl: -100, date: '2025-05-01' },
      { id: 2, symbol: 'B', market: 'US', currency: 'USD', action: 'SELL', shares: 1, price: 50, fee: 0, tax: 0, realized_pl: 10, date: '2026-05-01' },
      { id: 3, symbol: 'M', market: 'US', currency: 'USD', action: 'SELL', shares: 1, price: 50, fee: 0, tax: 0, realized_pl: 40, date: '2026-05-01', account_id: 7 }, // managed account: not mine
    ],
    dividends: [{ id: 1, symbol: 'C.TW', market: 'TW', currency: 'TWD', amount: 500, date: '2024-07-01' }],
  });
  const all = await call('GET', '/api/transactions/summary');
  assert.deepEqual(all.by_stock.map((s) => [s.symbol, s.realized_pl_twd]), [['B', 300], ['A.TW', -100]]);
  const { ALL, TW, US } = all.markets;
  assert.deepEqual([ALL.realized, ALL.dividends, ALL.total], [200, 500, 700]);
  assert.deepEqual([TW.total, US.total], [400, 300]);
  assert.equal(ALL.return_pct, 9.09); // 200 ÷ (1000 + 40 × 30)
  assert.deepEqual(all.years, ['2026', '2025', '2024']); // 2024 had dividends only
  const y = await call('GET', '/api/transactions/summary?year=2024');
  assert.deepEqual([y.markets.ALL.trades, y.markets.ALL.return_pct, y.markets.ALL.total, y.by_stock.length], [0, null, 500, 0]);
  assert.deepEqual(y.markets.ALL.years, ALL.years); // the year list doesn't depend on the year picked
});

test('POST /api/stocks imports a holding as a transfer BUY', async () => {
  const r = await call('POST', '/api/stocks', { symbol: '0050.TW', shares: 100, avg_cost: 150, date: '2025-01-01', note: '匯入' });
  assert.equal(r.shares, 100);
  const h = holding('0050.TW');
  assert.equal(h.note, '匯入');
  assert.equal(db.get('stock_transactions', r.id).is_transfer, 1);
});

// --- history SELLs become ordinary once BUYs cover them

const isHistory = (id) => db.get('stock_transactions', id).lots_consumed === 0;

test('history SELL covered by later-recorded 配股 is promoted (2892 case)', () => {
  const ids = insertTxns('B.TW',
    { action: 'BUY', shares: 4000, price: 26.4, fee: 150, date: '2023-09-06' },
    { action: 'SELL', shares: 4000, price: 29.6, fee: 168, tax: 355, date: '2026-05-11' },
    // 零股賣出：當初沒有配股紀錄，存成歷史損益
    { action: 'SELL', shares: 223, price: 31.6, fee: 10, tax: 21, date: '2026-06-16', realized_pl: 7015, pl_manual: 1, lots_consumed: 0 },
    // 之後才補的配股
    { action: 'BUY', shares: 120, price: 0, date: '2024-08-08' },
    { action: 'BUY', shares: 103, price: 0, date: '2025-08-07' },
  );
  replaySymbol('B.TW');
  assert.equal(isHistory(ids[2]), false);
  assert.equal(holding('B.TW').shares, 0);
  assert.equal(realizedPL(ids[2]), 7015); // 對帳單的損益保留
});

test('history SELL stays when promoting would leave a later SELL uncovered', () => {
  const ids = insertTxns('C.TW',
    { action: 'BUY', shares: 100, price: 10, date: '2020-01-02' },
    { action: 'SELL', shares: 100, price: 12, date: '2021-01-02', realized_pl: 200, pl_manual: 1, lots_consumed: 0 },
    { action: 'SELL', shares: 100, price: 15, date: '2022-01-02' },
  );
  replaySymbol('C.TW');
  assert.equal(isHistory(ids[1]), true);
  assert.equal(realizedPL(ids[1]), 200);
  assert.equal(holding('C.TW').shares, 0);
});

test('history SELL stays when a 匯入持倉 dated before it exists', () => {
  const ids = insertTxns('D.TW',
    { action: 'BUY', shares: 100, price: 10, date: '2020-01-02', is_transfer: 1 },
    { action: 'SELL', shares: 50, price: 12, date: '2025-01-02', realized_pl: 100, pl_manual: 1, lots_consumed: 0 },
  );
  replaySymbol('D.TW');
  assert.equal(isHistory(ids[1]), true);
  assert.equal(holding('D.TW').shares, 100);
});

test('only the history SELLs the BUYs can cover are promoted', () => {
  const ids = insertTxns('E.TW',
    { action: 'BUY', shares: 50, price: 0, date: '2024-01-02' },
    { action: 'SELL', shares: 50, price: 12, date: '2025-01-02', realized_pl: 600, pl_manual: 1, lots_consumed: 0 },
    { action: 'SELL', shares: 70, price: 12, date: '2025-06-02', realized_pl: 300, pl_manual: 1, lots_consumed: 0 },
  );
  replaySymbol('E.TW');
  assert.equal(isHistory(ids[1]), false);
  assert.equal(isHistory(ids[2]), true);
  assert.equal(holding('E.TW').shares, 0);
});

test('stock activity: latest trades, last real purchase, realized P&L and dividends', async () => {
  insertTxns('A.TW',
    { action: 'BUY', shares: 100, price: 50, date: '2025-01-02', is_transfer: 1 }, // 匯入持倉
    { action: 'BUY', shares: 10, price: 60, date: '2026-03-01' },
    { action: 'SELL', shares: 20, price: 70, date: '2026-04-01' },
    { action: 'BUY', shares: 3, price: 0, date: '2026-07-15' }, // 配股
  );
  insertTxns('B.TW', { action: 'BUY', shares: 1, price: 10, date: '2026-08-01' });
  db.insert('stock_transactions', { symbol: 'A.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 5, price: 65, fee: 0, tax: 0, realized_pl: 0, date: '2026-09-01', account_id: 9 }); // 代管帳戶
  db.insert('dividends', { symbol: 'A.TW', currency: 'TWD', amount: 120, date: '2026-07-20' });
  db.insert('dividends', { symbol: 'A.TW', currency: 'USD', amount: 5, date: '2026-08-20' }); // other currency: not added in
  replaySymbol('A.TW');

  const a = await handle('/api/stocks/A.TW/activity', { method: 'GET' });
  assert.equal(a.count, 4);
  assert.deepEqual(a.transactions.map((t) => t.date), ['2026-07-15', '2026-04-01', '2026-03-01', '2025-01-02']);
  assert.equal(a.transactions[0].bonus, true);
  assert.equal(a.transactions[3].transfer, true);
  assert.equal(a.last_buy.date, '2026-03-01'); // not 配股, not 匯入持倉, not the managed account
  assert.equal(a.last_sell.date, '2026-04-01');
  assert.equal(a.realized_pl, 20 * 70 - 20 * 50);
  assert.deepEqual(a.dividends, { count: 1, total: 120, last_date: '2026-07-20' });
  assert.equal(a.first_date, '2025-01-02');
  assert.equal(a.currency, 'TWD');
});

test('stock history: a trade sits on the bar of its day, or the last one before a day off', async () => {
  const bars = ['2026-03-05', '2026-03-06', '2026-03-09'];
  for (const [i, date] of bars.entries()) db.insert('price_history', { symbol: 'A.TW', date, close: 60 + i, adj_close: 60 + i });
  insertTxns('A.TW',
    { action: 'BUY', shares: 10, price: 60, date: '2026-03-01' }, // before the first bar
    { action: 'BUY', shares: 10, price: 62, date: '2026-03-07' }, // Saturday
    { action: 'SELL', shares: 5, price: 63, date: '2026-03-09' },
  );
  insertTxns('B.TW', { action: 'BUY', shares: 1, price: 10, date: '2026-03-06' });
  db.insert('stock_transactions', { symbol: 'A.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 5, price: 65, fee: 0, tax: 0, realized_pl: 0, date: '2026-03-06', account_id: 9 }); // 代管帳戶
  replaySymbol('A.TW');
  const h = await handle('/api/stocks/A.TW/history', { method: 'GET' }); // no proxy in tests: the cached closes
  assert.deepEqual(h.dates, bars);
  assert.deepEqual(h.closes, [60, 61, 62]);
  assert.deepEqual(h.trades.map((t) => [t.action, t.bar]), [['BUY', 0], ['BUY', 1], ['SELL', 2]]);
  assert.equal(h.avg_cost, holding('A.TW').avg_cost);
  assert.deepEqual((await handle('/api/stocks/C.TW/history', { method: 'GET' })).dates, []);
});

test('holdings without a quote are priced at the last cached close, else the average cost — never 0', async () => {
  db.insert('stock_holdings', { symbol: 'A.TW', market: 'TW', currency: 'TWD', shares: 10, avg_cost: 50 });
  db.insert('stock_holdings', { symbol: 'B.TW', market: 'TW', currency: 'TWD', shares: 2, avg_cost: 30 });
  db.insert('price_history', { symbol: 'A.TW', date: '2026-12-01', close: 70, adj_close: 70 });
  db.insert('price_history', { symbol: 'A.TW', date: '2026-12-20', close: 80, adj_close: 80 }); // the latest wins
  const r = await handle('/api/stocks', { method: 'GET' }); // no proxy in tests: no quotes come back
  const by = Object.fromEntries(r.holdings.map((h) => [h.symbol, h]));
  assert.equal(by['A.TW'].market_value, 800);
  assert.deepEqual(by['A.TW'].price_estimate, { price: 80, basis: 'close', date: '2026-12-20' });
  assert.equal(by['B.TW'].market_value, 60);
  assert.equal(by['B.TW'].price_estimate.basis, 'cost');
  assert.equal(r.total_value_twd, 860);
  assert.deepEqual(r.missing_quotes.map((m) => m.symbol).sort(), ['A.TW', 'B.TW']);
});

test('holdings carry their own dividends: return with dividends, yield on value and on cost', async () => {
  db.insert('stock_holdings', { symbol: 'A.TW', market: 'TW', currency: 'TWD', shares: 10, avg_cost: 50 });
  db.insert('stock_holdings', { symbol: 'B.TW', market: 'TW', currency: 'TWD', shares: 2, avg_cost: 30 });
  db.insert('price_history', { symbol: 'A.TW', date: '2026-12-20', close: 80, adj_close: 80 });
  db.insert('dividends', { symbol: 'A.TW', market: 'TW', currency: 'TWD', amount: 40, date: db.today() });
  db.insert('dividends', { symbol: 'A.TW', market: 'TW', currency: 'TWD', amount: 60, date: '2020-01-02' }); // received, but not in the last 12 months
  db.insert('dividends', { symbol: 'A.TW', market: 'TW', currency: 'USD', amount: 999, date: db.today() }); // another currency: not added in
  const { holdings, total, markets } = await handle('/api/stocks', { method: 'GET' });
  assert.deepEqual(total, markets[0]); // one market held: its own totals
  assert.deepEqual([total.count, total.cost, total.div], [2, 560, 100]);
  const [a, b] = ['A.TW', 'B.TW'].map((s) => holdings.find((h) => h.symbol === s));
  assert.equal(a.cost, 500);
  assert.equal(a.div_total, 100);
  assert.ok(Math.abs(a.div_return_percent - (a.unrealized_pl + 100) / 500 * 100) < 1e-9);
  assert.equal(a.yield_price, 5);
  assert.equal(a.yield_cost, 8);
  assert.deepEqual([b.div_total, b.yield_price, b.yield_cost], [0, 0, 0]);
});

test('quote status per market: a fresh market does not hide a stale or missing one', async () => {
  const { quoteStatus } = await import('../js/server/stocks.js');
await import('../js/server/twr.js');
  const holdings = [{ symbol: 'A.TW', market: 'TW' }, { symbol: 'B.TW', market: 'TW' }, { symbol: 'C', market: 'US' }];
  const quotes = { 'A.TW': { fetched_at: '2026-12-24T05:30:00Z' }, C: { fetched_at: '2026-12-24T06:00:00Z', price_at: '2026-12-24T05:59:00Z' } };
  assert.deepEqual(quoteStatus(holdings, quotes), [
    { market: 'TW', held: 2, priced: 1, complete: false, oldest: '2026-12-24T05:30:00Z', source: 'Yahoo' },
    { market: 'US', held: 1, priced: 1, complete: true, oldest: '2026-12-24T05:59:00Z', source: 'Tiingo' },
  ]);
  assert.deepEqual(quoteStatus(holdings, {}).map((q) => q.priced), [0, 0]); // nothing came back: both say so
  assert.deepEqual(quoteStatus([], {}), []); // no holdings: no quote chips
});

test('選取刪除 then 復原 trades: rows back with their ids and the holding replayed', async () => {
  insertTxns('A.TW', { action: 'BUY', shares: 100, price: 50, date: '2026-01-02' }, { action: 'SELL', shares: 40, price: 60, date: '2026-02-02' });
  replaySymbol('A.TW');
  const sell = db.where('stock_transactions', (t) => t.action === 'SELL')[0];
  const plBefore = sell.realized_pl;
  const del = await handle('/api/transactions/delete', { method: 'POST', body: JSON.stringify({ ids: [sell.id] }) });
  assert.equal(db.findBy('stock_holdings', 'symbol', 'A.TW').shares, 100);
  const r = await handle('/api/transactions/restore', { method: 'POST', body: JSON.stringify({ rows: del.rows }) });
  assert.equal(r.restored, 1);
  assert.equal(db.findBy('stock_holdings', 'symbol', 'A.TW').shares, 60);
  assert.equal(db.get('stock_transactions', sell.id).realized_pl, plBefore);
  assert.equal((await handle('/api/transactions/restore', { method: 'POST', body: JSON.stringify({ rows: del.rows }) })).restored, 0);
});

test('補登: a bare Taiwan code is 台股, never a US stock; amounts and year totals', async () => {
  db._reset({});
  const buy = await call('POST', '/api/transactions', { symbol: '2330', action: 'BUY', shares: 1000, price: 500, fee: 20, tax: 0, date: '2025-03-01' });
  assert.deepEqual([buy.symbol, buy.market, buy.currency, buy.amount], ['2330.TW', 'TW', 'TWD', 500020]);
  await call('POST', '/api/transactions', { symbol: '5347.TWO', action: 'BUY', shares: 10, price: 100, date: '2025-03-01' });
  assert.equal((await call('POST', '/api/transactions', { symbol: '5347', action: 'BUY', shares: 10, price: 100, date: '2025-04-01' })).symbol, '5347.TWO');
  assert.equal((await call('POST', '/api/transactions', { symbol: 'aapl', action: 'BUY', shares: 2, price: 100, fee: 1, date: '2026-01-02' })).currency, 'USD');
  const sell = await call('POST', '/api/transactions', { symbol: '2330', action: 'SELL', shares: 1000, price: 600, fee: 30, tax: 1800, date: '2026-02-01' });
  assert.equal(sell.amount, 598170);
  assert.ok(Math.abs(sell.return_pct - 98150 / 500020 * 100) < 1e-6);
  await call('POST', '/api/stocks', { symbol: '0050.TW', shares: 100, avg_cost: 150, date: '2026-01-01' }); // 匯入持倉: not money spent that day
  const { txnYears } = await import('../js/server/stocks.js');
await import('../js/server/twr.js');
  const years = txnYears(await call('GET', '/api/transactions'));
  assert.deepEqual(years.map((y) => [y.year, y.count, y.money]), [
    ['2026', 3, [{ currency: 'TWD', bought: 0, sold: 598170 }, { currency: 'USD', bought: 201, sold: 0 }]],
    ['2025', 3, [{ currency: 'TWD', bought: 502020, sold: 0 }]],
  ]);
});

test('trades kept under a bare code from before can still be sold and edited there', async () => {
  db._reset({});
  db.insert('stock_transactions', { symbol: '2330', market: 'US', currency: 'USD', action: 'BUY', shares: 10, price: 500, fee: 0, tax: 0, date: '2025-01-02', realized_pl: 0, note: '' });
  const sell = await call('POST', '/api/transactions', { symbol: '2330', market: 'US', action: 'SELL', shares: 5, price: 600, date: '2025-02-01' });
  assert.deepEqual([sell.symbol, sell.realized_pl], ['2330', 500]);
});
