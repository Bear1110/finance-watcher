// 代管帳戶：幫別人管的錢。估值和走勢都由交易、現金紀錄算出來（js/server/managed.js、managed_history.js）。

import { onAction } from '../ui/actions.js';
import { THEME, chartLine, drawLines, wanTick, weekdayIndexes } from '../ui/charts.js';
import { fillSegments, openForm, rememberSelect } from '../ui/controls.js';
import { api, escapeAttr, escapeHtml, fact, fmt, fmtCur, fmtPL, fmtPct, fmtTWD, fmtUSD, fullDate, localDateStr, plSpan, recentDate, rowBtn, setStat, toast, todayStr } from '../ui/core.js';
import { fillForm } from '../ui/forms.js';
import { deleteRecord } from '../ui/lists.js';
import { holdingCells, refreshQuotes, stockHTML, symCode, txRowCells } from '../ui/stocks.js';
import { openTradeForm } from '../ui/trade-form.js';
import { closeDialog, confirmTyped, guardSubmit, onRowOpen } from '../ui.js';

let _mngAccounts = [];
let _mngId = null; // the account on screen
export let _mngData = null; // its summary
let _mngHistory = null; // its daily value; null while it's being worked out
let _mngSnapshots = []; // taken by hand before; nothing adds new ones
const MNG_LIST = 10; // records a list shows before 「看全部」
let _mngAll = {}; // lists showing everything: { moves, trades }

/** Returns the account's summary (refreshQuotes reads missing_quotes), or nothing when it failed. */
export async function loadManagedAccounts() {
  try {
    _mngAccounts = await api('/api/managed/accounts');
    if (!_mngAccounts.some(a => a.id === _mngId)) _mngId = _mngAccounts[0]?.id ?? null;
    document.getElementById('mng-empty').hidden = _mngId != null;
    document.getElementById('mng-view').hidden = document.getElementById('mng-edit').hidden = _mngId == null;
    const pick = document.getElementById('mng-account');
    pick.parentElement.hidden = _mngAccounts.length < 2; // one account: its name is in the heading
    document.getElementById('mng-title').textContent = _mngAccounts.length === 1 ? `代管帳戶 · ${_mngAccounts[0].name}` : '代管帳戶';
    fillSegments(pick, _mngAccounts.map(a => [a.id, a.name]), _mngId);
    if (_mngId != null) return await loadManagedAccount();
  } catch (err) {
    toast('載入代管帳戶失敗: ' + err.message, 'error');
  }
}

function selectManagedAccount(id) {
  _mngId = id;
  _mngAll = {};
  _mngHistory = null;
  document.getElementById('mng-chart-box').hidden = true;
  document.getElementById('mng-chart-note').textContent = '計算中…';
  return loadManagedAccounts();
}

/** The numbers and lists first; the value over time follows (its daily prices may have to be fetched). */
async function loadManagedAccount() {
  const data = await loadManagedSummary();
  if (!data) return;
  await loadManagedSnapshots();
  loadManagedHistory();
  return data;
}

/** The numbers and lists; undefined when another account was picked meanwhile. */
async function loadManagedSummary() {
  const id = _mngId;
  const data = await api(`/api/managed/accounts/${id}/summary`);
  if (id !== _mngId) return;
  _mngData = data;
  renderManagedSummary();
  renderManagedLists();
  return data;
}

/** Everything again from what is already loaded (privacy mode switched). */
export function drawManaged() {
  renderManagedSummary();
  renderManagedLists();
  renderManagedSnapshots();
  renderManagedChart();
}

function renderManagedSummary() {
  const d = _mngData;
  const gain = (v) => plSpan(v, fmtPL);
  setStat('mng-total', fmtTWD(d.total_value_twd), `股票 ${fmtTWD(d.stock_value_twd)} · 現金 ${fmtTWD(d.cash_total_twd)}`);
  setStat('mng-day', gain(d.day_change_twd), plSpan(d.day_change_pct, fmtPct));
  setStat('mng-pl', gain(d.unrealized_pl_twd), plSpan(d.unrealized_pl_pct, fmtPct));
  setStat('mng-realized', gain(d.realized_pl_twd), d.sells ? `賣出 ${d.sells} 筆` : '還沒賣過');
  document.getElementById('mng-holdings').innerHTML = d.holdings.map(h => `
    <tr data-symbol="${escapeAttr(h.symbol)}" tabindex="0" title="點一下記這檔的買賣">
      <td class="c-sym"><strong>${stockHTML(h.symbol)}</strong></td>${holdingCells(h)}
    </tr>`).join('') || '<tr><td colspan="5" class="empty-state">沒有持股。按「記交易」記下買進的股票。</td></tr>';
  document.getElementById('mng-cash').innerHTML = fact('台幣', fmtTWD(d.account.cash_twd), '')
    + fact('美金', fmtUSD(d.account.cash_usd), d.account.cash_usd ? `約 ${fmtTWD(d.cash_usd_twd)}` : '');
}

/** One list: the newest MNG_LIST records, or all of them after 「看全部」. */
function renderManagedList(name, rows, row) {
  document.getElementById(`mng-${name}`).innerHTML = (_mngAll[name] ? rows : rows.slice(0, MNG_LIST)).map(row).join('');
  const more = document.getElementById(`mng-${name}-more`);
  more.hidden = _mngAll[name] || rows.length <= MNG_LIST;
  more.textContent = `看全部 ${rows.length} 筆`;
}

function renderManagedLists() {
  const { cash_movements: moves, transactions: trades } = _mngData;
  document.getElementById('mng-moves-wrap').hidden = !moves.length;
  renderManagedList('moves', moves, m => `
    <tr>
      <td>${fullDate(m.date)}</td>
      <td>${m.type === 'deposit' ? '存入' : '提領'}</td>
      <td>${m.type === 'deposit' ? '+' : '−'}${fmtCur(m.amount, m.currency)}</td>
      <td>${escapeHtml(m.note || '')}</td>
      <td>${rowBtn('delete', 'delete-managed-cash', { id: m.id })}</td>
    </tr>`);
  document.getElementById('mng-trades-count').textContent = trades.length ? `${trades.length} 筆` : '';
  renderManagedList('trades', trades, t => `
    <tr class="tx-row" data-sel="${t.id}" tabindex="0" title="點一下編輯或刪除">${txRowCells(t, recentDate(t.date))}
    </tr>`);
  if (!trades.length) document.getElementById('mng-trades').innerHTML = '<tr><td colspan="7" class="empty-state">還沒有交易</td></tr>';
}

function showAllManaged(name) {
  _mngAll[name] = true;
  renderManagedLists();
}

// ---------- 走勢 ----------

async function loadManagedHistory() {
  const id = _mngId;
  try {
    const history = await api(`/api/managed/accounts/${id}/history`);
    if (id !== _mngId) return;
    _mngHistory = history;
    renderManagedChart();
  } catch (err) {
    if (id === _mngId) document.getElementById('mng-chart-note').textContent = '走勢算不出來：' + err.message;
  }
}

function renderManagedChart() {
  if (!_mngHistory) return;
  const { dates, total, stock, missing } = _mngHistory;
  const note = document.getElementById('mng-chart-note');
  document.getElementById('mng-chart-box').hidden = dates.length < 2;
  if (dates.length < 2) {
    note.textContent = '從明天開始會有走勢，每天自動算，不用另外記錄。';
    return;
  }
  note.textContent = `每天自動算，不用另外記錄。${missing.length ? `${missing.map(symCode).join('、')} 查不到歷史股價，用成交價估算。` : ''}`;
  const months = Number(document.getElementById('mng-period').value);
  const since = new Date();
  since.setMonth(since.getMonth() - months);
  const from = months ? localDateStr(since) : '';
  const idx = weekdayIndexes(dates, Math.max(dates.findIndex(d => d >= from), 0));
  const at = vals => idx.map(i => vals[i]);
  drawLines('chart-mng', {
    dates: at(dates),
    lines: [chartLine('總價值', at(total), THEME.accent), chartLine('股票市值', at(stock), THEME.yellow, { dash: 'dashed' })],
    tick: wanTick, tip: fmtTWD,
  });
}

// ---------- 以前手動記的快照 ----------

async function loadManagedSnapshots() {
  const id = _mngId;
  const list = await api(`/api/managed/accounts/${id}/snapshots`);
  if (id !== _mngId) return;
  _mngSnapshots = list;
  renderManagedSnapshots();
}

function renderManagedSnapshots() {
  const list = _mngSnapshots;
  document.getElementById('mng-snapshots-card').hidden = !list.length;
  document.getElementById('mng-snapshots-count').textContent = list.length;
  document.getElementById('mng-snapshots').innerHTML = list.map(s => `
    <tr>
      <td>${fullDate(s.date)}${s.note ? ` <small class="text-muted">${escapeHtml(s.note)}</small>` : ''}</td>
      <td><strong>${fmtTWD(s.total_value_twd)}</strong></td>
      <td>${fmtTWD(s.stock_value_twd)}</td>
      <td>${fmtTWD(s.cash_twd)}</td>
      <td>${fmtUSD(s.cash_usd)}</td>
      <td>${plSpan(s.unrealized_pl_twd, fmtPL)}</td>
      <td>${s.holdings.map(h => `${escapeHtml(symCode(h.symbol))} ${fmt(h.shares)} 股`).join('、')}</td>
      <td>${rowBtn('delete', 'delete-managed-snapshot', { id: s.id })}</td>
    </tr>`).join('');
}

const deleteManagedSnapshot = (id) => deleteRecord(`/api/managed/snapshots/${id}`, { title: '刪除這筆快照？', items: ['刪掉就沒有了'] }, loadManagedSnapshots);
const deleteManagedCashMovement = (id) => deleteRecord(`/api/managed/cash/${id}`, { title: '刪除這筆現金紀錄？', items: ['餘額會跟著調回來'] }, loadManagedAccounts);

// ---------- 交易：跟「股票 › 交易」同一個視窗 ----------

function openManagedTrade({ id, symbol } = {}) {
  const { id: account, name } = _mngData.account;
  openTradeForm({
    title: `記交易 · ${name}`,
    list: () => _mngData.transactions,
    addUrl: `/api/managed/accounts/${account}/transactions`,
    itemUrl: (txId) => `/api/managed/transactions/${txId}`,
    saved: loadManagedSummary,
    closed: loadManagedHistory, // several trades in a row: the line is worked out once
  }, id, symbol);
}

export function initManaged() {
  rememberSelect('mng-period', 'managedPeriod');
  onRowOpen(document.getElementById('mng-holdings'), symbol => openManagedTrade({ symbol }), 'symbol');
  onRowOpen(document.getElementById('mng-trades'), id => openManagedTrade({ id: Number(id) }));
}

// ---------- 存入、提領 ----------

function openManagedCashModal(type) {
  const form = document.getElementById('managed-cash-form');
  const label = type === 'deposit' ? '存入' : '提領';
  form.reset();
  fillForm(form, { type, currency: 'TWD', date: todayStr() });
  document.getElementById('managed-cash-modal-title').textContent = `${label}現金`;
  document.getElementById('managed-cash-submit-btn').textContent = `確認${label}`;
  updateManagedCashHint();
  openForm('modal-managed-cash');
}

function updateManagedCashHint() {
  const currency = document.getElementById('managed-cash-form').currency.value;
  const { cash_twd: twd, cash_usd: usd } = _mngData.account;
  document.getElementById('mng-cash-current-hint').textContent = `目前有 ${fmtCur(currency === 'TWD' ? twd : usd, currency)}`;
}

async function submitManagedCash(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    await api(`/api/managed/accounts/${_mngData.account.id}/cash`, { method: 'POST', body: JSON.stringify(data) });
    toast(data.type === 'deposit' ? '已存入' : '已提領', 'success');
    closeDialog('modal-managed-cash');
    await loadManagedAccounts();
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

// ---------- 帳戶 ----------

function openManagedAccountModal(edit = false) {
  const form = document.getElementById('managed-account-form');
  form.reset();
  fillForm(form, edit ? _mngData.account : { id: '' });
  document.getElementById('managed-account-modal-title').textContent = edit ? '編輯代管帳戶' : '新增代管帳戶';
  document.getElementById('managed-account-cash-hint').textContent = edit
    ? '這裡是更正餘額，走勢會整段跟著變。有錢進出請用「存入」「提領」。'
    : '手上還沒買股票的錢；之後買賣股票會自動加減。';
  document.getElementById('managed-account-delete-btn').hidden = !edit;
  openForm('modal-managed-account');
}

async function submitManagedAccount(e) {
  e.preventDefault();
  const { id, ...data } = Object.fromEntries(new FormData(e.target));
  try {
    const saved = await api(`/api/managed/accounts${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(data) });
    toast(id ? '帳戶已更新' : '帳戶已新增', 'success');
    closeDialog('modal-managed-account');
    await (id ? loadManagedAccounts() : selectManagedAccount(saved.id));
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteManagedAccount() {
  const { account, transactions, cash_movements: moves } = _mngData;
  confirmTyped({
    title: `刪除「${account.name}」`,
    body: `<ul class="plain-list"><li>刪除 <strong>${transactions.length}</strong> 筆交易、<strong>${moves.length}</strong> 筆現金紀錄${_mngSnapshots.length ? `、<strong>${_mngSnapshots.length}</strong> 筆快照` : ''}</li>
      <li>試算表上的這些資料也會一起刪除，無法復原</li><li>你自己的股票、資產不受影響</li></ul>`,
    restore: '建議先到設定的「備份與還原」下載備份。',
    word: '刪除',
    confirmLabel: '刪除',
    onConfirm: async () => {
      await api(`/api/managed/accounts/${account.id}?force=1`, { method: 'DELETE' });
      toast('帳戶已刪除', 'success');
      closeDialog('modal-managed-account');
      await selectManagedAccount(null);
    },
  });
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'new-managed-account': () => openManagedAccountModal(),
  'edit-managed-account': () => openManagedAccountModal(true),
  'delete-managed-account': () => deleteManagedAccount(),
  'select-managed-account': (el) => selectManagedAccount(Number(el.value)),
  'new-managed-trade': () => openManagedTrade(),
  'managed-cash': (el) => openManagedCashModal(el.dataset.kind),
  'update-managed-cash-hint': () => updateManagedCashHint(),
  'delete-managed-cash': (el) => deleteManagedCashMovement(Number(el.dataset.id)),
  'delete-managed-snapshot': (el) => deleteManagedSnapshot(Number(el.dataset.id)),
  'show-all-managed': (el) => showAllManaged(el.dataset.list),
  'render-managed-chart': () => renderManagedChart(),
  'refresh-managed-quotes': (el) => refreshQuotes(el, loadManagedAccounts),
  'save-managed-account': (el, e) => guardSubmit(e.target, () => submitManagedAccount(e)),
  'save-managed-cash': (el, e) => guardSubmit(e.target, () => submitManagedCash(e)),
});
