import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/server/db.js';
import { estimateDividend, dividendAlreadyRecorded, dividendSuggestions, stockDividendRecorded, isStockDividend, forecastDividends } from '../js/server/dividends.js';
import { handle } from '../js/server/router.js';
import { normalizeTxn } from '../js/server/ledger.js';
import { MarketUnavailableError } from '../js/server/market.js';

test('estimateDividend: US withholding, TW NHI premium threshold, rounding', () => {
  const us = { symbol: 'VOO', market: 'US', currency: 'USD' };
  const tw = { symbol: '2330.TW', market: 'TW', currency: 'TWD' };
  const etf = { ...tw, symbol: '00881.TW' };
  assert.deepEqual(estimateDividend(us, 100, 0.3), { gross: 100, amount: 70, withheld: 30, unsure: false });
  assert.deepEqual(estimateDividend(tw, 19999.6, 0.3), { gross: 20000, amount: 20000, withheld: 0, unsure: false });
  assert.deepEqual(estimateDividend(tw, 30000, 0.3), { gross: 30000, amount: 29367, withheld: 633, unsure: false });
  assert.deepEqual(estimateDividend(us, 12.345, 0.3), { gross: 12.35, amount: 8.64, withheld: 3.7, unsure: false });
  // an ETF: only its 股利所得 / 利息所得, each on its own threshold; nothing (unsure) until they are looked up
  assert.deepEqual(estimateDividend(etf, 500000, 0.3), { gross: 500000, amount: 500000, withheld: 0, unsure: true });
  assert.equal(estimateDividend(etf, 15000, 0.3).unsure, false);
  assert.deepEqual(estimateDividend(etf, 500000, 0.3, { dividend_pct: 5, interest_pct: 3 }), { gross: 500000, amount: 499473, withheld: 528, unsure: false }); // 25,000 counts, 15,000 doesn't
  assert.equal(estimateDividend(etf, 500000, 0.3, { dividend_pct: 3, interest_pct: 0 }).withheld, 0);
});

test('dividendAlreadyRecorded: ex_date match (±3 days) or manual payout within -3..60 days', () => {
  const ex = [{ symbol: 'A', ex_date: '', date: '2026-03-01' }, { symbol: 'B', ex_date: '2026-01-10', date: '2026-02-01' }];
  assert.equal(dividendAlreadyRecorded(ex, 'A', '2026-01-15'), true);
  assert.equal(dividendAlreadyRecorded(ex, 'A', '2025-12-01'), false);
  assert.equal(dividendAlreadyRecorded(ex, 'B', '2026-01-10'), true);
  assert.equal(dividendAlreadyRecorded(ex, 'B', '2026-01-14'), false);
});

test('dividendSuggestions: shares held before ex-date, dedupe, settings rate', async () => {
  db._reset({
    stock_transactions: [
      { id: 1, symbol: 'NVDA', market: 'US', currency: 'USD', action: 'BUY', shares: 10, price: 1, date: '2026-01-01' },
      { id: 2, symbol: 'NVDA', market: 'US', currency: 'USD', action: 'SELL', shares: 4, price: 1, date: '2026-03-01' },
      { id: 3, symbol: '2330.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 10000, price: 1, date: '2026-01-01' },
      // managed account trades do not count
      { id: 4, symbol: 'NVDA', market: 'US', currency: 'USD', action: 'BUY', shares: 99, price: 1, date: '2026-01-01', account_id: 7 },
    ],
    dividends: [{ id: 1, symbol: '2330.TW', amount: 1, date: '2026-04-10', ex_date: '2026-04-01' }],
    settings: [{ id: 1, key: 'us_div_withholding', value: '0.1' }],
  });
  const evs = {
    NVDA: { cash: [{ ex_date: '2026-02-01', per_share: 1 }, { ex_date: '2026-03-02', per_share: 1 }, { ex_date: '2099-01-01', per_share: 1 }] },
    '2330.TW': { cash: [{ ex_date: '2026-04-01', per_share: 5 }, { ex_date: '2026-07-01', per_share: 5 }] },
  };
  const { suggestions, errors } = await dividendSuggestions({
    today: '2026-10-31',
    fetchHistory: async (sym) => evs[sym],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(suggestions.map((s) => [s.symbol, s.ex_date, s.shares, s.gross, s.amount, s.withheld]), [
    ['2330.TW', '2026-07-01', 10000, 50000, 48945, 1055],
    ['NVDA', '2026-03-02', 6, 6, 5.4, 0.6],
    ['NVDA', '2026-02-01', 10, 10, 9, 1],
  ]);
});

test('dividendSuggestions: per-symbol errors listed, missing market source throws', async () => {
  db._reset({
    stock_transactions: [{ id: 1, symbol: 'X', market: 'US', currency: 'USD', action: 'BUY', shares: 1, price: 1, date: '2026-01-01' }],
  });
  const r = await dividendSuggestions({ fetchHistory: async () => { throw new Error('boom'); } });
  assert.deepEqual(r, { suggestions: [], errors: ['X: boom'], skipped: 0 });
  await assert.rejects(
    dividendSuggestions({ fetchHistory: async () => { throw new MarketUnavailableError(); } }),
    MarketUnavailableError);
});

test('isStockDividend: 台股 ratio between 1 and 2 only', () => {
  assert.equal(isStockDividend('TW', 1.03), true);
  assert.equal(isStockDividend('TW', 4), false); // 0050 1→4 is a real split
  assert.equal(isStockDividend('US', 1.03), false);
});

test('stockDividendRecorded: zero-cost BUY of the symbol within -3..60 days', () => {
  const txns = [{ symbol: 'A', action: 'BUY', price: 0, date: '2026-08-20' }, { symbol: 'B', action: 'BUY', price: 10, date: '2026-08-01' }];
  assert.equal(stockDividendRecorded(txns, 'A', '2026-08-01'), true);
  assert.equal(stockDividendRecorded(txns, 'A', '2026-05-01'), false);
  assert.equal(stockDividendRecorded(txns, 'B', '2026-08-01'), false);
});

test('dividendSuggestions: 配股 rows, later ex-dates count them, cash undone from Yahoo split adjustment', async () => {
  db._reset({
    stock_transactions: [
      { id: 1, symbol: '2892.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 10000, price: 25, date: '2024-01-02' },
      { id: 2, symbol: 'NVDA', market: 'US', currency: 'USD', action: 'BUY', shares: 10, price: 100, date: '2024-01-02' },
    ],
  });
  const evs = {
    // Yahoo: 2024 cash 0.85 shown as 0.85 / 1.025 because of the 2025 配股
    '2892.TW': {
      cash: [{ ex_date: '2024-08-08', per_share: 0.829268 }, { ex_date: '2025-08-07', per_share: 0.95 }],
      splits: [{ ex_date: '2024-08-08', ratio: 1.03 }, { ex_date: '2025-08-07', ratio: 1.025 }],
    },
    NVDA: { cash: [{ ex_date: '2024-09-12', per_share: 0.01 }], splits: [{ ex_date: '2024-06-10', ratio: 10 }] },
  };
  const { suggestions } = await dividendSuggestions({ today: '2026-11-20', fetchHistory: async (sym) => evs[sym] });
  assert.deepEqual(suggestions.map((s) => [s.symbol, s.kind, s.ex_date, s.shares, s.kind === 'stock' ? s.new_shares : s.gross]), [
    ['2892.TW', 'cash', '2025-08-07', 10300, 9785],
    ['2892.TW', 'stock', '2025-08-07', 10300, 257], // floor(10300 × 0.025)
    ['NVDA', 'cash', '2024-09-12', 10, 0.1], // US splits are not 配股: untouched
    ['2892.TW', 'cash', '2024-08-08', 10000, 8500],
    ['2892.TW', 'stock', '2024-08-08', 10000, 300],
  ]);
  assert.equal(suggestions[1].per_thousand, 25);

  // Import the 2024 配股 through the batch route: it becomes a zero-cost BUY and is not suggested again.
  await handle('/api/dividends/batch', { method: 'POST', body: JSON.stringify([
    { kind: 'stock', symbol: '2892.TW', market: 'TW', currency: 'TWD', shares: 300, ex_date: '2024-08-08' },
  ]) });
  const buy = db.where('stock_transactions', (t) => t.price === 0)[0];
  assert.deepEqual([buy.action, buy.shares, buy.date, buy.fee], ['BUY', 300, '2024-08-08', 0]);
  assert.equal(db.where('stock_holdings', (h) => h.symbol === '2892.TW')[0].shares, 10300);
  const again = await dividendSuggestions({ today: '2026-11-20', fetchHistory: async (sym) => evs[sym] });
  assert.deepEqual(again.suggestions.filter((s) => s.kind === 'stock').map((s) => [s.ex_date, s.new_shares]), [['2025-08-07', 257]]);
});

test('normalizeTxn: BUY may be 0 (配股), SELL may not', () => {
  const base = { symbol: '2892.TW', market: 'TW', currency: 'TWD', shares: 300, price: 0, date: '2024-08-08' };
  assert.equal(normalizeTxn({ ...base, action: 'BUY' }).price, 0);
  assert.throws(() => normalizeTxn({ ...base, action: 'SELL' }), /價格必須大於 0/);
});

test('forecastDividends: last year repeats with today\'s shares, announced replaces, pending, by pay date', () => {
  const history = new Map([
    // quarterly; one ex-date (2027-01-15) already announced
    ['VOO', { cash: [{ ex_date: '2026-01-10', per_share: 1 }, { ex_date: '2026-03-20', per_share: 1.5 }, { ex_date: '2026-12-20', per_share: 2 }, { ex_date: '2027-01-15', per_share: 2.2 }] }],
    ['0056.TW', { cash: [{ ex_date: '2026-01-16', per_share: 1 }, { ex_date: '2026-07-16', per_share: 0.8 }] }],
    ['2330.TW', { cash: [] }],
  ]); // AAPL: Yahoo failed, so not in the history
  const f = forecastDividends({
    holdings: [
      { symbol: 'VOO', market: 'US', currency: 'USD', shares: 10 },
      { symbol: '0056.TW', market: 'TW', currency: 'TWD', shares: 30000 },
      { symbol: '2330.TW', market: 'TW', currency: 'TWD', shares: 1 }, // no payout in a year
      { symbol: 'AAPL', market: 'US', currency: 'USD', shares: 5 },
    ],
    history,
    // 建議匯入's unrecorded payout: ex-date passed, 8 shares held then
    pending: [{ symbol: 'VOO', market: 'US', currency: 'USD', ex_date: '2026-12-20', per_share: 2, shares: 8 }],
    // 0056 is usually paid 20 days after the ex-date (a record without its ex-date, matched to Yahoo's)
    recorded: [{ symbol: '0056.TW', ex_date: '', date: '2026-08-05' }],
    today: '2026-12-25', usWithholding: 0.3, rate: 30,
    mixOf: () => ({ dividend_pct: 100, interest_pct: 0 }),
  });
  assert.deepEqual(f.unsure, []);
  const rows = f.items.map((it) => [it.symbol, it.ex_date, it.pay_date, it.status, it.amount]);
  assert.deepEqual(rows, [
    ['VOO', '2026-12-20', '2027-01-03', 'pending', 11.2], // 8 × 2 × 70%
    ['VOO', '2027-01-15', '2027-01-29', 'announced', 15.4],
    ['0056.TW', '2027-01-16', '2027-02-05', 'projected', 29367], // ≥ 20,000: 2.11% NHI premium
    ['VOO', '2027-03-20', '2027-04-03', 'projected', 10.5],
    ['0056.TW', '2027-07-16', '2027-08-05', 'projected', 23494],
  ]); // VOO 2026-01-10 repeated (2027-01-10) is the announced 2027-01-15 one: not counted twice
  assert.deepEqual(f.items.slice(0, 2).map((it) => [it.days, it.amount_twd]), [[9, 11.2 * 30], [35, 15.4 * 30]]);
  assert.deepEqual(f.none, ['2330.TW']); // not AAPL: unknown isn't "paid nothing"
});

test('forecastDividends: this year\'s early ex-date is last year\'s payout, not a second one', () => {
  const f = forecastDividends({
    holdings: [{ symbol: '2884.TW', market: 'TW', currency: 'TWD', shares: 3000 }],
    history: new Map([['2884.TW', { cash: [{ ex_date: '2025-12-28', per_share: 1 }, { ex_date: '2026-12-10', per_share: 1 }] }]]),
    pending: [{ symbol: '2884.TW', market: 'TW', currency: 'TWD', ex_date: '2026-12-10', per_share: 1, shares: 1000 }],
    recorded: [], today: '2026-12-25', usWithholding: 0.3, rate: 30,
  });
  // 2025-12-28 repeated is the 2026-12-10 one; 2026-12-10 repeated pays after the year
  assert.deepEqual(f.items.map((it) => [it.ex_date, it.status, it.shares]), [['2026-12-10', 'pending', 1000]]);
});

test('forecastDividends: an imported record (dated on its ex-date) is no pay lag; past its estimated date a payout is no longer coming', () => {
  const run = (exDate) => forecastDividends({
    holdings: [], history: new Map(),
    pending: [{ symbol: '2884.TW', market: 'TW', currency: 'TWD', ex_date: exDate, per_share: 1, shares: 1000 }],
    recorded: [{ symbol: '2884.TW', ex_date: '2025-07-10', date: '2025-07-10' }], today: '2026-12-25', usWithholding: 0.3, rate: 30,
  }).items.map((it) => [it.pay_date, it.days]);
  assert.deepEqual(run('2026-12-10'), [['2027-01-09', 15]]); // the 30-day default, not 0
  assert.deepEqual(run('2026-11-20'), []); // paid about 12-20: one to record
});

test('dividendSuggestions: due by the estimated payment date; skipped ones are counted, not listed, until put back', async () => {
  db._reset({
    stock_transactions: [{ id: 1, symbol: '2884.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 1000, price: 30, date: '2025-01-01' }],
  });
  const evs = { cash: [{ ex_date: '2026-09-01', per_share: 1 }, { ex_date: '2026-12-10', per_share: 1 }], splits: [{ ex_date: '2026-09-01', ratio: 1.03 }] };
  const run = () => dividendSuggestions({ today: '2026-12-25', fetchHistory: async () => evs });
  const rows = (r) => r.suggestions.map((s) => [s.ex_date, s.kind, s.pay_date, s.due, s.shares]);
  const before = await run();
  assert.deepEqual(rows(before), [
    ['2026-12-10', 'cash', '2027-01-09', false, 1030],
    ['2026-09-01', 'cash', '2026-10-01', true, 1000],
    ['2026-09-01', 'stock', '2026-10-01', true, 1000],
  ]);
  await handle('/api/dividend-skips', { method: 'POST', body: JSON.stringify(before.suggestions.filter((s) => s.kind === 'stock').map((s) => s.key)) });
  const after = await run();
  assert.equal(after.skipped, 1);
  assert.deepEqual(rows(after).map((r) => [r[0], r[1], r[4]]), [['2026-12-10', 'cash', 1000], ['2026-09-01', 'cash', 1000]]); // its shares don't count either
  await handle('/api/dividend-skips', { method: 'DELETE' });
  assert.deepEqual(rows(await run()), rows(before));
});
