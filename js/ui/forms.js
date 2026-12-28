// 表單共用：金額欄位打算式、防連按、把資料填進表單。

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

/** calcInfo of a field's text (plain numbers only if amount.js didn't load). */
function calcOf(raw) {
  if (window.calcInfo) return window.calcInfo(raw);
  const n = raw ? Number(raw) : NaN;
  return { value: Number.isFinite(n) ? n : null, sum: false, open: false };
}

/** typing: still in the field, so a trailing operator (the next term is coming) isn't shown as an error yet. */
function updateCalcInput(input, typing = false) {
  const { out } = calcParts(input);
  const raw = input.value.trim();
  const c = calcOf(raw);
  const negative = c.value < 0 && c.value !== calcOf(input.dataset.stored).value; // as filled in (an old negative balance) is fine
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
const refreshCalcInputs = (root) => root.querySelectorAll('input[data-calc]').forEach((i) => {
  i.dataset.stored = i.value.trim();
  updateCalcInput(i);
});

/** A calc field's number for the page's own hints (NaN when empty or unreadable). */
const calcValue = (input) => calcOf(input.value.trim()).value ?? NaN;

/** The markup only says data-calc: text (a sum isn't a number), number pad on phones, no autofill. Rows drawn by code call it too. */
function setupCalcInputs(root) {
  for (const i of root.querySelectorAll('input[data-calc]')) Object.assign(i, { type: 'text', inputMode: 'decimal', autocomplete: 'off' });
}

function initCalcInputs() {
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

/**
 * A double tap on a save button: when the save is done before the second tap, that tap would land on
 * whatever moved under the finger (年度回顧: it opened 請 AI 重寫 again). A click on the same spot
 * within half a second of the one that started a save does nothing.
 */
let _tap = null; // the last click by hand { x, y, t, saved }: `saved` when it started a save
document.addEventListener('click', (e) => {
  if (!e.detail) return; // the keyboard, or a script
  if (_tap?.saved && e.timeStamp - _tap.t < 500 && Math.hypot(e.clientX - _tap.x, e.clientY - _tap.y) < 10) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  _tap = { x: e.clientX, y: e.clientY, t: e.timeStamp, saved: false };
}, true);

/** Busy look for a button that started a save: can't be pressed again, a spinner in place of its icon. */
function setBusy(btn, on) {
  if (on && _tap) _tap.saved = true;
  btn.disabled = on;
  if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  if (on) btn.insertAdjacentHTML('afterbegin', '<span class="spinner" aria-hidden="true"></span>');
  else btn.querySelector(':scope > .spinner')?.remove();
}

/** Runs fn with btn busy (a second press while it runs does nothing). */
async function withBusy(btn, fn) {
  if (btn.disabled) return undefined;
  setBusy(btn, true);
  try {
    return await fn();
  } finally {
    setBusy(btn, false);
  }
}

/**
 * Every form that writes records goes through here (onsubmit="return guardSubmit(event, submitX)"):
 * while one save is still running the form ignores more submits (a double tap on 儲存, Enter twice,
 * the ＋−×÷ row's 儲存 right after the footer one), and its save buttons show they're busy.
 */
function guardSubmit(e, fn) {
  const form = e.target;
  if (form.dataset.busy) { e.preventDefault(); return false; }
  form.dataset.busy = '1';
  const buttons = [...form.querySelectorAll('[type=submit], .calc-save'), ...(form.id ? document.querySelectorAll(`[type=submit][form="${form.id}"]`) : [])];
  for (const b of buttons) setBusy(b, true);
  let result;
  try { result = fn(e); } catch (err) { result = Promise.reject(err); } // fn calls e.preventDefault() first, synchronously
  Promise.resolve(result).catch((err) => showToast('儲存失敗: ' + err.message, 'error')).finally(() => {
    delete form.dataset.busy;
    for (const b of buttons) setBusy(b, false);
  });
  return false;
}

/** Set named form fields (checkboxes take a boolean); keys with no field (a record's id…) are skipped. */
function fillForm(form, values) {
  Object.entries(values).forEach(([name, v]) => {
    const el = form.querySelector(`[name="${name}"]`);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
  });
  refreshCalcInputs(form);
}

/** Saves one setting ('' clears it) and says so; true when it worked. */
async function saveSetting(key, value, message = '已儲存') {
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ [key]: value }) });
    showToast(message, 'success');
    return true;
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
    return false;
  }
}
