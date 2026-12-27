// 股票 › 交易。

let _txAll = []; // own-account transactions, newest first (the API's order)
let _txEditing = null; // the record open in the modal, null when adding
let _txSaved = false;  // saved since the modal opened: refresh holdings once it closes

/** 補登交易 (no id) or edit a row: same modal, delete only when editing. */
function openTxModal(id) {
  const form = document.getElementById('tx-form');
  const t = _txEditing = id != null ? _txAll.find(x => x.id === id) : null;
  form.reset();
  document.getElementById('tx-symbols').innerHTML = [...new Set(_txAll.map(x => x.symbol))]
    .map(sym => `<option value="${escapeAttr(sym)}">${escapeHtml(stockName(sym))}</option>`).join('');
  // Editing keeps the stored fee/tax (auto_fee off)
  fillForm(form, t ? { ...t, fee: t.fee || 0, tax: t.tax || 0, auto_fee: false } : { action: 'BUY', date: todayStr() });
  document.getElementById('tx-modal-title').textContent = t ? `編輯交易 · ${stockText(t.symbol)}` : '補登交易';
  document.getElementById('tx-continue-btn').style.display = t ? 'none' : '';
  document.getElementById('tx-delete-btn').style.display = t ? '' : 'none';
  updateTxForm();
  openModal('modal-tx');
  if (!t) form.querySelector('[name="symbol"]').focus();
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

/** After saving: the list right away; holdings and realized P&L once, when the modal closes. */
function onTxSaved() {
  _txSaved = true;
  loadTransactions();
}

/** Pages built from the trades (besides the list itself) after trades were saved or deleted. */
function reloadLedgerViews() {
  loadHoldings();
  loadRealized();
}

document.getElementById('modal-tx')?.addEventListener('close', () => {
  if (!_txSaved) return;
  _txSaved = false;
  reloadLedgerViews();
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
      const result = await api(`/api/transactions/${old.id}`, { method: 'PUT', body: JSON.stringify(data) });
      showToast('交易已更新，持倉與已實現損益已重新計算', 'success');
      showLedgerWarnings(result);
    } else {
      const result = await api('/api/transactions', { method: 'POST', body: JSON.stringify(data) });
      const pl = data.action === 'SELL' && result && result.realized_pl != null
        ? `，已實現損益 ${fmtPLCur(result.realized_pl, result.currency)}` : '';
      showToast(`已記錄 ${stockText(result.symbol)} ${data.action === 'BUY' ? '買入' : '賣出'} ${fmt(data.shares)} 股${pl}`, 'success');
    }
    onTxSaved();
    if (!old && e.submitter?.dataset.continue) {
      // Keep the stock, action and date; clear the rest for the next one
      fillForm(form, { shares: '', price: '', fee: 0, tax: 0, note: '' });
      updateTxForm();
      form.querySelector('[name="shares"]').focus();
    } else {
      closeModal('modal-tx');
    }
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteTransaction() {
  if (!_txEditing || !confirm('確定要刪除此筆交易嗎？')) return;
  try {
    const result = await api(`/api/transactions/${_txEditing.id}`, { method: 'DELETE' });
    showToast('交易已刪除，持倉與已實現損益已重新計算', 'success');
    showLedgerWarnings(result);
    onTxSaved();
    closeModal('modal-tx');
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

async function loadTransactions() {
  try {
    const list = await api('/api/transactions');
    _txAll = Array.isArray(list) ? list : [];
    fillYearFilter(document.getElementById('tx-year-filter'), _txAll.map(t => t.date));
    renderTransactions();
  } catch (err) {
    showToast('載入交易紀錄失敗: ' + err.message, 'error');
  }
}

const onTxSearch = debounce(() => renderTransactions());

let _txSymbol = ''; // 交易紀錄 shows only this stock (個股 window's 「看全部」); '' = all

function setTxSymbol(symbol) {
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

/** One trade. Phones: stock and amount, then date, shares and P&L, then the note (.tx-table in style.css). */
function txRow(t) {
  const fees = (t.fee || 0) + (t.tax || 0);
  const feeTitle = t.tax ? ` title="手續費 ${fmt(t.fee, 0)}＋證交稅 ${fmt(t.tax, 0)}"` : '';
  return `
    <tr class="tx-row${txSelect.rowClass(t.id)}" data-sel="${t.id}" tabindex="0" title="${txSelect.on ? '點一下勾選' : '點一下編輯或刪除'}">
      <td class="sel-col"><span class="sel-box"></span></td>
      <td>${shortDate(t.date) || '--'}</td>
      <td><strong>${stockHTML(t.symbol)}</strong> ${txTagHTML(t)}</td>
      <td>${fmt(t.shares)} 股${t.bonus ? '' : ` @ ${fmtNum(t.price, 2)}`}</td>
      <td>${t.bonus ? '--' : fmtCur(t.amount, t.currency)}</td>
      <td${feeTitle}>${fees ? fmt(fees, t.currency === 'USD' ? 2 : 0) : ''}</td>
      <td>${t.action === 'SELL' ? `${plSpan(t.realized_pl, v => fmtPLCur(v, t.currency))}${t.return_pct == null ? '' : ` <small>${plSpan(t.return_pct, fmtPct)}</small>`}` : ''}</td>
      <td>${escapeHtml(t.note || '')}</td>
    </tr>`;
}

const txSelect = new ListSelect('tx-card', {
  render: renderTransactions,
  open: openTxModal,
  async remove(picked) {
    const bySymbol = {};
    picked.forEach(t => { bySymbol[t.symbol] = (bySymbol[t.symbol] || 0) + 1; });
    const lines = Object.entries(bySymbol).map(([sym, n]) => `・${stockText(sym)} ${n} 筆`);
    if (!confirm(`確定要刪除這 ${picked.length} 筆交易嗎？\n\n${lines.join('\n')}\n\n持倉與已實現損益會重新計算；某檔的買入全部刪掉，持倉就不會再有這檔。`)) return false;
    const result = await api('/api/transactions/delete', { method: 'POST', body: JSON.stringify({ ids: picked.map(t => t.id) }) });
    undoToast(`已刪除 ${result.deleted} 筆交易，持倉與已實現損益已重新計算`,
      { path: '/api/transactions/restore', rows: result.rows, noun: '交易', reload: () => { loadTransactions(); reloadLedgerViews(); } });
    showLedgerWarnings(result);
    loadTransactions();
    reloadLedgerViews();
  },
});

// Server reports SELLs that lost their BUY records after an edit/delete
function showLedgerWarnings(result) {
  const warnings = result && result.warnings;
  if (warnings && warnings.length) showToast(warnings.join('\n'), 'error');
}
