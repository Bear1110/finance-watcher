// 一般 script（不是模組），在 <head> 最先載入、不等其他程式：
// - 眼睛（隱藏金額）：數字出來前就能按。狀態放在 <html data-privacy>（圖示由 CSS 跟著換），
//   畫面程式載入後照這個狀態畫數字；切換時發 document 的 privacychange 事件讓畫面重畫（js/app.js）。
// - 字型的樣式檔：載到了才套用（index.html 用 media="print" 讓它不擋住畫面）。
// - js/main.js 沒載入（例如剛好在發布新版時打開，拿到兩個版本的檔案）：顯示「重新整理」，不要一直空白。
//   main.js 載入成功時會發 fw-ready 事件。
// CSP 不允許行內程式，所以這些不能寫在 index.html 裡。

(() => {
  try { if (localStorage.getItem('privacyMode') === '1') document.documentElement.dataset.privacy = ''; } catch (e) {}

  function applyPrivacyUI() {
    const on = 'privacy' in document.documentElement.dataset;
    document.querySelectorAll('.privacy-toggle').forEach((b) => {
      b.setAttribute('aria-pressed', on);
      b.title = on ? '顯示金額' : '隱藏金額';
    });
  }

  function togglePrivacy() {
    const on = document.documentElement.toggleAttribute('data-privacy');
    try { localStorage.setItem('privacyMode', on ? '1' : '0'); } catch (e) {}
    applyPrivacyUI();
    document.dispatchEvent(new Event('privacychange')); // 畫面程式還沒好就沒人聽：數字還沒畫出來
  }

  const font = document.getElementById('font-css');
  if (font) {
    if (font.sheet) font.media = 'all';
    else font.addEventListener('load', () => { font.media = 'all'; }, { once: true });
  }

  /** Drops the copy sw.js keeps on this device, so the reload gets every file from the server. Not in js/update.js: that's part of what failed to load. */
  async function reloadClean() {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.unregister();
      for (const k of await caches.keys()) if (k.startsWith('finance-watcher-')) await caches.delete(k);
    } catch (e) { console.warn(e); }
    location.reload();
  }

  function showLoadFailure() {
    document.body.dataset.loadFailed = ''; // tour.js doesn't start over it
    const box = document.createElement('div');
    box.className = 'load-failure';
    box.setAttribute('role', 'alert');
    box.innerHTML = '<p>⚠️ 網站剛更新，有部分檔案沒有載入完成</p><button type="button" class="btn btn-primary" data-action="reload-clean">重新整理</button>';
    document.body.appendChild(box);
  }

  document.addEventListener('click', (e) => {
    const action = e.target.closest?.('[data-action]')?.dataset.action;
    if (action === 'toggle-privacy') togglePrivacy();
    else if (action === 'reload-clean') reloadClean();
  });

  let ready = false;
  document.addEventListener('fw-ready', () => { ready = true; }, { once: true });
  document.addEventListener('DOMContentLoaded', () => {
    applyPrivacyUI(); // 眼睛出現了：對好「按下」狀態與提示
    // Module scripts run before DOMContentLoaded, so no fw-ready here means main.js failed.
    if (!ready) showLoadFailure();
  });
})();
