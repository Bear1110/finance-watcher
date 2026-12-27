// 圖表共用：顏色、座標軸。

/** A color token from css/style.css :root (charts can't use var()): one place to change the theme. */
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** The chart colors, read once (the stylesheet is loaded before this script). */
const THEME = Object.fromEntries(['accent', 'green', 'yellow', 'text-secondary', 'divider', 'lt-1', 'lt-3', 'lt-5'].map(k => [k, cssVar(`--${k}`)]));
/** Axis tick/grid style shared by the charts */
const CHART_AXIS = { ticks: { color: THEME['text-secondary'], font: { size: 11 } }, grid: { color: THEME.divider } };
/** Money axis labels: 250 萬 (a chart's `callback`). Not fmtWan: it rounds, and close ticks would read the same. */
const wanTick = (v) => (privacyOn() ? MASK : Math.abs(v) < 10000 ? fmtNum(v) : `${v < 0 ? '−' : ''}${+(Math.abs(v) / 10000).toFixed(2)} 萬`);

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
