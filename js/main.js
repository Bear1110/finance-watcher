// Entry point: loads the local tables, registers the API handlers,
// starts the Google Sheets sync and wires the cloud / import controls.

import * as db from './server/db.js';
import { route, handle } from './server/router.js';
import { calcInfo } from './server/amount.js';
import { VERSION } from './version.js';
import { watchForUpdate } from './update.js';
import { initTabbar } from './tabbar.js';
import * as sync from './cloud/sync.js';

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
import './server/managed_history.js';
import './server/settings.js';
import './server/backup.js';
import './server/aiimport.js';
import './server/profile.js';
import './server/names.js';
import { EXPENSE_CATEGORIES, EXPENSE_CURRENCIES, TAG_RE, expenseListSummary, noteTags, recentDays } from './server/expenses.js';
import { txnListSummary, txnYears, tradeAmount } from './server/stocks.js';

db.load();

route('GET', '/api/version', () => ({ version: VERSION }));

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
  document.getElementById('cloud-signin-btn').hidden = !(configured && st.status !== 'synced' && st.status !== 'syncing');
  document.getElementById('cloud-signin-btn').textContent = email ? '重新連線' : '用 Google 登入';
  document.getElementById('cloud-sync-btn').hidden = !sync.auth.hasValidToken();
  document.getElementById('cloud-signout-btn').hidden = !email;
  const link = document.getElementById('cloud-sheet-link');
  const url = sync.sheetURL();
  link.hidden = !url;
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
  onSyncPillClick, clearLocalData, reloadApp,
  EXPENSE_CATEGORIES, EXPENSE_CURRENCIES,
  expenseListSummary, expensePeriod, recentDays, txnListSummary, txnYears, tradeAmount, // 搜尋結果、選的月份、最近 7 天、每年買賣的合計：頁面篩選，加總在 js/server
  addQuestion, // AI 分析：想問的問題接在提示詞後面
  TAG_RE, noteTags, // 收支 #標籤：明細、搜尋、記帳視窗跟存檔時用同一個規則
});

window.localApiReady = Promise.resolve();
window.calcInfo = calcInfo; // 算式欄位的即時結果（ui/forms.js initCalcInputs）跟存檔用同一個算法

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
