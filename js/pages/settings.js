// 設定：加到主畫面、資料健康檢查、顯示、清除股票資料。其他資產、收支分類、備份各有一個檔，雲端同步在 js/main.js。

import { loadBackupGroups } from './backup.js';
import { loadCategorySettings } from './categories.js';
import { loadOtherAssets } from './other-assets.js';
import * as db from '../db.js';
import { onAction } from '../ui/actions.js';
import { renderCloudStatus } from '../ui/cloud.js';
import { openForm, rememberSelect } from '../ui/controls.js';
import { api, debounce, esc, fold, fullDate, toast, svgIcon } from '../ui/core.js';
import { CHECK_ICONS, checkActionBtn, checkItemsHtml, getDataCheck, invalidateDataCheck } from '../ui/datacheck.js';
import { saveSetting } from '../ui/forms.js';
import { currentTab, goToTab } from '../ui/nav.js';
import { confirmTyped, withBusy } from '../ui.js';

// 加到主畫面：Chrome / Edge / Android 會先發出 beforeinstallprompt，留著等使用者按按鈕再跳安裝；
// Safari、Firefox 沒有這個事件，就照裝置顯示步驟。已經從主畫面開啟、或剛從這個分頁裝好時整列不顯示。
let _installPrompt = null;
let _appInstalled = false; // 從這個分頁裝好了（分頁本身還是瀏覽器模式，standalone 判斷不出來）
const isStandaloneApp = () => _appInstalled || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function markInstalled() {
  _installPrompt = null;
  _appInstalled = true;
  document.getElementById('install-row').hidden = true;
}
const isIOSDevice = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); _installPrompt = e; });
window.addEventListener('appinstalled', markInstalled);

/** 不能直接安裝時，照裝置列出的步驟（HTML） */
function installSteps() {
  const ua = navigator.userAgent;
  if (isIOSDevice()) return [`<span class="i">${svgIcon('share')}</span>在 Safari 點下方的「分享」按鈕`, `<span class="i">${svgIcon('add-box')}</span>選「加入主畫面」，再按「新增」`];
  if (/Android/i.test(ua)) return ['打開瀏覽器右上角的選單（⋮）', '選「安裝應用程式」或「加到主畫面」'];
  if (/Firefox/i.test(ua)) {
    const key = /Mac/i.test(navigator.platform) ? '⌘ + D' : 'Ctrl + D';
    return [`Firefox 電腦版不能安裝網頁 App，可以按 ${key} 加入書籤`, '或改用 Chrome／Edge 開啟再安裝'];
  }
  return [`Chrome／Edge：點網址列右邊的「安裝」圖示，或在瀏覽器選單裡找「安裝 Finance Watcher」`, 'Mac 的 Safari：選單列「檔案 › 加入 Dock」'];
}

async function installApp() {
  if (_installPrompt) {
    const prompt = _installPrompt;
    _installPrompt = null;  // 每個事件只能跳一次
    prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === 'accepted') { markInstalled(); toast('已加到主畫面', 'success'); }
    return;
  }
  document.getElementById('install-steps').innerHTML = installSteps().map(s => `<li>${s}</li>`).join('');
  openForm('modal-install');
}

export function loadSettings() {
  renderCloudStatus();
  document.getElementById('install-row').hidden = isStandaloneApp();
  api('/api/version').then(v => { document.getElementById('settings-version').textContent = `v${v.version}`; }).catch(() => {});
  loadDataCheck(); // slow: fills in by itself
  return Promise.all([loadOtherAssets(), loadCategorySettings(), loadBackupGroups()]);
}

let _checkRun = 0; // the check being shown: an older, slower one isn't drawn over it

/** 資料健康檢查: what needs a look is listed, what is fine is folded into one line. */
async function loadDataCheck() {
  const list = document.getElementById('data-check-list');
  list.innerHTML = '<p class="form-hint"><span class="spinner" aria-hidden="true"></span>檢查中…</p>';
  const run = ++_checkRun;
  let d;
  try {
    invalidateDataCheck(); // this page always rechecks
    d = await getDataCheck();
    if (run !== _checkRun) return;
  } catch (err) {
    if (run !== _checkRun) return;
    list.innerHTML = `<p class="import-error">檢查失敗：${esc(err.message)}</p>`;
    return;
  }
  renderPerfStart(d);
  const of = (level) => d.checks.filter(c => c.level === level);
  const ok = of('ok');
  list.innerHTML = [...of('warn'), ...of('info')].map(checkRow).join('') +
    fold(`<span class="status-ok">✓</span> ${ok.length} 項沒問題`, ok.map(checkRow).join(''));
}

function checkRow(c) {
  return `<div class="check-item check-${c.level}">
      <div class="check-title"><span class="check-icon">${CHECK_ICONS[c.level]}</span><span>${esc(c.title)}</span>
        ${checkActionBtn(c)}</div>
      ${c.detail ? `<div class="check-detail">${esc(c.detail)}</div>` : ''}
      ${checkItemsHtml(c)}
    </div>`;
}

/** 績效起算日, and the date the data suggests when it isn't the one set. */
function renderPerfStart(d) {
  const input = document.getElementById('perf-start-date');
  if (document.activeElement !== input) input.value = d.start_setting || ''; // still being typed: writing it back would start the month over
  document.getElementById('perf-start-clear').hidden = !d.start_setting;
  const btn = document.getElementById('perf-start-suggest');
  btn.hidden = !d.suggested_start || d.suggested_start === d.start_setting;
  btn.dataset.date = d.suggested_start || '';
  btn.textContent = `改成 ${fullDate(d.suggested_start)}（匯入持倉後的第一筆交易）`;
}

async function savePerfStartDate(date) {
  const saved = await saveSetting('perf_start_date', date, date ? `績效改從 ${fullDate(date)} 開始算` : '績效改從第一筆交易開始算');
  if (saved) await loadDataCheck();
}

/** Typed by keyboard, a date changes with every part of it: wait for the last one (min: a year still being typed is 0002). */
const onPerfStartInput = debounce((input) => { if (input.validity.valid) savePerfStartDate(input.value); }, 700);

/** Up/down colors: 'red-up' (Taiwan / Asia; the default for someone new) or 'green-up'. Pure CSS: <html data-updown>. */
function setUpDown(mode) {
  document.documentElement.dataset.updown = mode;
}

/** 顯示: both remembered on this device, applied before the first page is drawn. 字體大小 is js/fontsize.js's (it already applied it). */
export function initDisplay() {
  document.getElementById('font-size').value = document.documentElement.dataset.font || 'm';
  // Never chosen: someone new gets 紅漲綠跌 (台股的習慣); someone who already has records keeps the 綠漲紅跌 they've been seeing
  try {
    if (localStorage.getItem('upDown') == null) localStorage.setItem('upDown', db.dataCount() ? 'green-up' : 'red-up');
  } catch { /* storage blocked: the select's first option */ }
  rememberSelect('updown', 'upDown');
  setUpDown(document.getElementById('updown').value);
}

/** Delete every self-account trade and holding (before re-importing full statements). */
async function clearStockData() {
  const market = document.getElementById('clear-stock-market').value;
  const name = { TW: '台股', US: '美股', ALL: '台股與美股' }[market];
  try {
    const c = await api('/api/stocks/clear', { method: 'POST', body: JSON.stringify({ market, dry: true }) });
    // An older copy of the delete code (mixed versions right after a deploy) ignores `market`
    if (c.market !== market) return toast('網頁版本不一致，沒有刪除任何東西：請重新整理後再試', 'error');
    if (!c.transactions && !c.holdings) return toast(`沒有${name}的交易或持倉可以清除`, 'info');
    const kept = `${market === 'ALL' ? '' : `${market === 'TW' ? '美股' : '台股'}、`}股利、資產快照、收支、代管帳戶不受影響。`;
    confirmTyped({
      title: `清除${name}交易與持倉`,
      body: `<ul class="plain-list"><li>刪除自己帳戶${name}的 <strong>${c.transactions}</strong> 筆交易（含匯入持倉、歷史損益）與 <strong>${c.holdings}</strong> 檔持倉</li>
        <li>試算表上的這些資料也會一起刪除，無法復原</li><li>${kept}</li></ul>`,
      restore: '建議先到「備份與還原」下載備份。',
      word: '清除',
      confirmLabel: '清除',
      onConfirm: async () => {
        await api('/api/stocks/clear', { method: 'POST', body: JSON.stringify({ market, expect: { transactions: c.transactions, holdings: c.holdings } }) });
        toast(`已清除 ${c.transactions} 筆交易、${c.holdings} 檔持倉`, 'success');
      },
    });
  } catch (err) {
    toast('清除失敗: ' + err.message, 'error');
  }
}

/** 「設定起算日」 of a data check, from any page. */
async function editPerfStart() {
  if (currentTab() !== 'settings') await goToTab('settings');
  document.getElementById('perf-start-date').focus();
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'install-app': () => installApp(),
  'clear-stock-data': () => clearStockData(),
  'run-data-check': (el) => withBusy(el, loadDataCheck),
  'save-perf-start': (el) => withBusy(el, () => savePerfStartDate(el.dataset.date)),
  'clear-perf-start': (el) => withBusy(el, () => savePerfStartDate('')),
  'edit-perf-start': () => editPerfStart(),
  'perf-start-input': (el) => onPerfStartInput(el),
  'set-up-down': (el) => setUpDown(el.value),
});
