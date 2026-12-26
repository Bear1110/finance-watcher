// 總覽與資產快照。

// ============================================================
// Dashboard
// ============================================================

let _cachedAssets = [];
let _overview = null; // /api/overview; its carried-forward cash also prefills a new snapshot
let _netWorthChart = null;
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
  `<span class="ds-item ds-${kind}"${title ? ` title="${escapeAttr(title)}"` : ''}><span class="ds-icon" aria-hidden="true">${CHECK_ICONS[kind]}</span>${text}${action}</span>`;

function renderDataStatus() {
  const ov = _overview;
  const top = document.getElementById('data-status');
  const [text, title, label] = ov ? [`重新讀取失敗，顯示的是 ${dsTime(ov.loadedAt)} 的資料`, _dsLoadError, '重試'] : [`讀取失敗：${escapeHtml(_dsLoadError)}`, '', '重新讀取'];
  const err = _dsLoadError ? dsItem('warn', text, title, ` <button type="button" class="ds-action" onclick="loadDashboard()">${label}</button>`) : '';
  if (top.innerHTML !== err) top.innerHTML = err;
  top.hidden = !err;

  const items = [];
  if (ov) {
    // Markets fully priced share one ✓; any missing quote is one ⚠ naming the symbols
    const fresh = (ov.quote_status || []).filter(q => q.complete);
    if (fresh.length) items.push(dsItem('ok', `報價 ${fresh.map(q => `${DS_MARKET[q.market]} ${dsTime(q.oldest)}`).join(' · ')}`,
      fresh.map(q => `${DS_MARKET[q.market]}：${q.held} 檔都有報價（${q.source}）`).join('\n')));
    if (ov.missing_quotes?.length) items.push(dsItem('warn', escapeHtml(quoteWarningText(ov.missing_quotes)), '持倉和淨資產的這部分是估計值'));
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
async function loadDashboard() {
  let ov, assets, transactions;
  try {
    [ov, assets, transactions] = await Promise.all([
      api('/api/overview'),
      api('/api/assets').catch(() => []),
      api('/api/transactions?limit=5').catch(() => []),
    ]);
  } catch (err) {
    _dsLoadError = err.message; // the numbers already on screen (if any) stay: the top line says they didn't reload
    renderDataStatus();
    showToast('載入總覽資料失敗: ' + err.message, 'error');
    return undefined;
  }
  _overview = { ...ov, loadedAt: new Date() }; // loadedAt: the top line says how old the numbers are if a reload fails
  _dsLoadError = '';
  renderDataStatus();
  try {
    _cachedAssets = assets;
    renderHero(ov);
    renderMonth(ov.month, ov.spending);
    renderGrowthYears(ov.years);
    renderSnapshots(assets);
    renderSnapshotStrip(ov.snapshot_months, ov.snapshot_streak);
    renderRecentTx(transactions);
    // The data check is slower (price history): its warnings join once it is done
    renderAlerts(ov.alerts);
    renderGettingStarted(ov.getting_started);
    // (a stale snapshot shows on the 資產快照 strip instead)
    getDataCheck().then(d => renderAlerts([...ov.alerts, ...dataCheckWarnings(d).filter(c => c.action !== 'assets').map(c => ({ ...c, text: c.title }))])).catch(() => {});
    renderNetWorthChart(); // snapshots now; daily once the performance series arrives
    renderDashPerf();
    getPerf().then(renderNetWorthChart).catch(() => {});
    return _overview;
  } catch (err) {
    showToast('顯示總覽資料失敗: ' + err.message, 'error'); // read fine, a part didn't draw
    return undefined;
  }
}

/** The most important alert shows; the others fold under「還有 N 項提醒」so 淨資產 stays near the top. */
function renderAlerts(alerts) {
  const el = document.getElementById('dash-alerts');
  el.hidden = !alerts.length;
  const one = a => {
    const action = CHECK_ACTIONS[a.action];
    return `<div class="dash-alert dash-alert-${a.level}">
      <span class="dash-alert-icon" aria-hidden="true">${CHECK_ICONS[a.level]}</span>
      <span class="dash-alert-text">${escapeHtml(a.text)}</span>
      ${action ? `<button type="button" class="btn btn-outline btn-sm" onclick="CHECK_ACTIONS['${a.action}'][1]()">${action[0]}</button>` : ''}
      ${checkItemsHtml(a, true)}
    </div>`;
  };
  const [first, ...rest] = alerts;
  el.innerHTML = !first ? '' : one(first) + (rest.length
    ? `<details class="dash-alerts-more"><summary>還有 ${rest.length} 項提醒</summary>${rest.map(one).join('')}</details>` : '');
}

// ---- 開始使用 (總覽): the first three things to record, each one tap away ----
const GS_HIDDEN_KEY = 'fw.gettingStartedHidden';
const GS_STEPS = [
  { key: 'expense', text: '記第一筆收支', hint: '吃飯、交通、薪水都可以，之後每天記一下', label: '記一筆', run: () => { goToTab('expenses'); openExpenseModal(); } },
  { key: 'stock', text: '記你的持股', hint: '輸入目前的股數和均價就好，不用補過去每筆交易', label: '匯入持倉', run: () => { goToTab('stocks', 'holdings'); openHoldingModal(); } },
  { key: 'snapshot', text: '記這個月的資產快照', hint: '填銀行和券商的現金，股票市值會自己算，之後每月記一次看淨資產走勢', label: '記快照', run: openSnapshotModal },
];
const gsHidden = () => { try { return localStorage.getItem(GS_HIDDEN_KEY) === '1'; } catch { return false; } };

/** done: overview.getting_started ({ expense, stock, snapshot } booleans, worked out on the server). */
function renderGettingStarted(done) {
  const card = document.getElementById('getting-started');
  const n = GS_STEPS.filter(s => done?.[s.key]).length;
  card.hidden = !done || n === GS_STEPS.length || gsHidden();
  if (card.hidden) return;
  document.getElementById('gs-progress').textContent = `${n}／${GS_STEPS.length} 完成`;
  // the data check's rows (check-item): a numbered step, or ✓ once it's done
  document.getElementById('gs-steps').innerHTML = GS_STEPS.map((s, i) => `<li class="check-item${done[s.key] ? ' check-ok' : ''}">
      <div class="check-title"><span class="check-icon">${done[s.key] ? '✓' : `${i + 1}.`}</span><span>${s.text}</span>
        ${done[s.key] ? '' : `<button type="button" class="btn btn-primary btn-sm" onclick="GS_STEPS[${i}].run()">${s.label}</button>`}</div>
      <div class="check-detail">${done[s.key] ? '已完成' : s.hint}</div>
    </li>`).join('');
  document.getElementById('gs-storage').innerHTML = window.fwCloud?.()?.email ? '紀錄會同步到你 Google 雲端硬碟裡的試算表。'
    : '紀錄先存在這台裝置；想換裝置也看得到，到 <a href="#settings" onclick="goToTab(\'settings\');return false">設定 › 帳號與同步</a> 用 Google 登入。';
}

function hideGettingStarted() {
  try { localStorage.setItem(GS_HIDDEN_KEY, '1'); } catch { /* storage blocked: hidden for this visit only */ }
  document.getElementById('getting-started').hidden = true;
  showToast('已隱藏「開始使用」', 'info');
}

/** 總覽: which holdings are priced without a live quote, so a big drop isn't taken at face value. */
function quoteWarningText(missing) {
  if (!missing?.length) return '';
  const names = missing.slice(0, 3).map(m => stockText(m.symbol)).join('、') + (missing.length > 3 ? ` 等 ${missing.length} 檔` : '');
  const basis = missing.every(m => m.basis === 'close') ? '上次收盤價' : missing.every(m => m.basis === 'cost') ? '買進成本' : '上次收盤價或成本';
  return `${names} 沒抓到即時報價，暫時用${basis}估算`;
}

/** Net worth, this year's change by source, what it is made of, today's move. */
function renderHero(ov) {
  const $ = id => document.getElementById(id);
  const year = ov.years.find(y => y.current);
  if (ov.net_worth == null) {
    $('dash-net-worth').textContent = '--';
    ['dash-year', 'dash-year-parts', 'dash-comp-bar', 'dash-comp-legend'].forEach(id => { $(id).innerHTML = ''; });
    $('dash-net-date').textContent = '尚無快照，請新增';
    return;
  }
  $('dash-net-worth').textContent = fmtTWD(ov.net_worth);
  $('dash-year').innerHTML = year && year.start > 0 ? `今年 ${changeHtml(year.start + year.change, year.start)}` : '';
  $('dash-year').title = `今年 1/1（或之前最後一筆快照）到現在，淨資產多了多少：\n${growthLegend()}`;
  $('dash-year-parts').innerHTML = year ? growthPartsText(year) : '';

  const parts = COMP_PARTS.map(p => ({ ...p, v: Math.max(0, ov.parts[p.key]) })).filter(p => p.v > 0);
  const total = parts.reduce((sum, p) => sum + p.v, 0);
  $('dash-comp-bar').innerHTML = segmentsHtml(parts);
  $('dash-comp-legend').innerHTML = parts.map(p =>
    `<span class="legend-item"><span class="legend-dot" style="background:${p.color}"></span>${p.label} ${sharePct(p.v / total * 100)}</span>`).join('');

  const c = ov.cash;
  const counted = [c.trades && `${c.trades} 筆交易`, c.dividends && `${c.dividends} 筆股利`].filter(Boolean);
  const d = ov.day;
  const sub = $('dash-net-date');
  sub.innerHTML = [
    d ? `今日 <span class="${plClass(d.pl)}">${fmtPL(d.pl)}${d.prev_value > 0 ? ` (${fmtPct(d.pl / d.prev_value * 100)})` : ''}</span>` : '',
    `現金：${c.date} 快照${counted.length ? `＋之後 ${counted.join('、')}` : ''}`,
  ].filter(Boolean).join(' · ');
  const dayParts = [ov.parts.tw > 0 && `台股 ${fmtPL(d && d.tw)}`, ov.parts.us > 0 && `美股 ${fmtPL(d && d.us)}`].filter(Boolean);
  sub.title = (d && dayParts.length > 1 ? `今日：${dayParts.join('、')}（最近一個交易日，不含匯率）\n` : '') +
    (counted.length ? `現金調整：台幣 ${fmtPL(c.moved_twd)}、美金 ${fmtPLCur(c.moved_usd, 'USD')}` : '');
}

/** "每月 NT$ 44,333，依收支估算" — where the monthly spending figure came from. */
const monthlyExpenseNote = (f) => `每月 ${fmtTWD(f.monthly_expense)}${f.source === 'records' ? '，依收支紀錄估算' : ''}`;

/** 總覽: change 每月生活費 right where 現金可撐幾個月 uses it (empty = from the records). */
function editLivingCost() {
  const foot = document.getElementById('dash-runway');
  const f = _overview.spending;
  const est = f.recorded_monthly_expense;
  foot.innerHTML = `<label class="runway-edit">每月生活費 NT$
      <input type="number" id="dash-living" class="input-sm" min="0" step="1000" value="${f.source === 'setting' ? f.monthly_expense : ''}" placeholder="${est ? `留空＝依收支估 ${Math.round(est)}` : '例如 50000'}">
    </label>
    <button type="button" class="btn btn-primary btn-sm" onclick="saveLivingCost()">儲存</button>
    <button type="button" class="btn btn-outline btn-sm" onclick="loadDashboard()">取消</button>`;
  const input = document.getElementById('dash-living');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveLivingCost(); });
  input.focus();
}

async function saveLivingCost() {
  await saveSetting('monthly_expense', document.getElementById('dash-living').value.trim());
  loadDashboard();
}

/** This month (whole month, planned entries included): spending, income, top categories, cash runway. Hidden when 收支 isn't in use. */
function renderMonth(m, f) {
  // Not using 收支 (nothing this month or last): the card would only say "no records"
  document.getElementById('dash-month').hidden = !m.in_use;
  if (!m.in_use) return;
  document.getElementById('dash-month-range').textContent = `${shortDate(m.from)}–${shortDate(m.to)}`;
  const cashLine = f.cash_months != null
    ? `<p class="month-foot" id="dash-runway">現金可撐 <strong>${Math.max(0, f.cash_months).toFixed(1)}</strong> 個月生活費（${monthlyExpenseNote(f)}）<button type="button" class="inline-edit" onclick="editLivingCost()">修改</button></p>`
    : '';
  const body = document.getElementById('dash-month-body');
  if (!m.count) {
    body.innerHTML = '<p class="form-hint">這個月還沒有收支紀錄。</p>' + cashLine;
    return;
  }
  // Pace: spending so far against the same days of last month
  const vs = m.prev_expense > 0 ? (m.expense_to_date - m.prev_expense) / m.prev_expense * 100 : null;
  const planned = m.expense - m.expense_to_date;
  const pace = vs == null ? '上月同期沒有紀錄' : `到今天比上月同期 <span class="${plClass(-vs)}">${fmtPct(vs)}</span>`;
  const plannedLine = planned > 0 ? `<br>含 ${shortDate(m.today)} 之後預計 ${fmtTWD(planned)}` : '';
  const net = m.income - m.expense;
  const max = m.top.length ? m.top[0].amount : 0;
  body.innerHTML = `
    <div class="month-grid">
      <div><span>支出</span><strong>${fmtTWD(m.expense)}</strong>
        <small title="到今天為止 ${fmtTWD(m.expense_to_date)}，對比上月同期 ${m.prev_from}～${m.prev_to}">${pace}${plannedLine}</small></div>
      <div><span>收入</span><strong>${fmtTWD(m.income)}</strong>
        <small>結餘 <span class="${plClass(net)}">${fmtPL(net)}</span>${m.income > 0 ? ` · 儲蓄率 ${(net / m.income * 100).toFixed(0)}%` : ''}</small></div>
    </div>
    ${m.top.length ? `<div class="month-top">${m.top.map(t => `<div class="month-cat">
      <span class="cat-name">${escapeHtml(t.category)}</span>
      <span class="source-bar cat-track"><span style="width:${t.amount / max * 100}%"></span></span>
      <span class="cat-amt">${fmtTWD(t.amount)}</span></div>`).join('')}</div>` : ''}
    ${cashLine}`;
}

function renderGrowthYears(years) {
  // the colors, each explained on hover / tap
  document.getElementById('nw-legend').innerHTML = growthPartList().map(p =>
    `<span class="legend-item" title="${escapeAttr(p.desc)}"><span class="legend-dot" style="background:${p.color || 'var(--up)'}"></span>${p.label} ⓘ</span>`).join('');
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

function renderRecentTx(txList) {
  const body = document.getElementById('dash-tx-body');
  body.innerHTML = txList.length ? txList.slice(0, 5).map(t => `
    <tr>
      <td>${t.date || '--'}</td>
      <td>${symLinkHTML(t.symbol)}</td>
      <td>${txTagHTML(t)}</td>
      <td>${fmt(t.shares)} 股${t.bonus ? '' : ` × ${fmtNum(t.price, 2)}`}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="empty-state">尚無交易紀錄</td></tr>';
}

/** 淨資產走勢 card: show one view ('trend' | 'years' | 'history'), with the controls tagged for it. */
function setNetWorthView(view) {
  document.querySelectorAll('#nw-views .chart-type-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('[data-nw-view]').forEach(el => { el.hidden = el.dataset.nwView !== view; });
}

function setNetWorthPeriod(years) {
  _nwYears = years;
  document.querySelectorAll('#nw-periods .chart-type-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.years) === years));
  renderNetWorthChart();
}

/**
 * Net worth tooltip's second line: the change since the last point a month or more before point `i`
 * ("比一個月前 +120,000（+1.25%）"). Daily or per-snapshot points alike; '' near the start of the line.
 */
function monthChangeText(points, i) {
  const [date, value] = points[i];
  const [y, m] = date.split('-').map(Number);
  // Same day last month, as text ("2026-02-31" still sorts right after the 28th)
  const target = `${m > 1 ? y : y - 1}-${String(m > 1 ? m - 1 : 12).padStart(2, '0')}${date.slice(7)}`;
  let j = i - 1;
  while (j >= 0 && points[j][0] > target) j--;
  const text = j >= 0 ? changePlainText(value, points[j][1]) : '';
  return text && `比一個月前 ${text}`;
}

/**
 * Net worth line: per weekday from the performance series (assets.js netWorthSeries), else per
 * snapshot. The last point is today's net worth from the hero.
 */
function renderNetWorthChart() {
  const s = _perfData && _perfData.series;
  let points = s && s.net_worth
    ? weekdayIndexes(s.dates, 0).filter(i => s.net_worth[i] != null).map(i => [s.dates[i], s.net_worth[i]])
    : [..._cachedAssets].reverse().map(a => [a.date, a.net_worth]);
  const today = _overview && _overview.today;
  if (today && _overview.net_worth != null) {
    if (points.length && points[points.length - 1][0] === today) points.pop();
    points.push([today, _overview.net_worth]);
  }
  if (_nwYears && today) {
    const from = `${Number(today.slice(0, 4)) - _nwYears}${today.slice(4)}`;
    points = points.filter(p => p[0] >= from);
  }

  if (_netWorthChart) _netWorthChart.destroy();
  _netWorthChart = null;
  if (points.length < 2) return;
  _netWorthChart = new Chart(document.getElementById('chart-asset-trend'), {
    type: 'line',
    data: {
      labels: points.map(p => p[0]),
      datasets: [{
        label: '淨資產', data: points.map(p => p[1]), borderColor: THEME.accent, backgroundColor: THEME.accent + '14',
        fill: true, borderWidth: 2, pointRadius: s ? 0 : 3, pointHitRadius: 8, tension: 0,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        label: c => `淨資產: ${fmtTWD(c.parsed.y)}`,
        afterLabel: c => monthChangeText(points, c.dataIndex),
      } } },
      scales: {
        x: { ticks: { ...CHART_AXIS.ticks, maxTicksLimit: 6, maxRotation: 0, callback(v) { return this.getLabelForValue(v).slice(0, 7); } }, grid: { display: false } },
        y: { ticks: { ...CHART_AXIS.ticks, callback: v => fmt(v) }, grid: CHART_AXIS.grid },
      },
    },
  });
}

/** A growthBetween result (js/server/overview.js) as colored parts: 股價 / 股利 / (其他資產) / 存入與其他. */
const GROWTH_PARTS = [
  { key: 'price', label: '股價漲跌', desc: '手上股票漲跌賺賠的錢（拿現金買股票不算賺）' },
  { key: 'dividends', label: '股利', desc: '領到的現金股利', color: 'var(--yellow)' },
  { key: 'other', label: '其他資產', desc: '你在設定填的房子、車子等的價值變化', color: THEME['lt-5'] },
  { key: 'savings', label: '存入與其他', desc: '不是投資賺來的增加：存下的薪水、別人給的錢、美金現金的匯差等（替別人付出去的錢會讓它變少）', color: 'var(--accent)' },
];
/** 其他資產 only shows when counted and present */
const showOther = () => !!(_overview && _overview.parts.other > 0) || (_overview?.years || []).some(y => y.other);
const growthPartList = () => GROWTH_PARTS.filter(p => p.key !== 'other' || showOther());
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

/** Colored change from base to cur: "+12,345 (+1.23%)", or just the percent when compact. '' without a base. */
function changeHtml(cur, base, compact = false) {
  if (!(base > 0)) return '';
  return `<span class="${plClass(cur - base)}">${compact ? fmtPct((cur - base) / base * 100) : changePlainText(cur, base)}</span>`;
}

/** changeHtml as plain text ("+12,345 (+1.23%)"), for chart tooltips; '' without a base. */
function changePlainText(cur, base) {
  return base > 0 ? `${fmtPL(cur - base)} (${fmtPct((cur - base) / base * 100)})` : '';
}

/** One history row: date, total and change in the summary; tap for the rest. */
function snapshotRowHtml(a, prev) {
  return `<details class="snap-row">
    <summary>
      <span class="snap-date">${shortDate(a.date)}</span>
      <span class="snap-total">${fmtTWD(a.net_worth)}</span>
      <span class="snap-delta">${prev ? changeHtml(a.net_worth, prev.net_worth, true) : ''}</span>
    </summary>
    <div class="snap-detail">
      <dl>
        <div><dt>台幣現金</dt><dd>${fmtTWD(a.cash_twd)}</dd></div>
        <div><dt>美金現金</dt><dd>${fmtUSD(a.cash_usd)}</dd></div>
        <div><dt>台股市值</dt><dd>${fmtTWD(a.stock_tw_value)}</dd></div>
        <div><dt>美股市值</dt><dd>${fmtTWD(a.stock_us_value)}</dd></div>
        <div><dt>匯率</dt><dd>${fmtNum(a.usd_twd_rate, 2)}</dd></div>
        ${prev ? `<div><dt>較上一筆</dt><dd>${changeHtml(a.net_worth, prev.net_worth)}</dd></div>` : ''}
      </dl>
      ${a.note ? `<p class="snap-note">${escapeHtml(a.note)}</p>` : ''}
      <div class="snap-actions">
        ${rowBtn('edit', `editSnapshot(${a.id})`)}
        ${rowBtn('delete', `deleteSnapshot(${a.id})`)}
      </div>
    </div>
  </details>`;
}

/**
 * 每月快照 on the 淨資產走勢 card (overview.js snapshotMonths / snapshotStreak): a stamp card, one stamp
 * a month. A stamped month opens that snapshot; an empty one records that month (dated its last day).
 */
function renderSnapshotStrip(months, streak) {
  const cur = months.at(-1); // this month
  const done = cur?.snapshot;
  const month = cur && Number(cur.ym.slice(5));
  const meta = !cur ? '' : done ? `✓ 本月 ${shortDate(done.date)} 已記` : `${month} 月還沒記`;
  document.getElementById('snap-strip-meta').textContent = meta;
  const badge = document.getElementById('snap-streak');
  badge.hidden = !(streak >= 2);
  badge.textContent = `🔥 連續 ${streak} 個月`;
  const hint = document.getElementById('snap-strip-hint');
  hint.hidden = !!done; // done this month: just the stamps
  hint.textContent = cur
    ? '看一下銀行和券商的現金餘額填進來就好，股票市值 App 會自己算。'
    : '填一次銀行和券商裡的現金餘額，就算得出你的淨資產；之後每個月記一次，這裡會集滿一排章。';
  document.getElementById('snap-strip-btn').textContent = !cur ? '記第一筆快照' : done ? '+ 新增快照' : `記 ${month} 月快照`;
  document.getElementById('snap-months').innerHTML = months.map(({ ym, date, snapshot: s }, i) => {
    const m = Number(ym.slice(5));
    const label = m === 1 || i === 0 ? `${ym.slice(2, 4)}/${m}` : `${m}月`; // the year where it changes
    const [cls, onclick, title, glyph] = s
      ? ['done', `editSnapshot(${s.id})`, `${s.date} 的快照，點一下查看或修改`, '✓']
      : [i === months.length - 1 ? 'now' : '', `openSnapshotModal('${date}')`, `${m} 月沒有快照，點一下補記`, '+'];
    return `<button type="button" class="snap-month ${cls}" onclick="${onclick}" title="${title}"><span class="snap-dot">${glyph}</span>${label}</button>`;
  }).join('');
}

/** 快照紀錄 view: one year at a time (year buttons), newest first; rows expand. */
function renderSnapshots(assets) {
  fillYearFilter(document.getElementById('snap-year'), assets.map(a => a.date), null);
  renderSnapshotYear();
}

function renderSnapshotYear() {
  const assets = _cachedAssets;
  const list = document.getElementById('snapshot-history');
  const meta = document.getElementById('snap-year-meta');
  if (!assets.length) {
    list.innerHTML = '<div class="empty-state">還沒有快照，按右上角記第一筆</div>';
    meta.textContent = '';
    return;
  }
  const y = document.getElementById('snap-year').value;
  // assets are newest first: the previous snapshot of assets[i] is assets[i + 1]
  const rows = assets.map((a, i) => [a, assets[i + 1]]).filter(([a]) => a.date.startsWith(y));
  // the year's change lives on the 年度成長 tab (overview.js yearlyGrowth), not recomputed here
  meta.innerHTML = `${y} 年 ${rows.length} 筆 · ${y === todayStr().slice(0, 4) ? '最新' : '年末'} ${fmtTWD(rows[0][0].net_worth)}`;
  list.innerHTML = rows.map(([a, prev]) => snapshotRowHtml(a, prev)).join('');
}

// ============================================================
// Asset Snapshots CRUD
// ============================================================

let _snapshotMode = 'auto'; // 'auto' or 'manual'

function setSnapshotMode(mode) {
  _snapshotMode = mode;
  const toggles = document.querySelectorAll('.snapshot-mode-toggle .toggle-sm');
  toggles.forEach(b => b.classList.toggle('active', b.textContent.includes(mode === 'auto' ? '自動' : '手動')));
  const manualFields = document.getElementById('snapshot-manual-fields');
  const autoInfo = document.getElementById('snapshot-auto-info');
  if (mode === 'manual') {
    manualFields.style.display = 'block';
    autoInfo.textContent = '手動模式：所有欄位由你自行填入';
  } else {
    manualFields.style.display = 'none';
    autoInfo.textContent = '系統將自動擷取：那一天的股票市值、USD/TWD 匯率';
  }
}

/** New snapshot, dated today unless backfilling a month (date). */
function openSnapshotModal(date = todayStr()) {
  const form = document.getElementById('snapshot-form');
  form.reset();
  form.querySelector('[name="id"]').value = '';
  form.querySelector('[name="date"]').value = date;
  const carried = date === todayStr() && _overview?.cash; // today's cash estimate; a past month starts empty
  if (carried) { // the user corrects it to the real balance
    form.querySelector('[name="cash_twd"]').value = Math.max(0, Math.round(carried.twd));
    form.querySelector('[name="cash_usd"]').value = Math.max(0, Math.round(carried.usd * 100) / 100);
  }
  document.getElementById('snapshot-modal-title').textContent = '新增資產快照';
  setSnapshotMode('auto');
  document.getElementById('snapshot-cash-hint').hidden = !carried;
  openModal('modal-snapshot');
}

function editSnapshot(id) {
  const a = _cachedAssets.find(x => x.id === id);
  if (!a) return;
  const form = document.getElementById('snapshot-form');
  form.querySelector('[name="id"]').value = a.id;
  form.querySelector('[name="date"]').value = a.date;
  form.querySelector('[name="cash_twd"]').value = a.cash_twd || 0;
  form.querySelector('[name="cash_usd"]').value = a.cash_usd || 0;
  form.querySelector('[name="stock_tw_value"]').value = a.stock_tw_value || 0;
  form.querySelector('[name="stock_us_value"]').value = a.stock_us_value || 0;
  form.querySelector('[name="usd_twd_rate"]').value = a.usd_twd_rate || 0;
  form.querySelector('[name="total_asset_override"]').value = '';
  form.querySelector('[name="note"]').value = a.note || '';
  document.getElementById('snapshot-modal-title').textContent = '編輯資產快照';
  setSnapshotMode('manual'); // editing always shows all fields
  document.getElementById('snapshot-cash-hint').hidden = true;
  openModal('modal-snapshot');
}

async function submitSnapshot(e) {
  e.preventDefault();
  const form = e.target;
  const id = form.querySelector('[name="id"]').value;
  const data = {
    date: form.querySelector('[name="date"]').value,
    cash_twd: form.querySelector('[name="cash_twd"]').value, // may be a sum: the server works it out
    cash_usd: form.querySelector('[name="cash_usd"]').value,
    note: form.querySelector('[name="note"]').value,
  };

  // Manual mode: include stock value, rate, and optional total override
  if (_snapshotMode === 'manual') {
    const twInput = form.querySelector('[name="stock_tw_value"]').value;
    const usInput = form.querySelector('[name="stock_us_value"]').value;
    const rateInput = form.querySelector('[name="usd_twd_rate"]').value;
    const totalInput = form.querySelector('[name="total_asset_override"]').value;
    // the money fields may be sums: sent as typed, the server works them out (and totals the two markets)
    if (twInput) data.stock_tw_value = twInput;
    if (usInput) data.stock_us_value = usInput;
    if (rateInput) data.usd_twd_rate = Number(rateInput);
    if (totalInput) data.total_asset = totalInput;
  }

  try {
    if (id) {
      await api(`/api/assets/${id}`, { method: 'PUT', body: JSON.stringify(data) });
      showToast('快照已更新', 'success');
    } else {
      const msg = _snapshotMode === 'auto' ? '快照已新增（股票市值已自動擷取）' : '快照已新增（手動填入）';
      await api('/api/assets', { method: 'POST', body: JSON.stringify(data) });
      showToast(msg, 'success');
    }
    closeModal('modal-snapshot');
    loadDashboard();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteSnapshot(id) {
  if (!confirm('確定要刪除此快照嗎？')) return;
  try {
    await api(`/api/assets/${id}`, { method: 'DELETE' });
    showToast('快照已刪除', 'success');
    loadDashboard();
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

/** 總覽: 今年／1 年／全部 for all markets, each against the first benchmark (0050) over the same days. */
async function renderDashPerf() {
  const body = document.getElementById('perf-dash-body');
  let data;
  try {
    if (Date.now() - _perfAt > 5 * 60 * 1000) invalidatePerf();
    data = await getPerf();
  } catch (err) {
    body.innerHTML = `<p class="form-hint">${err.status === 503 ? escapeHtml(err.message) : '無法計算績效'}</p>`;
    return;
  }
  const periods = (data.periods || []).filter(p => ['YTD', '1Y', 'ALL'].includes(p.key) && p.markets.ALL?.twr != null);
  if (!periods.length) {
    body.innerHTML = '<div class="empty-state">還沒有股票交易</div>';
    return;
  }
  document.getElementById('perf-dash-meta').textContent = `自 ${data.inception}`;
  const bench = (data.benchmarks || [])[0];
  body.innerHTML = '<div class="dash-stats perf-mini">' + periods.map(p => {
    const r = p.markets.ALL;
    const b = bench ? p.bench[bench.symbol] : null;
    const annual = p.key === 'ALL' && r.annualized != null ? `<div class="stat-sub">年化 ${plSpan(r.annualized, fmtPct)}</div>` : '';
    return `<div class="stat-card">
        <div class="stat-label">${p.label}</div>
        <div class="stat-value">${plSpan(r.twr, fmtPct)}</div>
        <div class="stat-sub">${plSpan(r.pnl, fmtTWD)}</div>${annual}
        ${b != null ? `<div class="stat-sub">同期 ${escapeHtml(symCode(bench.symbol))} ${plSpan(b, fmtPct)}</div>` : ''}
      </div>`;
  }).join('') + '</div>' +
    (data.missing?.length ? '<p class="form-hint chart-note">有些股票查不到歷史股價，用成交價估算，數字僅供參考。</p>' : '');
}
