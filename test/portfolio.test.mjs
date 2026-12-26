import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portfolioStats, concentrationLevel } from '../js/server/portfolio.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);
const h = (symbol, market, currency, value, cost, more) => ({ symbol, market, currency, market_value_twd: value, cost_twd: cost, ...more });

test('concentrationLevel thresholds', () => {
  assert.equal(concentrationLevel(24.9), '');
  assert.equal(concentrationLevel(25), 'warn');
  assert.equal(concentrationLevel(40), 'danger');
});

test('portfolioStats: weights, concentration, USD exposure, dividends, split', () => {
  const s = portfolioStats({
    holdings: [
      h('0050.TW', 'TW', 'TWD', 600, 400, { type: 'ETF', div_ttm: 20 }),
      h('MSFT', 'US', 'USD', 300, 400, { div_ttm: 0.25 }),
      h('2330.TW', 'TW', 'TWD', 100, 200),
    ],
    cash: { twd: 500, usd: -10 }, // negative carried cash counts as is
    rate: 30,
  });
  assert.deepEqual(s.rows.map((r) => [r.symbol, r.weight, r.cost_weight, r.level]), [
    ['0050.TW', 60, 40, ''], ['MSFT', 30, 40, 'warn'], ['2330.TW', 10, 20, ''],
  ]);
  close(s.top3, 100);
  close(s.effective, 1 / (0.36 + 0.09 + 0.01));
  // USD: 300 stock − 300 cash over net worth 1000 + 500 − 300
  assert.deepEqual(s.usd, { stock: 300, cash: -300, pct: 0 });
  close(s.dividends.ttm, 27.5); // US$ 0.25 × 30
  close(s.dividends.yield_cost, 2.75);
  assert.deepEqual(s.split, { tw: 700, us: 300 });
});

test('portfolioStats: no value → null; no snapshot → stocks only', () => {
  assert.equal(portfolioStats({ holdings: [], cash: null, rate: 30 }), null);
  const s = portfolioStats({ holdings: [h('VOO', 'US', 'USD', 100, 100)], cash: null, rate: 30 });
  assert.deepEqual(s.usd, { stock: 100, cash: null, pct: 100 });
});
