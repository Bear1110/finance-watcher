import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yearlyCosts } from '../js/server/twr_calc.js';
import { addDays } from '../js/server/dates.js';

const t = (date, action, shares, price, fee, tax, extra = {}) => ({ date, action, shares, price, fee, tax, currency: 'TWD', ...extra });
const days = (start, n) => Array.from({ length: n }, (_, i) => addDays(start, i));

test('yearlyCosts: per year newest first, cost and turnover over the average value held', () => {
  const txns = [
    t('2024-03-01', 'BUY', 1000, 100, 142, 0),
    t('2024-06-01', 'SELL', 500, 120, 85, 180),
    t('2024-06-02', 'BUY', 500, 120, 85, 0),
    t('2025-01-10', 'BUY', 10, 200, 20, 0, { currency: 'USD' }), // USD at that day's rate
  ];
  const dates = [...days('2024-03-01', 30), '2024-12-31', ...days('2025-01-01', 30)];
  const values = dates.map((d) => (d === '2024-12-31' ? 0 : d < '2024-03-16' ? 100000 : d < '2025' ? 120000 : 140000)); // 0 isn't held
  const fx = dates.map((d) => (d === '2025-01-10' ? 30 : 32));
  const { years: [y25, y24], total } = yearlyCosts(txns, dates, values, fx);
  assert.equal(y24.year, '2024');
  assert.equal(y24.trades, 3);
  assert.deepEqual([y24.fee, y24.tax, y24.total], [312, 180, 492]);
  assert.equal(y24.avg_value, 110000);
  assert.equal(y24.cost_pct, 0.45); // 492 / 110000
  assert.equal(y24.turnover_pct, 54.55); // min(160000 bought, 60000 sold) / 110000
  assert.equal(y25.fee, 600);
  assert.equal(y25.turnover_pct, 0); // only bought: adding money isn't turnover
  assert.equal(total, 1092);
});

test('yearlyCosts: not trades — transfers, history round trips, 配股, before the 起算日; few days held → no %', () => {
  const txns = [
    t('2022-12-01', 'SELL', 100, 70, 10, 21), // before the 起算日
    t('2023-01-02', 'BUY', 1000, 50, 0, 0, { transfer: true }),
    t('2023-02-01', 'BUY', 100, 0, 0, 0), // 配股
    t('2023-03-01', 'BUY', 100, 60, 0, 0, { synthetic: true, history: true }),
    t('2023-03-02', 'SELL', 100, 70, 10, 21, { history: true }),
    t('2023-12-20', 'SELL', 100, 70, 10, 21),
  ];
  const dates = days('2023-01-01', 10);
  const { years } = yearlyCosts(txns, dates, dates.map(() => 50000), dates.map(() => 30));
  assert.equal(years.length, 1);
  assert.equal(years[0].trades, 1);
  assert.equal(years[0].total, 31);
  assert.equal(years[0].cost_pct, null); // held 10 days
  assert.equal(years[0].turnover_pct, null);
});
