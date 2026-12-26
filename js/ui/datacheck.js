// 資料檢查：總覽、績效、設定共用。

/** /api/data-check (price history, Yahoo dividends: slow), shared until data changes (invalidateDataCheck). */
let _dataCheckPromise = null;
function getDataCheck() {
  _dataCheckPromise ||= api('/api/data-check').catch(err => { _dataCheckPromise = null; throw err; });
  return _dataCheckPromise;
}
function invalidateDataCheck() { _dataCheckPromise = null; }
const dataCheckWarnings = (d) => (d.checks || []).filter(c => c.level === 'warn');

/** A data check's affected records, collapsed. withDetail: put the explanation inside (the dashboard has no room for it). */
function checkItemsHtml(c, withDetail = false) {
  if (!c.items || !c.items.length) return '';
  return `<details class="check-items"><summary>看明細（${c.items.length}）</summary>
    ${withDetail && c.detail ? `<p>${escapeHtml(c.detail)}</p>` : ''}<ul>${c.items.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></details>`;
}

/** Warning count next to the performance note, linking to the settings page */
async function loadDataCheckBadge() {
  const badge = document.getElementById('perf-check-badge');
  if (!badge) return;
  let d;
  try {
    d = await getDataCheck();
  } catch (_) { return; }
  const warns = dataCheckWarnings(d).length;
  badge.innerHTML = warns ? ` · <a href="#settings" onclick="goToTab('settings');return false">⚠ 資料檢查 ${warns} 項提醒</a>` : '';
}

const CHECK_ICONS = { warn: '⚠', info: 'ℹ', ok: '✓' };
const CHECK_ACTIONS = {
  start_date: ['設定起算日', () => document.getElementById('perf-start-date').focus()],
  transactions: ['到交易', () => goToTab('stocks', 'transactions')],
  dividends: ['到股利', () => goToTab('stocks', 'dividends')],
  assets: ['新增快照', () => openSnapshotModal()],
  portfolio: ['看分析', () => goToTab('stocks', 'portfolio')],
  expenses: ['去記帳', () => goToTab('expenses')],
  recurring: ['去記', async () => {
    // the list only shows on this month's page: go there, not to the month last looked at
    const t = todayStr();
    document.getElementById('exp-year-filter').value = t.slice(0, 4);
    document.getElementById('exp-month-filter').value = String(Number(t.slice(5, 7)));
    _expAutoMonth = false;
    await goToTab('expenses');
    await renderRecurring(expYear(), expMonth()); // its list comes from its own request
    document.getElementById('exp-recurring-card').scrollIntoView({ block: 'start', behavior: 'instant' });
  }],
  settings: ['去設定', () => goToTab('settings')],
};

async function loadDataCheck() {
  const list = document.getElementById('data-check-list');
  if (!list) return;
  list.innerHTML = '<p class="text-muted">檢查中…</p>';
  let d;
  try {
    invalidateDataCheck(); // the settings page always rechecks
    d = await getDataCheck();
  } catch (err) {
    list.innerHTML = `<p class="negative">檢查失敗：${err.message}</p>`;
    return;
  }
  document.getElementById('perf-start-date').value = d.start_setting || '';
  const sug = document.getElementById('perf-start-suggest');
  sug.dataset.date = d.suggested_start || '';
  sug.style.display = d.suggested_start && d.suggested_start !== d.start_setting ? '' : 'none';
  sug.textContent = `套用建議：${d.suggested_start}（匯入持倉後第一筆實際交易）`;

  const order = { warn: 0, info: 1, ok: 2 };
  list.innerHTML = (d.checks || []).slice().sort((a, b) => order[a.level] - order[b.level]).map(c => {
    const action = CHECK_ACTIONS[c.action];
    return `<div class="check-item check-${c.level}">
      <div class="check-title"><span class="check-icon">${CHECK_ICONS[c.level] || ''}</span><span>${escapeHtml(c.title)}</span>
        ${action ? `<button type="button" class="btn btn-outline btn-sm" onclick="CHECK_ACTIONS['${c.action}'][1]()">${action[0]}</button>` : ''}</div>
      ${c.detail ? `<div class="check-detail">${escapeHtml(c.detail)}</div>` : ''}
      ${checkItemsHtml(c)}
    </div>`;
  }).join('');
}

async function savePerfStartDate(value) {
  const v = value !== undefined ? value : document.getElementById('perf-start-date').value;
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ perf_start_date: v }) });
    showToast(v ? `績效起算日已設為 ${v}` : '已清除績效起算日', 'success');
    loadDataCheck();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

function applySuggestedStart() {
  const date = document.getElementById('perf-start-suggest').dataset.date;
  if (date) savePerfStartDate(date);
}
