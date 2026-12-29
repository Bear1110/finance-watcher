// 收支頁的「跟平常比／跟去年同期比」和歷年分類支出（計算在 js/server/spending.js）。

import { catDisplay, catLabel, changePct, escapeAttr, escapeHtml, fmt, fmtNum, fmtTWD, mdText, rateText } from '../ui/core.js';

/** 平常 of a category as text: NT$ 6,000～8,000, or one amount when the middle half is flat. */
export function usualRange(b) {
  return Math.round(b.low) === Math.round(b.high) ? fmtTWD(b.median) : `${fmtTWD(b.low)}～${fmt(b.high)}`;
}

/** The ⓘ of「跟過去的自己比」, from the thresholds spending.js uses (ins.rules). */
function insightTip(ins) {
  const r = ins.rules;
  return ins.month
    ? `平常＝前 ${r.base_months} 個月（記帳還不到 ${r.base_months} 個月就用已有的月份）每個月花多少的中位數，範圍是中間一半的月份。\n`
      + `高於平常＝超過範圍的高點，而且比中位數多 ${r.high_pct}%、多 NT$${fmtNum(r.high_min)} 以上；連續偏高＝連續幾個月都超過範圍的高點、多 NT$${fmtNum(r.high_min)} 以上。`
      + '只看經常花的分類（至少 2/3 的月份有花）；偶爾才花的（送禮、醫療）不判斷高低。'
      + `去年同一個月也花了差不多（${r.yearly_pct}% 以上）的，算每年這時候的固定費用（稅金、保費），不算高於平常。\n`
      + '有 #標籤 的紀錄（旅行、專案）算一次性支出：不算進平常，另外列出。'
    : '跟去年同一段日期比（今年還沒過完時只比到今天）。\n'
      + '工作收入＝薪資＋獎金；股利這類不一定每年都有的收入不算。\n'
      + '有 #標籤 的紀錄（旅行、專案）算一次性支出：不拿來比，另外列出。\n'
      + '全年預估＝今年已經花的＋已先記的未來支出（都含 #標籤）＋剩下的天數照今年平均每天花的（不含 #標籤）。';
}
const ymText = (ym) => `${ym.slice(0, 4)}/${Number(ym.slice(5, 7))}`;
const insightCat = (c) => `<strong>${escapeHtml(catDisplay(c.category))}</strong>`;
const tagLink = (tag) => `<span class="e-tag" data-tag="${escapeAttr(tag)}" data-action="search-tag" title="看這個標籤的所有紀錄">${escapeHtml(tag)}</span>`;

/** 「跟過去的自己比」: a few sentences for the period (each { level, html }), the years table under them. */
export function renderInsights(ins) {
  const card = document.getElementById('exp-insight-card');
  card.hidden = !ins || !ins.history.years.some(y => y.income || y.expense);
  if (card.hidden) return;
  const h3 = document.getElementById('exp-insight-title').parentElement;
  h3.title = insightTip(ins);
  document.getElementById('exp-insight-title').textContent = ins.month ? '跟平常比 ⓘ' : '跟去年同期比 ⓘ';
  document.getElementById('exp-insight-meta').textContent = ins.month
    ? (ins.base ? `平常＝${ymText(ins.base.from)}～${ymText(ins.base.to)}` : '')
    : (ins.prev ? `${ins.prev.from.slice(0, 4)}/${mdText(ins.prev.from)}～${mdText(ins.prev.to)}` : '');
  const items = ins.month ? monthInsights(ins) : yearInsights(ins);
  if (ins.totals.vague) {
    const v = ins.totals.vague;
    items.push({ level: 'warn', cat: v.category, html: `「其他支出」和未分類佔支出 ${v.pct.toFixed(0)}%（${fmtTWD(v.amount)}），比較時看不出錢花在哪；點這行看「${escapeHtml(catLabel(v.category))}」的紀錄，可以改成更明確的分類` });
  }
  if (ins.tags.length) {
    items.push({ level: 'info', html: `一次性（#標籤）不拿來比：${ins.tags.slice(0, 3).map(t => `${tagLink(t.tag)} ${fmtTWD(t.amount)}`).join('、')}${ins.tags.length > 3 ? ` 等 ${ins.tags.length} 個` : ''}` });
  }
  document.getElementById('exp-insight-list').innerHTML = items.map(i => i.cat == null
    ? `<li class="insight insight-${i.level}"><span>${i.html}</span></li>`
    : `<li class="insight insight-${i.level} insight-link" role="button" tabindex="0" data-cat="${escapeAttr(i.cat)}" data-action="show-category" data-keydown="enter-clicks" title="看這個分類的紀錄"><span>${i.html}</span></li>`).join('');
  renderSpendingHistory(ins.history);
}

/** A month against 平常: the month so far, the categories above it, runs above it, yearly bills. */
function monthInsights(ins) {
  if (!ins.base) return [{ level: 'info', html: '記帳滿 3 個月後，這裡會比較每個分類和你平常一個月花多少。' }];
  const rows = ins.categories.filter(c => c.base);
  const so = ins.days ? `到目前 ${fmtTWD(ins.totals.plain)}，平常一個月約 ${fmtTWD(ins.base.total_median)}（已過 ${ins.days.done}／${ins.days.total} 天）`
    : `花了 ${fmtTWD(ins.totals.plain)}，平常一個月約 ${fmtTWD(ins.base.total_median)}`;
  const out = [{ level: 'info', html: `這個月${so}` }];
  out.push(...rows.filter(c => c.high).map(c => ({
    level: 'warn', cat: c.category,
    html: `${insightCat(c)} ${fmtTWD(c.plain)}，平常 ${usualRange(c.base)}${c.streak ? `；已經連續 ${c.streak} 個月偏高` : ''}`,
  })));
  for (const c of rows.filter(c => !c.high && c.streak)) {
    const upTo = c.streak_to === ins.from.slice(0, 7) ? '' : `到 ${Number(c.streak_to.slice(5))} 月`;
    out.push({ level: 'warn', cat: c.category, html: `${insightCat(c)} ${upTo}已經連續 ${c.streak} 個月比平常多（這個月目前 ${fmtTWD(c.plain)}，平常 ${usualRange(c.base)}）` });
  }
  for (const c of rows.filter(c => c.yearly)) {
    out.push({ level: 'info', cat: c.category, html: `${insightCat(c)} ${fmtTWD(c.plain)} 比平常多，但去年 ${ins.month} 月也有 ${fmtTWD(c.yearly)}，看起來是每年這時候的固定費用` });
  }
  if (out.length === 1) out.push({ level: 'ok', html: ins.in_progress ? '到目前為止，各分類都在平常的範圍內' : '各分類都在平常的範圍內' });
  return out;
}

/** A year against the same days of last year (spending.js): spending vs work income, the categories that moved most and why. */
function yearInsights(ins) {
  const t = ins.totals;
  if (ins.prev.empty) {
    return [{ level: 'info', html: ins.in_progress ? `${ins.year - 1} 年同期沒有紀錄，明年起就能跟今年比。` : `${ins.year - 1} 年沒有紀錄可以比。` }];
  }
  const out = [];
  if (ins.prev.partial) out.push({ level: 'info', html: `${ins.year - 1} 年從 ${mdText(ins.prev.first)} 才開始記，比較只供參考` });
  let line = `支出${t.tagged ? '（不含 #標籤）' : ''} ${fmtTWD(t.plain)}，去年同期 ${fmtTWD(t.prev_plain)}（${changePct(t.plain_change)}）`;
  if (t.work_change != null) line += `；工作收入 ${changePct(t.work_change)}`;
  out.push({ level: 'info', html: line });
  if (t.projected_change != null) {
    out.push({ level: 'info', html: `${t.tagged ? '含 #標籤，' : ''}全年預估 ${fmtTWD(t.projected)}：已花 ${fmtTWD(t.expense)}，${t.planned ? `已先記的未來支出 ${fmtTWD(t.planned)}，` : ''}剩下 ${ins.days.left} 天約 ${fmtTWD(t.projected_rest)}；去年全年 ${fmtTWD(t.prev_year)}（${changePct(t.projected_change)}）` });
  }
  if (t.creep) out.push({ level: 'warn', html: `支出增加得比工作收入快（${changePct(t.plain_change)} 對 ${changePct(t.work_change)}）` });
  const bigger = (a, b) => Math.abs(b.plain - b.prev) - Math.abs(a.plain - a.prev);
  for (const c of ins.categories.filter(c => c.move === 'up').sort(bigger).slice(0, 3)) {
    const why = c.why === 'count' ? `，主要是次數變多（${c.prev_count} → ${c.plain_count} 筆）`
      : c.why === 'price' ? `，主要是每筆變貴（平均 ${fmtTWD(c.prev / c.prev_count)} → ${fmtTWD(c.plain / c.plain_count)}）` : '';
    out.push({ level: 'warn', cat: c.category, html: c.prev
      ? `${insightCat(c)} 多了 ${fmtTWD(c.plain - c.prev)}（${changePct(c.change)}）${why}`
      : `${insightCat(c)} 去年同期沒有，今年 ${fmtTWD(c.plain)}` });
  }
  if (ins.prev.counts_comparable === false && ins.categories.some(c => c.move === 'up' && c.prev)) {
    out.push({ level: 'info', html: '今年和去年記的筆數差很多（例如有些月份整月記成一筆），所以不比次數和每筆金額' });
  }
  const down = ins.categories.filter(c => c.move === 'down').sort(bigger).slice(0, 2);
  if (down.length) out.push({ level: 'down', html: `減少：${down.map(c => `${insightCat(c)} ${changePct(c.change)}（−${fmtTWD(c.prev - c.plain)}）`).join('、')}` });
  if (!ins.categories.some(c => c.move)) out.push({ level: 'ok', html: `各分類都和去年同期差不多（增減都在 ${ins.rules.move_pct}% 或 NT$${fmtNum(ins.rules.move_min)} 以內）` });
  if (t.income > t.work && t.work > 0) {
    out.push({ level: 'info', html: `只看薪資＋獎金的儲蓄率 ${rateText(t.work_saving_rate)}${t.prev_work_saving_rate != null ? `（去年同期 ${rateText(t.prev_work_saving_rate)}）` : ''}` });
  }
  return out;
}

/** 歷年分類支出: each expense category per year (#標籤 included: it is what was spent), totals at the bottom. */
function renderSpendingHistory(h) {
  const details = document.getElementById('exp-history');
  details.hidden = h.years.length < 2 || !h.rows.length;
  if (details.hidden) return;
  const part = (y) => (y.partial_from ? `${mdText(y.partial_from)} 起` : y.partial_to ? `至 ${mdText(y.partial_to)}` : '');
  const head = h.years.map(y => `<th>${y.year}${part(y) ? `<small class="cell-sub">${part(y)}</small>` : ''}</th>`).join('');
  const row = (label, amounts, cls = '') => `<tr class="${cls}"><td>${label}</td>${amounts.map(v => `<td>${v ? fmt(v) : '-'}</td>`).join('')}</tr>`;
  document.getElementById('exp-history-table').innerHTML = `
    <table class="history-table num-table scroll-grid">
      <thead><tr><th>分類（NT$）</th>${head}</tr></thead>
      <tbody>
        ${h.rows.map(r => row(escapeHtml(catDisplay(r.category)), r.amounts)).join('')}
        ${row('支出合計', h.years.map(y => y.expense), 'total-row')}
        ${row('收入合計', h.years.map(y => y.income), 'total-row')}
      </tbody>
    </table>`;
}
