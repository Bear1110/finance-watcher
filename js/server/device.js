// 只存在這台裝置、不屬於資料表的東西（資料表在 reze-helper 共用的 js/db.js）：
// 上次看到的報價（打開時先顯示）、清除資料時要一起清的鍵、舊版留下的鍵。

import * as db from '../db.js';

const QUOTES_KEY = 'fw.quotes.v1'; // 上次看到的報價：不放資料表（價格快取可能好幾 MB，報價每次打開都要讀）
const GETTING_STARTED_KEY = 'fw.gettingStartedHidden'; // 總覽「開始使用」收起來了
// 舊版放這台裝置自己的設定（Gemini API 金鑰、自訂的 Yahoo 代理網址）的鍵：兩個功能都拿掉了，打開時刪掉（舊的金鑰不要一直留在瀏覽器裡）
const RETIRED_LOCAL_SETTINGS_KEY = 'fw.localSettings.v1';
// 舊版的字體大小（'m'／'l'，沒有前綴）：搬到共用的 js/fontsize.js 用的 finance-watcher.fontSize
const OLD_FONT_SIZE_KEY = 'fontSize';
const FONT_SIZE_KEY = 'finance-watcher.fontSize';

function storage() {
  try { return globalThis.window?.localStorage ?? null; } catch { return null; }
}

/** The last quotes this device saw: { symbol: quote }. */
export function savedQuotes() {
  try { return JSON.parse(storage()?.getItem(QUOTES_KEY)) || {}; } catch { return {}; }
}

/** Adds to them; ones not seen for a month (sold since) are dropped. */
export function saveQuotes(quotes) {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const kept = Object.entries({ ...savedQuotes(), ...quotes }).filter(([, q]) => q.fetched_at > since);
  try { storage()?.setItem(QUOTES_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* full: the next open waits for the quotes */ }
}

/** 舊版留下的鍵：不用的刪掉、字體大小搬到新的鍵（新的已經有就不動）。在 js/fontsize.js 載入之前跑（js/main.js 最先 import 這個檔） */
export function tidyOldKeys() {
  const ls = storage();
  if (!ls) return;
  try {
    ls.removeItem(RETIRED_LOCAL_SETTINGS_KEY);
    const font = ls.getItem(OLD_FONT_SIZE_KEY);
    if (font != null) {
      if (ls.getItem(FONT_SIZE_KEY) == null && ['m', 'l'].includes(font)) ls.setItem(FONT_SIZE_KEY, font);
      ls.removeItem(OLD_FONT_SIZE_KEY);
    }
  } catch { /* 存不了：下次再搬 */ }
}

// 這台的資料被清掉（登出、換帳號、清除這台裝置的資料）：總覽的「開始使用」可以再出現，上次看到的報價也不留
db.onClear(() => {
  try { storage()?.removeItem(GETTING_STARTED_KEY); } catch { /* ignore */ }
  try { storage()?.removeItem(QUOTES_KEY); } catch { /* ignore */ }
});

tidyOldKeys();
