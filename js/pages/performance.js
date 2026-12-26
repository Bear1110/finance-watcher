// 股票 › 績效：最上面選期間和市場，整頁跟著變（renderPerf）。總覽的投資績效、淨資產走勢也用 getPerf。

let _perfData = null;
let _perfPromise = null;
let _perfAt = 0; // when _perfPromise was started
let _xirr = {}; // /api/stocks/xirr
let _perfChart = null;
let _rollingChart = null;

const PERF_ROWS = [
  { seg: 'ALL', name: '全部', color: THEME.accent, width: 2 },
  { seg: 'TW', name: MARKET_LABEL.TW, color: THEME.green, width: 1.5, dash: [4, 2] },
  { seg: 'US', name: MARKET_LABEL.US, color: THEME.yellow, width: 1.5, dash: [4, 2] },
];

/** 全部 plus each market that was ever held; with one market, 全部 already is it. */
function perfRows() {
  const m = _perfData?.markets || [];
  return m.length > 1 ? PERF_ROWS.filter(r => r.seg === 'ALL' || m.includes(r.seg)) : PERF_ROWS.slice(0, 1);
}

/** /api/stocks/performance, shared until data changes (invalidatePerf) or it is over 5 minutes old (today's quotes). */
function getPerf() {
  if (Date.now() - _perfAt > 5 * 60 * 1000) invalidatePerf();
  if (!_perfPromise) _perfAt = Date.now();
  _perfPromise ||= api('/api/stocks/performance')
    .then(d => (_perfData = d))
    .catch(err => { _perfPromise = null; throw err; });
  return _perfPromise;
}

/** Called by main.js on every data change. */
function invalidatePerf() {
  _perfPromise = null;
  _perfData = null;
}

/** Why the performance couldn't be worked out; 503 = no Yahoo proxy configured, its message says where to set one. */
const perfErrorText = (err) => (err.status === 503 ? err.message : '無法計算績效');

const perfPick = (name) => document.getElementById(`perf-${name}`).value;
/** The chosen period's numbers; undefined until loaded, or with no trades. */
const perfPeriod = () => _perfData?.periods.find(p => p.key === perfPick('period'));

/** Fills one of the page's button groups, keeping what was picked. */
function fillPerfSelect(name, options, first) {
  const sel = document.getElementById(`perf-${name}`);
  fillSegments(sel, options, sel.value || first);
}

async function loadXirr() {
  _xirr = await api('/api/stocks/xirr').catch(() => ({})); // leaves the number at --
  renderXirr();
}

/** 錢的年化報酬 of the chosen market, always from the first trade. */
function renderXirr() {
  const r = _xirr[perfPick('seg') || 'ALL'];
  setStat('perf-xirr', r?.xirr == null ? '--' : plSpan(r.xirr, fmtPct),
    r?.xirr == null ? '' : `從 ${fullDate(r.first_date)} 起${r.span_days < 365 ? '，不足一年僅供參考' : ''}`);
}

async function loadPerformance() {
  let data;
  try {
    data = await getPerf();
  } catch (err) {
    return showNoPerf(escapeHtml(perfErrorText(err)));
  }
  if (!data.periods.length) return showNoPerf('還沒有買賣紀錄。');

  fillPerfSelect('period', data.periods.map(p => [p.key, p.label]), '1Y');
  fillPerfSelect('seg', perfRows().map(r => [r.seg, r.name]), 'ALL');
  let bench = '';
  try { bench = localStorage.getItem('perfBench') || ''; } catch (e) { /* ignore */ }
  // Buttons show the ticker (0050, SPY…); the full name is the tooltip
  fillPerfSelect('bench', data.benchmarks.map(b => [b.symbol, symCode(b.symbol), b.label]), bench);

  document.getElementById('perf-note').textContent = [
    `自 ${fullDate(data.inception)} 起`,
    data.start_setting && '起算日可在設定頁調整',
    data.missing.length && `${data.missing.map(symCode).join('、')} 查不到歷史股價，用成交價估算`,
  ].filter(Boolean).join(' · ');
  renderPerf();
  renderRolling();
  renderCosts(data);
}

/** Nothing to show: says why in every list, and clears numbers of an earlier load. */
function showNoPerf(why) {
  document.getElementById('perf-note').textContent = '';
  for (const id of ['perf-pnl', 'perf-twr', 'perf-vs']) setStat(id, '--');
  for (const id of ['perf-chart-note', 'perf-risk', 'perf-head']) document.getElementById(id).innerHTML = '';
  _perfChart?.destroy();
  _rollingChart?.destroy();
  _perfChart = _rollingChart = null;
  document.getElementById('perf-body').innerHTML = `<tr><td class="text-muted">${why}</td></tr>`;
  document.getElementById('heatmap-body').innerHTML = `<p class="text-muted">${why}</p>`;
  document.getElementById('rolling-body').innerHTML = `<tr><td colspan="5" class="text-muted">${why}</td></tr>`;
  renderCosts(null, why);
}

/** Everything that follows the period, market and benchmark at the top. */
function renderPerf() {
  const p = perfPeriod();
  if (!p) return;
  const r = p.markets[perfPick('seg')];
  const has = r.twr != null;
  setStat('perf-pnl', has ? plSpan(r.pnl, fmtPL) : '--', has ? `市值 ${fmtWan(r.start_value)} → ${fmtWan(r.end_value)}` : '這段期間沒有持股');
  setStat('perf-twr', has ? plSpan(r.twr, fmtPct) : '--',
    has && r.annualized != null ? `年化 ${plSpan(r.annualized, fmtPct)}` : `${fullDate(p.start)} 起，${p.days} 天`);
  renderPerfVs(r);
  renderXirr();
  renderPerfChart();
  renderPerfRisk(r);
  renderPerfTable();
  renderHeatmap();
}

function renderPerfVs(r) {
  const sym = perfPick('bench');
  const vs = r.vs[sym];
  document.getElementById('perf-vs-label').textContent = `和 ${symCode(sym)} 比 ⓘ`;
  setStat('perf-vs', vs ? plSpan(vs.excess, fmtPct) : '--', vs ? `同期 ${escapeHtml(symCode(sym))} ${plSpan(vs.bench, fmtPct)}` : '');
}

function onPerfBench(sel) {
  try { localStorage.setItem('perfBench', sel.value); } catch (e) { /* ignore */ }
  renderPerf();
}

/** Return per period (rows) and market, next to the chosen benchmark. A tap on a row picks that period. */
function renderPerfTable() {
  const rows = perfRows();
  const bench = perfPick('bench');
  const picked = perfPick('period');
  document.getElementById('perf-head').innerHTML = `<th></th>${rows.map(r => `<th>${r.name}</th>`).join('')}<th>${escapeHtml(symCode(bench))}</th>`;
  document.getElementById('perf-body').innerHTML = _perfData.periods.map(p => {
    const cells = rows.map(({ seg }) => {
      const r = p.markets[seg];
      return r.twr == null ? '<td>--</td>'
        : `<td>${plSpan(r.twr, fmtPct)}<span class="cell-sub ${plClass(r.pnl)}">${signedWan(r.pnl)}</span></td>`;
    }).join('');
    const b = p.bench[bench];
    return `<tr data-pick="${p.key}" tabindex="0"${p.key === picked ? ' class="active"' : ''}>
      <td>${p.label}</td>${cells}<td>${b == null ? '--' : plSpan(b, fmtPct)}</td></tr>`;
  }).join('');
}

function initPerf() {
  onRowOpen(document.getElementById('perf-body'), key => {
    document.getElementById('perf-period').value = key;
    renderPerf();
    document.querySelector('#perf-body tr.active').focus({ preventScroll: true }); // the rows are new ones: a keyboard user stays here
  }, 'pick');
}

/** Benchmark line colors (the first one is the one compared by default). */
const BENCH_COLORS = ['#c3cede', THEME['lt-1'], THEME['lt-3']];

/** One line of a lineChart. */
const chartLine = (label, data, color, width, dash, hidden = false) => ({
  label, data, borderColor: color, backgroundColor: color, hidden, // the background is the tooltip's color box
  borderWidth: width, borderDash: dash || [], pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 8, tension: 0,
});

/** A daily line chart (走勢, 滾動一年報酬): legend on top, the 0 gridline emphasized. tick / tip format the axis and the tooltip. Replaces `old`. */
function lineChart(canvas, old, labels, datasets, { tick, tip, title }) {
  old?.destroy();
  return new Chart(canvas, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: true, position: 'top', labels: { ...CHART_AXIS.ticks, usePointStyle: true, pointStyle: 'line' } },
        tooltip: { callbacks: { ...(title && { title }), label: c => c.parsed.y == null ? null : `${c.dataset.label}: ${tip(c.parsed.y)}` } },
      },
      scales: {
        x: { ticks: { ...CHART_AXIS.ticks, maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
        y: {
          ticks: { ...CHART_AXIS.ticks, callback: tick },
          // Emphasize the 0 line: above it the period made money.
          grid: { color: c => c.tick.value === 0 ? 'rgba(138,154,181,0.6)' : CHART_AXIS.grid.color },
        },
      },
    },
  });
}
const PCT_AXIS = { tick: v => v + '%', tip: fmtPct };

/** 走勢 of the chosen period and market: return against the benchmark, market value against cost, or profit. */
function renderPerfChart() {
  const p = perfPeriod();
  if (!p) return;
  const s = _perfData.series;
  const seg = perfPick('seg');
  const mode = perfPick('mode');
  const start = mode === 'twr' ? p.markets[seg].from : p.start;
  const idx = weekdayIndexes(s.dates, Math.max(s.dates.findIndex(d => d >= start), 0));
  const at = vals => idx.map(i => vals[i]);
  const now = vals => vals.at(-1);
  // Growth rebased to 0% at the first day shown; a line that starts later, at its own first point
  const rebased = vals => {
    const base = at(vals).find(v => v != null);
    return at(vals).map(v => (v == null || !base ? null : (v / base - 1) * 100));
  };
  const [value, cost, unrealized, realized] = ['value', 'cost', 'unrealized', 'realized'].map(k => s[k][seg]);
  let datasets, note = '', axis = { tick: v => fmtWan(v), tip: fmtPL };
  if (mode === 'twr') {
    const bench = _perfData.benchmarks.find(b => b.symbol === perfPick('bench'));
    datasets = [
      ...perfRows().filter(r => seg === 'ALL' || r.seg === seg).map(r => chartLine(r.name, rebased(s.growth[r.seg]), r.color, r.width, r.dash)),
      chartLine(bench.label, rebased(s.bench[bench.symbol]), BENCH_COLORS[0], 1.5, [1, 3]),
    ];
    axis = PCT_AXIS;
  } else if (mode === 'value') {
    datasets = [chartLine('市值', at(value), THEME.accent, 2), chartLine('持有成本', at(cost), THEME['text-secondary'], 1.5, [6, 4])];
    note = `現在市值 ${fmtTWD(now(value))}，持有成本 ${fmtTWD(now(cost))}`;
    axis.tip = fmtTWD;
  } else {
    datasets = [chartLine('未實現損益', at(unrealized), seriesColor('income'), 2), chartLine('累計已實現', at(realized), seriesColor('expense'), 2)];
    note = `現在未實現 ${plSpan(now(unrealized), fmtPL)}，累計已實現 ${plSpan(now(realized), fmtPL)}`;
  }
  _perfChart = lineChart(document.getElementById('chart-perf'), _perfChart, idx.map(i => s.dates[i]), datasets, axis);
  document.getElementById('perf-chart-note').innerHTML = note;
}

/** Sortino: negative loses money, 2 and up is strong. */
const sortinoClass = (v) => (v < 0 ? 'negative' : v >= 2 ? 'positive' : '');

/** Max drawdown, volatility and Sortino of the chosen period and market */
function renderPerfRisk(r) {
  const has = r.twr != null;
  const dd = !has || !r.dd_peak ? '' : `${fullDate(r.dd_peak)} → ${fullDate(r.dd_trough)}，${r.dd_recovered ? `${fullDate(r.dd_recovered)} 回到高點` : '還沒回到高點'}`;
  document.getElementById('perf-risk').innerHTML = [
    fact('最大跌幅', !has ? '--' : r.max_drawdown ? plSpan(r.max_drawdown, fmtPct) : '0%', dd, '最大回撤：這段期間內，從最高點到之後最低點跌了多少'),
    fact('年化波動度', r.volatility == null ? '--' : `${r.volatility.toFixed(1)}%`, '0050 長期約 15–20%', '每日報酬的標準差 × √252，越大代表波動越劇烈'),
    fact('Sortino 比率', r.sortino == null ? '--' : `<span class="${sortinoClass(r.sortino)}">${r.sortino.toFixed(2)}</span>`, '1 以上不錯，2 以上很好',
      '年化報酬 ÷ 下跌日的波動（上漲的波動不扣分；無風險利率以 0 計）。每承受一單位「下跌」換到多少報酬，負的代表期間在賠錢'),
  ].join('');
}

/** 月報酬 of the chosen market: a block per year, newest first; color strength follows |return|. */
function renderHeatmap() {
  const seg = perfPick('seg');
  const years = [...(_perfData.monthly[seg] || [])].reverse();
  document.getElementById('heatmap-seg').textContent = seg === 'ALL' ? '' : MARKET_LABEL[seg];
  // Saturates at 10% a month, 30% a year
  const cell = (label, v, cap, cls = '') => {
    const a = v == null ? 0 : Math.min(Math.abs(v) / cap, 1) * 0.55 + 0.08;
    return `<div class="hm-cell ${cls}" style="background:color-mix(in srgb, var(${v >= 0 ? '--up' : '--down'}) ${(a * 100).toFixed(0)}%, transparent)">
      <small>${label}</small>${v == null ? '<span class="text-muted">–</span>' : fmtPct(v)}</div>`;
  };
  document.getElementById('heatmap-body').innerHTML = years.map(y => `<div class="hm-year">
      ${cell(y.year, y.total, 30, 'hm-total')}${y.months.map((v, i) => cell(`${i + 1}月`, v, 10)).join('')}
    </div>`).join('') || '<p class="text-muted">沒有資料</p>';
}

/** 滾動一年報酬: the markets' 1-year windows against the benchmarks (only the first shown at first). */
function renderRolling() {
  const { series: s, rolling, benchmarks } = _perfData;
  const body = document.getElementById('rolling-body');
  if (!rolling.ALL) {
    body.innerHTML = '<tr><td colspan="5" class="text-muted">要有一年以上的紀錄才算得出來。</td></tr>';
    _rollingChart?.destroy();
    _rollingChart = null;
    return;
  }
  const rows = perfRows();
  const pct = v => plSpan(v, fmtPct);
  body.innerHTML = [...rows.map(r => [r.seg, r.name, r.name]), ...benchmarks.map(b => [b.symbol, symCode(b.symbol), b.label])].map(([key, name, full]) => {
    const r = rolling[key];
    return `<tr><td title="${escapeAttr(full)}">${escapeHtml(name)}</td>${!r ? '<td>--</td>'.repeat(4) : `
      <td>${pct(r.best)}<span class="cell-sub">到 ${fullDate(r.best_date)}</span></td>
      <td>${pct(r.worst)}<span class="cell-sub">到 ${fullDate(r.worst_date)}</span></td>
      <td>${pct(r.median)}</td><td>${r.negative_pct.toFixed(0)}%</td>`}</tr>`;
  }).join('');

  const first = s.dates.findIndex((_, i) => s.rolling.ALL[i] != null);
  const idx = weekdayIndexes(s.dates, Math.max(first, 0));
  const at = vals => idx.map(i => (vals || [])[i]);
  const datasets = [
    ...rows.map(r => chartLine(r.name, at(s.rolling[r.seg]), r.color, r.width, r.dash)),
    ...benchmarks.map((b, i) => chartLine(b.label, at(s.rolling[b.symbol]), BENCH_COLORS[i % BENCH_COLORS.length], 1.5, [1, 3], i > 0)),
  ];
  _rollingChart = lineChart(document.getElementById('chart-rolling'), _rollingChart, idx.map(i => s.dates[i]), datasets,
    { ...PCT_AXIS, title: c => `${c[0].label} 往回一年` });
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
