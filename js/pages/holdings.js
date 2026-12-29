// 股票 › 持倉，加上個股視窗和買賣視窗。

import { goToTab } from '../app.js';
import { loadRealized } from './realized.js';
import { loadTransactions, setTxSymbol } from './transactions.js';
import { onAction } from '../ui/actions.js';
import { THEME, chartLine, cssVar, drawLines } from '../ui/charts.js';
import { openForm, rememberSelect, searchWords } from '../ui/controls.js';
import { agoText, api, debounce, escapeAttr, escapeHtml, fact, fmt, fmtCur, fmtNum, fmtPLCur, fmtPct, fmtPrice, plClass, plSpan, recentDate, setStat, toast, todayStr } from '../ui/core.js';

import { MARKET_LABEL, cellSub, dayChangeHTML, fmtYield, holdingCells, refreshQuotes, stockHTML, stockName, stockText, symCode, symLinkHTML, txTagHTML } from '../ui/stocks.js';
import { closeDialog, guardSubmit, onRowOpen } from '../ui.js';

/**
 * The stock's page on Google Finance. Listed Taiwan stocks are CODE:TPE; Google has no
 * 上櫃 (.TWO) quotes, and a US quote needs the exchange (from the Yahoo quote), so those
 * fall back to a Google search, which shows the price card.
 */
function quoteURL(s) {
  const code = symCode(s.symbol);
  if (s.symbol.endsWith('.TW')) return `https://www.google.com/finance/quote/${encodeURIComponent(code)}:TPE`;
  if (s.market === 'US' && s.exchange) return `https://www.google.com/finance/quote/${encodeURIComponent(code)}:${s.exchange}`;
  return `https://www.google.com/search?q=${encodeURIComponent(`${code} 股價`)}`;
}

/** One holding. Phones show the name, price, value and P&L on three short lines (.holdings-table in css/); the rest is in the 個股 window. */
function renderHoldingRow(s) {
  return `
    <tr data-symbol="${escapeAttr(s.symbol)}">
      <td class="c-sym">${symLinkHTML(s.symbol, true)}</td>${holdingCells(s)}
      <td class="h-wide"><span class="${plClass(s.div_return_percent)}">${fmtPct(s.div_return_percent)}</span>${cellSub(s.div_total ? `股利 ${fmtCur(s.div_total, s.currency)}` : '還沒領過股利')}</td>
      <td class="h-wide">${fmtYield(s.yield_price)}${s.yield_cost ? cellSub(`成本 ${fmtYield(s.yield_cost)}`) : ''}</td>
      <td class="h-wide action-buttons">
        <button type="button" class="btn btn-outline btn-sm" data-action="trade-holding" data-side="BUY" data-symbol="${escapeAttr(s.symbol)}">買</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="trade-holding" data-side="SELL" data-symbol="${escapeAttr(s.symbol)}">賣</button>
      </td>
    </tr>
  `;
}

export let _stocks = { holdings: [], markets: [] }; // last /api/stocks
let _stocksAsked = 0;

/** Holdings at live prices, kept in _stocks (a slower, older answer never replaces a newer one). */
async function fetchStocks() {
  const asked = ++_stocksAsked;
  const data = await api('/api/stocks');
  if (asked === _stocksAsked) _stocks = data;
  return data;
}

const heldStock = (symbol) => _stocks.holdings.find(h => h.symbol === symbol);

// ---- 個股: one stock's latest trades (tap the stock in 持倉 or 總覽's 近期交易; numbers from /api/stocks/{symbol}/activity) ----
let _stockModalSym = '';

/** 個股's position (numbers of the holding), buy/sell buttons and quote link, from _stocks. */
function fillStockModalPosition(symbol) {
  const h = heldStock(symbol);
  const cur = h?.currency;
  document.getElementById('stock-modal-pos').innerHTML = h
    ? `持有 ${fmt(h.shares)} 股 · 均價 ${fmtPrice(h.avg_cost, cur)}${h.current_price ? ` · 現價 ${fmtPrice(h.current_price, cur)}` : ''}`
    : '';
  document.getElementById('stock-modal-hold').innerHTML = h ? [
    fact('市值', fmtCur(h.market_value, cur), `投入 ${fmtCur(h.cost, cur)}`),
    fact('未實現損益', plSpan(h.unrealized_pl, v => fmtPLCur(v, cur)), fmtPct(h.pl_percent), UNREALIZED_TIP),
    fact('今日', h.price_estimate ? '--' : plSpan(h.day_change, v => fmtPLCur(v, cur)), dayChangeHTML(h)),
    fact('含股利報酬', plSpan(h.div_return_percent, fmtPct), h.yield_price ? `殖利率 ${fmtYield(h.yield_price)}（成本 ${fmtYield(h.yield_cost)}）` : '近 12 個月沒有股利', DIV_RETURN_TIP),
  ].join('') : '';
  document.querySelectorAll('#modal-stock .btn-buy, #modal-stock .btn-sell').forEach(b => { b.hidden = !h; });
  document.getElementById('stock-modal-quote').href = quoteURL(h || { symbol });
}

export async function openStockModal(symbol) {
  _stockModalSym = symbol;
  document.getElementById('stock-modal-title').innerHTML = stockHTML(symbol);
  fillStockModalPosition(symbol);
  // The last numbers first, then fresh ones: a dividend may have been recorded since
  fetchStocks().then(() => { if (_stockModalSym === symbol) fillStockModalPosition(symbol); })
    .catch(() => {}); // the trades below still show without the position
  document.getElementById('stock-modal-facts').innerHTML = '';
  document.getElementById('stock-modal-count').textContent = '';
  document.getElementById('stock-modal-all').hidden = true;
  document.getElementById('stock-modal-tx').innerHTML = '<tr><td colspan="5" class="empty-state">載入中...</td></tr>';
  drawLines('chart-stock', null);
  document.getElementById('stock-modal-chart').hidden = false;
  openForm('modal-stock');
  loadStockChart(symbol);
  try {
    const a = await api(`/api/stocks/${encodeURIComponent(symbol)}/activity`);
    if (_stockModalSym === symbol) renderStockModal(a);
  } catch (err) {
    if (_stockModalSym !== symbol) return; // another stock was opened meanwhile
    document.getElementById('stock-modal-tx').innerHTML = `<tr><td colspan="5" class="empty-state">載入失敗：${escapeHtml(err.message)}</td></tr>`;
  }
}

/** The closes with every trade and the average cost on them; no chart when there are no closes (offline, unknown to Yahoo). */
async function loadStockChart(symbol) {
  const h = await api(`/api/stocks/${encodeURIComponent(symbol)}/history`).catch(() => null);
  if (_stockModalSym !== symbol) return; // another stock was opened meanwhile
  document.getElementById('stock-modal-chart').hidden = !(h?.dates.length > 1);
  if (!(h?.dates.length > 1)) return;
  const { currency } = h.trades[0] || heldStock(symbol) || {};
  const price = v => fmtPrice(v, currency);
  const mark = (t) => {
    const imported = t.transfer || t.bonus;
    const what = t.transfer ? '匯入持倉' : t.bonus ? '配股' : t.action === 'BUY' ? '買' : '賣';
    return {
      i: t.bar, note: `${what} ${fmt(t.shares)} 股${t.bonus ? '' : ` @ ${price(t.price)}`}`,
      ...(imported ? { shape: 'dot', color: THEME['text-secondary'] }
        : t.action === 'BUY' ? { shape: 'up', color: cssVar('--up') } : { shape: 'down', color: cssVar('--down') }),
    };
  };
  drawLines('chart-stock', {
    dates: h.dates,
    lines: [chartLine('收盤價', h.closes, THEME.accent, { area: true }),
      ...(h.avg_cost ? [chartLine('現在的均價', h.dates.map(() => h.avg_cost), THEME['text-secondary'], { dash: 'dashed' })] : [])],
    marks: h.trades.map(mark), tick: v => fmtNum(v, v < 100 ? 2 : 0), tip: price,
  });
}

function renderStockModal(a) {
  const cur = a.currency;
  const last = (label, x) => (x
    ? fact(label, recentDate(x.date), `${agoText(x.days_ago)} · ${fmt(x.shares)} 股 @ ${fmtPrice(x.price, cur)}`)
    : fact(label, '--', '沒有紀錄'));
  const d = a.dividends;
  document.getElementById('stock-modal-facts').innerHTML = [
    last('上次買入', a.last_buy),
    last('上次賣出', a.last_sell),
    fact('已實現損益', a.sells ? plSpan(a.realized_pl, v => fmtPLCur(v, cur)) : '--', a.sells ? `賣出 ${a.sells} 次` : '還沒賣過'),
    fact('已領股利', d.count ? fmtCur(d.total, cur) : '--', d.count ? `${d.count} 次 · 最近 ${recentDate(d.last_date)}` : '還沒有股利紀錄'),
  ].join('');
  document.getElementById('stock-modal-count').textContent = a.count
    ? `共 ${a.count} 筆${a.first_date ? `，從 ${a.first_date} 起` : ''}` : '';
  const more = document.getElementById('stock-modal-all');
  more.hidden = a.count <= a.transactions.length;
  more.textContent = `在交易紀錄看全部 ${a.count} 筆`;
  document.getElementById('stock-modal-tx').innerHTML = a.transactions.length ? a.transactions.map(t => `
    <tr>
      <td title="${t.date}">${recentDate(t.date)}</td>
      <td>${txTagHTML(t)}</td>
      <td>${fmt(t.shares)}</td>
      <td>${t.bonus ? '--' : fmtPrice(t.price, cur)}</td>
      <td class="${plClass(t.realized_pl)}">${t.action === 'SELL' && t.realized_pl ? fmtPLCur(t.realized_pl, cur) : ''}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="empty-state">沒有交易紀錄</td></tr>';
}

/** 「在交易紀錄看全部」: 交易紀錄 searched for this stock, all years. */
function showStockTransactions() {
  closeDialog('modal-stock');
  goToTab('stocks', 'transactions');
  document.getElementById('tx-year-filter').value = '';
  document.getElementById('tx-search').value = '';
  setTxSymbol(_stockModalSym);
}

function tradeFromStockModal(side) {
  closeDialog('modal-stock');
  tradeHolding(side, _stockModalSym);
}

function tradeHolding(side, symbol) {
  const h = heldStock(symbol);
  if (h) openTradeModal(side, h.symbol, h.market, h.currency, h.shares, h.current_price || 0);
}

/** 持倉 from _stocks. */
export function drawHoldings(updating = false) {
  renderHoldingsSummary(_stocks);
  renderHoldingsTable();
  const at = _stocks.quote_fetched_at;
  document.getElementById('quote-fetched-at').textContent = at && `報價 ${at}${updating ? '，更新中…' : ''}`;
}

export async function loadHoldings() {
  try {
    if (!_stocksAsked) { // just opened: the last prices seen, while the new ones are on their way
      const saved = await api('/api/stocks?quotes=saved').catch(() => null);
      if (saved && !_stocksAsked) {
        _stocks = saved;
        drawHoldings(true);
      }
    }
    const data = await fetchStocks();
    drawHoldings();
    return data; // refreshQuotes says what it found
  } catch (err) {
    if (_stocks.quotes_saved) drawHoldings(); // nothing is updating any more
    toast('載入持倉失敗: ' + err.message, 'error');
  }
}
const MARKET_FLAG = { TW: '\u{1F1F9}\u{1F1FC}', US: '\u{1F1FA}\u{1F1F8}' };
const UNREALIZED_TIP = '台股已扣掉現在賣出要付的手續費（依設定的折扣）和證交稅（股票 0.3%、ETF 0.1%），和券商 App 的預估損益算法一樣';

const DIV_RETURN_TIP = '(未實現損益 + 累計已領股利) ÷ 投入金額。殖利率是近 12 個月已領股利 ÷ 市值，「成本」是 ÷ 投入金額';

/** Totals above the table (js/server/stocks.js): in NT$, or the market's own currency when only one is held. */
function renderHoldingsSummary(data) {
  const t = data.total;
  document.getElementById('holdings-summary').hidden = !t;
  if (!t) return;
  const money = (v) => fmtCur(v, t.currency);
  const gain = (v) => plSpan(v, x => fmtPLCur(x, t.currency));
  setStat('hold-value', money(t.value), `${t.count} 檔 · 投入 ${money(t.cost)}`);
  setStat('hold-day', gain(t.day), plSpan(t.day_percent, fmtPct));
  setStat('hold-pl', gain(t.pl), plSpan(t.pl_percent, fmtPct));
  setStat('hold-ret', plSpan(t.div_return_percent, fmtPct), t.div ? `已領股利 ${money(t.div)}` : '還沒領過股利');
}

/** 台股／美股 above its rows, with that market's totals in its own currency. */
function marketHeaderHTML(m) {
  const part = (label, v, pct) => `<span>${label} ${plSpan(v, x => fmtPLCur(x, m.currency))} ${plSpan(pct, fmtPct)}</span>`;
  return `<tr class="market-group-header"><td colspan="8"><div class="mg-row">
      <span>${MARKET_FLAG[m.market]} ${MARKET_LABEL[m.market]} · ${m.count} 檔</span><strong>${fmtCur(m.value, m.currency)}</strong>
      ${part('今日', m.day, m.day_percent)}${part('未實現', m.pl, m.pl_percent)}
    </div></td></tr>`;
}

const onHoldingsSearch = debounce(() => renderHoldingsTable());

// The order of the holdings within each market, remembered on this device
const HOLDING_SORTS = { value: s => s.market_value, day: s => s.day_change_pct, pl: s => s.pl_percent };

export function initHoldings() {
  rememberSelect('holdings-sort', 'holdingsSort');
  onRowOpen(document.getElementById('holdings-body'), openStockModal, 'symbol');
}

/** The holdings, grouped by market when both, sorted, narrowed by the search box. */
function renderHoldingsTable() {
  const { holdings, markets } = _stocks;
  const tbody = document.getElementById('holdings-body');
  // The search box only shows once the list is long enough to need it
  const searchable = holdings.length >= 6;
  document.getElementById('holdings-search-wrap').hidden = !searchable;
  const words = searchable ? searchWords('holdings-search') : [];
  const list = words.length
    ? holdings.filter(s => words.every(w => [s.symbol, stockName(s.symbol), MARKET_LABEL[s.market]].join(' ').toLowerCase().includes(w)))
    : holdings;
  document.getElementById('holdings-search-summary').textContent = words.length ? `找到 ${list.length} 檔` : '';

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${holdings.length ? '找不到符合的股票'
      : '還沒有持股。用上面的「匯入持倉」把手上的股票建好就能開始，不用補登過去的交易。'}</td></tr>`;
    return;
  }
  const key = HOLDING_SORTS[document.getElementById('holdings-sort').value];
  const sorted = [...list].sort((a, b) => key(b) - key(a));
  tbody.innerHTML = markets.map(m => {
    const rows = sorted.filter(s => s.market === m.market);
    // A search shows some of the market: its totals would not be those rows'
    return (rows.length && markets.length > 1 && !words.length ? marketHeaderHTML(m) : '') + rows.map(renderHoldingRow).join('');
  }).join('');
}

export function openHoldingModal() {
  const form = document.getElementById('holding-form');
  form.reset();
  // Default to TW
  form.querySelector('[name="market"]').value = 'TW';
  onHoldingMarketChange(form.querySelector('[name="market"]'));
  openForm('modal-holding');
}

function onHoldingMarketChange(select) {
  const market = select.value;
  const symbolInput = select.form.querySelector('[name="symbol"]');
  const hint = document.getElementById('holding-symbol-hint');
  const currLabel = document.getElementById('holding-currency-label');

  if (market === 'TW') {
    symbolInput.placeholder = '輸入股票代號，例如 2330';
    hint.textContent = '台股輸入代號即可（如 2330），系統自動加上 .TW';
    currLabel.textContent = 'TWD';
  } else {
    symbolInput.placeholder = '輸入股票代號，例如 AAPL';
    hint.textContent = '美股直接輸入代號（如 AAPL、NVDA）';
    currLabel.textContent = 'USD';
  }
}

async function submitHolding(e) {
  e.preventDefault();
  const form = e.target;
  const market = form.querySelector('[name="market"]').value;
  const data = {
    symbol: form.querySelector('[name="symbol"]').value.trim(), // the server adds .TW / .TWO to a 台股 code
    market,
    shares: Number(form.querySelector('[name="shares"]').value),
    avg_cost: form.querySelector('[name="avg_cost"]').value, // may be 總成本÷股數: the server works it out
    currency: market === 'US' ? 'USD' : 'TWD',
    date: form.querySelector('[name="date"]').value || '',
    note: form.querySelector('[name="note"]').value.trim(),
  };

  try {
    await api('/api/stocks', { method: 'POST', body: JSON.stringify(data) });
    toast('持倉已匯入（含買入交易紀錄）', 'success');
    closeDialog('modal-holding');
    loadHoldings();
    loadTransactions();
  } catch (err) {
    toast('新增失敗: ' + err.message, 'error');
  }
}

// ============================================================
// Trade Modal (Buy/Sell from Holdings)
// ============================================================

function openTradeModal(action, symbol, market, currency, currentShares, currentPrice) {
  const form = document.getElementById('trade-form');
  form.reset();
  form.querySelector('[name="action"]').value = action;
  form.querySelector('[name="symbol"]').value = symbol;
  form.querySelector('[name="market"]').value = market;
  form.querySelector('[name="date"]').value = todayStr();

  // Pre-fill current price
  if (currentPrice > 0) {
    form.querySelector('[name="price"]').value = currentPrice;
  }

  const title = document.getElementById('trade-modal-title');
  const submitBtn = document.getElementById('trade-submit-btn');
  const currLabel = document.getElementById('trade-currency-label');
  const info = document.getElementById('trade-stock-info');

  currLabel.textContent = currency || 'USD';

  if (action === 'BUY') {
    title.textContent = `買入 ${stockText(symbol)}`;
    submitBtn.textContent = '確認買入';
    submitBtn.className = 'btn btn-buy';
    info.innerHTML = `<strong>${stockHTML(symbol)}</strong> 目前持有 ${fmt(currentShares)} 股`;
  } else {
    title.textContent = `賣出 ${stockText(symbol)}`;
    submitBtn.textContent = '確認賣出';
    submitBtn.className = 'btn btn-sell';
    info.innerHTML = `<strong>${stockHTML(symbol)}</strong> 目前持有 <strong>${fmt(currentShares)} 股</strong>（可賣出上限）`;
    form.querySelector('[name="shares"]').max = currentShares;
  }

  document.getElementById('trade-result').style.display = 'none';
  openForm('modal-trade');
}

async function submitTrade(e) {
  e.preventDefault();
  const form = e.target;
  const market = form.querySelector('[name="market"]').value;
  const data = {
    symbol: form.querySelector('[name="symbol"]').value,
    market,
    action: form.querySelector('[name="action"]').value,
    shares: Number(form.querySelector('[name="shares"]').value),
    price: Number(form.querySelector('[name="price"]').value),
    fee: form.querySelector('[name="fee"]').value,
    auto_fee: form.querySelector('[name="auto_fee"]').checked,
    currency: market === 'TW' ? 'TWD' : 'USD',
    date: form.querySelector('[name="date"]').value,
    note: form.querySelector('[name="note"]').value,
  };

  try {
    const result = await api('/api/transactions', { method: 'POST', body: JSON.stringify(data) });

    const resultBox = document.getElementById('trade-result');
    if (data.action === 'SELL' && result && result.realized_pl != null) {
      resultBox.style.display = 'block';
      resultBox.className = 'tx-result-box success';
      resultBox.innerHTML = `賣出完成！已實現損益 <strong>${plSpan(result.realized_pl, v => fmtPLCur(v, result.currency))}</strong>`;
      toast(`${stockText(data.symbol)} 賣出 ${data.shares} 股完成`, 'success');
    } else {
      toast(`${stockText(data.symbol)} 買入 ${data.shares} 股完成`, 'success');
      closeDialog('modal-trade');
    }

    loadHoldings();
    loadTransactions();
    loadRealized();
  } catch (err) {
    toast('交易失敗: ' + err.message, 'error');
  }
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'open-stock': (el) => openStockModal(el.dataset.symbol),
  'trade-holding': (el) => tradeHolding(el.dataset.side, el.dataset.symbol),
  'trade-from-stock': (el) => tradeFromStockModal(el.dataset.side),
  'show-stock-transactions': () => showStockTransactions(),
  'new-holding': () => openHoldingModal(),
  'holdings-search': () => onHoldingsSearch(),
  'holding-market-change': (el) => onHoldingMarketChange(el),
  'render-holdings-table': () => renderHoldingsTable(),
  'refresh-holdings-quotes': (el) => refreshQuotes(el, loadHoldings),
  'save-holding': (el, e) => guardSubmit(e.target, () => submitHolding(e)),
  'save-trade': (el, e) => guardSubmit(e.target, () => submitTrade(e)),
});
