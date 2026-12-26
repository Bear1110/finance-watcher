// 代管帳戶。

let _managedAccounts = [];
let _currentManagedAccountId = null;
let _currentManagedSummary = null;

async function loadManagedAccounts() {
  try {
    const accounts = await api('/api/managed/accounts');
    _managedAccounts = Array.isArray(accounts) ? accounts : [];
    renderManagedAccountTabs();
    if (_managedAccounts.length === 0) {
      document.getElementById('managed-empty-state').style.display = '';
      document.getElementById('managed-account-view').style.display = 'none';
      _currentManagedAccountId = null;
      return;
    }
    document.getElementById('managed-empty-state').style.display = 'none';
    // Keep current selection if still exists; otherwise pick first
    const stillExists = _managedAccounts.some(a => a.id === _currentManagedAccountId);
    if (!stillExists) _currentManagedAccountId = _managedAccounts[0].id;
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('載入代管帳戶失敗: ' + err.message, 'error');
  }
}

function renderManagedAccountTabs() {
  const tabsEl = document.getElementById('managed-account-tabs');
  if (_managedAccounts.length === 0) {
    tabsEl.innerHTML = '';
    return;
  }
  tabsEl.innerHTML = _managedAccounts.map(a => `
    <button class="sub-tab-btn ${a.id === _currentManagedAccountId ? 'active' : ''}" onclick="selectManagedAccount(${a.id})">${escapeHtml(a.name)}</button>
  `).join('');
}

async function selectManagedAccount(id) {
  _currentManagedAccountId = id;
  closeManagedSnapshotDetail();
  renderManagedAccountTabs();
  await loadManagedAccountSummary(id);
}

async function loadManagedAccountSummary(id) {
  try {
    const summary = await api('/api/managed/accounts/' + id + '/summary');
    _currentManagedSummary = summary;
    document.getElementById('managed-account-view').style.display = '';

    document.getElementById('mng-cash-twd').textContent = fmtTWD(summary.account.cash_twd);
    document.getElementById('mng-cash-usd').textContent = fmtUSD(summary.account.cash_usd);
    document.getElementById('mng-stock-value').textContent = fmtTWD(summary.stock_value_twd);
    document.getElementById('mng-unrealized').innerHTML = `<span class="${plClass(summary.unrealized_pl_twd)}">${fmtTWD(summary.unrealized_pl_twd)}</span>`;
    document.getElementById('mng-total').textContent = fmtTWD(summary.total_value_twd);
    document.getElementById('mng-realized').innerHTML = `<span class="${plClass(summary.realized_pl_twd)}">${fmtTWD(summary.realized_pl_twd)}</span>`;

    // Holdings
    const holdings = summary.holdings || [];
    const hBody = document.getElementById('mng-holdings-body');
    if (holdings.length === 0) {
      hBody.innerHTML = '<tr><td colspan="9" class="empty-state">尚無持倉</td></tr>';
    } else {
      hBody.innerHTML = holdings.map(h => {
        const curSym = h.currency === 'USD' ? '$' : 'NT$';
        return `<tr>
          <td>${stockHTML(h.symbol)}</td>
          <td>${h.market}</td>
          <td>${fmt(h.shares, 2)}</td>
          <td>${fmtPrice(h.avg_cost, h.currency)}</td>
          <td>${fmtPrice(h.current_price, h.currency)}</td>
          <td>${curSym}${fmt(h.market_value, 2)}</td>
          <td>${fmtTWD(h.market_value_twd)}</td>
          <td><span class="${plClass(h.unrealized_pl_twd)}">${fmtTWD(h.unrealized_pl_twd)}</span></td>
          <td><span class="${plClass(h.pl_percent)}">${fmtPct(h.pl_percent)}</span></td>
        </tr>`;
      }).join('');
    }

    // Transactions
    const txns = summary.transactions || [];
    const tBody = document.getElementById('mng-tx-body');
    if (txns.length === 0) {
      tBody.innerHTML = '<tr><td colspan="9" class="empty-state">尚無交易</td></tr>';
    } else {
      tBody.innerHTML = txns.map(t => {
        const curSym = t.currency === 'USD' ? '$' : 'NT$';
        return `<tr>
          <td>${t.date}</td>
          <td>${stockHTML(t.symbol)}</td>
          <td><span class="${t.action === 'BUY' ? 'tag-buy' : 'tag-sell'}">${t.action === 'BUY' ? '買' : '賣'}</span></td>
          <td>${fmt(t.shares, 2)}</td>
          <td>${fmtPrice(t.price, t.currency)}</td>
          <td>${curSym}${fmt(t.fee, 2)}</td>
          <td><span class="${plClass(t.realized_pl)}">${curSym}${fmt(t.realized_pl, 2)}</span></td>
          <td>${escapeHtml(t.note || '')}</td>
          <td>${rowBtn('delete', `deleteManagedTransaction(${t.id})`)}</td>
        </tr>`;
      }).join('');
    }

    // Cash movements
    const moves = summary.cash_movements || [];
    const cBody = document.getElementById('mng-cash-body');
    if (moves.length === 0) {
      cBody.innerHTML = '<tr><td colspan="6" class="empty-state">尚無紀錄</td></tr>';
    } else {
      cBody.innerHTML = moves.map(m => {
        const curSym = m.currency === 'USD' ? '$' : 'NT$';
        const isDeposit = m.type === 'deposit';
        const sign = isDeposit ? '+' : '-';
        const cls = isDeposit ? 'positive' : 'negative';
        const label = isDeposit ? '存入' : '提領';
        return `<tr>
          <td>${m.date}</td>
          <td><span class="${isDeposit ? 'tag-buy' : 'tag-sell'}">${label}</span></td>
          <td>${m.currency}</td>
          <td><span class="${cls}">${sign}${curSym}${fmt(m.amount, 2)}</span></td>
          <td>${escapeHtml(m.note || '')}</td>
          <td>${rowBtn('delete', `deleteManagedCashMovement(${m.id})`)}</td>
        </tr>`;
      }).join('');
    }
    await loadManagedSnapshots(id);
  } catch (err) {
    showToast('載入帳戶資料失敗: ' + err.message, 'error');
  }
}

// ---------- Managed account snapshots (per-account) ----------

let _mngSnapshotChart = null;
let _mngSnapshots = [];

async function takeManagedSnapshot() {
  if (!_currentManagedAccountId) {
    showToast('請先選擇帳戶', 'error');
    return;
  }
  try {
    const snap = await api('/api/managed/accounts/' + _currentManagedAccountId + '/snapshot', { method: 'POST' });
    showToast(`快照已記錄！總價值 ${fmtTWD(snap.total_value_twd)}`, 'success');
    // Rate may have been refreshed, so reload the whole account view
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('快照記錄失敗: ' + err.message, 'error');
  }
}

async function loadManagedSnapshots(id) {
  const tbody = document.getElementById('mng-snapshot-body');
  try {
    const list = await api('/api/managed/accounts/' + id + '/snapshots');
    _mngSnapshots = Array.isArray(list) ? list : [];

    // Chart wants chronological order (API returns DESC)
    renderManagedSnapshotChart([..._mngSnapshots].reverse());

    if (_mngSnapshots.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-state">尚無快照，點擊上方按鈕記錄</td></tr>';
      return;
    }
    tbody.innerHTML = _mngSnapshots.map((s, idx) => `
      <tr>
        <td><a href="#" onclick="viewManagedSnapshotDetail(${idx});return false">${s.date}</a>${s.note ? ` <small class="text-muted">${escapeHtml(s.note)}</small>` : ''}</td>
        <td>${fmtTWD(s.cash_twd)}</td>
        <td>${fmtUSD(s.cash_usd)}</td>
        <td>${fmtTWD(s.stock_value_twd)}</td>
        <td class="${plClass(s.unrealized_pl_twd)}">${fmtTWD(s.unrealized_pl_twd)}</td>
        <td><strong>${fmtTWD(s.total_value_twd)}</strong></td>
        <td>${fmtNum(s.usd_twd_rate, 2)}</td>
        <td>
          ${rowBtn('view', `viewManagedSnapshotDetail(${idx})`)}
          ${rowBtn('delete', `deleteManagedSnapshot(${s.id})`)}
        </td>
      </tr>
    `).join('');
  } catch (err) {
    showToast('載入快照失敗: ' + err.message, 'error');
  }
}

function renderManagedSnapshotChart(list) {
  const ctx = document.getElementById('chart-mng-snapshot');
  if (_mngSnapshotChart) _mngSnapshotChart.destroy();
  if (!list || list.length === 0) {
    _mngSnapshotChart = null;
    return;
  }

  _mngSnapshotChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: list.map(s => s.date),
      datasets: [
        {
          label: '總價值',
          data: list.map(s => s.total_value_twd),
          borderColor: THEME.accent,
          backgroundColor: THEME.accent + '14',
          fill: true,
          tension: 0.35,
          pointRadius: 4,
          pointHoverRadius: 6,
          borderWidth: 2,
        },
        {
          label: '現金 (TWD計)',
          data: list.map(s => s.cash_total_twd),
          borderColor: THEME.green,
          backgroundColor: 'transparent',
          tension: 0.35,
          pointRadius: 3,
          borderWidth: 1.5,
          borderDash: [4, 2],
        },
        {
          label: '股票市值',
          data: list.map(s => s.stock_value_twd),
          borderColor: THEME.yellow,
          backgroundColor: 'transparent',
          tension: 0.35,
          pointRadius: 3,
          borderWidth: 1.5,
          borderDash: [4, 2],
        },
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: { ...CHART_AXIS.ticks, usePointStyle: true, pointStyle: 'line' }
        },
        tooltip: {
          callbacks: { label: c => `${c.dataset.label}: ${fmtTWD(c.parsed.y)}` }
        }
      },
      scales: {
        x: CHART_AXIS,
        y: {
          ticks: { ...CHART_AXIS.ticks, callback: v => fmt(v) },
          grid: CHART_AXIS.grid,
        }
      }
    }
  });
}

function viewManagedSnapshotDetail(idx) {
  const s = _mngSnapshots[idx];
  if (!s) return;

  let details = [];
  try { details = JSON.parse(s.detail_json); } catch (_) {}

  const card = document.getElementById('mng-snapshot-detail-card');
  document.getElementById('mng-snapshot-detail-title').textContent = `快照明細 - ${s.date}（匯率 ${fmtNum(s.usd_twd_rate, 2)}）`;

  const tbody = document.getElementById('mng-snapshot-detail-body');
  if (!details || details.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">此快照無持倉</td></tr>';
  } else {
    const groups = [
      { key: 'TW', label: '\u{1F1F9}\u{1F1FC} 台股', rows: details.filter(d => d.market === 'TW') },
      { key: 'US', label: '\u{1F1FA}\u{1F1F8} 美股', rows: details.filter(d => d.market !== 'TW') },
    ];
    let html = '';
    groups.forEach(g => {
      if (g.rows.length === 0) return;
      html += `<tr class="market-group-header"><td colspan="7">${g.label}</td></tr>`;
      html += g.rows.map(d => renderSnapshotDetailRow(d)).join('');
      const total = g.rows.reduce((a, d) => a + d.value_twd, 0);
      const pl = g.rows.reduce((a, d) => a + d.pl_twd, 0);
      html += `<tr class="market-subtotal"><td colspan="5">${g.key === 'TW' ? '台股' : '美股'}小計</td><td>${fmtTWD(total)}</td><td class="${plClass(pl)}">${fmtTWD(pl)}</td></tr>`;
    });
    tbody.innerHTML = html;
  }

  card.style.display = 'block';
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function closeManagedSnapshotDetail() {
  document.getElementById('mng-snapshot-detail-card').style.display = 'none';
}

async function deleteManagedSnapshot(id) {
  if (!confirm('確定要刪除此快照嗎？')) return;
  try {
    await api('/api/managed/snapshots/' + id, { method: 'DELETE' });
    showToast('快照已刪除', 'success');
    closeManagedSnapshotDetail();
    await loadManagedSnapshots(_currentManagedAccountId);
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

function openManagedCashModal(type) {
  if (!_currentManagedAccountId || !_currentManagedSummary) {
    showToast('請先選擇帳戶', 'error');
    return;
  }
  const form = document.getElementById('managed-cash-form');
  form.reset();
  form.type.value = type;
  form.date.value = todayStr();
  form.currency.value = 'TWD';
  const isDeposit = type === 'deposit';
  document.getElementById('managed-cash-modal-title').textContent = isDeposit ? '存入現金' : '提領現金';
  document.getElementById('managed-cash-submit-btn').textContent = isDeposit ? '確認存入' : '確認提領';
  updateCashHint();
  form.currency.onchange = updateCashHint;
  openModal('modal-managed-cash');
}

function updateCashHint() {
  if (!_currentManagedSummary) return;
  const form = document.getElementById('managed-cash-form');
  const cur = form.currency.value;
  const bal = cur === 'TWD' ? _currentManagedSummary.account.cash_twd : _currentManagedSummary.account.cash_usd;
  const symbol = cur === 'TWD' ? 'NT$' : '$';
  document.getElementById('mng-cash-current-hint').textContent = `目前 ${cur} 餘額: ${symbol}${fmt(bal, 2)}`;
}

async function submitManagedCash(e) {
  e.preventDefault();
  if (!_currentManagedAccountId) return;
  const form = e.target;
  const payload = {
    type: form.type.value,
    currency: form.currency.value,
    amount: form.amount.value,
    date: form.date.value,
    note: form.note.value.trim(),
  };
  try {
    await api('/api/managed/accounts/' + _currentManagedAccountId + '/cash', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    showToast(payload.type === 'deposit' ? '已存入' : '已提領');
    closeModal('modal-managed-cash');
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('失敗: ' + err.message, 'error');
  }
}

async function deleteManagedCashMovement(id) {
  if (!confirm('確定刪除這筆現金紀錄? 對應的餘額會自動回沖。')) return;
  try {
    await api('/api/managed/cash/' + id, { method: 'DELETE' });
    showToast('紀錄已刪除');
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

function openManagedAccountModal(edit = false) {
  const form = document.getElementById('managed-account-form');
  form.reset();
  const delBtn = document.getElementById('managed-account-delete-btn');
  if (edit && _currentManagedSummary) {
    document.getElementById('managed-account-modal-title').textContent = '編輯代管帳戶';
    form.id.value = _currentManagedSummary.account.id;
    form.name.value = _currentManagedSummary.account.name;
    form.cash_twd.value = _currentManagedSummary.account.cash_twd;
    form.cash_usd.value = _currentManagedSummary.account.cash_usd;
    form.note.value = _currentManagedSummary.account.note || '';
    delBtn.style.display = '';
  } else {
    document.getElementById('managed-account-modal-title').textContent = '新增代管帳戶';
    form.id.value = '';
    delBtn.style.display = 'none';
  }
  openModal('modal-managed-account');
}

async function submitManagedAccount(e) {
  e.preventDefault();
  const form = e.target;
  const payload = {
    name: form.name.value.trim(),
    cash_twd: form.cash_twd.value,
    cash_usd: form.cash_usd.value,
    note: form.note.value.trim(),
  };
  if (!payload.name) {
    showToast('請輸入帳戶名稱', 'error');
    return;
  }
  try {
    const id = form.id.value;
    if (id) {
      await api('/api/managed/accounts/' + id, { method: 'PUT', body: JSON.stringify(payload) });
      showToast('帳戶已更新');
    } else {
      const created = await api('/api/managed/accounts', { method: 'POST', body: JSON.stringify(payload) });
      _currentManagedAccountId = created.id;
      showToast('帳戶已新增');
    }
    closeModal('modal-managed-account');
    await loadManagedAccounts();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteManagedAccount() {
  if (!_currentManagedSummary) {
    showToast('請先選擇帳戶', 'error');
    return;
  }
  const id = _currentManagedSummary.account.id;
  const name = _currentManagedSummary.account.name;
  const txCount = (_currentManagedSummary.transactions || []).length;
  const cashCount = (_currentManagedSummary.cash_movements || []).length;
  let msg = `確定刪除帳戶「${name}」?`;
  const warnings = [];
  if (txCount > 0) warnings.push(`${txCount} 筆交易紀錄`);
  if (cashCount > 0) warnings.push(`${cashCount} 筆現金紀錄`);
  if (warnings.length > 0) msg += `\n此帳戶有 ${warnings.join('、')}，會一併刪除（無法復原）。`;
  if (!confirm(msg)) return;
  try {
    const url = '/api/managed/accounts/' + id + (txCount > 0 ? '?force=1' : '');
    await api(url, { method: 'DELETE' });
    showToast('帳戶已刪除');
    closeModal('modal-managed-account');
    _currentManagedAccountId = null;
    _currentManagedSummary = null;
    await loadManagedAccounts();
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

function openManagedTradeModal(action) {
  if (!_currentManagedAccountId) {
    showToast('請先選擇帳戶', 'error');
    return;
  }
  const form = document.getElementById('managed-trade-form');
  form.reset();
  form.action.value = action;
  form.date.value = todayStr();
  document.getElementById('managed-trade-modal-title').textContent = action === 'BUY' ? '買入' : '賣出';
  document.getElementById('managed-trade-submit-btn').textContent = action === 'BUY' ? '確認買入' : '確認賣出';
  onManagedTradeMarketChange(form.market);
  openModal('modal-managed-trade');
}

function onManagedTradeMarketChange(select) {
  const market = select.value;
  document.getElementById('mng-trade-currency-label').textContent = market === 'TW' ? 'TWD' : 'USD';
}

async function submitManagedTrade(e) {
  e.preventDefault();
  if (!_currentManagedAccountId) return;
  const form = e.target;
  const market = form.market.value;
  let symbol = form.symbol.value.trim();
  // For TW market, auto-append .TW if user only entered numeric code
  if (market === 'TW' && /^\d+$/.test(symbol) && !symbol.endsWith('.TW')) {
    symbol = symbol + '.TW';
  }
  const payload = {
    symbol: symbol,
    market: market,
    action: form.action.value,
    shares: parseFloat(form.shares.value),
    price: parseFloat(form.price.value),
    fee: form.fee.value,
    currency: market === 'TW' ? 'TWD' : 'USD',
    date: form.date.value,
    note: form.note.value.trim(),
  };
  try {
    await api('/api/managed/accounts/' + _currentManagedAccountId + '/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    showToast(payload.action === 'BUY' ? '買入已記錄' : '賣出已記錄');
    closeModal('modal-managed-trade');
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('交易失敗: ' + err.message, 'error');
  }
}

async function deleteManagedTransaction(id) {
  if (!confirm('確定刪除這筆交易? 對應的現金變動會自動回沖。')) return;
  try {
    await api('/api/managed/transactions/' + id, { method: 'DELETE' });
    showToast('交易已刪除');
    await loadManagedAccountSummary(_currentManagedAccountId);
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}
