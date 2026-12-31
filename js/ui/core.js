// 本站的基本工具：數字與日期格式、文字跳脫、api()；訊息、圖示從範本的 js/ui.js 轉出去。最先載入，其他檔都會用到。

import { EXPENSE_CURRENCIES } from '../server/amount.js';
import { handle } from '../server/router.js';
import { downloadFile, esc } from '../ui.js';
// 共用的小工具（範本的 js/ui.js）：這裡轉出去，畫面程式照舊從 core.js 拿
export { applyIcons, debounce, esc, rowBtn, svgIcon, toast } from '../ui.js';

// Privacy mode (eye toggle): amounts and share counts render as MASK.
// fmt() and the money formatters built on it are masked; prices, FX rates
// and percentages use fmtNum()/fmtPrice()/fmtPct() and stay visible.
export const MASK = '****';
// The state lives on <html data-privacy>, owned by togglePrivacy() in index.html so the eye works
// before this file loads.
export const privacyOn = () => 'privacy' in document.documentElement.dataset;

/** Format an amount / share count with commas (masked in privacy mode) */
export function fmt(n, decimals = 0) {
  if (n == null || isNaN(n)) return '--';
  if (privacyOn()) return (n < 0 ? '-' : '') + MASK;
  return fmtNum(n, decimals);
}

/** Format a number with commas, never masked (prices, rates) */
export function fmtNum(n, decimals = 0) {
  if (n == null || isNaN(n)) return '--';
  const f = 10 ** decimals;
  const v = Math.round(Number(n) * f) / f || 0; // −0.4 → 0, not "-0"
  if (!_numFormats[decimals]) _numFormats[decimals] = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return _numFormats[decimals].format(v);
}
const _numFormats = []; // decimals -> formatter: making one is far slower than using it

/** Format as NT$ currency */
export function fmtTWD(n) {
  if (n == null || isNaN(n)) return '--';
  return 'NT$ ' + fmt(n, 0);
}

/** Format as US$ currency */
export function fmtUSD(n) {
  if (n == null || isNaN(n)) return '--';
  return 'US$ ' + fmt(n, 2);
}

/** Format percentage */
export function fmtPct(n) {
  if (n == null || isNaN(n)) return '--';
  const v = Math.round(n * 100) / 100 || 0; // −0.001 → +0.00%, not "-0.00%"
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
}

/** A share of a whole as a short label: 61%, and <1% / >99% instead of a misleading 0% / 100%. */
export function sharePct(pct) {
  if (pct > 0 && pct < 1) return '<1%';
  if (pct > 99 && pct < 100) return '>99%';
  return `${pct.toFixed(0)}%`;
}

/** A 儲蓄率 % (or null without income) as text. */
export const rateText = (v) => (v == null ? '--' : `${v.toFixed(1)}%`);

/** +52% / −8% / 持平: a change rounded to whole percent. */
export const changePct = (v) => (v == null ? '--' : Math.abs(v) < 0.5 ? '持平' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%`);

/** Get CSS class for positive/negative */
export function plClass(n) {
  if (n == null || isNaN(n) || n === 0) return '';
  return n > 0 ? 'positive' : 'negative';
}

/** Value wrapped in a span coloured green/red by its sign. */
export const plSpan = (v, f = fmtTWD) => `<span class="${plClass(v)}">${f(v)}</span>`;

/** Stat card: big value plus the optional `${id}-sub` line under it. */
export function setStat(id, html, sub = '') {
  document.getElementById(id).innerHTML = html;
  const subEl = document.getElementById(id + '-sub');
  if (subEl) subEl.innerHTML = sub;
}

/** A folded part of a card; nothing inside, nothing shown. */
export const fold = (title, html) => (html ? `<details class="fold"><summary>${title}</summary>${html}</details>` : '');

/** One number in a .facts grid: label, value, and a line under it. */
export const fact = (label, value, sub, tip = '') =>
  `<div><span${tip ? ` title="${tip}"` : ''}>${label}${tip ? ' ⓘ' : ''}</span><strong>${value}</strong><span>${sub}</span></div>`;

/** 12.5 萬 style amount for short summaries. */
export function fmtWan(n) {
  if (n == null || isNaN(n)) return '--';
  if (privacyOn()) return MASK;
  return n >= 10000 ? `${+(n / 10000).toFixed(n >= 1e6 ? 0 : 1)} 萬` : fmtNum(n);
}

/** +12.5 萬 / −3,000: a change in 萬. */
export const signedWan = (v) => (v < 0 ? '−' : '+') + fmtWan(Math.abs(v));

/** A large expense ahead (關於你): 2029 買房 300 萬. */
export const bigExpenseLabel = (e) => `${e.year} ${esc(e.what || '支出')} ${fmtWan(e.amount)}`;

/** Format P&L value with sign */
export function fmtPL(n) {
  if (n == null || isNaN(n)) return '--';
  const prefix = n > 0 ? '+' : '';
  return prefix + fmt(n, 0);
}

/** Format amount in native currency (USD=2 decimals, TWD=0 decimals) */
export function fmtCur(n, currency) {
  if (n == null || isNaN(n)) return '--';
  const isUSD = currency === 'USD';
  return (isUSD ? '$' : 'NT$') + fmt(n, isUSD ? 2 : 0);
}

/** 收支 currencies by code. */
export const expCurrency = (code) => EXPENSE_CURRENCIES.find(c => c.code === (code || 'TWD')) || EXPENSE_CURRENCIES[0];

/** An amount in a 收支 currency: 🇯🇵 ¥1,200 */
function fmtMoney(n, code) {
  if (n == null || isNaN(n)) return '--';
  const c = expCurrency(code);
  return `${c.flag} ${c.symbol}${fmt(n, c.decimals)}`;
}

/** YYYY-MM-DD → MM/DD */
export const shortDate = (d) => (d || '').slice(5).replace('-', '/');
/** YYYY-MM-DD → MM/DD this year, YYYY/MM/DD before */
export const recentDate = (d) => (!d ? '--' : d.startsWith(`${new Date().getFullYear()}-`) ? shortDate(d) : fullDate(d));
/** YYYY-MM-DD → YYYY/MM/DD */
export const fullDate = (d) => (d || '').replace(/-/g, '/');
/** YYYY-MM-DD → MM/DD（三） */
export function dayLabel(d) {
  return d ? `${shortDate(d)}（${weekdayChar(d)}）` : '';
}
/** YYYY-MM-DD → 三 (local calendar weekday) */
export function weekdayChar(d) {
  const [y, m, day] = d.split('-').map(Number);
  return '日一二三四五六'[new Date(y, m - 1, day).getDay()];
}

/** Format a per-share price in native currency (always 2 decimals, TW prices can be fractional) */
export function fmtPrice(n, currency) {
  if (n == null || isNaN(n)) return '--';
  return (currency === 'USD' ? '$' : 'NT$') + fmtNum(n, 2);
}

/** Format P&L in native currency, with sign */
export function fmtPLCur(n, currency) {
  if (n == null || isNaN(n)) return '--';
  const isUSD = currency === 'USD';
  const prefix = n > 0 ? '+' : (n < 0 ? '-' : '');
  return prefix + (isUSD ? '$' : 'NT$') + fmt(Math.abs(n), isUSD ? 2 : 0);
}

/** 'YYYY-MM-DD' in local time. */
export const localDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Today's local date YYYY-MM-DD (not UTC: in Taiwan that is still yesterday until 08:00), like db.today() */
export const todayStr = () => localDateStr(new Date());

// ============================================================
// API Helper
// ============================================================

// There is no server: the modules in js/server register their handlers (js/main.js imports them),
// and router.js's handle() answers the /api/... routes in-browser.
/** Where api() sends a request; tools/flows.mjs swaps it to make a load fail (window.fw.apiBackend). */
export const apiBackend = { handle };
export async function api(url, options = {}) {
  try {
    const result = await apiBackend.handle(url, options);
    if (result && result.__download) {
      downloadFile(result.filename, result.content, result.type || 'application/octet-stream');
      return result;
    }
    return result;
  } catch (err) {
    console.error('API Error:', url, err);
    throw err;
  }
}


/** Resolves once what was just put on the page is on screen (soon enough anyway in a background tab, which doesn't paint). */
export const painted = () => new Promise(resolve => {
  requestAnimationFrame(() => setTimeout(resolve));
  setTimeout(resolve, 200);
});

/** "今天" / "3 天前" / "2 個月前" / "1.5 年前": how long ago a day was, roughly. */
export function agoText(days) {
  if (days == null) return '';
  if (days <= 0) return '今天';
  if (days < 60) return `${days} 天前`;
  if (days < 365) return `${Math.round(days / 30)} 個月前`;
  return `${fmtNum(days / 365, 1).replace(/\.0$/, '')} 年前`;
}

// EXPENSE_CATEGORIES (the dialog's presets) comes from js/server/expenses.js via main.js.
/** An emoji per category, so lists read at a glance; categories added later get the tag. */
const CATEGORY_EMOJI = {
  飲食: '🍜', 飲料: '🧋', 交通: '🚗', 住房: '🏠', 娛樂: '🎮', 醫療: '💊', 日用品: '🧻', 購物: '🛍️', 送禮: '🎁',
  其他支出: '📦', 保險: '🛡️', 薪資: '💼', 股利: '📈', 獎金: '🎉', 其他收入: '💰', '': '❔',
};
/** Custom categories (typed by hand, or from AI import) by a word they contain: 餐飲, 午餐費, 日本旅遊… First match wins. */
const CATEGORY_KEYWORD_EMOJI = [
  ['飯店', '🏨'], ['住宿', '🏨'], ['早餐', '🥐'], ['咖啡', '☕'], ['餐', '🍜'], ['飯', '🍜'], ['吃', '🍜'], ['零食', '🍪'],
  ['機票', '✈️'], ['旅', '✈️'], ['加油', '⛽'], ['停車', '🅿️'], ['車', '🚗'],
  ['房租', '🏠'], ['水電', '💡'], ['電信', '📱'], ['手機', '📱'], ['網路', '🌐'], ['訂閱', '🔁'],
  ['衣', '👕'], ['美容', '💇'], ['運動', '🏋️'], ['健身', '🏋️'], ['學', '📚'], ['教育', '📚'], ['書', '📚'],
  ['寵物', '🐾'], ['孝親', '👪'], ['稅', '🧾'], ['投資', '📊'], ['利息', '🏦'], ['退款', '↩️'],
];
/** Display name of a category; records without one show as 未分類. */
export const catLabel = (c) => c || '未分類';
export const catEmoji = (c) => CATEGORY_EMOJI[c || ''] || CATEGORY_KEYWORD_EMOJI.find(([k]) => c.includes(k))?.[1] || '🏷️';
/** Emoji + name, for lists and tables */
export const catDisplay = (c) => `${catEmoji(c)} ${catLabel(c)}`;

export const mdText = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** TWD records as before; foreign ones in their currency with the TWD value underneath. */
export function expAmountCell(e) {
  if ((e.currency || 'TWD') === 'TWD') return fmtTWD(e.amount);
  const est = e.fx_pending ? '<span title="記的時候查不到當天匯率（離線或沒有資料），先用之前的匯率估算；查得到時自動更新"> · 估算</span>' : '';
  return `${fmtMoney(e.amount, e.currency)}<span class="cell-sub">≈ ${fmtTWD(e.amount_twd)}${est}</span>`;
}

/**
 * USD/TWD from the market, saved for every TWD conversion; refreshed in the background at startup
 * (keeps the last rate when offline). Returns { usd_twd_rate, previous } or null.
 */
export async function refreshUSDTWDRate() {
  try {
    return await api('/api/settings/refresh-rate', { method: 'POST' });
  } catch (err) {
    return null;
  }
}

/** Colored change from base to cur: "+12,345 (+1.23%)", or just the percent when compact. '' without a base. */
export function changeHtml(cur, base, compact = false) {
  if (!(base > 0)) return '';
  return `<span class="${plClass(cur - base)}">${compact ? fmtPct((cur - base) / base * 100) : changePlainText(cur, base)}</span>`;
}

/** changeHtml as plain text ("+12,345 (+1.23%)"), for the net worth chart; '' without a base. */
export function changePlainText(cur, base) {
  return base > 0 ? `${fmtPL(cur - base)} (${fmtPct((cur - base) / base * 100)})` : '';
}
