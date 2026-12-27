// Entry point: loads the local tables, registers the API handlers,
// starts the Google Sheets sync and wires the cloud / import controls.

import * as db from './server/db.js';
import { route, handle } from './server/router.js';
import { badRequest, body } from './server/util.js';
import { calcInfo } from './server/amount.js';
import { VERSION } from './version.js';
import { watchForUpdate } from './update.js';
import { initTabbar } from './tabbar.js';
import * as sync from './cloud/sync.js';
import { BACKUP_FORMAT, BACKUP_GROUPS } from './server/settings.js';

// Route registration happens on import.
import './server/assets.js';
import './server/stocks.js';
import './server/portfolio.js';
import './server/lookthrough.js';
import './server/overview.js';
import './server/other_assets.js';
import './server/twr.js';
import './server/performance.js';
import './server/datacheck.js';
import './server/dividends.js';
import './server/divyield.js';
import './server/etfmix.js';
import './server/expenses.js';
import { expensePeriod } from './server/spending.js';
import './server/recurring.js';
import { addQuestion } from './server/llm.js';
import './server/annual.js';
import './server/managed.js';
import './server/settings.js';
import './server/aiimport.js';
import './server/profile.js';
import './server/names.js';
import { EXPENSE_CATEGORIES, EXPENSE_CURRENCIES, TAG_RE, expenseListSummary, noteTags, recentDays } from './server/expenses.js';
import { txnListSummary, txnYears, tradeAmount } from './server/stocks.js';

db.load();

route('GET', '/api/version', () => ({ version: VERSION }));

// ---------------------------------------------------------------- import


/** Validate an import file and count rows per table. */
function validateBackup(data) {
  if (!data || typeof data !== 'object' || data.format !== BACKUP_FORMAT || typeof data.tables !== 'object') {
    throw badRequest('不是本網站的備份檔');
  }
  const counts = {};
  for (const t of db.SYNCED_TABLES) {
    const rows = data.tables[t];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw badRequest(`${t} 格式錯誤`);
    counts[t] = rows.length;
  }
  if (!Object.keys(counts).length) throw badRequest('檔案裡沒有任何資料表');
  return counts;
}

// Replaces every table present in the file. Rows keep their ids so references
// (account_id) stay valid.
route('POST', '/api/import', async (req) => {
  const data = body(req);
  const counts = validateBackup(data);
  await db.transaction(async () => {
    for (const t of Object.keys(counts)) {
      const rows = data.tables[t];
      db.removeWhere(t, () => true);
      for (const r of rows) db.insert(t, r);
    }
  });
  return { status: 'imported', counts };
});

/** Checkboxes for BACKUP_GROUPS; counts: { table: rows } shows how many each group holds. */
function groupChecks(groups, counts) {
  return groups.map((g) => {
    const n = counts ? g.tables.reduce((s, t) => s + (counts[t] || 0), 0) : null;
    return `<label class="llm-check"><input type="checkbox" value="${g.key}" checked> ${g.label}${n == null ? '' : `（${n} 筆）`}</label>`;
  }).join('');
}
const checkedGroups = (box) => [...box.querySelectorAll('input:checked')].map((i) => i.value);

document.getElementById('backup-groups').innerHTML = groupChecks(BACKUP_GROUPS);

let pendingImport = null;

function onImportFile(e) {
  const file = e.target.files?.[0];
  const box = document.getElementById('import-preview');
  pendingImport = null;
  box.innerHTML = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const counts = validateBackup(data);
      pendingImport = data;
      const present = BACKUP_GROUPS.filter((g) => g.tables.some((t) => t in counts));
      box.innerHTML = `<div class="card import-card">
        <div>${data.exported_at ? `匯出時間：${escapeHtml(data.exported_at)}` : ''}</div>
        <p class="form-hint">檔案裡有這些資料，勾選要匯入的類別：</p>
        <div class="llm-checkboxes" id="import-groups">${groupChecks(present, counts)}</div>
        <button type="button" class="btn btn-primary btn-sm" id="import-confirm">取代所選類別並匯入</button>
      </div>`;
      document.getElementById('import-confirm').onclick = confirmImport;
    } catch (err) {
      box.innerHTML = `<p class="text-danger">${escapeHtml(err.message)}</p>`;
    }
  };
  reader.readAsText(file);
}

async function confirmImport() {
  if (!pendingImport) return;
  const keys = checkedGroups(document.getElementById('import-groups'));
  if (!keys.length) return window.showToast?.('請至少勾選一類', 'error');
  const chosen = BACKUP_GROUPS.filter((g) => keys.includes(g.key));
  if (!confirm(`匯入會取代目前的「${chosen.map((g) => g.label).join('、')}」（登入時也會同步到試算表），確定嗎？`)) return;
  // Send only the chosen groups' tables: the importer replaces exactly the tables it receives
  const tables = {};
  for (const g of chosen) for (const t of g.tables) if (t in pendingImport.tables) tables[t] = pendingImport.tables[t];
  try {
    const res = await handle('/api/import', { method: 'POST', body: { ...pendingImport, tables } });
    const total = Object.values(res.counts).reduce((a, b) => a + b, 0);
    window.showToast?.(`已匯入 ${total} 筆`, 'success');
    pendingImport = null;
    document.getElementById('import-preview').innerHTML = '';
    document.getElementById('import-file').value = '';
    window.fwRefresh?.();
  } catch (err) {
    window.showToast?.('匯入失敗：' + err.message, 'error');
  }
}

// ---------------------------------------------------------------- cloud UI

const STATUS_TEXT = {
  local: '本機', 'signed-out': '未登入', expired: '需要重新連線', syncing: '同步中…',
  synced: '已同步', pending: '待同步', error: '同步失敗', idle: '本機',
};

const SYNC_ICON = { synced: 'cloud-check', pending: 'cloud-up', syncing: 'cloud-sync' }; // the rest: cloud-off

/** For the page (pages/dashboard.js 開始使用): signed in or not. */
window.fwCloud = () => ({ email: sync.auth.getEmail() });

function renderCloudStatus() {
  const st = sync.state;
  const pill = document.getElementById('sync-pill');
  if (pill) {
    pill.dataset.status = st.status;
    const n = st.status !== 'syncing' && st.status !== 'local' ? db.pendingCount() : 0;
    const text = STATUS_TEXT[st.status] + (n ? ` · ${n}` : '');
    document.getElementById('sync-icon').setAttribute('href', `#i-${SYNC_ICON[st.status] || 'cloud-off'}`);
    document.getElementById('sync-count').textContent = n || '';
    document.getElementById('sync-pill-text').textContent = text; // phones show only the icon and count
    pill.title = st.error ? `同步失敗：${st.error}` : text;
    pill.setAttribute('aria-label', pill.title);
  }
  const acct = document.getElementById('cloud-account');
  if (!acct) return;
  const email = sync.auth.getEmail();
  const configured = sync.auth.isConfigured();
  acct.textContent = !configured
    ? '這個網站還沒設定 Google 用戶端 ID（js/config.js），資料只存在這台裝置。'
    : email ? `${email}（${STATUS_TEXT[st.status]}${st.lastSync ? `，上次同步 ${st.lastSync.toLocaleTimeString()}` : ''}）` +
      (st.error ? `\n同步失敗：${st.error}` : '') // the pill's title has it too, but phones can't hover
    : '尚未登入';
  document.getElementById('cloud-signin-btn').style.display = configured && st.status !== 'synced' && st.status !== 'syncing' ? '' : 'none';
  document.getElementById('cloud-signin-btn').textContent = email ? '重新連線' : '用 Google 登入';
  document.getElementById('cloud-sync-btn').style.display = sync.auth.hasValidToken() ? '' : 'none';
  document.getElementById('cloud-signout-btn').style.display = email ? '' : 'none';
  const link = document.getElementById('cloud-sheet-link');
  const url = sync.sheetURL();
  link.style.display = url ? '' : 'none';
  if (url) link.href = url;
}

// Must stay synchronous up to sync.signIn(): it opens the Google popup.
function cloudSignIn() {
  sync.signIn()
    .then((email) => window.showToast?.(`已連線 ${email}`, 'success'))
    .catch((e) => {
      if (e.message !== 'popup_closed') window.showToast?.('登入失敗：' + e.message, 'error');
    });
}

// 權杖過期時，使用者下一次點畫面任何地方就順便重新連線（等同替他按「重新連線」）。
// 不能用程式呼叫 button.click()：沒有真的使用者手勢，Google 彈窗會被瀏覽器擋掉。
// 每次過期只自動試一次；被關掉或失敗就留給右上角的雲朵手動按，避免每點一下都跳彈窗。
let autoReconnectArmed = false;
let autoReconnectTried = false;

const needsReconnect = () => sync.state.status === 'expired' && sync.auth.isAuthReady();

function onAutoReconnectClick(e) {
  setAutoReconnect(false);
  if (!needsReconnect() || !navigator.onLine) return;
  // 這些按鈕自己會開登入彈窗：一次點擊只能開一個彈窗，這裡先開的話按鈕自己的會被擋
  if (e.target.closest?.('#sync-pill, #cloud-signin-btn')) return;
  autoReconnectTried = true;
  sync.signIn().catch(() => {}); // 安靜地試；原本的點擊照常進行，不攔
}

function setAutoReconnect(on) {
  if (on === autoReconnectArmed) return;
  autoReconnectArmed = on;
  if (on) document.addEventListener('click', onAutoReconnectClick, true);
  else document.removeEventListener('click', onAutoReconnectClick, true);
}

function updateAutoReconnect() {
  if (sync.auth.hasValidToken()) autoReconnectTried = false; // 連上了：下次過期可以再自動試一次
  setAutoReconnect(needsReconnect() && !autoReconnectTried);
}

function onSyncPillClick() {
  const st = sync.state.status;
  if ((st === 'expired' || st === 'signed-out') && sync.auth.isAuthReady()) return cloudSignIn();
  document.querySelector('.tab-btn[data-tab="settings"]')?.click();
}

async function cloudSyncNow() {
  await sync.syncNow();
  if (sync.state.status === 'error') window.showToast?.('同步失敗：' + sync.state.error, 'error');
}

function cloudSignOut() {
  const pendingN = db.pendingCount();
  const msg = pendingN
    ? `還有 ${pendingN} 筆變更沒同步，登出會遺失。要登出並清除這台裝置的資料嗎？`
    : '登出並清除這台裝置的資料？（試算表裡的資料不受影響）';
  if (!confirm(msg)) return;
  sync.signOut({ clearData: true });
  window.fwRefresh?.();
}

function downloadBackup() {
  const keys = checkedGroups(document.getElementById('backup-groups'));
  if (!keys.length) return window.showToast?.('請至少勾選一類', 'error');
  window.api(`/api/settings/backup?groups=${keys.join(',')}`).catch((e) => window.showToast?.('匯出失敗：' + e.message, 'error'));
}

async function clearLocalData() {
  const signedIn = !!sync.auth.getEmail();
  const pendingN = db.pendingCount();
  const items = signedIn
    ? ['刪除這台裝置上的資料，接著從試算表重新下載', pendingN ? `<strong>${pendingN} 筆還沒同步的變更會遺失</strong>` : '試算表裡的資料不受影響']
    : ['刪除這台裝置上的<strong>所有</strong>資料', '沒有登入，資料只存在這台裝置：<strong>無法復原</strong>，請先下載備份'];
  const sure = await window.confirmTyped({ title: '清除這台裝置的資料', items, word: '清除' });
  if (!sure) return;
  db.clearLocal();
  db.load();
  if (signedIn) sync.syncNow();
  window.fwRefresh?.();
}

/** Re-render the active tab after data changed underneath it. */
function fwRefresh() {
  // body[data-tab] is the page on screen (some pages, e.g. 代管帳戶, have no nav button of their own)
  if (typeof window.onTabActivated === 'function') window.onTabActivated(document.body.dataset.tab || 'dashboard');
  renderCloudStatus();
}

Object.assign(window, {
  LocalAPI: { handle }, fwDataEpoch: db.dataEpoch,
  fwRefresh, renderCloudStatus, cloudSignIn, cloudSyncNow, cloudSignOut,
  onSyncPillClick, downloadBackup, clearLocalData, reloadApp,
  EXPENSE_CATEGORIES, EXPENSE_CURRENCIES,
  expenseListSummary, expensePeriod, recentDays, txnListSummary, txnYears, tradeAmount, // 搜尋結果、選的月份、最近 7 天、每年買賣的合計：頁面篩選，加總在 js/server
  addQuestion, // AI 分析：想問的問題接在提示詞後面
  TAG_RE, noteTags, // 收支 #標籤：明細、搜尋、記帳視窗跟存檔時用同一個規則
});

window.localApiReady = Promise.resolve();
window.calcInfo = calcInfo; // 算式欄位的即時結果（ui/forms.js initCalcInputs）跟存檔用同一個算法

document.getElementById('import-file')?.addEventListener('change', onImportFile);
sync.onStatus(renderCloudStatus);
sync.onStatus(updateAutoReconnect);
db.onChange(() => { window.invalidatePerf?.(); window.invalidateDataCheck?.(); }); // trades, dividends, settings: derived data is stale

db.onChange(() => renderCloudStatus());
sync.initSync();
initTabbar(); // 手機底部分頁列：往下滑縮成左下角小圓（js/tabbar.js，來源：reze-helper）

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw register failed', e));
}

// 網站有新部署（App 從背景回到前景時檢查）：主畫面 App 沒有重新整理鈕，所以沒在填表單就直接
// 載入新版；有對話框開著時改成提示，不打斷輸入。
function reloadApp() {
  db.saveNow(); // flush the 50 ms debounced save first
  location.reload();
}
// 沒在填東西就直接換新版；正在填（開著視窗、欄位打了字）就在頁面最上面放提醒條
watchForUpdate({
  ask: () => { document.getElementById('update-banner').hidden = false; },
  save: () => db.saveNow(),
});
