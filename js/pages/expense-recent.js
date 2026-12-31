// 收支頁最上面，跟選的月份無關：最近 7 天、每月固定還沒記的。

import { editExpense, fillExpenseForm, openExpenseModal, resetExpenseForm, showExpenseModal } from './expense-form.js';
import { _expAll, countTotals, expRowHTML, noteHTML } from './expense-records.js';
import { recentDays } from '../server/expenses.js';
import { onAction } from '../ui/actions.js';
import { api, applyIcons, catDisplay, dayLabel, esc, fmtNum, fmtTWD, plClass, shortDate, toast, todayStr, weekdayChar } from '../ui/core.js';
import { goToTab } from '../ui/nav.js';
import { onRowOpen } from '../ui.js';


// --- 最近 7 天 card: did I record today (or yesterday…)? Days with nothing are hollow; tap a day to
// see its records right there, and「記這天」adds one on that day. Not tied to the month selector.
let _expRecentDay = null; // picked date; null = today
let _expRecentToday = '';
let _expRecent = []; // recentDays() for the records on screen; a pick only re-renders from it

/** Records changed (loadExpenses) or the date rolled over: recount the 7 days. */
export function renderRecentDays() {
  const today = todayStr();
  if (today !== _expRecentToday) { _expRecentToday = today; _expRecentDay = null; } // past midnight: back to today
  _expRecent = recentDays(_expAll, today); // js/server/expenses.js
  // Room for the week's fullest day (2 at most), so tapping days doesn't push the page around
  document.getElementById('exp-recent-detail').style.setProperty('--rows', Math.min(2, Math.max(1, ..._expRecent.map(d => d.count))));
  document.getElementById('exp-recent-days').innerHTML = _expRecent.map(d => {
    const isToday = d.date === today;
    const tip = esc(`${dayLabel(d.date)} ${countTotals(d) || '還沒有紀錄'}`);
    // A dot per record, 5 at most (it's "did I record"; the exact count is in the tooltip and under the days); none: one ring
    const dots = '<i></i>'.repeat(Math.min(d.count, 5) || 1);
    return `<button type="button" class="recent-day${d.count ? '' : ' empty'}${isToday ? ' today' : ''}" data-date="${d.date}" title="${tip}" aria-label="${tip}" data-action="pick-recent-day">
        <span class="rd-wd">${isToday ? '今天' : `週${weekdayChar(d.date)}`}</span><span class="rd-date">${Number(d.date.slice(8))}</span><span class="rd-dots" aria-hidden="true">${dots}</span>
      </button>`;
  }).join('');
  pickRecentDay(_expRecentDay);
}

/** Show one day's records under the 7 days (null = today). */
function pickRecentDay(date) {
  _expRecentDay = date;
  const sel = date || _expRecentToday;
  const day = _expRecent.find(d => d.date === sel);
  if (!day) return;
  const isToday = sel === _expRecentToday;
  document.querySelectorAll('#exp-recent-days .recent-day').forEach(b => {
    b.classList.toggle('active', b.dataset.date === sel);
    b.setAttribute('aria-pressed', b.dataset.date === sel);
  });
  document.getElementById('exp-recent-detail').innerHTML =
    `<div class="exp-day"><span>${dayLabel(sel)}${isToday ? ' 今天' : ''}</span><span>${day.count > 1 ? countTotals(day) : ''}</span></div>` +
    (day.records.length ? day.records.map(e => expRowHTML(e, noteHTML(e.note))).join('')
      : `<div class="empty-state">${isToday ? '今天' : '這天'}還沒有紀錄</div>`);
  document.getElementById('exp-recent-add-label').textContent = isToday ? '記今天' : `記 ${shortDate(sel)}`;
}

onRowOpen(document.getElementById('exp-recent-detail'), id => editExpense(Number(id)));

// --- 每月固定 card ---
let _recurring = [];

/** 每月固定: this month's missing monthly items, whichever month the page below shows. */
export async function renderRecurring() {
  const card = document.getElementById('exp-recurring-card');
  _recurring = await api('/api/expenses/recurring').catch(() => []);
  card.hidden = !_recurring.length;
  if (!_recurring.length) return;
  document.getElementById('exp-recurring-meta').textContent = `這個月還沒記 ${_recurring.length} 筆`;
  document.getElementById('exp-recurring-list').innerHTML = _recurring.map((r, i) => {
    const amount = r.currency === 'TWD' ? fmtTWD(r.amount) : `${r.currency} ${fmtNum(r.amount, 2)}`;
    const when = r.overdue ? `通常 ${r.day} 號，已經過了` : r.due_today ? '通常今天' : `通常 ${r.day} 號`;
    return `<div class="rec-row">
        <div class="rec-main">
          <span class="rec-name">${esc(catDisplay(r.category))}${r.note ? ` <small class="text-muted">${esc(r.note)}</small>` : ''}</span>
          <span class="rec-when${r.overdue ? ' text-warn' : ''}">${when}</span>
        </div>
        <span class="rec-amount ${r.type === 'income' ? plClass(1) : ''}">${r.type === 'income' ? '+' : ''}${amount}</span>
        <span class="rec-actions">
          <button type="button" class="btn btn-outline btn-sm btn-icon" data-action="dismiss-recurring" data-i="${i}" aria-label="這個月不用" title="這個月不用"><span class="i" data-icon="x"></span></button>
          <button type="button" class="btn btn-primary btn-sm" data-action="record-recurring" data-i="${i}">記上</button>
        </span>
      </div>`;
  }).join('');
  applyIcons(document.getElementById('exp-recurring-list'));
}

/** Open the add dialog filled in with the item, dated its usual day (today if that is still ahead). */
function recordRecurring(i) {
  const r = _recurring[i];
  const t = todayStr();
  const day = Math.min(r.day, Number(t.slice(8, 10)));
  resetExpenseForm(`${t.slice(0, 8)}${String(day).padStart(2, '0')}`);
  fillExpenseForm(r);
  showExpenseModal(false);
}

async function dismissRecurring(i) {
  try {
    await api('/api/expenses/recurring/dismiss', { method: 'POST', body: JSON.stringify({ key: _recurring[i].key }) });
    renderRecurring();
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

/** 「去記」 of the reminder on 總覽. */
async function showRecurring() {
  await goToTab('expenses');
  document.getElementById('exp-recurring-card').scrollIntoView({ block: 'start', behavior: 'instant' });
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'pick-recent-day': (el) => pickRecentDay(el.dataset.date),
  'new-expense-recent-day': () => openExpenseModal(_expRecentDay),
  'show-recurring': () => showRecurring(),
  'dismiss-recurring': (el) => dismissRecurring(Number(el.dataset.i)),
  'record-recurring': (el) => recordRecurring(Number(el.dataset.i)),
});
