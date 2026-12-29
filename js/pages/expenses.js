// 收支頁：月份、摘要、分類排行、圖表、明細（最近 7 天和每月固定在 expense-recent.js，跟平常比在 expense-insights.js）。

import { editExpense, openExpenseModal } from './expense-form.js';
import { renderInsights, usualRange } from './expense-insights.js';
import { renderRecentDays, renderRecurring } from './expense-recent.js';
import { TAG_RE, expenseListSummary, monthDays, noteTags } from '../server/expenses.js';
import { expensePeriod } from '../server/spending.js';
import { onAction } from '../ui/actions.js';
import { axisSteps, seriesColor, wanTick } from '../ui/charts.js';
import { searchWords } from '../ui/controls.js';
import { MASK, api, catDisplay, catLabel, changePct, dayLabel, debounce, escapeAttr, escapeHtml, expAmountCell, expCurrency, fmtNum, fmtPL, fmtTWD, fullDate, plSpan, privacyOn, rateText, setStat, sharePct, shortDate, toast, todayStr } from '../ui/core.js';
import { undoToast } from '../ui/lists.js';
import { ListSelect, confirmOver, onRowOpen } from '../ui.js';

/** Years from next year back to `startYear` (a rebuild keeps the current choice). */
export function initYearSelector(id, startYear = 2020) {
  const select = document.getElementById(id);
  if (!select) return;
  const currentYear = new Date().getFullYear();
  const chosen = Number(select.value) || currentYear;
  select.innerHTML = '';
  for (let y = currentYear + 1; y >= startYear; y--) {
    const opt = document.createElement('option');
    opt.value = y;
    opt.textContent = y + '\u5E74';
    if (y === chosen) opt.selected = true;
    select.appendChild(opt);
  }
}

/** The 收支 year picker reaches back to the oldest record (rebuilt only when that changes). */
let _expStartYear = 2020;
function setExpenseStartYear(firstYear) {
  const start = Math.min(2020, firstYear || 2020);
  if (start === _expStartYear) return;
  _expStartYear = start;
  initYearSelector('exp-year-filter', start);
}

/** Note text with its #tags as tappable chips (inside the row button: the tap searches instead of editing). */
export function noteHTML(note) {
  note = String(note || '');
  let html = '', last = 0;
  for (const m of note.matchAll(TAG_RE)) {
    html += escapeHtml(note.slice(last, m.index)) +
      `<span class="e-tag" data-tag="#${escapeAttr(m[1])}" data-action="search-tag" title="看這個標籤的所有紀錄">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return html + escapeHtml(note.slice(last));
}

/** Tapping a tag: the whole trip, so a category picked in the ranking is cleared too. */
function searchExpenseTag(event, tag) {
  event.stopPropagation();
  const input = document.getElementById('exp-search');
  input.value = tag;
  if (_expCatFilter !== null) setCategoryFilter(null); // renders the table too
  else renderExpenseTable(expMonth());
  input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// --- 收支 page: period summary, category ranking, monthly chart, records table ---

let _expAutoMonth = true;      // first load / a year change picks the latest month that has data
function onExpYearChange() {
  _expAutoMonth = true;
  loadExpenseStats();
}

/** [oldest, newest] year a year dropdown offers (initYearSelector lists them newest first). */
const yearBounds = (select) => [Number(select.options[select.options.length - 1].value), Number(select.options[0].value)];

/** The 收支 period one step away: next/previous month (crossing years), or year when 全年 (m = 0); null past the ends. */
function nextExpPeriod(delta) {
  const [min, max] = yearBounds(document.getElementById('exp-year-filter'));
  let y = expYear();
  let m = expMonth();
  if (m === 0) y += delta;
  else {
    m += delta;
    if (m < 1) { m = 12; y--; }
    if (m > 12) { m = 1; y++; }
  }
  return y < min || y > max ? null : { y, m };
}

function stepExpPeriod(delta) {
  const next = nextExpPeriod(delta);
  if (!next) return;
  document.getElementById('exp-month-filter').value = String(next.m);
  if (next.y === expYear()) { renderExpensePage(); return; }
  document.getElementById('exp-year-filter').value = String(next.y);
  _expAutoMonth = false; // keep the month we stepped to (also 全年, unlike picking a year from the list)
  loadExpenseStats();
}

let _expCatType = 'expense';   // category ranking shows expense or income
let _expCatFilter = null;      // raw category clicked in the ranking ('' = 未分類); null = no filter
let _expStats = null;          // /api/expenses/stats of the selected year
let _expPeriod = null;         // expensePeriod(): the selected month (or year) of it
let _expInsights = null;       // /api/expenses/insights of the selected period (spending.js)
export let _expAll = [];              // /api/expenses
export const setExpAll = (list) => { _expAll = list; }; // the 記帳 window loaded them itself (expense-form.js)

export function initMonthSelector() {
  const select = document.getElementById('exp-month-filter');
  select.innerHTML = '<option value="0">全年</option>' +
    Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月</option>`).join('');
  select.value = String(new Date().getMonth() + 1);
}

const expYear = () => Number(document.getElementById('exp-year-filter').value) || new Date().getFullYear();
const expMonth = () => Number(document.getElementById('exp-month-filter').value) || 0; // 0 = whole year

/** Records (all years) + the selected year's stats; after a record changes. */
export async function loadExpenses() {
  try {
    // Offline estimates → market rates when there's a connection (a no-op otherwise)
    if (_expAll.some(e => e.fx_pending) || !_expAll.length) await api('/api/expenses/refresh-fx', { method: 'POST' }).catch(() => {});
    const expenses = await api('/api/expenses');
    _expAll = Array.isArray(expenses) ? expenses : [];
    renderRecentDays();
  } catch (err) {
    toast('載入收支資料失敗: ' + err.message, 'error');
    return;
  }
  await Promise.all([renderRecurring(), loadExpenseStats()]);
}

// Back online with offline-estimated rates on screen: fetch the market rates
window.addEventListener('online', () => {
  if (document.body.dataset.tab === 'expenses' && _expAll.some(e => e.fx_pending)) loadExpenses();
});

// Swipe left / right on the 收支 page = next / previous month (same as › ‹). Ignored when the swipe
// starts on a control or something that scrolls sideways itself, or at the screen edge (back gesture).
(function initExpenseSwipe() {
  const page = document.getElementById('tab-expenses');
  let start = null;
  page.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const edge = t.clientX < 24 || t.clientX > window.innerWidth - 24;
    start = e.touches.length === 1 && !edge && !e.target.closest('input, select, textarea, button:not(.cal-day), .chart-type-toggle, .table-wrap, .modal')
      ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
  }, { passive: true });
  page.addEventListener('touchend', (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const quick = Date.now() - start.at < 600;
    start = null;
    if (quick && Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) stepExpPeriod(dx < 0 ? 1 : -1);
  }, { passive: true });
})();

/** Only the selected year's stats (records don't depend on the year); the latest call wins when years change quickly. */
let _expStatsSeq = 0;
async function loadExpenseStats() {
  const seq = ++_expStatsSeq;
  try {
    const stats = await api(`/api/expenses/stats?year=${expYear()}`);
    if (seq !== _expStatsSeq) return;
    _expStats = stats;
    setExpenseStartYear(stats.first_year);
    if (_expAutoMonth) {
      _expAutoMonth = false;
      const withData = stats.months.filter(m => !m.no_data).map(m => m.month);
      if (withData.length && !withData.includes(expMonth())) {
        document.getElementById('exp-month-filter').value = String(Math.max(...withData));
      }
    }
    renderExpensePage();
  } catch (err) {
    toast('載入收支資料失敗: ' + err.message, 'error');
  }
}

/**
 * Everything below the period selector from the cached year's stats, right away; then this period's
 *「跟過去的自己比」(spending.js), which also adds the lines under the ranking.
 */
let _expInsightSeq = 0;
export async function renderExpensePage() {
  if (!_expStats) return; // not loaded yet
  const year = expYear();
  const month = expMonth();
  if (_expInsights && (_expInsights.year !== year || _expInsights.month !== month)) _expInsights = null; // another period's
  document.getElementById('exp-prev').disabled = !nextExpPeriod(-1);
  document.getElementById('exp-next').disabled = !nextExpPeriod(1);
  _expPeriod = expensePeriod(_expStats, month); // js/server/spending.js
  renderExpenseSummary(_expPeriod);
  renderCategoryRank();
  renderMonthlyChart(_expStats, month);
  renderCalendar(year, month);
  renderExpenseTable(month);
  const seq = ++_expInsightSeq;
  const insights = await api(`/api/expenses/insights?year=${year}&month=${month}`).catch(() => null);
  if (seq !== _expInsightSeq) return; // the period changed meanwhile
  _expInsights = insights;
  renderInsights(insights);
  renderCategoryRank();
}

// --- 月曆 of the selected month: what each day came to; a tap shows that day's records under it ---
let _expCal = [];
let _expCalDay = ''; // the day shown; '' = none

/** Short enough for a phone's seven columns: 1,250, 1.8萬. */
const calAmount = (v) => (privacyOn() ? MASK : Math.round(v) < 10000 ? fmtNum(v) : `${+(v / 10000).toFixed(v < 100000 ? 1 : 0)}萬`);

function renderCalendar(year, month) {
  document.getElementById('exp-cal-card').hidden = !month; // 全年
  if (!month) return;
  const today = todayStr();
  _expCal = monthDays(_expAll, year, month); // js/server/expenses.js
  if (!_expCal.some(d => d.date === _expCalDay)) _expCalDay = ''; // another month; today's records are already in 最近 7 天
  document.getElementById('exp-cal-title').textContent = `${month} 月每日收支`;
  const first = new Date(year, month - 1, 1).getDay();
  document.getElementById('exp-cal').innerHTML = [...'日一二三四五六'].map(w => `<span class="cal-wd" aria-hidden="true">${w}</span>`).join('')
    + _expCal.map((d, i) => {
      const tip = escapeAttr(`${dayLabel(d.date)} ${countTotals(d) || '沒有紀錄'}`);
      return `<button type="button" class="cal-day${d.date === today ? ' today' : ''}" data-date="${d.date}" data-level="${d.level}"${i ? '' : ` style="grid-column:${first + 1}"`}
        title="${tip}" aria-label="${tip}" data-action="pick-calendar-day"><span class="cal-box"><b>${i + 1}</b>
        <small>${d.expense ? calAmount(d.expense) : ''}</small><small class="cal-in">${d.income ? `+${calAmount(d.income)}` : ''}</small></span></button>`;
    }).join('');
  pickCalendarDay(_expCalDay);
}

function pickCalendarDay(date) {
  _expCalDay = date;
  const day = _expCal.find(d => d.date === date);
  document.querySelectorAll('#exp-cal .cal-day').forEach(b => {
    b.classList.toggle('active', b.dataset.date === date);
    b.setAttribute('aria-pressed', b.dataset.date === date);
  });
  const add = document.getElementById('exp-cal-add');
  add.hidden = !day;
  if (day) document.getElementById('exp-cal-add-label').textContent = `記 ${shortDate(date)}`;
  document.getElementById('exp-cal-detail').innerHTML = !day ? '<p class="form-hint chart-note">點一天，看那天的紀錄。</p>'
    : `<div class="exp-day"><span>${dayLabel(date)}</span><span>${day.count > 1 ? countTotals(day) : ''}</span></div>${
      day.records.map(e => expRowHTML(e, noteHTML(e.note))).join('') || '<div class="empty-state">這天沒有紀錄</div>'}`;
}

onRowOpen(document.getElementById('exp-cal-detail'), id => editExpense(Number(id)));

/** 收入、支出、結餘、儲蓄率: a month against last month (its same days while this month is going), a year's monthly average. */
function renderExpenseSummary(p) {
  const { prev, average: avg } = p;
  const last = prev?.same_days ? '上月同期' : '上月';
  const sub = (type) => {
    const change = prev?.[`${type}_change`];
    if (change != null) return `比${last} ${changePct(change)}`;
    return avg ? `月平均 ${fmtTWD(avg[type])}` : '';
  };
  setStat('exp-sum-income', fmtTWD(p.income), sub('income'));
  setStat('exp-sum-expense', fmtTWD(p.expense), sub('expense'));
  setStat('exp-sum-net', plSpan(p.net, fmtPL), prev ? `${last} ${fmtPL(prev.net)}` : avg ? `月平均 ${fmtPL(avg.net)}` : '');
  setStat('exp-sum-rate', plSpan(p.saving_rate, rateText),
    prev?.saving_rate != null ? `${last} ${rateText(prev.saving_rate)}` : avg ? `${avg.months} 個月有紀錄` : '');
}

function renderCategoryRank() {
  const month = expMonth();
  const rows = _expPeriod.categories[_expCatType];
  const el = document.getElementById('exp-cat-list');
  document.getElementById('exp-cat-note').textContent = month && _expInsights?.base
    ? '點分類看它的明細；長條上的細線是你平常一個月花多少。' : '點分類看它的明細。';
  if (!rows.length) {
    el.innerHTML = `<p class="empty-state">這段期間沒有${_expCatType === 'income' ? '收入' : '支出'}紀錄</p>`;
    return;
  }
  const max = rows[0].amount;
  const info = new Map((_expInsights?.categories || []).filter(c => c.type === _expCatType).map(c => [c.category, c]));
  el.style.setProperty('--cat-color', seriesColor(_expCatType));
  el.innerHTML = rows.map(({ category: c, amount: v, share }) => {
    const ins = info.get(c);
    const base = ins?.base?.kind === 'regular'
      ? `<i class="cat-base" style="left:${Math.min(100, ins.base.median / max * 100).toFixed(1)}%"></i>` : '';
    return `
    <button type="button" class="cat-row${c === _expCatFilter ? ' active' : ''}" data-cat="${escapeAttr(c)}" data-action="category-row">
      <span class="cat-name">${escapeHtml(catDisplay(c))}</span>
      <span class="source-bar cat-track"><span style="width:${(v / max * 100).toFixed(1)}%"></span>${base}</span>
      <span class="cat-amt">${fmtTWD(v)}</span>
      <span class="cat-pct">${sharePct(share)}</span>
      ${catRowSub(ins, month)}
    </button>`;
  }).join('');
}

/**
 * The small line under a ranking row: records, and what this period is compared with — 平常 for a
 * month, the same days of last year for a year (spending.js; #標籤 records are left out of both).
 */
function catRowSub(c, month) {
  if (!c) return '';
  const parts = [`${c.count} 筆`];
  if (month && c.base) {
    parts.push(c.base.kind === 'regular' ? `平常 ${usualRange(c.base)}` : `偶發，${c.base.months} 個月中 ${c.base.active} 個月有`);
  } else if (!month && _expInsights.prev) {
    parts.push(c.prev ? `去年同期 ${fmtTWD(c.prev)}（${changePct(c.change)}）` : '去年同期沒有');
  } else if (c.count > 1) {
    parts.push(`每筆 ${fmtTWD(c.amount / c.count)}`);
  }
  if (c.amount > c.plain) parts.push(c.plain ? `含 #標籤 ${fmtTWD(c.amount - c.plain)}` : '都是 #標籤');
  if (c.yearly) parts.push(`去年同月 ${fmtTWD(c.yearly)}`);
  const flag = c.high ? '<span class="cat-flag">高於平常</span>' : c.streak ? `<span class="cat-flag">連續 ${c.streak} 個月偏高</span>`
    : c.yearly ? '<span class="cat-flag cat-flag-calm">每年這時候</span>' : '';
  return `<span class="cat-sub">${flag}${parts.join(' · ')}</span>`;
}

function renderMonthlyChart(stats, month) {
  document.getElementById('exp-monthly-note').textContent = stats.months.some(m => !m.no_data)
    ? '點長條看那個月。沒有紀錄的月份不畫；外幣依記帳時的匯率換算。' : '這一年還沒有紀錄。';
  // No record / still ahead: a gap, not 0. The selected month stays solid, the others fade.
  const steps = axisSteps(Math.max(...stats.months.flatMap(m => (m.no_data ? [0] : [m.income, m.expense]))));
  const top = steps.at(-1) || 1;
  const bar = (v, name) => `<i style="height:${Math.max(v, 0) / top * 100}%;background:var(--series-${name})"></i>`;
  document.getElementById('chart-exp-monthly').innerHTML = `
    <div class="mb-grid" aria-hidden="true">${steps.map(v => `<span style="bottom:${v / top * 100}%">${wanTick(v)}</span>`).join('')}</div>
    <div class="mb-months">${stats.months.map(m => `<div data-month="${m.month}" class="${month && m.month !== month ? 'mb-faded' : ''}"
      title="${m.month}月${m.no_data ? '沒有紀錄' : `&#10;收入 ${fmtTWD(m.income)}&#10;支出 ${fmtTWD(m.expense)}&#10;結餘 ${fmtPL(m.income - m.expense)}`}">
      <div class="mb-bars">${m.no_data ? '' : bar(m.income, 'income') + bar(m.expense, 'expense')}</div><small>${m.month}<span>月</span></small></div>`).join('')}</div>`;
}

document.getElementById('chart-exp-monthly').addEventListener('click', e => {
  const month = e.target.closest('[data-month]')?.dataset.month;
  if (!month) return;
  document.getElementById('exp-month-filter').value = month;
  renderExpensePage();
});

function setCategoryType(type) {
  _expCatType = type;
  document.querySelectorAll('[data-cat-type]').forEach(b => b.classList.toggle('active', b.dataset.catType === type));
  document.getElementById('exp-cat-title').textContent = type === 'income' ? '收入分類' : '支出分類';
  if (_expPeriod) renderCategoryRank();
}

/** Show only one category's records (null = all). */
function setCategoryFilter(cat) {
  _expCatFilter = cat;
  const chip = document.getElementById('exp-cat-chip');
  chip.hidden = _expCatFilter === null;
  chip.textContent = chip.hidden ? '' : `${catLabel(_expCatFilter)} ✕`;
  if (!_expPeriod) return;
  renderCategoryRank();
  renderExpenseTable(expMonth());
}

/**
 * Tapping a category (the ranking, or a line of「跟平常比」): its records of this period, and the list is
 * brought into view when it isn't (phones: it's far below). A search looks at every year, so it ends here.
 */
function showCategoryRecords(cat, type = 'expense') {
  if (_expCatType !== type) setCategoryType(type);
  document.getElementById('exp-search').value = '';
  setCategoryFilter(cat);
  const card = document.getElementById('exp-card');
  const { top } = card.getBoundingClientRect();
  if (cat !== null && (top < 0 || top > innerHeight * 0.6)) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** The search box re-renders once typing pauses (the list can be every record). */
const onExpenseSearch = debounce(() => renderExpenseTable(expMonth()));

/**
 * Search: every word must appear in the note, category or currency (code / name / aliases), or equal the
 * amount; a #word must be one of the note's tags (#日本 doesn't match #日本2026 or a note just saying 日本).
 */
function expenseMatches(e, words) {
  const c = expCurrency(e.currency);
  const text = [e.note, catLabel(e.category), c.code, c.symbol, c.name, ...c.aliases].join(' ').toLowerCase();
  let tags; // parsed only for a #word
  return words.every(w => (/^[#＃]./.test(w)
    ? (tags ??= noteTags(e.note).map(t => t.toLowerCase())).includes(`#${w.slice(1)}`)
    : text.includes(w) || Number(w.replace(/,/g, '')) === e.amount));
}

/**
 * Search results summary: count and totals, the date range (2026/11/27–12/10) and, when the spending
 * has several categories, the top three ("住宿 NT$ 20,000 · 餐飲 NT$ 8,000 · 交通 NT$ 5,000").
 */
function searchSummaryHTML(records) {
  if (!records.length) return '找到 0 筆';
  const sum = expenseListSummary(records); // js/server/expenses.js
  const { first, last } = sum;
  let range = fullDate(first);
  if (last !== first) range += `–${last.startsWith(first.slice(0, 4)) ? shortDate(last) : fullDate(last)}`;
  const top = sum.top.map(t => `${escapeHtml(catLabel(t.category))} ${fmtTWD(t.amount)}`).join(' · ');
  return `<div>${[`找到 ${countTotals(sum)}`, range].join(' · ')}</div>${top ? `<div>${top}</div>` : ''}`;
}

/** Income / expense totals in TWD: "收入 +NT$ 1,500 · 支出 NT$ 1,283" (parts with nothing are left out). sum: expenseListSummary. */
function expTotals({ income, expense }) {
  return [income ? `收入 +${fmtTWD(income)}` : '', expense ? `支出 ${fmtTWD(expense)}` : ''].filter(Boolean).join(' · ');
}

/** "4 筆 · 支出 NT$ 530" ('' for none). sum: expenseListSummary. */
export const countTotals = (sum) => sum.count ? [`${sum.count} 筆`, expTotals(sum)].filter(Boolean).join(' · ') : '';

/** One 收支 row (category, note / meta, amount); tap = edit, or pick while `select` (a ListSelect) is on. */
export function expRowHTML(e, meta, select = null) {
  return `
      <button type="button" class="exp-row exp-${e.type || 'expense'}${select ? select.rowClass(e.id) : ''}" data-sel="${e.id}" aria-label="${select?.on ? '勾選' : '編輯'} ${escapeAttr(catLabel(e.category))}">
        <span class="sel-box"></span>
        <span class="e-cat">${escapeHtml(catDisplay(e.category))}${meta ? `<span class="e-meta">${meta}</span>` : ''}</span>
        <span class="e-amt">${expAmountCell(e)}</span>
      </button>`;
}

/**
 * The 收支明細 list: the selected month / year, or every record matching the search box. By date:
 * grouped by day (header: date, weekday, the day's totals); by amount: one list, largest first, the
 * date under the category. Each row: category with note, amount; tap to edit.
 */
function renderExpenseTable(month) {
  const prefix = month ? `${expYear()}-${String(month).padStart(2, '0')}` : String(expYear());
  const words = searchWords('exp-search');
  const filtered = _expAll.filter(e => e.date && (words.length ? expenseMatches(e, words) : e.date.startsWith(prefix)) &&
    (_expCatFilter === null || (e.category || '') === _expCatFilter));
  const summary = document.getElementById('exp-search-summary');
  summary.innerHTML = words.length ? searchSummaryHTML(filtered) : _expCatFilter === null ? '' : countTotals(expenseListSummary(filtered));
  expSelect.list(filtered);
  const list = document.getElementById('expense-list');
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">${words.length ? '找不到符合的紀錄' : month ? '這個月尚無紀錄' : '此年度尚無紀錄'}</div>`;
    return;
  }
  const dateText = (date) => `${words.length ? `${date.slice(0, 4)}/` : ''}${dayLabel(date)}`;
  const row = (e, meta) => expRowHTML(e, meta, expSelect);
  if (document.getElementById('exp-sort').value === 'amount') {
    list.innerHTML = filtered.sort((a, b) => b.amount_twd - a.amount_twd)
      .map(e => row(e, [escapeHtml(dateText(e.date)), noteHTML(e.note)].filter(Boolean).join(' · '))).join('');
    return;
  }
  const days = new Map(); // date -> records, newest first (the API's order)
  for (const e of filtered) {
    if (!days.has(e.date)) days.set(e.date, []);
    days.get(e.date).push(e);
  }
  list.innerHTML = [...days].map(([date, recs]) => `
      <div class="exp-day"><span>${dateText(date)}</span><span>${recs.length > 1 ? expTotals(expenseListSummary(recs)) : ''}</span></div>` +
    recs.map(e => row(e, noteHTML(e.note))).join('')).join('');
}

const expSelect = new ListSelect('exp-card', {
  render: () => renderExpenseTable(expMonth()),
  open: (id) => editExpense(Number(id)),
  async remove(picked) {
    const totals = expTotals(expenseListSummary(picked));
    if (!(await confirmOver({ title: `刪除這 ${picked.length} 筆收支？`, items: totals ? [totals] : [], confirm: '刪除', danger: true }))) return false;
    const result = await api('/api/expenses/delete', { method: 'POST', body: JSON.stringify({ ids: picked.map(e => e.id) }) });
    undoToast(`已刪除 ${result.deleted} 筆紀錄`, { path: '/api/expenses/restore', rows: result.rows, noun: '紀錄', reload: loadExpenses });
    loadExpenses();
  },
});

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'search-tag': (el, e) => searchExpenseTag(e, el.dataset.tag),
  'pick-calendar-day': (el) => pickCalendarDay(el.dataset.date),
  'new-expense-calendar-day': () => openExpenseModal(_expCalDay),
  'category-row': (el) => showCategoryRecords(el.classList.contains('active') ? null : el.dataset.cat, _expCatType),
  'show-category': (el) => showCategoryRecords(el.dataset.cat),
  'category-type': (el) => setCategoryType(el.dataset.catType),
  'clear-category-filter': () => setCategoryFilter(null),
  'step-exp-period': (el) => stepExpPeriod(Number(el.dataset.step)),
  'exp-year-change': () => onExpYearChange(),
  'expense-search': () => onExpenseSearch(),
  'render-expense-table': () => renderExpenseTable(expMonth()),
  'render-expense-page': () => renderExpensePage(),
});
