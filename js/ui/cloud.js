// 帳號與同步的畫面：右上角的同步狀態、設定頁的「帳號與同步」、登入登出、清除這台裝置的資料、新版提醒條。

import { onTabActivated } from '../app.js';
import { onAction } from './actions.js';

import { toast } from './core.js';

import * as db from '../db.js';
import * as sync from '../cloud/sync.js';
import { updateNow } from '../update.js';
import { confirmOver, confirmTyped, withBusy } from '../ui.js';

const STATUS_TEXT = {
  local: '本機', 'signed-out': '未登入', expired: '需要重新連線', syncing: '同步中…',
  synced: '已同步', pending: '待同步', error: '同步失敗', idle: '本機',
};

const SYNC_ICON = { synced: 'cloud-check', pending: 'cloud-up', syncing: 'cloud-sync' }; // the rest: cloud-off

export function renderCloudStatus() {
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
    .then((email) => toast(`已連線 ${email}`, 'success'))
    .catch((e) => {
      if (e.message !== 'popup_closed') toast('登入失敗：' + e.message, 'error');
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

export function updateAutoReconnect() {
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
  if (sync.state.status === 'error') toast('同步失敗：' + sync.state.error, 'error');
}

async function cloudSignOut() {
  const pendingN = db.pendingCount();
  const ok = await confirmOver({
    title: '登出並清除這台裝置的資料？',
    items: pendingN ? [`還有 ${pendingN} 筆變更沒同步，登出會遺失`] : ['試算表裡的資料不受影響'],
    confirm: '登出',
    danger: !!pendingN,
  });
  if (!ok) return;
  sync.signOut({ clearData: true });
  refreshPage();
}

async function clearLocalData() {
  const signedIn = !!sync.auth.getEmail();
  const pendingN = db.pendingCount();
  const items = signedIn
    ? ['刪除這台裝置上的資料，接著從試算表重新下載', pendingN ? `<strong>${pendingN} 筆還沒同步的變更會遺失</strong>` : '試算表裡的資料不受影響']
    : ['刪除這台裝置上的<strong>所有</strong>資料', '沒有登入，資料只存在這台裝置：<strong>無法復原</strong>，請先下載備份'];
  confirmTyped({
    title: '清除這台裝置的資料',
    body: `<ul class="plain-list">${items.map((t) => `<li>${t}</li>`).join('')}</ul>`,
    word: '清除',
    confirmLabel: '清除',
    onConfirm: () => {
      db.clearLocal();
      db.load();
      if (signedIn) sync.syncNow();
      refreshPage();
    },
  });
}

/** Re-render the active tab after data changed underneath it. */
export function refreshPage() {
  // body[data-tab] is the page on screen (some pages, e.g. 代管帳戶, have no nav button of their own)
  onTabActivated(document.body.dataset.tab || 'dashboard');
  renderCloudStatus();
}
// 同步拉到別台裝置的修改後重畫（js/cloud/sync.js，reze-helper 共用）
sync.onRemoteChange(refreshPage);
// 用另一個 Google 帳號登入、這台還有前一個帳號的資料：疊一個確認問（不會默默清掉，也不會傳進新帳號的表）
sync.onAccountChange(({ from, to, pending }) => confirmOver({
  title: `改用 ${to}？`,
  body: `這台裝置上的資料是 ${from} 的。`,
  items: [
    `改用 ${to}：清掉這台的資料，改從 ${to} 的試算表抓（${from} 的試算表不受影響）`,
    ...(pending ? [`注意：還有 ${pending} 筆修改沒上傳到 ${from} 的試算表，清掉就沒了（要保留請先取消，用 ${from} 登入同步，或到「設定」下載備份）`] : []),
    '取消：不登入，這台的資料留著',
  ],
  confirm: `清掉資料，改用 ${to}`,
  danger: true,
}));

/** What js/update.js asks the page: show the banner, save first. */
export const updateUI = {
  ask: () => { document.getElementById('update-banner').hidden = false; },
  save: () => db.saveNow(), // flush the 50 ms debounced save first（同步到一半也沒關係：待同步要等試算表寫完才清）
};

/** 提醒條的「重新整理」、設定頁的「重新載入」：有新版就先換上、存好再重新整理（js/update.js） */
export const reloadApp = () => updateNow();

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'cloud-sign-in': () => cloudSignIn(), // 必須在點擊事件裡同步呼叫（會開 Google 彈窗）
  'cloud-sync-now': (el) => withBusy(el, cloudSyncNow),
  'cloud-sign-out': () => cloudSignOut(),
  'sync-pill': () => onSyncPillClick(),
  'clear-local-data': () => clearLocalData(),
  'reload-app': (el) => withBusy(el, reloadApp),
});
