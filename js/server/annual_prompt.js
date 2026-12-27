// The 年度總覽's prompt for the user's own AI (nothing is sent from here), from annual.js's facts.

import { profileSection, money, smoney, pct, rateText } from './llm.js';

const PREVIOUS_MAX = 6000; // last year's review in the prompt: its plans, not every word

const name = (names, sym) => (names[sym] ? `${sym} ${names[sym]}` : sym);
const change = (prev, p) => (p == null ? '' : `（去年 ${money(prev)}，${pct(p)}）`);

export function annualPrompt(f, { profile, names = {}, previous = null }) {
  const y = f.year;
  const cf = f.cashflow;
  const inv = f.investing;
  let sb = `你是一位專業的個人財務顧問。請幫使用者做 ${y} 年的年度財務回顧（使用者在台灣，資料來自使用者自己記錄的個人資產與記帳 App）。
金額單位為新台幣；美元在淨資產與持股依目前匯率 ${f.rate.toFixed(2)} 換算，股利、買賣與已實現損益依當天匯率換算；不含使用者替別人代管的資金與持股。
${f.current ? `今年還沒結束（資料到 ${f.today}），請把它當成「到目前為止」的回顧，並提醒年底前還能做的事。\n` : ''}回答使用繁體中文、數字用千分位。

`;
  const prof = profileSection({ profile, year: y });
  if (prof) sb += `# 使用者財務狀況\n\n${prof[1]}`;

  sb += '# 淨資產\n\n';
  const nw = f.net_worth;
  if (nw) {
    sb += `- ${nw.from} → ${nw.to}：NT$ ${money(nw.start)} → NT$ ${money(nw.end)}（${smoney(nw.change)}${nw.change_pct != null ? `，${pct(nw.change_pct)}` : ''}）${nw.partial ? '；年中才開始記錄' : ''}\n`;
    sb += `- 變化來源：股價漲跌 ${smoney(nw.price)}、股利 ${smoney(nw.dividends)}${nw.other ? `、其他資產 ${smoney(nw.other)}` : ''}、存入與其他 ${smoney(nw.savings)}（存入與其他＝淨資產變化扣掉投資賺的，大多是存下來的錢）\n`;
    if (f.prev_net_worth) sb += `- 去年：淨資產變化 ${smoney(f.prev_net_worth.change)}（股價 ${smoney(f.prev_net_worth.price)}、股利 ${smoney(f.prev_net_worth.dividends)}、存入與其他 ${smoney(f.prev_net_worth.savings)}）\n`;
  } else {
    sb += '- 這一年沒有足夠的資產快照，算不出淨資產變化。\n';
  }
  sb += '\n# 收支\n\n';
  if (cf.months) {
    sb += `- 有記帳的月份：${cf.months} 個月${cf.months < 12 && !f.current ? '（不完整，總額會偏低）' : ''}${cf.up_to ? `；跟去年比的都是去年 1/1 到 ${cf.up_to.replace('-', '/')} 同一段` : ''}\n`;
    sb += `- 收入 NT$ ${money(cf.income)}${change(cf.prev?.income, cf.income_change)}，其中工作收入（薪資、獎金）NT$ ${money(cf.work_income)}\n`;
    sb += `- 支出 NT$ ${money(cf.expense)}${change(cf.prev?.expense, cf.expense_change)}，其中 #標籤 的一次性支出 NT$ ${money(cf.tagged)}\n`;
    sb += `- 儲蓄率 ${rateText(cf.saving_rate)}${cf.prev ? `（去年${cf.up_to ? '同期' : ''} ${rateText(cf.prev.saving_rate)}）` : ''}\n\n`;
    sb += '| 支出分類 | 今年 | 其中 #標籤 | 去年（不含 #標籤） |\n|---|---|---|---|\n';
    for (const c of cf.categories) sb += `| ${c.category} | ${money(c.amount)} | ${c.amount > c.plain ? money(c.amount - c.plain) : '--'} | ${c.prev ? money(c.prev) : '--'} |\n`;
    if (cf.largest.length) sb += `\n最大的 ${cf.largest.length} 筆支出（固定支出以外）：${cf.largest.map((e) => `${e.date} ${e.category}${e.note ? `「${e.note}」` : ''} ${money(e.amount)}`).join('；')}\n`;
    if (cf.fixed.length) sb += `\n固定支出（同一筆金額今年出現 ${cf.fixed_months} 個月以上）：${cf.fixed.map((r) => `${r.category}${r.note ? `「${r.note}」` : ''} ${r.months} 個月共 ${money(r.total)}`).join('；')}，合計 ${money(cf.fixed_total)}\n`;
  } else {
    sb += '- 這一年沒有記帳紀錄。\n';
  }

  sb += '\n# 投資\n\n';
  const r = f.returns;
  if (r) {
    sb += `- 報酬率（時間加權，${r.partial ? '年中開始投資，' : ''}到 ${r.to}）：全部 ${pct(r.markets.ALL)}、台股 ${pct(r.markets.TW)}、美股 ${pct(r.markets.US)}\n`;
    if (r.bench.length) sb += `- 同期大盤：${r.bench.map((b) => `${b.label} ${pct(b.pct)}`).join('、')}\n`;
  }
  for (const [m, label] of [['TW', '台股'], ['US', '美股']]) {
    const x = inv[m];
    if (!x.trades && !x.dividends) continue;
    sb += `- ${label}：買進 ${money(x.buys)}、賣出 ${money(x.sells)}（${x.trades} 筆），已實現損益 ${smoney(x.realized)}，股利實收 ${money(x.dividends)}${x.withheld ? `（另被預扣 ${money(x.withheld)}）` : ''}，單筆最大股利（含預扣）${money(x.biggest_dividend)}\n`;
  }
  const c = f.costs;
  if (c) sb += `- 交易成本：手續費＋交易稅 ${money(c.total)}${c.cost_pct != null ? `，佔平均投資市值 ${c.cost_pct.toFixed(2)}%，週轉率 ${c.turnover_pct.toFixed(2)}%（買進與賣出取小者 ÷ 平均市值）` : ''}\n`;
  if (inv.dividend_symbols.length) sb += `- 股利來源：${inv.dividend_symbols.slice(0, 8).map((d) => `${name(names, d.symbol)} ${money(d.amount)}`).join('、')}\n`;
  if (f.holdings?.length) sb += `- 目前持股（市值佔股票比例）：${f.holdings.map((h) => `${name(names, h.symbol)} ${h.pct.toFixed(1)}%`).join('、')}\n`;

  const t = f.tax;
  if (t.any) {
    sb += `\n# 報稅資料（${y} 年度所得，${y + 1} 年 5 月申報；${f.fx_daily ? '依當天匯率' : '沒有每日匯率，依目前匯率'}估算，以券商年度報表為準）\n\n`;
    if (t.tw.any) sb += `- 台股現金配息合計（含被扣的補充保費）${money(t.tw.dividends)}；已扣二代健保補充保費 ${money(t.tw.nhi)}。要報稅的是股利所得 ${money(t.tw.taxed.dividend)}${t.tw.taxed.bonus ? `（含配股以面額計 ${money(t.tw.taxed.bonus)}）` : ''}、利息所得 ${money(t.tw.taxed.interest)}${t.tw.taxed.unknown.count ? `（另有 ${t.tw.taxed.unknown.count} 筆 ETF 配息共 ${money(t.tw.taxed.unknown.amount)} 還沒查組成，沒算進來）` : ''}，以扣繳憑單為準\n`;
    const ch = f.dividend_choice;
    if (ch?.est && ch.salary.amount) {
      sb += `- 股利計稅方式粗估（全年薪資以 ${money(ch.salary.amount)} 計，單身、無扶養親屬、標準扣除額）：${ch.est.best === 'combined' ? '合併計稅' : '分開計稅'}較划算；因股利增加的稅，合併計稅 ${smoney(ch.est.combined)}、分開計稅 ${smoney(ch.est.separate)}${ch.est.threshold ? `；股利所得超過約 ${money(ch.est.threshold)} 才是分開計稅較划算` : ''}\n`;
    }
    if (t.us.any) {
      sb += `- 海外所得（最低稅負制）${money(t.us.overseas)}：美股股利（預扣前）${money(t.us.dividends)}＋已實現損益（台幣計，含匯差）${smoney(t.us.realized)}${t.us.realized < 0 ? '（虧損以 0 計）' : ''}；只有這個申報戶自己的帳戶，配偶與受扶養親屬的海外所得要另外加\n`;
      if (t.us.withheld) sb += `- 美國已預扣的稅 ${money(t.us.withheld)}（有券商的 1042-S 可用來扣抵基本稅額）\n`;
    }
  }

  if (previous) {
    const text = previous.review.length > PREVIOUS_MAX ? `${previous.review.slice(0, PREVIOUS_MAX)}…（以下省略）` : previous.review;
    sb += `\n# 去年（${previous.year}）的年度回顧\n\n使用者去年存下的回顧，請對照今年的數字，逐項檢查去年的計畫和目標做到了沒有：\n\n"""\n${text}\n"""\n`;
  }

  sb += `
# 分析原則
- 只根據上面的資料；缺少會影響判斷的資訊時，說明你的假設或列出要問使用者的問題，不要捏造。
- 以使用者自己的去年為比較基準，不要只套用一般人的標準。
- 清楚區分「資料事實」「推論」「建議」；不要因為一年的漲跌就建議買賣。
- 稅務與健保的門檻、稅率每年可能修法：只列出「哪些數字可能跟報稅有關、要去確認什麼」，並提醒以財政部、健保署當年度公告為準，不要自己斷定要繳多少。

# 請依照下面的格式回答（之後會存起來，明年拿來對照）

## ${y} 年一句話總結
## 淨資產：增加多少、主要來自哪裡（投資還是存錢），跟去年比
## 收支與儲蓄率：花在哪裡、哪些變多變少、儲蓄率是否健康
## 投資：報酬跟大盤比、交易成本、股利、集中度，做得好與要改進的地方
## 報稅與年底檢查：跟報稅可能有關的數字（股利、美股收入與預扣稅、已實現損益），需要確認的事項
${previous ? '## 去年的計畫做到了沒有：逐項列出\n' : ''}## 明年的目標：3～5 個具體、可衡量的目標（金額、比例或日期），每個寫為什麼
## 明年要追蹤的指標：每季或每月看一次的數字
`;
  return sb;
}
