// 圖表共用：顏色、座標軸。

import { MASK, escapeAttr, escapeHtml, fmtNum, fmtPct, fullDate, painted, privacyOn } from './core.js';

/** A color token from css/site.css :root (charts can't use var()): one place to change the theme. */
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** The chart colors, read once (the stylesheet is loaded before this script). */
export const THEME = Object.fromEntries(['accent', 'green', 'yellow', 'text-secondary', 'divider', 'lt-1', 'lt-3', 'lt-5', 'bench-0'].map(k => [k, cssVar(`--${k}`)]));
/** Money axis labels: 250 萬. Not fmtWan: it rounds, and close ticks would read the same. */
export const wanTick = (v) => (privacyOn() ? MASK : Math.abs(v) < 10000 ? fmtNum(v) : `${v < 0 ? '−' : ''}${+(Math.abs(v) / 10000).toFixed(2)} 萬`);

/** What a net worth change came from (growthBetween, js/server/overview.js): 總覽 and 年度總覽. note: the short line under a bar. */
export const GROWTH_PARTS = [
  { key: 'price', label: '股價漲跌', desc: '手上股票漲跌賺賠的錢（拿現金買股票不算賺）' },
  { key: 'dividends', label: '股利', desc: '領到的現金股利', color: 'var(--yellow)' },
  { key: 'other', label: '其他資產', desc: '你在設定填的房子、車子等的價值變化', color: THEME['lt-5'], note: '自己填的價值變化' },
  { key: 'savings', label: '存入與其他', desc: '不是投資賺來的增加：存下的薪水、別人給的錢、美金現金的匯差等（替別人付出去的錢會讓它變少）', color: 'var(--accent)', note: '變化扣掉投資賺的，大多是存下來的錢' },
];

/** Indexes from b to the end, skipping weekends but keeping the first and last day */
export function weekdayIndexes(dates, b) {
  const idx = [];
  for (let i = b; i < dates.length; i++) {
    const dow = new Date(dates[i] + 'T00:00:00').getDay();
    if (i === b || i === dates.length - 1 || (dow !== 0 && dow !== 6)) idx.push(i);
  }
  return idx;
}

/** Series colors from CSS (validated for CVD separation on the card surface). */
export const seriesColor = (name) => cssVar(`--series-${name}`);

/** Lightweight Charts (vendor/), loaded when the first chart is drawn: reading it takes a phone a while, the numbers don't wait for it. */
let _chartLib = null;
const loadChartLib = () => (_chartLib ||= new Promise((resolve, reject) => {
  const s = Object.assign(document.createElement('script'), { src: 'vendor/lightweight-charts-5.4.0.js', onload: resolve, onerror: () => { _chartLib = null; reject(new Error('圖表程式沒有載入')); } });
  document.head.append(s);
}));
export const _charts = new Map(); // element id -> its LineChart
const _draws = new Map();  // element id -> its latest spec

/** One line of a chart. dash: 'dashed' | 'dotted'; hidden: off until its name is tapped; area: filled below; under: its color below 0, filled to the 0 line. */
export const chartLine = (label, data, color, { dash, hidden = false, area = false, under } = {}) => ({ label, data, color, dash, hidden, area, under });

/**
 * Draws daily lines in a .line-chart element, or empties it with null. Once the numbers around it are on screen: on a
 * phone a chart takes longer than the rest of its page. The latest call for an element wins; the same content isn't redrawn.
 * spec: { dates, lines (chartLine), tick (axis label), tip (value above the chart), sub?: (i) => text next to the date,
 *   marks?: signs on the first line, by date: [{ i, shape: 'up' | 'down' | 'dot', color, note (next to the date), text? (on the chart) }] }
 */
export async function drawLines(id, spec) {
  _draws.set(id, spec);
  if (!spec) {
    _charts.get(id)?.remove();
    _charts.delete(id);
    return;
  }
  await painted();
  try { await loadChartLib(); } catch (e) { return console.warn(e); } // offline before it was kept: the numbers are there, the next draw tries again
  if (_draws.get(id) !== spec) return;
  if (!_charts.has(id)) _charts.set(id, new LineChart(document.getElementById(id)));
  _charts.get(id).draw(spec);
}

/** The date and values above, the lines below: drag or pinch to zoom in, slide over it to read a day. */
class LineChart {
  constructor(box) {
    box.innerHTML = '<div class="chart-read"></div><div class="chart-plot"><button type="button" class="btn btn-outline btn-sm chart-all" hidden>看全部</button></div>';
    [this.read, this.plot] = box.children;
    this.allBtn = this.plot.firstChild;
    this.shown = {}; // line label -> shown or not, once its name was tapped
    this.series = [];
    this.chart = LightweightCharts.createChart(this.plot, {
      layout: { background: { color: 'transparent' }, textColor: THEME['text-secondary'], fontSize: 11, fontFamily: cssVar('--font'), attributionLogo: false }, // TradingView is credited in 設定 › 關於
      grid: { vertLines: { visible: false }, horzLines: { color: THEME.divider } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.06, bottom: 0.04 } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true, minBarSpacing: 0.01, allowBoldLabels: false, tickMarkFormatter: chartDateTick },
      crosshair: { horzLine: { visible: false, labelVisible: false }, vertLine: { color: THEME['text-secondary'], labelVisible: false } },
      handleScroll: { vertTouchDrag: false }, // up and down scrolls the page
    });
    this.time = this.chart.timeScale();
    this.time.subscribeVisibleLogicalRangeChange(() => { this.allBtn.hidden = this.fits(); });
    this.chart.subscribeCrosshairMove(p => {
      if (p.logical != null && p.point) this.show(this.near(p.logical));
      else if (!this.touch) this.show();
    });
    this.allBtn.onclick = () => this.time.fitContent();
    this.read.onclick = (e) => {
      const label = e.target.closest('button')?.dataset.line;
      if (label) this.toggle(label);
    };
    this.initPointer();
    this.resize = new ResizeObserver(() => {
      const w = this.plot.clientWidth;
      if (!w || w === this.width) return; // on a hidden page
      this.width = w;
      this.chart.resize(w, this.plot.clientHeight);
      this.time.fitContent();
    });
    this.resize.observe(this.plot);
  }

  initPointer() {
    const x = (e) => e.clientX - this.plot.getBoundingClientRect().left;
    // Touch: with everything in view there is nothing to drag, so sliding reads the days; zoomed in it drags, and a tap reads
    this.plot.addEventListener('pointerdown', e => { this.touch = e.pointerType === 'touch'; this.wheel = true; if (e.isPrimary) this.downAt = e.clientX; });
    this.plot.addEventListener('pointermove', e => { if (e.pointerType === 'touch' && e.isPrimary && this.fits()) this.point(x(e)); });
    // Not `click`: the chart library keeps a tap from becoming one. Two fingers: only the first counts, and a pinch moves it
    this.plot.addEventListener('pointerup', e => { if (this.touch && e.isPrimary && Math.abs(e.clientX - this.downAt) < 8 && !this.allBtn.contains(e.target)) this.point(x(e)); });
    // The wheel scrolls the page until the chart is clicked (Ctrl + wheel, or a pinch on a trackpad, zooms right away)
    this.plot.addEventListener('pointerleave', () => { this.wheel = false; });
    this.plot.addEventListener('wheel', e => { if (!this.wheel && !e.ctrlKey && !e.metaKey) e.stopPropagation(); }, { capture: true, passive: true });
    this.outside = (e) => {
      if (!this.touch || this.plot.contains(e.target) || this.read.contains(e.target)) return;
      this.touch = false;
      this.chart.clearCrosshairPosition();
      this.show();
    };
    document.addEventListener('pointerdown', this.outside);
  }

  /** Is every day in view? */
  fits() {
    const r = this.time.getVisibleLogicalRange();
    return !r || !this.spec || r.to - r.from >= this.spec.dates.length - 2;
  }

  isShown(line) { return this.shown[line.label] ?? !line.hidden; }

  draw(spec) {
    const content = JSON.stringify([spec.dates, spec.lines, spec.marks, privacyOn()]);
    if (content === this.content) return;
    // New quotes while zoomed in: stays where it is
    const range = this.spec?.dates[0] === spec.dates[0] && !this.fits() ? this.time.getVisibleLogicalRange() : null;
    this.content = content;
    this.spec = spec;
    this.series.forEach(s => this.chart.removeSeries(s));
    const { AreaSeries, BaselineSeries, LineSeries, LineStyle } = LightweightCharts;
    this.series = spec.lines.map(line => {
      const [type, colors] = line.under ? [BaselineSeries, {
        baseValue: { type: 'price', price: 0 }, topLineColor: line.color, bottomLineColor: line.under,
        topFillColor1: line.color + '4d', topFillColor2: line.color + '0d', bottomFillColor1: line.under + '0d', bottomFillColor2: line.under + '4d',
      }] : line.area ? [AreaSeries, { lineColor: line.color, topColor: line.color + '59', bottomColor: line.color + '00' }]
        : [LineSeries, { color: line.color }];
      const s = this.chart.addSeries(type, {
        ...colors,
        lineWidth: 2, lineStyle: { dashed: LineStyle.Dashed, dotted: LineStyle.Dotted }[line.dash] ?? LineStyle.Solid,
        visible: this.isShown(line), priceLineVisible: false, lastValueVisible: false,
        pointMarkersVisible: spec.dates.length < 40,
        priceFormat: { type: 'custom', formatter: spec.tick, minMove: 0.01 },
      });
      s.setData(spec.dates.map((time, i) => (line.data[i] == null ? { time } : { time, value: line.data[i] })));
      return s;
    });
    // The 0 line stands out: above it the period made money
    this.series[0].createPriceLine({ price: 0, color: THEME['text-secondary'] + '99', lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: false, title: '' });
    if (spec.marks?.length) {
      LightweightCharts.createSeriesMarkers(this.series[0], spec.marks.map(m => ({
        time: spec.dates[m.i], color: m.color, text: m.text, ...CHART_MARKS[m.shape],
      })));
    }
    if (range) this.time.setVisibleLogicalRange(range);
    else this.time.fitContent();
    this.show();
  }

  /** The crosshair and the values on the day at `x`. */
  point(x) {
    const at = this.time.coordinateToLogical(x);
    if (at == null) return;
    const i = this.near(Math.min(Math.max(at, 0), this.spec.dates.length - 1));
    const n = this.spec.lines.findIndex(l => this.isShown(l) && l.data[i] != null);
    if (n >= 0) this.chart.setCrosshairPosition(this.spec.lines[n].data[i], this.spec.dates[i], this.series[n]);
    this.show(i);
  }

  /** Day `i`, or the marked day closest to it within a few pixels: years of days leave a day less than a pixel. */
  near(i) {
    const reach = 8 / this.time.options().barSpacing;
    const days = (this.spec.marks || []).map(m => m.i).filter(d => Math.abs(d - i) <= reach);
    return days.length ? days.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a)) : i;
  }

  /** The values of day `i` above the chart; the last day when nothing is pointed at. */
  show(i = this.spec.dates.length - 1) {
    const { dates, lines, tip, sub, marks = [] } = this.spec;
    if (!dates[i]) return;
    const value = (l) => (l.data[i] == null ? '--' : tip(l.data[i]));
    const notes = [sub?.(i), ...marks.filter(m => m.i === i).map(m => m.note)].filter(Boolean);
    const when = `<div class="chart-when">${fullDate(dates[i])}${notes.length ? `　${escapeHtml(notes.join('、'))}` : ''}</div>`;
    this.read.innerHTML = lines.length === 1 ? `<div class="chart-big">${value(lines[0])}</div>${when}`
      : `${when}<div class="chart-values">${lines.map(l => `
        <button type="button" data-line="${escapeAttr(l.label)}" aria-pressed="${this.isShown(l)}" title="${escapeAttr(l.label)}：點一下顯示或隱藏">
          <span class="chart-name"><i style="border-top:2px ${l.dash || 'solid'} ${l.color}${l.under ? `;border-image:linear-gradient(90deg,${l.color} 50%,${l.under} 50%) 1` : ''}"></i>${escapeHtml(l.label)}</span><b>${value(l)}</b>
        </button>`).join('')}</div>`;
  }

  toggle(label) {
    const n = this.spec.lines.findIndex(l => l.label === label);
    this.shown[label] = !this.isShown(this.spec.lines[n]);
    this.series[n].applyOptions({ visible: this.shown[label] });
    const btn = [...this.read.querySelectorAll('button')][n];
    btn.setAttribute('aria-pressed', this.shown[label]);
  }

  remove() {
    this.resize.disconnect();
    document.removeEventListener('pointerdown', this.outside);
    this.chart.remove();
    this.read.parentElement.innerHTML = '';
  }
}

/** The signs of a chart's marks: a rise or a buy below the line, a fall or a sell above it. */
const CHART_MARKS = {
  up: { shape: 'arrowUp', position: 'belowBar' },
  down: { shape: 'arrowDown', position: 'aboveBar' },
  dot: { shape: 'circle', position: 'inBar', size: 0.6 },
};

/** Date axis: 2026, 3月, 3/15, by how far it is zoomed in. */
function chartDateTick(date, type) {
  const [y, m, d] = date.split('-').map(Number);
  return type === 0 ? String(y) : type === 1 ? `${m}月` : `${m}/${d}`;
}

export const PCT_AXIS = { tick: v => `${+v.toFixed(2)}%`, tip: fmtPct };

/** Up to four round steps from 0 to at least `max`, for a chart's gridlines. */
export function axisSteps(max) {
  if (!(max > 0)) return [0];
  const pow = 10 ** Math.floor(Math.log10(max / 4));
  const step = [1, 2, 2.5, 5, 10].map(k => k * pow).find(s => s * 4 >= max);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}
