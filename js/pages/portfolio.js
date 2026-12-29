// 股票 › 分析。數字來自 js/server 的 portfolio.js（每一檔）、lookthrough.js（拆開 ETF）、profile.js（股市大跌時）。

import { onAction } from '../ui/actions.js';
import { rememberSelect } from '../ui/controls.js';
import { api, bigExpenseLabel, escapeHtml, fmtTWD, fmtWan, setStat } from '../ui/core.js';
import { stockHTML, stockText, symCode, symLinkHTML } from '../ui/stocks.js';

const CONCENTRATION = { warn: ['偏高', 'risk-warn'], danger: ['高度集中', 'risk-danger'] };

let _pf; // /api/stocks/portfolio; null: nothing held, undefined: not loaded (or failed: _pfError)
let _lt; // /api/stocks/lookthrough, undefined until the ETFs' holdings are in
export const lookthrough = () => _lt; // for tools/flows.mjs (window.fw)
let _pfError = '';
let _pfAsked = 0;

export async function loadPortfolioAnalysis() {
  loadStressTest();
  const asked = ++_pfAsked;
  const lookThrough = api('/api/stocks/lookthrough').catch(() => undefined); // asks Yahoo about every ETF: slower
  let pf;
  let error = '';
  try {
    pf = await api('/api/stocks/portfolio');
  } catch (err) {
    error = err.message;
  }
  if (asked !== _pfAsked) return; // loaded again meanwhile
  [_pf, _lt, _pfError] = [pf, undefined, error]; // the last look-through may be of other holdings
  renderPortfolio();
  const lt = await lookThrough;
  if (asked !== _pfAsked || !lt) return;
  _lt = lt;
  renderPortfolio();
}

function renderPortfolio() {
  renderPortfolioStats();
  renderDistribution();
}

function renderPortfolioStats() {
  if (!_pf) return ['pf-top', 'pf-effective', 'pf-usd'].forEach(id => setStat(id, '--'));
  const { top, effective } = _lt?.after || { top: _pf.rows[0], effective: _pf.effective }; // by company, or each holding until then
  const etf = !_lt ? 'ETF 成分股查詢中' : _lt.unresolved.length ? '有的查不到成分股' : _lt.etfs.length ? '已拆開 ETF' : '';
  const note = etf && `<br>${etf}`;
  const flag = CONCENTRATION[top.level];
  setStat('pf-top', `<span class="${flag ? flag[1] : ''}">${weightText(top.weight)}</span>`, `${stockHTML(top.symbol)}${flag ? `・${flag[0]}` : ''}${note}`);
  setStat('pf-effective', `${effective.toFixed(1)} ${_lt?.etfs.length ? '家' : '檔'}`, `買了 ${_pf.rows.length} 檔，越小越集中${note}`);

  const { stock, cash, pct } = _pf.usd;
  const usd = stock + (cash || 0);
  document.getElementById('pf-usd-card').hidden = !(usd > 0); // no US stock or USD cash
  setStat('pf-usd', pct == null ? '--' : `${pct.toFixed(1)}%`,
    `美股 ${fmtWan(stock)}${cash == null ? '（還沒有快照，沒算現金）' : `${cash < 0 ? '−' : '＋'}美金現金 ${fmtWan(Math.abs(cash))}`}<br>台幣升值 1%，少 ${fmtWan(usd / 100)}`);
}

// ---- 股市大跌時 ----

/** Each drop's hit to net worth, against the drop the user can take (AI 分析 › 關於你). */
async function loadStressTest() {
  let st = null;
  try {
    st = await api('/api/profile/stress');
  } catch (err) { /* the card just stays hidden */ }
  document.getElementById('stress-card').hidden = !st;
  if (!st) return setStat('pf-drop', '--');
  const max = st.max_drawdown;
  const over = (d) => (d.over ? `<br><span class="risk-danger">⚠ 超過你能接受的 ${max}%</span>` : '');
  const nw = (d) => `<span class="negative">−${d.nw_pct.toFixed(1)}%</span>`;

  const typical = st.drops.find(d => d.drop === st.sale_drop);
  document.getElementById('pf-drop-label').textContent = `股市跌 ${typical.drop}% 時`;
  setStat('pf-drop', nw(typical), `淨資產少 ${fmtWan(typical.loss)}${over(typical)}`);

  const scale = Math.max(st.drops.at(-1).nw_pct, max || 0) * 1.15; // the biggest drop and the user's limit both fit
  document.getElementById('stress-rows').innerHTML = st.drops.map(d => distRow({
    name: `股市跌 ${d.drop}%`,
    value: `淨資產 ${nw(d)}`,
    width: d.nw_pct / scale * 100,
    parts: [{ share: 100, color: 'var(--red)' }],
    mark: max && max / scale * 100,
    sub: `少 ${fmtWan(d.loss)}，剩 ${fmtWan(d.remaining)}${over(d)}`,
  })).join('');

  const hints = [max
    ? `細線是你能接受的跌幅（淨資產 −${max}%）。`
    : '到 <a href="#ai" data-action="open-profile" data-field="max_drawdown">AI 分析 › 關於你</a> 填「可接受的最大跌幅」，這裡會標出超過的情境。'];
  if (st.big.length) {
    const list = st.big.map(bigExpenseLabel).join('、');
    hints.push(`${st.years} 年內的大筆支出：${list}。` + (
      st.cash == null ? ''
        : st.shortfall > 0 ? `現金 ${fmtWan(st.cash)}，不夠的 ${fmtWan(st.shortfall)} 得從股票來；如果那時剛好股市跌 ${st.sale_drop}%，要賣掉跌前價值約 ${fmtWan(st.sale_at_drop)} 的股票才湊得到。`
          : '現金就夠付，股市大跌也不用被迫賣股。'));
  }
  document.getElementById('stress-hint').innerHTML = hints.join('<br>');
}

// ---- 持股分布: one list, three ways to look at it (dist-mode) ----

const DIST_ROWS = 10; // rows shown before 顯示全部
let _distAll = false;

export function initPortfolio() {
  rememberSelect('dist-mode', 'distMode');
}

function onDistMode() {
  _distAll = false;
  renderDistribution();
}

function toggleDistAll() {
  _distAll = !_distAll;
  renderDistribution();
}

/** A row with a bar: name (HTML), value on the right, the bar `width`% wide split into `parts`, an optional mark at %, a line under it. */
function distRow({ name, value, width, parts, mark, sub }) {
  return `<div class="pf-row">
    <div class="pf-row-head">${name}<span class="pf-weight">${value}</span></div>
    <div class="pf-bar" aria-hidden="true">
      <div class="source-bar cat-track lt-stack"><span class="pf-fill" style="width:${width}%">${parts.map(p => `<span style="width:${p.share}%;background:${p.color}"></span>`).join('')}</span></div>
      ${mark ? `<span class="pf-mark" style="left:${mark}%"></span>` : ''}
    </div>
    <div class="pf-row-sub">${sub}</div>
  </div>`;
}

const weightText = (w) => `${w.toFixed(1)}%`;
const levelTag = (level) => (CONCENTRATION[level] ? `<span class="pf-flag ${CONCENTRATION[level][1]}">${CONCENTRATION[level][0]}</span>` : '');

function renderDistribution() {
  const mode = document.getElementById('dist-mode').value;
  const view = _pfError ? { empty: `載入失敗：${escapeHtml(_pfError)}` }
    : _pf === undefined ? { empty: '載入中...' }
    : !_pf ? { empty: '還沒有持股' } : mode === 'held' ? heldView() : companyView(mode === 'etf');
  document.getElementById('dist-hint').innerHTML = view.hint || '';
  document.getElementById('dist-legend').innerHTML = (view.legend || []).map(([color, label]) =>
    `<span class="legend-item"><span class="legend-dot" style="background:${color}"></span>${escapeHtml(label)}</span>`).join('');
  const rows = view.rows || [];
  // `last` rows (其他成分股) always show, under the named ones
  const named = rows.filter(r => !r.last);
  const shown = (_distAll ? named : named.slice(0, DIST_ROWS)).concat(rows.filter(r => r.last));
  document.getElementById('dist-rows').innerHTML = view.empty ? `<div class="empty-state">${view.empty}</div>` : shown.map(distRow).join('');
  const more = document.getElementById('dist-more');
  more.hidden = named.length <= DIST_ROWS;
  more.textContent = _distAll ? `只顯示前 ${DIST_ROWS} 個` : `顯示全部 ${named.length} 個`;
}

/** 每一檔: weight now, with a mark at what it was by cost. Bars scale to the heaviest so small ones stay visible. */
function heldView() {
  const { rows, split } = _pf;
  const scale = Math.max(...rows.map(r => Math.max(r.weight, r.cost_weight)));
  const total = split.tw + split.us;
  return {
    hint: `${split.tw && split.us ? `台股 ${weightText(split.tw / total * 100)}、美股 ${weightText(split.us / total * 100)}。` : ''}細線是照買進成本算的比重：長條超過細線，代表漲得比別檔多、變重了。`,
    rows: rows.map(r => {
      const drift = r.weight - r.cost_weight;
      return {
        name: `<span class="pf-sym">${symLinkHTML(r.symbol)}</span>${levelTag(r.level)}`,
        value: weightText(r.weight),
        width: r.weight / scale * 100,
        parts: [{ share: 100, color: 'var(--lt-direct)' }],
        mark: r.cost_weight / scale * 100,
        sub: `${fmtTWD(r.value)}・照成本 ${weightText(r.cost_weight)}${Math.abs(drift) >= 0.1 ? `（變${drift > 0 ? '重' : '輕'} ${Math.abs(drift).toFixed(1)}）` : ''}`,
      };
    }),
  };
}

/** 拆開 ETF: each company, held directly plus through ETFs. etfOnly: only the ETF money, ranked by it. */
function companyView(etfOnly) {
  if (!_lt) return { empty: '查 ETF 成分股中...' };
  const p = _lt;
  const missing = p.unresolved.length ? `查不到 ${p.unresolved.map(s => escapeHtml(symCode(s))).join('、')} 的成分股，先當成一檔算。` : '';
  if (!p.etfs.length && etfOnly) return { empty: missing || '沒有持有 ETF' };

  // Source colors: direct, then each ETF in size order (cycling)
  const colors = new Map([['direct', 'var(--lt-direct)'], ...p.etfs.map((e, i) => [e.symbol, `var(--lt-${i % 6})`])]);
  const rows = p.rows
    .map(r => ({ r, value: etfOnly ? r.from_etf : r.value, weight: etfOnly ? r.etf_weight : r.weight }))
    .filter(x => x.value > 0)
    .sort((x, y) => (x.r.lumped - y.r.lumped) || (y.value - x.value)); // the ETF view ranks by ETF money
  const scale = Math.max(...rows.map(x => x.value));
  return {
    hint: [p.etfs.length ? `${etfOnly ? `只看 ETF 裡的 ${fmtTWD(p.etf_total)}` : 'ETF 裡的和直接買的合在一起'}。Yahoo 只有各 ETF 的前十大，其餘算「其他成分股」。`
      : missing ? '' : '沒有持有 ETF。同一家公司的不同代號（例如 TSM 和 2330）會合在一起。', missing].filter(Boolean).join('<br>'),
    legend: p.etfs.length ? [...(etfOnly ? [] : [[colors.get('direct'), '直接持有']]),
      ...p.etfs.map(e => [colors.get(e.symbol), `${stockText(e.symbol)}（前十大佔 ${weightText(e.listed * 100)}）`])] : [],
    rows: rows.map(({ r, value, weight }) => companyRow(r, { value, weight, width: value / scale * 100, etfOnly, colors })),
  };
}

function companyRow(r, { value, weight, width, etfOnly, colors }) {
  const sources = (etfOnly || !(r.direct > 0) ? [] : [['direct', r.direct]])
    .concat(Object.entries(r.via).sort((x, y) => y[1] - x[1]));
  const badge = r.lumped ? ''
    : etfOnly && r.direct > 0 ? `<span class="lt-badge lt-badge-direct" title="另外直接持有 ${fmtTWD(r.direct)}">也有直接買</span>`
      : !etfOnly && !(r.direct > 0) ? '<span class="lt-badge">只在 ETF 裡</span>' : '';
  // Held directly under another listing (TSM for 2330): name every listing held
  const heldElsewhere = r.held_as.some(s => s !== r.key);
  const srcText = (src) => (src === 'direct' ? `直接${heldElsewhere ? ` ${r.held_as.map(symCode).join('＋')}` : ''}` : symCode(src));
  const name = r.lumped ? `<span class="pf-sym">${escapeHtml(r.name)}</span>`
    : r.held_as.includes(r.key) ? `<span class="pf-sym">${symLinkHTML(r.key)}</span>`
      : `<span class="pf-sym">${stockHTML(r.key, r.name)}</span>`;
  return {
    last: r.lumped,
    name: name + badge + (etfOnly ? '' : levelTag(r.level)),
    value: weightText(weight),
    width,
    parts: sources.map(([src, v]) => ({ share: v / value * 100, color: colors.get(src) })),
    // One source: its name is enough, the amount is the row's
    sub: `${fmtTWD(value)}${r.from_etf > 0 ? `：${sources.map(([src, v]) =>
      `<span class="lt-src" style="--c:${colors.get(src)}">${escapeHtml(srcText(src))}${sources.length > 1 ? ` ${fmtTWD(v)}` : ''}</span>`).join(' ')}` : ''}`,
  };
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'toggle-dist-all': () => toggleDistAll(),
  'dist-mode': () => onDistMode(),
});
