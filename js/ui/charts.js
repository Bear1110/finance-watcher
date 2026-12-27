// 圖表共用：顏色、座標軸。

/** A color token from css/style.css :root (charts can't use var()): one place to change the theme. */
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** The chart colors, read once (the stylesheet is loaded before this script). */
const THEME = Object.fromEntries(['accent', 'green', 'yellow', 'text-secondary', 'divider', 'lt-1', 'lt-3', 'lt-5'].map(k => [k, cssVar(`--${k}`)]));
/** Axis tick/grid style shared by the charts */
const CHART_AXIS = { ticks: { color: THEME['text-secondary'], font: { size: 11 } }, grid: { color: THEME.divider } };
/** Money axis labels: 250 萬 (a chart's `callback`). Not fmtWan: it rounds, and close ticks would read the same. */
const wanTick = (v) => (privacyOn() ? MASK : Math.abs(v) < 10000 ? fmtNum(v) : `${v < 0 ? '−' : ''}${+(Math.abs(v) / 10000).toFixed(2)} 萬`);

/** What a net worth change came from (growthBetween, js/server/overview.js): 總覽 and 年度總覽. note: the short line under a bar. */
const GROWTH_PARTS = [
  { key: 'price', label: '股價漲跌', desc: '手上股票漲跌賺賠的錢（拿現金買股票不算賺）' },
  { key: 'dividends', label: '股利', desc: '領到的現金股利', color: 'var(--yellow)' },
  { key: 'other', label: '其他資產', desc: '你在設定填的房子、車子等的價值變化', color: THEME['lt-5'], note: '自己填的價值變化' },
  { key: 'savings', label: '存入與其他', desc: '不是投資賺來的增加：存下的薪水、別人給的錢、美金現金的匯差等（替別人付出去的錢會讓它變少）', color: 'var(--accent)', note: '變化扣掉投資賺的，大多是存下來的錢' },
];

/** Indexes from b to the end, skipping weekends but keeping the first and last day */
function weekdayIndexes(dates, b) {
  const idx = [];
  for (let i = b; i < dates.length; i++) {
    const dow = new Date(dates[i] + 'T00:00:00').getDay();
    if (i === b || i === dates.length - 1 || (dow !== 0 && dow !== 6)) idx.push(i);
  }
  return idx;
}

/** Series colors from CSS (validated for CVD separation on the card surface). */
const seriesColor = (name) => cssVar(`--series-${name}`);

/** One line of a lineChart. */
const chartLine = (label, data, color, width, dash, hidden = false) => ({
  label, data, borderColor: color, backgroundColor: color, hidden, // the background is the tooltip's color box
  borderWidth: width, borderDash: dash || [], pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 8, tension: 0,
});

/** A daily line chart (績效 › 走勢 and 滾動一年報酬, 代管帳戶): legend on top, the 0 gridline emphasized. tick / tip format the axis and the tooltip. Replaces `old`. */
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
