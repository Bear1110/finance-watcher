// 股票 › 損益（已實現損益）。

let _rplData = null; // cached realized P&L data
let _rplFilter = 'ALL'; // the market shown
let _rplMarketPick = 'ALL'; // the one the user picked: kept through a year with only one market
let _rplYear = 'ALL';
let _rplYears = [];

async function loadRealizedSummary() {
  try {
    const year = _rplYear;
    const data = await api('/api/transactions/summary' + (year === 'ALL' ? '' : '?year=' + year));
    if (year !== _rplYear) return; // another year was picked meanwhile: its own load draws it
    _rplData = data;
    // Year list comes from the server unfiltered, so keep it when a year is selected
    if (_rplYear === 'ALL' || _rplYears.length === 0) _rplYears = _rplData.years || [];
    renderRplYearButtons();
    renderRplMarketButtons();
    renderRealizedSummary();
  } catch (err) {
    showToast('載入已實現損益失敗: ' + err.message, 'error');
  }
}

function renderRplYearButtons() {
  const sel = document.getElementById('rpl-year-filter');
  sel.innerHTML = ['ALL', ..._rplYears].map(y => `<option value="${y}">${y === 'ALL' ? '全部年度' : y}</option>`).join('');
  segmentSelect(sel);
  sel.value = _rplYear;
}

/** 全部／台股／美股 only when both markets have sales or dividends: with one market 全部 is the same thing */
function renderRplMarketButtons() {
  const markets = new Set([...(_rplData.by_stock || []), ...(_rplData.dividends || [])].map(r => r.market));
  const sel = document.getElementById('rpl-market');
  const single = markets.size < 2;
  sel._seg.hidden = single; // the button row segmentSelect built at startup
  sel.value = _rplFilter = single ? 'ALL' : _rplMarketPick;
}

function filterRealizedYear(year) {
  _rplYear = year;
  loadRealizedSummary();
}

function filterRealizedPL(market) {
  _rplFilter = _rplMarketPick = market;
  renderRealizedSummary();
}

/** 勝率、獲利因子、平均賺／平均賠、每筆期望值: how big the wins are next to the losses, not just how many. */
function renderTradeQuality(ts) {
  setStat('rpl-winrate',
    ts.trades ? `${ts.win_rate.toFixed(1)}%` : '--',
    `${ts.trades} 筆：勝 ${ts.wins} / 負 ${ts.losses}${ts.flat ? ' / 平 ' + ts.flat : ''}`);
  const any = ts.wins || ts.losses; // only flat trades (or none): nothing to compare
  // Profit factor: < 1 loses money overall, 1–1.5 thin, ≥ 2 strong
  const pf = ts.profit_factor;
  const pfCls = pf < 1 ? 'negative' : pf >= 2 ? 'positive' : '';
  setStat('rpl-pf',
    !any ? '--' : pf == null ? '<span class="positive">無虧損</span>' : `<span class="${pfCls}">${pf.toFixed(2)}</span>`,
    !any ? '' : ts.losses ? `總賺 ${fmt(ts.gross_profit)} ÷ 總賠 ${fmt(ts.gross_loss)}` : '還沒有賠錢的交易');
  const win = ts.wins ? `<span class="positive">+${fmt(ts.avg_win)}</span>` : '--';
  const loss = ts.losses ? `<span class="negative">−${fmt(ts.avg_loss)}</span>` : '--';
  setStat('rpl-payoff',
    any ? `${win} <span class="text-muted">/</span> ${loss}` : '--',
    ts.payoff != null ? `賺賠比 ${ts.payoff.toFixed(2)}${ts.payoff < 1 ? '：平均賺的比賠的少' : ''}` : '');
  setStat('rpl-exp',
    ts.trades ? plSpan(ts.expectancy, fmtPL) : '--',
    ts.trades ? '平均每筆賣出（NT$）' : '');
}

function renderRealizedSummary() {
  if (!_rplData) return;

  const allStocks = _rplData.by_stock || [];
  const stocks = _rplFilter === 'ALL' ? allStocks : allStocks.filter(s => s.market === _rplFilter);

  // Recalculate stats for filtered data
  let totalPLTwd = 0, totalCostTwd = 0;
  let bestTrade = null, worstTrade = null;

  // We need the exchange rate for USD→TWD conversion
  const rate = _rplData.overall?.usd_twd_rate || 32;

  stocks.forEach(s => {
    const plTwd = toTWD(s.total_realized_pl, s.currency, rate);
    totalPLTwd += plTwd;
    totalCostTwd += toTWD(s.total_cost, s.currency, rate);

    // null: every sale of this stock had no real cost (配股), so there is no % to compare
    if (s.best_trade_pct != null && (!bestTrade || s.best_trade_pct > bestTrade.pct)) {
      bestTrade = { symbol: s.symbol, pct: s.best_trade_pct };
    }
    if (s.worst_trade_pct != null && (!worstTrade || s.worst_trade_pct < worstTrade.pct)) {
      worstTrade = { symbol: s.symbol, pct: s.worst_trade_pct };
    }
  });

  // Per-trade figures for the selected market (js/server/stocks.js tradeStats)
  const ts = _rplData.trade_stats[_rplFilter];

  // Render stats cards
  const totalPct = totalCostTwd > 0 ? (totalPLTwd / totalCostTwd) * 100 : 0;
  setStat('rpl-total',
    plSpan(totalPLTwd), `報酬率 ${plSpan(totalPct, fmtPct)}`);
  renderTradeQuality(ts);

  const divTwd = (_rplData.dividends || [])
    .filter(d => _rplFilter === 'ALL' || d.market === _rplFilter)
    .reduce((sum, d) => sum + toTWD(d.total, d.currency, rate), 0);
  setStat('rpl-div', divTwd ? `<span class="positive">${fmtTWD(divTwd)}</span>` : '--');
  const withDiv = totalPLTwd + divTwd;
  setStat('rpl-total-div', plSpan(withDiv), '已實現損益 ＋ 股利');
  if (bestTrade) {
    const worst = worstTrade ? ` · 最差 ${escapeHtml(stockText(worstTrade.symbol))} ${plSpan(worstTrade.pct, fmtPct)}` : '';
    setStat('rpl-best', plSpan(bestTrade.pct, fmtPct), escapeHtml(stockText(bestTrade.symbol)) + worst);
  } else {
    setStat('rpl-best', '--');
  }

  // Render table
  const tbody = document.getElementById('rpl-stock-body');
  if (stocks.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-state">此分類無已實現損益紀錄</td></tr>';
    document.getElementById('rpl-stock-total-pl').textContent = '--';
    document.getElementById('rpl-stock-avg-return').textContent = '--';
    return;
  }

  tbody.innerHTML = stocks.map(s => {
    const fc = s.currency === 'TWD' ? fmtTWD : fmtUSD;
    return `
      <tr>
        <td>${symLinkHTML(s.symbol, true)}</td>
        <td>${s.market === 'TW' ? '台股' : '美股'}</td>
        <td>${s.total_trades}</td>
        <td>${fmt(s.total_shares_sold)}</td>
        <td>${fc(s.total_revenue)}</td>
        <td>${fc(s.total_cost)}</td>
        <td class="${plClass(s.total_realized_pl)}"><strong>${fc(s.total_realized_pl)}</strong></td>
        <td class="${plClass(s.avg_return_pct)}">${fmtPct(s.avg_return_pct)}</td>
        <td class="${plClass(s.best_trade_pct)}">${fmtPct(s.best_trade_pct)}</td>
        <td class="${plClass(s.worst_trade_pct)}">${fmtPct(s.worst_trade_pct)}</td>
      </tr>
    `;
  }).join('');

  // Footer totals
  document.getElementById('rpl-stock-total-pl').innerHTML =
    `<strong class="${plClass(totalPLTwd)}">${fmtTWD(totalPLTwd)}</strong>`;

  document.getElementById('rpl-stock-avg-return').innerHTML =
    `<strong class="${plClass(totalPct)}">${fmtPct(totalPct)}</strong>`;
}
