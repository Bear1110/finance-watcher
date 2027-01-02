// The 年度總覽's prompt for the user's own AI (nothing is sent from here), from annual.js's facts.

import { profileSection, money, smoney, pct, rateText } from './llm.js';
import { METRICS } from './annual_goals.js';

const PREVIOUS_MAX = 6000; // last year's review in the prompt: its plans, not every word
const REPLY_MAX = 2500; // asked of the AI: short enough to read, and to come back whole next year
// Its goals' heading, as Markdown (`hashes`) or as plain text copied from a chat
const planHeading = (hashes) => new RegExp(String.raw`^[ \t]*${hashes}[ \t]*(?:\*\*)?(?:\d+[.、][ \t]*)?明年的目標`, 'm');
const PLAN_MARKDOWN = planHeading('#{1,6}');
const PLAN_HEADING = planHeading('');

const name = (names, sym) => (names[sym] ? `${sym} ${names[sym]}` : sym);
const change = (prev, p) => (p == null ? '' : `（去年 ${money(prev)}，${pct(p)}）`);

/** Last year's review within PREVIOUS_MAX: 明年的目標 and what follows first (what this year is checked against), then its beginning. */
export function previousText(review) {
  if (review.length <= PREVIOUS_MAX) return review;
  const at = (PLAN_MARKDOWN.exec(review) || PLAN_HEADING.exec(review))?.index ?? review.length;
  const plan = review.slice(at);
  if (plan.length >= PREVIOUS_MAX) return `（前面省略）\n${plan.slice(0, PREVIOUS_MAX)}…（以下省略）`;
  return `${review.slice(0, PREVIOUS_MAX - plan.length)}…（${plan ? '中間' : '以下'}省略）${plan && `\n\n${plan}`}`;
}

const amount = (v, unit) => (v == null ? '沒有資料' : unit === 'pct' ? rateText(v) : `NT$ ${money(v)}`);
const TICKED = { done: '使用者標記已完成', not_yet: '使用者還沒標記完成', missed: '使用者沒有標記完成' };
/** One of last year's goals with how it went, for the prompt. */
const goalLine = (g) => (g.metric === 'manual' ? `- ${g.text}：${TICKED[g.status]}`
  : `- ${g.text}：${g.label} ${amount(g.value, g.unit)}，目標${g.op_label} ${amount(g.target, g.unit)} → ${g.status_label}`);

/** `goals`: the ones set a year ago, from goalProgress. */
export function annualPrompt(f, { profile, names = {}, previous = null, goals = [] }) {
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
    sb += `- 變化來源：股價漲跌 ${smoney(nw.price)}、股利 ${smoney(nw.dividends)}${nw.other ? `、其他資產 ${smoney(nw.other)}` : ''}、存入與其他 ${smoney(nw.savings)}（存入與其他＝淨資產變化扣掉投資賺的，大多是存下來的錢，也包含美元現金的匯差與沒記到的進出，所以不會剛好等於收入減支出）\n`;
    if (!f.current && nw.to < `${y}-12-31`) sb += `- 淨資產只算到 ${nw.to}（這一年最後一次資產快照），之後到年底的變化不在內；收支與股利則是整年\n`;
    if (f.prev_net_worth) sb += `- 去年：淨資產變化 ${smoney(f.prev_net_worth.change)}（股價 ${smoney(f.prev_net_worth.price)}、股利 ${smoney(f.prev_net_worth.dividends)}、存入與其他 ${smoney(f.prev_net_worth.savings)}）\n`;
  } else {
    sb += '- 這一年沒有足夠的資產快照，算不出淨資產變化。\n';
  }
  const a = f.assets;
  if (a) {
    const list = [['現金', a.cash], ['台股', a.tw], ['美股', a.us], ['其他資產', a.other]].filter(([, v]) => v);
    const total = list.reduce((s, [, v]) => s + v, 0);
    if (total > 0) sb += `- ${a.date} 的資產組成：${list.map(([k, v]) => `${k} ${money(v)}（${rateText(v / total * 100)}）`).join('、')}\n`;
  }
  sb += '\n# 收支\n\n';
  if (cf.months) {
    sb += `- 有記帳的月份：${cf.months} 個月${cf.months < 12 && !f.current ? '（不完整，總額會偏低）' : ''}${cf.up_to ? `；跟去年比的都是去年 1/1 到 ${cf.up_to.replace('-', '/')} 同一段` : ''}\n`;
    sb += `- 收入 NT$ ${money(cf.income)}${change(cf.prev?.income, cf.income_change)}，其中工作收入（薪資、獎金）NT$ ${money(cf.work_income)}\n`;
    if (cf.income_categories.length) sb += `- 收入分類${cf.prev ? `（括號是去年${cf.up_to ? '同期' : ''}）` : ''}：${cf.income_categories.map((c) => `${c.category} ${money(c.amount)}${cf.prev ? `（${c.prev ? money(c.prev) : '沒有'}）` : ''}`).join('、')}\n`;
    sb += `- 支出 NT$ ${money(cf.expense)}${change(cf.prev?.expense, cf.expense_change)}，其中 #標籤 的一次性支出 NT$ ${money(cf.tagged)}${cf.prev ? `（去年 ${money(cf.prev.tagged)}）` : ''}\n`;
    sb += `- 一般支出（兩年都不含 #標籤）NT$ ${money(cf.plain_expense)}${change(cf.prev?.plain_expense, cf.plain_change)}\n`;
    const last = (k) => (cf.prev ? `（去年${cf.up_to ? '同期' : ''} ${rateText(cf.prev[k])}）` : '');
    sb += `- 儲蓄率 ${rateText(cf.saving_rate)}${last('saving_rate')}；只看工作收入的儲蓄率（工作收入－全部支出）÷ 工作收入＝${rateText(cf.work_saving_rate)}${last('work_saving_rate')}\n\n`;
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
    sb += `- 報酬率（時間加權，${r.partial ? '年中開始投資，' : ''}到 ${r.to}，換算成台幣、含匯差）：全部 ${pct(r.markets.ALL)}、台股 ${pct(r.markets.TW)}、美股 ${pct(r.markets.US)}\n`;
    if (r.bench.length) sb += `- 同期大盤（含息，美股指數也已換算成台幣，可以直接比）：${r.bench.map((b) => `${b.label} ${pct(b.pct)}`).join('、')}\n`;
  }
  for (const [m, label] of [['TW', '台股'], ['US', '美股']]) {
    const x = inv[m];
    if (!x.trades && !x.dividends) continue;
    sb += `- ${label}：買進 ${money(x.buys)}、賣出 ${money(x.sells)}（${x.trades} 筆），已實現損益 ${smoney(x.realized)}，股利實收 ${money(x.dividends)}${x.withheld ? `（另被預扣 ${money(x.withheld)}）` : ''}，單筆最大股利（含預扣）${money(x.biggest_dividend)}\n`;
  }
  const c = f.costs;
  if (c) sb += `- 交易成本：手續費＋交易稅 ${money(c.total)}${c.cost_pct != null ? `，佔平均投資市值 ${c.cost_pct.toFixed(2)}%，週轉率 ${c.turnover_pct.toFixed(2)}%（買進與賣出取小者 ÷ 平均市值）` : ''}\n`;
  if (inv.dividend_symbols.length) sb += `- 股利來源：${inv.dividend_symbols.slice(0, 8).map((d) => `${name(names, d.symbol)} ${money(d.amount)}`).join('、')}\n`;
  if (f.holdings?.length) sb += `- ${f.current ? '目前' : `${y} 年底`}持股（市值佔股票比例${f.holdings.length >= 10 ? '，前 10 檔' : ''}）：${f.holdings.map((h) => `${name(names, h.symbol)} ${h.pct.toFixed(1)}%`).join('、')}\n`;

  if (inv.total.dividends) {
    sb += '- 股利在這份資料有三種算法，數字不同是正常的：「淨資產」的股利是實收，依目前匯率換算、只算到淨資產的截止日；上面台股、美股的股利是實收，依入帳當天匯率；「報稅資料」的股利還沒扣預扣稅與補充保費\n';
  }

  const t = f.tax;
  if (t.any) {
    sb += `\n# 報稅資料（${y} 年度所得，${y + 1} 年 5 月申報；${f.fx_daily ? '依當天匯率' : '沒有每日匯率，依目前匯率'}估算，以券商年度報表為準）\n\n`;
    if (t.tw.any) sb += `- 台股現金配息合計（含被扣的補充保費）${money(t.tw.dividends)}；已扣二代健保補充保費 ${money(t.tw.nhi)}。要報稅的是股利所得 ${money(t.tw.taxed.dividend)}${t.tw.taxed.bonus ? `（含配股以面額計 ${money(t.tw.taxed.bonus)}）` : ''}、利息所得 ${money(t.tw.taxed.interest)}${t.tw.taxed.unknown.count ? `（另有 ${t.tw.taxed.unknown.count} 筆 ETF 配息共 ${money(t.tw.taxed.unknown.amount)} 還沒查組成，沒算進來）` : ''}，以扣繳憑單為準\n`;
    if (t.tw.any) sb += `- 補充保費規則：單筆股利所得或利息所得達 ${money(t.tw.nhi_threshold)} 才扣，費率 ${t.tw.nhi_rate_pct.toFixed(2)}%；ETF 只看配息裡的這兩種所得，不是看整筆配息\n`;
    if (t.tw.etfs.length) sb += `- ETF 配息組成（全年配息裡要報稅的部分，其餘是資本利得、收益平準金等，不計入所得）：${t.tw.etfs.map((e) => `${name(names, e.symbol)} 配息 ${money(e.gross)}，股利所得 ${money(e.dividend)}、利息所得 ${money(e.interest)}`).join('；')}\n`;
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
    sb += `\n# 去年（${previous.year}）的年度回顧\n\n使用者去年存下的回顧，請對照今年的數字，逐項檢查去年的計畫和目標做到了沒有：\n\n"""\n${previousText(previous.review)}\n"""\n`;
  }
  if (goals.length) sb += `\n# 去年訂的目標，${f.current ? '到目前為止' : '今年的結果'}（App 算好的，直接採用）\n\n${goals.map(goalLine).join('\n')}\n`;

  sb += `
# 分析原則
- 只根據上面的資料；缺少會影響判斷的資訊時，說明你的假設，並列在「需要確認的事項」，不要捏造。
- 以使用者自己的去年為比較基準，不要只套用一般人的標準。跟去年比支出時，兩年都用不含 #標籤 的數字。
- 儲蓄率以「只看工作收入」為主：股利、一次性收入不一定每年都有。
- 清楚區分「資料事實」「推論」「建議」；不要因為一年的漲跌就建議買賣。
- 稅務與健保的門檻、稅率每年可能修法：只列出「哪些數字可能跟報稅有關、要去確認什麼」，並提醒以財政部、健保署當年度公告為準，不要自己斷定要繳多少。

# 回答的寫法
- 全部控制在 ${money(REPLY_MAX)} 字以內（不含最後的目標清單），每段 2～5 個重點，先講結論。
- 不要把上面的表格或數字整份重列，只引用支持結論的數字。
- 這份回答會直接存檔：不要在結尾反問使用者，也不要提議接下來可以幫忙做什麼。

# 請依照下面的格式回答（之後會存起來，明年拿來對照）

## ${y} 年一句話總結
## 淨資產：增加多少、主要來自哪裡（投資還是存錢），跟去年比
## 收支與儲蓄率：花在哪裡、哪些變多變少、儲蓄率是否健康
## 投資：報酬跟大盤比、交易成本、股利、集中度，做得好與要改進的地方
## 報稅與年底檢查：跟報稅可能有關的數字（股利、美股收入與預扣稅、已實現損益），需要確認的事項
${previous ? '## 去年的計畫做到了沒有：逐項列出\n' : ''}## 明年的目標：3～5 個具體、可衡量的目標（金額、比例或日期），每個寫為什麼；要比今年的數字更進一步，今年已經做到的不要當成新目標
## 明年要追蹤的指標：每季或每月看一次的數字

# 最後附上目標清單（App 會讀取，明年用來追蹤進度）

全部寫完後，在最後附上一段 JSON 程式碼區塊，內容就是「明年的目標」的每一項，格式如下，後面不要再寫任何東西：

\`\`\`json
{"goals":[{"text":"一句話寫完的目標","metric":"指標代號","op":">=","target":數字},{"text":"App 算不出來的目標","metric":"manual"}]}
\`\`\`

- metric 只能用下面的代號；都不符合（例如只針對某一檔股票、某個支出分類，或要做的一件事）就用 manual，不要硬套：
${Object.entries(METRICS).map(([k, m]) => `  - ${k}：${m.note}（${m.unit === 'pct' ? '百分比，70% 寫 70' : '新台幣元，不加千分位'}）`).join('\n')}
- op 只能用 >=（至少）或 <=（最多）。一個目標只放一個指標，有範圍時取最低要做到的那一端。
`;
  return sb;
}
