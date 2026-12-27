// 收支頁：摘要、排行、圖表、明細。

/** Years from next year back to `startYear` (a rebuild keeps the current choice). */
function initYearSelector(id, startYear = 2020) {
  const select = document.getElementById(id);
  if (!select) return;
  const currentYear = new Date().getFullYear();
  const chosen = Number(select.value) || currentYear;
  select.innerHTML = '';
  for (let y = currentYear + 1; y >= startYear; y--) {
    const opt = document.createElement('option');
    opt.value = y;
    opt.textContent = y + '\u5E74';
    if (y === chosen) opt.selected = true;
    select.appendChild(opt);
  }
}

/** The 收支 year picker reaches back to the oldest record (rebuilt only when that changes). */
let _expStartYear = 2020;
function setExpenseStartYear(firstYear) {
  const start = Math.min(2020, firstYear || 2020);
  if (start === _expStartYear) return;
  _expStartYear = start;
  initYearSelector('exp-year-filter', start);
}

/** Note text with its #tags as tappable chips (inside the row button: the tap searches instead of editing). */
function noteHTML(note) {
  note = String(note || '');
  let html = '', last = 0;
  for (const m of note.matchAll(TAG_RE)) {
    html += escapeHtml(note.slice(last, m.index)) +
      `<span class="e-tag" data-tag="#${escapeAttr(m[1])}" onclick="searchExpenseTag(event, this.dataset.tag)" title="看這個標籤的所有紀錄">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return html + escapeHtml(note.slice(last));
}

/** Tapping a tag: the whole trip, so a category picked in the ranking is cleared too. */
function searchExpenseTag(event, tag) {
  event.stopPropagation();
  const input = document.getElementById('exp-search');
  input.value = tag;
  if (_expCatFilter !== null) setCategoryFilter(null);
  renderExpenseTable(expMonth());
  input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// --- 收支 page: period summary, category ranking, monthly chart, records table ---

let _expAutoMonth = true;      // first load / a year change picks the latest month that has data
function onExpYearChange() {
  _expAutoMonth = true;
  loadExpenseStats();
}

/** [oldest, newest] year a year dropdown offers (initYearSelector lists them newest first). */
const yearBounds = (select) => [Number(select.options[select.options.length - 1].value), Number(select.options[0].value)];

/** The 收支 period one step away: next/previous month (crossing years), or year when 全年 (m = 0); null past the ends. */
function nextExpPeriod(delta) {
  const [min, max] = yearBounds(document.getElementById('exp-year-filter'));
  let y = expYear();
  let m = expMonth();
  if (m === 0) y += delta;
  else {
    m += delta;
    if (m < 1) { m = 12; y--; }
    if (m > 12) { m = 1; y++; }
  }
  return y < min || y > max ? null : { y, m };
}

function stepExpPeriod(delta) {
  const next = nextExpPeriod(delta);
  if (!next) return;
  document.getElementById('exp-month-filter').value = String(next.m);
  if (next.y === expYear()) { renderExpensePage(); return; }
  document.getElementById('exp-year-filter').value = String(next.y);
  _expAutoMonth = false; // keep the month we stepped to (also 全年, unlike picking a year from the list)
  loadExpenseStats();
}

let _expCatType = 'expense';   // category ranking shows expense or income
let _expCatFilter = null;      // raw category clicked in the ranking ('' = 未分類); null = no filter
let _expStats = null;          // /api/expenses/stats of the selected year
let _expInsights = null;       // /api/expenses/insights of the selected period (spending.js)
let _expAll = [];              // /api/expenses
let _expMonthlyChart = null;

function initMonthSelector() {
  const select = document.getElementById('exp-month-filter');
  select.innerHTML = '<option value="0">全年</option>' +
    Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月</option>`).join('');
  select.value = String(new Date().getMonth() + 1);
}

/** The month rows a period covers: one month, or the whole year when month is 0. */
const periodMonths = (stats, month) => (month ? [stats.months[month - 1]] : stats.months);

const expYear = () => Number(document.getElementById('exp-year-filter').value) || new Date().getFullYear();
const expMonth = () => Number(document.getElementById('exp-month-filter').value) || 0; // 0 = whole year

/** Records (all years) + the selected year's stats; after a record changes. */
async function loadExpenses() {
  try {
    // Offline estimates → market rates when there's a connection (a no-op otherwise)
    if (_expAll.some(e => e.fx_pending) || !_expAll.length) await api('/api/expenses/refresh-fx', { method: 'POST' }).catch(() => {});
    const expenses = await api('/api/expenses');
    _expAll = Array.isArray(expenses) ? expenses : [];
    renderRecentDays();
  } catch (err) {
    showToast('載入收支資料失敗: ' + err.message, 'error');
    return;
  }
  await loadExpenseStats();
}

// Back online with offline-estimated rates on screen: fetch the market rates
window.addEventListener('online', () => {
  if (document.body.dataset.tab === 'expenses' && _expAll.some(e => e.fx_pending)) loadExpenses();
});

// Swipe left / right on the 收支 page = next / previous month (same as › ‹). Ignored when the swipe
// starts on a control or something that scrolls sideways itself, or at the screen edge (back gesture).
(function initExpenseSwipe() {
  const page = document.getElementById('tab-expenses');
  let start = null;
  page.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const edge = t.clientX < 24 || t.clientX > window.innerWidth - 24;
    start = e.touches.length === 1 && !edge && !e.target.closest('input, select, textarea, button, canvas, .chart-type-toggle, .table-wrap, .modal')
      ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
  }, { passive: true });
  page.addEventListener('touchend', (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const quick = Date.now() - start.at < 600;
    start = null;
    if (quick && Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) stepExpPeriod(dx < 0 ? 1 : -1);
  }, { passive: true });
})();

/** Only the selected year's stats (records don't depend on the year); the latest call wins when years change quickly. */
let _expStatsSeq = 0;
async function loadExpenseStats() {
  const seq = ++_expStatsSeq;
  try {
    const stats = await api(`/api/expenses/stats?year=${expYear()}`);
    if (seq !== _expStatsSeq) return;
    _expStats = stats;
    setExpenseStartYear(stats.first_year);
    if (_expAutoMonth) {
      _expAutoMonth = false;
      const withData = stats.months.filter(m => !m.no_data).map(m => m.month);
      if (withData.length && !withData.includes(expMonth())) {
        document.getElementById('exp-month-filter').value = String(Math.max(...withData));
      }
    }
    renderExpensePage();
  } catch (err) {
    showToast('載入收支資料失敗: ' + err.message, 'error');
  }
}

/**
 * Everything below the period selector from the cached year's stats, right away; then this period's
 *「跟過去的自己比」(spending.js), which also adds the lines under the ranking.
 */
let _expInsightSeq = 0;
async function renderExpensePage() {
  if (!_expStats) return; // not loaded yet
  const year = expYear();
  const month = expMonth();
  if (_expInsights && (_expInsights.year !== year || _expInsights.month !== month)) _expInsights = null; // another period's
  document.getElementById('exp-prev').disabled = !nextExpPeriod(-1);
  document.getElementById('exp-next').disabled = !nextExpPeriod(1);
  renderExpenseSummary(_expStats, month);
  renderCategoryRank(_expStats, month);
  renderMonthlyChart(_expStats, month);
  renderExpenseTable(month);
  renderRecurring(year, month);
  const seq = ++_expInsightSeq;
  const insights = await api(`/api/expenses/insights?year=${year}&month=${month}`).catch(() => null);
  if (seq !== _expInsightSeq) return; // the period changed meanwhile
  _expInsights = insights;
  renderInsights(insights);
  renderCategoryRank(_expStats, month);
}

let _recurring = [];

/** 每月固定: this month's missing monthly items (only while this month is shown). */
async function renderRecurring(year, month) {
  const card = document.getElementById('exp-recurring-card');
  const t = todayStr();
  if (year !== Number(t.slice(0, 4)) || month !== Number(t.slice(5, 7))) { card.hidden = true; return; }
  _recurring = await api('/api/expenses/recurring').catch(() => []);
  card.hidden = !_recurring.length;
  if (!_recurring.length) return;
  document.getElementById('exp-recurring-meta').textContent = `這個月還沒記 ${_recurring.length} 筆`;
  document.getElementById('exp-recurring-list').innerHTML = _recurring.map((r, i) => {
    const amount = r.currency === 'TWD' ? fmtTWD(r.amount) : `${r.currency} ${fmtNum(r.amount, 2)}`;
    const when = r.overdue ? `通常 ${r.day} 號，已經過了` : r.due_today ? '通常今天' : `通常 ${r.day} 號`;
    return `<div class="rec-row">
        <div class="rec-main">
          <span class="rec-name">${escapeHtml(catDisplay(r.category))}${r.note ? ` <small class="text-muted">${escapeHtml(r.note)}</small>` : ''}</span>
          <span class="rec-when${r.overdue ? ' text-warn' : ''}">${when}</span>
        </div>
        <span class="rec-amount ${r.type === 'income' ? plClass(1) : ''}">${r.type === 'income' ? '+' : ''}${amount}</span>
        <span class="rec-actions">
          <button type="button" class="btn btn-outline btn-sm btn-icon" onclick="dismissRecurring(${i})" aria-label="這個月不用" title="這個月不用"><span class="i" data-icon="x"></span></button>
          <button type="button" class="btn btn-primary btn-sm" onclick="recordRecurring(${i})">記上</button>
        </span>
      </div>`;
  }).join('');
  applyIcons(document.getElementById('exp-recurring-list'));
}

/** Open the add dialog filled in with the item, dated its usual day (today if that is still ahead). */
function recordRecurring(i) {
  const r = _recurring[i];
  const t = todayStr();
  const day = Math.min(r.day, Number(t.slice(8, 10)));
  resetExpenseForm(`${t.slice(0, 8)}${String(day).padStart(2, '0')}`);
  const form = document.getElementById('expense-form');
  setExpenseType(r.type, r.category);
  setExpenseCurrency(r.currency);
  form.querySelector('[name="amount"]').value = r.amount;
  form.querySelector('[name="note"]').value = r.note;
  showExpenseModal(false);
  updateExpenseFxHint();
  refreshCalcInputs(form);
}

async function dismissRecurring(i) {
  try {
    await api('/api/expenses/recurring/dismiss', { method: 'POST', body: JSON.stringify({ key: _recurring[i].key }) });
    renderRecurring(expYear(), expMonth());
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

/** Percent change vs. a previous value, or '' when there is nothing to compare. */
function changeText(cur, prev, label) {
  if (!prev) return '';
  const pct = (cur - prev) / prev * 100;
  return `${label} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

/** A saving rate % (or null without income) as text. */
const rateText = (v) => (v == null ? '--' : `${v.toFixed(1)}%`);
const savingRate = (income, expense) => rateText(income > 0 ? (income - expense) / income * 100 : null);

function renderExpenseSummary(stats, month) {
  const sumOf = (ms, k) => ms.reduce((s, m) => s + m[k], 0);
  const months = periodMonths(stats, month);
  const income = sumOf(months, 'income');
  const expense = sumOf(months, 'expense');
  const net = income - expense;
  const prev = month ? (month > 1 ? stats.months[month - 2] : stats.prev_december) : null;
  const active = stats.months.filter(m => !m.no_data).length;
  const set = (id, html, cls = '') => {
    const el = document.getElementById(id);
    el.innerHTML = html;
    el.classList.remove('positive', 'negative');
    if (cls) el.classList.add(cls);
  };

  set('exp-sum-income', fmtTWD(income));
  set('exp-sum-expense', fmtTWD(expense));
  set('exp-sum-net', fmtPL(net), plClass(net));
  set('exp-sum-rate', savingRate(income, expense), income > 0 ? plClass(net) : '');

  if (month) {
    const hasPrev = prev.income || prev.expense;
    set('exp-sum-income-sub', changeText(income, prev.income, '較上月'));
    set('exp-sum-net-sub', hasPrev ? `上月 ${fmtPL(prev.income - prev.expense)}` : '');
    set('exp-sum-rate-sub', prev.income > 0 ? `上月 ${savingRate(prev.income, prev.expense)}` : '');
  } else {
    set('exp-sum-income-sub', active ? `月平均 ${fmtTWD(income / active)}` : '');
    set('exp-sum-net-sub', active ? `月平均 ${fmtPL(net / active)}` : '');
    set('exp-sum-rate-sub', active ? `${active} 個月有紀錄` : '');
  }
  if (month) {
    set('exp-sum-expense-sub', changeText(expense, prev.expense, '較上月'));
  } else {
    set('exp-sum-expense-sub', active ? `月平均 ${fmtTWD(expense / active)}` : '');
  }
}

function renderCategoryRank(stats, month) {
  const totals = {};
  for (const m of periodMonths(stats, month)) {
    for (const [c, v] of Object.entries(m.by_category[_expCatType])) totals[c] = (totals[c] || 0) + v;
  }
  const rows = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  const el = document.getElementById('exp-cat-list');
  document.getElementById('exp-cat-note').textContent = month && _expInsights?.base
    ? '點分類可篩選下方明細；長條上的細線是你平常一個月花多少。' : '點分類可篩選下方明細。';
  if (!rows.length) {
    el.innerHTML = `<p class="empty-state">這段期間沒有${_expCatType === 'income' ? '收入' : '支出'}紀錄</p>`;
    return;
  }
  const sum = rows.reduce((s, r) => s + r[1], 0);
  const max = rows[0][1];
  const info = new Map((_expInsights?.categories || []).filter(c => c.type === _expCatType).map(c => [c.category, c]));
  el.style.setProperty('--cat-color', seriesColor(_expCatType));
  el.innerHTML = rows.map(([c, v]) => {
    const ins = info.get(c);
    const base = ins?.base?.kind === 'regular'
      ? `<i class="cat-base" style="left:${Math.min(100, ins.base.median / max * 100).toFixed(1)}%"></i>` : '';
    return `
    <button type="button" class="cat-row${c === _expCatFilter ? ' active' : ''}" data-cat="${escapeAttr(c)}" onclick="setCategoryFilter(this.dataset.cat)">
      <span class="cat-name">${escapeHtml(catDisplay(c))}</span>
      <span class="source-bar cat-track"><span style="width:${(v / max * 100).toFixed(1)}%"></span>${base}</span>
      <span class="cat-amt">${fmtTWD(v)}</span>
      <span class="cat-pct">${(v / sum * 100).toFixed(1)}%</span>
      ${catRowSub(ins, month)}
    </button>`;
  }).join('');
}

/** 平常 of a category as text: NT$ 6,000～8,000, or one amount when the middle half is flat. */
function usualRange(b) {
  return Math.round(b.low) === Math.round(b.high) ? fmtTWD(b.median) : `${fmtTWD(b.low)}～${fmt(b.high)}`;
}

/** +52% / −8%: a change rounded to whole percent. */
const changePct = (v) => (v == null ? '--' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%`);

/**
 * The small line under a ranking row: records, and what this period is compared with — 平常 for a
 * month, the same days of last year for a year (spending.js; #標籤 records are left out of both).
 */
function catRowSub(c, month) {
  if (!c) return '';
  const parts = [`${c.count} 筆`];
  if (month && c.base) {
    parts.push(c.base.kind === 'regular' ? `平常 ${usualRange(c.base)}` : `偶發，${c.base.months} 個月中 ${c.base.active} 個月有`);
  } else if (!month && _expInsights.prev) {
    parts.push(c.prev ? `去年同期 ${fmtTWD(c.prev)}（${changePct(c.change)}）` : '去年同期沒有');
  } else if (c.count > 1) {
    parts.push(`每筆 ${fmtTWD(c.amount / c.count)}`);
  }
  if (c.amount > c.plain) parts.push(c.plain ? `含 #標籤 ${fmtTWD(c.amount - c.plain)}` : '都是 #標籤');
  if (c.yearly) parts.push(`去年同月 ${fmtTWD(c.yearly)}`);
  const flag = c.high ? '<span class="cat-flag">高於平常</span>' : c.streak ? `<span class="cat-flag">連續 ${c.streak} 個月偏高</span>`
    : c.yearly ? '<span class="cat-flag cat-flag-calm">每年這時候</span>' : '';
  return `<span class="cat-sub">${flag}${parts.join(' · ')}</span>`;
}

/** Tapping a line of「跟過去的自己比」: the records of that category in this period, below. */
function showCategoryRecords(cat) {
  if (_expCatType !== 'expense') setCategoryType('expense');
  if (_expCatFilter !== cat) setCategoryFilter(cat);
  document.getElementById('exp-card').scrollIntoView({ block: 'start', behavior: 'smooth' });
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
      + '有 #標籤 的紀錄（旅行、專案）算一次性支出：不拿來比，另外列出。';
}
const ymText = (ym) => `${ym.slice(0, 4)}/${Number(ym.slice(5, 7))}`;
const insightCat = (c) => `<strong>${escapeHtml(catDisplay(c.category))}</strong>`;
const tagLink = (tag) => `<span class="e-tag" data-tag="${escapeAttr(tag)}" onclick="searchExpenseTag(event, this.dataset.tag)" title="看這個標籤的所有紀錄">${escapeHtml(tag)}</span>`;

/** 「跟過去的自己比」: a few sentences for the period (each { level, html }), the years table under them. */
function renderInsights(ins) {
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
    items.push({ level: 'info', html: `一次性（#標籤）不算在內：${ins.tags.slice(0, 3).map(t => `${tagLink(t.tag)} ${fmtTWD(t.amount)}`).join('、')}${ins.tags.length > 3 ? ` 等 ${ins.tags.length} 個` : ''}` });
  }
  document.getElementById('exp-insight-list').innerHTML = items.map(i => i.cat == null
    ? `<li class="insight insight-${i.level}"><span>${i.html}</span></li>`
    : `<li class="insight insight-${i.level} insight-link" role="button" tabindex="0" data-cat="${escapeAttr(i.cat)}" onclick="showCategoryRecords(this.dataset.cat)" onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.click(); }" title="看這個分類的紀錄"><span>${i.html}</span></li>`).join('');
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
  let line = `支出 ${fmtTWD(t.plain)}，去年同期 ${fmtTWD(t.prev_plain)}（${changePct(t.plain_change)}）`;
  if (t.work_change != null) line += `；工作收入 ${changePct(t.work_change)}`;
  out.push({ level: 'info', html: line });
  if (t.projected_change != null) {
    out.push({ level: 'info', html: `照今年的速度，全年約 ${fmtTWD(t.projected)}（去年全年 ${fmtTWD(t.prev_year_plain)}，${changePct(t.projected_change)}）` });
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

function renderMonthlyChart(stats, month) {
  const data = (key) => stats.months.map(m => (m.no_data ? null : m[key])); // no record / still ahead: a gap, not 0
  const c = stats.coverage;
  document.getElementById('exp-monthly-note').textContent = (c ? `依 ${mdText(c.from)}–${mdText(c.to)} 的紀錄（台幣，外幣依記帳時的匯率換算）；沒有紀錄的月份不畫，不是 0。` : '這一年還沒有紀錄。')
    + '點長條可切換到該月份。';
  // The selected month stays solid; the others fade (+ hex alpha, so --series-* must be #rrggbb)
  const colors = (name) => { const c = seriesColor(name); return stats.months.map(m => (!month || m.month === month ? c : c + '59')); };
  const series = [['收入', 'income'], ['支出', 'expense']];
  if (_expMonthlyChart) {
    _expMonthlyChart.data.datasets.forEach((ds, i) => {
      ds.data = data(series[i][1]);
      ds.backgroundColor = colors(series[i][1]);
    });
    _expMonthlyChart.update();
    return;
  }
  _expMonthlyChart = new Chart(document.getElementById('chart-exp-monthly'), {
    type: 'bar',
    data: {
      labels: stats.months.map(m => `${m.month}月`),
      datasets: series.map(([label, key]) => ({
        label, data: data(key), backgroundColor: colors(key),
        borderRadius: 4, borderSkipped: 'bottom',
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      datasets: { bar: { categoryPercentage: 0.7, barPercentage: 0.9 } },
      interaction: { mode: 'index', intersect: false },
      onClick: (_, els) => {
        if (!els.length) return;
        document.getElementById('exp-month-filter').value = String(els[0].index + 1);
        renderExpensePage();
      },
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: c => `${c.dataset.label}: ${fmtTWD(c.parsed.y)}`,
            footer: items => (items.length === 2 ? `結餘: ${fmtPL(items[0].parsed.y - items[1].parsed.y)}` : ''),
          },
        },
      },
      scales: {
        x: { ticks: { ...CHART_AXIS.ticks, maxRotation: 0, autoSkip: true }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { ...CHART_AXIS.ticks, precision: 0, callback: v => fmt(v) }, grid: CHART_AXIS.grid },
      },
    },
  });
}

function setCategoryType(type) {
  _expCatType = type;
  document.querySelectorAll('[data-cat-type]').forEach(b => b.classList.toggle('active', b.dataset.catType === type));
  document.getElementById('exp-cat-title').textContent = type === 'income' ? '收入分類' : '支出分類';
  if (_expStats) renderCategoryRank(_expStats, expMonth());
}

function setCategoryFilter(cat) {
  _expCatFilter = cat !== _expCatFilter ? cat : null; // clicking the active row clears it
  const chip = document.getElementById('exp-cat-chip');
  chip.style.display = _expCatFilter === null ? 'none' : '';
  chip.textContent = _expCatFilter === null ? '' : `分類：${catLabel(_expCatFilter)} ✕`;
  if (!_expStats) return;
  renderCategoryRank(_expStats, expMonth());
  renderExpenseTable(expMonth());
}

/** The search box re-renders once typing pauses (the list can be every record). */
const onExpenseSearch = debounce(() => renderExpenseTable(expMonth()));

/**
 * Search: every word must appear in the note, category or currency (code / name / aliases), or equal the
 * amount; a #word must be one of the note's tags (#日本 doesn't match #日本2026 or a note just saying 日本).
 */
function expenseMatches(e, words) {
  const c = expCurrency(e.currency);
  const text = [e.note, catLabel(e.category), c.code, c.symbol, c.name, ...c.aliases].join(' ').toLowerCase();
  let tags; // parsed only for a #word
  return words.every(w => (/^[#＃]./.test(w)
    ? (tags ??= noteTags(e.note).map(t => t.toLowerCase())).includes(`#${w.slice(1)}`)
    : text.includes(w) || Number(w.replace(/,/g, '')) === e.amount));
}

/**
 * Search results summary: count and totals, the date range (2026/11/27–12/10) and, when the spending
 * has several categories, the top three ("住宿 NT$ 20,000 · 餐飲 NT$ 8,000 · 交通 NT$ 5,000").
 */
function searchSummaryHTML(records) {
  if (!records.length) return '找到 0 筆';
  const sum = expenseListSummary(records); // js/server/expenses.js
  const { first, last } = sum;
  let range = fullDate(first);
  if (last !== first) range += `–${last.startsWith(first.slice(0, 4)) ? shortDate(last) : fullDate(last)}`;
  const top = sum.top.map(t => `${escapeHtml(catLabel(t.category))} ${fmtTWD(t.amount)}`).join(' · ');
  return `<div>${[`找到 ${countTotals(sum)}`, range].join(' · ')}</div>${top ? `<div>${top}</div>` : ''}`;
}

/** Income / expense totals in TWD: "收入 +NT$ 1,500 · 支出 NT$ 1,283" (parts with nothing are left out). sum: expenseListSummary. */
function expTotals({ income, expense }) {
  return [income ? `收入 +${fmtTWD(income)}` : '', expense ? `支出 ${fmtTWD(expense)}` : ''].filter(Boolean).join(' · ');
}

/** "4 筆 · 支出 NT$ 530" ('' for none). sum: expenseListSummary. */
const countTotals = (sum) => sum.count ? [`${sum.count} 筆`, expTotals(sum)].filter(Boolean).join(' · ') : '';

/** One 收支 row (category, note / meta, amount); tap = edit, or pick while `select` (a ListSelect) is on. */
function expRowHTML(e, meta, select = null) {
  return `
      <button type="button" class="exp-row exp-${e.type || 'expense'}${select ? select.rowClass(e.id) : ''}" data-sel="${e.id}" aria-label="${select?.on ? '勾選' : '編輯'} ${escapeAttr(catLabel(e.category))}">
        <span class="sel-box"></span>
        <span class="e-cat">${escapeHtml(catDisplay(e.category))}${meta ? `<span class="e-meta">${meta}</span>` : ''}</span>
        <span class="e-amt">${expAmountCell(e)}</span>
      </button>`;
}

// --- 最近 7 天 card: did I record today (or yesterday…)? Days with nothing are hollow; tap a day to
// see its records right there, and「記這天」adds one on that day. Not tied to the month selector.
let _expRecentDay = null; // picked date; null = today
let _expRecentToday = '';
let _expRecent = []; // recentDays() for the records on screen; a pick only re-renders from it

/** Records changed (loadExpenses) or the date rolled over: recount the 7 days. */
function renderRecentDays() {
  const today = todayStr();
  if (today !== _expRecentToday) { _expRecentToday = today; _expRecentDay = null; } // past midnight: back to today
  _expRecent = recentDays(_expAll, today); // js/server/expenses.js
  document.getElementById('exp-recent-days').innerHTML = _expRecent.map(d => {
    const isToday = d.date === today;
    const tip = escapeAttr(`${dayLabel(d.date)} ${countTotals(d) || '還沒有紀錄'}`);
    // A dot per record, 5 at most (it's "did I record"; the exact count is in the tooltip and under the days); none: one ring
    const dots = '<i></i>'.repeat(Math.min(d.count, 5) || 1);
    return `<button type="button" class="recent-day${d.count ? '' : ' empty'}${isToday ? ' today' : ''}" data-date="${d.date}" title="${tip}" aria-label="${tip}" onclick="pickRecentDay(this.dataset.date)">
        <span class="rd-wd">${isToday ? '今天' : `週${weekdayChar(d.date)}`}</span><span class="rd-date">${Number(d.date.slice(8))}</span><span class="rd-dots" aria-hidden="true">${dots}</span>
      </button>`;
  }).join('');
  pickRecentDay(_expRecentDay);
}

/** Show one day's records under the 7 days (null = today). */
function pickRecentDay(date) {
  _expRecentDay = date;
  const sel = date || _expRecentToday;
  const day = _expRecent.find(d => d.date === sel);
  if (!day) return;
  const isToday = sel === _expRecentToday;
  document.querySelectorAll('#exp-recent-days .recent-day').forEach(b => {
    b.classList.toggle('active', b.dataset.date === sel);
    b.setAttribute('aria-pressed', b.dataset.date === sel);
  });
  document.getElementById('exp-recent-detail').innerHTML =
    `<div class="exp-day"><span>${dayLabel(sel)}${isToday ? ' 今天' : ''}</span><span>${countTotals(day)}</span></div>` +
    (day.records.length ? day.records.map(e => expRowHTML(e, noteHTML(e.note))).join('')
      : `<div class="empty-state">${isToday ? '今天' : '這天'}還沒有紀錄</div>`);
  document.getElementById('exp-recent-add-label').textContent = isToday ? '記今天' : `記 ${shortDate(sel)}`;
}

onRowOpen(document.getElementById('exp-recent-detail'), id => editExpense(Number(id)));

// Phone left open overnight: when the page comes back, 今天 moves to the new day
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && document.body.dataset.tab === 'expenses' && todayStr() !== _expRecentToday) renderRecentDays();
});

/**
 * The 收支明細 list: the selected month / year, or every record matching the search box. By date:
 * grouped by day (header: date, weekday, the day's totals); by amount: one list, largest first, the
 * date under the category. Each row: category with note, amount; tap to edit.
 */
function renderExpenseTable(month) {
  const prefix = month ? `${expYear()}-${String(month).padStart(2, '0')}` : String(expYear());
  const words = searchWords('exp-search');
  const filtered = _expAll.filter(e => e.date && (words.length ? expenseMatches(e, words) : e.date.startsWith(prefix)) &&
    (_expCatFilter === null || (e.category || '') === _expCatFilter));
  const summary = document.getElementById('exp-search-summary');
  summary.hidden = !words.length;
  if (words.length) {
    summary.innerHTML = searchSummaryHTML(filtered) +
      (_expCatFilter === null ? '' : `<div>只看「${escapeHtml(catLabel(_expCatFilter))}」分類，點上方「分類：… ✕」看全部</div>`);
  }
  expSelect.list(filtered);
  const list = document.getElementById('expense-list');
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">${words.length ? '找不到符合的紀錄' : month ? '這個月尚無紀錄' : '此年度尚無紀錄'}</div>`;
    return;
  }
  const dateText = (date) => `${words.length ? `${date.slice(0, 4)}/` : ''}${dayLabel(date)}`;
  const row = (e, meta) => expRowHTML(e, meta, expSelect);
  if (document.getElementById('exp-sort').value === 'amount') {
    list.innerHTML = filtered.sort((a, b) => b.amount_twd - a.amount_twd)
      .map(e => row(e, [escapeHtml(dateText(e.date)), noteHTML(e.note)].filter(Boolean).join(' · '))).join('');
    return;
  }
  const days = new Map(); // date -> records, newest first (the API's order)
  for (const e of filtered) {
    if (!days.has(e.date)) days.set(e.date, []);
    days.get(e.date).push(e);
  }
  list.innerHTML = [...days].map(([date, recs]) => `
      <div class="exp-day"><span>${dateText(date)}</span><span>${expTotals(expenseListSummary(recs))}</span></div>` +
    recs.map(e => row(e, noteHTML(e.note))).join('')).join('');
}

const expSelect = new ListSelect('exp-card', {
  render: () => renderExpenseTable(expMonth()),
  open: editExpense,
  async remove(picked) {
    const totals = expTotals(expenseListSummary(picked));
    if (!confirm(`確定要刪除這 ${picked.length} 筆收支嗎？${totals ? `\n\n${totals}` : ''}`)) return false;
    const result = await api('/api/expenses/delete', { method: 'POST', body: JSON.stringify({ ids: picked.map(e => e.id) }) });
    undoToast(`已刪除 ${result.deleted} 筆紀錄`, { path: '/api/expenses/restore', rows: result.rows, noun: '紀錄', reload: loadExpenses });
    loadExpenses();
  },
});
