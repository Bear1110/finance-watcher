// 本站的畫面元件：年份按鈕、記住選項、打開寫在 index.html 的表單視窗。共用的（說明框、視窗、確認）在範本的 js/ui.js。

import { onAction } from './actions.js';
import { escapeAttr, escapeHtml } from './core.js';
import { refreshCalcInputs } from './forms.js';
import { dismissModal, openDialog, segmentSelect } from '../ui.js';

/**
 * Year buttons for a list: 全部 (allLabel; null = none, the newest year by default) + every year in
 * `dates`, newest first; keeps the chosen year if it's still there.
 */
export function fillYearFilter(sel, dates, allLabel = '全部') {
  const prev = sel.value;
  const years = [...new Set(dates.map(d => (d || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  fillSegments(sel, [...(allLabel == null ? [] : [['', allLabel]]), ...years.map(y => [y, y])], prev);
}

/** Replaces a button group's options ([value, text, full name for the tooltip]) and picks `value`, or the first one. */
export function fillSegments(sel, options, value) {
  sel.innerHTML = options.map(([v, text, full = text]) =>
    `<option value="${escapeAttr(v)}"${full === text ? '' : ` data-short="${escapeAttr(text)}"`}>${escapeHtml(full)}</option>`).join('');
  segmentSelect(sel);
  sel.value = options.some(([v]) => v === value) ? value : options[0]?.[0] ?? '';
}

/** Restores a <select>'s last pick on this device (when it still has that option) and saves it on every change. */
export function rememberSelect(id, key) {
  const sel = document.getElementById(id);
  let saved = null;
  try { saved = localStorage.getItem(key); } catch (e) { /* storage blocked: the default */ }
  if ([...sel.options].some(o => o.value === saved)) sel.value = saved;
  sel.addEventListener('change', () => {
    try { localStorage.setItem(key, sel.value); } catch (e) { /* storage blocked: for this visit only */ }
  });
}

/** The values ticked in a list of checkboxes. */
export const checkedValues = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map(cb => cb.value);

/** A search box's words, lowercased (every one must match). */
export const searchWords = (inputId) => document.getElementById(inputId).value.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Opens a dialog written in index.html (js/ui.js openDialog: asks before closing on a half-filled form),
 * after clearing the typed-sum results its money fields showed last time (values were just filled by code).
 */
export function openForm(id) {
  refreshCalcInputs(document.getElementById(id));
  openDialog(id);
}

// 這個檔的 data-action 等（js/ui/actions.js）。寫在 index.html 的視窗的 ✕／取消由 js/ui.js 自己處理，這裡只剩共用的 #modal
onAction({
  'close-modal': () => dismissModal(),
});
