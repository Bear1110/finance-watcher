// 網站有新版時換過去。平常打開用的是裝置上存好的版本（sw.js），新版在背景下載，裝好後：
// - 這次打開（或回到前景）之後還沒碰過畫面，也沒在填東西：直接重新整理成新版。
// - 已經在用：呼叫 ask() 顯示提醒條，等使用者按「重新整理」；沒按的話，下次從背景回來再看一次。
// 頁面和 service worker 各自帶著建置時的版本（data-build、sw.js 的 BUILD），不一樣才算有新版；不用手動改版本號。
// isBusy 跟 reze-helper/template/js/update.js 相同，改了要一起同步；其餘是這個網站自己的（那邊沒有建置，用首頁的 ETag 判斷）。

// 打字的欄位才算（勾選、日期／月份這類選擇器重選一次就好，日曆的月份切換也是這種）
const TEXT_FIELDS = 'textarea, input:not([type=hidden], [type=checkbox], [type=radio], [type=search], [type=button], [type=submit], [type=reset], [type=date], [type=month], [type=week], [type=time], [type=datetime-local], [type=range], [type=color], [type=file])';

/**
 * 使用者是不是正在填東西：開著視窗、游標在欄位裡、或頁面上有打了字的欄位（值跟畫面畫出來時不一樣）。
 * 這時重新整理會弄丟內容。判斷錯了只會變成顯示提醒條，不會丟資料。
 */
export function isBusy() {
  if (document.querySelector('dialog[open]')) return true;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return true;
  return [...document.querySelectorAll(TEXT_FIELDS)].some((i) => i.value !== i.defaultValue);
}

/** 某個 service worker 是哪一版；舊格式的不會回答，當作不知道（null）。 */
function buildOf(worker) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => resolve(e.data);
    setTimeout(resolve, 3000, null);
    worker.postMessage('build', [port2]);
  });
}

/**
 * 註冊 service worker 並開始留意新版。
 * build：這個頁面的版本。ask：顯示「網站有新版本 → 重新整理」。save：重新整理前先把還沒寫進 localStorage 的修改存好。
 */
export async function watchForUpdate({ build, ask, save }) {
  const sw = navigator.serviceWorker;
  let touched = false; // 這次打開或回到前景之後碰過畫面
  let replaced = false; // 新版已經換上（這個或別的分頁換的），這一頁還是舊的
  for (const type of ['pointerdown', 'keydown', 'wheel']) addEventListener(type, () => { touched = true; }, { capture: true, passive: true });

  const inUse = () => touched || isBusy();
  const reload = () => { if (inUse()) ask(); else { save(); location.reload(); } };

  // 換上之後才重新整理，拿到的才是新版
  sw.addEventListener('controllerchange', async () => {
    const now = await buildOf(sw.controller);
    if (!now || now === build) return;
    replaced = true;
    reload();
  });

  // 第一次打開時，讓下載整套檔案排在畫面後面
  if (document.readyState !== 'complete') await new Promise((resolve) => addEventListener('load', resolve, { once: true }));
  const reg = await sw.register('sw.js');
  const offer = async () => {
    const { waiting } = reg;
    if (!waiting) return;
    const next = await buildOf(waiting);
    // 頁面本身已經是這一版（剛從網路拿的）：換上不會動到畫面
    if (next === build || !inUse()) waiting.postMessage('activate');
    else ask();
  };
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker.addEventListener('statechange', () => { if (worker.state === 'installed') offer(); });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    touched = false;
    if (replaced) return reload();
    offer();
    reg.update().catch(() => {}); // 離線
  });
  offer();
}

/** 使用者按了「重新整理」：先看有沒有新版，有就換上（最多等 10 秒，離線時馬上放棄），再重新整理。 */
export async function updateNow({ ask, save }) {
  const wasBusy = isBusy();
  const sw = navigator.serviceWorker;
  const reg = await sw?.getRegistration();
  if (reg) await Promise.race([takeNew(sw, reg).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (!wasBusy && isBusy()) return ask(); // 等的時候又開始填東西
  save();
  location.reload();
}

async function takeNew(sw, reg) {
  if (!reg.waiting) await reg.update();
  const { installing } = reg;
  if (installing) {
    await new Promise((resolve) => installing.addEventListener('statechange', resolve, { once: true })); // installed, or redundant when it failed
  }
  if (!reg.waiting) return;
  const changed = new Promise((resolve) => sw.addEventListener('controllerchange', resolve, { once: true }));
  reg.waiting.postMessage('activate');
  await changed;
}
