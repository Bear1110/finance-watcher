// 表單共用：金額欄位打算式、防連按、把資料填進表單。

import { calcInfo } from '../server/amount.js';
import { api, fmtNum, toast } from './core.js';

/**
 * Money fields that take a typed sum (`<input data-calc>`, e.g. 120000+35000-500): the result shows
 * under the field as you type, and the form won't submit an unreadable or negative one. The sum is
 * worked out by amount.js calcInfo, the same one the server uses when saving (forms send the text as
 * typed; amount.js amountField reads it). Phones get the number pad (inputmode="decimal") plus
 * ＋ − × ÷ buttons under the field while it has focus, since that pad has no operators.
 */
const CALC_OPS = [['+', '+', '加'], ['-', '−', '減'], ['×', '×', '乘'], ['÷', '÷', '除']]; // [inserted, shown, name]

/** The ＋−×÷ row and the result line under a calc field (made on first use): { ops, out }. */
function calcParts(input) {
  const anchor = input.closest('.amount-row') || input; // 收支: under the currency + amount row
  let ops = anchor.nextElementSibling;
  if (!ops?.matches('.calc-ops')) {
    ops = document.createElement('div');
    ops.className = 'calc-ops';
    ops.innerHTML = CALC_OPS.map(([op, label, name]) =>
      `<button type="button" class="btn btn-outline btn-sm" tabindex="-1" data-op="${op}" aria-label="${name}">${label}</button>`).join('')
      // Phones: this row sits right above the on-screen keyboard, which hides the form's own save
      // buttons. Saving from here skips closing the keyboard first.
      + (input.form ? '<button type="button" class="btn btn-primary btn-sm calc-save" tabindex="-1">儲存</button>' : '');
    // pointerdown: keep the focus (and the keyboard) in the field
    ops.addEventListener('pointerdown', (e) => e.preventDefault());
    ops.addEventListener('click', (e) => {
      if (e.target.closest('.calc-save')) { input.form.requestSubmit(); return; }
      const op = e.target.closest('[data-op]')?.dataset.op;
      if (!op) return;
      const at = input.selectionStart ?? input.value.length;
      input.setRangeText(op, at, input.selectionEnd ?? at, 'end');
      input.focus();
      updateCalcInput(input, true);
    });
    anchor.after(ops);
  }
  let out = ops.nextElementSibling;
  if (!out?.matches('.calc-out')) {
    out = document.createElement('small');
    out.className = 'form-hint calc-out';
    out.setAttribute('aria-live', 'polite');
    ops.after(out);
  }
  return { ops, out };
}

/** The live result uses js/server/amount.js's calcInfo, the same as the save.
 * typing: still in the field, so a trailing operator (the next term is coming) isn't shown as an error yet. */
function updateCalcInput(input, typing = false) {
  const { out } = calcParts(input);
  const raw = input.value.trim();
  const c = calcInfo(raw);
  const negative = c.value < 0 && c.value !== calcInfo(input.dataset.stored).value; // as filled in (an old negative balance) is fine
  const err = !raw ? '' : c.value == null ? '看不懂這個算式：只能用數字和 + − × ÷（千分位逗號要三位一組）' : negative ? '不能是負數' : '';
  input.setCustomValidity(err); // still blocks saving while typing
  const quiet = typing && c.open;
  out.hidden = quiet || (!err && !c.sum); // a plain number needs no echo
  out.textContent = err || `= ${fmtNum(c.value, Number.isInteger(c.value) ? 0 : 2)}`;
  out.classList.toggle('calc-err', !!err);
}

/**
 * Calc fields whose values were set by code (a form opened, filled or reset): what they hold now is
 * the stored value, which can be saved again as it is even when negative (the server's amountField
 * allows the same).
 */
export const refreshCalcInputs = (root) => root.querySelectorAll('input[data-calc]').forEach((i) => {
  i.dataset.stored = i.value.trim();
  updateCalcInput(i);
});

/** A calc field's number for the page's own hints (NaN when empty or unreadable). */
export const calcValue = (input) => calcInfo(input.value.trim()).value ?? NaN;

/** The markup only says data-calc: text (a sum isn't a number), number pad on phones, no autofill. Rows drawn by code call it too. */
export function setupCalcInputs(root) {
  for (const i of root.querySelectorAll('input[data-calc]')) Object.assign(i, { type: 'text', inputMode: 'decimal', autocomplete: 'off' });
}

export function initCalcInputs() {
  setupCalcInputs(document);
  const isCalc = (e) => e.target.matches?.('input[data-calc]');
  document.addEventListener('input', (e) => { if (isCalc(e)) updateCalcInput(e.target, true); });
  // Leaving the field (a tap elsewhere) takes the focus on mousedown, before that tap's click. Changing
  // what's under the field right then (the ＋−×÷ row, the result / error line) moves everything below
  // it under the finger and the click misses (收支: the tapped category chip looked picked but the
  // old one was saved). So both wait until the tap is over. Saving isn't affected: typing already
  // set the field's validity.
  const afterTap = (input, fn) => setTimeout(() => { if (input.isConnected) fn(); });
  document.addEventListener('change', (e) => { if (isCalc(e)) afterTap(e.target, () => updateCalcInput(e.target)); });
  // ＋−×÷ only under the field being typed in (the buttons keep the focus, see calcParts)
  document.addEventListener('focusin', (e) => { if (isCalc(e)) calcParts(e.target).ops.classList.add('open'); });
  document.addEventListener('focusout', (e) => {
    if (!isCalc(e)) return;
    const input = e.target;
    afterTap(input, () => { if (document.activeElement !== input) calcParts(input).ops.classList.remove('open'); });
  });
  // form.reset() changes the values without an input event: clear what the old values showed
  document.addEventListener('reset', (e) => setTimeout(() => refreshCalcInputs(e.target)));
}

/** Set named form fields (checkboxes take a boolean); keys with no field (a record's id…) are skipped. */
export function fillForm(form, values) {
  Object.entries(values).forEach(([name, v]) => {
    const el = form.querySelector(`[name="${name}"]`);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
  });
  refreshCalcInputs(form);
}

/** Saves one setting ('' clears it) and says so; true when it worked. */
export async function saveSetting(key, value, message = '已儲存') {
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ [key]: value }) });
    toast(message, 'success');
    return true;
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
    return false;
  }
}
