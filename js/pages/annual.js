// 年度總覽：年度目標、淨資產、收支、投資、AI 回顧（報稅資料在 annual-tax.js；計算在 js/server/annual.js）。

import { renderAnnualTax } from './annual-tax.js';
import { onAction } from '../ui/actions.js';
import { GROWTH_PARTS } from '../ui/charts.js';
import { fillYearFilter } from '../ui/controls.js';
import { MASK, api, catDisplay, changePct, dayLabel, esc, fact, fmtNum, fmtPL, fmtPct, fmtTWD, fold, fullDate, localDateStr, plSpan, privacyOn, rateText, shortDate, toast } from '../ui/core.js';

import { undoToast } from '../ui/lists.js';
import { stockText } from '../ui/stocks.js';
import { guardSubmit, withBusy } from '../ui.js';

let _annualYear = 0; // the year on screen (0: not chosen yet)
export let _annualFacts = null; // the numbers on screen
let _annualGoals = []; // and its goals
const _annualDrafts = {}; // year -> a pasted reply not saved yet
/** A stored UTC 'YYYY-MM-DD HH:MM:SS' as a local date */
const savedAt = (s) => (s ? localDateStr(new Date(s.replace(' ', 'T') + 'Z')).replaceAll('-', '/') : '');

/** Draws the year's numbers, its prompt and its review; `year` omitted: the one on screen, else the default. */
export async function loadAnnual(year = _annualYear) {
  const body = document.getElementById('annual-body');
  const loading = document.getElementById('annual-loading');
  try {
    const [{ years, default: def }, reviews] = await Promise.all([api('/api/annual/years'), api('/api/annual/reviews')]);
    if (!years.includes(year)) year = def;
    const box = document.getElementById('annual-review');
    if (year !== _annualYear) { // a reply pasted for one year isn't saved as another's
      _annualDrafts[_annualYear] = box.value;
      box.value = _annualDrafts[year] || '';
    }
    _annualYear = year;
    const sel = document.getElementById('annual-year');
    fillYearFilter(sel, years.map(String), null);
    sel.value = String(year);
    renderAnnualReview(reviews);
    // The last year's numbers stay, faded, until the new ones are here: the page doesn't collapse and jump
    body.classList.add('is-loading');
    document.getElementById('annual-prompt').value = '';
    const shown = await api(`/api/annual/${year}`);
    if (year !== _annualYear) return; // another year was picked meanwhile
    showAnnual(shown);
    loading.hidden = true;
    body.hidden = false;
    body.classList.remove('is-loading');
  } catch (err) {
    if (year !== _annualYear) return;
    _annualFacts = null;
    body.hidden = true; // not another year's numbers under this one
    loading.hidden = false;
    loading.textContent = `載入失敗：${err.message}`;
  }
}

/** What the server gives for a year: its numbers, its goals and the prompt built from them. */
function showAnnual({ facts, goals, prompt }) {
  _annualGoals = goals;
  drawAnnual(facts);
  document.getElementById('annual-prompt').value = prompt;
}

/** Draws the year's cards; without `facts`, the ones on screen again (the privacy eye: at once, nothing worked out). */
export function drawAnnual(facts = _annualFacts) {
  _annualFacts = facts;
  renderAnnualGoals(facts);
  renderAnnualWorth(facts);
  renderAnnualCashflow(facts.cashflow);
  renderAnnualInvesting(facts);
  renderAnnualTax(facts);
  renderAnnualRecap(facts);
}

/** One bar row: a name, how much of the largest, the amount, and a line under it. */
const annualBar = (label, share, value, sub = '', color = 'series-expense') => `<div class="cat-row" style="--cat-color:var(--${color})">
    <span class="cat-name">${label}</span>
    <span class="source-bar cat-track" aria-hidden="true"><span style="width:${share * 100}%"></span></span>
    <span class="cat-amt">${value}</span>${sub ? `<span class="cat-sub">${sub}</span>` : ''}
  </div>`;
const annualRank = (bars) => (bars.length ? `<div class="cat-rank annual-parts">${bars.join('')}</div>` : '');

// A goal's words are the AI's: its amounts are hidden too in privacy mode (not a year, a date or a percent)
const goalText = (s) => esc(privacyOn() ? s.replace(/(\$\s*)\d[\d,.]*/g, `$1${MASK}`).replace(/\d[\d,.]*(?=\s*[千萬億元])|\d{1,3}(?:,\d{3})+|\d{5,}/g, MASK) : s);
const GOAL_TAGS = { missed: 'tag-warn', not_yet: 'tag-plain', unknown: 'tag-plain' };

/** 年度目標: the ones set in last year's review, each with this year's number or a box to tick. */
function renderAnnualGoals({ year, current }) {
  const goals = _annualGoals;
  document.getElementById('annual-goals-card').hidden = !goals.length;
  document.getElementById('annual-goals-meta').textContent = `${goals.filter(g => g.met).length}／${goals.length} ${current ? '目前達標' : '達成'} · 訂在 ${year - 1} 年的回顧`;
  const num = (g, v) => (g.unit === 'pct' ? rateText(v) : fmtTWD(v));
  document.getElementById('annual-goals').innerHTML = goals.map((g, i) => {
    if (g.metric === 'manual') {
      return `<label class="rec-row annual-goal"><input type="checkbox" data-change="tick-annual-goal" data-i="${i}"${g.done ? ' checked' : ''}>
        <span class="rec-main"><span class="rec-name">${goalText(g.text)}</span><span class="rec-when">做到了就自己勾</span></span></label>`;
    }
    return `<div class="rec-row annual-goal"><div class="rec-main"><span class="rec-name">${goalText(g.text)}</span>
      <span class="rec-when">${esc(g.label)}${g.value == null ? '' : ` ${num(g, g.value)}`}，目標${g.op_label} ${num(g, g.target)}</span></div>
      <span class="tag ${GOAL_TAGS[g.status] || ''}">${g.status_label}</span></div>`;
  }).join('');
}

/** A tick changes the goal and the prompt that carries it; a failure puts the box back. */
async function tickAnnualGoal(box) {
  const year = _annualYear;
  box.disabled = true;
  try {
    const shown = await api(`/api/annual/${year}/goals`, { method: 'PUT', body: JSON.stringify({ text: _annualGoals[box.dataset.i].text, done: box.checked }) });
    if (year !== _annualYear) return;
    showAnnual(shown);
    document.querySelector(`#annual-goals [data-i="${box.dataset.i}"]`)?.focus({ preventScroll: true }); // drawn again: the keyboard stays where it was
  } catch (err) {
    box.checked = !box.checked;
    box.disabled = false;
    toast('儲存失敗：' + err.message, 'error');
  }
}

/** 淨資產: how much it changed in the year, and what that came from. */
function renderAnnualWorth({ net_worth: nw, prev_net_worth: prev, current }) {
  const el = document.getElementById('annual-worth');
  if (!nw) {
    el.innerHTML = '<p class="form-hint">這一年的資產快照不夠，算不出淨資產變化。</p>';
    return;
  }
  const parts = GROWTH_PARTS.filter(p => p.key !== 'other' || nw.other);
  const max = Math.max(...parts.map(p => Math.abs(nw[p.key]))) || 1;
  el.innerHTML = `
    <p class="annual-change"><strong>${plSpan(nw.change, fmtPL)}</strong>${nw.change_pct == null ? '' : ` ${plSpan(nw.change_pct, fmtPct)}`}</p>
    <p class="form-hint">${current ? '今年到目前' : '全年'} ${fmtTWD(nw.start)} → ${fmtTWD(nw.end)}${nw.partial ? '（年中才開始記錄）' : ''}${prev ? `；前一年 ${fmtPL(prev.change)}` : ''}</p>
    ${annualRank(parts.map(p => annualBar(p.label, Math.abs(nw[p.key]) / max, plSpan(nw[p.key], fmtPL), p.note, nw[p.key] < 0 ? 'down' : 'up')))}`;
}

const ANNUAL_TOP = 5; // spending categories shown; the others are folded

/** 收支: the year's totals and where the money went, each against last year (the same days while the year is going). */
function renderAnnualCashflow(cf) {
  const el = document.getElementById('annual-cash');
  document.getElementById('annual-cash-meta').textContent = cf.months ? `${cf.months} 個月有記帳` : '';
  if (!cf.months) {
    el.innerHTML = '<p class="form-hint">這一年沒有記帳。</p>';
    return;
  }
  const last = cf.up_to ? '去年同期' : '去年';
  const vs = (pct) => (pct == null ? '' : `比${last} ${changePct(pct)}`);
  const max = cf.categories[0]?.amount;
  const cats = cf.categories.map(c => annualBar(esc(catDisplay(c.category)), c.amount / max, fmtTWD(c.amount),
    [!cf.prev ? '' : c.prev ? `${last} ${fmtTWD(c.prev)}（${changePct(c.change)}）` : `${last}沒有`,
      c.amount > c.plain ? `含 #標籤 ${fmtTWD(c.amount - c.plain)}` : ''].filter(Boolean).join(' · ')));
  const item = (name, note, when, amount) => `<div class="rec-row"><div class="rec-main">
      <span class="rec-name">${esc(catDisplay(name))}${note ? ` <small class="text-muted">${esc(note)}</small>` : ''}</span>
      <span class="rec-when">${when}</span></div><span class="rec-amount">${fmtTWD(amount)}</span></div>`;
  el.innerHTML = `
    <div class="facts">
      ${fact('收入', fmtTWD(cf.income), vs(cf.income_change))}
      ${fact('支出', fmtTWD(cf.expense), vs(cf.expense_change))}
      ${fact('結餘', plSpan(cf.net, fmtPL), cf.prev ? `${last} ${fmtPL(cf.prev.net)}` : '')}
      ${fact('儲蓄率', rateText(cf.saving_rate), cf.prev?.saving_rate != null ? `${last} ${rateText(cf.prev.saving_rate)}` : '', '收入裡存下來的比例：（收入－支出）÷ 收入')}
    </div>
    ${cats.length ? `<div class="stats-group-label">花在哪裡</div>${annualRank(cats.slice(0, ANNUAL_TOP))}` : ''}
    ${fold(`其他 ${cats.length - ANNUAL_TOP} 個分類`, annualRank(cats.slice(ANNUAL_TOP)))}
    ${fold(`固定支出，共 ${fmtTWD(cf.fixed_total)}`, cf.fixed.map(r => item(r.category, r.note, `${r.months} 個月`, r.total)).join(''))}
    ${fold(`最大的 ${cf.largest.length} 筆（固定支出以外）`, cf.largest.map(e => item(e.category, e.note, fullDate(e.date), e.amount)).join(''))}`;
}

/** 投資: 報酬率 against the benchmarks, 股利, 已實現損益, costs. */
function renderAnnualInvesting({ returns: r, investing, costs }) {
  const { total, dividend_symbols: from } = investing;
  const markets = [['台股', r?.markets.TW], ['美股', r?.markets.US]].filter(([, v]) => v != null);
  const notes = [];
  if (r?.bench.length) notes.push(`同期大盤：${r.bench.map(b => `${esc(b.label)} ${plSpan(b.pct, fmtPct)}`).join('、')}`);
  if (from.length) notes.push(`股利來自：${from.slice(0, 3).map(d => `${esc(stockText(d.symbol))} ${fmtTWD(d.amount)}`).join('、')}${from.length > 3 ? ` 等 ${from.length} 檔` : ''}`);
  document.getElementById('annual-invest').innerHTML = `
    <div class="facts">
      ${fact('報酬率', r?.markets.ALL != null ? plSpan(r.markets.ALL, fmtPct) : '--', markets.length > 1 ? markets.map(([m, v]) => `${m} ${fmtPct(v)}`).join(' · ') : '', '時間加權報酬率，跟績效頁同一個算法：不受存入、提領影響，可以直接跟大盤比')}
      ${fact('已實現損益', plSpan(total.realized, fmtPL), '賣掉的股票')}
      ${fact('股利', fmtTWD(total.dividends), total.withheld ? `另被預扣 ${fmtTWD(total.withheld)}` : '')}
      ${fact('手續費＋稅', costs ? fmtTWD(costs.total) : '--', costs?.cost_pct != null ? `佔平均市值 ${costs.cost_pct.toFixed(2)}%` : '')}
    </div>
    ${notes.map(n => `<p class="form-hint">${n}</p>`).join('')}`;
}

/** 「這一年的你」: the year's fun facts as bullets (worked out in js/server/annual_recap.js); a fact without data is left out. */
function renderAnnualRecap({ recap: r, current }) {
  const month = (m) => `${Number(m.slice(5))} 月`;
  const n = (v) => `<strong>${fmtNum(v)}</strong>`; // counts, not money: shown in privacy mode too
  const stock = (s) => esc(stockText(s));
  const items = [
    r.records && `記了 ${n(r.records)} 筆收支，${fmtNum(r.span_days)} 天裡有 ${n(r.days)} 天有記帳，第一筆在 ${shortDate(r.first)}`,
    r.streak && `最長連續記帳 ${n(r.streak.days)} 天（${shortDate(r.streak.from)}～${shortDate(r.streak.to)}）`,
    r.top_category && `最常記的分類是「${esc(catDisplay(r.top_category.category))}」，共 ${fmtNum(r.top_category.count)} 筆`,
    r.top_note && `「${esc(r.top_note.note)}」出現了 ${n(r.top_note.count)} 次，是最常寫的備註`,
    r.priciest_day && `花最多的一天是 ${dayLabel(r.priciest_day.date)}，${fmtNum(r.priciest_day.count)} 筆共 <strong>${fmtTWD(r.priciest_day.amount)}</strong>`,
    r.busiest_month && `${month(r.busiest_month.month)}花最多（${fmtTWD(r.busiest_month.amount)}）${r.quietest_month ? `，${month(r.quietest_month.month)}最省（${fmtTWD(r.quietest_month.amount)}）` : ''}`,
    r.per_day && `週末平均一天花 ${fmtTWD(r.per_day.weekend)}，平日 ${fmtTWD(r.per_day.weekday)}`,
    r.trades && `下了 ${n(r.trades)} 筆股票交易${r.top_traded ? `，最常買賣 ${stock(r.top_traded.symbol)}（${fmtNum(r.top_traded.count)} 次）` : ''}`,
    r.best_sale && `賣得最漂亮的是 ${stock(r.best_sale.symbol)}，賺了 ${plSpan(r.best_sale.amount, fmtPL)}`,
    r.worst_sale && `最痛的一筆是 ${stock(r.worst_sale.symbol)}，${plSpan(r.worst_sale.amount, fmtPL)}`,
    r.payouts && `領了 ${n(r.payouts)} 次股利${r.payout_months ? `，分散在 ${r.payout_months} 個月` : ''}`,
  ].filter(Boolean);
  document.getElementById('annual-recap-card').hidden = !items.length;
  document.getElementById('annual-recap-meta').textContent = current ? '到今天為止' : '';
  document.getElementById('annual-recap').innerHTML = items.map(t => `<li>${t}</li>`).join('');
}

/**
 * The AI's reply is Markdown: its headings, bullets and **bold** shown as such (escaped first, nothing else
 * interpreted); a table or anything fancier stays as plain text lines.
 */
function reviewHTML(text) {
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  let html = '';
  let list = false;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const item = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    if (item && !list) { html += '<ul>'; list = true; }
    if (!item && list) { html += '</ul>'; list = false; }
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) html += `<h4>${inline(h[1])}</h4>`;
    else if (item) html += `<li>${inline(item[1])}</li>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return html + (list ? '</ul>' : '');
}

/** The year's review: the saved one on top with「請 AI 重寫」folded under it, or the steps to get one. */
function renderAnnualReview(reviews) {
  const y = _annualYear;
  const mine = reviews.find(r => r.year === y);
  document.querySelectorAll('.annual-y').forEach(el => { el.textContent = y; });
  document.getElementById('annual-review-meta').textContent = mine ? `存於 ${savedAt(mine.updated_at)}` : '';
  document.getElementById('annual-review-delete').hidden = !mine;
  document.getElementById('annual-saved').innerHTML = mine ? reviewHTML(mine.review)
    : '<p class="form-hint">還沒有這一年的回顧。照下面兩步請你常用的 AI 寫一份，存在這裡；明年的提示詞會帶上它，讓 AI 對照計畫做到了沒有。</p>';
  const next = document.getElementById('annual-next-goals');
  const open = y < new Date().getFullYear();
  next.hidden = !mine?.goals;
  next.innerHTML = mine?.goals ? `已列出 ${mine.goals} 個 ${y + 1} 年的目標，${open ? `<button type="button" class="inline-edit" data-action="annual-year" data-year="${y + 1}">看 ${y + 1} 年的進度</button>` : `${y + 1} 年打開年度總覽就會顯示進度。`}` : '';
  const make = document.getElementById('annual-make');
  const state = `${y}:${!!mine}`;
  if (make.dataset.state !== state) { make.dataset.state = state; make.open = !mine; } // a redraw leaves it as the user has it
  document.getElementById('annual-make-title').textContent = mine ? '請 AI 重寫（儲存後會換掉上面這份）' : '請 AI 寫一份';
  document.getElementById('annual-review-note').innerHTML = reviews.some(r => r.year === y - 1)
    ? `提示詞裡已帶上 ${y - 1} 年存下的回顧，AI 會對照去年的計畫。<button type="button" class="inline-edit" data-action="annual-year" data-year="${y - 1}">看 ${y - 1} 年</button>` : '';
}

/** Saving or deleting changes only the review (the numbers and the prompt stay) */
const reloadAnnualReviews = async () => renderAnnualReview(await api('/api/annual/reviews'));

async function submitAnnualReview() {
  const box = document.getElementById('annual-review');
  const review = box.value.trim();
  if (!review) return toast('請先貼上 AI 的回覆', 'error');
  try {
    const year = _annualYear; // the page may move to another year while it runs
    const saved = await api(`/api/annual/${year}`, { method: 'PUT', body: JSON.stringify({ review }) });
    box.value = ''; // it's on the page now
    if (saved.goals_broken) toast('回顧存好了，但目標清單讀不出來：請確認有複製到最後，再貼一次', 'error');
    else toast(`已存 ${year} 年的回顧${saved.goals ? `和 ${saved.goals} 個目標` : ''}`, 'success');
    await reloadAnnualReviews();
  } catch (err) {
    toast('儲存失敗：' + err.message, 'error');
  }
}

async function deleteAnnualReview() {
  const year = _annualYear; // the page may move to another year while it runs
  const { rows } = await api(`/api/annual/${year}`, { method: 'DELETE' });
  if (rows.length) undoToast(`已刪除 ${year} 年的回顧`, { path: '/api/annual/restore', rows, noun: '回顧', reload: reloadAnnualReviews });
  await reloadAnnualReviews();
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'annual-year': (el) => loadAnnual(Number(el.dataset.year)),
  'pick-annual-year': (el) => loadAnnual(Number(el.value)),
  'delete-annual-review': (el) => withBusy(el, deleteAnnualReview),
  'tick-annual-goal': (el) => tickAnnualGoal(el),
  'save-annual-review': (el, e) => guardSubmit(e.target, () => submitAnnualReview(e)),
});
