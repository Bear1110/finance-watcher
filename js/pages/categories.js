// 設定 › 收支分類：把意思一樣的分類合併、隱藏用不到的（js/server/expenses.js）。

import { hiddenCatKeys, setHiddenCats } from './expense-form.js';
import { onAction } from '../ui/actions.js';
import { api, catDisplay, escapeAttr, escapeHtml, toast } from '../ui/core.js';
import { confirmOver, withBusy } from '../ui.js';


let _catSettings = null;
let _catMerging = null; // the category whose row shows 合併到 [select]

export async function loadCategorySettings() {
  try {
    _catSettings = await api('/api/expenses/categories');
  } catch (err) {
    document.getElementById('cat-settings-list').innerHTML = `<p class="form-hint">${escapeHtml(err.message)}</p>`;
    return;
  }
  setHiddenCats(hiddenCatKeys(_catSettings));
  renderCategorySettings();
}

function renderCategorySettings() {
  if (!_catSettings) return;
  const type = document.getElementById('cat-settings-type').value;
  const list = _catSettings[type];
  document.getElementById('cat-settings-title').textContent = `看 ${list.length} 個${type === 'income' ? '收入' : '支出'}分類`;
  document.getElementById('cat-settings-list').innerHTML = list.map(c => {
    const name = escapeAttr(c.name);
    const label = escapeHtml(catDisplay(c.name));
    const meta = c.count ? `${c.count} 筆` : '沒用過';
    if (_catMerging === c.name) {
      const targets = list.filter(x => x.name !== c.name && !x.hidden);
      return `<div class="cat-set-row merging">
          <span class="cat-set-name">${label}</span>
          <label class="cat-set-merge">併到 <select class="input-sm" data-keep-select id="cat-merge-to">${targets.map(x => `<option value="${escapeAttr(x.name)}">${escapeHtml(catDisplay(x.name))}</option>`).join('')}</select></label>
          <span class="cat-set-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="cat-merge-cancel">取消</button>
            <button type="button" class="btn btn-primary btn-sm" data-cat="${name}" data-action="cat-merge">合併</button>
          </span>
        </div>`;
    }
    return `<div class="cat-set-row${c.hidden ? ' is-hidden' : ''}">
        <span class="cat-set-name">${label}${c.hidden ? ' <small class="text-muted">（已隱藏）</small>' : ''}</span>
        <span class="cat-set-meta">${meta}</span>
        <span class="cat-set-actions">
          ${c.count ? `<button type="button" class="btn btn-outline btn-sm" data-cat="${name}" data-action="cat-merge-start">合併到…</button>` : ''}
          <button type="button" class="btn btn-outline btn-sm" data-cat="${name}" data-action="cat-hide" data-hide="${!c.hidden}">${c.hidden ? '顯示' : '隱藏'}</button>
        </span>
      </div>`;
  }).join('');
}

function setCatMerging(name) {
  _catMerging = name;
  renderCategorySettings();
}

async function mergeCategory(from) {
  const type = document.getElementById('cat-settings-type').value;
  const to = document.getElementById('cat-merge-to').value;
  const n = _catSettings[type].find(c => c.name === from)?.count || 0;
  if (!to || !(await confirmOver({ title: `把「${from}」的 ${n} 筆紀錄都改成「${to}」？`, items: [`「${from}」之後不會出現在記帳視窗`], confirm: '合併' }))) return;
  try {
    const r = await api('/api/expenses/merge-category', { method: 'POST', body: JSON.stringify({ type, from, to }) });
    toast(`已把 ${r.moved} 筆紀錄改成「${to}」`, 'success');
    _catMerging = null;
    await loadCategorySettings();
  } catch (err) {
    toast('合併失敗: ' + err.message, 'error');
  }
}

async function toggleCategoryHidden(name, hidden) {
  const type = document.getElementById('cat-settings-type').value;
  try {
    await api('/api/expenses/hide-category', { method: 'POST', body: JSON.stringify({ type, name, hidden }) });
    await loadCategorySettings();
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'cat-merge-start': (el) => setCatMerging(el.dataset.cat),
  'cat-merge-cancel': () => setCatMerging(null),
  'cat-merge': (el) => withBusy(el, () => mergeCategory(el.dataset.cat)),
  'cat-hide': (el) => withBusy(el, () => toggleCategoryHidden(el.dataset.cat, el.dataset.hide === 'true')),
  'render-category-settings': () => renderCategorySettings(),
});
