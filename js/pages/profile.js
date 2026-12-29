// AI 分析 › 關於你：只有使用者知道的事（欄位、選項、缺哪些都由 js/server/profile.js 給），改完就存。

import { goToTab } from '../app.js';
import { buildAnalysisPrompt } from './ai.js';
import { _overview } from './dashboard.js';
import { onAction } from '../ui/actions.js';
import { api, bigExpenseLabel, escapeHtml, fact, fmtTWD, fmtWan, toast } from '../ui/core.js';
import { refreshCalcInputs, setupCalcInputs } from '../ui/forms.js';

export let _profile = null; // { profile, missing, field_count, choices }
let _pfSavedTimer = null;

export async function loadProfile() {
  const shown = _profile && JSON.stringify(_profile.profile);
  try {
    _profile = await api('/api/profile');
  } catch (err) {
    return; // the card stays empty; the prompt works without it
  }
  const p = _profile.profile;
  const form = document.getElementById('profile-form');
  if (!form.dataset.bound) {
    form.dataset.bound = '1';
    form.addEventListener('change', onProfileChange);
  }
  if (JSON.stringify(p) === shown) { renderProfileSummary(); return; } // drawn again (amounts hidden, a sync): keep what is half typed
  form.querySelectorAll('[data-pf]').forEach((el) => { el.value = p[el.dataset.pf] ?? ''; });
  const est = _overview && _overview.spending.recorded_monthly_expense;
  document.getElementById('pf-living').placeholder = est ? `依收支估 ${Math.round(est)}` : '例如 30000';
  form.querySelectorAll('[data-pf-chips]').forEach((box) => {
    const key = box.dataset.pfChips;
    box.innerHTML = _profile.choices[key].map(([v, label]) =>
      `<button type="button" class="chip-btn chip-sm${p[key] === v ? ' active' : ''}" data-v="${v}" data-key="${key}" data-action="pick-profile-chip">${label}</button>`).join('');
  });
  document.getElementById('pf-big-none').checked = Array.isArray(p.big_expenses) && p.big_expenses.length === 0;
  document.getElementById('pf-big-rows').innerHTML = (p.big_expenses || []).map(bigExpenseRow).join('');
  setupCalcInputs(form);
  refreshCalcInputs(form);
  renderProfileSummary();
}

function setProfileOpen(open) {
  document.getElementById('profile-form').hidden = !open;
  document.getElementById('profile-summary').hidden = open;
  document.getElementById('profile-toggle').setAttribute('aria-expanded', String(open));
  renderProfileToggle();
}

/** Nothing for the summary to show yet. */
const profileEmpty = () => !_profile || (_profile.missing.length === _profile.field_count && !_profile.profile.bonus && !_profile.profile.note);
const profileOpen = () => !document.getElementById('profile-form').hidden;
function renderProfileToggle() {
  document.getElementById('profile-toggle').textContent = profileOpen() ? '收起' : profileEmpty() ? '填寫' : '修改';
}

/** From another page that needs one of these fields: the form open at it. */
async function openProfile(field) {
  await goToTab('llm');
  setProfileOpen(true);
  const input = document.querySelector(`[data-pf="${field}"]`);
  input.closest('.settings-row').scrollIntoView({ block: 'center', behavior: 'instant' });
  input.focus({ preventScroll: true });
}

export function renderProfileSummary() {
  const { profile: p, missing, field_count: total, choices } = _profile;
  const year = new Date().getFullYear();
  document.getElementById('profile-count').textContent = `已填 ${total - missing.length}/${total}`;
  const choice = (key) => choices[key].find(([v]) => v === p[key])?.[1];
  const row = (label, value, sub = '') => fact(label, value || '<span class="text-muted">沒填</span>', sub);
  document.getElementById('profile-summary').innerHTML = profileEmpty() ? '' : `<div class="facts">${[
    row('年齡', p.birth_year && `${year - p.birth_year} 歲`),
    row('稅後月收入', p.income && fmtWan(p.income), p.bonus ? `年終 ${fmtWan(p.bonus)}` : ''),
    row('每月生活費', p.monthly_expense && fmtWan(p.monthly_expense)),
    row('收入穩定度', choice('stability')),
    row('投資目標', choice('goal')),
    row('可接受的最大跌幅', p.max_drawdown && `${p.max_drawdown}%`),
    row('未來大筆支出', p.big_expenses && (p.big_expenses.map(bigExpenseLabel).join('、') || '沒有')),
    p.note && row('其他', escapeHtml(p.note)),
  ].filter(Boolean).join('')}</div>`;
  renderProfileToggle();
  // Hints that react to what was typed
  document.getElementById('pf-age-hint').textContent = p.birth_year ? `今年約 ${year - p.birth_year} 歲` : '用來判斷投資期限';
  const nw = _overview && _overview.net_worth;
  document.getElementById('pf-dd-hint').textContent = p.max_drawdown && nw > 0
    ? `以目前淨資產算，大約是帳面少 ${fmtTWD(nw * p.max_drawdown / 100)} 時，你還能照常投入、不會賣出`
    : '淨資產跌這麼多，你還能照常投入、不會賣出';
}

async function saveProfile(changes) {
  try {
    _profile = await api('/api/profile', { method: 'PUT', body: JSON.stringify(changes) });
    renderProfileSummary();
    buildAnalysisPrompt({ reuse: !('monthly_expense' in changes) }); // 每月生活費 is also in 現金可撐幾個月
    // Saved on every change, so a quiet inline note instead of a toast each time
    const el = document.getElementById('profile-saved');
    el.textContent = '已儲存';
    clearTimeout(_pfSavedTimer);
    _pfSavedTimer = setTimeout(() => { el.textContent = ''; }, 1500);
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

function pickProfileChip(key, v) {
  const next = _profile.profile[key] === v ? '' : v; // tap again to clear
  document.querySelectorAll(`[data-pf-chips="${key}"] button`).forEach((b) => b.classList.toggle('active', b.dataset.v === next));
  saveProfile({ [key]: next });
}

function onProfileChange(e) {
  const t = e.target;
  if (t.dataset.pf) saveProfile({ [t.dataset.pf]: t.value.trim() });
  else if (t.closest('.profile-big-row')) saveBigExpenses();
}

// ---- 未來大筆支出: the rows on screen are the source; incomplete ones (no year or amount) aren't saved yet

function bigExpenseRow(e = {}) {
  const year = new Date().getFullYear();
  return `
    <div class="profile-big-row">
      <input type="number" class="input-sm pf-year" data-big="year" min="${year}" max="${year + 50}" placeholder="年份" value="${e.year ?? ''}" aria-label="年份">
      <input type="text" class="input-sm" data-big="what" maxlength="40" placeholder="用途，例如買房" value="${escapeHtml(e.what || '')}" aria-label="用途">
      <label class="settings-input">NT$ <input data-calc class="input-sm pf-amount" data-big="amount" placeholder="金額" value="${e.amount ?? ''}" aria-label="金額"></label>
      <button type="button" class="profile-del" data-action="remove-big-expense" aria-label="刪除" title="刪除">×</button>
    </div>`;
}

function saveBigExpenses() {
  const done = [...document.querySelectorAll('#pf-big-rows .profile-big-row')].map((row) => {
    const field = (k) => row.querySelector(`[data-big="${k}"]`);
    return { year: Number(field('year').value), what: field('what').value.trim(), amount: field('amount').value.trim() };
  }).filter((e) => e.year && e.amount);
  // Nothing complete and 「沒有」 not ticked: not answered yet
  saveProfile({ big_expenses: done.length || document.getElementById('pf-big-none').checked ? done : null });
}

function addBigExpense() {
  document.getElementById('pf-big-none').checked = false;
  document.getElementById('pf-big-rows').insertAdjacentHTML('beforeend', bigExpenseRow({ year: new Date().getFullYear() + 3 }));
  setupCalcInputs(document.getElementById('pf-big-rows'));
  document.querySelector('#pf-big-rows .profile-big-row:last-child [data-big=what]')?.focus();
}

function removeBigExpense(btn) {
  btn.closest('.profile-big-row').remove();
  saveBigExpenses();
}

function setNoBigExpense(none) {
  if (none) document.getElementById('pf-big-rows').innerHTML = '';
  saveBigExpenses();
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'open-profile': (el) => openProfile(el.dataset.field),
  'toggle-profile': () => setProfileOpen(!profileOpen()),
  'pick-profile-chip': (el) => pickProfileChip(el.dataset.key, el.dataset.v),
  'add-big-expense': () => addBigExpense(),
  'remove-big-expense': (el) => removeBigExpense(el),
  'set-no-big-expense': (el) => setNoBigExpense(el.checked),
});
