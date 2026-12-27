// 跟過去的自己比 (spending.js): 平常, 高於平常, streaks, same period last year, #標籤 left out, history.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  },
};
const { spendingInsights, baselineOf, isHigh, yearHistory } = await import('../js/server/spending.js');
const { noteTags } = await import('../js/server/expenses.js');

const rec = (date, amount, category = '飲食', type = 'expense', note = '') => ({ date, amount_twd: amount, category, type, note, tags: noteTags(note) });
/** One record of `amount` on the 10th of each month from..to ('YYYY-MM'). */
function monthly(from, to, amount, category = '飲食') {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  while (`${y}-${String(m).padStart(2, '0')}` <= to) {
    out.push(rec(`${y}-${String(m).padStart(2, '0')}-10`, amount, category));
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

test('baselineOf: median, middle half, regular vs occasional', () => {
  const b = baselineOf([10, 20, 30, 40, 50]);
  assert.equal(b.median, 30);
  assert.equal(b.low, 20);
  assert.equal(b.high, 40);
  assert.equal(b.kind, 'regular');
  assert.equal(baselineOf([0, 0, 0, 5000, 0, 0]).kind, 'occasional'); // a gift now and then
  assert.equal(baselineOf([1, 1, 0]).kind, 'regular'); // 2 of 3 months
});

test('isHigh: above the usual high, 30% and NT$1,000 over the median; never for occasional', () => {
  const b = baselineOf([10000, 10000, 11000, 9000]);
  assert.equal(isHigh(13500, b), true);
  assert.equal(isHigh(11500, b), false); // above the high but < 30% over
  const small = baselineOf([200, 200, 210, 190]);
  assert.equal(isHigh(500, small), false); // +150% but only NT$300
  assert.equal(isHigh(50000, baselineOf([0, 0, 0, 5000])), false);
});

test('month: 平常 from the 12 months before, high + streak, tagged records left out', () => {
  const records = [
    ...monthly('2025-01', '2026-02', 10000),
    rec('2026-03-10', 14000), rec('2026-04-10', 14000), rec('2026-05-10', 16000),
    rec('2026-05-20', 30000, '飲食', 'expense', '京都 #日本2026'),
    rec('2026-05-05', 80000, '薪資', 'income'),
  ];
  const r = spendingInsights(records, { year: 2026, month: 5, today: '2026-06-15' });
  assert.deepEqual(r.base, { from: '2025-05', to: '2026-04', months: 12, total_median: 10000 });
  assert.equal(r.days, null); // May is over
  const food = r.categories.find((c) => c.category === '飲食');
  assert.equal(food.amount, 46000);
  assert.equal(food.plain, 16000); // the trip isn't 平常
  assert.equal(food.base.median, 10000);
  assert.equal(food.high, true);
  assert.equal(food.streak, 3); // Mar, Apr, May above the usual
  assert.equal(food.streak_to, '2026-05');
  assert.deepEqual(r.tags, [{ tag: '#日本2026', amount: 30000, count: 1 }]);
  const pay = r.categories.find((c) => c.category === '薪資');
  assert.equal(pay.base, null); // income has no 平常
});

test('month in progress: not above yet = the streak counts from last month', () => {
  const records = [...monthly('2025-06', '2026-03', 10000), rec('2026-04-10', 13000), rec('2026-05-10', 13000), rec('2026-06-02', 1000)];
  const r = spendingInsights(records, { year: 2026, month: 6, today: '2026-06-05' });
  const food = r.categories.find((c) => c.category === '飲食');
  assert.equal(food.high, false);
  assert.equal(food.streak, 0); // Apr + May: 2 months isn't a streak yet
  const july = spendingInsights([...records, rec('2026-06-20', 12000)], { year: 2026, month: 7, today: '2026-07-01' });
  assert.equal(july.categories.length, 1); // nothing in July yet, but the run up to June stays
  assert.deepEqual([july.categories[0].count, july.categories[0].streak, july.categories[0].streak_to], [0, 3, '2026-06']);
  const june = spendingInsights([...records, rec('2026-06-20', 12000)], { year: 2026, month: 6, today: '2026-06-25' });
  assert.equal(june.categories[0].streak, 3); // June is already above: Apr, May, Jun
  const early = spendingInsights([...records, rec('2026-06-20', 12000), rec('2026-07-01', 100)], { year: 2026, month: 7, today: '2026-07-02' });
  assert.equal(early.categories[0].streak, 3); // July just began: the run up to June still shows
  assert.equal(early.categories[0].streak_to, '2026-06');
  const noise = spendingInsights([...monthly('2025-06', '2026-02', 10000), ...monthly('2026-03', '2026-05', 10300)], { year: 2026, month: 5, today: '2026-05-31' });
  assert.equal(noise.categories[0].streak, 0); // a little over the median isn't a run
});

test('month: fewer than 3 months of records = no 平常 yet', () => {
  const r = spendingInsights(monthly('2026-04', '2026-06', 10000), { year: 2026, month: 6, today: '2026-06-30' });
  assert.equal(r.base, null);
  assert.equal(r.categories[0].base, null);
  assert.equal(r.categories[0].high, false);
});

test('year in progress: same days of last year; partial when records began after Jan 1', () => {
  const records = [
    rec('2025-03-01', 5000, '購物'), rec('2025-06-30', 3000, '購物'), rec('2025-08-01', 9999, '購物'),
    rec('2026-02-01', 8000, '購物'), rec('2026-06-01', 4000, '購物', 'expense', '#搬家'),
    rec('2025-05-05', 50000, '薪資', 'income'), rec('2026-05-05', 55000, '薪資', 'income'), rec('2026-05-06', 9000, '股利', 'income'),
  ];
  const r = spendingInsights(records, { year: 2026, month: 0, today: '2026-06-30' });
  assert.equal(r.to, '2026-06-30');
  assert.deepEqual(r.prev, { from: '2025-01-01', to: '2025-06-30', partial: true, first: '2025-03-01', empty: false, counts_comparable: false });
  assert.deepEqual(r.days, { done: 181, left: 184, total: 365 });
  const shop = r.categories.find((c) => c.category === '購物');
  assert.equal(shop.amount, 12000);
  assert.equal(shop.plain, 8000);
  assert.equal(shop.prev, 8000);
  assert.equal(shop.prev_count, 2);
  assert.equal(shop.change, 0);
  assert.equal(r.totals.work, 55000); // 股利 isn't work income
  assert.equal(r.totals.prev_work, 50000);
  assert.equal(r.totals.work_change, 10);
  assert.equal(r.totals.plain_change, 0);
});

test('a past year is compared whole; 2/29 maps to 2/28', () => {
  const r = spendingInsights([rec('2023-05-01', 1)], { year: 2024, month: 0, today: '2026-01-01' });
  assert.equal(r.to, '2024-12-31');
  assert.equal(r.prev.to, '2023-12-31');
  assert.equal(r.prev.partial, true);
  const leap = spendingInsights([rec('2023-01-01', 1)], { year: 2024, month: 0, today: '2024-02-29' });
  assert.equal(leap.prev.to, '2023-02-28');
  assert.equal(leap.prev.partial, false);
});

test('yearHistory: last 5 years, per-category expense, the current year marked partial', () => {
  const h = yearHistory([
    rec('2019-01-01', 1), rec('2024-01-01', 100, '購物'), rec('2025-01-01', 200, '購物'), rec('2025-02-01', 50, '飲食'),
    rec('2026-01-01', 300, '購物'), rec('2026-01-02', 1000, '薪資', 'income'),
  ], 2026, '2026-03-01');
  assert.deepEqual(h.years.map((y) => y.year), [2022, 2023, 2024, 2025, 2026]);
  assert.equal(h.years.at(-1).partial_to, '2026-03-01');
  assert.equal(h.years[0].partial_from, null); // 2019 is before the 5 years shown
  assert.equal(yearHistory([rec('2025-07-03', 1)], 2026, '2026-01-01').years[0].partial_from, '2025-07-03');
  assert.equal(h.years.at(-2).partial_to, null);
  assert.equal(h.years.at(-1).income, 1000);
  assert.deepEqual(h.rows.map((r) => r.category), ['購物', '飲食']);
  assert.deepEqual(h.rows[0].amounts, [0, 0, 100, 200, 300]);
});

test('year: moves (why), a category dropped this year, lifestyle creep, saving rates, tags by case', () => {
  const records = [
    rec('2025-02-01', 10000, '購物'), rec('2025-02-02', 10000, '購物'), rec('2025-03-01', 50000, '車'),
    rec('2026-02-01', 10000, '購物'), rec('2026-02-02', 10000, '購物'), rec('2026-02-03', 10000, '購物'), rec('2026-02-04', 10000, '購物'),
    rec('2026-01-05', 3000, '飲食'), rec('2026-01-06', 6000, '飲食', 'expense', '#Japan'), rec('2026-01-07', 1000, '飲食', 'expense', '#japan'),
    rec('2025-01-05', 100000, '薪資', 'income'), rec('2026-01-05', 100000, '薪資', 'income'),
  ];
  const r = spendingInsights(records, { year: 2026, month: 0, today: '2026-06-30' });
  const shop = r.categories.find((c) => c.category === '購物');
  assert.deepEqual([shop.move, shop.why], ['up', 'count']); // 2 → 4 records, same price
  const car = r.categories.find((c) => c.category === '車');
  assert.deepEqual([car.count, car.prev, car.move], [0, 50000, 'down']);
  assert.equal(r.categories.find((c) => c.category === '飲食').move, 'up'); // new this year: no change %, still moved
  assert.equal(r.totals.creep, false); // spending fell overall
  assert.equal(r.totals.work_saving_rate, 50);
  assert.equal(r.totals.prev_work_saving_rate, 30);
  assert.deepEqual(r.tags, [{ tag: '#Japan', amount: 7000, count: 2 }]);
  const pricier = spendingInsights([rec('2025-02-01', 10000, '購物'), rec('2026-02-01', 20000, '購物'),
    rec('2025-01-05', 100000, '薪資', 'income'), rec('2026-01-05', 100000, '薪資', 'income')], { year: 2026, month: 0, today: '2026-06-30' });
  assert.equal(pricier.categories.find((c) => c.category === '購物').why, 'price');
  assert.equal(pricier.totals.creep, true); // +100% spending, +0% pay
});

test('a month as high as the same month last year is a yearly bill, not 高於平常', () => {
  const records = [...monthly('2025-01', '2026-04', 1000, '其他支出'), rec('2025-05-18', 35000, '其他支出', 'expense', '稅金'),
    ...monthly('2025-06', '2026-04', 1000, '其他支出'), rec('2026-05-18', 36000, '其他支出', 'expense', '稅金')];
  const c = spendingInsights(records, { year: 2026, month: 5, today: '2026-05-31' }).categories[0];
  assert.equal(c.high, false);
  assert.equal(c.yearly, 35000 + 1000);
  const once = spendingInsights(records.filter((e) => e.date !== '2025-05-18'), { year: 2026, month: 5, today: '2026-05-31' }).categories[0];
  assert.equal(once.high, true); // nothing like it last May
  const bigger = records.map((e) => (e.date === '2025-05-18' ? { ...e, amount_twd: 200000 } : e));
  assert.equal(spendingInsights(bigger, { year: 2026, month: 5, today: '2026-05-31' }).categories[0].high, true); // last May was far more: not the same bill
  // the bill's month doesn't extend a run of high months before it
  const run = [...records.filter((e) => !['2026-03-10', '2026-04-10'].includes(e.date)), rec('2026-03-10', 5000, '其他支出'), rec('2026-04-10', 5000, '其他支出')];
  const bill = spendingInsights(run, { year: 2026, month: 5, today: '2026-05-31' }).categories[0];
  assert.deepEqual([bill.high, bill.streak], [false, 0]);
});

test('year: no "why" when one year was recorded as a record a month; pace for the whole year; vague categories', () => {
  const records = [rec('2026-01-05', 100000, '薪資', 'income'), rec('2025-01-05', 100000, '薪資', 'income')];
  for (let d = 1; d <= 28; d++) records.push(rec(`2025-03-${String(d).padStart(2, '0')}`, 300, '購物'));
  records.push(rec('2026-03-31', 20000, '購物'), rec('2026-03-31', 9000, '其他支出'), rec('2025-12-01', 50000, '購物'));
  const r = spendingInsights(records, { year: 2026, month: 0, today: '2026-04-01' });
  assert.equal(r.prev.counts_comparable, false);
  const shop = r.categories.find((c) => c.category === '購物');
  assert.deepEqual([shop.move, shop.why], ['up', null]); // 28 records → 1 says nothing about price
  // the whole year: what is spent, #標籤 included, plus the 274 days left at the pace without them
  assert.equal(r.totals.projected_rest, 29000 / 91 * 274);
  assert.equal(r.totals.projected, r.totals.expense + r.totals.projected_rest);
  assert.equal(r.totals.prev_year, 8400 + 50000);
  const trip = spendingInsights([...records, rec('2026-02-01', 40000, '娛樂', 'expense', '#旅行'), rec('2025-10-01', 7000, '娛樂', 'expense', '#旅行')], { year: 2026, month: 0, today: '2026-04-01' }).totals;
  assert.equal(trip.projected, r.totals.projected + 40000);
  assert.equal(trip.prev_year, 8400 + 50000 + 7000);
  assert.deepEqual([r.totals.tagged, trip.tagged], [false, true]);
  // recorded ahead for later this year: counted once, and not in the pace; next year's isn't
  const ahead = spendingInsights([...records, rec('2026-12-01', 30000, '保險'), rec('2027-01-01', 500, '保險')], { year: 2026, month: 0, today: '2026-04-01' }).totals;
  assert.deepEqual([r.totals.planned, ahead.planned, ahead.expense], [0, 30000, r.totals.expense]);
  assert.equal(ahead.projected, r.totals.expense + 30000 + r.totals.projected_rest);
  assert.equal(spendingInsights(records, { year: 2026, month: 0, today: '2026-12-31' }).totals.projected, undefined); // nothing left to estimate
  assert.equal(r.totals.vague.category, '其他支出');
  assert.equal(spendingInsights(records, { year: 2026, month: 0, today: '2026-02-01' }).totals.projected, undefined); // too early in the year
  const late = records.filter((e) => e.date !== '2025-01-05').concat(rec('2025-02-05', 100000, '薪資', 'income'));
  assert.equal(spendingInsights(late, { year: 2026, month: 0, today: '2026-04-01' }).totals.projected, undefined); // last year began in March
  assert.equal(Math.round(r.totals.vague.pct), 31);
  assert.equal(spendingInsights(records, { year: 2025, month: 0, today: '2026-04-01' }).totals.projected, undefined); // a past year
});
