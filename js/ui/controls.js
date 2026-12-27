// 共用畫面元件：按鈕式選單、點 ⓘ 的說明、視窗開關、搜尋框。

// ============================================================
// Segmented selects — a short <select data-segmented> shown as a row of buttons
// ============================================================

const SELECT_VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

/**
 * Shows a select with a few short options as buttons: everything is visible and one tap picks it.
 * The select stays (hidden) as the source of truth, so forms, `onchange`, edit forms setting
 * `.value` and form.reset() all keep working. Call again after replacing the options.
 * Button text: the option's data-short, else its text (the full text becomes the tooltip).
 * A list that grows (years): `data-segmented="6"` shows the first 6 options as buttons and folds
 * the rest into a 「更多 ▾」 dropdown (label from data-more), which shows a picked value on itself.
 */
/**
 * Year buttons for a list: 全部 (allLabel; null = none, the newest year by default) + every year in
 * `dates`, newest first; keeps the chosen year if it's still there.
 */
function fillYearFilter(sel, dates, allLabel = '全部') {
  const prev = sel.value;
  const years = [...new Set(dates.map(d => (d || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  fillSegments(sel, [...(allLabel == null ? [] : [['', allLabel]]), ...years.map(y => [y, y])], prev);
}

/** Replaces a button group's options ([value, text, full name for the tooltip]) and picks `value`, or the first one. */
function fillSegments(sel, options, value) {
  sel.innerHTML = options.map(([v, text, full = text]) =>
    `<option value="${escapeAttr(v)}"${full === text ? '' : ` data-short="${escapeAttr(text)}"`}>${escapeHtml(full)}</option>`).join('');
  segmentSelect(sel);
  sel.value = options.some(([v]) => v === value) ? value : options[0]?.[0] ?? '';
}

/** Restores a <select>'s last pick on this device (when it still has that option) and saves it on every change. */
function rememberSelect(id, key) {
  const sel = document.getElementById(id);
  let saved = null;
  try { saved = localStorage.getItem(key); } catch (e) { /* storage blocked: the default */ }
  if ([...sel.options].some(o => o.value === saved)) sel.value = saved;
  sel.addEventListener('change', () => {
    try { localStorage.setItem(key, sel.value); } catch (e) { /* storage blocked: for this visit only */ }
  });
}

/** The values ticked in a list of checkboxes. */
const checkedValues = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map(cb => cb.value);

/** A search box's words, lowercased (every one must match). */
const searchWords = (inputId) => document.getElementById(inputId).value.trim().toLowerCase().split(/\s+/).filter(Boolean);

function segmentSelect(sel) {
  let box = sel._seg;
  if (!box) {
    box = sel._seg = document.createElement('div');
    box.className = 'chart-type-toggle seg-select';
    box.setAttribute('role', 'radiogroup'); // one choice among several
    if (sel.getAttribute('aria-label')) box.setAttribute('aria-label', sel.getAttribute('aria-label'));
    sel.after(box);
    sel.style.display = 'none';
    const pick = (v) => {
      if (v === sel.value) return; // like a select: no change event when nothing changed
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    };
    box.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(b.dataset.v); });
    box.addEventListener('change', (e) => { e.stopPropagation(); pick(e.target.value); }); // the 更多 list
    // Code that sets .value directly (edit forms) moves the highlight too
    Object.defineProperty(sel, 'value', {
      configurable: true,
      get() { return SELECT_VALUE.get.call(this); },
      set(v) { SELECT_VALUE.set.call(this, v); syncSegments(this); },
    });
  }
  const options = [...sel.options];
  const limit = Number(sel.dataset.segmented) || options.length;
  const folded = options.length > limit + 1 ? options.slice(limit) : []; // one extra isn't worth a list
  box.innerHTML = options.slice(0, options.length - folded.length).map(o => {
    const short = o.dataset.short;
    return `<button type="button" role="radio" class="chart-type-btn" data-v="${escapeAttr(o.value)}"${short ? ` title="${escapeAttr(o.textContent)}"` : ''}>${escapeHtml(short || o.textContent)}</button>`;
  }).join('') + (folded.length ? `<label class="chart-type-btn seg-more"><span></span>
    <select aria-label="${escapeAttr(sel.dataset.more || '更多')}"><option value="" disabled>${escapeHtml(sel.dataset.more || '更多')}</option>${
      folded.map(o => `<option value="${escapeAttr(o.value)}">${escapeHtml(o.textContent)}</option>`).join('')}</select></label>` : '');
  box.hidden = options.length < 2; // one option is no choice
  syncSegments(sel);
}

function syncSegments(sel) {
  const box = sel._seg;
  if (!box) return;
  box.querySelectorAll('button').forEach(b => {
    const on = b.dataset.v === sel.value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const more = box.querySelector('.seg-more');
  if (!more) return;
  const list = more.querySelector('select');
  const picked = [...list.options].some(o => o.value && o.value === sel.value);
  more.classList.toggle('active', picked);
  more.firstElementChild.textContent = `${picked ? sel.selectedOptions[0].textContent : sel.dataset.more || '更多'} ▾`;
  list.value = picked ? sel.value : '';
}

/** Every `select[data-segmented]` under root (like applyIcons). */
function initSegmented(root = document) {
  root.querySelectorAll('select[data-segmented]').forEach(segmentSelect);
}

// form.reset() sets the selects without a value assignment: resync once it has run
document.addEventListener('reset', (e) => setTimeout(() => e.target.querySelectorAll('select[data-segmented]').forEach(syncSegments)));

// ============================================================
// Tap tooltips — a `title` is only a hover tooltip, and touch screens can't hover.
// Tapping an element that has one (and isn't itself a control) shows its text in a bubble.
// ============================================================

// Keep in step with the [title] cursor rule in style.css
const TIP_CONTROLS = 'button, a, input, select, textarea, label, [onclick]';

/**
 * Put a position:fixed box centred below rect r (above it when there's no room below),
 * `gap` px from r and at least `margin` px inside the viewport. Shared by tap tips and the tour.
 */
function placeNear(box, r, gap, margin) {
  const b = box.getBoundingClientRect();
  box.style.left = `${Math.min(Math.max(margin, r.left + r.width / 2 - b.width / 2), innerWidth - b.width - margin)}px`;
  box.style.top = `${r.bottom + gap + b.height <= innerHeight - margin ? r.bottom + gap : Math.max(margin, r.top - b.height - gap)}px`;
}

function initTapTips() {
  const bubble = document.createElement('div');
  bubble.id = 'tip-bubble';
  bubble.setAttribute('role', 'tooltip');
  bubble.setAttribute('popover', 'manual');
  bubble.hidden = true;
  document.body.appendChild(bubble);
  let anchor = null;
  const hide = () => {
    if (bubble.hidden) return;
    bubble.hidden = true;
    if (bubble.matches?.(':popover-open')) bubble.hidePopover();
    anchor = null;
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[title]');
    if (!el || el.closest(TIP_CONTROLS) || e.rowOpened || !el.title.trim()) {
      if (!bubble.contains(e.target)) hide();
      return;
    }
    if (anchor === el) return hide(); // tap again to close
    anchor = el;
    bubble.textContent = el.title;
    if (el.dataset.tipHref) { // a title can't hold a link: 看來源 under the text
      const a = Object.assign(document.createElement('a'), { href: el.dataset.tipHref, target: '_blank', rel: 'noopener noreferrer', textContent: '看來源' });
      bubble.append('\n', a);
    }
    bubble.hidden = false;
    raise(bubble); // above an open dialog when the tip is inside one
    placeNear(bubble, el.getBoundingClientRect(), 8, 8);
  });
  addEventListener('scroll', hide, { passive: true, capture: true });
  addEventListener('resize', hide);
}

// ============================================================
// Modal Helpers
// ============================================================

// Modals are native <dialog>s opened with showModal() (Esc, focus kept inside, page behind inert).
// They sit in the browser's top layer, above any z-index: whatever must float over them (toasts,
// the tap-tip bubble) is a popover that raise() puts back on top.

/** Puts a popover element at the front of the top layer; a no-op where popovers aren't supported. */
function raise(el) {
  if (!el.showPopover) return;
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
}

/**
 * Where the focus goes when a dialog opens: with a mouse, the first field (type right away); on
 * touch, the dialog itself, so the keyboard doesn't pop up and the header's ✕ / 儲存 (the first
 * focusable things) don't get a focus ring. To start somewhere else, focus that field after opening.
 */
function focusFirstField(box) {
  const first = [...box.querySelectorAll('input, textarea, select')].find((el) =>
    !el.disabled && !['hidden', 'checkbox', 'radio', 'color'].includes(el.type) && el.getClientRects().length);
  if (first && matchMedia('(hover: hover) and (pointer: fine)').matches) first.focus();
  else { box.tabIndex = -1; box.focus({ preventScroll: true }); }
}

function openModal(id) {
  const d = document.getElementById(id);
  refreshCalcInputs(d); // values filled by code: no stale result or error from last time
  if (!d.open) d.showModal();
  focusFirstField(d.querySelector('.modal'));
  raise(document.getElementById('toast-container')); // messages from the form show above it
}

function closeModal(id) {
  document.getElementById(id).close();
}

/**
 * For actions that can't be undone: lists what will happen and enables the button only after
 * the user types `word`. Resolves true when confirmed; Esc, ✕, 取消 or a click outside → false.
 * `items` (one per consequence) and `note` are HTML: escape anything from data.
 */
function confirmTyped({ title, items, note = '', word, ok = word }) {
  const d = document.getElementById('modal-danger');
  const input = document.getElementById('danger-input');
  const btn = document.getElementById('danger-ok');
  document.getElementById('danger-title').textContent = title;
  document.getElementById('danger-body').innerHTML = `<ul class="danger-list">${items.map((t) => `<li>${t}</li>`).join('')}</ul>`
    + (note ? `<p class="form-hint card-hint">${note}</p>` : '');
  document.getElementById('danger-label').textContent = `輸入「${word}」確認`;
  btn.textContent = ok;
  input.value = '';
  btn.disabled = true;
  input.oninput = () => { btn.disabled = input.value.trim() !== word; };
  d.returnValue = '';
  openModal('modal-danger');
  input.focus();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }));
}

// A click on the dimmed area (the dialog itself, outside its .modal box) closes it
document.addEventListener('click', (e) => {
  if (e.target.matches('dialog.modal-overlay[open]')) e.target.close();
});

/** The ✕ in a search box: empty it, re-run its search (oninput) and keep typing there. */
function clearSearch(btn) {
  const input = btn.previousElementSibling;
  input.value = '';
  input.dispatchEvent(new Event('input'));
  input.focus();
}
