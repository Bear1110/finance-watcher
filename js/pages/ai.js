// AI 分析：提示詞、關於你、AI 匯入。

// ============================================================
// LLM Analysis
// ============================================================

function getSelectedSections() {
  const sections = [];
  if (document.getElementById('llm-inc-assets')?.checked) sections.push('assets');
  if (document.getElementById('llm-inc-portfolio')?.checked) sections.push('portfolio');
  if (document.getElementById('llm-inc-realized')?.checked) sections.push('realized');
  if (document.getElementById('llm-inc-expenses')?.checked) sections.push('expenses');
  return sections;
}

async function generatePrompt() {
  const sections = getSelectedSections();
  if (sections.length === 0) {
    showToast('請至少勾選一項資料', 'error');
    return;
  }
  try {
    const result = await api('/api/llm/prompt', {
      method: 'POST',
      body: JSON.stringify({ sections }),
    });
    const prompt = result.prompt || '';
    document.getElementById('generated-prompt').value = prompt;
    document.getElementById('prompt-area').style.display = 'block';
    showToast('Prompt 已產生', 'success');
  } catch (err) {
    showToast('產生 Prompt 失敗: ' + err.message, 'error');
  }
}

// ============================================================
// AI 分析 › 關於你 (js/server/profile.js: fields, choices and what is missing come from there)
// ============================================================

let _profile = null; // { profile, missing, field_count, choices }
let _pfSavedTimer = null;

async function loadProfile() {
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
  form.querySelectorAll('[data-pf]').forEach((el) => { el.value = p[el.dataset.pf] ?? ''; });
  const est = _overview && _overview.spending.recorded_monthly_expense;
  document.getElementById('pf-living').placeholder = est ? `依收支估 ${Math.round(est)}` : '例如 30000';
  form.querySelectorAll('[data-pf-chips]').forEach((box) => {
    const key = box.dataset.pfChips;
    box.innerHTML = _profile.choices[key].map(([v, label]) =>
      `<button type="button" class="chip-btn chip-sm${p[key] === v ? ' active' : ''}" data-v="${v}" onclick="pickProfileChip('${key}', '${v}')">${label}</button>`).join('');
  });
  document.getElementById('pf-big-none').checked = Array.isArray(p.big_expenses) && p.big_expenses.length === 0;
  document.getElementById('pf-big-rows').innerHTML = (p.big_expenses || []).map(bigExpenseRow).join('');
  renderProfileSummary();
  // First visit: open the form; afterwards show the one-line summary
  setProfileOpen(_profile.missing.length === _profile.field_count);
}

function setProfileOpen(open) {
  document.getElementById('profile-form').hidden = !open;
  document.getElementById('profile-summary').hidden = open;
  document.getElementById('profile-head').setAttribute('aria-expanded', String(open));
  document.getElementById('profile-card').classList.toggle('open', open);
}

function toggleProfile() {
  setProfileOpen(document.getElementById('profile-form').hidden);
}

function renderProfileSummary() {
  const { profile: p, missing, field_count: total, choices } = _profile;
  const year = new Date().getFullYear();
  document.getElementById('profile-count').textContent = `已填 ${total - missing.length}/${total}`;
  const choice = (key) => choices[key].find(([v]) => v === p[key])?.[1];
  const bits = [
    p.birth_year && `${year - p.birth_year} 歲`,
    p.income && `月收 ${fmtWan(p.income)}`,
    p.monthly_expense && `生活費 ${fmtWan(p.monthly_expense)}`,
    p.stability && `收入${choice('stability')}`,
    p.goal && choice('goal'),
    p.max_drawdown && `可接受跌 ${p.max_drawdown}%`,
    ...(p.big_expenses || []).map(bigExpenseLabel),
    p.big_expenses && p.big_expenses.length === 0 && '近年無大筆支出',
  ].filter(Boolean);
  document.getElementById('profile-summary').innerHTML =
    (bits.length ? `<div>${bits.join(' · ')}</div>` : '<div class="text-muted">還沒填，AI 會先假設或問你</div>') +
    (bits.length && missing.length ? `<div class="profile-missing">沒填：${missing.join('、')} → AI 會先假設或問你</div>` : '');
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
    // Saved on every change, so a quiet inline note instead of a toast each time
    const el = document.getElementById('profile-saved');
    el.textContent = '已儲存';
    clearTimeout(_pfSavedTimer);
    _pfSavedTimer = setTimeout(() => { el.textContent = ''; }, 1500);
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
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
      <label class="settings-input">NT$ <input type="number" class="input-sm pf-amount" data-big="amount" min="0" step="100000" placeholder="金額" value="${e.amount ?? ''}" aria-label="金額"></label>
      <button type="button" class="profile-del" onclick="removeBigExpense(this)" aria-label="刪除" title="刪除">×</button>
    </div>`;
}

function saveBigExpenses() {
  const done = [...document.querySelectorAll('#pf-big-rows .profile-big-row')].map((row) => {
    const v = (k) => row.querySelector(`[data-big="${k}"]`).value.trim();
    return { year: Number(v('year')), what: v('what'), amount: Number(v('amount')) };
  }).filter((e) => e.year && e.amount > 0);
  // Nothing complete and 「沒有」 not ticked: not answered yet
  saveProfile({ big_expenses: done.length || document.getElementById('pf-big-none').checked ? done : null });
}

function addBigExpense() {
  document.getElementById('pf-big-none').checked = false;
  document.getElementById('pf-big-rows').insertAdjacentHTML('beforeend', bigExpenseRow({ year: new Date().getFullYear() + 3 }));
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

// ============================================================
// AI links + AI import
// ============================================================

// Encoded prompts longer than this aren't put in links: chat sites reject very long URLs.
const AI_LINK_MAX = 7000;

/** AI chat sites. prefill: ?q= on the url fills the chat box (without sending); the rest get the prompt by paste. */
const AI_SITES = [
  { name: 'ChatGPT', url: 'https://chatgpt.com/', prefill: true },
  { name: 'Claude', url: 'https://claude.ai/new', prefill: true },
  { name: 'Gemini', url: 'https://gemini.google.com/app' },
  { name: 'Copilot', url: 'https://copilot.microsoft.com/' },
  { name: 'Grok', url: 'https://grok.com/' },
  { name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
];

let _aiImportPrompt = '';
/** The prompt each `.ai-actions[data-ai]` block hands to the AI, read when a button is clicked. */
const AI_PROMPTS = {
  analysis: () => document.getElementById('generated-prompt').value, // the user may have edited it
  import: () => _aiImportPrompt,
  annual: () => document.getElementById('annual-prompt').value, // the user may have edited it
  mix: () => document.getElementById('mix-prompt').value,
};

/** 複製提示詞 plus every AI site button, always all of them (drawn once; the prompt is read on click),
 *  and a status line that stays: a toast is gone by the time the user is back from the AI's tab. */
function renderAISites() {
  const buttons = '<button type="button" class="btn btn-primary btn-sm" data-copy><span class="i" data-icon="copy"></span>複製提示詞</button>' +
    AI_SITES.map(s =>
      `<a class="btn btn-outline btn-sm" data-site="${s.name}" href="${s.url}" target="_blank" rel="noopener noreferrer">${s.name}</a>`).join('') +
    '<p class="ai-status" aria-live="polite"></p>';
  document.querySelectorAll('.ai-actions[data-ai]').forEach(el => { el.innerHTML = buttons; applyIcons(el); });
}

function setAIStatus(block, text, ok = true) {
  const el = block.querySelector('.ai-status');
  el.textContent = text;
  el.classList.toggle('error', !ok);
}

// A click copies the prompt and opens the site, pre-filled where the site supports it and the prompt
// fits in a URL — so the buttons never come and go with the prompt's length, and the mobile apps
// that ignore ?q= still get it by paste. The href is set before the browser follows the link.
document.addEventListener('click', (e) => {
  const block = e.target.closest('.ai-actions[data-ai]');
  const button = block && e.target.closest('[data-site], [data-copy]');
  if (!button) return;
  const prompt = AI_PROMPTS[block.dataset.ai]();
  if (!prompt) { e.preventDefault(); setAIStatus(block, '提示詞還在準備，等一下再按一次', false); return; }
  const site = AI_SITES.find(s => s.name === button.dataset.site);
  const q = encodeURIComponent(prompt);
  const prefilled = site && site.prefill && q.length <= AI_LINK_MAX;
  if (site) button.href = prefilled ? `${site.url}?q=${q}` : site.url;
  const time = new Date().toTimeString().slice(0, 5);
  let msg;
  if (!site) msg = `✓ 已複製提示詞（${time}），到 AI 對話框貼上即可`;
  else if (prefilled) msg = `✓ 已開啟 ${site.name} 並帶入提示詞，也複製了一份（${time}）`;
  else msg = `✓ 已開啟 ${site.name} 並複製提示詞（${time}）：${site.prefill ? '提示詞太長帶不進去，' : ''}在對話框貼上即可`;
  navigator.clipboard.writeText(prompt)
    .then(() => setAIStatus(block, msg))
    .catch(() => setAIStatus(block, '複製失敗：請在下面的文字框全選後手動複製', false));
});

let _aiImportMode = 'add'; // 'replace' = 以對帳單取代 (stock trades)
let _aiImportKindLabels = {}; // kind id -> label, from /api/ai-import/kinds

/** Builds the kind checkboxes once, then refreshes the prompt and links. */
async function initAIImport(preselect) {
  try {
    if (!Object.keys(_aiImportKindLabels).length) {
      const kinds = await api('/api/ai-import/kinds');
      document.getElementById('ai-import-kinds').innerHTML = kinds.map(k => `
        <label class="llm-check"><input type="checkbox" value="${k.id}" checked onchange="refreshAIImportPrompt()"> ${escapeHtml(k.label)}</label>`).join('');
      _aiImportKindLabels = Object.fromEntries(kinds.map(k => [k.id, k.label]));
    }
    if (preselect) {
      document.querySelectorAll('#ai-import-kinds input').forEach(cb => { cb.checked = cb.value === preselect; });
    }
    await refreshAIImportPrompt();
  } catch (err) {
    showToast('AI 匯入初始化失敗: ' + err.message, 'error');
  }
}

const aiImportKinds = () => [...document.querySelectorAll('#ai-import-kinds input:checked')].map(cb => cb.value);

async function refreshAIImportPrompt() {
  const kinds = aiImportKinds();
  document.getElementById('ai-import-steps').style.display = kinds.length ? '' : 'none';
  if (!kinds.length) return;
  const { prompt } = await api('/api/ai-import/prompt', { method: 'POST', body: JSON.stringify({ kinds }) });
  _aiImportPrompt = prompt;
}

/** From another tab (e.g. 收支): open the AI page with only that kind checked. */
async function openAIImport(kind) {
  goToTab('llm');
  await initAIImport(kind);
  document.getElementById('ai-import-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function previewAIImport() {
  const text = document.getElementById('ai-import-text').value;
  const out = document.getElementById('ai-import-preview');
  if (!text.trim()) {
    showToast('請先貼上 AI 的回覆', 'error');
    return;
  }
  try {
    const parsed = await api('/api/ai-import/parse', { method: 'POST', body: JSON.stringify({ text, kinds: aiImportKinds(), mode: _aiImportMode }) });
    const replacing = _aiImportMode === 'replace' && Object.values(parsed).some(r => r.plan);
    const blocked = replacing && Object.values(parsed).some(r => r.plan && !r.plan.ok);
    const total = Object.values(parsed).reduce((n, r) => n + r.records.length, 0);
    out.innerHTML = Object.entries(parsed).map(([kind, r]) => renderImportSection(kind, r)).join('') +
      (blocked ? '<p class="import-error">上面列的問題解決前不能取代；可以取消勾選，改用一般匯入（只新增、略過重複）。</p>'
        : total ? `<button class="btn btn-primary" onclick="withBusy(this, commitAIImport)">${replacing ? '確認取代並匯入' : '確認匯入'} ${total} 筆</button>`
        : '<p class="form-hint">沒有新的資料可以匯入。</p>');
  } catch (err) {
    out.innerHTML = `<p class="import-error">${escapeHtml(err.message)}</p>`;
  }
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
  const label = _aiImportKindLabels[kind] || kind;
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
    <label class="inline-check"><input type="checkbox" ${on ? 'checked' : ''} onchange="setAIImportMode(this.checked)"> 以對帳單取代這幾檔股票的交易</label>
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

/** Settings: delete every self-account trade and holding (before re-importing full statements). */
async function clearStockData() {
  const market = document.getElementById('clear-stock-market').value;
  const name = { TW: '台股', US: '美股', ALL: '台股與美股' }[market];
  try {
    const c = await api('/api/stocks/clear', { method: 'POST', body: JSON.stringify({ market, dry: true }) });
    // An older copy of the delete code (mixed versions right after a deploy) ignores `market`
    if (c.market !== market) return showToast('網頁版本不一致，沒有刪除任何東西：請重新整理後再試', 'error');
    if (!c.transactions && !c.holdings) return showToast(`沒有${name}的交易或持倉可以清除`, 'info');
    const kept = `${market === 'ALL' ? '' : `${market === 'TW' ? '美股' : '台股'}、`}股利、資產快照、收支、代管帳戶不受影響。`;
    const sure = await confirmTyped({
      title: `清除${name}交易與持倉`,
      items: [`刪除自己帳戶${name}的 <strong>${c.transactions}</strong> 筆交易（含匯入持倉、歷史損益）與 <strong>${c.holdings}</strong> 檔持倉`,
        '試算表上的這些資料也會一起刪除，無法復原', kept],
      note: '建議先到「備份與危險區」下載備份。',
      word: '清除',
    });
    if (!sure) return;
    await api('/api/stocks/clear', { method: 'POST', body: JSON.stringify({ market, expect: { transactions: c.transactions, holdings: c.holdings } }) });
    showToast(`已清除 ${c.transactions} 筆交易、${c.holdings} 檔持倉`, 'success');
  } catch (err) {
    showToast('清除失敗: ' + err.message, 'error');
  }
}

async function commitAIImport() {
  const text = document.getElementById('ai-import-text').value;
  try {
    const counts = await api('/api/ai-import/commit', { method: 'POST', body: JSON.stringify({ text, kinds: aiImportKinds(), mode: _aiImportMode }) });
    const n = Object.values(counts).reduce((a, b) => a + b, 0);
    showToast(`已匯入 ${n} 筆`, 'success');
    document.getElementById('ai-import-text').value = '';
    document.getElementById('ai-import-preview').innerHTML = '';
    _aiImportMode = 'add';
  } catch (err) {
    showToast('匯入失敗: ' + err.message, 'error');
  }
}
