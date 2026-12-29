// 年度總覽的報稅資料卡（計算在 js/server/annual_tax.js）。

import { escapeAttr, escapeHtml, fmtNum, fmtTWD, fmtWan, fold } from '../ui/core.js';
import { stockText } from '../ui/stocks.js';

const DIVIDEND_TAX_LAW = 'https://www.etax.nat.gov.tw/etwmain/tax-info/understanding/tax-q-and-a/national/individual-income-tax/taxation-scope/which-income/YmDoYM2';

/** 報稅資料's 股利 合併／分開計稅 row: [label, value, sub]. The numbers are the server's (incometax.js). */
function dividendChoiceRow({ year, current, dividend_choice: { salary, est } }) {
  if (!est) return ['股利怎麼報比較划算', '--', `App 裡沒有 ${year - 1911} 年度的所得稅級距，沒辦法估`];
  const tip = `合併計稅：股利併入所得一起算，再抵減股利的 ${fmtNum(est.credit_pct, 1)}%（一戶最多 NT$ ${fmtNum(est.credit_max)}，抵不完可以退）。\n分開計稅（分離課稅）：股利單獨課 ${fmtNum(est.separate_pct)}%。\n這裡以單身、沒有扶養親屬、標準扣除額粗估，只算薪資和股利。`;
  const label = `<span title="${escapeAttr(tip)}" data-tip-href="${DIVIDEND_TAX_LAW}">股利怎麼報比較划算 ⓘ</span>`;
  if (!salary.amount) return [label, '--', '沒有這一年的薪資紀錄。到 <a href="#ai" data-action="open-profile" data-field="income">AI 分析 › 關於你</a> 填「稅後月收入」就能估'];
  const extra = (v) => (v < 0 ? `少繳（或退稅）${fmtTWD(-v)}` : `多繳 ${fmtTWD(v)}`);
  const from = salary.source === 'profile' ? '「關於你」的收入' : `${current ? '今年到目前' : '這一年'}記錄的薪資、獎金`;
  return [label, est.best === 'combined' ? '合併計稅' : '分開計稅',
    `因為股利，合併計稅${extra(est.combined)}、分開計稅${extra(est.separate)}。` +
    (est.threshold ? `股利所得超過約 ${fmtWan(est.threshold)}，才換成分開計稅划算` : '依這個收入，股利不論多少都是分開計稅划算') +
    `<br>粗估：全年薪資以${from} ${fmtTWD(salary.amount)} 計（這是實領，報稅的薪資會再高一點）。申報時以系統試算為準`];
}

/** 報稅資料 (js/server/annual_tax.js taxSummary): the numbers a tax return asks for, with what to check. */
export function renderAnnualTax(f) {
  const t = f.tax;
  const card = document.getElementById('annual-tax-card');
  card.hidden = !t.any;
  if (card.hidden) return;
  document.getElementById('annual-tax-y').textContent = `${f.year} 年度，${f.year + 1} 年 5 月申報${f.current ? '・今年到目前' : ''}`;
  document.getElementById('annual-tax-fx').textContent = f.fx_daily ? '美元依入帳日或成交日的匯率換算。' : '還沒取得每日匯率（離線或沒有行情來源），美元暫時依目前匯率換算。';
  const row = (label, value, sub = '') => `<div class="settings-row"><div><strong>${label}</strong>${sub ? `<div class="form-hint">${sub}</div>` : ''}</div><span class="tax-value">${value}</span></div>`;
  const list = (symbols) => symbols.map(s => `${escapeHtml(stockText(s.symbol))} ${fmtTWD(s.amount)}`).join('、');
  const rows = [];
  if (t.tw.any) {
    rows.push('<div class="stats-group-label">綜合所得稅</div>');
    const { taxed } = t.tw;
    const mixBtn = `<button type="button" class="inline-edit" data-action="open-mix" data-year="${f.year}">AI 查 ETF 組成</button>`;
    if (t.tw.dividends) rows.push(row('台股現金配息', fmtTWD(t.tw.dividends), `含被扣的補充保費：${list(t.tw.symbols)}`));
    if (t.tw.has_etf || taxed.bonus) {
      // A payout not looked up yet isn't NT$ 0 of income: say the figure is not complete
      const known = !taxed.unknown.count ? fmtTWD(taxed.total) : taxed.total ? `至少 ${fmtTWD(taxed.total)}` : '還沒算完';
      rows.push(row('要報稅的金額', known,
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
        `單筆股利所得或利息所得滿 NT$ ${fmtNum(t.tw.nhi_threshold)} 時，發放單位先扣 ${rate}，不是所得稅。${fold(`${how.length} 筆怎麼算的`, how.join('<br>'))}`));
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
