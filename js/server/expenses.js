// Income/expense entries, their TWD values and the 收支 page statistics.

import * as db from '../db.js';
import { route } from './router.js';
import { badRequest, body, cmp, daysInMonth, isDate, monthBack, saveSettingSet, settingSet, storedUSDTWDRate, toTWD, ymd } from './util.js';
import { fetchFxRate } from './market.js';
import { amountField, EXPENSE_CURRENCIES } from './amount.js';

export { EXPENSE_CURRENCIES }; // 收支 currencies live in amount.js (its currency symbols), shared from here as before
import { addDays } from './twr_calc.js';

/** Preset categories (add/edit dialog and AI import prompt); the first of each list is that type's default. */
export const EXPENSE_CATEGORIES = {
  expense: ['飲食', '飲料', '交通', '住房', '娛樂', '醫療', '日用品', '購物', '送禮', '其他支出'],
  income: ['薪資', '股利', '獎金', '其他收入'],
};

const CURRENCY_CODES = new Set(EXPENSE_CURRENCIES.map((c) => c.code));

/**
 * A record in TWD: amount × the rate saved with it (1 for TWD). Records from before fx_rate
 * existed have none: TWD as is, USD at the current USD/TWD setting.
 */
export function expenseTWD(e) {
  if (e.fx_rate > 0) return e.amount * e.fx_rate;
  return e.currency === 'USD' ? toTWD(e.amount, 'USD', storedUSDTWDRate()) : e.amount;
}

/**
 * Totals of a list of 收支 the page shows (search results, one day): count, income / expense in TWD,
 * the date range, and the top 3 expense categories (only when there are 2+ categories). The page
 * filters; the adding up is here, like every other number.
 */
export function expenseListSummary(records) {
  let income = 0, expense = 0, first = '', last = '';
  const byCat = new Map();
  for (const e of records) {
    if (e.type === 'income') income += e.amount_twd;
    else {
      expense += e.amount_twd;
      byCat.set(e.category || '', (byCat.get(e.category || '') || 0) + e.amount_twd);
    }
    if (e.date && (!first || e.date < first)) first = e.date;
    if (e.date > last) last = e.date;
  }
  const top = byCat.size > 1 ? [...byCat].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([category, amount]) => ({ category, amount })) : [];
  return { count: records.length, income, expense, first, last, top };
}

/**
 * The 收支 page's「最近 7 天」card: the `n` days ending on `to` (oldest first), each with its count and
 * TWD totals (expenseListSummary) and its records, days with nothing recorded included (count 0) so a missed day shows.
 */
export const recentDays = (records, to, n = 7) => dayTotals(records, addDays(to, -(n - 1)), to);

/**
 * 月曆 of one month: every day like recentDays, plus `level` 0–4, how much was spent next to the month's
 * middle spending day (half of it, one and a half times, three times), so one big bill doesn't make the rest look alike.
 */
export function monthDays(records, year, month) {
  const days = dayTotals(records, ymd(year, month, 1), ymd(year, month, daysInMonth(year, month)));
  const spent = days.map((d) => d.expense).filter((v) => v > 0).sort((a, b) => a - b);
  const middle = spent[Math.floor(spent.length / 2)];
  return days.map((d) => ({ ...d, level: !(d.expense > 0) ? 0 : 1 + [0.5, 1.5, 3].filter((k) => d.expense > k * middle).length }));
}

const USUAL_DAYS = 90;
const USUAL_TIMES = 4; // more than a monthly bill comes in 90 days: those are 每月固定 (recurring.js)
const USUAL_MAX = 6;

/**
 * 常用 in the 收支 dialog: what was recorded again and again in the last 90 days, the most often first:
 * [{ type, category, currency, note, amount }]. The same amount each time comes with it; a note whose amount
 * changes (午餐) has amount null, to be typed. #標籤 records never count (a trip is not a habit).
 */
export function usualItems(records, today, hidden = new Set()) {
  const since = addDays(today, -USUAL_DAYS);
  const groups = (list, keyOf) => {
    const out = new Map();
    for (const e of list) {
      const k = keyOf(e);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(e);
    }
    return [...out.values()].filter((g) => g.length >= USUAL_TIMES);
  };
  const type = (e) => (e.type === 'income' ? 'income' : 'expense');
  const what = (e) => [type(e), e.category, e.currency || 'TWD', String(e.note || '').trim().toLowerCase()].join('|');
  const recent = records.filter((e) => e.date > since && e.date <= today && e.category && e.amount > 0
    && !hidden.has(catKey(type(e), e.category)) && !noteTags(e.note).length);
  const same = groups(recent, (e) => `${what(e)}|${e.amount}`);
  const taken = new Set(same.flat());
  const vary = groups(recent.filter((e) => !taken.has(e) && String(e.note || '').trim()), what);
  const item = (g, amount) => ({
    type: type(g[0]), category: g[0].category, currency: g[0].currency || 'TWD', note: String(g[0].note || '').trim(), amount, count: g.length,
  });
  return [...same.map((g) => item(g, g[0].amount)), ...vary.map((g) => item(g, null))]
    .sort((a, b) => b.count - a.count).slice(0, USUAL_MAX);
}

/** Each day from `from` to `to`: { date, count, income, expense (TWD), records }. */
function dayTotals(records, from, to) {
  const byDay = new Map();
  for (const e of records) {
    if (!e.date || e.date < from || e.date > to) continue;
    if (!byDay.has(e.date)) byDay.set(e.date, []);
    byDay.get(e.date).push(e);
  }
  const out = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const records = byDay.get(date) || [];
    const { count, income, expense } = expenseListSummary(records);
    out.push({ date, count, income, expense, records });
  }
  return out;
}

/**
 * This month up to today against the same days of last month (a month in progress isn't compared with
 * a whole one): { month, from, to, income, expense, prev: { from, to, income, expense } }, TWD.
 * records: rows with { type, date, amount_twd }. 收支's summary and 總覽 › 本月收支 use it.
 */
export function monthToDate(records, today) {
  const [y, m, d] = today.split('-').map(Number);
  const [py, pm] = monthBack(today, 1);
  const sums = (from, to) => {
    const { income, expense } = expenseListSummary(records.filter((e) => e.date >= from && e.date <= to));
    return { from, to, income, expense };
  };
  return { month: m, ...sums(ymd(y, m, 1), today), prev: sums(ymd(py, pm, 1), ymd(py, pm, Math.min(d, daysInMonth(py, pm)))) };
}

export const expenseJSON = (e) => ({
  id: e.id, type: e.type, amount: e.amount, currency: e.currency, fx_rate: e.fx_rate, fx_pending: e.fx_pending,
  amount_twd: expenseTWD(e), category: e.category, note: e.note, date: e.date, created_at: e.created_at,
});

function list(req) {
  const q = req.query;
  const cat = q.get('category');
  const month = q.get('month');
  const from = q.get('from');
  const to = q.get('to');
  return db.where('expenses', (e) =>
    (!cat || e.category === cat) &&
    (!month || e.date.startsWith(month)) &&
    (!from || e.date >= from) &&
    (!to || e.date <= to))
    .sort((a, b) => cmp(b.date, a.date) || cmp(b.created_at, a.created_at))
    .map(expenseJSON);
}

/**
 * Validates input and fills defaults (type=expense, currency=TWD). fx_rate is 1 for TWD and 0
 * (= not known yet, see withFxRate) for a foreign record that didn't bring one. fx_pending = 1:
 * the rate is an offline estimate, replaced by the market rate once online (refreshPendingRates).
 */
export function normalizeExpense(e) {
  const currency = e.currency || 'TWD';
  const out = {
    type: e.type || 'expense',
    amount: amountField(e.amount, '金額'), // the form may send a sum like "120+85"
    currency,
    fx_rate: currency === 'TWD' ? 1 : Number(e.fx_rate) > 0 ? Number(e.fx_rate) : 0,
    fx_pending: currency !== 'TWD' && Number(e.fx_rate) > 0 && e.fx_pending ? 1 : 0,
    category: e.category || '',
    note: e.note || '',
    date: e.date || '',
  };
  if (out.type !== 'income' && out.type !== 'expense') throw badRequest('type must be income or expense');
  if (!(out.amount > 0)) throw badRequest('金額必須大於 0');
  if (!CURRENCY_CODES.has(out.currency)) throw badRequest(`不支援的幣別：${out.currency}`);
  if (!isDate(out.date)) throw badRequest('日期格式需為 YYYY-MM-DD');
  return out;
}

/** The newest market rate already saved for `currency` (USD: the settings rate if none): { rate, date } or null. */
function lastKnownRate(currency) {
  let best = null;
  for (const e of db.all('expenses')) {
    if (e.currency === currency && e.fx_rate > 0 && !e.fx_pending && (!best || e.date > best.date)) best = { rate: e.fx_rate, date: e.date };
  }
  return best || (currency === 'USD' ? { rate: storedUSDTWDRate(), date: '' } : null);
}

/**
 * Market rate of `currency` on `date`: { rate, date, estimated? }. Offline (no market data) it is
 * the last known rate, marked estimated; with no rate ever saved the user has to type one.
 */
export async function rateFor(currency, date) {
  try {
    return await fetchFxRate(currency, date);
  } catch (err) {
    const known = lastKnownRate(currency);
    if (!known) throw badRequest(`${err.message}（第一次記 ${currency} 需要連網，或手動填寫匯率）`);
    return { ...known, estimated: true };
  }
}

/** A foreign record without a rate gets its date's market rate, or an estimate to fix later when offline. */
export async function withFxRate(e) {
  if (e.fx_rate > 0) return e;
  const r = await rateFor(e.currency, e.date);
  return { ...e, fx_rate: r.rate, fx_pending: r.estimated ? 1 : 0 };
}

/** Estimated rates → market rates, once there is market data again (stops at the first failure: still offline). */
async function refreshPendingRates() {
  let updated = 0;
  for (const e of db.where('expenses', (x) => x.fx_pending)) {
    let r;
    try {
      r = await fetchFxRate(e.currency, e.date);
    } catch {
      break;
    }
    db.update('expenses', e.id, { fx_rate: r.rate, fx_pending: 0 });
    updated++;
  }
  return { updated };
}

// ---------------------------------------------------------------- #tags
// "#日本2026" in the note groups records (a trip, a project). Phone keyboards often type the
// full-width ＃; both count. A tag ends at a space or punctuation ("（#日本2026）" is #日本2026). A
// half-width # right after a letter isn't one ("咖啡店#信義店" pasted from a card statement), unless that is
// another tag ("#日本#出差"); the full-width ＃ is only typed on purpose, so it always counts ("拉麵＃日本").
// Shared with the page (main.js puts these on window): the list, search and the dialog's chips.

const TAG_CHAR = String.raw`[^\s#＃,，、。.;；:：!！?？()（）[\]【】「」『』《》<>"'“”]`;
export const TAG_RE = new RegExp(String.raw`(?:(?<![\p{L}\p{N}])[#＃]|(?<=[#＃]${TAG_CHAR}+)[#＃]|＃)(${TAG_CHAR}+)`, 'gu');
export const noteTags = (note) => [...String(note || '').matchAll(TAG_RE)].map((m) => `#${m[1]}`);

// Tags the user stopped the dialog from suggesting (✕ on a chip): lower-case, a JSON array in the
// synced setting, so every device stops suggesting them. The records keep their tags.
const HIDDEN_TAGS = 'hidden_tags';

export const hiddenTags = () => settingSet(HIDDEN_TAGS);

const setHiddenTags = (set) => saveSettingSet(HIDDEN_TAGS, set);

/** A new record with a hidden tag means it's in use again: suggest it again. Every create path calls this. */
export function unhideNoteTags(note) {
  const hidden = hiddenTags();
  const n = hidden.size;
  for (const t of noteTags(note)) hidden.delete(t.toLowerCase());
  if (hidden.size !== n) setHiddenTags(hidden);
}

function hideTag(req) {
  const [tag] = noteTags(body(req)?.tag);
  if (!tag) throw badRequest('沒有標籤');
  const hidden = hiddenTags();
  setHiddenTags(hidden.add(tag.toLowerCase()));
  return { hidden: [...hidden] };
}

// ---------------------------------------------------------------- categories: merge, hide

// Category chips the user turned off (a preset they never use, or one merged away), synced like
// hidden_tags: a JSON list of "type:name". Recording with one again (a new record, an AI import)
// brings it back.
const HIDDEN_CATEGORIES = 'hidden_categories';
const catKey = (type, name) => `${type === 'income' ? 'income' : 'expense'}:${name}`;

export const hiddenCategories = () => settingSet(HIDDEN_CATEGORIES);

const setHiddenCategories = (set) => saveSettingSet(HIDDEN_CATEGORIES, set);

export function unhideCategory(type, name) {
  const hidden = hiddenCategories();
  if (hidden.delete(catKey(type, name))) setHiddenCategories(hidden);
}

/** Every category of each type (presets + used), with how many records use it: 設定 › 收支分類. */
export function categoryList() {
  const hidden = hiddenCategories();
  const out = {};
  for (const type of ['expense', 'income']) {
    const counts = new Map(EXPENSE_CATEGORIES[type].map((c) => [c, 0]));
    for (const e of db.all('expenses')) {
      if ((e.type === 'income' ? 'income' : 'expense') !== type || !e.category) continue;
      counts.set(e.category, (counts.get(e.category) || 0) + 1);
    }
    out[type] = [...counts].map(([name, count]) => ({
      name, count, preset: EXPENSE_CATEGORIES[type].includes(name), hidden: hidden.has(catKey(type, name)),
    })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }
  return out;
}

/** Move every record of one category to another (the merged-away chip is hidden). { moved }. */
function mergeCategory(req) {
  const { type, from, to } = body(req) || {};
  const t = type === 'income' ? 'income' : 'expense';
  const src = String(from || '').trim();
  const dst = String(to || '').trim();
  if (!src || !dst) throw badRequest('請選擇要合併的分類');
  if (src === dst) throw badRequest('不能合併到同一個分類');
  const moved = db.updateWhere('expenses', (e) => (e.type === 'income' ? 'income' : 'expense') === t && e.category === src, { category: dst });
  const hidden = hiddenCategories();
  hidden.add(catKey(t, src));
  hidden.delete(catKey(t, dst));
  setHiddenCategories(hidden);
  return { moved };
}

function hideCategory(req) {
  const { type, name, hidden: hide } = body(req) || {};
  if (!String(name || '').trim()) throw badRequest('沒有分類');
  const hidden = hiddenCategories();
  const k = catKey(type, String(name).trim());
  if (hide === false) hidden.delete(k); else hidden.add(k);
  setHiddenCategories(hidden);
  return { hidden: [...hidden] };
}

async function create(req) {
  const e = await withFxRate(normalizeExpense(body(req)));
  const row = db.insert('expenses', e);
  unhideNoteTags(e.note);
  unhideCategory(e.type, e.category);
  return { id: row.id, ...e, created_at: '' };
}

async function updateExpense(req) {
  const e = await withFxRate(normalizeExpense(body(req)));
  db.update('expenses', req.params.id, e);
  return { status: 'updated' };
}

function remove(req) {
  db.remove('expenses', req.params.id);
  return { status: 'deleted' };
}

/** 收支明細 › 選取刪除: { ids } */
function removeMany(req) {
  const ids = new Set((body(req).ids || []).map(Number));
  if (!ids.size) throw badRequest('沒有選取任何紀錄');
  const rows = db.takeWhere('expenses', (e) => ids.has(Number(e.id))); // the page can put them back (復原)
  return { status: 'deleted', deleted: rows.length, rows };
}

/** 復原 a delete: the deleted records back with their own ids (any already back are skipped). */
function restoreMany(req) {
  const rows = body(req).rows || [];
  if (!rows.length) throw badRequest('沒有可以復原的紀錄');
  return { restored: db.insertMissing('expenses', rows).length };
}

function yearParam(req) {
  const ys = req.query.get('year');
  return ys && /^-?\d+$/.test(ys) ? Number(ys) : new Date().getFullYear();
}

/**
 * Actual totals of one year in TWD (expenseTWD), index 0 = January:
 * { income, expense, byCategory: { income: {cat: amt}, expense: {cat: amt} } }.
 * Anything not 'income' counts as expense; an empty category stays '' (the UI labels it).
 */
function monthlyActuals(year) {
  const months = Array.from({ length: 12 }, () => ({ income: 0, expense: 0, count: 0, byCategory: { income: {}, expense: {} } }));
  for (const e of db.where('expenses', (e) => e.date.startsWith(`${year}-`))) {
    const m = Number(e.date.slice(5, 7));
    if (!(m >= 1 && m <= 12)) continue;
    const type = e.type === 'income' ? 'income' : 'expense';
    const v = expenseTWD(e);
    const slot = months[m - 1];
    const cat = e.category;
    slot[type] += v;
    slot.count++;
    slot.byCategory[type][cat] = (slot.byCategory[type][cat] || 0) + v;
  }
  return months;
}

/** Year of the oldest record (null when there are none), so the year pickers reach it. */
function firstYear() {
  let first = '';
  for (const e of db.all('expenses')) if (e.date && (!first || e.date < first)) first = e.date;
  return first ? Number(first.slice(0, 4)) : null;
}

/**
 * Per-month income/expense and category sums for the 收支 page charts. no_data: a month with no record
 * at all, past or ahead (the chart leaves it out instead of drawing 0). to_date:
 * monthToDate, this year only.
 */
function getStats(req) {
  const year = yearParam(req);
  const actuals = monthlyActuals(year);
  const months = actuals.map((a, i) => ({
    month: i + 1,
    income: a.income,
    expense: a.expense,
    by_category: a.byCategory,
    no_data: !a.count, // a month ahead with planned records is drawn (they're in the totals too)
  }));
  const dec = monthlyActuals(year - 1)[11];
  const today = db.today();
  const recent = `${year - 1}-12-01`; // January is compared with last December
  const to_date = today.startsWith(`${year}-`)
    ? monthToDate(db.where('expenses', (e) => e.date >= recent && e.date <= today).map(expenseJSON), today) : null;
  return { year, months, prev_december: { income: dec.income, expense: dec.expense }, to_date, first_year: firstYear() };
}

route('GET', '/api/expenses', list);
route('POST', '/api/expenses', create);
route('PUT', '/api/expenses/{id}', updateExpense);
route('DELETE', '/api/expenses/{id}', remove);
route('POST', '/api/expenses/delete', removeMany);
route('POST', '/api/expenses/restore', restoreMany);
route('GET', '/api/expenses/stats', getStats);
route('GET', '/api/expenses/usual', () => usualItems(db.all('expenses'), db.today(), hiddenCategories()));
route('GET', '/api/expenses/hidden-tags', () => [...hiddenTags()]);
route('POST', '/api/expenses/hide-tag', hideTag);
route('GET', '/api/expenses/categories', categoryList);
route('POST', '/api/expenses/merge-category', mergeCategory);
route('POST', '/api/expenses/hide-category', hideCategory);
// Market rate for the add/edit dialog: ?currency=JPY&date=YYYY-MM-DD -> { rate, date }
route('GET', '/api/expenses/fx', (req) => {
  const currency = req.query.get('currency');
  const date = req.query.get('date');
  if (!CURRENCY_CODES.has(currency) || currency === 'TWD') throw badRequest('不支援的幣別');
  if (!isDate(date)) throw badRequest('日期格式需為 YYYY-MM-DD');
  return rateFor(currency, date);
});
route('POST', '/api/expenses/refresh-fx', refreshPendingRates);
