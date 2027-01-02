import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import { handle } from '../js/server/router.js';
import { yearCashflow, yearInvesting, yearReturns } from '../js/server/annual.js';
import { isFundSymbol } from '../js/server/portfolio.js';
import { holdingsOn } from '../js/server/twr.js';
import { METRICS, goalProgress, splitGoals } from '../js/server/annual_goals.js';
import { taxSummary, usdGainsTWD, yearSalary } from '../js/server/annual_tax.js';
import { annualPrompt, previousText } from '../js/server/annual_prompt.js';
import { yearRecap } from '../js/server/annual_recap.js';
import { noteTags } from '../js/server/expenses.js';

beforeEach(() => db._reset());

const rec = (o) => ({ type: 'expense', category: '餐飲', note: '', ...o, amount_twd: o.amount, tags: noteTags(o.note || '') });

test('yearCashflow: totals, 儲蓄率, categories against last year, biggest ones, fixed costs', () => {
  const records = [
    ...Array.from({ length: 12 }, (_, i) => rec({ category: '居住', note: '房租', amount: 20000, date: `2026-${String(i + 1).padStart(2, '0')}-01` })),
    ...Array.from({ length: 12 }, (_, i) => rec({ type: 'income', category: '薪資', amount: 60000, date: `2026-${String(i + 1).padStart(2, '0')}-05` })),
    rec({ amount: 3000, date: '2026-03-10' }),
    rec({ category: '旅遊', note: '日本 #旅行', amount: 50000, date: '2026-07-01' }),
    rec({ amount: 2000, date: '2025-03-10' }),
    rec({ type: 'income', category: '薪資', amount: 500000, date: '2025-06-05' }),
  ];
  const c = yearCashflow(records, 2026, '2027-01-10');
  assert.equal(c.income, 720000);
  assert.equal(c.work_income, 720000);
  assert.equal(c.expense, 240000 + 3000 + 50000);
  assert.equal(c.tagged, 50000);
  assert.equal(c.months, 12);
  assert.equal(Math.round(c.saving_rate), Math.round((720000 - 293000) / 720000 * 100));
  assert.deepEqual(c.categories.map((x) => [x.category, x.amount, x.prev]), [['居住', 240000, 0], ['旅遊', 50000, 0], ['餐飲', 3000, 2000]]);
  assert.equal(c.categories[1].plain, 0); // #旅行: shown, not compared
  assert.equal(c.largest[0].amount, 50000);
  assert.equal(c.prev.income, 500000);
  // 房租 12 months is fixed; the #旅行 one-off and the single 餐飲 aren't
  assert.deepEqual(c.fixed.map((f) => [f.category, f.months, f.total]), [['居住', 12, 240000]]);
  assert.equal(c.fixed_total, 240000);
  assert.equal(c.categories[2].change, 50); // 餐飲 2,000 → 3,000
  assert.equal(c.categories[0].change, null); // nothing last year
  assert.equal(c.up_to, null);
});

test('yearCashflow: a year in progress counts up to today, against the same days of last year', () => {
  const records = [
    rec({ amount: 100, date: '2026-03-01' }),
    rec({ amount: 999, date: '2026-12-01' }), // planned ahead: after today
    rec({ amount: 200, date: '2025-03-01' }),
    rec({ amount: 5000, date: '2025-11-01' }), // after the same day last year
  ];
  const c = yearCashflow(records, 2026, '2026-06-30');
  assert.equal(c.expense, 100);
  assert.equal(c.prev.expense, 200);
  assert.equal(c.expense_change, -50);
  assert.equal(c.months, 1);
  assert.equal(c.up_to, '06-30');
});

test('yearInvesting: own account trades of the year per market, realized, dividends in TWD', () => {
  db.insert('stock_transactions', { symbol: '2330.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 100, price: 500, fee: 20, tax: 0, date: '2026-02-01' });
  db.insert('stock_transactions', { symbol: '2330.TW', market: 'TW', currency: 'TWD', action: 'SELL', shares: 50, price: 600, fee: 20, tax: 90, realized_pl: 4890, date: '2026-05-01' });
  db.insert('stock_transactions', { symbol: '2330.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 1, price: 1, date: '2025-02-01' }); // last year
  db.insert('stock_transactions', { symbol: 'VOO', market: 'US', currency: 'USD', action: 'BUY', shares: 1, price: 500, fee: 1, date: '2026-03-01', account_id: 7 }); // managed: not counted
  db.insert('dividends', { symbol: 'VOO', market: 'US', currency: 'USD', amount: 7, withheld: 3, date: '2026-04-01' });
  db.insert('dividends', { symbol: '0050.TW', market: 'TW', currency: 'TWD', amount: 25000, date: '2026-07-20' });
  db.insert('dividends', { symbol: '2330.TW', market: 'TW', currency: 'TWD', amount: 24520, withheld: 480, date: '2026-10-10' });
  db.insert('dividends', { symbol: '2330.TW', market: 'TW', currency: 'TWD', amount: 29367, withheld: 633, date: '2026-07-10' });
  db.insert('stock_transactions', { symbol: '2884.TW', market: 'TW', currency: 'TWD', action: 'BUY', shares: 30, price: 0, date: '2026-08-01' }); // 配股
  const inv = yearInvesting(2026, (date) => (date < '2026-04-01' ? 31 : 30)); // each day's rate
  assert.deepEqual([inv.TW.buys, inv.TW.sells, inv.TW.trades, inv.TW.realized, inv.TW.dividends], [50000, 30000, 3, 4890, 78887]);
  assert.equal(inv.tw_bonus, 300);
  assert.deepEqual(inv.tw_payouts.map((d) => [d.date, d.gross, d.withheld]), [['2026-07-10', 30000, 633], ['2026-07-20', 25000, 0], ['2026-10-10', 25000, 480]]); // oldest first
  assert.deepEqual([inv.US.trades, inv.US.dividends, inv.US.withheld, inv.US.biggest_dividend], [0, 210, 90, 300]);
  assert.deepEqual(inv.dividend_symbols.map((d) => d.symbol), ['2330.TW', '0050.TW', 'VOO']);
  assert.deepEqual(inv.US.gross_symbols, [{ symbol: 'VOO', amount: 300 }]); // before withholding, for the 1042-S
});

test('yearReturns: from the last close of last year to the last close of the year; a late start from its first value', () => {
  const perf = { series: {
    dates: ['2025-12-30', '2025-12-31', '2026-06-30', '2026-12-31', '2027-01-05'],
    growth: { ALL: [1, 1.1, 1.2, 1.21, 2], TW: [null, null, 1, 1.5, 2], US: [null, null, null, null, null] },
    bench: { '0050.TW': [100, 100, 110, 120, 130] },
  } };
  const r = yearReturns(perf, 2026);
  assert.equal(r.to, '2026-12-31');
  assert.equal(r.markets.ALL, 10);
  assert.equal(r.markets.TW, 50);
  assert.equal(r.markets.US, null);
  // sold out in June: up to its last value
  assert.equal(yearReturns({ series: { ...perf.series, growth: { ALL: [1, 1, 1.2, null, null] } } }, 2026).markets.ALL, 20);
  assert.deepEqual(r.bench.map((b) => b.pct), [20]);
  assert.equal(yearReturns(perf, 2024), null);
});

const facts = {
  year: 2026, today: '2026-12-25', current: true, rate: 32, fx_daily: true,
  net_worth: { from: '2025-12-31', to: '2026-12-25', start: 1_000_000, change: 300_000, price: 150_000, dividends: 30_000, other: 0, savings: 120_000, end: 1_300_000, change_pct: 30 },
  prev_net_worth: null,
  cashflow: yearCashflow([], 2026, '2026-12-25'),
  investing: { TW: { buys: 0, sells: 0, trades: 0, realized: 0, dividends: 30_000, withheld: 0, biggest_dividend: 30_000 }, US: { trades: 0, dividends: 0 }, dividend_symbols: [{ symbol: '0050.TW', amount: 30_000 }], total: { dividends: 30_000, withheld: 0, realized: 0 } },
  costs: { year: '2026', total: 1200, cost_pct: 0.1, turnover_pct: 5 },
  tax: { any: true, tw: { any: true, dividends: 30_000, nhi: 633, nhi_threshold: 20_000, nhi_rate_pct: 2.11, etfs: [{ symbol: '0050.TW', gross: 30_000, dividend: 6_000, interest: 300 }], symbols: [], taxed: { dividend: 20_000, bonus: 0, interest: 0, unknown: { count: 1, amount: 10_000 } } }, us: { any: true, dividends: 3_000, withheld: 900, realized: -5_000, realized_counted: 0, overseas: 3_000, symbols: [] } },
  dividend_choice: { salary: { amount: 800_000, source: 'records' }, est: { best: 'combined', combined: -700, separate: 5_600, threshold: 1_500_000 } },
  returns: { to: '2026-12-24', partial: false, markets: { ALL: 12.3, TW: 12.3, US: null }, bench: [{ label: '台灣50 (0050)', pct: 15 }] },
  holdings: [{ symbol: '0050.TW', value: 1, pct: 100 }],
  top_stock_pct: 0,
  assets: { date: '2026-12-25', cash: 300_000, tw: 1_000_000, us: 0, other: 0 },
};

test('annualPrompt: the year so far, the answer format, last year\'s review to follow up', () => {
  const p = annualPrompt(facts, { names: { '0050.TW': '元大台灣50' }, previous: { year: 2025, review: '## 明年的目標\n- 儲蓄率 40%' } });
  assert.match(p, /2026 年的年度財務回顧/);
  assert.match(p, /今年還沒結束/);
  assert.match(p, /NT\$ 1,000,000 → NT\$ 1,300,000/);
  assert.match(p, /這一年沒有記帳紀錄/);
  assert.match(p, /台灣50 \(0050\) \+15\.00%/);
  assert.match(p, /0050\.TW 元大台灣50/);
  assert.match(p, /儲蓄率 40%/);
  assert.match(p, /# 報稅資料（2026 年度所得，2027 年 5 月申報/);
  assert.match(p, /海外所得（最低稅負制）3,000：美股股利（預扣前）3,000＋已實現損益（台幣計，含匯差）-5,000（虧損以 0 計）/);
  assert.match(p, /依當天匯率估算/);
  assert.match(p, /合併計稅較划算；因股利增加的稅，合併計稅 -700、分開計稅 \+5,600；股利所得超過約 1,500,000/);
  assert.match(p, /美國已預扣的稅 900/);
  assert.match(p, /交易成本：手續費＋交易稅 1,200，佔平均投資市值 0\.10%，週轉率 5\.00%/);
  assert.match(p, /## 去年的計畫做到了沒有/);
  assert.match(p, /以財政部、健保署當年度公告為準/);
  assert.doesNotMatch(p, /undefined|NaN/);
  assert.doesNotMatch(annualPrompt(facts, {}), /去年的計畫/);
});

test('annualPrompt: what the numbers mean, and how to answer', () => {
  const records = [
    rec({ type: 'income', category: '薪資', amount: 800_000, date: '2026-01-05' }), rec({ type: 'income', category: '股利', amount: 200_000, date: '2026-07-05' }),
    rec({ amount: 300_000, date: '2026-03-01' }), rec({ note: '#旅行', amount: 100_000, date: '2026-04-01' }),
    rec({ type: 'income', category: '薪資', amount: 700_000, date: '2025-01-05' }), rec({ type: 'income', category: '其他收入', amount: 50_000, date: '2025-02-05' }),
    rec({ amount: 250_000, date: '2025-03-01' }), rec({ note: '#搬家', amount: 400_000, date: '2025-04-01' }),
  ];
  const past = { ...facts, current: false, net_worth: { ...facts.net_worth, to: '2026-12-20' }, cashflow: yearCashflow(records, 2026, '2027-01-02') };
  const p = annualPrompt(past, {});
  assert.match(p, /收入分類（括號是去年）：薪資 800,000（700,000）、股利 200,000（沒有）、其他收入 0（50,000）/);
  assert.match(p, /一般支出（兩年都不含 #標籤）NT\$ 300,000（去年 250,000，\+20\.00%）/); // not −38% against a year with its one-offs
  assert.match(p, /儲蓄率 60\.0%（去年 13\.3%）；只看工作收入的儲蓄率（工作收入－全部支出）÷ 工作收入＝50\.0%（去年 7\.1%）/);
  assert.match(p, /淨資產只算到 2026-12-20/);
  assert.match(p, /2026 年底持股/);
  assert.match(p, /現金 300,000（23\.1%）、台股 1,000,000（76\.9%）/);
  assert.match(p, /達 20,000 才扣，費率 2\.11%/);
  assert.match(p, /0050\.TW 配息 30,000，股利所得 6,000、利息所得 300/);
  assert.match(p, /換算成台幣、含匯差/);
  assert.match(p, /不要在結尾反問/);
  for (const k of Object.keys(METRICS)) assert.ok(p.includes(`  - ${k}：`), k);
  assert.doesNotMatch(p, /undefined|NaN/);
});

test('previousText: a long review keeps 明年的目標 and what follows, then its beginning', () => {
  const plan = '明年的目標：3 個\n1. 存到 100 萬\n明年要追蹤的指標\n- 儲蓄率';
  for (const heading of ['', '## ', '**', '## 7. ']) {
    const t = previousText(`開頭\n${'很長的分析。'.repeat(1500)}\n${heading}${plan}`);
    assert.ok(t.startsWith('開頭') && t.endsWith(plan), heading);
    assert.ok(t.length < 6100);
  }
  assert.equal(previousText('短的'), '短的');
  assert.match(previousText('沒有目標。'.repeat(2000)), /以下省略/);
  const long = previousText(`開頭\n## 明年的目標\n${'很長的目標。'.repeat(1500)}`);
  assert.match(long, /^（前面省略）\n## 明年的目標/);
  assert.ok(long.length < 6100);
});

const GOALS = '{"goals":[{"text":"工作收入儲蓄率 {70%}","metric":"work_saving_rate","op":">=","target":"70%"},{"text":"每季看一次持股","metric":"manual"}]}';

test('splitGoals: the list at the end of a reply, however it was copied; the review without it', () => {
  for (const block of [`\`\`\`json\n${GOALS}\n\`\`\``, `json\n${GOALS}`, `JSON\n\n${GOALS}`, GOALS]) {
    const r = splitGoals(`## 總結\n存了不少\n\n${block}`);
    assert.equal(r.review, '## 總結\n存了不少', block);
    assert.deepEqual(r.goals, [{ text: '工作收入儲蓄率 {70%}', metric: 'work_saving_rate', op: '>=', target: 70 }, { text: '每季看一次持股', metric: 'manual', done: false }]);
  }
  const started = Date.now();
  splitGoals(`回顧 ${' '.repeat(5000)}x${'\n'.repeat(20000)}${GOALS}`);
  assert.ok(Date.now() - started < 500, '貼上很多空白也不能卡住');
  const none = splitGoals('只有回顧');
  assert.deepEqual([none.goals, none.broken], [null, false]);
  for (const bad of ['{"goals":[{"text":"沒貼完', '{"goals":[{"text":"a",}]}', '{"goals":[]}']) { // the review is kept as pasted
    assert.deepEqual(splitGoals(`回顧\n${bad}`), { review: `回顧\n${bad}`, goals: null, broken: true });
  }
});

test('splitGoals: a goal the app can\'t measure is ticked by hand; the direction follows the number when it isn\'t given', () => {
  const read = (goals) => splitGoals(JSON.stringify({ goals })).goals;
  assert.deepEqual(read([{ text: 'a', metric: 'toString', target: 5 }, { text: 'b', metric: 'expense' }, { text: 'c', metric: 'net_worth', target: 0 }, 'd']).map((g) => g.metric), Array(4).fill('manual'));
  assert.deepEqual(read([{ text: 'a', metric: 'plain_expense', target: '600,000' }, { text: 'b', metric: 'saving_rate', op: '≥', target: 0.6 }, { text: 'c', metric: 'max_holding_pct', op: '<', target: 1 }])
    .map((g) => [g.op, g.target]), [['<=', 600_000], ['>=', 60], ['<=', 1]]);
  assert.equal(read([{ text: '一樣' }, { text: '一樣' }, { text: '' }, null]).length, 1);
});

test('goalProgress: settled when the year is over, or when the number can\'t come back', () => {
  const at = (metric, op, target, current, f = facts) => goalProgress([{ text: 'x', metric, op, target }], { ...f, current })[0];
  const spent = { ...facts, cashflow: yearCashflow([rec({ amount: 500, date: '2026-01-05' })], 2026, '2026-12-25') };
  assert.deepEqual([at('net_worth', '>=', 1_200_000, true).status, at('net_worth', '>=', 1_200_000, false).status], ['on_track', 'done']);
  assert.deepEqual([at('net_worth', '>=', 2_000_000, true).status, at('net_worth', '>=', 2_000_000, false).status], ['not_yet', 'missed']);
  assert.deepEqual([at('dividends', '>=', 20_000, true).status, at('dividends', '>=', 40_000, true).status], ['done', 'not_yet']);
  assert.deepEqual([at('expense', '<=', 400, true, spent).status, at('expense', '<=', 600, true, spent).status], ['missed', 'on_track']); // over budget already
  assert.equal(at('max_holding_pct', '<=', 30, true).value, 0); // only funds
  assert.equal(at('expense', '<=', 600, true).status, 'unknown'); // nothing recorded: not 0 spent
  const manual = (done, current) => goalProgress([{ text: 'x', metric: 'manual', done }], { ...facts, current })[0].status;
  assert.deepEqual([manual(true, true), manual(false, true), manual(false, false)], ['done', 'not_yet', 'missed']);
  const p = annualPrompt(facts, { previous: { year: 2025, review: 'x' }, goals: goalProgress([{ text: '存到 120 萬', metric: 'net_worth', op: '>=', target: 1_200_000 }, { text: '買保險', metric: 'manual', done: true }], facts) });
  assert.match(p, /- 存到 120 萬：淨資產 NT\$ 1,300,000，目標至少 NT\$ 1,200,000 → 目前達標\n- 買保險：使用者標記已完成/);
});

test('holdingsOn: what was held that day at its close; later trades, managed accounts and history sales left out', () => {
  const t = (o) => ({ market: 'TW', currency: 'TWD', action: 'BUY', account_id: null, ...o });
  const trades = [
    t({ id: 1, symbol: '2330.TW', shares: 100, price: 500, date: '2025-02-01' }), t({ id: 2, symbol: '2330.TW', action: 'SELL', shares: 40, price: 600, date: '2026-03-01' }),
    t({ id: 3, symbol: '2330.TW', action: 'SELL', shares: 60, price: 900, date: '2027-01-02' }), t({ id: 4, symbol: 'VOO', market: 'US', currency: 'USD', shares: 1, price: 400, date: '2026-01-01' }),
    t({ id: 5, symbol: '9999.TW', shares: 10, price: 20, date: '2026-01-01' }), t({ id: 6, symbol: '0050.TW', shares: 10, price: 20, date: '2026-01-01', account_id: 7 }),
  ];
  const closes = { '2330.TW': [{ date: '2026-12-30', close: 800 }, { date: '2027-01-04', close: 950 }], VOO: [{ date: '2026-12-31', close: 500 }] };
  assert.deepEqual(holdingsOn('2026-12-31', trades, closes, () => 30).map((h) => [h.symbol, h.value]), [['2330.TW', 48_000], ['VOO', 15_000], ['9999.TW', 200]]);
  assert.equal(holdingsOn('2026-12-31', trades, {}, () => 30), null);
  assert.deepEqual(holdingsOn('2020-12-31', trades, closes, () => 30), []);
});

const call = (method, url, b) => handle(url, { method, body: b === undefined ? undefined : JSON.stringify(b) });

test('saved reviews: one per year, replaced when saved again, with the numbers kept; bad year refused', async () => {
  await call('PUT', '/api/annual/2025', { review: '第一版' });
  const saved = await call('PUT', '/api/annual/2025', { review: '第二版' });
  assert.equal(saved.review, '第二版');
  const all = await call('GET', '/api/annual/reviews');
  assert.equal(all.length, 1);
  assert.equal(typeof JSON.parse(all[0].facts_json), 'object');
  await assert.rejects(call('PUT', '/api/annual/2025', { review: '  ' }), /請貼上/);
  await assert.rejects(call('PUT', '/api/annual/3000', { review: 'x' }), /年份/);
  await call('DELETE', '/api/annual/2025');
  assert.equal((await call('GET', '/api/annual/reviews')).length, 0);
});

test('deleting a review returns it, 復原 puts it back unless that year has a new one', async () => {
  await call('PUT', '/api/annual/2025', { review: '舊的' });
  const { rows } = await call('DELETE', '/api/annual/2025');
  assert.equal(rows.length, 1);
  assert.equal((await call('POST', '/api/annual/restore', { rows })).restored, 1);
  assert.equal((await call('GET', '/api/annual/reviews'))[0].review, '舊的');
  const again = await call('DELETE', '/api/annual/2025');
  await call('PUT', '/api/annual/2025', { review: '新的' });
  assert.equal((await call('POST', '/api/annual/restore', { rows: again.rows })).restored, 0);
  assert.equal((await call('GET', '/api/annual/reviews'))[0].review, '新的');
  const { years, default: def } = await call('GET', '/api/annual/years');
  assert.ok(years.includes(Number(db.today().slice(0, 4))));
  assert.ok(years.includes(def));
  assert.ok(years.includes(2025), 'a year with only a review can still be opened');
});

test('taxSummary: 台股 dividends before the premium; 海外所得 = 美股 dividends before withholding + gains (a loss counts as 0)', () => {
  const inv = {
    TW: { dividends: 29_367, withheld: 633, gross_symbols: [{ symbol: '0056.TW', amount: 30_000 }] },
    US: { dividends: 2_100, withheld: 900, gross_symbols: [] },
    tw_bonus: 0,
    tw_payouts: [{ symbol: '0056.TW', date: '2026-07-10', gross: 30_000, withheld: 633, mix: null }],
  };
  const t = taxSummary(inv, 10_000);
  assert.deepEqual([t.tw.dividends, t.tw.nhi], [30_000, 633]);
  assert.deepEqual(t.tw.taxed, { dividend: 0, bonus: 0, interest: 0, total: 0, unknown: { count: 1, amount: 30_000 } }); // an ETF not looked up
  const byRate = (gross, withheld, symbol = '2330.TW', mix = null) => taxSummary({ ...inv, tw_payouts: [{ symbol, gross, withheld, mix }] }, 0).tw.nhi_items[0].parts;
  assert.deepEqual([byRate(30_000, 633), byRate(24_000, 506), byRate(30_000, 480), byRate(19_000, 401)].map(Boolean), [true, true, false, false]); // the last: under the threshold
  assert.deepEqual(byRate(600_000, 633, '0056.TW', { dividend_pct: 5, interest_pct: 1 }), [{ label: '股利所得', pct: 5, amount: 30_000 }]);
  assert.deepEqual([t.us.dividends, t.us.withheld, t.us.realized_counted, t.us.overseas], [3_000, 900, 10_000, 13_000]);
  assert.deepEqual([t.any, t.tw.any, t.us.any], [true, true, true]);
  assert.deepEqual([taxSummary({ ...inv, tw_bonus: 300 }, 0).tw.taxed.dividend, taxSummary({ ...inv, tw_bonus: 300 }, 0).tw.taxed.total], [300, 300]); // 配股
  const loss = taxSummary(inv, -4_000);
  assert.deepEqual([loss.us.realized, loss.us.realized_counted, loss.us.overseas], [-4_000, 0, 3_000]);
  const none = taxSummary({ TW: { dividends: 0, withheld: 0, gross_symbols: [] }, US: { dividends: 0, withheld: 0, gross_symbols: [] }, tw_payouts: [], tw_bonus: 0 }, 0);
  assert.equal(none.any, false);
});

test('yearSalary: the records; 關於你 when there are none, or when more in the year still in progress', () => {
  const p = { income: 50_000, bonus: 100_000 };
  assert.deepEqual(yearSalary(300_000, p, true), { amount: 700_000, source: 'profile' });
  assert.deepEqual(yearSalary(300_000, p, false), { amount: 300_000, source: 'records' });
  assert.equal(yearSalary(0, p, false).amount, 700_000);
  assert.equal(yearSalary(0, { income: null, bonus: null }, true).amount, 0);
});

test('usdGainsTWD: proceeds at the sale day\'s rate less each lot\'s cost at its own day\'s rate (the dollar\'s move counts)', () => {
  const t = (o) => ({ symbol: 'VOO', market: 'US', currency: 'USD', fee: 0, tax: 0, ...o });
  const txns = [
    t({ action: 'BUY', shares: 10, price: 100, date: '2025-03-01' }), // NT$ 28,000 at 28
    t({ action: 'BUY', shares: 10, price: 100, fee: 10, date: '2025-09-01' }), // US$ 1,010 at 30: NT$ 30,300
    t({ action: 'SELL', shares: 15, price: 100, fee: 5, date: '2026-05-01', realized_pl: -10 }), // no gain in dollars
    t({ action: 'SELL', shares: 1, price: 50, date: '2026-06-01', realized_pl: 20, pl_manual: 1, lots_consumed: 0 }), // imported history sale
    t({ action: 'SELL', shares: 2, price: 120, date: '2026-07-01', realized_pl: 30, pl_manual: 1, lots_consumed: 1 }), // manual P&L: kept, like the ledger
  ];
  const fxAt = (d) => (d < '2025-06' ? 28 : d < '2026' ? 30 : 32);
  // (1500 − 5) × 32 − (28,000 + 5 × 101 × 30) + 20 × 32
  assert.equal(Math.round(usdGainsTWD(txns, 2026, fxAt)), 47840 - 43150 + 640 + 30 * 32);
  assert.equal(usdGainsTWD(txns, 2025, fxAt), 0);
});

test('yearRecap: streak, top category and note, priciest day, months, weekends, trades and dividends', () => {
  const records = [
    rec({ note: '超商', amount: 100, date: '2026-01-02' }), // 五
    rec({ note: '超商 ＃零食', amount: 100, date: '2026-01-03' }), // 六
    rec({ note: '超商', amount: 100, date: '2026-01-04' }), // 日
    rec({ category: '居住', amount: 20000, date: '2026-02-01' }),
    rec({ category: '居住', amount: 1000, date: '2026-02-01' }),
    rec({ type: 'income', category: '薪資', amount: 60000, date: '2026-03-05' }),
    rec({ amount: 50, date: '2026-12-31' }), // after today
    rec({ amount: 50, date: '2025-12-31' }), // last year
  ];
  const trades = [
    { symbol: 'AAPL', currency: 'USD', action: 'BUY', date: '2026-01-10' },
    { symbol: 'AAPL', currency: 'USD', action: 'SELL', realized_pl: 100, date: '2026-02-10' },
    { symbol: '2330.TW', currency: 'TWD', action: 'SELL', realized_pl: -500, date: '2026-02-11' },
    { symbol: '2330.TW', currency: 'TWD', action: 'SELL', realized_pl: 900, date: '2026-05-11' }, // after today
  ];
  const dividends = [{ symbol: '0050.TW', date: '2026-01-20' }, { symbol: '0050.TW', date: '2026-03-20' }, { symbol: 'VOO', date: '2026-07-01' }]; // VOO: after today
  const r = yearRecap({ records, trades, dividends, year: 2026, today: '2026-03-31', fxAt: () => 30 });
  assert.equal(r.records, 6);
  assert.equal(r.days, 5);
  assert.equal(r.span_days, 90);
  assert.equal(r.first, '2026-01-02');
  assert.deepEqual(r.streak, { days: 3, from: '2026-01-02', to: '2026-01-04' });
  assert.deepEqual(r.top_category, { category: '餐飲', count: 3 });
  assert.deepEqual(r.top_note, { note: '超商', count: 3 }); // #標籤 stripped
  assert.deepEqual(r.priciest_day, { date: '2026-02-01', amount: 21000, count: 2 });
  assert.deepEqual(r.busiest_month, { month: '2026-02', amount: 21000 });
  assert.deepEqual(r.quietest_month, { month: '2026-01', amount: 300 }); // March isn't over
  assert.deepEqual(r.per_day, { weekend: (200 + 21000) / 26, weekday: 100 / 64 }); // 26 weekend days in Jan–Mar 2026
  assert.deepEqual(r.top_traded, { symbol: 'AAPL', count: 2 });
  assert.deepEqual(r.best_sale, { symbol: 'AAPL', amount: 3000 });
  assert.deepEqual(r.worst_sale, { symbol: '2330.TW', amount: -500 });
  assert.equal(r.trades, 3);
  assert.equal(r.payouts, 2);
  assert.equal(r.payout_months, 2);
});

test('yearRecap: the first year of use starts at the first record; a month of only income spent 0', () => {
  const records = [
    rec({ amount: 300, date: '2026-10-01' }), // 四
    rec({ type: 'income', category: '薪資', amount: 60000, date: '2026-11-05' }),
    rec({ amount: 100, date: '2026-12-01' }),
  ];
  const r = yearRecap({ records, trades: [], dividends: [], year: 2026, today: '2027-01-10', fxAt: () => 30 });
  assert.equal(r.span_days, 92); // Oct 1 – Dec 31
  assert.deepEqual(r.quietest_month, { month: '2026-11', amount: 0 });
});

test('yearRecap: an empty year', () => {
  const r = yearRecap({ records: [], trades: [], dividends: [], year: 2025, today: '2026-03-31', fxAt: () => 30 });
  assert.equal(r.records, 0);
  assert.equal(r.span_days, 365);
  assert.deepEqual([r.streak, r.top_category, r.top_note, r.priciest_day, r.busiest_month, r.quietest_month, r.per_day, r.best_sale, r.payout_months], Array(9).fill(null));
});

test('goals: saved with the review, followed the year after, ticked by hand, kept by a reply without a list', async () => {
  const y = Number(db.today().slice(0, 4));
  const saved = await call('PUT', `/api/annual/${y - 1}`, { review: `回顧\n\`\`\`json\n${GOALS}\n\`\`\`` });
  assert.deepEqual([saved.review, saved.goals], ['回顧', 2]);
  assert.equal((await call('GET', `/api/annual/${y - 1}`)).goals.length, 0); // they are next year's
  const page = await call('GET', `/api/annual/${y}`);
  assert.deepEqual(page.goals.map((g) => g.status), ['unknown', 'not_yet']);
  const ticked = await call('PUT', `/api/annual/${y}/goals`, { text: '每季看一次持股', done: true });
  assert.equal(ticked.goals[1].status, 'done');
  assert.match(ticked.prompt, /每季看一次持股：使用者標記已完成/);
  await assert.rejects(call('PUT', `/api/annual/${y}/goals`, { text: '工作收入儲蓄率 {70%}', done: true }), /找不到/); // worked out, not ticked
  await assert.rejects(call('PUT', `/api/annual/${y - 1}/goals`, { text: 'x', done: true }), /找不到/);
  // a rewrite with the same goal keeps its tick; one without a list keeps the goals; one cut off says so
  await call('PUT', `/api/annual/${y - 1}`, { review: `重寫 ${GOALS}` });
  assert.equal((await call('GET', `/api/annual/${y}`)).goals[1].done, true);
  const plain = await call('PUT', `/api/annual/${y - 1}`, { review: '沒有清單' });
  assert.deepEqual([plain.goals, plain.goals_broken], [0, false]);
  assert.equal((await call('GET', '/api/annual/reviews'))[0].goals, 2);
  assert.equal((await call('PUT', `/api/annual/${y - 1}`, { review: '回顧 {"goals":[' })).goals_broken, true);
  await assert.rejects(call('PUT', `/api/annual/${y - 1}`, { review: GOALS }), /只有目標清單/);
  const { rows } = await call('DELETE', `/api/annual/${y - 1}`);
  await call('POST', '/api/annual/restore', { rows });
  assert.equal((await call('GET', `/api/annual/${y}`)).goals.length, 2);
});

test('isFundSymbol: a fund sold since has no quote: its code or name says so', () => {
  assert.deepEqual(['0050.TW', 'QQQ', '2330.TW', 'AAPL'].map((s) => isFundSymbol(s, undefined, { QQQ: 'Invesco QQQ Trust, Series 1' }[s])), [true, true, false, false]);
  assert.equal(isFundSymbol('VOO', undefined, 'Vanguard S&P 500 ETF'), true);
  assert.equal(isFundSymbol('NTRS', undefined, 'Northern Trust Corporation'), false);
  assert.equal(isFundSymbol('VOO', { symbol: 'VOO', type: 'ETF' }), true);
});
