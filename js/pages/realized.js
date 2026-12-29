// 股票 › 損益（已實現損益＋股利）。數字都來自 js/server/stocks.js 的 summarizeRealized。

import { openStockModal } from './holdings.js';
import { onAction } from '../ui/actions.js';
import { fillYearFilter } from '../ui/controls.js';
import { api, escapeAttr, escapeHtml, fact, fmt, fmtCur, fmtPL, fmtPLCur, fmtPct, fmtWan, plSpan, recentDate, setStat, toast, signedWan } from '../ui/core.js';

import { stockText, symLinkHTML } from '../ui/stocks.js';
import { onRowOpen } from '../ui.js';

let _rplData = null;

/** The picked year's numbers. Also called after a trade is saved, wherever the user is. */
export async function loadRealized() {
  const sel = document.getElementById('rpl-year');
  const year = sel.value;
  try {
    const data = await api(`/api/transactions/summary${year ? `?year=${year}` : ''}`);
    if (sel.value !== year) return; // another year was picked meanwhile: its own load draws it
    _rplData = data;
  } catch (err) {
    toast('載入損益失敗: ' + err.message, 'error');
    return;
  }
  fillYearFilter(sel, _rplData.years, '全部年度');
  if (sel.value !== year) return loadRealized(); // that year's last record was deleted: back to 全部年度
  // 全部／台股／美股 only when both have something: with one market 全部 is the same thing
  const market = document.getElementById('rpl-market');
  const { TW, US } = _rplData.markets;
  market._seg.hidden = !TW.years.length || !US.years.length; // the button row segmentSelect built at startup
  if (market._seg.hidden) market.value = 'ALL';
  renderRealized();
}

const plNT = (v) => plSpan(v, x => fmtPLCur(x, 'TWD'));

function renderRealized() {
  if (!_rplData) return;
  const m = _rplData.markets[document.getElementById('rpl-market').value];
  setStat('rpl-total', m.trades ? plNT(m.realized) : '--',
    !m.trades ? '沒有賣出' : m.return_pct == null ? '' : `報酬率 ${plSpan(m.return_pct, fmtPct)}`);
  setStat('rpl-div', m.dividend_count ? plNT(m.dividends) : '--', m.dividend_count ? `${m.dividend_count} 筆` : '沒有股利');
  setStat('rpl-total-div', m.trades || m.dividend_count ? plNT(m.total) : '--');
  setStat('rpl-winrate', m.trades ? `${m.win_rate.toFixed(1)}%` : '--',
    m.trades ? `賣 ${m.trades} 筆：賺 ${m.wins}・賠 ${m.losses}${m.flat ? `・平 ${m.flat}` : ''}` : '');
  renderRealizedYears(m.years);
  renderTradeQuality(m);
  renderRealizedStocks();
}

/** 每年損益: a bar per year, tapped to pick that year for the page. */
function renderRealizedYears(years) {
  document.getElementById('rpl-years-card').hidden = years.length < 2;
  const picked = document.getElementById('rpl-year').value;
  const max = Math.max(...years.map(y => Math.abs(y.total))) || 1;
  document.getElementById('rpl-years').innerHTML = years.map(y => `
    <button type="button" class="cat-row rpl-year${y.year === picked ? ' active' : ''}" aria-pressed="${y.year === picked}" data-action="pick-realized-year" data-year="${y.year}">
      <strong>${y.year}</strong>
      <span class="source-bar cat-track" aria-hidden="true"><span style="width:${Math.abs(y.total) / max * 100}%;--cat-color:var(--${y.total < 0 ? 'down' : 'up'})"></span></span>
      <strong>${plSpan(y.total, fmtPL)}</strong>
      <span class="rpl-year-parts">${[y.trades ? `賣股 ${plSpan(y.realized, signedWan)}` : '', y.dividends ? `股利 ${plSpan(y.dividends, signedWan)}` : ''].filter(Boolean).join(' · ')}</span>
    </button>`).join('');
}

function pickRealizedYear(year) {
  const sel = document.getElementById('rpl-year');
  sel.value = sel.value === year ? '' : year;
  loadRealized();
}

/** 交易品質: how big the wins are next to the losses, not just how many (tradeStats). */
function renderTradeQuality(m) {
  document.getElementById('rpl-quality-card').hidden = !m.trades;
  if (!m.trades) return;
  document.getElementById('rpl-quality-hint').textContent = m.trades < 10
    ? `只有 ${m.trades} 筆賣出，一筆大的就會改變這些數字，先當參考。` : '賺的時候賺多少、賠的時候賠多少，比勝率更重要。';
  const side = (what, n, avg) => (n ? `平均${what} ${fmtWan(avg)}` : `沒有${what}的`);
  const which = (t) => `${escapeHtml(stockText(t.symbol))}・${recentDate(t.date)}`;
  document.getElementById('rpl-quality').innerHTML = [
    fact('賺賠比', m.payoff == null ? '--' : `${m.payoff.toFixed(2)} 倍`, `${side('賺', m.wins, m.avg_win)} / ${side('賠', m.losses, m.avg_loss)}`,
      '平均賺一筆的金額 ÷ 平均賠一筆的金額。&#10;小於 1 就是「賺小賠大」，勝率要很高才不會賠錢。'),
    fact('獲利因子', m.profit_factor == null ? '--' : m.profit_factor.toFixed(2),
      m.losses ? `總賺 ${fmtWan(m.gross_profit)} ÷ 總賠 ${fmtWan(m.gross_loss)}` : '還沒有賠錢的交易',
      '所有賺錢交易的總獲利 ÷ 所有賠錢交易的總虧損（Profit Factor）。&#10;小於 1 代表整體在賠錢；1～1.5 偏薄；2 以上算強。'),
    fact('平均每筆', plNT(m.expectancy), '每賣一筆平均賺或賠',
      '已實現損益 ÷ 賣出筆數（Expectancy，期望值）。&#10;正數才代表照這樣交易長期會賺。'),
    fact('最好的一筆', m.best ? plSpan(m.best.pct, fmtPct) : '--',
      m.best ? `${which(m.best)}${m.worst ? `<br>最差 ${plSpan(m.worst.pct, fmtPct)} ${which(m.worst)}` : ''}` : ''),
  ].join('');
}

// by_stock comes biggest gain first
const RPL_SORTS = {
  gain: () => 0,
  loss: (a, b) => a.realized_pl_twd - b.realized_pl_twd,
  recent: (a, b) => b.last_sold.localeCompare(a.last_sold),
};

/** 各股已實現損益: a row opens the 個股 window. */
function renderRealizedStocks() {
  if (!_rplData) return;
  const market = document.getElementById('rpl-market').value;
  const stocks = _rplData.by_stock.filter(s => market === 'ALL' || s.market === market)
    .sort(RPL_SORTS[document.getElementById('rpl-sort').value]);
  document.getElementById('rpl-stock-count').textContent = stocks.length ? `${stocks.length} 檔` : '';
  document.getElementById('rpl-stock-body').innerHTML = stocks.length ? stocks.map(s => {
    const cur = s.currency;
    return `
      <tr data-symbol="${escapeAttr(s.symbol)}">
        <td>${symLinkHTML(s.symbol, true)}</td>
        <td><strong>${plSpan(s.total_realized_pl, v => fmtPLCur(v, cur))}</strong>${cur === 'USD' ? `<span class="cell-sub">約台幣 ${signedWan(s.realized_pl_twd)}</span>` : ''}</td>
        <td>${s.avg_return_pct == null ? '--' : plSpan(s.avg_return_pct, fmtPct)}</td>
        <td>${s.total_trades} 次・${fmt(s.total_shares_sold)} 股</td>
        <td>${recentDate(s.last_sold)}</td>
        <td>${fmtCur(s.total_cost, cur)}</td>
        <td>${fmtCur(s.total_revenue, cur)}</td>
        <td>${s.worst_trade_pct != null ? `最好 ${plSpan(s.best_trade_pct, fmtPct)}<span class="cell-sub">最差 ${plSpan(s.worst_trade_pct, fmtPct)}</span>` : '--'}</td>
      </tr>`;
  }).join('') : '<tr><td colspan="8" class="empty-state">沒有賣出紀錄</td></tr>';
}

export function initRealized() {
  onRowOpen(document.getElementById('rpl-stock-body'), openStockModal, 'symbol');
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'pick-realized-year': (el) => pickRealizedYear(el.dataset.year),
  'render-realized': () => renderRealized(),
  'render-realized-stocks': () => renderRealizedStocks(),
  'load-realized': () => loadRealized(),
});
