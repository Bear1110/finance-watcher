// 收支的記帳視窗：分類、標籤、外幣換算、儲存。

import { onTabActivated } from '../app.js';
import { _expAll, initMonthSelector, initYearSelector, loadExpenses, setExpAll } from './expenses.js';
import { EXPENSE_CATEGORIES, EXPENSE_CURRENCIES, TAG_RE, noteTags } from '../server/expenses.js';
import { onAction } from '../ui/actions.js';
import { openForm } from '../ui/controls.js';
import { api, catDisplay, catEmoji, escapeAttr, escapeHtml, fmt, fmtTWD, localDateStr, shortDate, toast, svgIcon, todayStr } from '../ui/core.js';
import { calcValue, refreshCalcInputs } from '../ui/forms.js';
import { closeDialog, guardSubmit } from '../ui.js';

/**
 * Categories the dialog offers for `type`: the presets plus every one used before, the most used
 * in the last 90 days first (ties: preset order, then custom ones by name).
 */
function categoryChoices(type) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const used = new Set();
  const recent = new Map();
  for (const e of _expAll) {
    if ((e.type || 'expense') !== type || !e.category) continue;
    used.add(e.category);
    if (e.date >= since) recent.set(e.category, (recent.get(e.category) || 0) + 1);
  }
  const presets = EXPENSE_CATEGORIES[type];
  const rank = (c) => { const i = presets.indexOf(c); return i < 0 ? presets.length : i; };
  return [...new Set([...presets, ...used])].filter(c => !_hiddenCats.has(`${type}:${c}`))
    .sort((a, b) => (recent.get(b) || 0) - (recent.get(a) || 0) || rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * The category chips of `type` with `selected` chosen (default: the most used). The active chip is
 * the dialog's category; 自訂 (__custom__) takes the name from the text field below it.
 */
function renderCategoryChips(type, selected) {
  const choices = categoryChoices(type);
  if (selected && selected !== '__custom__' && !choices.includes(selected)) choices.push(selected); // editing a record of a hidden category
  const chip = (value, label) =>
    `<button type="button" class="cat-chip" role="radio" data-cat="${escapeAttr(value)}" data-action="pick-category">${label}</button>`;
  document.getElementById('expense-cat-chips').innerHTML =
    choices.map(c => chip(c, escapeHtml(catDisplay(c)))).join('') + chip('__custom__', '＋ 自訂');
  selectCategory(selected === undefined ? choices[0] : selected);
}

function selectCategory(cat, tapped = false) {
  const chips = [...document.querySelectorAll('#expense-cat-chips .cat-chip')];
  // A category not on a chip (none here: every used one is) would be edited as 自訂
  const value = cat && !chips.some(b => b.dataset.cat === cat) ? '__custom__' : cat;
  chips.forEach(b => {
    const on = b.dataset.cat === value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
  const custom = value === '__custom__';
  document.getElementById('custom-category-group').style.display = custom ? 'flex' : 'none';
  const input = document.getElementById('custom-category-input');
  if (custom && cat !== '__custom__') input.value = cat;
  if (custom && tapped) input.focus();
}

/** The chosen category ('' when none). */
export function chosenCategory() {
  const cat = document.querySelector('#expense-cat-chips .cat-chip.active')?.dataset.cat || '';
  return cat === '__custom__' ? document.getElementById('custom-category-input').value.trim() : cat;
}

function buildCurrencyOptions() {
  document.getElementById('expense-currency').innerHTML =
    EXPENSE_CURRENCIES.map(c => `<option value="${c.code}">${c.flag} ${c.name}</option>`).join('');
}

export function initExpenseDefaults() {
  buildCurrencyOptions();
  initYearSelector('exp-year-filter');
  initMonthSelector();
}

/** `category`: the one to select (editing); default the type's most used. */
function setExpenseType(type, category) {
  const typeInput = document.querySelector('#expense-form [name="type"]');
  if (typeInput) typeInput.value = type;
  document.querySelectorAll('.type-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.type === type);
  });
  // Only the chosen type's categories
  renderCategoryChips(type, category);
}

/** Clears the add/edit form back to a new expense dated today. */
export function resetExpenseForm(date = todayStr()) {
  const form = document.getElementById('expense-form');
  form.reset();
  form.querySelector('[name="id"]').value = '';
  form.querySelector('[name="date"]').value = date;
  setExpenseType('expense');
  let last = null;
  try { last = localStorage.getItem('expenseCurrency'); } catch (e) { /* ignore */ }
  setExpenseCurrency(EXPENSE_CURRENCIES.some(c => c.code === last) ? last : 'TWD');
}

// --- 收支 dialog: currency and exchange rate ---
// The rate field holds the date's market rate (looked up on currency/date change) until the user
// types one (data-manual); an empty field is filled in by the server when saving.

let _fxSeq = 0; // latest lookup wins

export const expField = (name) => document.getElementById('expense-form').elements[name];
const expForeign = () => expField('currency').value !== 'TWD';
const fxManual = () => 'manual' in expField('fx_rate').dataset;
const setFxSource = (text) => { document.getElementById('expense-fx-source').textContent = text; };

/** Shows/hides the rate row for `code`; keepRate keeps the rate already in the field (editing a record). */
function setExpenseCurrency(code, keepRate = false) {
  expField('currency').value = code;
  const foreign = expForeign();
  expField('currency').closest('.amount-row').classList.toggle('foreign', foreign);
  document.getElementById('expense-fx').hidden = !foreign;
  document.getElementById('expense-fx-hint').hidden = !foreign;
  document.getElementById('expense-fx-cur').textContent = code;
  const rate = expField('fx_rate');
  delete rate.dataset.estimated;
  if (keepRate && rate.value) {
    rate.dataset.manual = '';
    setFxSource('自訂匯率');
  } else {
    delete rate.dataset.manual;
    rate.value = '';
    setFxSource('');
    if (foreign) lookupExpenseFx();
  }
  updateExpenseFxHint();
}

function onExpenseCurrencyChange() {
  setExpenseCurrency(expField('currency').value);
}

function onExpenseDateChange() {
  syncExpenseDateQuick();
  if (expForeign() && !fxManual()) lookupExpenseFx();
}

/** The date N days before today (local), like todayStr. */
export function daysAgoStr(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDateStr(d);
}

function setExpenseDaysAgo(n) {
  expField('date').value = daysAgoStr(n);
  onExpenseDateChange();
}

/** Light up 今天／昨天／前天 when the date field holds that day. */
function syncExpenseDateQuick() {
  const v = expField('date').value;
  for (const b of document.querySelectorAll('#expense-date-quick [data-days-ago]')) {
    const on = v === daysAgoStr(Number(b.dataset.daysAgo));
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on);
  }
}

function onExpenseFxInput() {
  expField('fx_rate').dataset.manual = '';
  delete expField('fx_rate').dataset.estimated;
  setFxSource('自訂匯率');
  updateExpenseFxHint();
}

async function lookupExpenseFx() {
  const seq = ++_fxSeq;
  setFxSource('查詢匯率中…');
  try {
    const r = await api(`/api/expenses/fx?currency=${expField('currency').value}&date=${expField('date').value || todayStr()}`);
    if (seq !== _fxSeq || fxManual()) return;
    const rate = expField('fx_rate');
    rate.value = Number(r.rate.toPrecision(5));
    if (r.estimated) {
      // Offline: saved as an estimate (fx_pending) and replaced by the market rate once online
      rate.dataset.estimated = '';
      const since = r.date ? ` ${shortDate(r.date)} ` : '之前';
      setFxSource(navigator.onLine
        ? `查不到當天匯率，先用${since}的匯率估算，之後會自動再查`
        : `離線，先用${since}的匯率估算，有網路時自動更新`);
    } else {
      delete rate.dataset.estimated;
      setFxSource(`${shortDate(r.date)} 市場匯率`);
    }
    updateExpenseFxHint();
  } catch (err) {
    if (seq === _fxSeq && !fxManual()) setFxSource(`查不到匯率，請手動填寫（${err.message}）`);
  }
}

/** ≈ NT$ of the amount at the rate in the field (the hint's source part is set separately). */
function updateExpenseFxHint() {
  const amount = calcValue(expField('amount'));
  const rate = Number(expField('fx_rate').value);
  document.getElementById('expense-fx-twd').textContent = expForeign() && amount > 0 && rate > 0 ? `≈ ${fmtTWD(amount * rate)}` : '';
}

/** Fills in a kind of record that comes back (每月固定, 常用); the date stays. */
export function fillExpenseForm({ type, category, currency, amount, note }) {
  setExpenseType(type, category);
  setExpenseCurrency(currency);
  expField('amount').value = amount ?? '';
  expField('note').value = note;
  renderExpenseTagChips();
  updateExpenseFxHint();
  refreshCalcInputs(document.getElementById('expense-form'));
}

// --- 收支 dialog: 常用, what is recorded again and again (usualItems, js/server/expenses.js) ---
let _usual = [];

/** One row at the top of a new record; a tap fills it in. */
async function renderUsualChips(editing) {
  const box = document.getElementById('expense-usual');
  if (editing) { box.hidden = true; return; }
  _usual = await api('/api/expenses/usual').catch(() => []);
  box.hidden = !_usual.length || !!expField('id').value; // a record may have been opened meanwhile
  document.getElementById('expense-usual-chips').innerHTML = _usual.map((u, i) => {
    const amount = u.amount == null ? '' : ` <b>${u.currency === 'TWD' ? '' : `${u.currency} `}${fmt(u.amount, Number.isInteger(u.amount) ? 0 : 2)}</b>`;
    return `<button type="button" class="cat-chip" data-action="pick-usual" data-i="${i}">${escapeHtml(u.note ? `${catEmoji(u.category)} ${u.note}` : catDisplay(u.category))}${amount}</button>`;
  }).join('');
}

function pickUsual(i) {
  fillExpenseForm(_usual[i]);
  if (_usual[i].amount == null) expField('amount').focus();
  else document.activeElement?.blur(); // all filled in: the phone's keyboard gives way to 儲存
}

/** Shows the expense modal in add or edit mode and focuses the amount. */
export function showExpenseModal(editing) {
  document.getElementById('expense-modal-title').textContent = editing ? '編輯紀錄' : '新增紀錄';
  document.getElementById('expense-continue-btn').style.display = editing ? 'none' : '';
  document.getElementById('expense-delete-btn').style.display = editing ? '' : 'none';
  refreshTagChips();
  renderUsualChips(editing);
  syncExpenseDateQuick();
  // _expAll can be stale or empty when opened from the dashboard (loadExpenses fills it on the 收支
  // page): re-read the records (local, fast) for the recent tags; the hidden tags may have synced in
  Promise.all([api('/api/expenses'), api('/api/expenses/hidden-tags'), api('/api/expenses/categories')]).then(([r, hidden, cats]) => {
    if (!Array.isArray(r)) return;
    setExpAll(r);
    _hiddenTags = new Set(hidden);
    const before = _hiddenCats;
    _hiddenCats = hiddenCatKeys(cats);
    if ([...before].join() !== [..._hiddenCats].join()) rerenderCategoryChips();
    refreshTagChips();
  }, () => {});
  openForm('modal-expense');
  document.querySelector('#expense-form [name="amount"]').focus();
}

// --- 收支 #tags: "#日本2026" in the note groups records (a trip, a project). Tapping a tag in the list
// searches for it, which ignores the month, so a trip from 11/27 to 12/10 is one list with its totals.
// What counts as a tag (TAG_RE, noteTags) is in js/server/expenses.js; main.js puts it on window.

const sameTag = (a, b) => a.toLowerCase() === b.toLowerCase();
const MAX_TAG_CHIPS = 8;

/** Up to `max` distinct tags (any iterable), in order; case-insensitive, the first spelling wins. */
function uniqueTags(tags, max = MAX_TAG_CHIPS) {
  const seen = new Map();
  for (const t of tags) {
    if (seen.size >= max) break;
    if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()];
}

let _recentTags = []; // newest first; worked out when the dialog opens, not on every keystroke
// Tags the user dismissed (✕ on a chip), lower-case; kept and synced by js/server/expenses.js, which
// also brings one back when a new record uses it. Typing one in a note still works.
let _hiddenTags = new Set();
let _hiddenCats = new Set(); // "type:name" chips turned off in 設定 › 收支分類
export const setHiddenCats = (keys) => { _hiddenCats = keys; }; // 設定 › 收支分類 changed them

/** /api/expenses/categories → the hidden "type:name" keys. */
export const hiddenCatKeys = (cats) => new Set(Object.entries(cats).flatMap(([type, list]) => list.filter(c => c.hidden).map(c => `${type}:${c.name}`)));

/** The dialog is already open when the hidden categories arrive: redraw its chips (a new record drops a hidden default). */
function rerenderCategoryChips() {
  const form = document.getElementById('expense-form');
  const type = form.querySelector('[name="type"]').value || 'expense';
  const cur = chosenCategory();
  const editing = !!form.querySelector('[name="id"]').value;
  renderCategoryChips(type, editing || !_hiddenCats.has(`${type}:${cur}`) ? cur : undefined);
}

function loadRecentTags() {
  // Lazy: uniqueTags stops reading once it has enough, so only the newest records are parsed
  _recentTags = uniqueTags((function* () {
    for (const e of _expAll) for (const t of noteTags(e.note)) if (!_hiddenTags.has(t.toLowerCase())) yield t;
  })());
}

function refreshTagChips() {
  loadRecentTags();
  renderExpenseTagChips();
}

/** ✕ on a suggested tag: stop suggesting it (the records keep their tags). */
async function hideExpenseTag(tag) {
  try {
    const r = await api('/api/expenses/hide-tag', { method: 'POST', body: JSON.stringify({ tag }) });
    _hiddenTags = new Set(r.hidden);
    refreshTagChips();
    toast(`不再推薦 ${tag}（之後再用到這個標籤會自動恢復）`, 'success');
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

/** The dialog's tag chips: tags in the note (selected) + recently used ones; tap toggles. */
function renderExpenseTagChips() {
  const inNote = noteTags(expField('note').value);
  const tags = uniqueTags([...inNote, ..._recentTags]);
  const box = document.getElementById('expense-tag-chips');
  box.hidden = !tags.length;
  document.getElementById('expense-tag-hint').hidden = tags.length > 0;
  box.innerHTML = tags.map(t => {
    const on = inNote.some(x => sameTag(x, t));
    const a = escapeAttr(t);
    const chip = `<button type="button" class="cat-chip${on ? ' active' : ''}" aria-pressed="${on}" data-tag="${a}" data-action="toggle-expense-tag">${escapeHtml(t)}</button>`;
    if (on) return chip; // in the note: tap the chip to take it out first
    return `<span class="tag-chip">${chip}<button type="button" class="tag-hide" data-tag="${a}" data-action="hide-expense-tag" aria-label="不再推薦 ${a}" title="不再推薦這個標籤">${svgIcon('x')}</button></span>`;
  }).join('');
}

/** The note without `tag` (and one space next to it); the rest of the text is left as typed. */
function removeTag(note, tag) {
  for (const m of [...note.matchAll(TAG_RE)].reverse()) { // from the end: earlier indexes stay valid
    if (!sameTag(`#${m[1]}`, tag)) continue;
    let a = m.index, b = a + m[0].length;
    if (note[a - 1] === ' ') a--; else if (note[b] === ' ') b++;
    note = note.slice(0, a) + note.slice(b);
  }
  return note.trim();
}

function toggleExpenseTag(tag) {
  const note = expField('note');
  const has = noteTags(note.value).some(t => sameTag(t, tag));
  note.value = has ? removeTag(note.value, tag) : `${note.value.trim()} ${tag}`.trim();
  renderExpenseTagChips();
}

/** New record; `date` (YYYY-MM-DD) pre-fills the date, e.g. a past day picked in「最近 7 天」. */
export function openExpenseModal(date) {
  resetExpenseForm(date || undefined);
  showExpenseModal(false);
}

async function submitExpense(e) {
  e.preventDefault();
  const form = e.target;
  const id = form.querySelector('[name="id"]').value;
  const category = chosenCategory();
  if (!category) {
    toast('請選擇或輸入分類', 'error');
    return;
  }

  const data = {
    type: form.querySelector('[name="type"]').value || 'expense',
    amount: form.querySelector('[name="amount"]').value, // may be a sum like 120+85: the server works it out
    currency: form.querySelector('[name="currency"]').value,
    fx_rate: Number(form.querySelector('[name="fx_rate"]').value) || 0,
    fx_pending: 'estimated' in expField('fx_rate').dataset ? 1 : 0,
    category,
    date: form.querySelector('[name="date"]').value,
    note: form.querySelector('[name="note"]').value,
  };

  try {
    if (id) {
      await api(`/api/expenses/${id}`, { method: 'PUT', body: JSON.stringify(data) });
      toast('紀錄已更新', 'success');
    } else {
      await api('/api/expenses', { method: 'POST', body: JSON.stringify(data) });
      toast('紀錄已新增', 'success');
      try { localStorage.setItem('expenseCurrency', data.currency); } catch (err) { /* ignore */ }
    }
    if (!id && e.submitter?.dataset.continue) {
      // Keep type, category, date and the note's #tags; clear the rest for the next entry
      form.querySelector('[name="amount"]').value = '';
      form.querySelector('[name="note"]').value = noteTags(data.note).join(' ');
      updateExpenseFxHint();
      form.querySelector('[name="amount"]').focus();
    } else {
      closeDialog('modal-expense');
    }
    onTabActivated(document.body.dataset.tab || 'expenses'); // also opened from the dashboard
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

export function editExpense(id) {
  const e = _expAll.find(x => x.id === id);
  if (!e) return;
  const form = document.getElementById('expense-form');
  form.querySelector('[name="id"]').value = e.id;
  form.querySelector('[name="amount"]').value = e.amount;
  form.querySelector('[name="date"]').value = e.date;
  form.querySelector('[name="note"]').value = e.note || '';
  setExpenseType(e.type || 'expense', e.category);
  // Keep the record's own rate (old USD rows have none: empty = looked up when saving)
  form.querySelector('[name="fx_rate"]').value = e.fx_rate > 0 && e.currency !== 'TWD' ? e.fx_rate : '';
  setExpenseCurrency(e.currency || 'TWD', true);
  if (e.fx_pending) {
    // Still an offline estimate: keep it replaceable (a date change looks the rate up again)
    const rate = expField('fx_rate');
    delete rate.dataset.manual;
    rate.dataset.estimated = '';
    setFxSource('估算的匯率，查得到當天匯率時自動更新');
  }

  showExpenseModal(true);
}

/** Deletes right away; the toast's 復原 adds the same record back (no confirm dialog). */
async function deleteExpense(id) {
  const e = _expAll.find(x => x.id === Number(id));
  try {
    await api(`/api/expenses/${id}`, { method: 'DELETE' });
    const undo = e && (async () => {
      const { type, amount, currency, fx_rate, fx_pending, category, date, note } = e;
      await api('/api/expenses', { method: 'POST', body: JSON.stringify({ type, amount, currency, fx_rate, fx_pending, category, date, note }) });
      toast('已復原', 'success');
      loadExpenses();
    });
    toast('紀錄已刪除', 'success', undo ? { action: { label: '復原', run: undo }, timeout: 6000 } : {});
    loadExpenses();
    return true;
  } catch (err) {
    toast('刪除失敗: ' + err.message, 'error');
    return false;
  }
}

async function deleteExpenseFromModal() {
  const id = document.querySelector('#expense-form [name="id"]').value;
  if (id && await deleteExpense(id)) closeDialog('modal-expense');
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'new-expense': () => openExpenseModal(),
  'expense-type': (el) => setExpenseType(el.dataset.type),
  'expense-days-ago': (el) => setExpenseDaysAgo(Number(el.dataset.daysAgo)),
  'pick-category': (el) => selectCategory(el.dataset.cat, true),
  'pick-usual': (el) => pickUsual(Number(el.dataset.i)),
  'toggle-expense-tag': (el) => toggleExpenseTag(el.dataset.tag),
  'hide-expense-tag': (el) => hideExpenseTag(el.dataset.tag),
  'render-expense-tag-chips': () => renderExpenseTagChips(),
  'expense-date-change': () => onExpenseDateChange(),
  'expense-currency-change': () => onExpenseCurrencyChange(),
  'expense-fx-input': () => onExpenseFxInput(),
  'update-expense-fx-hint': () => updateExpenseFxHint(),
  'delete-expense-from-modal': () => deleteExpenseFromModal(),
  'save-expense': (el, e) => guardSubmit(e.target, () => submitExpense(e)),
});
