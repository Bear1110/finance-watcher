// 記交易的視窗（補登、編輯、刪除）：自己的交易（股票 › 交易）和代管帳戶共用。

import { tradeAmount } from '../server/stocks.js';
import { onAction } from './actions.js';
import { openForm } from './controls.js';
import { api, esc, fmt, fmtCur, fmtPLCur, toast, todayStr } from './core.js';
import { calcValue, fillForm } from './forms.js';
import { stockName, stockText, typedMarket } from './stocks.js';
import { closeDialog, confirmOver, guardSubmit } from '../ui.js';

/**
 * Whose trades the window writes, given by the page that opens it: { title, list(): the trades, addUrl, itemUrl(id),
 * saved(): after each save, closed(): optional, once, when the window closes after a save (the slower parts) }.
 */
let _txBook = null;
let _txEditing = null; // the record open in the modal, null when adding
let _txSaved = false;  // saved since the modal opened: _txBook.closed() once it closes

/** Add a trade (no id; `symbol` already filled in when given) or edit one: same window, delete only when editing. */
export function openTradeForm(book, id, symbol = '') {
  _txBook = book;
  const form = document.getElementById('tx-form');
  const t = _txEditing = id != null ? book.list().find(x => x.id === id) : null;
  form.reset();
  document.getElementById('tx-symbols').innerHTML = [...new Set(book.list().map(x => x.symbol))]
    .map(sym => `<option value="${esc(sym)}">${esc(stockName(sym))}</option>`).join('');
  // Editing keeps the stored fee/tax (auto_fee off)
  fillForm(form, t ? { ...t, fee: t.fee || 0, tax: t.tax || 0, auto_fee: false } : { action: 'BUY', symbol, date: todayStr() });
  document.getElementById('tx-modal-title').textContent = t ? `編輯交易 · ${stockText(t.symbol)}` : book.title;
  document.getElementById('tx-continue-btn').style.display = t ? 'none' : '';
  document.getElementById('tx-delete-btn').style.display = t ? '' : 'none';
  updateTxForm();
  openForm('modal-tx');
  if (!t) form.querySelector(symbol ? '[name="shares"]' : '[name="symbol"]').focus();
}

/** Fee and tax only show when they are the user's to fill in; under them, what the trade comes to. */
function updateTxForm() {
  const f = document.getElementById('tx-form').elements;
  const market = sameTxSymbol() ? _txEditing.market : typedMarket(f.symbol.value);
  const auto = f.auto_fee.checked && market === 'TW'; // only 台股 can be estimated
  document.getElementById('tx-fees').hidden = f.fee.disabled = f.tax.disabled = auto; // disabled: a bad sum left there can't block saving
  const trade = {
    action: f.action.value, shares: Number(f.shares.value), price: Number(f.price.value),
    fee: auto ? 0 : calcValue(f.fee) || 0, tax: auto ? 0 : calcValue(f.tax) || 0,
  };
  const label = auto ? '成交金額' : trade.action === 'BUY' ? '共付' : '實拿';
  document.getElementById('tx-amount').textContent = trade.shares > 0 && trade.price > 0
    ? `${label} ${fmtCur(tradeAmount(trade), market === 'US' ? 'USD' : 'TWD')}${auto ? '，存檔時再算手續費和稅' : ''}` : '';
}

/** Editing, and the stock is still the one it was: its market stays as recorded. */
function sameTxSymbol() {
  const typed = document.getElementById('tx-form').elements.symbol.value;
  return !!_txEditing && typed.trim().toUpperCase() === _txEditing.symbol;
}

function onTxSaved() {
  _txSaved = true;
  _txBook.saved();
}

document.getElementById('modal-tx')?.addEventListener('close', () => {
  if (!_txSaved) return;
  _txSaved = false;
  _txBook.closed?.();
});

async function submitTransaction(e) {
  e.preventDefault();
  const form = e.target;
  const val = (name) => form.querySelector(`[name="${name}"]`).value;
  const auto = document.getElementById('tx-fees').hidden; // as shown: updateTxForm
  const data = {
    symbol: val('symbol').trim().toUpperCase(),
    action: val('action'),
    shares: Number(val('shares')),
    price: Number(val('price')),
    fee: auto ? 0 : val('fee'),
    tax: auto ? 0 : val('tax'),
    auto_fee: auto,
    date: val('date'),
    note: val('note'),
  };
  const old = _txEditing;

  try {
    if (old) {
      if (sameTxSymbol()) data.market = old.market;
      data.realized_pl = old.realized_pl || 0;
      const result = await api(_txBook.itemUrl(old.id), { method: 'PUT', body: JSON.stringify(data) });
      toast('交易已更新，持倉與已實現損益已重新計算', 'success');
      showLedgerWarnings(result);
    } else {
      const result = await api(_txBook.addUrl, { method: 'POST', body: JSON.stringify(data) });
      toast(tradeSavedText(data, result), 'success');
    }
    onTxSaved();
    if (!old && e.submitter?.dataset.continue) {
      // Keep the stock, action and date; clear the rest for the next one
      fillForm(form, { shares: '', price: '', fee: 0, tax: 0, note: '' });
      updateTxForm();
      form.querySelector('[name="shares"]').focus();
    } else {
      closeDialog('modal-tx');
    }
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteTransaction() {
  if (!_txEditing || !(await confirmOver({ title: '刪除這筆交易？', items: ['持倉與已實現損益會重新計算'], confirm: '刪除', danger: true }))) return;
  try {
    const result = await api(_txBook.itemUrl(_txEditing.id), { method: 'DELETE' });
    toast('交易已刪除，持倉與已實現損益已重新計算', 'success');
    showLedgerWarnings(result);
    onTxSaved();
    closeDialog('modal-tx');
  } catch (err) {
    toast('刪除失敗: ' + err.message, 'error');
  }
}

/** 已記錄 台積電 賣出 100 股，已實現損益 +NT$ 1,200. result: what saving the new trade returned. */
export function tradeSavedText({ action, shares }, result) {
  const pl = action === 'SELL' && result.realized_pl != null ? `，已實現損益 ${fmtPLCur(result.realized_pl, result.currency)}` : '';
  return `已記錄 ${stockText(result.symbol)} ${action === 'BUY' ? '買入' : '賣出'} ${fmt(shares)} 股${pl}`;
}

// Server reports SELLs that lost their BUY records after an edit/delete
export function showLedgerWarnings(result) {
  const warnings = result && result.warnings;
  if (warnings && warnings.length) toast(warnings.join('\n'), 'error');
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'update-tx-form': () => updateTxForm(),
  'delete-transaction': () => deleteTransaction(),
  'save-transaction': (el, e) => guardSubmit(e.target, () => submitTransaction(e)),
});
