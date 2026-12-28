// /api/expenses/stats: per-month totals and category sums for the 收支 page,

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

// Yahoo proxy (config.js has DEFAULT_YAHOO_PROXY): offline until a test sets fxOnline; JPY/TWD closes at 0.21.
let fxOnline = false;
globalThis.fetch = async (url) => {
  if (!fxOnline || !String(url).includes('JPYTWD')) return new Response('offline', { status: 503 });
  const ts = [Date.parse('2026-06-01T01:00:00Z') / 1000];
  return Response.json({ chart: { result: [{ meta: { gmtoffset: 0 }, timestamp: ts, indicators: { quote: [{ close: [0.21] }] } }], error: null } });
};

const db = await import('../js/server/db.js');
const { handle } = await import('../js/server/router.js');
await import('../js/server/expenses.js');

const exp = (id, date, type, amount, category, currency = 'TWD') =>
  ({ id, date, type, amount, category, currency, note: '', created_at: '' });

beforeEach(() => {
  mem.clear();
  db._reset({
    settings: [{ id: 1, key: 'usd_twd_rate', value: '30' }],
    expenses: [
      exp(1, '2025-12-31', 'expense', 999, '飲食'),
      exp(2, '2026-03-01', 'expense', 1000, '飲食'),
      exp(3, '2026-03-15', 'expense', 500, '飲料'),
      exp(4, '2026-03-20', 'expense', 10, '飲食', 'USD'),
      exp(5, '2026-03-05', 'income', 80000, '薪資'),
      exp(6, '2026-04-02', 'expense', 200, ''),
    ],
  });
});

test('stats: monthly totals, category sums (USD converted)', async () => {
  const s = await handle('/api/expenses/stats?year=2026');
  assert.equal(s.months.length, 12);
  const mar = s.months[2];
  assert.equal(mar.month, 3);
  assert.equal(mar.expense, 1000 + 500 + 300);
  assert.equal(mar.income, 80000);
  assert.deepEqual(mar.by_category.expense, { 飲食: 1300, 飲料: 500 });
  assert.deepEqual(mar.by_category.income, { 薪資: 80000 });
  assert.deepEqual(s.months[3].by_category.expense, { '': 200 });
  assert.equal(s.months[0].expense, 0);
  assert.deepEqual(s.prev_december, { income: 0, expense: 999 });
});

test('foreign records count in TWD at their own rate; old USD rows without one use the current rate', async () => {
  db.insert('expenses', { date: '2026-05-01', type: 'expense', amount: 1000, currency: 'JPY', fx_rate: 0.2, category: '飲食', note: '' });
  db.insert('expenses', { date: '2026-05-02', type: 'expense', amount: 10, currency: 'USD', category: '飲食', note: '' });
  const s = await handle('/api/expenses/stats?year=2026');
  assert.equal(s.months[4].expense, 200 + 300);
  const list = await handle('/api/expenses');
  assert.deepEqual(list.filter((e) => e.date.startsWith('2026-05')).map((e) => e.amount_twd).sort(), [200, 300]);
});

test('a foreign record keeps the rate it was saved with; unsupported currencies are rejected', async () => {
  const post = (b) => handle('/api/expenses', { method: 'POST', body: JSON.stringify(b) });
  const r = await post({ type: 'expense', amount: 500, currency: 'JPY', fx_rate: 0.205, category: '飲食', date: '2026-06-01' });
  assert.equal(db.get('expenses', r.id).fx_rate, 0.205);
  await assert.rejects(post({ type: 'expense', amount: 5, currency: 'GBP', category: '飲食', date: '2026-06-01' }), (e) => e.status === 400);
});

test('offline: a foreign record is saved at the last known rate (estimated), then fixed once online', async () => {
  const post = (url, b) => handle(url, { method: 'POST', body: JSON.stringify(b) });
  fxOnline = false;
  db.insert('expenses', { date: '2026-04-01', type: 'expense', amount: 100, currency: 'JPY', fx_rate: 0.2, category: '飲食', note: '' });
  const r = await post('/api/expenses', { type: 'expense', amount: 1000, currency: 'JPY', category: '飲食', date: '2026-06-02' });
  assert.deepEqual([db.get('expenses', r.id).fx_rate, db.get('expenses', r.id).fx_pending], [0.2, 1]);
  assert.equal((await handle('/api/expenses/stats?year=2026')).months[5].expense, 200);
  assert.deepEqual(await handle('/api/expenses/fx?currency=JPY&date=2026-06-02'), { rate: 0.2, date: '2026-04-01', estimated: true });
  // Nothing known for KRW: the user has to type a rate
  await assert.rejects(post('/api/expenses', { type: 'expense', amount: 5000, currency: 'KRW', category: '飲食', date: '2026-06-02' }), (e) => e.status === 400);

  fxOnline = true;
  assert.deepEqual(await post('/api/expenses/refresh-fx', {}), { updated: 1 });
  assert.deepEqual([db.get('expenses', r.id).fx_rate, db.get('expenses', r.id).fx_pending], [0.21, 0]);
  fxOnline = false;
});


test('POST /api/expenses/delete removes the chosen records', async () => {
  const r = await handle('/api/expenses/delete', { method: 'POST', body: JSON.stringify({ ids: [2, 5, 999] }) });
  assert.equal(r.deleted, 2);
  assert.deepEqual(db.all('expenses').map((e) => e.id), [1, 3, 4, 6]);
  await assert.rejects(handle('/api/expenses/delete', { method: 'POST', body: JSON.stringify({ ids: [] }) }), (e) => e.status === 400);
});

test('recentDays: 7 days up to today, oldest first; empty days have count 0; income counts', async () => {
  const { recentDays } = await import('../js/server/expenses.js');
  const rec = (date, type, amount_twd) => ({ date, type, amount_twd, category: '' });
  const days = recentDays([
    rec('2026-11-17', 'expense', 85), rec('2026-11-17', 'expense', 300),
    rec('2026-11-15', 'income', 50000),
    rec('2026-11-10', 'expense', 999), // 8 days ago: outside
    rec('2026-11-18', 'expense', 1),   // future: outside
  ], '2026-11-17');
  assert.deepEqual(days.map(d => d.date), ['2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
  const totals = ({ date, count, income, expense }) => ({ date, count, income, expense });
  assert.deepEqual(totals(days[6]), { date: '2026-11-17', count: 2, income: 0, expense: 385 });
  assert.deepEqual(days[6].records.map(e => e.amount_twd), [85, 300]); // the day's records, for the list under it
  assert.deepEqual(totals(days[4]), { date: '2026-11-15', count: 1, income: 50000, expense: 0 });
  assert.deepEqual([days[5].count, days[5].records], [0, []]);
  // Across a month / year boundary
  assert.deepEqual(recentDays([], '2027-01-02', 3).map(d => d.date), ['2026-12-31', '2027-01-01', '2027-01-02']);
});

test('monthDays: every day of the month; the color compares with the middle spending day, not the biggest bill', async () => {
  const { monthDays } = await import('../js/server/expenses.js');
  const rec = (date, type, amount_twd) => ({ date, type, amount_twd, category: '' });
  const days = monthDays([
    rec('2028-02-01', 'expense', 18000), rec('2028-02-02', 'expense', 100), rec('2028-02-03', 'expense', 40),
    rec('2028-02-04', 'expense', 60), rec('2028-02-04', 'expense', 140), rec('2028-02-05', 'income', 50000),
    rec('2028-02-06', 'expense', 90), rec('2028-03-01', 'expense', 5),
  ], 2028, 2);
  assert.equal(days.length, 29);
  assert.deepEqual([days[0].date, days[28].date], ['2028-02-01', '2028-02-29']);
  assert.deepEqual(days.slice(0, 7).map((d) => d.level), [4, 2, 1, 3, 0, 2, 0]);
  assert.deepEqual([days[3].expense, days[3].count, days[4].income], [200, 2, 50000]);
  assert.ok(monthDays([], 2027, 1).every((d) => d.level === 0));
});

test('usualItems: the same record again and again; a note whose amount changes leaves the amount open', async () => {
  const { usualItems } = await import('../js/server/expenses.js');
  const rec = (n, category, amount, note = '', date = `2026-11-${String(n).padStart(2, '0')}`) => ({ type: 'expense', currency: 'TWD', date, category, amount, note });
  const times = (n, ...a) => Array.from({ length: n }, (_, i) => rec(i + 1, ...a));
  const list = [
    ...times(6, '飲食', 60, '早餐'), rec(9, '飲食', 75, '早餐'),   // one odd breakfast adds nothing
    ...[120, 95, 130, 110, 105].map((v, i) => rec(i + 1, '飲食', v, ' 午餐')),
    ...times(4, '飲料', 45),
    ...[80, 90, 70, 60].map((v, i) => rec(i + 1, '交通', v)),        // no note, no fixed amount: nothing to fill in
    ...times(3, '住房', 18000, '房租'),                              // a monthly bill
    ...times(5, '飲食', 200, '#日本2026 拉麵'),
    ...times(4, '娛樂', 300, '電影'),                                // hidden category
    ...Array.from({ length: 9 }, () => rec(0, '購物', 10, '舊的', '2026-05-01')), ...Array.from({ length: 9 }, () => rec(0, '購物', 10, '未來', '2026-12-30')),
  ];
  assert.deepEqual(usualItems(list, '2026-11-20', new Set(['expense:娛樂'])).map((u) => [u.category, u.note, u.amount, u.count]), [
    ['飲食', '早餐', 60, 6], ['飲食', '午餐', null, 5], ['飲料', '', 45, 4],
  ]);
});

test('#tags: ✕ hides a tag from the suggestions; a new record using it brings it back, editing an old one does not', async () => {
  const post = (url, b) => handle(url, { method: 'POST', body: JSON.stringify(b) });
  assert.deepEqual(await handle('/api/expenses/hidden-tags'), []);
  assert.deepEqual((await post('/api/expenses/hide-tag', { tag: '#舊專案A' })).hidden, ['#舊專案a']);
  await post('/api/expenses/hide-tag', { tag: '＃裝潢' }); // full-width ＃ counts
  assert.deepEqual(await handle('/api/expenses/hidden-tags'), ['#舊專案a', '#裝潢']);
  await assert.rejects(post('/api/expenses/hide-tag', { tag: '沒有井字號' }), (e) => e.status === 400);

  // Editing an old record that has the tag: still hidden
  await handle('/api/expenses/2', { method: 'PUT', body: JSON.stringify({ date: '2026-03-01', type: 'expense', amount: 1000, category: '飲食', note: '#裝潢 補記' }) });
  assert.deepEqual(await handle('/api/expenses/hidden-tags'), ['#舊專案a', '#裝潢']);
  // A new record with it (any spelling of the case): suggested again
  await post('/api/expenses', { date: '2026-06-01', type: 'expense', amount: 50, category: '飲食', note: '午餐 #舊專案A' });
  assert.deepEqual(await handle('/api/expenses/hidden-tags'), ['#裝潢']);
});

test('#標籤 starts the note or follows a space / punctuation; a # inside a word (card statements) is not one', async () => {
  const { noteTags } = await import('../js/server/expenses.js');
  assert.deepEqual(noteTags('咖啡店#信義店 - 1234'), []);
  assert.deepEqual(noteTags('#日本2026 拉麵'), ['#日本2026']);
  assert.deepEqual(noteTags('京都 ＃日本2026'), ['#日本2026']);
  assert.deepEqual(noteTags('（#日本2026）、#出差'), ['#日本2026', '#出差']);
  assert.deepEqual(noteTags('#日本#出差'), ['#日本', '#出差']); // one tag right after another
  assert.deepEqual(noteTags('拉麵＃日本2026'), ['#日本2026']); // the full-width ＃ is always typed on purpose
});

test('categories: merge moves the records and hides the old chip; recording with it again brings it back', async () => {
  const add = (category, type = 'expense') => handle('/api/expenses', { method: 'POST', body: JSON.stringify({ type, amount: 100, category, date: '2026-06-01' }) });
  await add('餐飲');
  await add('餐飲');
  await add('飲食');
  await add('餐飲', 'income'); // same name, other type: untouched

  let cats = await handle('/api/expenses/categories', { method: 'GET' });
  assert.deepEqual(cats.expense.find((c) => c.name === '餐飲'), { name: '餐飲', count: 2, preset: false, hidden: false });
  assert.equal(cats.expense.find((c) => c.name === '娛樂').count, 0); // presets listed even unused
  const before = cats.expense.find((c) => c.name === '飲食').count;

  const r = await handle('/api/expenses/merge-category', { method: 'POST', body: JSON.stringify({ type: 'expense', from: '餐飲', to: '飲食' }) });
  assert.equal(r.moved, 2);
  cats = await handle('/api/expenses/categories', { method: 'GET' });
  assert.equal(cats.expense.find((c) => c.name === '飲食').count, before + 2);
  assert.equal(cats.expense.find((c) => c.name === '餐飲'), undefined); // no records and not a preset: gone
  assert.equal(cats.income.find((c) => c.name === '餐飲').count, 1);

  await handle('/api/expenses/hide-category', { method: 'POST', body: JSON.stringify({ type: 'expense', name: '娛樂' }) });
  cats = await handle('/api/expenses/categories', { method: 'GET' });
  assert.equal(cats.expense.find((c) => c.name === '娛樂').hidden, true);
  await add('娛樂');
  cats = await handle('/api/expenses/categories', { method: 'GET' });
  assert.equal(cats.expense.find((c) => c.name === '娛樂').hidden, false);

  await assert.rejects(handle('/api/expenses/merge-category', { method: 'POST', body: JSON.stringify({ type: 'expense', from: '飲食', to: '飲食' }) }));
});

test('選取刪除 then 復原: the same records come back with their own ids, once', async () => {
  const before = (await handle('/api/expenses', { method: 'GET' })).length;
  const del = await handle('/api/expenses/delete', { method: 'POST', body: JSON.stringify({ ids: [2, 3] }) });
  assert.equal(del.deleted, 2);
  assert.deepEqual(del.rows.map((r) => r.id).sort(), [2, 3]);
  const r = await handle('/api/expenses/restore', { method: 'POST', body: JSON.stringify({ rows: del.rows }) });
  assert.equal(r.restored, 2);
  const again = await handle('/api/expenses/restore', { method: 'POST', body: JSON.stringify({ rows: del.rows }) });
  assert.equal(again.restored, 0); // tapping 復原 twice doesn't double them
  const after = await handle('/api/expenses', { method: 'GET' });
  assert.equal(after.length, before);
  assert.equal(after.find((e) => e.id === 3).category, '飲料');
});

test('stats: months with no record are no_data (not drawn as 0), planned months ahead with records are drawn', async () => {
  const today = db.today();
  const year = Number(today.slice(0, 4));
  db.insert('expenses', { date: `${year}-12-31`, type: 'expense', category: '其他', amount: 100, currency: 'TWD' }); // planned
  const s = await handle(`/api/expenses/stats?year=${year}`, { method: 'GET' });
  for (const m of s.months) assert.equal(m.no_data, !(m.income || m.expense), `${m.month} 月`);
  assert.equal(s.months[11].no_data, false);
  const empty = await handle('/api/expenses/stats?year=1990', { method: 'GET' });
  assert.ok(empty.months.every((m) => m.no_data));
});

test('monthToDate: this month so far against the same days of last month, never the whole of it', async () => {
  const { monthToDate } = await import('../js/server/expenses.js');
  const ex = (date, amount_twd, type = 'expense') => ({ date, amount_twd, type });
  const t = monthToDate([ex('2026-03-02', 100), ex('2026-03-20', 999), ex('2026-02-10', 40), ex('2026-02-11', 500), ex('2026-02-05', 7, 'income')], '2026-03-10');
  assert.deepEqual(t, { month: 3, from: '2026-03-01', to: '2026-03-10', income: 0, expense: 100, prev: { from: '2026-02-01', to: '2026-02-10', income: 7, expense: 40 } });
  assert.equal(monthToDate([], '2026-01-31').prev.from, '2025-12-01');
  assert.equal(monthToDate([], '2026-03-31').prev.to, '2026-02-28');
});

test('expensePeriod: totals, categories with their share, and what the period is compared with', async () => {
  const { expensePeriod } = await import('../js/server/spending.js');
  const month = (m, income, expense, cats = {}) => ({ month: m, income, expense, by_category: { income: {}, expense: cats }, no_data: !(income || expense) });
  const stats = {
    months: [month(1, 1000, 400, { 飲食: 300, 交通: 100 }), month(2, 2000, 600, { 飲食: 600 }), ...Array.from({ length: 10 }, (_, i) => month(i + 3, 0, 0))],
    prev_december: { income: 500, expense: 800 },
    to_date: { month: 2, income: 2000, expense: 150, prev: { income: 1000, expense: 100 } },
  };
  const jan = expensePeriod(stats, 1);
  assert.deepEqual(jan.categories.expense, [{ category: '飲食', amount: 300, share: 75 }, { category: '交通', amount: 100, share: 25 }]);
  assert.deepEqual([jan.net, jan.saving_rate, jan.prev.same_days, jan.prev.expense_change], [600, 60, false, -50]);
  const feb = expensePeriod(stats, 2); // still going: what is planned ahead stays out of the comparison
  assert.deepEqual([feb.expense, feb.prev.same_days, feb.prev.expense_change, feb.prev.net], [600, true, 50, 900]);
  assert.equal(expensePeriod(stats, 4).prev, null);
  assert.deepEqual(expensePeriod(stats, 0).average, { months: 2, income: 1500, expense: 500, net: 1000 });
});
