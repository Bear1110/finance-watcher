// 設定：安裝、字級、漲跌顏色、收支分類、其他資產。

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
    if (outcome === 'accepted') { markInstalled(); showToast('已加到主畫面', 'success'); }
    return;
  }
  document.getElementById('install-steps').innerHTML = installSteps().map(s => `<li>${s}</li>`).join('');
  openModal('modal-install');
}

async function loadSettings() {
  try {
    window.renderCloudStatus?.();
    document.getElementById('install-row').hidden = isStandaloneApp();

    // Version
    try {
      const ver = await api('/api/version');
      document.getElementById('settings-version').textContent = 'v' + (ver.version || '?');
    } catch (_) {}

    loadOtherAssets();
    loadCategorySettings();

    markFontSize();
  } catch (err) {
    // Settings may not exist yet
  }
}

// ============================================================
// Settings › 收支分類
// ============================================================

let _catSettings = null;
let _catMerging = null; // the category whose row shows 合併到 [select]

async function loadCategorySettings() {
  try {
    _catSettings = await api('/api/expenses/categories');
  } catch (err) {
    document.getElementById('cat-settings-list').innerHTML = `<p class="form-hint">${escapeHtml(err.message)}</p>`;
    return;
  }
  _hiddenCats = hiddenCatKeys(_catSettings);
  renderCategorySettings();
}

function renderCategorySettings() {
  if (!_catSettings) return;
  const type = document.getElementById('cat-settings-type').value;
  const list = _catSettings[type];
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
            <button type="button" class="btn btn-outline btn-sm" onclick="setCatMerging(null)">取消</button>
            <button type="button" class="btn btn-primary btn-sm" data-cat="${name}" onclick="mergeCategory(this.dataset.cat)">合併</button>
          </span>
        </div>`;
    }
    return `<div class="cat-set-row${c.hidden ? ' is-hidden' : ''}">
        <span class="cat-set-name">${label}${c.hidden ? ' <small class="text-muted">（已隱藏）</small>' : ''}</span>
        <span class="cat-set-meta">${meta}</span>
        <span class="cat-set-actions">
          ${c.count ? `<button type="button" class="btn btn-outline btn-sm" data-cat="${name}" onclick="setCatMerging(this.dataset.cat)">合併到…</button>` : ''}
          <button type="button" class="btn btn-outline btn-sm" data-cat="${name}" onclick="toggleCategoryHidden(this.dataset.cat, ${!c.hidden})">${c.hidden ? '顯示' : '隱藏'}</button>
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
  if (!to || !confirm(`把「${from}」的 ${n} 筆紀錄都改成「${to}」？「${from}」之後不會出現在記帳視窗。`)) return;
  try {
    const r = await api('/api/expenses/merge-category', { method: 'POST', body: JSON.stringify({ type, from, to }) });
    showToast(`已把 ${r.moved} 筆紀錄改成「${to}」`, 'success');
    _catMerging = null;
    loadCategorySettings();
  } catch (err) {
    showToast('合併失敗: ' + err.message, 'error');
  }
}

async function toggleCategoryHidden(name, hidden) {
  const type = document.getElementById('cat-settings-type').value;
  try {
    await api('/api/expenses/hide-category', { method: 'POST', body: JSON.stringify({ type, name, hidden }) });
    loadCategorySettings();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

// ============================================================
// Settings › 其他資產
// ============================================================

let _otherAssets = [];
async function loadOtherAssets() {
  const [list, settings] = await Promise.all([api('/api/other-assets').catch(() => []), api('/api/settings').catch(() => ({}))]);
  _otherAssets = list;
  const include = settings.include_other_assets !== '0';
  document.getElementById('other-include').checked = include;
  // Each row's own tick only matters while the setting above is on
  document.getElementById('other-list').innerHTML = list.map(a => { const on = a.counted !== 0; return `
    <div class="settings-row">
      <label class="inline-check other-name">
        <input type="checkbox" ${on ? 'checked' : ''} ${include ? '' : 'disabled'} onchange="setOtherCounted(${a.id}, this.checked)" aria-label="${escapeAttr(a.name)} 計入淨資產">
        <span><strong>${escapeHtml(a.name)}</strong><span class="form-hint">${on ? '' : '不計入淨資產 · '}更新於 ${a.updated || '--'}</span></span>
      </label>
      <div class="other-actions">
        <span class="other-value${on && include ? '' : ' text-muted'}">${fmtTWD(a.value)}</span>
        ${rowBtn('edit', `editOtherAsset(${a.id})`)}
        ${rowBtn('delete', `deleteOtherAsset(${a.id})`)}
      </div>
    </div>`; }).join('');
  resetOtherAssetForm();
}

async function saveOtherInclude(on) {
  await saveSetting('include_other_assets', on ? '1' : '0');
  loadOtherAssets();
}

async function setOtherCounted(id, on) {
  try {
    await api(`/api/other-assets/${id}/counted`, { method: 'PUT', body: JSON.stringify({ counted: on }) });
    showToast(on ? '已計入淨資產' : '已改成不計入淨資產', 'success');
    loadOtherAssets();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

function resetOtherAssetForm() {
  const f = document.getElementById('other-form');
  f.reset();
  f.other_id.value = '';
  f.querySelector('[type=submit]').textContent = '新增';
  document.getElementById('other-cancel').hidden = true;
}

function editOtherAsset(id) {
  const a = _otherAssets.find(x => x.id === id);
  if (!a) return;
  const f = document.getElementById('other-form');
  fillForm(f, { other_id: a.id, other_name: a.name, other_value: a.value });
  f.querySelector('[type=submit]').textContent = '更新';
  document.getElementById('other-cancel').hidden = false;
  f.other_value.focus();
}

async function submitOtherAsset(e) {
  e.preventDefault();
  const f = e.target;
  const id = f.other_id.value;
  try {
    await api(id ? `/api/other-assets/${id}` : '/api/other-assets', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({ name: f.other_name.value, value: f.other_value.value }),
    });
    showToast(id ? '已更新' : '已新增', 'success');
    loadOtherAssets();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteOtherAsset(id) {
  if (!confirm('確定要刪除這筆資產嗎？')) return;
  try {
    await api(`/api/other-assets/${id}`, { method: 'DELETE' });
    loadOtherAssets();
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

/** 字體大小: 'm' 標準 (14px) or 'l' 大 (17px). The old 's' 小 was removed: it reads as 標準. */
const savedFontSize = () => (localStorage.getItem('fontSize') === 'l' ? 'l' : 'm');

function setFontSize(size) {
  document.documentElement.classList.remove('font-s', 'font-m', 'font-l');
  document.documentElement.classList.add('font-' + size);
  localStorage.setItem('fontSize', size);
  markFontSize();
}

function markFontSize() {
  const size = savedFontSize();
  document.querySelectorAll('.font-btn[data-font]').forEach(b => b.classList.toggle('active', b.dataset.font === size));
}

function initFontSize() {
  setFontSize(savedFontSize());
}

/** Up/down colors: 'green-up' (default) or 'red-up' (Taiwan / Asia). Pure CSS: <html data-updown>. */
function setUpDown(mode) {
  if (mode === 'red-up') document.documentElement.dataset.updown = 'red-up';
  else delete document.documentElement.dataset.updown;
  try { localStorage.setItem('upDown', mode); } catch (e) { /* ignore */ }
  document.querySelectorAll('#updown-ctrl .font-btn').forEach(b => b.classList.toggle('active', b.dataset.updown === mode));
}

function initUpDown() {
  let saved = null;
  try { saved = localStorage.getItem('upDown'); } catch (e) { /* ignore */ }
  setUpDown(saved || 'green-up');
}

/** Delete every self-account trade and holding (before re-importing full statements). */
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
