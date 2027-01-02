// 總覽（每月快照在 snapshots.js）。

import { auth } from '../cloud/sync.js';
import { openExpenseModal } from './expense-form.js';
import { openHoldingModal, openStockModal } from './holdings.js';
import { _perfData, getPerf, perfErrorText } from './performance.js';
import { _snapshots, openSnapshotModal, renderSnapshotStrip, renderSnapshots } from './snapshots.js';
import { monthBack } from '../server/dates.js';
import { onAction } from '../ui/actions.js';
import { GROWTH_PARTS, THEME, chartLine, drawLines, wanTick, weekdayIndexes } from '../ui/charts.js';
import { api, changeHtml, changePlainText, changePct, esc, fmtNum, fmtPL, fmtPLCur, fmtPct, fmtTWD, fold, fullDate, localDateStr, painted, plClass, plSpan, rateText, recentDate, sharePct, shortDate, toast, todayStr } from '../ui/core.js';
import { GETTING_STARTED } from '../ui/getting-started.js';
import { CHECK_ICONS, _dashChecks, checkActionBtn, setDashChecks, checkItemsHtml, dataCheckWarnings, getDataCheck } from '../ui/datacheck.js';
import { saveSetting } from '../ui/forms.js';
import { goToTab, reloadPage } from '../ui/nav.js';

import { refreshQuotes, stockHTML, stockText, symCode, txCells } from '../ui/stocks.js';
import { onRowOpen } from '../ui.js';

// ============================================================
// Dashboard
// ============================================================

export let _overview = null; // /api/overview
let _nwYears = 3; // net worth chart window, 0 = all

/** Net worth parts in the hero's bar */
const COMP_PARTS = [
  { key: 'cash_twd', label: '台幣現金', color: THEME.accent },
  { key: 'cash_usd', label: '美金現金', color: THEME['lt-1'] },
  { key: 'tw', label: '台股', color: THEME.green },
  { key: 'us', label: '美股', color: THEME.yellow },
  { key: 'other', label: '其他資產', color: THEME['lt-5'] },
];

// ---- 資料狀態 ----
// 台股 / 美股報價, USD/TWD 匯率 each on its own, one quiet line at the bottom of the 淨資產 card: ✓ fine, ⚠ needs a
// look (never color alone). Only a failed load goes to the top of the page (it keeps the last good numbers and says
// so). 雲端同步 is the header's sync pill, not repeated here.

const DS_MARKET = { TW: '台股', US: '美股' };
let _dsLoadError = '';

/** 'HH:MM' today, else 'M/D HH:MM' (local time). */
function dsTime(t) {
  const d = t instanceof Date ? t : new Date(String(t).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return todayStr() === localDateStr(d) ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** One item: kind 'ok' | 'warn'; the icon says it too. */
const dsItem = (kind, text, title = '', action = '') =>
  `<span class="ds-item ds-${kind}"${title ? ` title="${esc(title)}"` : ''}><span class="ds-icon" aria-hidden="true">${CHECK_ICONS[kind]}</span>${text}${action}</span>`;

function renderDataStatus() {
  const ov = _overview;
  const top = document.getElementById('data-status');
  const [text, title, label] = ov ? [`重新讀取失敗，顯示的是 ${dsTime(ov.loadedAt)} 的資料`, _dsLoadError, '重試'] : [`讀取失敗：${esc(_dsLoadError)}`, '', '重新讀取'];
  const err = _dsLoadError ? dsItem('warn', text, title, ` <button type="button" class="ds-action" data-action="reload-dashboard">${label}</button>`) : '';
  if (top.innerHTML !== err) top.innerHTML = err;
  top.hidden = !err;

  const items = [];
  if (ov) {
    // Markets fully priced share one ✓; any missing quote is one ⚠ naming the symbols
    const fresh = (ov.quote_status || []).filter(q => q.complete);
    const updating = ov.quotes_saved && !_dsLoadError ? '，更新中…' : '';
    if (fresh.length) items.push(dsItem('ok', `報價 ${fresh.map(q => `${DS_MARKET[q.market]} ${dsTime(q.oldest)}`).join(' · ')}${updating}`,
      fresh.map(q => `${DS_MARKET[q.market]}：${q.held} 檔都有報價（${q.source}）`).join('\n')));
    if (ov.missing_quotes?.length) items.push(dsItem('warn', esc(quoteWarningText(ov.missing_quotes)) + (fresh.length ? '' : updating), '持倉和淨資產的這部分是估計值'));
    if ((ov.quote_status || []).some(q => q.market === 'US') || ov.parts?.cash_usd > 0) {
      const { rate, updated_at: at, stale } = ov.fx;
      items.push(dsItem(stale ? 'warn' : 'ok', `匯率 ${fmtNum(rate, 2)}${at ? ` ${dsTime(at)}` : '（沒更新過）'}`,
        `美金換台幣${stale ? '：超過 3 天沒更新，美股、美金的台幣金額可能不準' : ''}`));
    }
  }
  const el = document.getElementById('data-status-items');
  const html = items.join('');
  if (el.innerHTML !== html) el.innerHTML = html; // unchanged: keep the DOM
  document.getElementById('ds-refresh').hidden = !ov?.quote_status?.length;
}

/** 總覽: the numbers come from /api/overview (js/server/overview.js); this renders them. */
export async function loadDashboard() {
  if (!_overview) { // just opened: at the last quotes seen, while the new ones are on their way
    const saved = await api('/api/overview?quotes=saved').catch(() => null);
    if (saved && !_overview) await showDashboard(saved);
  }
  let ov;
  try {
    ov = await api('/api/overview');
  } catch (err) {
    _dsLoadError = err.message; // the numbers already on screen (if any) stay: the top line says they didn't reload
    renderDataStatus();
    toast('載入總覽資料失敗: ' + err.message, 'error');
    if (_overview?.quotes_saved) renderDashSlow();
    return undefined;
  }
  return showDashboard(ov);
}

async function showDashboard(ov) {
  const [assets, transactions] = await Promise.all([api('/api/assets').catch(() => []), api('/api/transactions?limit=5').catch(() => [])]);
  // loadedAt: the top line says how old the numbers are if a reload fails
  _overview = { ...ov, loadedAt: ov.loadedAt || (ov.quotes_saved ? ov.quote_fetched_at : new Date()) };
  _dsLoadError = '';
  renderDataStatus();
  try {
    renderHero(ov);
    if (!document.getElementById('dash-living')) renderMonth(ov.month, ov.spending); // new quotes or rate arrived: what is being typed stays
    renderGrowthYears(ov.years);
    renderSnapshots(assets);
    renderSnapshotStrip(ov.snapshot_months, ov.snapshot_streak);
    renderRecentTx(transactions);
    renderAlerts([...ov.alerts, ..._dashChecks]);
    renderGettingStarted(ov.getting_started);
    painted().then(ov.quotes_saved ? renderNetWorthChart : renderDashSlow); // 績效 waits for the new quotes, not worked out twice
    return _overview;
  } catch (err) {
    toast('顯示總覽資料失敗: ' + err.message, 'error'); // read fine, a part didn't draw
    return undefined;
  }
}

/** 總覽 again from what is already loaded (privacy mode switched, 每月生活費 cancelled). */
export function redrawDashboard() {
  document.getElementById('dash-living')?.remove();
  return showDashboard(_overview);
}

/** The parts of 總覽 worked out from the price history: after the numbers are on screen. */
function renderDashSlow() {
  renderDashPerf();
  // Daily once the performance series arrives; from the snapshots when that takes long or fails
  getPerf().catch(() => {}).then(renderNetWorthChart);
  setTimeout(() => { if (!_perfData) renderNetWorthChart(); }, 300);
  // Data check warnings join the alerts (a stale snapshot shows on the 每月快照 card instead)
  getDataCheck().then(d => {
    setDashChecks(dataCheckWarnings(d).filter(c => c.action !== 'assets').map(c => ({ ...c, text: c.title })));
    renderAlerts([..._overview.alerts, ..._dashChecks]);
  }).catch(() => { setDashChecks([]); });
}

/** Under 淨資產: the most important alert shows, the others fold under「還有 N 項提醒」. */
function renderAlerts(alerts) {
  const el = document.getElementById('dash-alerts');
  el.hidden = !alerts.length;
  const one = a => `<div class="dash-alert dash-alert-${a.level}">
      <span class="dash-alert-icon" aria-hidden="true">${CHECK_ICONS[a.level]}</span>
      <span class="dash-alert-text">${a.symbol ? `${stockHTML(a.symbol)} ` : ''}${esc(a.text)}</span>
      ${checkActionBtn(a)}
      ${checkItemsHtml(a, true)}
    </div>`;
  const [first, ...rest] = alerts;
  const open = [...el.querySelectorAll('details')].map(d => d.open); // drawn again under the reader: what they opened stays open
  el.innerHTML = !first ? '' : one(first) + fold(`還有 ${rest.length} 項提醒`, rest.map(one).join(''));
  el.querySelectorAll('details').forEach((d, i) => { d.open = !!open[i]; });
}

// ---- 開始使用 (總覽): the first three things to record, each one tap away ----
const GS_HIDDEN_KEY = 'fw.gettingStartedHidden';
const GS_ACTIONS = {
  expense: { hint: '吃飯、交通、薪水都可以，之後每天記一下', label: '記一筆', run: () => { goToTab('expenses'); openExpenseModal(); } },
  stock: { hint: '輸入目前的股數和均價就好，不用補過去每筆交易', label: '匯入持倉', run: () => { goToTab('stocks', 'holdings'); openHoldingModal(); } },
  snapshot: { hint: '填銀行和券商的現金，股票市值會自己算，之後每月記一次看淨資產走勢', label: '記快照', run: () => openSnapshotModal() },
};
const GS_STEPS = GETTING_STARTED.map(s => ({ ...s, ...GS_ACTIONS[s.key] }));
const gsHidden = () => { try { return localStorage.getItem(GS_HIDDEN_KEY) === '1'; } catch { return false; } };

/** done: overview.getting_started ({ expense, stock, snapshot } booleans, worked out on the server). */
function renderGettingStarted(done) {
  const card = document.getElementById('getting-started');
  const n = GS_STEPS.filter(s => done?.[s.key]).length;
  card.hidden = !done || n === GS_STEPS.length || gsHidden();
  if (card.hidden) return;
  document.getElementById('gs-progress').textContent = `${n}／${GS_STEPS.length} 完成`;
  // the data check's rows (check-item): what's done folded into one ✓ line (the card stays short on a phone), then each numbered step left
  const finished = GS_STEPS.filter(s => done[s.key]);
  document.getElementById('gs-steps').innerHTML = (finished.length ? `<li class="check-item check-ok">
      <div class="check-title"><span class="check-icon">✓</span><span>已完成：${finished.map(s => s.text).join('、')}</span></div>
    </li>` : '') + GS_STEPS.map((s, i) => done[s.key] ? '' : `<li class="check-item">
      <div class="check-title"><span class="check-icon">${i + 1}.</span><span>${s.text}</span>
        <button type="button" class="btn btn-primary btn-sm" data-action="gs-step" data-step="${i}">${s.label}</button></div>
      <div class="check-detail">${s.hint}</div>
    </li>`).join('');
  document.getElementById('gs-storage').innerHTML = auth.getEmail() ? '紀錄會同步到你 Google 雲端硬碟裡的試算表。'
    : '紀錄先存在這台裝置；想換裝置也看得到，到 <a href="#settings" data-action="go-tab" data-go="settings">設定 › 帳號與同步</a> 用 Google 登入。';
}

function hideGettingStarted() {
  try { localStorage.setItem(GS_HIDDEN_KEY, '1'); } catch { /* storage blocked: hidden for this visit only */ }
  document.getElementById('getting-started').hidden = true;
  toast('已隱藏「開始使用」', 'info');
}

/** 總覽: which holdings are priced without a live quote, so a big drop isn't taken at face value. */
function quoteWarningText(missing) {
  if (!missing?.length) return '';
  const names = missing.slice(0, 3).map(m => stockText(m.symbol)).join('、') + (missing.length > 3 ? ` 等 ${missing.length} 檔` : '');
  const all = (...bases) => missing.every(m => bases.includes(m.basis));
  const basis = all('quote') ? '上次的報價' : all('close') ? '上次收盤價' : all('cost') ? '買進成本' : all('quote', 'close') ? '上次的價格' : '上次的價格或成本';
  return `${names} 沒抓到即時報價，暫時用${basis}估算`;
}

/** Net worth, today's and this year's change, where the year's came from, what it is made of. */
function renderHero(ov) {
  const $ = id => document.getElementById(id);
  const year = ov.years.find(y => y.current);
  $('dash-trend').hidden = $('dash-comp-bar').hidden = ov.net_worth == null; // nothing to draw before the first snapshot
  const d = ov.day;
  const markets = d ? [ov.parts.tw > 0 && `台股 ${fmtPL(d.tw)}`, ov.parts.us > 0 && `美股 ${fmtPL(d.us)}`].filter(Boolean) : [];
  const move = (label, value, tip) => `<div title="${esc(tip)}"><span>${label}</span><strong>${value}</strong></div>`;
  const dayMove = d && move('今日', changeHtml(d.prev_value + d.pl, d.prev_value) || plSpan(d.pl, fmtPL),
    `股票最近一個交易日的漲跌，不含匯率${markets.length > 1 ? `：${markets.join('、')}` : ''}`);
  if (ov.net_worth == null) {
    ['dash-moves', 'dash-year-parts', 'dash-comp-bar', 'dash-comp-legend'].forEach(id => { $(id).innerHTML = ''; });
    $('dash-net-date').title = '';
    if (ov.stocks_only == null) {
      $('dash-net-worth').textContent = '--';
      $('dash-net-date').textContent = '尚無快照，請新增';
      return;
    }
    // Stocks but no snapshot yet: their value, said to be without cash
    $('dash-net-worth').textContent = fmtTWD(ov.stocks_only);
    $('dash-moves').innerHTML = dayMove || '';
    $('dash-net-date').innerHTML = '目前只有股票市值，還沒加現金 · <button type="button" class="inline-edit" data-action="new-snapshot">記快照加上現金</button>';
    return;
  }
  $('dash-net-worth').textContent = fmtTWD(ov.net_worth);
  $('dash-moves').innerHTML = [
    dayMove,
    year && year.start > 0 && move('今年', changeHtml(year.start + year.change, year.start),
      `今年 1/1（或之前最後一筆快照）到現在，淨資產多了多少：\n${growthLegend()}`),
  ].filter(Boolean).join('');
  $('dash-year-parts').innerHTML = year ? `今年的變化：${growthPartsText(year)}` : '';

  const parts = COMP_PARTS.map(p => ({ ...p, v: Math.max(0, ov.parts[p.key]) })).filter(p => p.v > 0);
  const total = parts.reduce((sum, p) => sum + p.v, 0);
  $('dash-comp-bar').innerHTML = segmentsHtml(parts);
  $('dash-comp-legend').innerHTML = parts.map(p =>
    `<span class="legend-item"><span class="legend-dot" style="background:${p.color}"></span>${p.label} ${sharePct(p.v / total * 100)}</span>`).join('');

  const c = ov.cash;
  const counted = [c.trades && `${c.trades} 筆交易`, c.dividends && `${c.dividends} 筆股利`].filter(Boolean);
  const sub = $('dash-net-date');
  // This month not recorded yet: said where the older cash is used
  const due = ov.snapshot_months.at(-1)?.snapshot ? '' : ' · <button type="button" class="inline-edit" data-action="new-snapshot">更新現金</button>';
  sub.innerHTML = `現金：${recentDate(c.date)} 快照${counted.length ? `＋之後 ${counted.join('、')}` : ''}${due}`;
  sub.title = counted.length ? `現金調整：台幣 ${fmtPL(c.moved_twd)}、美金 ${fmtPLCur(c.moved_usd, 'USD')}` : '';
}

/** "每月 NT$ 44,333，依收支估算" — where the monthly spending figure came from. */
const monthlyExpenseNote = (f) => `每月 ${fmtTWD(f.monthly_expense)}${f.source === 'records' ? '，依收支紀錄估算' : ''}`;

/** 總覽: change 每月生活費 right where 現金可撐幾個月 uses it (empty = from the records). */
export function editLivingCost() {
  const foot = document.getElementById('dash-runway');
  const f = _overview.spending;
  const est = f.recorded_monthly_expense;
  foot.innerHTML = `<label class="runway-edit">每月生活費 NT$
      <input type="number" id="dash-living" class="input-sm" min="0" step="1000" value="${f.source === 'setting' ? f.monthly_expense : ''}" placeholder="${est ? `留空＝依收支估 ${Math.round(est)}` : '例如 50000'}">
    </label>
    <button type="button" class="btn btn-primary btn-sm" data-action="save-living-cost">儲存</button>
    <button type="button" class="btn btn-outline btn-sm" data-action="cancel-living-cost">取消</button>`;
  const input = document.getElementById('dash-living');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveLivingCost(); });
  input.focus();
}

async function saveLivingCost() {
  if (!await saveSetting('monthly_expense', document.getElementById('dash-living').value.trim())) return; // said why; what was typed stays
  document.getElementById('dash-living')?.remove();
  reloadPage();
}

/** This month (whole month, planned entries included): spending, income, top categories, cash runway. Hidden when 收支 isn't in use. */
function renderMonth(m, f) {
  // Not using 收支 (nothing this month or last): the card would only say "no records"
  document.getElementById('dash-month').hidden = !m.in_use;
  if (!m.in_use) return;
  document.getElementById('dash-month-range').textContent = `${shortDate(m.from)}–${shortDate(m.to)}`;
  const cashLine = f.cash_months != null
    ? `<p class="month-foot" id="dash-runway">現金可撐 <strong>${Math.max(0, f.cash_months).toFixed(1)}</strong> 個月生活費（${monthlyExpenseNote(f)}）<button type="button" class="inline-edit" data-action="edit-living-cost">修改</button></p>`
    : '';
  const body = document.getElementById('dash-month-body');
  if (!m.count) {
    body.innerHTML = '<p class="form-hint">這個月還沒有收支紀錄。</p>' + cashLine;
    return;
  }
  const { vs_prev_pct: vs, planned, net } = m;
  const pace = vs == null ? '上月同期沒有紀錄' : `到今天比上月同期 <span class="${plClass(-vs)}">${changePct(vs)}</span>`;
  const plannedLine = planned > 0 ? `<br>含 ${shortDate(m.today)} 之後預計 ${fmtTWD(planned)}` : '';
  const max = m.top.length ? m.top[0].amount : 0;
  body.innerHTML = `
    <div class="month-grid">
      <div><span>支出</span><strong>${fmtTWD(m.expense)}</strong>
        <small title="到今天為止 ${fmtTWD(m.expense_to_date)}，對比上月同期 ${m.prev_from}～${m.prev_to}">${pace}${plannedLine}</small></div>
      <div><span>收入</span><strong>${fmtTWD(m.income)}</strong>
        <small>結餘 <span class="${plClass(net)}">${fmtPL(net)}</span>${m.saving_rate == null ? '' : ` · 儲蓄率 ${rateText(m.saving_rate)}`}</small></div>
    </div>
    ${m.top.length ? `<div class="month-top">${m.top.map(t => `<div class="month-cat">
      <span class="cat-name">${esc(t.category)}</span>
      <span class="source-bar cat-track"><span style="width:${t.amount / max * 100}%"></span></span>
      <span class="cat-amt">${fmtTWD(t.amount)}</span></div>`).join('')}</div>` : ''}
    ${cashLine}`;
}

function renderGrowthYears(years) {
  // the colors, each explained on hover / tap
  document.getElementById('nw-legend').innerHTML = growthPartList().map(p =>
    `<span class="legend-item" title="${esc(p.desc)}"><span class="legend-dot" style="background:${p.color || 'var(--up)'}"></span>${p.label} ⓘ</span>`).join('');
  document.getElementById('nw-years').innerHTML = years.length ? years.map(y => `<div class="nw-year">
      <div class="nw-year-head">
        <strong${y.partial ? ` title="從 ${y.from} 第一筆快照開始算"` : ''}>${y.year}${y.current ? '（至今）' : ''}${y.partial ? '*' : ''}</strong>
        <span>${y.start > 0 ? changeHtml(y.start + y.change, y.start) : fmtPL(y.change)}</span>
      </div>
      ${growthBarHtml(y)}
      <div class="nw-year-parts">${growthPartsText(y)}</div>
    </div>`).join('')
    : '<p class="form-hint">要有兩個時間點的快照（或一筆快照加上今天）才算得出成長。</p>';
}

/** 近期交易: the rows of 交易 (txCells), a tap opens the stock. Nothing traded yet: no card. */
function renderRecentTx(txList) {
  document.getElementById('dash-tx').hidden = !txList.length;
  document.getElementById('dash-tx-body').innerHTML = txList.map(t => {
    const c = txCells(t);
    return `<tr class="tx-row" data-symbol="${esc(t.symbol)}" tabindex="0" title="看這檔的細節">
      <td>${recentDate(t.date)}</td><td>${c.sym}</td><td>${c.qty}</td><td>${c.amount}</td><td>${c.pl}</td></tr>`;
  }).join('');
}

/** 淨資產走勢 card: show one view ('trend' | 'years'), with the controls tagged for it. */
function setNetWorthView(view) {
  document.querySelectorAll('#nw-views .chart-type-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('[data-nw-view]').forEach(el => { el.hidden = el.dataset.nwView !== view; });
}

export function initDashboard() {
  onRowOpen(document.getElementById('dash-tx-body'), openStockModal, 'symbol');
}

function setNetWorthPeriod(years) {
  _nwYears = years;
  document.querySelectorAll('#nw-periods .chart-type-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.years) === years));
  renderNetWorthChart();
}

/**
 * Next to the date above the net worth chart: the change since the last point a month or more before point `i`
 * ("比一個月前 +120,000（+1.25%）"). Daily or per-snapshot points alike; '' near the start of the line.
 */
function monthChangeText(points, i) {
  const [date, value] = points[i];
  // Same day last month, as text ("2026-02-31" still sorts right after the 28th)
  const target = `${monthBack(date, 1)[2]}${date.slice(7)}`;
  let j = i - 1;
  while (j >= 0 && points[j][0] > target) j--;
  const text = j >= 0 ? changePlainText(value, points[j][1]) : '';
  return text && `比一個月前 ${text}`;
}

/**
 * Net worth line: per weekday from the performance series (networth.js netWorthSeries), else per
 * snapshot. The last point is today's net worth from the hero.
 */
function renderNetWorthChart() {
  const s = _perfData && _perfData.series;
  let points = s && s.net_worth
    ? weekdayIndexes(s.dates, 0).filter(i => s.net_worth[i] != null).map(i => [s.dates[i], s.net_worth[i]])
    : [...new Map([..._snapshots].reverse().map(a => [a.date, a.net_worth]))]; // one point a day
  const today = _overview && _overview.today;
  if (today && _overview.net_worth != null) {
    while (points.length && points[points.length - 1][0] >= today) points.pop();
    points.push([today, _overview.net_worth]);
  }
  if (_nwYears && today) {
    const from = `${Number(today.slice(0, 4)) - _nwYears}${today.slice(4)}`;
    points = points.filter(p => p[0] >= from);
  }

  drawLines('chart-asset-trend', points.length < 2 ? null : {
    dates: points.map(p => p[0]),
    lines: [chartLine('淨資產', points.map(p => p[1]), THEME.accent, { area: true })],
    tick: wanTick, tip: fmtTWD, sub: i => monthChangeText(points, i),
  });
}

/** 其他資產 only shows when counted and present */
const showOther = () => !!(_overview && _overview.parts.other > 0) || (_overview?.years || []).some(y => y.other);
const growthPartList = () => GROWTH_PARTS.filter(p => p.key !== 'other' || showOther());
/** A growthBetween result as colored parts. */
function growthParts(g) {
  return growthPartList().map(p => ({ ...p, v: g[p.key] || 0, color: p.color || (g.price < 0 ? 'var(--down)' : 'var(--up)') }));
}
/** The parts explained, as a plain-text tooltip. */
const growthLegend = () => growthPartList().map(p => `${p.label}：${p.desc}`).join('\n');

const growthPartsText = (g) => growthParts(g).map(p => `${p.label} <span class="${plClass(p.v)}">${fmtPL(p.v)}</span>`).join(' · ');

/** Proportional colored segments for a .source-bar, by |v| (so a loss still shows). */
function segmentsHtml(parts) {
  const total = parts.reduce((sum, p) => sum + Math.abs(p.v), 0);
  return total > 0
    ? parts.map(p => `<span style="width:${Math.abs(p.v) / total * 100}%;background:${p.color}" title="${p.label} ${fmtPL(p.v)}"></span>`).join('')
    : '';
}

/** Each part's share of the year's movement. */
const growthBarHtml = (g) => `<div class="source-bar" aria-hidden="true">${segmentsHtml(growthParts(g))}</div>`;

/** 總覽: 今年／1 年／全部 for all markets, each against the first benchmark (0050) over the same days. */
async function renderDashPerf() {
  const body = document.getElementById('perf-dash-body');
  const note = document.getElementById('perf-dash-note');
  note.hidden = true;
  let data;
  try {
    data = await getPerf();
  } catch (err) {
    body.innerHTML = `<p class="form-hint">${esc(perfErrorText(err))}</p>`;
    return;
  }
  const periods = (data.periods || []).filter(p => ['YTD', '1Y', 'ALL'].includes(p.key) && p.markets.ALL?.twr != null);
  document.getElementById('perf-dash').hidden = !periods.length; // no trades yet
  note.hidden = !data.has_imported;
  if (!periods.length) return;
  const bench = (data.benchmarks || [])[0];
  body.innerHTML = `<div class="table-wrap"><table class="scroll-grid num-table perf-mini">
      <thead><tr><th></th><th>報酬率</th><th>賺賠</th>${bench ? `<th title="${esc(bench.label)}，同一段時間">${esc(symCode(bench.symbol))} ⓘ</th>` : ''}</tr></thead>
      <tbody>${periods.map(p => {
    const r = p.markets.ALL;
    const annual = p.key === 'ALL' && r.annualized != null ? `<small>年化 ${fmtPct(r.annualized)}</small>` : '';
    const from = p.key === 'ALL' ? `<small>自 ${fullDate(data.inception)}</small>` : '';
    return `<tr><td>${p.label}${from}</td><td><strong>${plSpan(r.twr, fmtPct)}</strong>${annual}</td><td>${plSpan(r.pnl, fmtPL)}</td>${bench ? `<td>${plSpan(p.bench[bench.symbol], fmtPct)}</td>` : ''}</tr>`;
  }).join('')}</tbody></table></div>` +
    (data.missing?.length ? '<p class="form-hint chart-note">有些股票查不到歷史股價，用成交價估算，數字僅供參考。</p>' : '');
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'reload-dashboard': () => loadDashboard(),
  'refresh-dashboard-quotes': (el) => refreshQuotes(el, loadDashboard),
  'gs-step': (el) => GS_STEPS[Number(el.dataset.step)].run(),
  'hide-getting-started': () => hideGettingStarted(),
  'save-living-cost': () => saveLivingCost(),
  'cancel-living-cost': () => redrawDashboard(),
  'edit-living-cost': () => editLivingCost(),
  'net-worth-view': (el) => setNetWorthView(el.dataset.view),
  'net-worth-period': (el) => setNetWorthPeriod(Number(el.dataset.years)),
});
