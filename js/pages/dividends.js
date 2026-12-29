// 股票 › 股利。

import { onTabActivated } from '../app.js';
import { loadHoldings } from './holdings.js';
import { loadTransactions } from './transactions.js';
import { onAction } from '../ui/actions.js';
import { fillYearFilter, openForm } from '../ui/controls.js';
import { api, escapeAttr, escapeHtml, fmt, fmtCur, fmtNum, fmtTWD, mdText, plClass, plSpan, rowBtn, setStat, sharePct, toast, signedWan, todayStr } from '../ui/core.js';
import { fillForm } from '../ui/forms.js';
import { deleteRecord } from '../ui/lists.js';
import { isTW, stockHTML, stockText, symLinkHTML } from '../ui/stocks.js';
import { closeDialog, guardSubmit, withBusy } from '../ui.js';

let _dividends = [];
let _divYields = null; // 單次殖利率 (js/server/divyield.js), null until Yahoo answers
let _divForecast = null;

export async function loadDividends() {
  loadDividendSources();
  loadDividendForecast();
  loadMixStatus();
  try {
    _dividends = await api('/api/dividends');
    fillYearFilter(document.getElementById('div-year-filter'), _dividends.map(d => d.date), '全部年度');
    renderDividends();
    loadDividendYields();
  } catch (err) {
    toast('載入股利失敗: ' + err.message, 'error');
  }
}

/** 單次殖利率 for the records and the timeline: both show without it until (or unless) Yahoo answers. */
async function loadDividendYields() {
  try {
    _divYields = await api('/api/dividends/yields');
  } catch (err) {
    return;
  }
  renderDividends();
  if (_divForecast) renderDividendForecast();
}

/** A per-share amount: at least 2 decimals, up to 4. Public, so never masked. */
const perShareText = (n) => fmtNum(n, 4).replace(/0{1,2}$/, '');

/** 每股 0.6・1.50% ⓘ of one payout (a divyield.js event), the tip showing how it's worked out. */
function yieldTag(ev, notes = []) {
  if (ev.pct == null) return `每股 ${perShareText(ev.per_share)}`;
  const tip = [
    `每股 ${perShareText(ev.per_share)} ÷ ${ev.close_date} 收盤價 ${fmtNum(ev.close, 2)}（除息前一個交易日）= ${fmtNum(ev.pct, 2)}%`,
    '單次、稅前的殖利率，不是一整年的',
    ...(ev.split ? ['之後有股票分割，配息和股價都已換算成分割後'] : []),
    ...notes,
  ].join('\n');
  return `<span title="${escapeAttr(tip)}">每股 ${perShareText(ev.per_share)}・${fmtNum(ev.pct, 2)}% ⓘ</span>`;
}

/** The yield line under a record's stock, or the way to fill in the ex-date it needs. */
function recordYield(d) {
  const r = _divYields?.records[d.id];
  if (!r) return '';
  if (!r.event && d.ex_date) return `<div><small class="text-muted" title="Yahoo 沒有 ${escapeAttr(d.ex_date)} 這次配息，那天之前也沒有這檔的持股紀錄，沒辦法換算每股。&#10;可以檢查除息日，或到「交易」看買入日期對不對。">算不出殖利率 ⓘ</small></div>`;
  if (!r.event) return `<div><button type="button" class="inline-edit" data-action="edit-dividend" data-id="${d.id}">補除息日</button></div>`;
  const notes = [`除息日 ${r.event.ex_date}${d.ex_date ? '' : '（用入帳日對到的，不對可以按編輯改）'}`];
  if (r.own) notes.push('Yahoo 沒有這次配息，每股是用紀錄的稅前金額 ÷ 除息前的股數算的');
  return `<div><small class="text-muted">${yieldTag(r.event, notes)}</small></div>`;
}

/** The edit form's 除息日 shortcuts: Yahoo's ex-dates near the record, or how to find it. */
function showNearExDates(d) {
  const box = document.getElementById('div-ex-near');
  const r = d && _divYields?.records[d.id];
  box.hidden = !r;
  if (!r) return;
  box.innerHTML = r.near.length
    ? `<label>Yahoo 在入帳日附近的除息日，按一下填入</label><div class="tag-chips">${r.near.map(ev =>
      `<button type="button" class="chip-btn chip-sm" data-action="pick-ex-date" data-date="${ev.ex_date}">${ev.ex_date}（每股 ${perShareText(ev.per_share)}）</button>`).join('')}</div>`
    : '<p class="form-hint">Yahoo 在入帳日附近沒有這檔的配息。可以照除息通知書填除息日，每股配息會用這筆的金額 ÷ 當時股數算。</p>';
}

/** 「比前一年 +X：哪幾檔」 under a 股利來源 year; nothing for the first year. */
function changeLine(y, drivers) {
  if (y.change == null) return '';
  if (Math.abs(y.change) < 1) return '<br>和前一年一樣';
  return `<br>比前一年 <span class="${plClass(y.change)}">${signedWan(y.change)}</span>${drivers ? `：${drivers}` : ''}`;
}

/**
 * A color per symbol for a stacked 股利 bar, and its legend in `legend`: the biggest payers (`r.symbols`)
 * keep a color (same palette as 分析's 拆開 ETF), 其他 is gray.
 */
function sourceColors(r, legend) {
  const color = (sym) => { const i = r.symbols.indexOf(sym); return i >= 0 ? `var(--lt-${i})` : 'var(--lt-5)'; };
  legend.innerHTML = [...r.symbols, ...(r.has_other ? ['其他'] : [])]
    .map(s => `<span class="legend-item"><span class="legend-dot" style="background:${color(s)}"></span>${escapeHtml(s === '其他' ? s : stockText(s))}</span>`).join('');
  return color;
}

/** Payouts shown before 還有 N 筆. */
const FC_SHOWN = 6;

/** 2027-03-18 → 3 月中旬: as precise as a date guessed from last year's gets. */
const roughDate = (d) => {
  const day = Number(d.slice(8));
  return `${Number(d.slice(5, 7))} 月${day <= 10 ? '上旬' : day <= 20 ? '中旬' : '下旬'}`;
};

/** What is known about a payout, per status: [badge, line under the name]. */
const FC_STATUS = {
  pending: (it) => ['已除息', `${mdText(it.ex_date)} 已除息，等入帳`],
  announced: (it) => ['已公告', `${mdText(it.ex_date)} 除息，前一個交易日收盤時持有才領得到`],
  projected: (it) => ['', `除息約 ${roughDate(it.ex_date)}・去年同期每股 ${it.currency === 'USD' ? 'US$' : 'NT$'} ${perShareText(it.per_share)}`],
};

// `projected` has no real ex-date yet: neither its date nor its countdown is to the day
const payDay = (it) => (it.status === 'projected' ? roughDate(it.pay_date) : `約 ${mdText(it.pay_date)}`);
const payWait = (it) => (it.days > 45 ? `約 ${Math.round(it.days / 30.4)} 個月後`
  : it.status === 'projected' ? `約 ${Math.max(1, Math.round(it.days / 7))} 週後` : `${it.days} 天後`);

function payoutRow(it) {
  const [badge, sub] = FC_STATUS[it.status](it);
  const paid = _divYields?.events[`${it.symbol}|${it.ex_date}`]; // gone ex-dividend: its 單次殖利率 is known
  const guess = it.status === 'projected';
  return `<li class="fc-item${guess ? ' fc-guess' : ''}">
    <div class="fc-when"><strong>${payDay(it)}</strong><span>${payWait(it)}</span></div>
    <div class="fc-what">
      <div class="fc-head"><strong>${stockHTML(it.symbol)}</strong>${badge ? `<span class="lt-badge lt-badge-direct">${badge}</span>` : ''}<span class="pf-weight">${guess ? '參考 ' : ''}${fmtTWD(it.amount_twd)}</span></div>
      <div class="pf-row-sub">${sub}</div>
      ${paid ? `<div class="pf-row-sub">${yieldTag(paid)}</div>` : ''}
    </div>
  </li>`;
}

/** 待記錄的股利 and 接下來的股利: one comparison with Yahoo (js/server/dividends.js), checked whenever the page opens. */
async function loadDividendForecast() {
  let r;
  try {
    r = await api('/api/dividends/forecast');
  } catch (err) {
    _divForecast = null;
    setStat('div-next', '--');
    document.getElementById('div-fc-card').hidden = true;
    document.getElementById('div-todo').hidden = true;
    document.getElementById('div-todo-count').textContent = '';
    document.getElementById('div-todo-hint').innerHTML = `${escapeHtml(err.status === 503 ? err.message : '暫時連不到 Yahoo，沒辦法比對。')}${retryDividends()}`;
    return;
  }
  _divForecast = r;
  renderDividendForecast();
  renderDividendSuggestions();
}
const retryDividends = () => '<button type="button" class="inline-edit" data-action="retry-dividend-forecast">再試一次</button>';

/** 接下來的股利: a timeline, one row per payout, soonest first. */
function renderDividendForecast() {
  const card = document.getElementById('div-fc-card');
  const hint = document.getElementById('div-fc-hint');
  const rows = document.getElementById('div-fc-rows');
  const r = _divForecast;
  const { items } = r;
  const next = items[0];
  setStat('div-next', next ? payDay(next) : '--', next ? `${stockHTML(next.symbol)}・${payWait(next)}` : '');
  card.hidden = !items.length && !r.none.length && !r.errors.length;
  const notes = [];
  if (items.some(it => it.status === 'projected')) notes.push('空心點還沒公告，時間和金額是照去年同期推估，只當參考。');
  if (r.none.length) notes.push(`${r.none.map(stockText).join('、')} 過去一年沒有配息，沒有列出。`);
  if (r.unsure.length) notes.push(`${r.unsure.map(stockText).join('、')} 還沒查過配息組成，補充保費沒有扣。`);
  if (r.errors.length) notes.push(`${r.errors.length} 檔查不到除息資料。`);
  hint.textContent = notes.join('');
  let year = todayStr().slice(0, 4);
  const lines = items.map(it => {
    const y = it.pay_date.slice(0, 4);
    const head = y !== year ? `<li class="fc-year">${y} 年</li>` : '';
    year = y;
    return head + payoutRow(it);
  });
  const list = (ls) => `<ol class="fc-line">${ls.join('')}</ol>`;
  const rest = lines.slice(FC_SHOWN);
  const open = rows.querySelector('details')?.open; // drawn again when the yields arrive
  rows.innerHTML = (lines.length ? list(lines.slice(0, FC_SHOWN)) : '') +
    (rest.length ? `<details class="fold fc-more"${open ? ' open' : ''}><summary>後面還有 ${rest.length} 筆</summary>${list(rest)}</details>` : '');
}

/** 股利來源 (js/server/dividends.js dividendSources): each year split by stock, and what moved it. */
async function loadDividendSources() {
  let r;
  try {
    r = await api('/api/dividends/sources');
  } catch (err) {
    return; // the records below still show
  }
  const has = r.all.count > 0;
  setStat('div-ytd', has ? fmtTWD(r.ytd.total) : '--',
    r.ytd.change == null ? '' : `比去年同期 ${plSpan(r.ytd.change, signedWan)}`);
  setStat('div-ttm', has ? fmtTWD(r.ttm.total) : '--', has ? `平均每月 ${fmtTWD(r.ttm.monthly)}` : '');
  setStat('div-all', has ? fmtTWD(r.all.total) : '--', has ? `${r.all.count} 筆，${r.all.since} 年起` : '');
  const card = document.getElementById('div-sources-card');
  card.hidden = !r.years.length;
  if (!r.years.length) return;
  const color = sourceColors(r, document.getElementById('div-sources-legend'));

  const max = Math.max(...r.years.map(y => y.total));
  document.getElementById('div-sources-rows').innerHTML = r.years.map(y => {
    const drivers = y.drivers.map(x => `${escapeHtml(stockText(x.symbol))} <span class="${plClass(x.delta)}">${signedWan(x.delta)}</span>`).join('、');
    return `<div class="pf-row">
      <div class="pf-row-head"><strong>${y.year}</strong><span class="pf-weight">${fmtTWD(y.total)}</span></div>
      <div class="source-bar cat-track lt-stack" aria-hidden="true" style="width:${y.total / max * 100}%">${y.parts.map(p =>
        `<span style="width:${p.amount / y.total * 100}%;background:${color(p.symbol)}" title="${escapeAttr(stockText(p.symbol))} ${fmtTWD(p.amount)}"></span>`).join('')}</div>
      <div class="pf-row-sub">${y.parts.slice(0, 3).map(p => `${escapeHtml(stockText(p.symbol))} ${sharePct(p.amount / y.total * 100)}`).join(' · ')}${
        changeLine(y, drivers)}</div>
    </div>`;
  }).join('');

  const t = r.ttm;
  document.getElementById('div-sources-hint').innerHTML = t.total > 0
    ? `近 12 個月 ${fmtTWD(t.total)}，${escapeHtml(stockText(t.parts[0].symbol))} 佔 ${sharePct(t.top_share)}` +
      (t.top_share >= 50 ? '：股利現金流大多靠這一檔，它的配息政策一改變，整體股利就會跟著變。' : '。')
    : '近 12 個月沒有股利。';
}

function renderDividends() {
  const year = document.getElementById('div-year-filter').value;
  const list = _dividends.filter(d => !year || d.date.startsWith(year));
  const totalTwd = list.reduce((s, d) => s + d.amount_twd, 0);
  document.getElementById('div-count').textContent = list.length ? `${list.length} 筆・${fmtTWD(totalTwd)}` : '';

  const tbody = document.getElementById('div-body');
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">尚無股利紀錄</td></tr>';
    return;
  }
  tbody.innerHTML = list.map(d => {
    const fc = n => fmtCur(n, d.currency);
    return `
      <tr>
        <td>${d.date}</td>
        <td>${symLinkHTML(d.symbol, true)}${recordYield(d)}</td>
        <td>${d.market === 'TW' ? '台股' : '美股'}</td>
        <td class="positive">${fc(d.amount)}</td>
        <td>${d.withheld ? fc(d.withheld) : '--'}${d.unverified ? ' <button type="button" class="inline-edit" data-action="open-mix">⚠ 待核對</button>' : ''}${d.mix ? mixTag(d) : ''}</td>
        <td>${escapeHtml(d.note || '')}</td>
        <td>
          ${rowBtn('edit', 'edit-dividend', { id: d.id })}
          ${rowBtn('delete', 'delete-dividend', { id: d.id })}
        </td>
      </tr>`;
  }).join('');
}

// Amount labels follow the market: explicit choice, else the symbol (.TW/.TWO = 台股)
function updateDividendCurrency() {
  const form = document.getElementById('div-form');
  let market = form.querySelector('[name="market"]').value;
  if (!market) {
    const sym = form.querySelector('[name="symbol"]').value.trim().toUpperCase();
    market = isTW(sym) || !sym ? 'TW' : 'US';
  }
  const label = market === 'TW' ? 'NT$' : 'US$';
  form.querySelectorAll('.div-cur').forEach(el => { el.textContent = label; });
}

// ---- ETF 配息組成 (js/server/etfmix.js): the user's AI looks up how much of each ETF payout is 股利所得 ----

/** The 股利紀錄 card's button (any ETF payout) and note (some still to look up). */
async function loadMixStatus() {
  const { count, again, unverified } = await api('/api/dividends/mix');
  document.getElementById('div-mix-btn').hidden = !count;
  const note = document.getElementById('div-mix-note');
  note.hidden = !count || again;
  note.textContent = unverified
    ? `⚠ ${unverified} 筆 ETF 配息的補充保費是估的，可能不準。按「AI 查 ETF 組成」就能算對。`
    : `${count} 筆 ETF 配息還沒查組成，查了才知道報稅時有多少算股利所得。`;
}

/** `year`: opened from that 年度總覽, whose payouts are asked about however old. */
async function openMixModal(year = '') {
  const { count, again, prompt } = await api(`/api/dividends/mix?year=${year}`);
  document.getElementById('mix-count').textContent = again ? `都查過了，可以重查 ${count} 筆有沒有更新` : `${count} 筆要查`;
  document.getElementById('mix-prompt').value = prompt;
  document.getElementById('mix-text').value = '';
  previewMix();
  openForm('modal-mix');
}

/** What the pasted reply gives, one ticked row per record; nothing is saved until 套用. */
async function previewMix() {
  const text = document.getElementById('mix-text').value;
  const out = document.getElementById('mix-preview');
  let r = null;
  let error = '';
  if (text.trim()) {
    try { r = await api('/api/dividends/mix/parse', { method: 'POST', body: JSON.stringify({ text }) }); } catch (err) { error = err.message; }
    if (text !== document.getElementById('mix-text').value) return; // edited meanwhile: its own preview draws it
  }
  const warn = (title, items) => (items.length ? `<div class="import-warning">⚠ ${title}<br>${items.map(escapeHtml).join('<br>')}</div>` : '');
  if (error) out.innerHTML = `<p class="import-error">${escapeHtml(error)}</p>`;
  else out.innerHTML = r ? r.rows.map(mixRow).join('') + warn('AI 查不到，先維持原樣：', r.missing) + warn('這幾筆不能用：', r.errors) : '';
  markMixPicked();
}

/** The working behind an ETF payout's premium (dividends.js premiumByMix), as lines of plain text. */
const mixMath = ({ gross, parts, premium, rate_pct, threshold }) => [
  ...parts.map(p => `${p.label}：${fmtTWD(gross)} × ${fmtNum(p.pct, 2)}% ＝ ${fmtTWD(p.amount)}${p.amount < threshold ? `，不到 NT$ ${fmtNum(threshold)}，不用扣` : ''}`),
  premium ? `補充保費 ${fmtNum(rate_pct, 2)}% ＝ ${fmtTWD(premium)}` : '不用扣補充保費',
];

/** A looked-up ETF record's 組成 under its 已扣稅費; tapping it shows the working and the source. */
function mixTag({ mix, withheld, unverified }) {
  const tip = [
    ...mixMath(mix),
    ...(withheld !== mix.premium && !unverified ? [`紀錄是 ${fmtTWD(withheld)}，以紀錄為準`] : []),
    mix.announced ? `公告日期 ${mix.announced}` : '沒有公告日期',
  ].join('\n');
  return `<div><small class="text-muted" title="${escapeAttr(tip)}"${/^https?:/i.test(mix.source) ? ` data-tip-href="${escapeAttr(mix.source)}"` : ''}>股利所得 ${fmtNum(mix.dividend_pct, 2)}%${mix.interest_pct ? `、利息所得 ${fmtNum(mix.interest_pct, 2)}%` : ''} ⓘ</small></div>`;
}

function mixRow(row) {
  const { id, mix, premium, before, after, changed, doubt } = row;
  const lines = [
    ...mixMath(row),
    ...(doubt ? ['<span class="import-flag">⚠ 比例不到 1%，請點來源確認 AI 沒有把百分比寫成小數</span>'] : []),
    changed ? `<strong>已扣稅費 ${fmtTWD(before.withheld)} → ${fmtTWD(after.withheld)}，實收 ${fmtTWD(before.amount)} → ${fmtTWD(after.amount)}</strong>`
      : before.withheld === premium ? '金額不用改' : `你填的已扣稅費 ${fmtTWD(before.withheld)} 不會動`,
    [mix.announced && `公告 ${mix.announced}`, mix.source ? `<a href="${escapeAttr(mix.source)}" target="_blank" rel="noopener noreferrer">看來源</a>` : '沒有附來源，請自己確認'].filter(Boolean).join(' · '),
  ];
  return `<div class="pf-row"><label class="inline-check"><input type="checkbox" class="mix-cb" value="${id}" checked data-change="mark-mix-picked"> <strong>${escapeHtml(stockText(mix.symbol))}（${mix.date}）</strong></label>
    <div class="pf-row-sub">${lines.join('<br>')}</div></div>`;
}

const mixPicked = () => [...document.querySelectorAll('.mix-cb:checked')].map(cb => Number(cb.value));

function markMixPicked() {
  const n = mixPicked().length;
  const btn = document.getElementById('mix-apply');
  btn.disabled = !n;
  btn.textContent = n ? `套用 ${n} 筆` : '套用';
}

async function applyMix() {
  try {
    const { saved, changed } = await api('/api/dividends/mix/commit', { method: 'POST', body: JSON.stringify({ text: document.getElementById('mix-text').value, ids: mixPicked() }) });
    closeDialog('modal-mix');
    toast(`已存 ${saved} 筆配息組成${changed ? `，更正 ${changed} 筆股利的金額` : '，股利金額不用改'}`, 'success');
    onTabActivated(document.body.dataset.tab); // opened from 股利 or 年度總覽
  } catch (err) {
    toast('套用失敗: ' + err.message, 'error');
  }
}

const _divTicks = new Map(); // the user's own ticks (by key), kept when the list is drawn again
let _divWaiting = false; // also list the payouts whose estimated payment date hasn't come

/** 待記錄的股利: what Yahoo has and the records don't. */
function renderDividendSuggestions() {
  const { suggestions, errors, skipped } = _divForecast;
  const due = suggestions.filter(s => s.due).length;
  const waiting = suggestions.length - due;
  const link = (text, action) => `<button type="button" class="inline-edit" data-action="${action}">${text}</button>`;
  document.getElementById('div-todo-count').textContent = due ? `${due} 筆` : '';
  document.getElementById('div-todo-hint').innerHTML = [
    due ? 'Yahoo 有、你還沒記的股利。對照券商的入帳金額，勾選後一次記下。' : errors.length ? '' : '✓ 已經入帳的都記好了。',
    ...(waiting ? [`另外 ${waiting} 筆已除息、等入帳。${link(_divWaiting ? '收起' : '已經收到了？', 'toggle-dividend-waiting')}`] : []),
    ...(errors.length ? [`<span title="${escapeAttr(errors.join('\n'))}">⚠ ${errors.length} 檔查不到除息資料 ⓘ</span>${retryDividends()}`] : []),
    ...(skipped ? [`略過了 ${skipped} 筆。${link('放回來', 'restore-skipped-dividends')}`] : []),
  ].filter(Boolean).join(' ');
  // data-idx stays the index into the full list so the picked rows are the right ones
  const rows = suggestions.map((s, i) => ({ s, i })).filter(({ s }) => s.due || _divWaiting).sort((a, b) => b.s.due - a.s.due);
  document.getElementById('div-todo').hidden = !rows.length;
  document.getElementById('div-suggest-body').innerHTML = rows.map(({ s, i }) => {
    const fc = n => fmtCur(n, s.currency);
    const stock = s.kind === 'stock';
    return `
      <tr>
        <td><input type="checkbox" class="div-suggest-cb" data-idx="${i}" aria-label="選取 ${escapeAttr(stockText(s.symbol))} ${s.ex_date}"${_divTicks.get(s.key) ?? s.due ? ' checked' : ''}></td>
        <td>${s.ex_date}</td>
        <td><strong>${stockHTML(s.symbol)}</strong>${s.due ? '' : `<div><small class="text-muted">約 ${mdText(s.pay_date)} 入帳</small></div>`}</td>
        <td>${stock ? `配股：每千股 ${fmtNum(s.per_thousand, 2)} 股` : `${s.currency === 'TWD' ? 'NT$' : '$'}${perShareText(s.per_share)}`}</td>
        <td>${fmt(s.shares)}</td>
        <td class="positive">${stock ? `+${fmt(s.new_shares)} 股` : fc(s.amount)}</td>
        <td>${s.unsure ? '<span class="text-muted">ETF，記下後再查</span>' : !stock && s.withheld ? fc(s.withheld) : '--'}</td>
      </tr>`;
  }).join('');
  markSuggestionsPicked();
}

const suggestionOf = (cb) => _divForecast.suggestions[Number(cb.dataset.idx)];
const pickedSuggestions = () => [...document.querySelectorAll('.div-suggest-cb:checked')].map(suggestionOf);

function markSuggestionsPicked() {
  const boxes = [...document.querySelectorAll('.div-suggest-cb')];
  for (const cb of boxes) {
    const s = suggestionOf(cb);
    if (cb.checked === s.due) _divTicks.delete(s.key); else _divTicks.set(s.key, cb.checked);
  }
  const n = boxes.filter(cb => cb.checked).length;
  document.getElementById('div-suggest-all').checked = n > 0 && n === boxes.length;
  document.getElementById('div-import-btn').textContent = `記下選取的 ${n} 筆`;
  document.getElementById('div-import-btn').disabled = document.getElementById('div-skip-btn').disabled = !n;
}

async function skipDividendSuggestions() {
  const picked = pickedSuggestions();
  await api('/api/dividend-skips', { method: 'POST', body: JSON.stringify(picked.map(s => s.key)) });
  toast(`略過了 ${picked.length} 筆，之後不再列出`, 'success');
  await loadDividendForecast();
}

async function restoreSkippedDividends() {
  await api('/api/dividend-skips', { method: 'DELETE' });
  await loadDividendForecast();
}

function toggleAllSuggestions(checked) {
  document.querySelectorAll('.div-suggest-cb').forEach(cb => { cb.checked = checked; });
  markSuggestionsPicked();
}

async function importDividendSuggestions() {
  const picked = pickedSuggestions();
  try {
    await api('/api/dividends/batch', {
      method: 'POST',
      body: JSON.stringify(picked.map(s => {
        const base = { symbol: s.symbol, market: s.market, currency: s.currency, ex_date: s.ex_date };
        return s.kind === 'stock'
          ? { ...base, kind: 'stock', shares: s.new_shares, note: `配股：每千股 ${s.per_thousand} 股 × ${s.shares} 股（Yahoo 估算，日期為除權日）` }
          : { ...base, amount: s.amount, withheld: s.withheld, date: s.ex_date, note: `Yahoo 估算：每股 ${s.per_share} × ${s.shares} 股（日期為除息日）` };
      })),
    });
    document.getElementById('div-todo').hidden = true; // until compared again: a second press would record them twice
    const nStock = picked.filter(s => s.kind === 'stock').length;
    toast(`已記下 ${picked.length - nStock} 筆股利${nStock ? `、${nStock} 筆配股（記在交易紀錄）` : ''}`, 'success');
    if (nStock) { loadHoldings(); loadTransactions(); }
    loadDividends();
  } catch (err) {
    toast('記錄失敗: ' + err.message, 'error');
    loadDividends();
  }
}

async function submitDividend(e) {
  e.preventDefault();
  const form = e.target;
  const data = {
    symbol: form.querySelector('[name="symbol"]').value.trim().toUpperCase(),
    amount: form.querySelector('[name="amount"]').value,
    withheld: form.querySelector('[name="withheld"]').value,
    date: form.querySelector('[name="date"]').value,
    ex_date: form.querySelector('[name="ex_date"]').value,
    note: form.querySelector('[name="note"]').value,
  };
  data.market = form.querySelector('[name="market"]').value; // '' lets the server infer from the symbol
  const editId = form.dataset.editId;
  try {
    if (editId) {
      await api(`/api/dividends/${editId}`, { method: 'PUT', body: JSON.stringify(data) });
      toast('股利已更新', 'success');
    } else {
      await api('/api/dividends', { method: 'POST', body: JSON.stringify(data) });
      toast('股利已記錄', 'success');
    }
    closeDialog('modal-dividend');
    loadDividends();
  } catch (err) {
    toast('儲存股利失敗: ' + err.message, 'error');
  }
}

/** The dialog to add a dividend by hand, or edit one of the records. */
function openDividendModal(id) {
  const d = _dividends.find(x => x.id === id);
  if (id != null && !d) return; // gone since the list was drawn
  const form = document.getElementById('div-form');
  form.reset();
  if (d) form.dataset.editId = id;
  else delete form.dataset.editId;
  fillForm(form, d ? { ...d, withheld: d.withheld || 0, ex_date: d.ex_date || '', note: d.note || '' } : { market: '', date: todayStr() });
  document.getElementById('div-modal-title').textContent = d ? `編輯股利 · ${stockText(d.symbol)}` : '手動新增股利';
  showNearExDates(d);
  updateDividendCurrency();
  openForm('modal-dividend');
}

const deleteDividend = (id) => deleteRecord(`/api/dividends/${id}`, { title: '刪除這筆股利？' }, loadDividends, '股利已刪除');

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'new-dividend': () => openDividendModal(),
  'edit-dividend': (el) => openDividendModal(Number(el.dataset.id)),
  'delete-dividend': (el) => deleteDividend(Number(el.dataset.id)),
  'pick-ex-date': (el) => { document.querySelector('#div-form [name=ex_date]').value = el.dataset.date; },
  'retry-dividend-forecast': (el) => withBusy(el, loadDividendForecast),
  'open-mix': (el) => openMixModal(el.dataset.year),
  'preview-mix': () => previewMix(),
  'mark-mix-picked': () => markMixPicked(),
  'apply-mix': (el) => withBusy(el, applyMix),
  'toggle-dividend-waiting': () => { _divWaiting = !_divWaiting; renderDividendSuggestions(); },
  'restore-skipped-dividends': (el) => withBusy(el, restoreSkippedDividends),
  'skip-dividend-suggestions': (el) => withBusy(el, skipDividendSuggestions),
  'import-dividend-suggestions': (el) => withBusy(el, importDividendSuggestions),
  'toggle-all-suggestions': (el) => toggleAllSuggestions(el.checked),
  'mark-suggestions-picked': () => markSuggestionsPicked(),
  'render-dividends': () => renderDividends(),
  'update-dividend-currency': () => updateDividendCurrency(),
  'save-dividend': (el, e) => guardSubmit(e.target, () => submitDividend(e)),
});
