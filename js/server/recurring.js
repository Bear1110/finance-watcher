// 固定收支: records that come back every month (rent, subscriptions, salary), found in the records
// themselves, and the ones this month doesn't have yet. The 收支 page lists those so they can be
// recorded with one tap (the dialog opens filled in; nothing is saved without the user).
//
// The same item = same type, category, currency and amount (the note can change: "1月房租").
// It is monthly when, in the last LOOKBACK complete months, it showed up in MIN_MONTHS of them,
// last month included, never more than MAX_PER_MONTH times a month (a NT$120 lunch every day is
// not a bill), and always around the same day (within DAY_SPREAD days of the usual one, across the
// month's end: 30th / 2nd): the same amount on random days is a coincidence. #標籤 records never count.

import * as db from './db.js';
import { route } from './router.js';
import { badRequest, body } from './util.js';
import { noteTags } from './expenses.js';

const LOOKBACK = 4;
const MIN_MONTHS = 3;
const MAX_PER_MONTH = 2;
const DAY_SPREAD = 5;
const DISMISSED = 'recurring_dismissed'; // synced setting: JSON list of "key@YYYY-MM" (skipped for that month only)

const pad = (n) => String(n).padStart(2, '0');
const monthIndex = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthKey = (i) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
const daysIn = (i) => new Date(Math.floor(i / 12), (i % 12) + 1, 0).getDate();

export const itemKey = (e) => [e.type === 'income' ? 'income' : 'expense', e.category || '', e.currency || 'TWD', Math.round(e.amount * 100) / 100].join('|');

/**
 * Monthly items missing from today's month, by usual day: [{ key, type, category, currency, amount,
 * note (the latest), day (usual day of month), overdue (its usual day has passed) / due_today, months (of the last LOOKBACK) }].
 */
export function missingRecurring(records, today, dismissed = new Set()) {
  const cur = monthIndex(today);
  const from = cur - LOOKBACK;
  const items = new Map(); // key -> { perMonth: Map(month -> count), days: [], latest, thisMonth }
  for (const e of records) {
    if (!e.date || !(e.amount > 0) || noteTags(e.note).length) continue;
    const m = monthIndex(e.date);
    if (m < from || m > cur) continue;
    const key = itemKey(e);
    let it = items.get(key);
    if (!it) items.set(key, (it = { perMonth: new Map(), days: [], latest: null, thisMonth: false }));
    if (m === cur) { it.thisMonth = true; continue; }
    it.perMonth.set(m, (it.perMonth.get(m) || 0) + 1);
    it.days.push(Number(e.date.slice(8, 10)));
    if (!it.latest || e.date > it.latest.date) it.latest = e;
  }
  const month = monthKey(cur);
  const todayDay = Number(today.slice(8, 10));
  const out = [];
  for (const [key, it] of items) {
    if (it.thisMonth || dismissed.has(`${key}@${month}`)) continue;
    if (it.perMonth.size < MIN_MONTHS || !it.perMonth.has(cur - 1)) continue;
    if ([...it.perMonth.values()].some((n) => n > MAX_PER_MONTH)) continue;
    const days = it.days.sort((a, b) => a - b);
    const usual = days[Math.floor(days.length / 2)];
    if (days.some((d) => Math.min(Math.abs(d - usual), 31 - Math.abs(d - usual)) > DAY_SPREAD)) continue;
    const e = it.latest;
    const day = Math.min(usual, daysIn(cur));
    out.push({
      key, type: e.type === 'income' ? 'income' : 'expense', category: e.category || '', currency: e.currency || 'TWD',
      amount: e.amount, note: e.note || '', day, months: it.perMonth.size, overdue: day < todayDay, due_today: day === todayDay,
    });
  }
  return out.sort((a, b) => a.day - b.day || b.amount - a.amount);
}

function dismissedSet() {
  try {
    const a = JSON.parse(db.getSetting(DISMISSED) || '[]');
    return new Set(Array.isArray(a) ? a.map(String) : []);
  } catch {
    return new Set();
  }
}

/** This month's monthly items not recorded yet (and not dismissed): the 收支 page's list, 總覽's reminder. */
export const recurringToRecord = (records = db.all('expenses'), today = db.today()) => missingRecurring(records, today, dismissedSet());

route('GET', '/api/expenses/recurring', () => recurringToRecord());

/** 這個月不用: hide one item until next month (older months' entries are dropped on the way). */
route('POST', '/api/expenses/recurring/dismiss', (req) => {
  const key = String(body(req)?.key || '');
  if (!key) throw badRequest('沒有項目');
  const month = db.today().slice(0, 7);
  const kept = [...dismissedSet()].filter((k) => k.endsWith(`@${month}`));
  db.setSetting(DISMISSED, JSON.stringify([...new Set([...kept, `${key}@${month}`])]));
  return { ok: true };
});
