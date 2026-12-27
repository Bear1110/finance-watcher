// 共用基本工具：數字與日期格式、文字跳脫、訊息提示、api()、圖示。最先載入，其他檔都會用到。

// Privacy mode (eye toggle): amounts and share counts render as MASK.
// fmt() and the money formatters built on it are masked; prices, FX rates
// and percentages use fmtNum()/fmtPrice()/fmtPct() and stay visible.
const MASK = '****';
// The state lives on <html data-privacy>, owned by togglePrivacy() in index.html so the eye works
// before this file loads.
const privacyOn = () => 'privacy' in document.documentElement.dataset;

/** Format an amount / share count with commas (masked in privacy mode) */
function fmt(n, decimals = 0) {
  if (n == null || isNaN(n)) return '--';
  if (privacyOn()) return (n < 0 ? '-' : '') + MASK;
  return fmtNum(n, decimals);
}

/** Format a number with commas, never masked (prices, rates) */
function fmtNum(n, decimals = 0) {
  if (n == null || isNaN(n)) return '--';
  const f = 10 ** decimals;
  const v = Math.round(Number(n) * f) / f || 0; // −0.4 → 0, not "-0"
  if (!_numFormats[decimals]) _numFormats[decimals] = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return _numFormats[decimals].format(v);
}
const _numFormats = []; // decimals -> formatter: making one is far slower than using it

/** Format as NT$ currency */
function fmtTWD(n) {
  if (n == null || isNaN(n)) return '--';
  return 'NT$ ' + fmt(n, 0);
}

/** Format as US$ currency */
function fmtUSD(n) {
  if (n == null || isNaN(n)) return '--';
  return 'US$ ' + fmt(n, 2);
}

/** Format percentage */
function fmtPct(n) {
  if (n == null || isNaN(n)) return '--';
  const v = Math.round(n * 100) / 100 || 0; // −0.001 → +0.00%, not "-0.00%"
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
}

/** A share of a whole as a short label: 61%, and <1% / >99% instead of a misleading 0% / 100%. */
function sharePct(pct) {
  if (pct > 0 && pct < 1) return '<1%';
  if (pct > 99 && pct < 100) return '>99%';
  return `${pct.toFixed(0)}%`;
}

/** A 儲蓄率 % (or null without income) as text. */
const rateText = (v) => (v == null ? '--' : `${v.toFixed(1)}%`);

/** +52% / −8% / 持平: a change rounded to whole percent. */
const changePct = (v) => (v == null ? '--' : Math.abs(v) < 0.5 ? '持平' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%`);

/** Get CSS class for positive/negative */
function plClass(n) {
  if (n == null || isNaN(n) || n === 0) return '';
  return n > 0 ? 'positive' : 'negative';
}

/** Value wrapped in a span coloured green/red by its sign. */
const plSpan = (v, f = fmtTWD) => `<span class="${plClass(v)}">${f(v)}</span>`;

/** Stat card: big value plus the optional `${id}-sub` line under it. */
function setStat(id, html, sub = '') {
  document.getElementById(id).innerHTML = html;
  const subEl = document.getElementById(id + '-sub');
  if (subEl) subEl.innerHTML = sub;
}

/** A folded part of a card; nothing inside, nothing shown. */
const fold = (title, html) => (html ? `<details class="fold"><summary>${title}</summary>${html}</details>` : '');

/** One number in a .facts grid: label, value, and a line under it. */
const fact = (label, value, sub, tip = '') =>
  `<div><span${tip ? ` title="${tip}"` : ''}>${label}${tip ? ' ⓘ' : ''}</span><strong>${value}</strong><span>${sub}</span></div>`;

/** 12.5 萬 style amount for short summaries. */
function fmtWan(n) {
  if (n == null || isNaN(n)) return '--';
  if (privacyOn()) return MASK;
  return n >= 10000 ? `${+(n / 10000).toFixed(n >= 1e6 ? 0 : 1)} 萬` : fmtNum(n);
}

/** +12.5 萬 / −3,000: a change in 萬. */
const signedWan = (v) => (v < 0 ? '−' : '+') + fmtWan(Math.abs(v));

/** A large expense ahead (關於你): 2029 買房 300 萬. */
const bigExpenseLabel = (e) => `${e.year} ${escapeHtml(e.what || '支出')} ${fmtWan(e.amount)}`;

/** Format P&L value with sign */
function fmtPL(n) {
  if (n == null || isNaN(n)) return '--';
  const prefix = n > 0 ? '+' : '';
  return prefix + fmt(n, 0);
}

/** Format amount in native currency (USD=2 decimals, TWD=0 decimals) */
function fmtCur(n, currency) {
  if (n == null || isNaN(n)) return '--';
  const isUSD = currency === 'USD';
  return (isUSD ? '$' : 'NT$') + fmt(n, isUSD ? 2 : 0);
}

/** 收支 currencies by code (EXPENSE_CURRENCIES comes from js/server/expenses.js via main.js). */
const expCurrency = (code) => EXPENSE_CURRENCIES.find(c => c.code === (code || 'TWD')) || EXPENSE_CURRENCIES[0];

/** An amount in a 收支 currency: 🇯🇵 ¥1,200 */
function fmtMoney(n, code) {
  if (n == null || isNaN(n)) return '--';
  const c = expCurrency(code);
  return `${c.flag} ${c.symbol}${fmt(n, c.decimals)}`;
}

/** YYYY-MM-DD → MM/DD */
const shortDate = (d) => (d || '').slice(5).replace('-', '/');
/** YYYY-MM-DD → MM/DD this year, YYYY/MM/DD before */
const recentDate = (d) => (!d ? '--' : d.startsWith(`${new Date().getFullYear()}-`) ? shortDate(d) : fullDate(d));
/** YYYY-MM-DD → YYYY/MM/DD */
const fullDate = (d) => (d || '').replace(/-/g, '/');
/** YYYY-MM-DD → MM/DD（三） */
function dayLabel(d) {
  return d ? `${shortDate(d)}（${weekdayChar(d)}）` : '';
}
/** YYYY-MM-DD → 三 (local calendar weekday) */
function weekdayChar(d) {
  const [y, m, day] = d.split('-').map(Number);
  return '日一二三四五六'[new Date(y, m - 1, day).getDay()];
}

/** Format a per-share price in native currency (always 2 decimals, TW prices can be fractional) */
function fmtPrice(n, currency) {
  if (n == null || isNaN(n)) return '--';
  return (currency === 'USD' ? '$' : 'NT$') + fmtNum(n, 2);
}

/** Format P&L in native currency, with sign */
function fmtPLCur(n, currency) {
  if (n == null || isNaN(n)) return '--';
  const isUSD = currency === 'USD';
  const prefix = n > 0 ? '+' : (n < 0 ? '-' : '');
  return prefix + (isUSD ? '$' : 'NT$') + fmt(Math.abs(n), isUSD ? 2 : 0);
}

/** 'YYYY-MM-DD' in local time. */
const localDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Today's local date YYYY-MM-DD (not UTC: in Taiwan that is still yesterday until 08:00), like db.today() */
const todayStr = () => localDateStr(new Date());

// ============================================================
// Toast Notifications
// ============================================================

/**
 * action: { label, run } adds a button; the toast then stays until clicked, or for `timeout` ms when given.
 * id: only one toast with this id is shown at a time.
 */
function showToast(message, type = 'info', { action, id, timeout } = {}) {
  if (id && document.getElementById(id)) return;
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  if (id) toast.id = id;
  const text = document.createElement('span');
  text.textContent = message;
  toast.appendChild(text);
  container.appendChild(toast);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = action.label;
    btn.addEventListener('click', () => { toast.remove(); action.run(); });
    toast.appendChild(btn);
    if (timeout) setTimeout(() => toast.remove(), timeout);
    else toast.classList.add('toast-sticky');
    return;
  }
  setTimeout(() => toast.remove(), 3000);
}

// ============================================================
// API Helper
// ============================================================

// There is no server: js/main.js registers the handlers in js/server and exposes
// them as window.LocalAPI, which answers the /api/... routes in-browser.
async function api(url, options = {}) {
  try {
    await window.localApiReady;
    const result = await window.LocalAPI.handle(url, options);
    if (result && result.__download) {
      downloadFile(result.filename, result.content, result.type);
      return result;
    }
    return result;
  } catch (err) {
    console.error('API Error:', url, err);
    throw err;
  }
}

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type: type || 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ============================================================
// Icons — line icons in the nav's style, filled into <span data-icon="name">
// ============================================================

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  pie: '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
  dollar: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 18V6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  coins: '<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18M7 6h1v4M16.71 13.88l.7.71-2.82 2.82"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  // Sync status (same drawings as headack): one cloud, a mark for the state
  'cloud-check': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M9.5 13.5l2 2 3.5-3.5"/>',
  'cloud-up': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M12 16v-5M9.5 13.5 12 11l2.5 2.5"/>',
  'cloud-sync': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M9 14h.01M12 14h.01M15 14h.01"/>',
  'cloud-off': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M3 3l18 18"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  trending: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  type: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  share: '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1"/>',
  'add-box': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  sparkles: '<path d="M12 3l1.9 5.8L20 10.7l-6.1 1.9L12 18.5l-1.9-5.9L4 10.7l6.1-1.9z"/><path d="M19 17v4M17 19h4"/>',
};

/** An icon by reference: the paths live once, in the sprite applyIcons adds (#i-name). */
const svgIcon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

function applyIcons(root = document) {
  if (!document.getElementById('icon-sprite')) {
    const symbols = Object.entries(ICONS).map(([name, paths]) =>
      `<symbol id="i-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</symbol>`).join('');
    document.body.insertAdjacentHTML('afterbegin', `<svg id="icon-sprite" width="0" height="0" style="position:absolute" aria-hidden="true">${symbols}</svg>`);
  }
  root.querySelectorAll('[data-icon]').forEach(el => {
    if (ICONS[el.dataset.icon]) el.innerHTML = svgIcon(el.dataset.icon);
  });
}

/** Icon-only row actions: [icon, button style, label]; the label is the tooltip and screen-reader name. */
const ROW_ACTIONS = {
  edit: ['pencil', 'btn-outline', '編輯'],
  delete: ['trash', 'btn-danger', '刪除'],
};
const rowBtn = (kind, onclick, label = ROW_ACTIONS[kind][2]) => {
  const [icon, cls] = ROW_ACTIONS[kind];
  return `<button type="button" class="btn ${cls} btn-sm btn-icon" title="${label}" aria-label="${label}" onclick="${onclick}">${svgIcon(icon)}</button>`;
};

/** Resolves once what was just put on the page is on screen (soon enough anyway in a background tab, which doesn't paint). */
const painted = () => new Promise(resolve => {
  requestAnimationFrame(() => setTimeout(resolve));
  setTimeout(resolve, 200);
});

/** Call fn once calls stop for `ms` (search boxes re-render when typing pauses). */
function debounce(fn, ms = 150) {
  let timer = null;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

/** "今天" / "3 天前" / "2 個月前" / "1.5 年前": how long ago a day was, roughly. */
function agoText(days) {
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
const catLabel = (c) => c || '未分類';
const catEmoji = (c) => CATEGORY_EMOJI[c || ''] || CATEGORY_KEYWORD_EMOJI.find(([k]) => c.includes(k))?.[1] || '🏷️';
/** Emoji + name, for lists and tables */
const catDisplay = (c) => `${catEmoji(c)} ${catLabel(c)}`;

const mdText = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** TWD records as before; foreign ones in their currency with the TWD value underneath. */
function expAmountCell(e) {
  if ((e.currency || 'TWD') === 'TWD') return fmtTWD(e.amount);
  const est = e.fx_pending ? '<span title="記的時候查不到當天匯率（離線或沒有資料），先用之前的匯率估算；查得到時自動更新"> · 估算</span>' : '';
  return `${fmtMoney(e.amount, e.currency)}<span class="cell-sub">≈ ${fmtTWD(e.amount_twd)}${est}</span>`;
}

/** For a value inside a double-quoted attribute (escapeHtml leaves quotes alone). */
const escapeAttr = (text) => escapeHtml(text).replace(/"/g, '&quot;');

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

/**
 * USD/TWD from the market, saved for every TWD conversion; refreshed in the background at startup
 * (keeps the last rate when offline). Returns { usd_twd_rate, previous } or null.
 */
async function refreshUSDTWDRate() {
  try {
    return await api('/api/settings/refresh-rate', { method: 'POST' });
  } catch (err) {
    return null;
  }
}
