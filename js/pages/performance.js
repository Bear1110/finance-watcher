// 股票 › 績效（總覽的投資績效也用 getPerf）。

// ============================================================
// XIRR (annualized money-weighted return)
// ============================================================

/** One market's /api/stocks/xirr result as a colored % with a flow-count tooltip, or -- */
function xirrHtml(r) {
  if (!r || r.xirr == null) return '--';
  const title = `${r.flows} 筆現金流，期間 ${r.span_days} 天` +
    (r.span_days < 365 ? '（不足一年，年化數字僅供參考）' : '');
  return `<span class="${plClass(r.xirr)}" title="${title}">${fmtPct(r.xirr)}</span>`;
}

async function loadXirr() {
  const targets = [['ALL', 'xirr-all'], ['TW', 'xirr-tw'], ['US', 'xirr-us']];
  let data = {};
  try {
    data = await api('/api/stocks/xirr');
  } catch (err) { /* leave every cell at -- */ }
  targets.forEach(([market, id]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = xirrHtml(data[market]);
    // A market never traded has only today's (zero) value as a flow
    if (market !== 'ALL') el.parentElement.hidden = !(data[market] && data[market].flows > 1);
  });
}

// ============================================================
// Performance (time-weighted return by period)
// ============================================================

let _perfData = null;
let _heatmapSeg = 'ALL';

/** The 績效 card (總覽 shows only a summary of it, renderDashPerf). */
const PERF_VIEWS = {
  main: { root: 'perf-main', risk: true, period: '1Y', chart: null },
};
const perfEl = (view, name) => document.querySelector(`#${PERF_VIEWS[view].root} [data-perf="${name}"]`);

const PERF_ROWS = [
  { seg: 'ALL', name: '全部', color: THEME.accent, width: 2 },
  { seg: 'TW', name: '台股', color: THEME.green, width: 1.5, dash: [4, 2] },
  { seg: 'US', name: '美股', color: THEME.yellow, width: 1.5, dash: [4, 2] },
];

/** 全部 plus each market that was ever held; with one market, 全部 already is it. */
function perfRows() {
  const m = (_perfData && _perfData.markets) || ['TW', 'US'];
  return m.length > 1 ? PERF_ROWS.filter(r => r.seg === 'ALL' || m.includes(r.seg)) : PERF_ROWS.slice(0, 1);
}

const PERF_TITLE = '時間加權報酬（TWR，同 IB「業績」）：每天算 (收盤市值 + 當日賣出所得與股利) ÷ (前一日市值 + 當日買入成本) − 1，再把每天串乘起來。&#10;' +
  '它衡量「投資的選擇」好不好：買賣的時點與金額不影響報酬率，已實現、未實現、股利、手續費、匯率都包含在內。&#10;' +
  '+100% 代表期初的 1 元變成 2 元，不是「賺的錢 ÷ 投入成本」。年化 = 換算成每年平均的複利報酬。&#10;' +
  '只算股票部位（不含現金），以台幣計；歷史市值用 Yahoo 日收盤價與當日匯率重建，股利以除息日計。&#10;' +
  '下方金額才是實際賺賠的錢：期末市值 − 期初市值 − 買入 + 賣出 + 股利。錢大多在下跌前才投入時，報酬率可能是正的、金額卻是負的。';

function perfCardHtml(view) {
  const { risk } = PERF_VIEWS[view];
  return `<div class="card">
    <div class="card-header">
      <h3 title="${PERF_TITLE}">投資績效（時間加權報酬）ⓘ</h3>
    </div>
    <p class="form-hint card-hint"><span data-perf="note"></span>${view === 'main' ? '<span id="perf-check-badge"></span>' : ''}</p>
    <div class="chart-controls perf-controls">
      <div class="chart-type-toggle" data-perf="periods"></div>
      <select data-perf="bench" class="input-sm" data-segmented aria-label="比較大盤" onchange="renderPerfChart(PERF_VIEWS.${view}.period, '${view}')" title="比較基準用含息還原價（股利再投入），美股換算成台幣">
        <option value="">不比較大盤</option>
      </select>
    </div>
    <div class="chart-container-md"><canvas data-perf="chart"></canvas></div>
    <div class="table-wrap">
      <table class="perf-table scroll-grid">
        <thead><tr data-perf="head"><th></th></tr></thead>
        <tbody data-perf="body"><tr><td class="text-muted">載入中…</td></tr></tbody>
      </table>
    </div>
    ${risk ? `<div class="table-wrap">
      <table class="perf-risk-table scroll-grid">
        <thead><tr data-perf="risk-head"></tr></thead>
        <tbody data-perf="risk-body"></tbody>
      </table>
    </div>` : ''}
  </div>`;
}

function initPerfCards() {
  for (const view of Object.keys(PERF_VIEWS)) {
    const el = document.getElementById(PERF_VIEWS[view].root);
    if (el) el.innerHTML = perfCardHtml(view);
  }
}

/** The benchmark picked in the view's dropdown, or undefined */
function selectedBench(view) {
  const sym = perfEl(view, 'bench').value;
  return ((_perfData && _perfData.benchmarks) || []).find(b => b.symbol === sym);
}

let _perfPromise = null;
let _perfAt = 0; // when _perfPromise was started

/** /api/stocks/performance, fetched once and shared until data changes (invalidatePerf). */
function getPerf() {
  if (!_perfPromise) _perfAt = Date.now();
  _perfPromise ||= api('/api/stocks/performance')
    .then(d => (_perfData = d))
    .catch(err => { _perfPromise = null; throw err; });
  return _perfPromise;
}

/** Called by main.js on every data change, and when the data is over 5 minutes old (today's quotes). */
function invalidatePerf() {
  _perfPromise = null;
  _perfData = null;
}

/** Fill one performance card (and, on 績效, the monthly heatmap). */
async function loadPerformance(view = 'main') {
  const head = perfEl(view, 'head');
  const body = perfEl(view, 'body');
  if (!head || !body) return;
  let data, why;
  try {
    if (Date.now() - _perfAt > 5 * 60 * 1000) invalidatePerf(); // pick up today's quotes, but not on every visit
    data = await getPerf();
  } catch (err) {
    // 503 = no Yahoo proxy configured; its message says where to set one
    why = err.status === 503 ? escapeHtml(err.message) : '無法計算績效';
  }
  if (view === 'main') renderCosts(data, why); // its 載入中… goes away whatever happened
  if (why) {
    body.innerHTML = `<tr><td class="text-muted">${why}</td></tr>`;
    return;
  }
  const periods = data.periods || [];
  if (!periods.length) {
    body.innerHTML = '<tr><td class="text-muted">尚無交易紀錄</td></tr>';
    return;
  }

  const benchSel = perfEl(view, 'bench');
  const benchKept = benchSel.value;
  // Buttons show the ticker (0050, SPY…); the full name is the tooltip
  benchSel.innerHTML = '<option value="" data-short="不比較大盤">不比較大盤</option>' +
    (data.benchmarks || []).map(b => `<option value="${b.symbol}" data-short="${escapeAttr(symCode(b.symbol))}">比較 ${b.label}</option>`).join('');
  segmentSelect(benchSel);
  benchSel.value = benchKept;

  head.innerHTML = '<th></th>' + periods.map(p => {
    const title = `${p.start} 收盤 → ${data.as_of}（${p.days} 天）` +
      (p.partial ? '\n期間起點早於起算日，從起算日開始算' : '');
    return `<th data-period="${p.key}" class="perf-period-th" title="${title}" onclick="renderPerfChart('${p.key}', '${view}')">${p.label}${p.partial ? '*' : ''}</th>`;
  }).join('');
  perfEl(view, 'periods').innerHTML = periods.map(p =>
    `<button class="chart-type-btn" data-period="${p.key}" onclick="renderPerfChart('${p.key}', '${view}')">${p.label}</button>`).join('');

  const notes = [`自 ${data.inception} 起`];
  if (data.start_setting) notes.push('起算日可在設定頁調整');
  if (data.missing && data.missing.length) notes.push(`${data.missing.join(', ')} 查不到歷史股價，用成交價估算`);
  perfEl(view, 'note').textContent = notes.join(' · ');
  renderPerfChart(PERF_VIEWS[view].period, view);
  if (view === 'main') {
    const rows = perfRows();
    const seg = document.getElementById('heatmap-seg');
    seg.hidden = rows.length < 2;
    seg.innerHTML = rows.map(r => `<button class="chart-type-btn" data-seg="${r.seg}" onclick="renderHeatmap('${r.seg}')">${r.name}</button>`).join('');
    renderHeatmap(rows.some(r => r.seg === _heatmapSeg) ? _heatmapSeg : 'ALL');
    renderRolling();
  }
}

/** Benchmark line colors (the first one is the one compared by default). */
const BENCH_COLORS = ['#c3cede', THEME['lt-1'], THEME['lt-3']];

/** One line of a % chart. */
const pctLine = (label, data, color, width, dash, hidden = false) => ({
  label, data, borderColor: color, backgroundColor: 'transparent', hidden,
  borderWidth: width, borderDash: dash || [], pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 8, tension: 0,
});

/** A % line chart (績效, 滾動一年報酬): legend on top, the 0% gridline emphasized. Replaces `old`. */
function pctLineChart(canvas, old, labels, datasets, tooltipTitle) {
  if (old) old.destroy();
  return new Chart(canvas, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: true, position: 'top', labels: { ...CHART_AXIS.ticks, usePointStyle: true, pointStyle: 'line' } },
        tooltip: { callbacks: { ...(tooltipTitle && { title: tooltipTitle }), label: c => c.parsed.y == null ? null : `${c.dataset.label}: ${fmtPct(c.parsed.y)}` } },
      },
      scales: {
        x: { ticks: { ...CHART_AXIS.ticks, maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
        y: {
          ticks: { ...CHART_AXIS.ticks, callback: v => v + '%' },
          // Emphasize the 0% line: above it the period made money.
          grid: { color: c => c.tick.value === 0 ? 'rgba(138,154,181,0.6)' : CHART_AXIS.grid.color },
        },
      },
    },
  });
}

let _rollingChart = null;

/** 滾動一年報酬: the markets' 1-year windows against the benchmarks (only the first shown at first). */
function renderRolling() {
  const data = _perfData;
  const s = data.series;
  const rows = perfRows();
  const benches = data.benchmarks || [];
  const head = document.getElementById('rolling-head');
  const body = document.getElementById('rolling-body');
  if (!data.rolling || !data.rolling.ALL) {
    head.innerHTML = '';
    body.innerHTML = '<tr><td class="text-muted">要有一年以上的紀錄才算得出來。</td></tr>';
    if (_rollingChart) { _rollingChart.destroy(); _rollingChart = null; }
    return;
  }
  const cols = [...rows.map(r => ({ key: r.seg, name: r.name })), ...benches.map(b => ({ key: b.symbol, name: b.label }))];
  head.innerHTML = '<th></th>' + cols.map(c => `<th>${c.name}</th>`).join('');
  const cells = fn => cols.map(c => { const r = data.rolling[c.key]; return `<td>${r ? fn(r) : '--'}</td>`; }).join('');
  const pct = v => plSpan(v, fmtPct);
  body.innerHTML = `
    <tr><td>最好的一年</td>${cells(r => `${pct(r.best)}<span class="cell-sub">到 ${r.best_date}</span>`)}</tr>
    <tr><td>最差的一年</td>${cells(r => `${pct(r.worst)}<span class="cell-sub">到 ${r.worst_date}</span>`)}</tr>
    <tr><td title="把所有一年期的報酬排序後的中間值：比平均更不受極端值影響">中位數 ⓘ</td>${cells(r => pct(r.median))}</tr>
    <tr><td title="所有一年期中，報酬是負的比例">抱一年會虧錢的機率 ⓘ</td>${cells(r => `${r.negative_pct.toFixed(0)}%`)}</tr>`;

  const first = s.dates.findIndex((_, i) => s.rolling.ALL[i] != null);
  const idx = weekdayIndexes(s.dates, Math.max(first, 0));
  const at = vals => idx.map(i => (vals || [])[i]);
  const datasets = [
    ...rows.map(r => pctLine(r.name, at(s.rolling[r.seg]), r.color, r.width, r.dash)),
    ...benches.map((b, i) => pctLine(b.label, at(s.rolling[b.symbol]), BENCH_COLORS[i % BENCH_COLORS.length], 1.5, [1, 3], i > 0)),
  ];
  _rollingChart = pctLineChart(document.getElementById('chart-rolling'), _rollingChart, idx.map(i => s.dates[i]), datasets,
    c => `${c[0].label} 往回一年`);
}

/** 交易成本: fee + tax per year, as a share of the average value held, and turnover. */
function renderCosts(data, error) {
  const rows = data && data.costs ? data.costs.years : [];
  const body = document.getElementById('costs-body');
  const foot = document.getElementById('costs-foot');
  foot.hidden = rows.length < 2;
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="4" class="text-muted">${error || '還沒有買賣紀錄。'}</td></tr>`;
    return;
  }
  const thisYear = data.as_of.slice(0, 4);
  const pctCell = (v, sub) => `<td>${v == null ? '--' : `${v.toFixed(2)}%`}<span class="cell-sub">${sub}</span></td>`;
  body.innerHTML = rows.map(r => `<tr>
    <td>${r.year}${r.year === thisYear ? '<span class="cell-sub">到目前</span>' : ''}</td>
    <td>${fmtTWD(r.total)}<span class="cell-sub">手續費 ${fmtTWD(r.fee)}・稅 ${fmtTWD(r.tax)}</span></td>
    ${pctCell(r.cost_pct, r.avg_value ? `平均市值 ${fmtTWD(r.avg_value)}` : '')}
    ${pctCell(r.turnover_pct, `${r.trades} 筆`)}
  </tr>`).join('');
  foot.textContent = `${rows.length} 年合計 ${fmtTWD(data.costs.total)}`;
}

/** Return rows per market, plus the selected benchmark's row */
function renderPerfTableBody(view) {
  const data = _perfData;
  const periods = data.periods || [];
  let html = perfRows().map(({ seg, name }) => `<tr><td><strong>${name}</strong></td>` + periods.map(p => {
    const r = p.markets[seg];
    if (!r || r.twr == null) return '<td>--</td>';
    const title = `期初市值 ${fmtTWD(r.start_value)}\n期末市值 ${fmtTWD(r.end_value)}`;
    const annual = r.annualized != null ? ` · 年化 ${fmtPct(r.annualized)}` : '';
    return `<td title="${title}"><span class="${plClass(r.twr)}">${fmtPct(r.twr)}</span>` +
      `<span class="cell-sub ${plClass(r.pnl)}">${fmtTWD(r.pnl)}${annual}</span></td>`;
  }).join('') + '</tr>').join('');

  const bench = selectedBench(view);
  if (bench) {
    html += `<tr class="perf-bench-row"><td>${bench.label}</td>` + periods.map(p => {
      const v = p.bench[bench.symbol];
      return `<td>${v == null ? '--' : `<span class="${plClass(v)}">${fmtPct(v)}</span>`}</td>`;
    }).join('') + '</tr>';
  }
  perfEl(view, 'body').innerHTML = html;
}

/** Cumulative TWR line chart for one period: the daily growth index rebased to 0% at the period's start close. */
function renderPerfChart(key, view = 'main') {
  const data = _perfData;
  const p = data && (data.periods || []).find(x => x.key === key);
  const s = data && data.series;
  const v = PERF_VIEWS[view];
  if (!p || !s) return;
  v.period = key;
  renderPerfTableBody(view);
  document.querySelectorAll(`#${v.root} [data-perf="periods"] .chart-type-btn, #${v.root} .perf-period-th`).forEach(el =>
    el.classList.toggle('active', el.dataset.period === key));
  if (v.risk) renderPerfRisk(p, view);

  // Window from the period's base close to today; weekends are flat, drop them.
  let b = s.dates.findIndex(d => d >= p.start);
  if (b < 0) b = 0;
  const idx = weekdayIndexes(s.dates, b);
  // A line that starts mid-window is rebased at its own first point.
  const rebased = vals => {
    const base = idx.map(i => vals[i]).find(v => v != null);
    return idx.map(i => (vals[i] == null || !base) ? null : (vals[i] / base - 1) * 100);
  };
  const datasets = perfRows().map(r => pctLine(r.name, rebased(s.growth[r.seg] || []), r.color, r.width, r.dash));
  const bench = selectedBench(view);
  if (bench) datasets.push(pctLine(bench.label, rebased(s.bench[bench.symbol] || []), BENCH_COLORS[0], 1.5, [1, 3]));
  v.chart = pctLineChart(perfEl(view, 'chart'), v.chart, idx.map(i => s.dates[i]), datasets);
}

// ============================================================
// 績效 — market value trend (from the performance series, no manual snapshots)
// ============================================================

let _holdingsTrendChart = null;

async function loadHoldingsTrend() {
  const hint = document.getElementById('holdings-trend-hint');
  try {
    await getPerf();
    renderHoldingsTrend();
  } catch (err) {
    // 503 = no Yahoo proxy configured; its message says where to set one
    hint.textContent = err.status === 503 ? err.message : '無法計算市值走勢：' + err.message;
  }
}

const TREND_SEG_LABEL = { ALL: '合計', ...MARKET_LABEL };
const compColor = (key) => COMP_PARTS.find(p => p.key === key).color;
/** Series colors: 市值 per market (as in the 總覽 composition bar), 未實現 / 已實現 as the CVD-checked blue / orange pair */
const trendColor = (key) => ({ ALL: THEME.accent, TW: compColor('tw'), US: compColor('us') }[key] || seriesColor(key));
const trendPick = (name) => document.querySelector(`[data-trend="${name}"] .active`)?.dataset.v;
const unrealPct = (pl, cost) => (cost > 0 ? fmtPct(pl / cost * 100) : '--');
let _trendPeriod = '1Y';

function renderHoldingsTrend() {
  const s = _perfData && _perfData.series;
  if (!s || !s.dates || !s.dates.length) return;
  const segToggle = document.querySelector('[data-trend="seg"]');
  const shown = perfRows().map(r => r.seg);
  segToggle.hidden = shown.length < 2;
  segToggle.querySelectorAll('.chart-type-btn').forEach(b => { b.hidden = !shown.includes(b.dataset.v); });
  if (!shown.includes(trendPick('seg'))) segToggle.querySelectorAll('.chart-type-btn').forEach(b => b.classList.toggle('active', b.dataset.v === 'ALL'));
  const seg = trendPick('seg') || 'ALL';
  const mode = trendPick('mode') || 'value';
  // Same calendar periods as the 投資績效 card (1 個月 … 全部), from the server
  const periods = _perfData.periods || [];
  if (!periods.some(p => p.key === _trendPeriod)) _trendPeriod = 'ALL';
  document.getElementById('holdings-trend-periods').innerHTML = periods.map(p =>
    `<button type="button" class="chart-type-btn${p.key === _trendPeriod ? ' active' : ''}" onclick="setTrendPeriod('${p.key}')">${p.label}</button>`).join('');
  const start = periods.find(p => p.key === _trendPeriod)?.start || '';
  const b = Math.max(0, s.dates.findIndex(d => d >= start));
  const idx = weekdayIndexes(s.dates, b);
  const value = s.value[seg], cost = s.cost[seg], realized = s.realized[seg];
  const unreal = (i) => s.unrealized[seg][i]; // net of estimated 台股 sell fee + tax, like the holdings page

  // Latest numbers, plus how much each moved over the shown period
  const last = s.dates.length - 1;
  const moved = (now, then) => (idx.length > 1 ? `<span class="${plClass(now - then)}">期間 ${fmtPL(now - then)}</span>` : '');
  const pl = unreal(last);
  document.getElementById('holdings-trend-summary').innerHTML = [
    ['市值', fmtTWD(value[last]), ''],
    ['持有成本', fmtTWD(cost[last]), ''],
    ['未實現損益', `${fmtPL(pl)}${cost[last] > 0 ? ` (${unrealPct(pl, cost[last])})` : ''}`, plClass(pl), moved(pl, unreal(idx[0]))],
    ['累計已實現', fmtPL(realized[last]), plClass(realized[last]), moved(realized[last], realized[idx[0]])],
  ].map(([label, val, cls, sub = '']) => `<div><span>${label}</span><strong class="${cls}">${val}</strong>${sub}</div>`).join('');

  const line = (label, data, color, extra = {}) => ({
    label, data, borderColor: color, backgroundColor: color,
    borderWidth: 2, pointRadius: 0, pointHitRadius: 8, tension: 0, ...extra,
  });
  const datasets = mode === 'value'
    ? [line(`${TREND_SEG_LABEL[seg]}市值`, idx.map(i => value[i]), trendColor(seg)),
       line('持有成本', idx.map(i => cost[i]), THEME['text-secondary'], { borderDash: [6, 4], borderWidth: 1.5 })]
    : [line('未實現損益', idx.map(unreal), trendColor('income')),
       line('累計已實現', idx.map(i => realized[i]), trendColor('expense'))];

  if (_holdingsTrendChart) _holdingsTrendChart.destroy();
  _holdingsTrendChart = new Chart(document.getElementById('chart-holdings-trend'), {
    type: 'line',
    data: { labels: idx.map(i => s.dates[i]), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { ...CHART_AXIS.ticks, boxWidth: 12 } },
        tooltip: {
          callbacks: {
            label: c => `${c.dataset.label}: ${mode === 'value' ? fmtTWD(c.parsed.y) : fmtPL(c.parsed.y)}`,
            footer: items => {
              const i = idx[items[0].dataIndex];
              return mode === 'value'
                ? `未實現 ${fmtPL(unreal(i))} (${unrealPct(unreal(i), cost[i])})\n累計已實現 ${fmtPL(realized[i])}`
                : `未實現報酬率 ${unrealPct(unreal(i), cost[i])}`;
            },
          },
        },
      },
      scales: {
        x: { ticks: { ...CHART_AXIS.ticks, maxTicksLimit: 6, maxRotation: 0 }, grid: { display: false } },
        y: { ticks: { ...CHART_AXIS.ticks, callback: v => fmt(v) }, grid: CHART_AXIS.grid },
      },
    },
  });
}

function setTrendPeriod(key) {
  _trendPeriod = key;
  renderHoldingsTrend();
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-trend] .chart-type-btn');
  if (!btn) return;
  btn.parentElement.querySelectorAll('.chart-type-btn').forEach(x => x.classList.toggle('active', x === btn));
  renderHoldingsTrend();
});

/** Sortino: negative loses money, 2 and up is strong. */
const sortinoClass = (v) => (v < 0 ? 'negative' : v >= 2 ? 'positive' : '');

/** Max drawdown and volatility of the selected period, per market */
function renderPerfRisk(p, view) {
  const rows = perfRows();
  perfEl(view, 'risk-head').innerHTML =
    `<th>風險（${p.label}）</th>` + rows.map(r => `<th>${r.name}</th>`).join('');
  const cells = fn => rows.map(({ seg }) => {
    const r = p.markets[seg];
    return `<td>${r && r.twr != null ? fn(r) : '--'}</td>`;
  }).join('');
  const md = d => d.slice(5);
  perfEl(view, 'risk-body').innerHTML = `
    <tr><td title="期間內從最高點到之後最低點的最大跌幅">最大回撤 ⓘ</td>${cells(r => r.max_drawdown ? `<span class="negative">${fmtPct(r.max_drawdown)}</span>` : '0%')}</tr>
    <tr><td>回撤期間</td>${cells(r => !r.dd_peak ? '--' :
      `${md(r.dd_peak)} → ${md(r.dd_trough)}<span class="cell-sub">${r.dd_recovered ? `${md(r.dd_recovered)} 回到高點` : '尚未回到高點'}</span>`)}</tr>
    <tr><td title="每日報酬的標準差 × √252，越大代表波動越劇烈。0050 長期約 15–20%">年化波動度 ⓘ</td>${cells(r => r.volatility == null ? '--' : r.volatility.toFixed(1) + '%')}</tr>
    <tr><td title="年化報酬 ÷ 下跌日的波動（只把下跌算成風險，上漲的波動不扣分；無風險利率以 0 計）。&#10;每承受一單位「下跌」換到多少報酬：1 以上不錯、2 以上很好，負的代表期間在賠錢。">Sortino 比率 ⓘ</td>${cells(r => r.sortino == null ? '--' : `<span class="${sortinoClass(r.sortino)}">${r.sortino.toFixed(2)}</span>`)}</tr>`;
}

/** Monthly TWR heatmap for one market, newest year first */
function renderHeatmap(seg) {
  _heatmapSeg = seg;
  document.querySelectorAll('#heatmap-seg .chart-type-btn').forEach(b => b.classList.toggle('active', b.dataset.seg === seg));
  const years = ((_perfData && _perfData.monthly && _perfData.monthly[seg]) || []).slice().reverse();
  const body = document.getElementById('heatmap-body');
  if (!years.length) {
    body.innerHTML = '<tr><td colspan="14" class="text-muted">尚無資料</td></tr>';
    return;
  }
  // Fill strength scales with |return|, saturating at 10% a month (30% a year).
  const cell = (v, cap) => {
    if (v == null) return '<td class="heatmap-empty"></td>';
    const a = Math.min(Math.abs(v) / cap, 1) * 0.55 + 0.08;
    return `<td style="background:color-mix(in srgb, var(${v >= 0 ? '--up' : '--down'}) ${(a * 100).toFixed(0)}%, transparent)">${fmtPct(v)}</td>`;
  };
  body.innerHTML = years.map(y =>
    `<tr><td><strong>${y.year}</strong></td>${y.months.map(v => cell(v, 10)).join('')}${cell(y.total, 30)}</tr>`).join('');
}
