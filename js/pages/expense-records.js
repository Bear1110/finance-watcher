// 收支紀錄：載入後放在這裡（_expAll），和一筆紀錄怎麼顯示。收支頁、最近 7 天、記帳視窗共用。

import { TAG_RE } from '../server/expenses.js';
import { catDisplay, catLabel, esc, expAmountCell, fmtTWD } from '../ui/core.js';

export let _expAll = []; // /api/expenses
export const setExpAll = (list) => { _expAll = list; };

/** Note text with its #tags as tappable chips (inside the row button: the tap searches instead of editing). */
export function noteHTML(note) {
  note = String(note || '');
  let html = '', last = 0;
  for (const m of note.matchAll(TAG_RE)) {
    html += esc(note.slice(last, m.index)) +
      `<span class="e-tag" data-tag="#${esc(m[1])}" data-action="search-tag" title="看這個標籤的所有紀錄">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return html + esc(note.slice(last));
}

/** Income / expense totals in TWD: "收入 +NT$ 1,500 · 支出 NT$ 1,283" (parts with nothing are left out). sum: expenseListSummary. */
export function expTotals({ income, expense }) {
  return [income ? `收入 +${fmtTWD(income)}` : '', expense ? `支出 ${fmtTWD(expense)}` : ''].filter(Boolean).join(' · ');
}

/** "4 筆 · 支出 NT$ 530" ('' for none). sum: expenseListSummary. */
export const countTotals = (sum) => sum.count ? [`${sum.count} 筆`, expTotals(sum)].filter(Boolean).join(' · ') : '';

/** One 收支 row (category, note / meta, amount); tap = edit, or pick while `select` (a ListSelect) is on.; no check box without one. */
export function expRowHTML(e, meta, select = null) {
  return `
      <button type="button" class="exp-row exp-${e.type || 'expense'}${select ? select.rowClass(e.id) : ''}" data-sel="${e.id}" aria-label="${select?.on ? '勾選' : '編輯'} ${esc(catLabel(e.category))}">
        ${select ? '<span class="sel-box"></span>' : ''}
        <span class="e-cat">${esc(catDisplay(e.category))}${meta ? `<span class="e-meta">${meta}</span>` : ''}</span>
        <span class="e-amt">${expAmountCell(e)}</span>
      </button>`;
}
