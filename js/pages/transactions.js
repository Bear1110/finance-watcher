// 股票 › 交易。

let _txAll = []; // own-account transactions, newest first (the API's order)
let _txEditing = null; // the record open in the modal, null when adding
let _txSaved = false;  // saved since the modal opened: refresh holdings once it closes

/** 補登交易 (no id) or edit a row: same modal, delete only when editing. */
function openTxModal(id) {
  const form = document.getElementById('tx-form');
  const t = _txEditing = id != null ? _txAll.find(x => x.id === id) : null;
  form.reset();
  // Editing keeps the stored fee/tax (auto_fee off)
  fillForm(form, t ? { ...t, fee: t.fee || 0, tax: t.tax || 0, auto_fee: false } : { action: 'BUY', date: todayStr() });
  document.getElementById('tx-modal-title').textContent = t ? `編輯交易 · ${stockText(t.symbol)}` : '補登交易';
  document.getElementById('tx-continue-btn').style.display = t ? 'none' : '';
  document.getElementById('tx-delete-btn').style.display = t ? '' : 'none';
  openModal('modal-tx');
  if (!t) form.querySelector('[name="symbol"]').focus();
}

/** After saving: the list right away; holdings and realized P&L once, when the modal closes. */
function onTxSaved() {
  _txSaved = true;
  loadTransactions();
}

/** Pages built from the trades (besides the list itself) after trades were saved or deleted. */
function reloadLedgerViews() {
  loadHoldings();
  loadRealizedSummary();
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
  const data = {
    symbol: val('symbol').trim().toUpperCase(),
    action: val('action'),
    shares: Number(val('shares')),
    price: Number(val('price')),
    fee: val('fee'),
    tax: val('tax'),
    auto_fee: form.querySelector('[name="auto_fee"]').checked,
    date: val('date'),
    note: val('note'),
  };
  const old = _txEditing;

  try {
    if (old) {
      data.market = old.market;
      data.realized_pl = old.realized_pl || 0;
      const result = await api(`/api/transactions/${old.id}`, { method: 'PUT', body: JSON.stringify(data) });
      showToast('交易已更新，持倉與已實現損益已重新計算', 'success');
      showLedgerWarnings(result);
    } else {
      const result = await api('/api/transactions', { method: 'POST', body: JSON.stringify(data) });
      const pl = data.action === 'SELL' && result && result.realized_pl != null
        ? `，已實現損益 ${fmtPLCur(result.realized_pl, result.currency)}` : '';
      showToast(`已記錄 ${stockText(data.symbol)} ${data.action === 'BUY' ? '買入' : '賣出'} ${fmt(data.shares)} 股${pl}`, 'success');
    }
    onTxSaved();
    if (!old && e.submitter?.dataset.continue) {
      // Keep the stock, action and date; clear the rest for the next one
      fillForm(form, { shares: '', price: '', fee: 0, tax: 0, note: '' });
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

  const summary = document.getElementById('tx-search-summary');
  summary.hidden = !words.length && !_txSymbol;
  if (!summary.hidden) {
    const { count, buys, sells, net_shares: net } = txnListSummary(list); // js/server/stocks.js
    summary.textContent = [`找到 ${count} 筆`, buys && sells ? `買 ${buys} · 賣 ${sells}` : '',
      net != null ? `合計${net >= 0 ? '買進' : '賣出'} ${fmt(Math.abs(net))} 股` : ''].filter(Boolean).join(' · ');
  }

  txSelect.list(list);
  const tbody = document.getElementById('tx-body');
  if (list.length === 0) {
    const msg = words.length ? '找不到符合的交易' : _txAll.length ? '這一年沒有交易' : '尚無交易紀錄。平常買賣在「持倉」記；過去的交易按「+ 補登交易」或用 AI 匯入對帳單';
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state">${msg}</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(t => {
    const fees = (t.fee || 0) + (t.tax || 0);
    const feeTitle = t.tax ? ` title="手續費 ${fmt(t.fee, 0)}＋證交稅 ${fmt(t.tax, 0)}"` : '';
    return `
        <tr class="tx-row${txSelect.rowClass(t.id)}" data-sel="${t.id}" tabindex="0" title="${txSelect.on ? '點一下勾選' : '點一下編輯或刪除'}">
          <td class="sel-col"><span class="sel-box"></span></td>
          <td>${t.date || '--'}</td>
          <td><strong>${stockHTML(t.symbol)}</strong></td>
          <td>${txTagHTML(t)}</td>
          <td>${fmt(t.shares)}</td>
          <td>${t.bonus ? '--' : fmtNum(t.price, 2)}</td>
          <td${feeTitle}>${fees ? fmt(fees, 0) : '--'}</td>
          <td class="${plClass(t.realized_pl)}">${t.realized_pl ? fmtPLCur(t.realized_pl, t.currency) : '--'}</td>
          <td>${escapeHtml(t.note || '')}</td>
        </tr>`;
  }).join('');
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
