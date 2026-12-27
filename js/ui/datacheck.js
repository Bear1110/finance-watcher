// 資料檢查：總覽、績效、設定共用。

/** /api/data-check (price history, Yahoo dividends: slow), shared until data changes (invalidateDataCheck). */
let _dataCheckPromise = null;
function getDataCheck() {
  _dataCheckPromise ||= api('/api/data-check').catch(err => { _dataCheckPromise = null; throw err; });
  return _dataCheckPromise;
}
let _dashChecks = []; // its warnings as 總覽's alerts (dashboard.js), kept while the page is drawn again
function invalidateDataCheck() { _dataCheckPromise = null; _dashChecks = []; }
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
  start_date: ['設定起算日', async () => {
    if (routeName() !== 'settings') await goToTab('settings');
    document.getElementById('perf-start-date').focus();
  }],
  transactions: ['到交易', () => goToTab('stocks', 'transactions')],
  dividends: ['到股利', () => goToTab('stocks', 'dividends')],
  assets: ['新增快照', () => openSnapshotModal()],
  portfolio: ['看分析', () => goToTab('stocks', 'portfolio')],
  expenses: ['去記帳', () => goToTab('expenses')],
  recurring: ['去記', async () => {
    await goToTab('expenses');
    document.getElementById('exp-recurring-card').scrollIntoView({ block: 'start', behavior: 'instant' });
  }],
  settings: ['去設定', () => goToTab('settings')],
};
/** The button of a check or reminder ({ action }) that has somewhere to go. */
const checkActionBtn = ({ action: key }) => (CHECK_ACTIONS[key]
  ? `<button type="button" class="btn btn-outline btn-sm" onclick="CHECK_ACTIONS['${key}'][1]()">${CHECK_ACTIONS[key][0]}</button>` : '');
