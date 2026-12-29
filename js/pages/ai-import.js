// AI 匯入：選要匯入什麼、把提示詞和資料交給 AI、貼回它的回覆，預覽後寫入（js/server/aiimport.js）。

import { go } from '../app.js';
import { onAction } from '../ui/actions.js';
import { checkedValues } from '../ui/controls.js';
import { api, catDisplay, escapeHtml, expAmountCell, fmt, fmtCur, fmtNum, fmtPLCur, fmtPrice, fmtTWD, fmtUSD, plClass, toast } from '../ui/core.js';

import { stockHTML, stockText } from '../ui/stocks.js';
import { withBusy } from '../ui.js';

let _aiImportMode = 'add'; // 'replace' = 以對帳單取代 (stock trades)
let _aiImportKinds = {}; // kind id -> label, from /api/ai-import/kinds
let _aiImportPick = null; // the kind another page asked for (openAIImport)
export let _aiImportParsed = null; // the preview on screen, from /api/ai-import/parse
let _aiImportRun = 0; // the preview being read: an older answer isn't drawn over it

/** Where each kind's records are shown, for the way there after an import. */
const IMPORT_PAGES = { expenses: 'expenses', transactions: 'transactions', asset_snapshots: 'overview' };

/** From another page (e.g. 收支): the import page with only that kind ticked. */
export function openAIImport(kind) {
  _aiImportPick = kind;
  return go('import', { top: true });
}

/** Page opened (or redrawn): builds the kind checkboxes once; opened for one kind, ticks that one. */
export async function loadAIImport() {
  const pick = _aiImportPick;
  _aiImportPick = null;
  try {
    const box = document.getElementById('ai-import-kinds');
    if (!box.children.length) {
      const kinds = await api('/api/ai-import/kinds');
      _aiImportKinds = Object.fromEntries(kinds.map(k => [k.id, k.label]));
      box.innerHTML = kinds.map(k => `
        <label class="llm-check"><input type="checkbox" value="${k.id}" data-change="import-kinds-change">
          <span class="check-text"><strong>${escapeHtml(k.label)}</strong><small>${escapeHtml(k.from)}</small></span></label>`).join('');
    }
    if (pick) {
      box.querySelectorAll('input').forEach(cb => { cb.checked = cb.value === pick; });
      resetImportPreview();
    }
    await refreshImportPrompt(); // it lists the categories in use, which may have changed
  } catch (err) {
    toast('AI 匯入載入失敗: ' + err.message, 'error');
  }
}

const aiImportKinds = () => checkedValues('ai-import-kinds');

function onImportKindsChange() {
  resetImportPreview();
  return refreshImportPrompt();
}

async function refreshImportPrompt() {
  const kinds = aiImportKinds();
  document.getElementById('ai-import-steps').hidden = !kinds.length;
  const box = document.getElementById('ai-import-prompt');
  box.value = '';
  if (!kinds.length) return;
  const { prompt } = await api('/api/ai-import/prompt', { method: 'POST', body: JSON.stringify({ kinds }) });
  if (String(kinds) === String(aiImportKinds())) box.value = prompt;
}

/** The preview is of the text and kinds as they were: gone when either changes, so what is confirmed is what was shown. */
function resetImportPreview() {
  _aiImportRun++;
  _aiImportMode = 'add';
  _aiImportParsed = null;
  document.getElementById('ai-import-preview').innerHTML = '';
}

/** Reads the pasted reply and lists what would be added; nothing is saved yet. */
async function previewAIImport() {
  const text = document.getElementById('ai-import-text').value;
  if (!text.trim()) {
    toast('請先貼上 AI 的回覆', 'error');
    return;
  }
  const run = ++_aiImportRun;
  try {
    const parsed = await api('/api/ai-import/parse', { method: 'POST', body: JSON.stringify({ text, kinds: aiImportKinds(), mode: _aiImportMode }) });
    if (run !== _aiImportRun) return; // the text or the kinds changed meanwhile
    _aiImportParsed = parsed;
    drawImportPreview();
  } catch (err) {
    if (run !== _aiImportRun) return;
    _aiImportParsed = null;
    document.getElementById('ai-import-preview').innerHTML = `<p class="import-error">${escapeHtml(err.message)}</p>`;
  }
}

export function drawImportPreview() {
  const parsed = _aiImportParsed;
  const replacing = _aiImportMode === 'replace' && Object.values(parsed).some(r => r.plan);
  const blocked = replacing && Object.values(parsed).some(r => r.plan && !r.plan.ok);
  const total = Object.values(parsed).reduce((n, r) => n + r.records.length, 0);
  document.getElementById('ai-import-preview').innerHTML = Object.entries(parsed).map(([kind, r]) => renderImportSection(kind, r)).join('') +
    (blocked ? '<p class="import-error">上面列的問題解決前不能取代；可以取消勾選，改用一般匯入（只新增、略過重複）。</p>'
      : total ? `<button type="button" class="btn btn-primary" data-action="commit-ai-import">${replacing ? '確認取代並匯入' : '確認匯入'} ${total} 筆</button>`
      : '<p class="form-hint">沒有新的資料可以匯入。</p>');
}

/** Preview columns per kind: [header, cell(row) -> html]. */
const IMPORT_COLUMNS = {
  expenses: [
    ['日期', e => e.date],
    ['類型', e => `<span class="tag-${e.type}">${e.type === 'income' ? '收入' : '支出'}</span>`],
    ['分類', e => escapeHtml(catDisplay(e.category))],
    ['金額', expAmountCell],
    ['備註', e => escapeHtml(e.note || '')],
  ],
  transactions: [
    ['日期', t => t.date],
    ['股票', t => stockHTML(t.symbol)],
    ['買賣', t => `<span class="tag-${t.action === 'BUY' ? 'income' : 'expense'}">${t.action === 'BUY' ? '買進' : '賣出'}</span>`],
    ['股數', t => fmt(t.shares)],
    ['成交價', t => fmtPrice(t.price, t.currency)],
    ['手續費 / 稅', t => `${fmtCur(t.fee, t.currency)} / ${fmtCur(t.tax, t.currency)}`],
    ['損益', t => (t.history ? `<span class="${plClass(t.realized_pl)}">${fmtPLCur(t.realized_pl, t.currency)}</span>` : '<span class="text-muted">自動計算</span>')],
    ['備註', t => escapeHtml(t.note || '') + (t.flags || []).map(f => `<div class="import-flag">${escapeHtml(f)}</div>`).join('')],
  ],
  asset_snapshots: [
    ['日期', s => s.date],
    ['台幣現金', s => fmtTWD(s.cash_twd)],
    ['美金現金', s => fmtUSD(s.cash_usd)],
    ['股票市值（當天）', s => fmtTWD(s.stock_value_twd)],
    ['合計', s => `<strong>${fmtTWD(s.total_asset)}</strong>`],
    ['備註', s => escapeHtml(s.note || '')],
  ],
};

/** Preview of one kind: counts, warnings, the rows to add (first 100) and the rows that were skipped. */
function renderImportSection(kind, r) {
  const label = _aiImportKinds[kind] || kind;
  const head = `<p class="import-summary"><strong>${escapeHtml(label)}</strong>：新增 ${r.records.length} 筆` +
    (r.duplicates ? `，略過 ${r.duplicates} 筆重複` : '') + (r.errors.length ? `，${r.errors.length} 筆無法匯入` : '') + '</p>';
  const warnings = (r.warnings || []).map(w => `<p class="import-warning">${escapeHtml(w)}</p>`).join('');
  const cols = IMPORT_COLUMNS[kind] || [];
  const table = r.records.length && cols.length ? `<div class="table-wrap"><table class="m-list">
    <thead><tr>${cols.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${r.records.slice(0, 100).map(row => `<tr>${cols.map(([, cell]) => `<td>${cell(row)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>` + (r.records.length > 100 ? '<p class="form-hint">只顯示前 100 筆。</p>' : '') : '';
  const errors = r.errors.length ? `<ul class="import-errors">${r.errors.map(x => `<li>第 ${x.index + 1} 筆：${escapeHtml(x.error)}</li>`).join('')}</ul>` : '';
  return head + (r.plan ? renderReplacePlan(r.plan) : '') + warnings + table + errors;
}

/** The 「以對帳單取代」 option; when checked, what will be removed and the reworked 匯入持倉. */
function renderReplacePlan(plan) {
  const on = _aiImportMode === 'replace';
  const syms = plan.symbols.map(s => escapeHtml(stockText(s.symbol))).join('、');
  let html = `<div class="replace-box">
    <label class="inline-check"><input type="checkbox" ${on ? 'checked' : ''} data-change="ai-import-mode"> 以對帳單取代這幾檔股票的交易</label>
    <p class="form-hint">把 ${syms} 在下面各自期間內的舊交易換成這份對帳單；期間開始前的持股用一筆「匯入持倉」補上（由目前持股倒推）。
    同一檔股票如果在別的券商帳戶也有交易，請不要勾：那些交易會一起被刪掉。</p>`;
  if (on) {
    html += plan.problems.map(x => `<p class="replace-problem">✗ ${escapeHtml(x)}</p>`).join('') +
      plan.checks.map(x => `<p class="replace-check">✓ ${escapeHtml(x)}</p>`).join('');
    html += plan.symbols.map(s => {
      const before = s.transfers.length
        ? s.transfers.map(t => `${t.date} ${fmt(t.shares)} 股`).join('、') : '（沒有）';
      const after = s.transfer ? `${s.transfer.date} ${fmt(s.transfer.shares)} 股 @ ${fmtNum(s.transfer.price, 2)}` : '（刪除）';
      const rows = s.remove.map(t => `<li>${t.date} ${t.action === 'BUY' ? '買進' : '賣出'} ${fmt(t.shares)} 股 @ ${fmtNum(t.price, 2)}${t.history ? '（歷史損益）' : ''}${t.note ? ' · ' + escapeHtml(t.note) : ''}</li>`).join('');
      return `<details class="replace-symbol"><summary><strong>${stockHTML(s.symbol)}</strong>（${s.start} ~ ${s.end}）：刪除 ${s.remove.length} 筆舊交易；
        匯入持倉 ${before} → ${after}；匯入後持股 ${fmt(s.current)} 股（不變）</summary>
        ${rows ? `<ul>${rows}</ul>` : '<p class="form-hint">期間內沒有舊交易。</p>'}</details>`;
    }).join('');
  }
  return html + '</div>';
}

function setAIImportMode(replace) {
  _aiImportMode = replace ? 'replace' : 'add';
  previewAIImport();
}

async function commitAIImport() {
  const text = document.getElementById('ai-import-text').value;
  try {
    const counts = await api('/api/ai-import/commit', { method: 'POST', body: JSON.stringify({ text, kinds: aiImportKinds(), mode: _aiImportMode }) });
    const added = Object.entries(counts).filter(([, n]) => n);
    document.getElementById('ai-import-text').value = '';
    resetImportPreview();
    // Both: the line stays with the way there, the toast is seen even if a double tap already went there
    const done = added.length ? `已匯入${added.map(([kind, n]) => `${_aiImportKinds[kind]} ${n} 筆`).join('、')}` : '這些資料都已經有了，沒有新增';
    toast(done, added.length ? 'success' : 'info');
    document.getElementById('ai-import-preview').innerHTML = `<p class="import-done">✓ ${escapeHtml(done)}</p>
      <div class="settings-actions">${added.map(([kind]) =>
        `<button type="button" class="btn btn-outline" data-action="go-route" data-route="${IMPORT_PAGES[kind]}">看${escapeHtml(_aiImportKinds[kind])}</button>`).join('')}</div>`;
  } catch (err) {
    toast('匯入失敗: ' + err.message, 'error');
  }
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'open-ai-import': (el) => openAIImport(el.dataset.kind),
  'import-kinds-change': () => onImportKindsChange(),
  'ai-import-mode': (el) => setAIImportMode(el.checked),
  'reset-import-preview': () => resetImportPreview(),
  'preview-ai-import': (el) => withBusy(el, previewAIImport),
  'preview-ai-import-soon': () => setTimeout(previewAIImport), // 貼上後輸入框的內容才會變
  'commit-ai-import': (el) => withBusy(el, commitAIImport),
});
