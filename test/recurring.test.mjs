// 每月固定: monthly items found in the records, and the ones this month doesn't have yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingRecurring, itemKey } from '../js/server/recurring.js';

const rec = (date, category, amount, extra = {}) => ({ type: 'expense', currency: 'TWD', note: '', date, category, amount, ...extra });
const months = (fn, ms = ['2026-08', '2026-09', '2026-10', '2026-11']) => ms.flatMap(fn);

test('an item in 3+ of the last 4 months, last month included, missing this month', () => {
  const records = [
    ...months((m) => [rec(`${m}-01`, '住房', 18000, { note: `${m.slice(5)}月房租` })]),
    ...months((m) => [rec(`${m}-05`, '薪資', 65000, { type: 'income' })]),
    rec('2026-12-05', '薪資', 65000, { type: 'income' }), // already recorded this month
  ];
  const r = missingRecurring(records, '2026-12-24');
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { key: itemKey(records[0]), type: 'expense', category: '住房', currency: 'TWD', amount: 18000, note: '11月房租', day: 1, months: 4, overdue: true, due_today: false });
  assert.deepEqual([missingRecurring(records, '2026-12-01')[0]].map((r) => [r.overdue, r.due_today])[0], [false, true]); // 通常今天：還沒過
});

test('not monthly: daily items, skipped last month, too few months, #標籤 trips', () => {
  const records = [
    ...months((m) => [1, 2, 3].map((d) => rec(`${m}-0${d}`, '飲食', 120))), // 3 a month: a habit, not a bill
    ...months((m) => [rec(`${m}-10`, '娛樂', 390)], ['2026-07', '2026-08', '2026-09', '2026-10']), // stopped last month
    ...months((m) => [rec(`${m}-15`, '醫療', 500)], ['2026-10', '2026-11']), // only 2 months
    ...months((m) => [rec(`${m}-20`, '交通', 1200, { note: '#通勤' })]),
    rec('2026-08-03', '飲料', 60), rec('2026-09-17', '飲料', 60), rec('2026-10-09', '飲料', 60), rec('2026-11-25', '飲料', 60), // same amount, random days
  ];
  assert.deepEqual(missingRecurring(records, '2026-12-24'), []);
});

test('the usual day is the median, clamped to the month; a dismissed item waits for next month', () => {
  const records = [rec('2026-10-31', '娛樂', 390), rec('2026-11-30', '娛樂', 390), rec('2026-12-31', '娛樂', 390)];
  const [r] = missingRecurring(records, '2027-02-10');
  assert.equal(r, undefined); // last month (2027-01) missing: not reported
  const [f] = missingRecurring(records, '2027-01-10');
  assert.equal(f.day, 31);
  const [feb] = missingRecurring([...records, rec('2027-01-31', '娛樂', 390)], '2027-02-10');
  assert.equal(feb.day, 28);
  assert.deepEqual(missingRecurring(records, '2027-01-10', new Set([`${f.key}@2027-01`])), []);
});

test("around the month's end (30th, 31st, 2nd) is still the same day", () => {
  const r = missingRecurring([rec('2026-09-30', '娛樂', 390), rec('2026-10-31', '娛樂', 390), rec('2026-11-02', '娛樂', 390)], '2026-12-24');
  assert.equal(r.length, 1);
  assert.equal(r[0].day, 30);
});
