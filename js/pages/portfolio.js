// 股票 › 分析。

const MKT = { TW: { cls: 'tw', short: '台' }, US: { cls: 'us', short: '美' } };
const CONCENTRATION = { warn: ['偏高', 'risk-warn'], danger: ['高度集中', 'risk-danger'] };

/** 分析: numbers come from /api/stocks/portfolio (js/server/portfolio.js); this only renders. */
async function loadPortfolioAnalysis() {
  loadLookThrough(); // separate: it needs the Yahoo proxy and can fail on its own
  loadStressTest();
  try {
    const p = await api('/api/stocks/portfolio');
    if (!p) {
      document.getElementById('pf-weights').innerHTML = '<div class="empty-state">尚無持股（或還沒抓到報價）</div>';
      return;
    }
    renderPortfolioStats(p);
    renderPortfolioWeights(p.rows);
  } catch (err) {
    showToast('載入分析失敗: ' + err.message, 'error');
  }
}

function renderPortfolioStats(p) {
  const top = p.rows[0];
  setStat('pf-top', `<span class="${top.level ? CONCENTRATION[top.level][1] : ''}">${top.weight.toFixed(1)}%</span>`,
    `${escapeHtml(stockText(top.symbol))}${p.rows.length > 3 ? ` · 前 3 大 ${p.top3.toFixed(1)}%` : ''}`);
  setStat('pf-effective', `${p.effective.toFixed(1)} 檔`, `實際持有 ${p.rows.length} 檔；越小越集中`);
  const usdTotal = p.usd.stock + (p.usd.cash || 0);
  document.getElementById('pf-usd-card').hidden = !(usdTotal > 0); // no US stock or USD cash
  setStat('pf-usd', p.usd.pct == null ? '--' : `${p.usd.pct.toFixed(1)}%`,
    `淨資產中美金計價的比例<br>美股 ${fmtTWD(p.usd.stock)}${p.usd.cash == null ? '（尚無快照，只算股票）' : ` ＋ 美金現金 ${fmtTWD(p.usd.cash)}`}<br>台幣升值 1% ≈ ${fmtPL(-usdTotal / 100)}`);
  const d = p.dividends;
  setStat('pf-div', fmtTWD(d.ttm), d.ttm > 0 ? `月均 ${fmtTWD(d.ttm / 12)} · 殖利率 ${fmtYield(d.yield_cost)}` : '近 12 個月沒有股利紀錄');
}

/** 股市大跌時 (/api/profile/stress): each drop's hit to net worth, against the drop the user can take (AI 分析 › 關於你). */
async function loadStressTest() {
  let st = null;
  try {
    st = await api('/api/profile/stress');
  } catch (err) { /* the card just stays hidden */ }
  const card = document.getElementById('stress-card');
  card.hidden = !st;
  if (!st) return;
  const max = st.max_drawdown;
  // Scale so the biggest drop and the user's limit both fit
  const scale = Math.max(st.drops.at(-1).nw_pct, max || 0) * 1.15;
  const mark = max ? `<span class="stress-mark" style="left:${max / scale * 100}%" title="你能接受的跌幅 ${max}%"></span>` : '';
  document.getElementById('stress-rows').innerHTML = st.drops.map((d) => `
    <div class="stress-row${d.over ? ' over' : ''}">
      <div class="stress-label">股市跌 ${d.drop}%</div>
      <div class="stress-track"><span class="stress-fill" style="width:${d.nw_pct / scale * 100}%"></span>${mark}</div>
      <div class="stress-value">淨資產 <strong class="negative">−${d.nw_pct.toFixed(1)}%</strong><span class="stress-sub">少 ${fmtWan(d.loss)}，剩 ${fmtWan(d.remaining)}${d.over ? ` · 超過你能接受的 ${max}%` : ''}</span></div>
    </div>`).join('');

  const hints = [max
    ? `細線是你能接受的跌幅（淨資產 −${max}%）。`
    : '到 <a href="#ai" onclick="goToTab(\'llm\'); return false">AI 分析 › 關於你</a> 填「可接受的最大跌幅」，這裡會標出超過的情境。'];
  if (st.big.length) {
    const list = st.big.map(bigExpenseLabel).join('、');
    hints.push(`${st.years} 年內的大筆支出：${list}。` + (
      st.cash == null ? ''
        : st.shortfall > 0 ? `現金 ${fmtWan(st.cash)}，不夠的 ${fmtWan(st.shortfall)} 得從股票來；如果那時剛好股市跌 ${st.sale_drop}%，要賣掉跌前價值約 ${fmtWan(st.sale_at_drop)} 的股票才湊得到。`
          : '現金就夠付，股市大跌也不用被迫賣股。'));
  }
  document.getElementById('stress-hint').innerHTML = hints.join('<br>');
}

/** Bar = weight now, tick = weight at cost; bars scale to the heaviest so small ones stay visible. */
function renderPortfolioWeights(rows) {
  const scale = Math.max(...rows.map(r => Math.max(r.weight, r.cost_weight)));
  document.getElementById('pf-weights').innerHTML = rows.map(r => {
    const mkt = MKT[r.market] || MKT.US;
    const flag = CONCENTRATION[r.level];
    const drift = r.weight - r.cost_weight;
    const sub = [
      `成本時 ${r.cost_weight.toFixed(1)}%${Math.abs(drift) >= 0.1 ? ` <span class="${plClass(drift)}">${drift > 0 ? '↑' : '↓'}${Math.abs(drift).toFixed(1)}</span>` : ''}`,
      `損益 <span class="${plClass(r.pl)}">${fmtPL(r.pl)}${r.pl_percent ? ` (${fmtPct(r.pl_percent)})` : ''}</span>`,
      r.yield_cost != null ? `殖利率 ${fmtYield(r.yield_cost)}` : '',
    ].filter(Boolean).join(' · ');
    return `<div class="pf-row pf-mkt-${mkt.cls}">
      <div class="pf-row-head">
        <span class="pf-sym">${symLinkHTML(r.symbol)}</span>
        <span class="pf-mkt">${mkt.short}</span>
        ${flag ? `<span class="pf-flag ${flag[1]}">${flag[0]}</span>` : ''}
        <span class="pf-weight">${r.weight.toFixed(1)}%</span>
      </div>
      <div class="pf-bar" aria-hidden="true">
        <span class="source-bar cat-track"><span style="width:${r.weight / scale * 100}%"></span></span>
        <span class="pf-bar-cost" style="left:${r.cost_weight / scale * 100}%"></span>
      </div>
      <div class="pf-row-sub">${sub}</div>
    </div>`;
  }).join('');
}

// ---- 穿透持股: numbers from /api/stocks/lookthrough (js/server/lookthrough.js); this only renders.

const LT_ROWS = 15; // rows shown before 顯示全部
let _lt = null;
let _ltMode = 'all'; // 'all' | 'etf'
let _ltAll = false;
try { if (localStorage.getItem('lookThroughMode') === 'etf') _ltMode = 'etf'; } catch (e) { /* ignore */ }

async function loadLookThrough() {
  try {
    _lt = await api('/api/stocks/lookthrough');
  } catch (err) {
    _lt = null;
    ['lt-compare', 'lt-legend', 'lt-hint'].forEach(id => { document.getElementById(id).innerHTML = ''; });
    document.getElementById('lt-rows').innerHTML = `<div class="empty-state">查不到 ETF 成分股：${escapeHtml(err.message)}</div>`;
    document.getElementById('lt-more').hidden = true;
    return;
  }
  renderLookThrough();
}

function setLookThroughMode(mode) {
  _ltMode = mode;
  try { localStorage.setItem('lookThroughMode', mode); } catch (e) { /* ignore */ }
  renderLookThrough();
}

function toggleLookThroughAll() {
  _ltAll = !_ltAll;
  renderLookThrough();
}

function renderLookThrough() {
  document.querySelectorAll('#lt-card [data-lt-mode]').forEach(b => b.classList.toggle('active', b.dataset.ltMode === _ltMode));
  const box = document.getElementById('lt-rows');
  const more = document.getElementById('lt-more');
  const p = _lt;
  if (!p) {
    box.innerHTML = '<div class="empty-state">尚無持股（或還沒抓到報價）</div>';
    more.hidden = true;
    return;
  }
  const etfMode = _ltMode === 'etf';
  const pct = (w) => `${w.toFixed(1)}%`;
  // Source colors: direct, then each ETF in size order (cycling)
  const colors = new Map([['direct', 'var(--lt-direct)'], ...p.etfs.map((e, i) => [e.symbol, `var(--lt-${i % 6})`])]);
  const ltColor = (src) => colors.get(src) || 'var(--lt-5)';

  // Before → after
  const a = p.after;
  const item = (label, before, after, cls = '') => `<div class="lt-compare-item">
    <div class="lt-compare-label">${label}</div>
    <div class="lt-compare-value"><span>${before}</span><span class="lt-arrow">→</span><span class="${cls}">${after}</span></div>
  </div>`;
  const topFlag = a && CONCENTRATION[a.top.level];
  document.getElementById('lt-compare').innerHTML = p.etfs.length && a ? [
    item('最大單一持股（穿透前 → 後）', `${escapeHtml(stockText(p.before.top.symbol))} ${pct(p.before.top.weight)}`,
      `${escapeHtml(stockText(a.top.symbol))} ${pct(a.top.weight)}`, topFlag ? topFlag[1] : ''),
    item('等效持股（穿透前 → 後）', `${p.before.effective.toFixed(1)} 檔`, `${a.effective.toFixed(1)} 檔`),
  ].join('') : '';

  const hints = [];
  if (!p.etfs.length) hints.push('目前沒有持有 ETF，穿透結果跟上面的持股權重一樣。');
  else {
    hints.push(etfMode
      ? `只拆 ETF 的 ${fmtTWD(p.etf_total)}：這些 ETF 合起來等於押在哪些公司。「另有直接持有」表示你也自己買了這檔。`
      : `ETF ${fmtTWD(p.etf_total)} 拆成成分股，再加上直接持有的 ${fmtTWD(p.direct_total)}。長條顏色是這筆錢的來源。`);
    hints.push('Yahoo 只提供各 ETF 的前十大持股，其餘歸在「其他成分股」，等效持股不計這一列。');
  }
  if (p.unresolved.length) hints.push(`查不到 ${p.unresolved.map(s => escapeHtml(symCode(s))).join('、')} 的成分股，暫以本身計算。`);
  document.getElementById('lt-hint').innerHTML = hints.join('<br>');

  const legend = (etfMode ? [] : [['direct', '直接持有']])
    .concat(p.etfs.map(e => [e.symbol, `${stockText(e.symbol)}（前十大佔 ${pct(e.listed * 100)}）`]));
  document.getElementById('lt-legend').innerHTML = p.etfs.length ? legend.map(([src, label]) =>
    `<span class="legend-item"><span class="legend-dot" style="background:${ltColor(src)}"></span>${escapeHtml(label)}</span>`).join('') : '';

  const rows = p.rows
    .map(r => ({ r, value: etfMode ? r.from_etf : r.value, weight: etfMode ? r.etf_weight : r.weight }))
    .filter(x => x.value > 0)
    .sort((x, y) => (x.r.lumped - y.r.lumped) || (y.value - x.value)); // the ETF view ranks by ETF money
  if (!rows.length) {
    box.innerHTML = '<div class="empty-state">沒有持有 ETF</div>';
    more.hidden = true;
    return;
  }
  const named = rows.filter(x => !x.r.lumped);
  const shown = (_ltAll ? named : named.slice(0, LT_ROWS)).concat(rows.filter(x => x.r.lumped));
  const scale = Math.max(...rows.map(x => x.value));

  box.innerHTML = shown.map(({ r, value, weight }) => {
    const sources = (etfMode || !(r.direct > 0) ? [] : [['direct', r.direct]])
      .concat(Object.entries(r.via).sort((x, y) => y[1] - x[1]));
    const isStock = !r.lumped;
    const ltName = isStock ? stockName(r.key, r.name) : '';
    const mkt = MKT[r.market];
    const flag = etfMode ? null : CONCENTRATION[r.level];
    let badge = '';
    if (isStock && etfMode && r.direct > 0) badge = `<span class="lt-badge lt-badge-direct" title="另外直接持有 ${fmtTWD(r.direct)}">另有直接持有</span>`;
    else if (isStock && !etfMode && r.from_etf > 0 && !(r.direct > 0)) badge = '<span class="lt-badge">僅 ETF</span>';
    // Held directly under another listing (TSM for 2330): name every listing held
    const heldElsewhere = r.held_as.some(s => s !== r.key);
    const srcText = (src) => (src === 'direct' ? `直接${heldElsewhere ? ` ${r.held_as.map(symCode).join('＋')}` : ''}` : symCode(src));
    const sub = sources.map(([src, v]) =>
      `<span class="lt-src" style="--c:${ltColor(src)}">${escapeHtml(srcText(src))} ${fmtTWD(v)}</span>`).join(' · ');
    return `<div class="pf-row${mkt ? ` pf-mkt-${mkt.cls}` : ''}">
      <div class="pf-row-head">
        <span class="pf-sym">${escapeHtml(isStock ? symCode(r.key) : r.name)}</span>
        ${mkt ? `<span class="pf-mkt">${mkt.short}</span>` : ''}
        ${isStock && ltName ? `<span class="sym-name" title="${escapeAttr(ltName)}">${escapeHtml(ltName)}</span>` : ''}
        ${badge}
        ${flag ? `<span class="pf-flag ${flag[1]}">${flag[0]}</span>` : ''}
        <span class="pf-weight">${pct(weight)}</span>
      </div>
      <div class="source-bar cat-track lt-stack" aria-hidden="true" style="width:${value / scale * 100}%">${sources.map(([src, v]) =>
        `<span style="width:${v / value * 100}%;background:${ltColor(src)}"></span>`).join('')}</div>
      <div class="pf-row-sub">${fmtTWD(value)}${r.from_etf > 0 ? `：${sub}` : r.kind === 'unresolved' ? '（查不到成分股）' : ''}</div>
    </div>`;
  }).join('');

  more.hidden = named.length <= LT_ROWS;
  more.textContent = _ltAll ? `只顯示前 ${LT_ROWS} 檔` : `顯示全部 ${named.length} 檔`;
}
