// 股票 › 交易。

import { loadHoldings } from './holdings.js';
import { loadRealized } from './realized.js';
import { txnListSummary, txnYears } from '../server/stocks.js';
import { onAction } from '../ui/actions.js';
import { fillYearFilter, searchWords } from '../ui/controls.js';
import { api, debounce, fmt, fmtWan, toast } from '../ui/core.js';
import { undoToast } from '../ui/lists.js';
import { stockName, stockText, txRowCells } from '../ui/stocks.js';
import { openTradeForm, showLedgerWarnings } from '../ui/trade-form.js';
import { ListSelect, confirmOver } from '../ui.js';

let _txAll = []; // own-account transactions, newest first (the API's order)

/** Your own trades, for the window (ui/trade-form.js). */
const OWN_BOOK = {
  title: '補登交易',
  list: () => _txAll,
  addUrl: '/api/transactions',
  itemUrl: (id) => `/api/transactions/${id}`,
  saved: loadTransactions, // after each save: the list right away
  closed: reloadLedgerViews, // when the window closes after a save: holdings and realized P&L, once
};
export function openTxModal(id) {
  openTradeForm(OWN_BOOK, id);
}

/** Pages built from the trades (besides the list itself) after trades were saved or deleted. */
function reloadLedgerViews() {
  loadHoldings();
  loadRealized();
}

export async function loadTransactions() {
  try {
    const list = await api('/api/transactions');
    _txAll = Array.isArray(list) ? list : [];
    fillYearFilter(document.getElementById('tx-year-filter'), _txAll.map(t => t.date));
    renderTransactions();
  } catch (err) {
    toast('載入交易紀錄失敗: ' + err.message, 'error');
  }
}

const onTxSearch = debounce(() => renderTransactions());

let _txSymbol = ''; // 交易紀錄 shows only this stock (個股 window's 「看全部」); '' = all

export function setTxSymbol(symbol) {
  _txSymbol = symbol;
  const chip = document.getElementById('tx-symbol-chip');
  chip.hidden = !symbol;
  chip.textContent = symbol ? `只看 ${stockText(symbol)} ✕` : '';
  renderTransactions();
}

/** Search: every word must appear in the symbol, its name, note, date or 買／賣 (台股 / 美股 too). */
function txMatches(t, words) {
  const text = [t.symbol, stockName(t.symbol), t.note, t.date, t.action === 'BUY' ? '買入' : '賣出', t.market === 'TW' ? '台股' : '美股']
    .join(' ').toLowerCase();
  return words.every(w => text.includes(w));
}

function renderTransactions() {
  const year = document.getElementById('tx-year-filter').value;
  const words = searchWords('tx-search');
  const inYear = _txAll.filter(t => (!year || (t.date || '').startsWith(year)) && (!_txSymbol || t.symbol === _txSymbol));
  const list = words.length ? inYear.filter(t => txMatches(t, words)) : inYear;
  document.getElementById('tx-count').textContent = _txAll.length ? `${year ? `${year} 年 ` : ''}${inYear.length} 筆` : '';

  const { count, buys, sells, net_shares: net, money } = txnListSummary(list); // js/server/stocks.js
  document.getElementById('tx-search-summary').textContent = !words.length && !_txSymbol ? ''
    : [`找到 ${count} 筆`, buys && sells ? `買 ${buys}・賣 ${sells}` : '', ...moneyTexts(money),
      net != null ? `合計${net >= 0 ? '買進' : '賣出'} ${fmt(Math.abs(net))} 股` : ''].filter(Boolean).join('，');

  txSelect.list(list);
  document.getElementById('tx-body').innerHTML = list.length ? txnYears(list).map(y => `
    <tr class="market-group-header"><td colspan="8"><div class="tx-year"><span>${y.year || '沒有日期'}</span><small>${y.count} 筆</small>${moneyTexts(y.money).map(m => `<small>${m}</small>`).join('')}</div></td></tr>
    ${y.list.map(txRow).join('')}`).join('')
    : `<tr><td colspan="8" class="empty-state">${words.length || _txSymbol ? '找不到符合的交易' : _txAll.length ? '這一年沒有交易'
      : '尚無交易紀錄。平常買賣在「持倉」記；過去的交易按「+ 補登」或用 AI 匯入對帳單'}</td></tr>`;
}

/** One text per market: 台股 買 NT$27.4 萬・賣 NT$19 萬, 美股 買 US$8,401 (txnListSummary's money). */
function moneyTexts(money) {
  return money.map(({ currency, bought, sold }) => {
    const us = currency === 'USD';
    const side = (label, n) => (n ? `${label} ${us ? `US$${fmt(n, 0)}` : `NT$${fmtWan(n)}`}` : '');
    return `${us ? '美股' : '台股'} ${[side('買', bought), side('賣', sold)].filter(Boolean).join('・')}`;
  });
}

const txRow = (t) => `
    <tr class="tx-row${txSelect.rowClass(t.id)}" data-sel="${t.id}" tabindex="0" title="${txSelect.rowTitle('點一下編輯或刪除')}">
      <td class="sel-col"><span class="sel-box"></span></td>${txRowCells(t)}
    </tr>`;

const txSelect = new ListSelect('tx-card', {
  render: renderTransactions,
  open: (id) => openTxModal(Number(id)),
  async remove(picked) {
    const bySymbol = {};
    picked.forEach(t => { bySymbol[t.symbol] = (bySymbol[t.symbol] || 0) + 1; });
    const lines = Object.entries(bySymbol).map(([sym, n]) => `${stockText(sym)} ${n} 筆`);
    const ok = await confirmOver({
      title: `刪除這 ${picked.length} 筆交易？`,
      items: [...lines, '持倉與已實現損益會重新計算；某檔的買入全部刪掉，持倉就不會再有這檔'],
      confirm: '刪除',
      danger: true,
    });
    if (!ok) return false;
    const result = await api('/api/transactions/delete', { method: 'POST', body: JSON.stringify({ ids: picked.map(t => t.id) }) });
    undoToast(`已刪除 ${result.deleted} 筆交易，持倉與已實現損益已重新計算`,
      { path: '/api/transactions/restore', rows: result.rows, noun: '交易', reload: () => { loadTransactions(); reloadLedgerViews(); } });
    showLedgerWarnings(result);
    loadTransactions();
    reloadLedgerViews();
  },
});

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'new-transaction': () => openTxModal(),
  'tx-search': () => onTxSearch(),
  'clear-tx-symbol': () => setTxSymbol(''),
  'render-transactions': () => renderTransactions(),
});
