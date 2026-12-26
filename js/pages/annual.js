// 年度總覽。

let _annualYear = 0; // the year on screen (0: not chosen yet)
/** A stored UTC 'YYYY-MM-DD HH:MM:SS' as a local date */
const savedAt = (s) => (s ? localDateStr(new Date(s.replace(' ', 'T') + 'Z')).replaceAll('-', '/') : '');

/** Draws the year's numbers, its prompt and the saved reviews; `year` omitted: the one on screen, else the default. */
async function loadAnnual(year = _annualYear) {
  try {
    const [{ years, default: def }, reviews] = await Promise.all([api('/api/annual/years'), api('/api/annual/reviews')]);
    if (!years.includes(year)) year = def;
    _annualYear = year;
    const sel = document.getElementById('annual-year');
    fillYearFilter(sel, years.map(String), null);
    sel.value = String(year);
    document.getElementById('annual-y1').textContent = year;
    document.getElementById('annual-y2').textContent = year;
    renderAnnualReviews(reviews);
    document.getElementById('annual-stats').innerHTML = '<p class="form-hint"><span class="spinner" aria-hidden="true"></span>計算中…</p>';
    document.getElementById('annual-tax-card').hidden = true; // not last year's numbers under this year
    const { facts, prompt } = await api(`/api/annual/${year}`);
    if (year !== _annualYear) return; // another year was picked meanwhile
    renderAnnualStats(facts);
    document.getElementById('annual-prompt').value = prompt;
  } catch (err) {
    showToast('載入年度總覽失敗：' + err.message, 'error');
  }
}

/** The year's key numbers as stat tiles (all worked out in js/server/annual.js; privacy mode masks amounts). */
function renderAnnualStats(f) {
  const nw = f.net_worth;
  const cf = f.cashflow;
  const total = f.investing.total;
  const r = f.returns;
  const tile = (label, value, sub = '') => `<div class="stat-card"><div class="stat-label">${label}</div><div class="stat-value">${value}</div>${sub ? `<div class="stat-sub">${sub}</div>` : ''}</div>`;
  const lastYear = cf.up_to ? '去年同期' : '去年';
  const vsPrev = (prev, pct) => (pct == null ? '' : `${lastYear} ${fmtTWD(prev)}（${fmtPct(pct)}）`);
  const groups = [];
  groups.push(['淨資產', nw ? [
    tile(`${f.current ? '今年到目前' : '全年'}變化`, plSpan(nw.change), `${fmtTWD(nw.start)} → ${fmtTWD(nw.end)}${nw.partial ? '（年中才開始記錄）' : ''}`),
    tile('來自投資', plSpan(nw.investing), `股價 ${fmtTWD(nw.price)} · 股利 ${fmtTWD(nw.dividends)}`),
    ...(nw.other ? [tile('其他資產', plSpan(nw.other), '自己填的價值變化')] : []),
    tile('存入與其他', plSpan(nw.savings), '變化扣掉投資賺的：存下來的錢等'),
  ] : [tile('變化', '--', '這一年的資產快照不夠，算不出來')]]);
  groups.push(['收支', cf.months ? [
    tile('收入', fmtTWD(cf.income), vsPrev(cf.prev?.income, cf.income_change)),
    tile('支出', fmtTWD(cf.expense), vsPrev(cf.prev?.expense, cf.expense_change)),
    tile('儲蓄率', rateText(cf.saving_rate), `${cf.months} 個月有記帳${cf.prev?.saving_rate != null ? ` · ${lastYear} ${rateText(cf.prev.saving_rate)}` : ''}`),
  ] : [tile('收支', '--', '這一年沒有記帳')]]);
  const bench = r && r.bench.length ? r.bench.map(b => `${b.label} ${fmtPct(b.pct)}`).join(' · ') : '';
  groups.push(['投資', [
    tile('報酬率', r && r.markets.ALL != null ? plSpan(r.markets.ALL, fmtPct) : '--', bench ? `同期 ${bench}` : ''),
    tile('股利', fmtTWD(total.dividends), total.withheld ? `另被預扣 ${fmtTWD(total.withheld)}` : ''),
    tile('已實現損益', plSpan(total.realized), f.costs ? `手續費＋稅 ${fmtTWD(f.costs.total)}` : ''),
  ]]);
  document.getElementById('annual-stats').innerHTML = groups.map(([label, tiles]) =>
    `<div class="stats-group-label">${label}</div><div class="dash-stats">${tiles.join('')}</div>`).join('');
  renderAnnualTax(f);
}

const DIVIDEND_TAX_LAW = 'https://www.etax.nat.gov.tw/etwmain/tax-info/understanding/tax-q-and-a/national/individual-income-tax/taxation-scope/which-income/YmDoYM2';

/** 報稅資料's 股利 合併／分開計稅 row: [label, value, sub]. The numbers are the server's (incometax.js). */
function dividendChoiceRow({ year, current, dividend_choice: { salary, est } }) {
  if (!est) return ['股利怎麼報比較划算', '--', `App 裡沒有 ${year - 1911} 年度的所得稅級距，沒辦法估`];
  const tip = `合併計稅：股利併入所得一起算，再抵減股利的 ${fmtNum(est.credit_pct, 1)}%（一戶最多 NT$ ${fmtNum(est.credit_max)}，抵不完可以退）。\n分開計稅（分離課稅）：股利單獨課 ${fmtNum(est.separate_pct)}%。\n這裡以單身、沒有扶養親屬、標準扣除額粗估，只算薪資和股利。`;
  const label = `<span title="${escapeAttr(tip)}" data-tip-href="${DIVIDEND_TAX_LAW}">股利怎麼報比較划算 ⓘ</span>`;
  if (!salary.amount) return [label, '--', '沒有這一年的薪資紀錄。到 <a href="#ai" onclick="goToTab(\'llm\'); return false">AI 分析 › 關於你</a> 填「稅後月收入」就能估'];
  const extra = (v) => (v < 0 ? `少繳（或退稅）${fmtTWD(-v)}` : `多繳 ${fmtTWD(v)}`);
  const from = salary.source === 'profile' ? '「關於你」的收入' : `${current ? '今年到目前' : '這一年'}記錄的薪資、獎金`;
  return [label, est.best === 'combined' ? '合併計稅' : '分開計稅',
    `因為股利，合併計稅${extra(est.combined)}、分開計稅${extra(est.separate)}。` +
    (est.threshold ? `股利所得超過約 ${fmtWan(est.threshold)}，才換成分開計稅划算` : '依這個收入，股利不論多少都是分開計稅划算') +
    `<br>粗估：全年薪資以${from} ${fmtTWD(salary.amount)} 計（這是實領，報稅的薪資會再高一點）。申報時以系統試算為準`];
}

/** 報稅資料 (js/server/annual.js taxSummary): the numbers a tax return asks for, with what to check. */
function renderAnnualTax(f) {
  const t = f.tax;
  const card = document.getElementById('annual-tax-card');
  card.hidden = !t.any;
  if (card.hidden) return;
  document.getElementById('annual-tax-y').textContent = `${f.year} 年度，${f.year + 1} 年 5 月申報${f.current ? '・今年到目前' : ''}`;
  document.getElementById('annual-tax-fx').textContent = f.fx_daily ? '美元依入帳日或成交日的匯率換算。' : '還沒取得每日匯率（離線或沒有行情來源），美元暫時依目前匯率換算。';
  const row = (label, value, sub = '') => `<div class="settings-row"><div><strong>${label}</strong>${sub ? `<p class="form-hint">${sub}</p>` : ''}</div><span class="tax-value">${value}</span></div>`;
  const list = (symbols) => symbols.map(s => `${escapeHtml(stockText(s.symbol))} ${fmtTWD(s.amount)}`).join('、');
  const rows = [];
  if (t.tw.any) {
    rows.push('<div class="stats-group-label">綜合所得稅</div>');
    const { taxed } = t.tw;
    const mixBtn = `<button type="button" class="inline-edit" onclick="openMixModal(${f.year})">AI 查 ETF 組成</button>`;
    if (t.tw.dividends) rows.push(row('台股現金配息', fmtTWD(t.tw.dividends), `含被扣的補充保費：${list(t.tw.symbols)}`));
    if (t.tw.has_etf || taxed.bonus) {
      rows.push(row('要報稅的金額', fmtTWD(taxed.total),
        `股利所得 ${fmtTWD(taxed.dividend)}${taxed.bonus ? `（含配股以面額計 ${fmtTWD(taxed.bonus)}）` : ''}${taxed.interest ? `、利息所得 ${fmtTWD(taxed.interest)}` : ''}。個股整筆算${t.tw.has_etf ? '，ETF 只算配息組成裡的這兩項' : ''}；以扣繳憑單為準` +
        (taxed.unknown.count ? `<br>⚠ ${taxed.unknown.count} 筆 ETF 配息（${fmtTWD(taxed.unknown.amount)}）還沒查組成，沒算進來${mixBtn}` : '')));
    }
    if (f.dividend_choice) rows.push(row(...dividendChoiceRow(f)));
    if (t.tw.nhi) {
      const rate = `${fmtNum(t.tw.nhi_rate_pct, 2)}%`;
      const how = t.tw.nhi_items.map(d => {
        const base = d.parts?.map(p => fmtTWD(d.gross) + (p.pct != null ? ` × ${fmtNum(p.pct, 2)}%（${p.label}）` : '')).join('＋');
        return `${escapeHtml(stockText(d.symbol))}（${d.date.slice(5)}）` +
          (base ? `${d.parts.length > 1 ? `(${base})` : base} × ${rate} ＝ ${fmtTWD(d.withheld)}` : `股利紀錄填的 ${fmtTWD(d.withheld)}`) +
          (d.unverified ? ` ⚠ 這是估的，ETF 通常沒這麼多${mixBtn}` : '');
      });
      rows.push(row('已扣二代健保補充保費', fmtTWD(t.tw.nhi),
        `單筆股利所得或利息所得滿 NT$ ${fmtNum(t.tw.nhi_threshold)} 時，發放單位先扣 ${rate}，不是所得稅。把股利紀錄的「已扣稅費」加起來：<br>${how.join('<br>')}`));
    }
  }
  if (t.us.any) {
    rows.push('<div class="stats-group-label">海外所得（最低稅負制）</div>');
    rows.push(row('海外所得合計', fmtTWD(t.us.overseas), `股利 ${fmtTWD(t.us.dividends)}＋已實現損益（台幣計，含匯差）${fmtTWD(t.us.realized_counted)}${t.us.realized < 0 ? `（虧損 ${fmtTWD(-t.us.realized)} 以 0 計）` : ''}`));
    if (t.us.dividends) rows.push(row('美股股利（預扣前）', fmtTWD(t.us.dividends), list(t.us.symbols)));
    if (t.us.withheld) rows.push(row('美國已預扣的稅', fmtTWD(t.us.withheld), '有券商的 1042-S，可以用來扣抵基本稅額'));
  }
  document.getElementById('annual-tax-rows').innerHTML = rows.join('');
}

/**
 * The AI's reply is Markdown: its headings, bullets and **bold** shown as such (escaped first, nothing else
 * interpreted); a table or anything fancier stays as plain text lines.
 */
function reviewHTML(text) {
  const inline = s => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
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

/** Saved reviews, newest first, each folded (the year on screen open), and the note under the paste box. */
function renderAnnualReviews(reviews) {
  const y = _annualYear;
  const mine = reviews.find(r => r.year === y);
  document.getElementById('annual-review-note').textContent = mine
    ? `已存 ${y} 年的回顧（${savedAt(mine.updated_at)}，在下面）；再貼一次儲存會換成新的。`
    : (reviews.some(r => r.year === y - 1) ? `提示詞裡已帶上 ${y - 1} 年存下的回顧，AI 會對照去年的計畫。` : '');
  document.getElementById('annual-saved-card').hidden = !reviews.length;
  document.getElementById('annual-saved').innerHTML = reviews.map(r => `
    <details class="annual-saved"${r.year === y ? ' open' : ''}>
      <summary>${r.year} 年<span class="card-meta">存於 ${savedAt(r.updated_at)}</span></summary>
      <div class="annual-review-text">${reviewHTML(r.review)}</div>
      <div class="form-actions"><button type="button" class="btn btn-outline btn-sm" onclick="withBusy(this, () => deleteAnnualReview(${r.year}))">刪除</button></div>
    </details>`).join('');
}

/** Saving or deleting changes only the saved list (the numbers and the prompt stay) */
const reloadAnnualReviews = async () => renderAnnualReviews(await api('/api/annual/reviews'));

async function submitAnnualReview() {
  const box = document.getElementById('annual-review');
  const review = box.value.trim();
  if (!review) return showToast('請先貼上 AI 的回覆', 'error');
  try {
    await api(`/api/annual/${_annualYear}`, { method: 'PUT', body: JSON.stringify({ review }) });
    box.value = ''; // it's in 存下來的回顧 now
    showToast(`已存 ${_annualYear} 年的回顧`, 'success');
    await reloadAnnualReviews();
  } catch (err) {
    showToast('儲存失敗：' + err.message, 'error');
  }
}

async function deleteAnnualReview(year) {
  const { rows } = await api(`/api/annual/${year}`, { method: 'DELETE' });
  if (rows.length) undoToast(`已刪除 ${year} 年的回顧`, { path: '/api/annual/restore', rows, noun: '回顧', reload: reloadAnnualReviews });
  await reloadAnnualReviews();
}
