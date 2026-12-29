// AI analysis: builds a prompt from the user's data; the user takes it to their own AI
// (ChatGPT / Claude links or copy) — nothing is sent anywhere from here.

import * as db from '../db.js';
import { route } from './router.js';
import { body, storedUSDTWDRate } from './util.js';
import { buildOverview } from './overview.js';
import { summarizeRealized } from './stocks.js';
import { performance } from './twr.js';
import { annualizePct } from './twr_calc.js';
import { xirrHandler } from './performance.js';
import { check } from './datacheck.js';
import { allRecords, spendingForPrompt, catName, RULES } from './spending.js';
import { lookThroughData, REST, BOND } from './lookthrough.js';
import { allNames, ownSymbols, refreshNames } from './names.js';
import { getProfile, missing, LABELS, CHOICES, BIG_EXPENSE_YEARS } from './profile.js';

// ---------------------------------------------------------------- data for the prompt

/** Every section's numbers; each source that can't be read only drops its own part. */
async function gatherData() {
  const soft = (p) => p.catch(() => null); // a missing quote proxy only drops that part
  const overviewP = soft(buildOverview());
  const namesP = soft(refreshNames(ownSymbols())); // names not looked up yet, so the prompt has them like the pages
  const [built, perf, xirr, lookthrough] = await Promise.all([
    overviewP,
    soft(performance()),
    soft(xirrHandler()),
    // Reuses the overview's holdings instead of listing (and quoting) them again
    overviewP.then((b) => b && soft(lookThroughData(b.stocks.holdings))),
  ]);
  // The data check reads the cached price history; performance() above refreshes it, so run the check after.
  const checks = await soft(check());
  await namesP;
  const { overview = null, stocks = null, portfolio = null } = built || {};
  return {
    rate: storedUSDTWDRate(),
    overview,
    holdings: stocks,
    portfolio,
    perf,
    xirr,
    lookthrough,
    realized: summarizeRealized(),
    spending: spendingForPrompt(allRecords(), db.today()),
    warnings: ((checks && checks.checks) || []).filter((c) => c.level === 'warn').map((c) => c.title),
  };
}

let _gathered = null; // the last gatherData()

/** reuse: only the ticks or 關於你 changed since the last prompt, so its numbers are written out again as they are. */
async function generateAutoPrompt(sections, reuse) {
  if (!reuse || !_gathered) _gathered = gatherData();
  const mine = _gathered;
  try {
    const data = await mine;
    return generateFinancialPrompt({
      ...data,
      sections: Array.isArray(sections) && sections.length ? new Set(sections) : null,
      names: allNames(),
      profile: getProfile(),
    });
  } catch (err) {
    if (_gathered === mine) _gathered = null; // don't hand a failure out again
    throw err;
  }
}

// ---------------------------------------------------------------- prompt text

const f = (v, d) => Number(v).toFixed(d);
const sf = (v, d) => (v >= 0 ? '+' : '') + f(v, d);
export const money = (v) => Math.round(v).toLocaleString('en-US');
export const pct = (v) => (v == null ? '--' : sf(v, 2) + '%');
export const smoney = (v) => (v > 0 ? '+' : '') + money(v);
const CN_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八'];
const MARKET_NAME = { ALL: '全部', TW: '台股', US: '美股' };

/** 「關於你」: what only the user knows. Not a selectable section: included whenever anything is filled in. */
export function profileSection(data) {
  const p = data.profile;
  if (!p) return null;
  const miss = missing(p);
  if (miss.length === Object.keys(LABELS).length && !p.bonus && !p.note) return null;
  const year = data.year || new Date().getFullYear();
  const nw = data.overview && data.overview.net_worth;
  let sb = p.updated_at ? `使用者自己填的，最後更新 ${p.updated_at}。\n\n` : '';
  if (p.birth_year) sb += `- 年齡：約 ${year - p.birth_year} 歲\n`;
  const pay = [p.income && `稅後月收入 NT$ ${money(p.income)}`, p.bonus && `年終／獎金每年約 NT$ ${money(p.bonus)}`].filter(Boolean);
  if (pay.length) sb += `- 收入：${pay.join('；')}\n`;
  if (p.monthly_expense) {
    sb += `- 每月生活費：NT$ ${money(p.monthly_expense)}`;
    if (p.income) sb += `（收入扣掉生活費，每月約可存 NT$ ${money(p.income - p.monthly_expense + (p.bonus || 0) / 12)}${p.bonus ? '，含年終平均' : ''}）`;
    sb += '\n';
  }
  if (p.stability) sb += `- 收入穩定度：${CHOICES.stability[p.stability][1]}\n`;
  if (p.goal) sb += `- 投資目標：${CHOICES.goal[p.goal][1]}\n`;
  if (p.max_drawdown) sb += `- 可接受的最大跌幅：淨資產 -${p.max_drawdown}%${nw > 0 ? `（約 NT$ ${money(nw * p.max_drawdown / 100)}）` : ''}，仍能持續投入、不會賣出\n`;
  if (p.big_expenses) {
    sb += p.big_expenses.length
      ? `- 未來大筆支出：${p.big_expenses.map((e) => `${e.year} 年${e.what ? ` ${e.what}` : ''} NT$ ${money(e.amount)}（約 ${e.year - year} 年後）`).join('；')}\n`
      : `- 未來 ${BIG_EXPENSE_YEARS} 年沒有計畫中的大筆支出\n`;
  }
  if (p.note) sb += `- 補充：${p.note}\n`;
  if (miss.length) sb += `\n沒填：${miss.map((k) => LABELS[k]).join('、')}。需要這些才能判斷時，請先說明你的假設，或列出想問使用者的問題。\n`;
  return ['使用者財務狀況', sb + '\n'];
}

function assetsSection(data) {
  const ov = data.overview;
  if (!(ov && ov.net_worth != null)) return null;
  let sb = '';
  const p = ov.parts;
  const parts = [['台幣現金', p.cash_twd], ['美金現金', p.cash_usd], ['台股', p.tw], ['美股', p.us], ['其他資產（自填：不動產、車等）', p.other]]
    .filter(([, v]) => v > 0);
  const total = parts.reduce((s, [, v]) => s + v, 0);
  sb += `資料日期 ${ov.today}。現金以 ${ov.cash.date} 的帳戶快照為準，加計之後記錄的股票買賣與股利；股票為即時市值。\n\n`;
  sb += `- **淨資產: NT$ ${money(ov.net_worth)}**\n`;
  for (const [label, v] of parts) sb += `- ${label}: NT$ ${money(v)}（${f(v / total * 100, 1)}%）\n`;
  sb += '\n';
  if (ov.years.length) {
    sb += '### 每年淨資產變化（拆成來源）\n';
    sb += '「存入與其他」是淨資產變化中不是投資賺來的部分（存下的薪水、別人給的錢、美金現金匯差等，替別人付出去的錢會讓它變少），由淨資產變化反推。\n\n';
    const hasOther = ov.years.some((y) => y.other);
    sb += `| 年度 | 年初淨資產 | 淨資產變化 | 股價漲跌 | 股利 |${hasOther ? ' 其他資產 |' : ''} 存入與其他 |\n`;
    sb += `|------|-----------|-----------|---------|------|${hasOther ? '---------|' : ''}-----------|\n`;
    for (const y of [...ov.years].reverse()) {
      const label = `${y.year}${y.current ? '（至今）' : ''}${y.partial ? '（年中開始記錄）' : ''}`;
      sb += `| ${label} | ${money(y.start)} | ${smoney(y.change)} | ${smoney(y.price)} | ${smoney(y.dividends)} |${hasOther ? ` ${smoney(y.other)} |` : ''} ${smoney(y.savings)} |\n`;
    }
    sb += '\n';
  }
  return ['資產總覽', sb];
}

function portfolioSection(data) {
  const h = data.holdings;
  if (!h) return null;
  let sb = '';
  sb += `- 持股市值: NT$ ${money(h.total_value_twd)}；持有成本: NT$ ${money(h.total_cost_twd)}\n`;
  sb += `- 未實現損益: ${smoney(h.total_pl_twd)}（${pct(h.total_pl_percent)}）；累計已實現損益: ${smoney(h.realized_pl_twd)}\n\n`;
  if (h.holdings.length) {
    sb += '### 持股明細（即時報價）\n\n';
    sb += '| 股票 | 市場 | 股數 | 均價 | 現價 | 市值(TWD) | 未實現損益(TWD) | 損益% | 佔股票% |\n';
    sb += '|------|------|------|------|------|-----------|----------------|-------|--------|\n';
    for (const x of [...h.holdings].sort((a, b) => b.market_value_twd - a.market_value_twd)) {
      const w = h.total_value_twd > 0 ? x.market_value_twd / h.total_value_twd * 100 : 0;
      sb += `| ${stock(data, x.symbol)} | ${x.market} | ${f(x.shares, 0)} | ${f(x.avg_cost, 2)} | ${f(x.current_price, 2)}${x.price_estimate ? "（沒抓到報價，估計值）" : ""} | ${money(x.market_value_twd)} | ${smoney(x.unrealized_pl_twd)} | ${pct(x.pl_percent)} | ${f(w, 1)}% |\n`;
    }
    sb += '\n';
  }
  const pf = data.portfolio;
  if (pf) {
    const top = pf.rows[0];
    sb += '### 集中度與配置\n';
    sb += `- 最大持股 ${stock(data, top.symbol)} 佔 ${f(top.weight, 1)}%；前 3 大合計 ${f(pf.top3, 1)}%（App 以 25% 為偏高、40% 為高度集中；ETF 本身不算，看穿透後的公司）\n`;
    sb += `- 等效持股數 ${f(pf.effective, 1)} 檔（實際持有 ${pf.rows.length} 檔；1 ÷ Σ權重²，越小越集中）\n`;
    if (pf.usd.pct != null && pf.usd.stock + (pf.usd.cash || 0) > 0) sb += `- 美元資產佔淨資產 ${f(pf.usd.pct, 1)}%\n`;
    sb += `- 目前還持有的股票，近 12 個月領到的股利 NT$ ${money(pf.dividends.ttm)}${pf.dividends.yield_cost != null ? `，以持有成本計殖利率 ${f(pf.dividends.yield_cost, 2)}%` : ''}\n\n`;
  }
  const perf = data.perf;
  if (perf && perf.periods && perf.periods.length) {
    const segs = ['ALL', ...((perf.markets || []).length > 1 ? perf.markets : [])];
    const benches = perf.benchmarks || [];
    const want = perf.periods.filter((p) => ['YTD', '1Y', 'ALL'].includes(p.key));
    sb += '### 報酬率（時間加權 TWR：只看持股本身表現，不受加碼時機影響；含股利與匯率）\n';
    sb += '年化只算該市場實際有持股的天數（中間全部賣光、沒有持股的期間不算），所以起步較晚的市場年化期間比表頭的起始日短。\n\n';
    sb += `| 期間 | ${segs.map((s) => MARKET_NAME[s]).join(' | ')} | ${benches.map((b) => b.label).join(' | ')} |\n`;
    sb += `|------|${segs.map(() => '------').join('|')}|${benches.map(() => '------').join('|')}|\n`;
    for (const p of want) {
      const held = (r) => (r.active_days != null && r.active_days < p.days * 0.9 ? `，實際有持股約 ${f(r.active_days / 365, 1)} 年` : '');
      const cell = (r) => (r && r.twr != null ? `${pct(r.twr)}${p.key === 'ALL' && r.annualized != null ? `（年化 ${pct(r.annualized)}${held(r)}）` : ''}` : '--');
      const benchCell = (v) => (v == null ? '--' : `${pct(v)}${p.key === 'ALL' && annualizePct(v, p.days) != null ? `（年化 ${pct(annualizePct(v, p.days))}）` : ''}`);
      sb += `| ${p.label}（自 ${p.start}） | ${segs.map((s) => cell(p.markets[s])).join(' | ')} | ${benches.map((b) => benchCell(p.bench[b.symbol])).join(' | ')} |\n`;
    }
    const y1 = perf.periods.find((p) => p.key === '1Y');
    const r1 = y1 && y1.markets.ALL;
    if (r1 && r1.twr != null) {
      const sortino = r1.sortino == null ? '' : `、Sortino 比率 ${f(r1.sortino, 2)}（年化報酬 ÷ 下跌日的波動，無風險利率以 0 計）`;
      sb += `\n近 1 年最大回撤 ${pct(r1.max_drawdown)}、年化波動度 ${r1.volatility == null ? '--' : f(r1.volatility, 1) + '%'}${sortino}。\n`;
    }
    const roll = perf.rolling || {};
    if (roll.ALL) {
      const keys = [...segs, ...benches.map((b) => b.symbol)].filter((k) => roll[k]);
      const labels = { ...MARKET_NAME, ...Object.fromEntries(benches.map((b) => [b.symbol, b.label])) };
      const label = (k) => labels[k];
      const row = (name, cell) => `| ${name} | ${keys.map((k) => cell(roll[k])).join(' | ')} |\n`;
      sb += '\n### 滾動一年報酬（每一天往回看整整一年的 TWR，也就是「任何時候抱一年」的結果分布）\n\n';
      sb += `| | ${keys.map(label).join(' | ')} |\n|---|${keys.map(() => '---').join('|')}|\n`;
      sb += row('最好', (r) => `${pct(r.best)}（到 ${r.best_date}）`);
      sb += row('最差', (r) => `${pct(r.worst)}（到 ${r.worst_date}）`);
      sb += row('中位數', (r) => pct(r.median));
      sb += row('抱一年虧錢的比例', (r) => `${f(r.negative_pct, 0)}%`);
    }
    sb += '\n';
  }
  const x = data.xirr;
  if (x && x.ALL && x.ALL.xirr != null) {
    const marks = ['TW', 'US'].filter((m) => x[m] && x[m].flows > 1 && x[m].xirr != null).map((m) => `${MARKET_NAME[m]} ${pct(x[m].xirr)}`);
    sb += `累計年化報酬 XIRR（以實際投入金額與時點計算，自 ${(x.ALL.first_date || '').slice(0, 7)} 起）: ${pct(x.ALL.xirr)}${marks.length ? `（${marks.join('、')}）` : ''}\n`;
    sb += 'XIRR 的現金流：買進為投入、賣出與現金股利為取回，期末以目前市值當作取回，美股依各筆交易當時匯率換成台幣。和 TWR 差很多時，代表投入的時點和金額影響很大（例如大筆資金在高點投入），不一定是計算錯誤。\n\n';
  }
  const lt = lookThroughSection(data);
  if (lt) sb += lt;
  return ['股票投資組合', sb];
}

const LT_ROWS = 10;

/** "2330 台積電" (names.js; `fallback` when it has none, e.g. Yahoo's name of an ETF holding). */
const stock = (data, symbol, fallback = '') => [symbol, data.names?.[symbol] || fallback].filter(Boolean).join(' ');

/** ETF 穿透: each company's total weight, direct plus held through ETFs (top 10 holdings of each ETF). */
function lookThroughSection(data) {
  const lt = data.lookthrough;
  if (!(lt && lt.etf_total > 0)) return '';
  const nw = data.overview && data.overview.net_worth;
  const nwPct = (v) => (nw > 0 ? `${f(v / nw * 100, 1)}%` : '--');
  let sb = '### ETF 穿透後的公司曝險\n';
  sb += 'ETF 依各自的前十大成分股拆開，和直接持有的同一家公司合併（ADR 併入台股，例如 TSM 算台積電）；前十大以外的部分合成「其他成分股」。\n\n';
  sb += `- 穿透前最大持股 ${stock(data, lt.before.top.symbol)} 佔股票 ${f(lt.before.top.weight, 1)}%，等效持股 ${f(lt.before.effective, 1)} 檔\n`;
  if (lt.after) sb += `- 穿透後最大單一公司 ${stock(data, lt.after.top.symbol)} 佔股票 ${f(lt.after.top.weight, 1)}%，等效持股 ${f(lt.after.effective, 1)} 檔\n`;
  sb += '\n| 公司 | 合計(TWD) | 佔股票% | 佔淨資產% | 直接持有 | 經由 ETF |\n';
  sb += '|------|-----------|--------|----------|---------|---------|\n';
  const name = (r) => (r.key === REST ? '其他成分股（前十大以外）' : r.key === BOND ? '債券' : stock(data, r.key, r.name));
  const via = (r) => Object.entries(r.via).sort((a, b) => b[1] - a[1]).map(([etf, v]) => `${etf} ${money(v)}`).join('、') || '--';
  const named = lt.rows.filter((r) => !r.lumped).slice(0, LT_ROWS);
  for (const r of [...named, ...lt.rows.filter((r) => r.lumped)]) {
    sb += `| ${name(r)} | ${money(r.value)} | ${f(r.weight, 1)}% | ${nwPct(r.value)} | ${r.direct > 0 ? money(r.direct) : '--'} | ${via(r)} |\n`;
  }
  if (lt.unresolved.length) sb += `\n查不到成分股、當成單一持股計算：${lt.unresolved.join('、')}\n`;
  return sb + '\n';
}

function realizedSection(data) {
  if (!(data.realized && data.realized.by_stock.length > 0)) return null;
  let sb = '';
  const ts = data.realized.markets.ALL;
  sb += `- 總交易次數: ${ts.trades} 筆\n`;
  sb += `- 勝率: ${f(ts.win_rate, 1)}% (${ts.wins} 勝 / ${ts.losses} 負${ts.flat ? ` / ${ts.flat} 平` : ''})\n`;
  sb += `- 獲利因子 (Profit Factor = 總獲利 ÷ 總虧損): ${ts.profit_factor == null ? '無虧損交易' : f(ts.profit_factor, 2)}（總獲利 NT$ ${money(ts.gross_profit)} / 總虧損 NT$ ${money(ts.gross_loss)}）\n`;
  sb += `- 平均獲利 / 平均虧損: NT$ ${money(ts.avg_win)} / NT$ ${money(ts.avg_loss)}${ts.payoff == null ? '' : `（賺賠比 ${f(ts.payoff, 2)}）`}\n`;
  sb += `- 每筆期望值 (Expectancy): NT$ ${smoney(ts.expectancy)}\n`;
  sb += `- 總已實現損益 (TWD): ${money(ts.realized)}\n\n`;
  sb += '### 各股交易績效\n\n';
  sb += '| 股票 | 市場 | 交易次數 | 已實現損益 | 平均報酬率 | 最佳% | 最差% |\n';
  sb += '|------|------|---------|-----------|----------|-------|-------|\n';
  for (const s of data.realized.by_stock) {
    const cur = s.currency === 'TWD' ? 'NT$' : 'US$';
    sb += `| ${stock(data, s.symbol)} | ${s.market} | ${s.total_trades} | ${cur} ${money(s.total_realized_pl)} | ${pct(s.avg_return_pct)} | ${pct(s.best_trade_pct)} | ${pct(s.worst_trade_pct)} |\n`;
  }
  sb += '\n';
  return ['交易績效（已實現損益）', sb];
}

const MOVE_TEXT = { up: '增加', down: '減少', count: '增加：次數變多', price: '增加：每筆變貴' };
const md = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
export const rateText = (v) => (v == null ? '--' : `${f(v, 1)}%`);
const avg = (amount, count) => (count ? money(amount / count) : '--');

/** 收支: the same comparisons as the 收支 page's「跟過去的自己比」(spending.js), plus the recent months. */
function expensesSection(data) {
  const sp = data.spending;
  if (!sp || !sp.year.history.years.some((y) => y.income || y.expense)) return null;
  const { year: yr, month: mo, recent } = sp;
  const thisYear = yr.year;
  const t = yr.totals;
  let sb = `今年至 ${md(sp.today)}：收入 NT$ ${money(t.income)} / 支出 NT$ ${money(t.expense)} / 結餘 NT$ ${smoney(t.income - t.expense)}（儲蓄率 ${rateText(t.saving_rate)}）\n`;
  sb += `工作收入（薪資＋獎金）NT$ ${money(t.work)}，只看工作收入的儲蓄率 ${rateText(t.work_saving_rate)}\n`;
  const living = data.overview && data.overview.spending;
  if (living && living.monthly_expense) {
    sb += `每月生活費約 NT$ ${money(living.monthly_expense)}（${living.source === 'setting' ? '使用者自填' : '依近 12 個月紀錄估算'}）`;
    if (living.cash_months != null) sb += `，現金可撐 ${f(living.cash_months, 1)} 個月`;
    sb += '\n';
  }
  if (t.vague) sb += `「其他支出」和未分類佔今年支出 ${f(t.vague.pct, 0)}%（NT$ ${money(t.vague.amount)}），這部分看不出花在哪。\n`;
  sb += '有 #標籤 的紀錄（旅行、專案）是使用者標記的一次性支出：「平常」與各項比較都不含它們（只有全年預估含），另外列在最後。\n\n';

  sb += '### 歷年收支（含 #標籤）\n| 年度 | 收入 | 支出 | 結餘 | 儲蓄率 |\n|---|---|---|---|---|\n';
  for (const y of yr.history.years) {
    if (!y.income && !y.expense) continue;
    sb += `| ${y.year}${y.partial_from ? `（${md(y.partial_from)} 起才開始記）` : ''}${y.partial_to ? `（至 ${md(y.partial_to)}）` : ''} | ${money(y.income)} | ${money(y.expense)} | ${smoney(y.income - y.expense)} | ${rateText(y.saving_rate)} |\n`;
  }
  const hist = yr.history;
  if (hist.rows.length && hist.years.length > 1) {
    sb += `\n### 各分類歷年支出（含 #標籤）\n| 分類 | ${hist.years.map((y) => `${y.year}${y.partial_to ? ' 至今' : ''}`).join(' | ')} |\n|---|${hist.years.map(() => '---|').join('')}\n`;
    for (const r of hist.rows) sb += `| ${catName(r.category)} | ${r.amounts.map(money).join(' | ')} |\n`;
  }

  if (!yr.prev.empty) {
    sb += `\n### 今年至今 vs 去年同期（${md(yr.prev.from)}～${md(yr.prev.to)}，不含 #標籤）\n`;
    if (yr.prev.partial) sb += `去年這段期間沒有記滿（紀錄從 ${yr.prev.first} 才開始），比較只供參考。\n`;
    sb += `支出 NT$ ${money(t.plain)}（去年同期 ${money(t.prev_plain)}，${pct(t.plain_change)}）；工作收入 NT$ ${money(t.work)}（去年同期 ${money(t.prev_work)}，${pct(t.work_change)}）\n`;
    if (t.creep) sb += '→ 支出成長明顯比工作收入快。\n';
    if (t.projected_change != null) sb += `照今年的速度，全年支出約 NT$ ${money(t.projected)}（含 #標籤；已花 ${money(t.expense)}，${t.planned ? `已先記的未來支出 ${money(t.planned)}，` : ''}剩下 ${yr.days.left} 天約 ${money(t.projected_rest)}；去年全年 ${money(t.prev_year)}，${pct(t.projected_change)}）\n`;
    sb += `「明顯變動」＝增減 ${RULES.move_pct}% 以上且超過 NT$${money(RULES.move_min)}；增加時註明主要是次數變多還是每筆變貴。\n`;
    if (yr.prev.counts_comparable === false) sb += '注意：兩段期間記的筆數差很多（例如有些月份整月記成一筆），筆數與每筆平均不能拿來比較。\n';
    sb += '| 分類 | 今年至今 | 筆數 | 每筆平均 | 去年同期 | 筆數 | 每筆平均 | 變化 | 明顯變動 |\n|---|---|---|---|---|---|---|---|---|\n';
    for (const c of yr.categories) {
      if (c.type !== 'expense' || !(c.plain || c.prev)) continue;
      sb += `| ${catName(c.category)} | ${money(c.plain)} | ${c.plain_count} | ${avg(c.plain, c.plain_count)} | ${money(c.prev)} | ${c.prev_count} | ${avg(c.prev, c.prev_count)} | ${pct(c.change)} | ${MOVE_TEXT[c.why || c.move] || '-'} |\n`;
    }
  }

  if (recent.rows.length) {
    const label = (ym, i) => (i === recent.months.length - 1 ? `${ym} 至 ${md(sp.today)}` : ym);
    sb += `\n### 近 ${recent.months.length} 個月各分類支出（不含 #標籤）\n| 分類 | ${recent.months.map(label).join(' | ')} |\n|---|${recent.months.map(() => '---|').join('')}\n`;
    for (const r of recent.rows) sb += `| ${catName(r.category)} | ${r.amounts.map(money).join(' | ')} |\n`;
    if (recent.tagged.some((v) => v)) sb += `| #標籤（一次性） | ${recent.tagged.map(money).join(' | ')} |\n`;
  }

  const based = mo.categories.filter((c) => c.base);
  if (mo.base && based.length) {
    sb += `\n### 個人基準：本月（至 ${md(sp.today)}）vs 平常（${mo.base.from}～${mo.base.to}，${mo.base.months} 個月，不含 #標籤）\n`;
    sb += `本月${mo.days ? `至今（已過 ${mo.days.done}/${mo.days.total} 天）` : ''}支出 NT$ ${money(mo.totals.plain)}，平常一個月約 NT$ ${money(mo.base.total_median)}。\n`;
    sb += `經常性＝至少 2/3 的月份有這類支出；偶發＝其他（不判斷高低）。去年同月也差不多（${RULES.yearly_pct}% 以上）的視為每年固定費用，不算高於平常。\n`;
    sb += '| 分類 | 類型 | 平常每月（中位數） | 一般範圍（中間一半的月份） | 本月至今 | 狀態 |\n|---|---|---|---|---|---|\n';
    for (const c of based) {
      const b = c.base;
      const status = [c.high && '高於平常', c.yearly && `每年固定費用（去年同月 ${money(c.yearly)}）`, c.streak && `到 ${c.streak_to} 連續 ${c.streak} 個月高於平常`].filter(Boolean).join('、') || '-';
      sb += `| ${catName(c.category)} | ${b.kind === 'regular' ? '經常性' : `偶發（${b.active}/${b.months} 個月）`} | ${money(b.median)} | ${money(b.low)}～${money(b.high)} | ${money(c.plain)} | ${status} |\n`;
    }
  }

  if (yr.tags.length) {
    sb += `\n### 今年的 #標籤 支出（一次性）\n${yr.tags.map((g) => `- ${g.tag}: NT$ ${money(g.amount)}（${g.count} 筆）`).join('\n')}\n`;
  }
  return [`收支狀況（依使用者的記帳紀錄，可能不完整；${thisYear} 年還沒結束的部分標了「至今」）`, sb + '\n'];
}

/** Build the analysis prompt from the same numbers the app shows. data.sections is a Set (null = all). */
export function generateFinancialPrompt(data) {
  const inc = (k) => !data.sections || data.sections.has(k);
  let sb = `你是一位專業的個人財務顧問。以下是使用者在一個個人資產與股票記錄 App 裡的資料（使用者在台灣）。
金額單位為新台幣，美元依目前匯率 ${f(data.rate, 2)} 換算；不含使用者替別人代管的資金與持股。
請根據資料提供深入、具體的分析，回答使用繁體中文、數字用千分位。
`;
  const profile = profileSection(data);
  // Without 使用者財務狀況 the AI has to guess these; with it, its own 沒填 line says what is missing
  if (!profile) sb += '需要年齡、收入穩定度、理財目標等資訊才能判斷時，請先說明你的假設，或列出想問使用者的問題。\n';
  sb += '\n';
  const sections = [profile, ...[['assets', assetsSection], ['portfolio', portfolioSection], ['realized', realizedSection], ['expenses', expensesSection]]
    .filter(([key]) => inc(key)).map(([, build]) => build(data))].filter(Boolean);
  sections.forEach(([title, text], i) => { sb += `# ${CN_NUMS[i]}、${title}\n\n${text}`; });

  // ===== 資料提醒 =====
  if (data.warnings && data.warnings.length) {
    sb += '# 資料提醒\n以下資料問題可能讓部分數字失真，分析時請考慮：\n';
    sb += data.warnings.map((w) => `- ${w}`).join('\n') + '\n\n';
  }

  // ===== 分析原則 =====
  sb += `# 分析原則
- 先講核心結論，再給數據與推論；清楚區分「資料事實」「推論」「假設」。
- 只根據上面的資料。缺少會影響判斷的資訊時，列出你的假設或想問的問題，不要捏造。
- 區分「需要行動的問題」與「值得觀察的變化」；不要只因為短期漲跌就建議買賣。
- 判斷集中度時以 ETF 穿透後的公司曝險為準，不只看持有幾檔 ETF。
- 建議要考慮交易成本、稅與匯率，盡量給具體金額、比例與步驟；優先考慮用新投入的資金調整配置。
- 簡潔、務實，不必稱讚，有風險就直接指出。

`;

  // ===== 分析要求 =====
  sb += '# 請根據上述資料提供以下分析\n\n';
  let n = 1;
  if (inc('assets')) {
    sb += `## ${n++}. 資產配置評估\n`;
    if (profile) sb += '- 依使用者的財務狀況（年齡、收入、可接受的跌幅、未來大筆支出），目前的股票比例與現金是否合適？要用到的大筆支出是否該避開股票風險？\n';
    sb += '- 現金、台股、美股（與其他資產）的比例是否合理？現金是否足夠當緊急預備金？\n';
    sb += '- 美元資產比例帶來的匯率風險是否需要注意？\n';
    sb += '- 從每年淨資產變化來看，成長主要來自投資（股價、股利）還是存入？這個結構健康嗎？\n\n';
  }
  if (inc('portfolio')) {
    sb += `## ${n++}. 投資組合評估\n`;
    sb += '- 和大盤（0050、S&P 500）相比表現如何？報酬率與 XIRR 的差異說明了什麼（例如加碼時機）？\n';
    sb += '- 集中度（含 ETF 穿透後的單一公司曝險）、波動與回撤是否在可承受範圍？\n';
    sb += '- 股利現金流的穩定度如何？\n\n';
  }
  if (inc('realized')) {
    sb += `## ${n++}. 交易行為分析\n`;
    sb += '- 從勝率、獲利因子、賺賠比與每筆期望值看，交易品質如何？有沒有「賺小賠大」或過度交易的跡象？\n\n';
  }
  if (inc('expenses')) {
    sb += `## ${n++}. 收支與消費行為\n`;
    sb += '- 以使用者自己的歷史為基準（歷年、去年同期、個人基準），不要只套用一般人的生活費標準。\n';
    sb += '- 負擔能力以工作收入為準：股利、資產出售、一次性收入不當成可持續的收入。儲蓄率是否足夠？\n';
    sb += '- 生活成本是否逐年上升？支出成長是否比工作收入快（生活膨脹）？\n';
    sb += '- 哪些分類增加最多？是筆數變多還是每筆變貴？是持續的改變，還是 #標籤 這類一次性支出？\n';
    sb += '- 「高於平常」或連續偏高的分類：先列可能原因（旅行、節慶、年度費用、物價），再判斷要不要處理。\n';
    sb += '- 哪些支出值得保留、哪些值得檢查？有沒有省過頭、可能影響生活品質的地方？\n';
    sb += '- 金額高不代表浪費、支出增加不代表失控、儲蓄率高也不代表生活最好；沒有購買目的與使用頻率的資料時，不要斷定是浪費。\n';
    sb += '- 年度還沒結束、或去年資料不完整時，比較要打折並說明限制；資料不足以下結論時，提出最關鍵的補充問題。\n\n';
  }
  sb += `## ${n}. 行動總結（最重要，一定要有）
- **A. 立即處理**：已經存在、會影響財務安全或組合風險的問題（沒有就寫「無」）。
- **B. 短期（1～3 個月）**：每項寫清楚要做什麼、為什麼、怎麼做、要注意的風險。
- **C. 中期（6～12 個月）**：需要逐步調整的配置或策略。
- **D. 優先順序表**：| 優先順序 | 行動 | 建議時間 | 原因 |，最多 3～5 項，不要為了湊數提出不必要的交易。
- **E. 值得觀察、暫不需要行動**的事項，一句話說明為什麼先不動。
`;
  return sb;
}

/** The prompt with the user's own question at the end (the page adds it as they type). */
export const addQuestion = (prompt, question) => (question.trim()
  ? `${prompt}\n# 使用者特別想問\n\n請在回覆的最前面先直接回答，再做上面的分析：\n${question.trim()}\n` : prompt);

// ---------------------------------------------------------------- routes

route('POST', '/api/llm/prompt', async (req) => {
  let r = {};
  try { r = body(req); } catch { /* a malformed body means no options */ }
  return { prompt: await generateAutoPrompt(r.sections, r.reuse) };
});

