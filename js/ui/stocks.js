// 股票共用：名稱、市場、交易標籤、更新報價。

import { api, debounce, escapeAttr, escapeHtml, fmt, fmtCur, fmtNum, fmtPLCur, fmtPct, fmtPrice, plClass, plSpan, recentDate, refreshUSDTWDRate, shortDate, toast } from './core.js';
import { withBusy } from '../ui.js';


// ---- Stock names next to symbols ("2330 台積電"; js/server/names.js looks them up and caches them) ----
let _stockNames = {}; // symbol -> name
const _namesAsked = new Set(); // shown symbols that had no name (looked up once per visit)

/** Yahoo's .TW / .TWO suffixes mean 台股. */
export const isTW = (s) => /\.TWO?$/.test(s);

/** Market of a symbol being typed: a 台股 code starts with a digit and may lack its suffix (the server adds it). */
export const typedMarket = (s) => (/^[A-Z]/i.test(s.trim()) ? 'US' : 'TW');

/** 台股 code without the .TW / .TWO suffix (2330.TW → 2330); other symbols unchanged. */
export const symCode = (s) => String(s || '').replace(/\.TWO?\b/g, '');

/**
 * Startup: the cached names before the first tab draws, then the user's own symbols that are
 * missing or old are looked up in the background (the tab redraws if any name changed).
 */
export async function loadStockNames() {
  try {
    _stockNames = await api('/api/stocks/names');
  } catch (e) { return; }
  api('/api/stocks/names?refresh=1').then(setStockNames, () => {});
}

/**
 * New names from the server. Only the names on screen are filled in (stockHTML's data-sym spans):
 * reloading the tab would refetch everything and wipe what the user is typing in a form.
 */
export function setStockNames(names, symbols = Object.keys(names)) {
  const changed = new Set(symbols.filter(s => (names[s] || '') !== (_stockNames[s] || '')));
  _stockNames = names;
  if (!changed.size) return;
  document.querySelectorAll('[data-sym]').forEach(el => {
    if (changed.has(el.dataset.sym)) el.innerHTML = stockInner(el.dataset.sym);
  });
}

/**
 * The name of a symbol ('' until known); an unknown one is looked up (in one batch with others).
 * `fallback`: a name already at hand (Yahoo's, for ETF holdings) — 台股 still get the Chinese one.
 */
export function stockName(sym, fallback = '') {
  if (_stockNames[sym]) return _stockNames[sym];
  if (sym && !_namesAsked.has(sym) && (!fallback || isTW(sym))) {
    _namesAsked.add(sym);
    requestStockNames();
  }
  return fallback;
}

const requestStockNames = debounce(() => {
  const syms = [..._namesAsked].filter(s => !_stockNames[s]);
  api(`/api/stocks/names?symbols=${encodeURIComponent(syms.join(','))}`)
    .then(names => setStockNames(names, syms), () => {}); // names are extra: the code alone still works
}, 50);

/** "2330 台積電" as plain text (toasts, titles, summaries); escape it where it goes into HTML. */
export const stockText = (sym) => [symCode(sym), stockName(sym)].filter(Boolean).join(' ');

/** The code, then the name small and gray (tables and lists); `fallback`: a name to show until ours is known. */
export function stockHTML(sym, fallback = '') {
  return `<span data-sym="${escapeAttr(sym || '')}">${stockInner(sym, fallback)}</span>`; // setStockNames fills the name in later
}

function stockInner(sym, fallback = '') {
  const n = stockName(sym, fallback);
  return `${escapeHtml(symCode(sym) || '--')}${n ? ` <span class="sym-name" title="${escapeAttr(n)}">${escapeHtml(n)}</span>` : ''}`;
}

/**
 * 更新報價 (淨資產卡片, 持倉): quotes and the USD rate fetched again, then `reload` re-reads the page.
 * `reload` returns what it read (with missing_quotes), or nothing when it failed (it toasts that itself).
 * On failure the last good numbers stay (the ones without a quote are marked as estimates).
 */
export function refreshQuotes(btn, reload) {
  return withBusy(btn, async () => {
    try {
      await api('/api/stocks/refresh', { method: 'POST' });
      const fx = await refreshUSDTWDRate(); // null: the rate didn't update (the old one stays)
      document.dispatchEvent(new Event('quotesrefreshed')); // pages/performance.js drops what it worked out with the old quotes
      const data = await reload(); // undefined: it failed and already said so
      if (!data) return;
      const missing = data.missing_quotes?.length;
      const notes = [missing && `${missing} 檔沒抓到報價，先用上次收盤或成本估`, !fx && '匯率沒更新到，沿用上次的'].filter(Boolean);
      toast(notes.length ? `已更新，${notes.join('；')}` : '報價已更新', notes.length ? 'info' : 'success');
    } catch (err) {
      toast('更新失敗，畫面保留上次成功的資料：' + err.message, 'error');
    }
  });
}

/** A trade's 買／賣 tag; 配股 and 匯入持倉 (js/server/stocks.js txnJSON flags) are named as such. */
export function txTagHTML(t) {
  const label = t.transfer ? '匯入持倉' : t.bonus ? '配股' : t.action === 'BUY' ? '買' : '賣';
  return `<span class="${t.action === 'BUY' ? 'tag-buy' : 'tag-sell'}">${label}</span>`;
}

/** A trade's cells in a .tx-table (交易, 總覽's 近期交易): stock and 買／賣, shares @ price, money moved, P&L of a sell. */
export const txCells = (t) => ({
  sym: `<strong>${stockHTML(t.symbol)}</strong> ${txTagHTML(t)}`,
  qty: `${fmt(t.shares)} 股${t.bonus ? '' : ` @ ${fmtNum(t.price, 2)}`}`,
  amount: t.bonus ? '--' : fmtCur(t.amount, t.currency),
  pl: t.action !== 'SELL' ? ''
    : `${plSpan(t.realized_pl, v => fmtPLCur(v, t.currency))}${t.return_pct == null ? '' : ` <small>${plSpan(t.return_pct, fmtPct)}</small>`}`,
});

/** One trade's cells, date to note (交易: without the year, its header says it; 代管帳戶). Phones: stock and amount, then date, shares and P&L, then the note (.tx-table in css/lists.css). */
export function txRowCells(t, date = shortDate(t.date)) {
  const fees = (t.fee || 0) + (t.tax || 0);
  const c = txCells(t);
  const feeTitle = t.tax ? ` title="手續費 ${fmt(t.fee, 0)}＋證交稅 ${fmt(t.tax, 0)}"` : '';
  return `
      <td>${date || '--'}</td>
      <td>${c.sym}</td>
      <td>${c.qty}</td>
      <td>${c.amount}</td>
      <td${feeTitle}>${fees ? fmt(fees, t.currency === 'USD' ? 2 : 0) : ''}</td>
      <td>${c.pl}</td>
      <td>${escapeHtml(t.note || '')}</td>`;
}

/** Where a holding's price came from when its quote didn't come back (fallbackPrice). */
const estimateLabel = (f) => f.basis === 'close' ? `${shortDate(f.date)} 收盤價` : f.basis === 'quote' ? `${shortDate(f.date)} 的報價` : '沒有報價，用成本';

// 美股報價的時段（正規盤不標）
const SESSION_LABEL = { pre: '盤前', post: '盤後', overnight: '夜盤' };

/** 「+1.2% · 盤前」 under a price, or that the price is an estimate. */
export function dayChangeHTML(s) {
  if (s.price_estimate) return `<span class="text-warn">${estimateLabel(s.price_estimate)}</span>`;
  if (!s.current_price) return '';
  const session = SESSION_LABEL[s.price_session];
  return `<span class="${plClass(s.day_change_pct)}">${fmtPct(s.day_change_pct)}${session ? ` · ${session}` : ''}</span>`;
}

/** The small second line of a table cell. */
export const cellSub = (html, cls = '') => `<span class="cell-sub ${cls}">${html}</span>`;

/** Shares, price, value and unrealized P&L of a holding (持倉, 代管帳戶), in its own currency. */
export function holdingCells(s) {
  const cur = s.currency;
  return `
      <td class="c-sh">${fmt(s.shares)} 股${cellSub(`均價 ${fmtPrice(s.avg_cost, cur)}`)}${s.last_buy_date ? cellSub(`上次買 ${recentDate(s.last_buy_date)}`, 'h-wide') : ''}</td>
      <td class="c-px">${fmtPrice(s.current_price, cur)}${cellSub(dayChangeHTML(s))}</td>
      <td class="c-mv">${fmtCur(s.market_value, cur)}${cellSub(`投入 ${fmtCur(s.cost, cur)}`, 'h-wide')}</td>
      <td class="c-pl ${plClass(s.unrealized_pl)}">${fmtPLCur(s.unrealized_pl, cur)}${cellSub(fmtPct(s.pl_percent))}</td>`;
}

export const fmtYield = (v) => (v > 0 ? `${fmtNum(v, 2)}%` : '--'); // 0: no dividends in the last 12 months

/** A stock that opens 個股 when tapped (持倉, 已實現損益, 股利紀錄, 持股分布). */
export function symLinkHTML(sym, bold = false) {
  const inner = bold ? `<strong>${stockHTML(sym)}</strong>` : stockHTML(sym);
  return `<button type="button" class="sym-link" data-action="open-stock" data-symbol="${escapeAttr(sym)}" title="看這檔的交易紀錄">${inner}</button>`;
}

export const MARKET_LABEL = { TW: '台股', US: '美股' };
