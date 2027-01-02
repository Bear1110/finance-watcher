// 改用 reze-helper 共用的資料層（js/db.js、js/cloud/*）之後，舊版網站留下的東西照樣接得上：
//   - 舊版存在這台裝置的 localStorage（fw.db.v1、fw.cache.v1 兩大包、fw.pending.v1、fw.sheetId…）
//   - 舊版建的 Google 試算表（固定 sheetId、停用的分頁 7/8/12/13、報價分頁 99、使用者自己加的欄位、改過名的分頁）
//   - 舊版下載的備份檔（finance-watcher-backup）
// 同步時一列都不能掉、不能重複，沒改的資料也不能每次被重寫。用的是網站真正的 js/config.js；只用假資料。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeSite, memoryStorage, installStorage } from './helpers/fake-site.mjs';
import { fakeGoogle } from './helpers/fake-google.mjs';

const CONFIG = readFileSync(new URL('../js/config.js', import.meta.url), 'utf8');
const TOKEN = JSON.stringify({ token: 'tok', expiresAt: Date.now() + 3600_000 });
const MANAGED = 17000000000001; // 舊版的 id（毫秒 × 10）

// ---------------------------------------------------------------- 舊版存的資料（假的）：舊 db.js 存進 fw.db.v1 的樣子（已經轉好型別）

const OLD = {
  asset_snapshots: [
    { id: 1, date: '2025-12-31', cash_twd: 100000, cash_usd: 1000, stock_tw_value: 50000, stock_us_value: 2000, stock_value_twd: 114000, usd_twd_rate: 32, total_asset: 246000, other_assets: 0, note: '', created_at: '2025-12-31 10:00:00' },
  ],
  stock_holdings: [
    { id: 1, symbol: '0050.TW', market: 'TW', shares: 1000, avg_cost: 100, currency: 'TWD', note: '匯入持倉' },
    { id: 2, symbol: 'VOO', market: 'US', shares: 2.5, avg_cost: 400, currency: 'USD', note: '' },
  ],
  stock_transactions: [
    { id: 17000000000010, symbol: 'AAPL', market: 'US', action: 'BUY', shares: 10, price: 150, fee: 1, tax: 0, currency: 'USD', date: '2025-06-01', realized_pl: 0, pl_manual: 0, lots_consumed: 1, is_transfer: 0, account_id: null, note: '', created_at: '2025-06-01 01:00:00' },
    { id: 17000000000020, symbol: 'AAPL', market: 'US', action: 'SELL', shares: 4, price: 180, fee: 1, tax: 0.1, currency: 'USD', date: '2025-09-01', realized_pl: 118.9, pl_manual: 0, lots_consumed: 1, is_transfer: 0, account_id: null, note: '部分賣出', created_at: '2025-09-01 01:00:00' },
    { id: 17000000000030, symbol: '2330.TW', market: 'TW', action: 'BUY', shares: 100, price: 500, fee: 20, tax: 0, currency: 'TWD', date: '2025-07-01', realized_pl: 0, pl_manual: 0, lots_consumed: 1, is_transfer: 0, account_id: MANAGED, note: '', created_at: '2025-07-01 01:00:00' },
  ],
  dividends: [
    { id: 1, symbol: '0050.TW', market: 'TW', currency: 'TWD', amount: 1000, withheld: 21, date: '2025-07-20', ex_date: '2025-07-01', note: '', created_at: '2025-01-01 00:00:00', estimated: 1 },
    { id: 2, symbol: '0050.TW', market: 'TW', currency: 'TWD', amount: 1200, withheld: 0, date: '2026-01-20', ex_date: '', note: '', created_at: '2025-01-01 00:00:00', estimated: 0 },
    { id: 3, symbol: 'VOO', market: 'US', currency: 'USD', amount: 3.2, withheld: 0.96, date: '2025-10-01', ex_date: '', note: '', created_at: '2025-01-01 00:00:00', estimated: null },
  ],
  expenses: [
    { id: 1, type: 'expense', amount: 120, currency: 'TWD', fx_rate: 0, fx_pending: 0, category: '飲食', date: '2026-01-02', note: '午餐', created_at: '2026-01-02 04:00:00' },
    { id: 2, type: 'income', amount: 50000, currency: 'TWD', fx_rate: 0, fx_pending: 0, category: '薪資', date: '2026-01-05', note: '', created_at: '2026-01-05 04:00:00' },
    { id: 3, type: 'expense', amount: 30, currency: 'USD', fx_rate: 31.8, fx_pending: 0, category: '訂閱', date: '2026-01-07', note: '#測試旅行', created_at: '2026-01-07 04:00:00' },
    { id: 4, type: 'expense', amount: 80, currency: 'TWD', fx_rate: 0, fx_pending: 0, category: '交通', date: '2026-01-08', note: '', created_at: '2026-01-08 04:00:00' },
  ],
  other_assets: [{ id: 1, name: '定存', value: 200000, counted: 1, updated: '2026-01-01', note: '', created_at: '2025-01-01 00:00:00' }, { id: 2, name: '收藏品', value: 5000, counted: 0, updated: '', note: '', created_at: '2025-01-01 00:00:00' }],
  managed_accounts: [{ id: MANAGED, name: '家人帳戶', cash_twd: 10000, cash_usd: 0, note: '', created_at: '2025-07-01 00:00:00' }],
  managed_snapshots: [{ id: 1, account_id: MANAGED, date: '2025-08-01', cash_twd: 10000, cash_usd: 0, cash_total_twd: 10000, stock_tw_value_twd: 52000, stock_us_value_twd: 0, stock_value_twd: 52000, cost_twd: 50020, unrealized_pl_twd: 1980, realized_pl_twd: 0, total_value_twd: 62000, usd_twd_rate: 32, detail_json: '[]', note: '', created_at: '2025-01-01 00:00:00' }],
  managed_cash_movements: [{ id: 1, account_id: MANAGED, type: 'deposit', currency: 'TWD', amount: 60000, date: '2025-07-01', note: '', created_at: '2025-01-01 00:00:00' }],
  etf_payout_mix: [{ id: 1, symbol: '0050.TW', date: '2025-07-01', dividend_pct: 80, interest_pct: 5, announced: '2025-07-15', source: '投信公告', created_at: '2025-01-01 00:00:00' }],
  annual_reviews: [{ id: 1, year: 2025, review: '今年存了一些錢。', facts_json: '{"net_worth":1}', created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00' }],
  settings: [{ id: 1, key: 'usd_twd_rate', value: '31.5' }, { id: 2, key: 'hidden_tags', value: '["舊標籤"]' }],
};
const OLD_CACHE = {
  price_history: [{ symbol: 'AAPL', date: '2026-01-02', close: 150, adj_close: 149.5 }, { symbol: 'AAPL', date: '2026-01-05', close: 152, adj_close: 151.5 }],
  price_history_sync: [{ symbol: 'AAPL', from_date: '2025-01-01', synced_at: '2026-01-05' }],
  stock_names: [{ symbol: '0050.TW', name: '元大台灣50', fetched_at: '2026-01-01' }],
};
const SYNCED = Object.keys(OLD);
/** 後來才加的欄位（接在最後面）：舊資料沒有，從試算表、備份讀進來要是這個預設值，其他欄位原封不動 */
const ADDED = { annual_reviews: { goals_json: '[]' } };
const READ = Object.fromEntries(SYNCED.map((t) => [t, OLD[t].map((r) => ({ ...r, ...ADDED[t] }))]));

/** 舊版 sheets.js 寫進分頁的樣子：第一列欄位名稱（SCHEMA 的順序），null 寫成空白 */
const COLUMNS = Object.fromEntries(SYNCED.map((t) => [t, Object.keys(OLD[t][0])]));
const oldTab = (t, rows = OLD[t]) => [COLUMNS[t], ...rows.map((r) => COLUMNS[t].map((c) => r[c] ?? ''))];
const OLD_IDS = { settings: 1, asset_snapshots: 2, stock_transactions: 3, stock_holdings: 4, dividends: 5, expenses: 6, managed_accounts: 9, managed_snapshots: 10, managed_cash_movements: 11, other_assets: 14, annual_reviews: 15, etf_payout_mix: 16 };

/** 載入網站真正的 config.js＋共用的資料層；storage：這台裝置原本的 localStorage */
async function site(storage = {}, { g = null } = {}) {
  const ls = memoryStorage(storage);
  const uninstall = installStorage(ls);
  if (g) {
    globalThis.fetch = g.fetch;
    globalThis.google = { accounts: { oauth2: { initTokenClient: () => ({ requestAccessToken() {} }) } } }; // 假的 Google 登入程式
    globalThis.window.google = globalThis.google;
  }
  const s = await fakeSite(CONFIG);
  const sheets = await s.load('cloud/sheets.js');
  sheets.RETRY_DELAYS.fill(0);
  const sync = await s.load('cloud/sync.js');
  if (g) await sync.auth.initAuth();
  s.db.load();
  return {
    ...s, sync, ls,
    done: () => { if (g) { sync.auth.invalidateToken(); sync.signOut(); delete globalThis.fetch; delete globalThis.google; } uninstall(); s.cleanup(); },
  };
}

const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

// ---------------------------------------------------------------- 這台裝置的舊資料

test('舊版 localStorage：兩大包拆成一表一個鍵，每一列原封不動；待同步的修改留著、停用的表丟掉', async () => {
  const s = await site({
    'fw.db.v1': JSON.stringify(OLD),
    'fw.cache.v1': JSON.stringify(OLD_CACHE),
    'fw.pending.v1': JSON.stringify({ expenses: { up: ['4'], del: ['9'] }, budgets: { up: ['2026-3'], del: [] } }),
    'fw.sheetId': 'sheet-1', 'fw.lastSync': '2026-01-08T00:00:00.000Z',
  });
  try {
    for (const t of SYNCED) assert.deepEqual(s.db.all(t), OLD[t], t);
    for (const t of Object.keys(OLD_CACHE)) assert.deepEqual(s.db.all(t), OLD_CACHE[t], t);
    assert.equal(s.db.pendingCount(), 2); // expenses 的兩筆；budgets 沒有東西會同步它了
    const { up, del } = s.db.takePending().expenses;
    assert.deepEqual([[...up], [...del]], [['4'], ['9']]);
    // 新的鍵寫好了、舊的兩大包刪掉
    for (const t of [...SYNCED, ...Object.keys(OLD_CACHE)]) assert.ok(s.ls.map.has(`fw.t.${t}.v1`), t);
    assert.equal(s.ls.map.has('fw.db.v1'), false);
    assert.equal(s.ls.map.has('fw.cache.v1'), false);
    // 試算表的位置、上次同步時間沿用舊的鍵
    assert.equal(s.sync.sheetState().ownerId, 'sheet-1');
    assert.equal(s.sync.state.lastSync.toISOString(), '2026-01-08T00:00:00.000Z');
    // 型別：estimated 的 0 跟空白不一樣、自己帳戶的 account_id 是 null
    assert.deepEqual(s.db.all('dividends').map((d) => d.estimated), [1, 0, null]);
    assert.deepEqual(s.db.all('stock_transactions').map((t) => t.account_id), [null, null, MANAGED]);
    // 再打開一次（搬過了）：一樣
    s.db.load();
    for (const t of SYNCED) assert.deepEqual(s.db.all(t), OLD[t], t);
  } finally { s.done(); }
});

test('舊版 localStorage：新的 id 比舊的大，新增不會撞到舊的 id', async () => {
  const s = await site({ 'fw.db.v1': JSON.stringify(OLD) });
  try {
    const r = s.db.insert('stock_transactions', { symbol: 'VOO', action: 'BUY', shares: 1, price: 400, date: '2026-02-01' });
    assert.ok(r.id > Math.max(...OLD.stock_transactions.map((t) => t.id)));
    assert.equal(r.market, 'US');
    assert.equal(r.account_id, null);
    assert.equal(s.db.all('stock_transactions').length, 4);
  } finally { s.done(); }
});

test('空白的文字欄位套預設、account_id 的 0 當成自己的帳戶（null）', async () => {
  const s = await site({ 'fw.db.v1': JSON.stringify({ stock_transactions: [{ id: 5, symbol: 'AAPL', market: '', currency: '', action: 'BUY', shares: 1, price: 1, date: '2026-01-01', account_id: 0 }] }) });
  try {
    s.db.update('stock_transactions', 5, { note: '改' }); // 改過才重新轉型別
    const [t] = s.db.all('stock_transactions');
    assert.deepEqual([t.market, t.currency, t.account_id, t.lots_consumed], ['US', 'USD', null, 1]);
  } finally { s.done(); }
});

test('這台裝置自己的東西：上次的報價、字體大小搬過去、拿掉的設定刪掉；清除資料時報價和「開始使用」一起清', async () => {
  const quotes = { AAPL: { price: 150, fetched_at: new Date().toISOString() } };
  const ls = memoryStorage({ 'fw.quotes.v1': JSON.stringify(quotes), fontSize: 'l', 'fw.localSettings.v1': '{"gemini_key":"x"}', 'fw.gettingStartedHidden': '1', 'fw.db.v1': JSON.stringify(OLD) });
  const uninstall = installStorage(ls);
  try {
    const device = await import(`../js/server/device.js?${Date.now()}`);
    const db = await import('../js/db.js');
    assert.equal(ls.getItem('finance-watcher.fontSize'), 'l'); // js/fontsize.js 讀這個
    assert.equal(ls.getItem('fontSize'), null);
    assert.equal(ls.getItem('fw.localSettings.v1'), null);
    assert.deepEqual(device.savedQuotes(), quotes);
    db.load();
    assert.equal(db.all('expenses').length, 4);
    db.clearLocal();
    assert.deepEqual(device.savedQuotes(), {});
    assert.equal(ls.getItem('fw.gettingStartedHidden'), null);
    // 新的已經有就不蓋
    ls.setItem('fontSize', 'm');
    ls.setItem('finance-watcher.fontSize', 'xl');
    device.tidyOldKeys();
    assert.equal(ls.getItem('finance-watcher.fontSize'), 'xl');
  } finally { uninstall(); }
});

// ---------------------------------------------------------------- 舊版建的試算表

/** 舊版建好、用了一陣子的試算表：expenses 分頁被使用者改名、多加了一欄自己的備註，停用的分頁和報價分頁還在 */
function oldSpreadsheet(g) {
  const sheets = SYNCED.map((t) => ({ sheetId: OLD_IDS[t], title: t, rows: oldTab(t) }));
  const exp = sheets.find((x) => x.title === 'expenses');
  exp.title = '收支紀錄';
  exp.rows = exp.rows.map((r, i) => [...r, i === 0 ? '我的備註' : i === 2 ? '年終' : '']);
  exp.rows.push(['', '', '', '', '', '', '', '', '', '', '只有自己的字']); // 我們的欄位全空：不是資料，但要留著
  sheets.push(
    { sheetId: 7, title: 'budgets', rows: [['id', 'year', 'month', 'amount'], [1, 2024, 1, 30000]] },
    { sheetId: 8, title: 'stock_snapshots', rows: [['id', 'date'], [1, '2024-01-01']] },
    { sheetId: 12, title: 'llm_conversations', rows: [['id', 'title'], [1, '舊對話']] },
    { sheetId: 13, title: 'liabilities', rows: [['id', 'name'], [1, '房貸']] },
    { sheetId: 99, title: 'quotes', rows: [['symbol', 'ticker', 'price', 'prev_close', 'name', 'currency'], ['AAPL', 'AAPL', '=IFERROR(GOOGLEFINANCE(B2,"price"),"")', '', '', '']] },
  );
  return g.addFile({ name: 'Finance Watcher 財務紀錄', appProperties: { financeWatcher: '1' }, sheets });
}
const snapshot = (g, id) => Object.fromEntries([...g.files.get(id).sheets.keys()].map((k) => [k, JSON.stringify(g.tab(id, k))]));
const writes = (g) => g.requests.filter(([m, u]) => m !== 'GET' && !u.includes('batchGet'));

test('舊版的試算表、這台沒改東西：同步不寫任何東西（格式一樣，不會每次重寫），也不建新的表', async () => {
  const g = fakeGoogle();
  const id = oldSpreadsheet(g);
  const before = snapshot(g, id);
  const s = await site({ 'fw.token': TOKEN, 'fw.email': g.email, 'fw.sheetId': id, 'fw.db.v1': JSON.stringify(OLD) }, { g });
  try {
    await s.sync.syncNow();
    assert.equal(s.sync.state.status, 'synced', s.sync.state.error);
    assert.deepEqual(writes(g), []);
    assert.deepEqual(snapshot(g, id), before);
    assert.equal(g.files.size, 1);
    for (const t of SYNCED) assert.deepEqual(s.db.all(t), READ[t], t);
  } finally { s.done(); }
});

test('舊版的試算表＋這台待同步的修改：只有改的那幾列變，一列都沒掉、沒重複；停用的分頁、報價分頁、使用者的欄位、分頁名稱都不動', async () => {
  const g = fakeGoogle();
  const id = oldSpreadsheet(g);
  const before = snapshot(g, id);
  // 這台：改了 expenses 2（備註），刪了 4，新增一筆；股利 3 補了除息日（estimated 照舊是 null）
  const local = structuredClone(OLD);
  local.expenses[1].note = '一月薪水';
  local.expenses = local.expenses.filter((e) => e.id !== 4);
  local.dividends[2].ex_date = '2025-09-29';
  const s = await site({
    'fw.token': TOKEN, 'fw.email': g.email, 'fw.sheetId': id, 'fw.db.v1': JSON.stringify(local),
    'fw.pending.v1': JSON.stringify({ expenses: { up: ['2'], del: ['4'] }, dividends: { up: ['3'], del: [] } }),
  }, { g });
  try {
    const added = s.db.insert('expenses', { type: 'expense', amount: 65, category: '飲食', date: '2026-01-09', note: '' });
    await s.sync.syncNow();
    assert.equal(s.sync.state.status, 'synced', s.sync.state.error);
    assert.equal(g.files.size, 1);
    assert.deepEqual(g.titles(id), Object.fromEntries([...g.files.get(id).sheets].map(([k, v]) => [k, v.title])));
    assert.equal(g.titles(id)[6], '收支紀錄');
    const after = snapshot(g, id);
    for (const k of [1, 2, 3, 4, 9, 10, 11, 14, 15, 16, 7, 8, 12, 13, 99]) assert.equal(after[k], before[k], `分頁 ${k} 不該變`);

    // expenses：1、3 原封不動（含使用者的欄位）、2 改了備註、4 刪掉、新的接在後面，一列都沒重複
    const rows = g.tab(id, 6);
    assert.deepEqual(rows[0], [...COLUMNS.expenses, '我的備註']);
    const ids = rows.slice(1).map((r) => r[0]).filter((x) => x !== '');
    assert.deepEqual(ids, [1, 2, 3, added.id]);
    assert.deepEqual(rows[1], oldTab('expenses')[1]); // 使用者的欄位這列是空的（讀的時候結尾的空白格不算）
    assert.deepEqual(rows[2], [...oldTab('expenses', local.expenses)[2], '年終']); // 改的那列：使用者的欄位跟著它
    assert.deepEqual(rows[3], oldTab('expenses')[3]);
    assert.ok(rows.some((r) => r.at(-1) === '只有自己的字'));

    // dividends：只有 3 的除息日變；estimated 照舊（1、0、空白）
    const div = g.tab(id, 5);
    assert.deepEqual(div.slice(1).map((r) => r[COLUMNS.dividends.indexOf('estimated')] ?? ''), [1, 0, '']);
    assert.equal(div[3][COLUMNS.dividends.indexOf('ex_date')], '2025-09-29');
    assert.deepEqual(div.slice(0, 3), oldTab('dividends').slice(0, 3));

    assert.equal(s.db.pendingCount(), 0);
    // 再同步一次：什麼都不寫
    g.requests.length = 0;
    await s.sync.syncNow();
    assert.deepEqual(writes(g), []);
  } finally { s.done(); }
});

test('舊版的試算表、第二台裝置（全新、沒有任何資料）：讀下來跟第一台一樣，不重複、不寫回去', async () => {
  const g = fakeGoogle();
  const id = oldSpreadsheet(g);
  const s = await site({ 'fw.token': TOKEN, 'fw.email': g.email }, { g }); // 沒有 fw.sheetId：靠 appProperties 標記找回同一份
  try {
    await s.sync.syncNow();
    assert.equal(s.sync.state.status, 'synced', s.sync.state.error);
    assert.equal(s.sync.currentSheet().id, id);
    for (const t of SYNCED) assert.deepEqual(s.db.all(t), READ[t], t);
    assert.deepEqual(writes(g), []);
  } finally { s.done(); }
});

test('試算表裡缺了新的分頁（舊表沒有 etf_payout_mix）：用原本的 sheetId 補上，其他分頁不動', async () => {
  const g = fakeGoogle();
  const id = oldSpreadsheet(g);
  g.files.get(id).sheets.delete(16);
  const s = await site({ 'fw.token': TOKEN, 'fw.email': g.email, 'fw.sheetId': id, 'fw.db.v1': JSON.stringify(OLD), 'fw.pending.v1': JSON.stringify({ etf_payout_mix: { up: ['0050.TW|2025-07-01'], del: [] } }) }, { g });
  try {
    await s.sync.syncNow();
    assert.equal(g.titles(id)[16], 'etf_payout_mix');
    assert.deepEqual(g.tab(id, 16), oldTab('etf_payout_mix'));
    assert.equal(g.files.size, 1);
  } finally { s.done(); }
});

test('GOOGLEFINANCE 報價分頁（99）：舊表已經有就沿用，只加還沒列的代號（公式照舊）；沒有就用 sheetId 99 建', async () => {
  const { sheetQuotes, toGoogleTicker } = await import('../js/server/sheet_quotes.js');
  assert.equal(toGoogleTicker('2330.TW'), 'TPE:2330');
  assert.equal(toGoogleTicker('USDTWD=X'), 'CURRENCY:USDTWD');
  assert.equal(toGoogleTicker('^GSPC'), '');
  const g = fakeGoogle();
  const id = oldSpreadsheet(g);
  const s = await site({ 'fw.token': TOKEN, 'fw.email': g.email, 'fw.sheetId': id }, { g });
  try {
    await s.sync.syncNow();
    const out = await s.sync.withSheet((sheet, token) => sheetQuotes(sheet, token, ['AAPL', '2330.TW'], { wait: async () => {} }));
    assert.deepEqual(out, {}); // 假的 API 不會算公式：沒有價格的不回傳
    const tab = g.tab(id, 99);
    assert.deepEqual(tab.map((r) => r[0]), ['symbol', 'AAPL', '2330.TW']);
    assert.equal(tab[1][2], '=IFERROR(GOOGLEFINANCE(B2,"price"),"")');
    assert.equal(tab[2][2], '=IFERROR(GOOGLEFINANCE(B3,"price"),"")');
    // 算好的值讀得回來
    g.files.get(id).sheets.get(99).rows[2] = ['2330.TW', 'TPE:2330', 1000, 990, '台積電', 'TWD'];
    assert.deepEqual(await s.sync.withSheet((sheet, token) => sheetQuotes(sheet, token, ['2330.TW'])), { '2330.TW': { price: 1000, prevClose: 990, name: '台積電', currency: 'TWD' } });
  } finally { s.done(); }
  // 沒有報價分頁的表
  const g2 = fakeGoogle();
  const id2 = oldSpreadsheet(g2);
  g2.files.get(id2).sheets.delete(99);
  const s2 = await site({ 'fw.token': TOKEN, 'fw.email': g2.email, 'fw.sheetId': id2 }, { g: g2 });
  try {
    await s2.sync.withSheet((sheet, token) => sheetQuotes(sheet, token, ['VOO'], { wait: async () => {} }));
    assert.equal(g2.titles(id2)[99], 'quotes');
    assert.deepEqual(g2.tab(id2, 99).map((r) => r[0]), ['symbol', 'VOO']);
  } finally { s2.done(); }
});

test('sheetId 照舊（只能新增、不能改號），報價分頁 99 跟資料表、停用的不重複', async () => {
  const s = await site();
  try {
    const sheets = await s.load('cloud/sheets.js');
    assert.deepEqual(sheets.SHEET_IDS, OLD_IDS);
    const { QUOTES_TAB, RETIRED_SHEET_IDS } = await s.load('config.js');
    assert.ok(![...Object.values(OLD_IDS), ...RETIRED_SHEET_IDS].includes(QUOTES_TAB.sheetId));
    assert.deepEqual(RETIRED_SHEET_IDS, [7, 8, 12, 13]);
    // 欄位順序照舊，新的接在最後
    for (const t of SYNCED) assert.deepEqual(Object.keys(s.db.SCHEMA[t].columns), [...COLUMNS[t], ...Object.keys(ADDED[t] || {})], t);
  } finally { s.done(); }
});

// ---------------------------------------------------------------- 舊版的備份檔

test('舊版下載的備份檔（finance-watcher-backup）：看得懂、全部匯入後每一列跟原本一樣，id 照舊、會同步上去', async () => {
  const db = await import('../js/db.js');
  const { handle } = await import('../js/server/router.js');
  await import('../js/server/backup.js');
  const file = JSON.parse(JSON.stringify({ format: 'finance-watcher-backup', version: 1, exported_at: '2026-01-08T00:00:00.000Z', tables: OLD }));
  db._reset({ expenses: [{ id: 99, type: 'expense', amount: 1, date: '2026-01-01' }] });
  db.takePending();
  const info = await handle('/api/backup/inspect', { method: 'POST', body: file });
  assert.equal(info.exported_at, '2026-01-08T00:00:00.000Z');
  const groups = info.groups.map((x) => x.key);
  assert.deepEqual(groups.sort(), ['annual', 'assets', 'dividends', 'expenses', 'managed', 'other_assets', 'settings', 'stocks']);
  await handle('/api/backup/import', { method: 'POST', body: { data: file, groups } });
  for (const t of SYNCED) assert.deepEqual(byId(db.all(t)), byId(READ[t]), t);
  const { AUTO_SETTINGS } = await import('../js/config.js');
  const auto = OLD.settings.filter((r) => AUTO_SETTINGS.includes(r.key)).length; // 匯率照樣傳上去，只是不算進畫面上的筆數
  assert.ok(auto > 0 && db.hasPending());
  assert.equal(db.pendingCount(), SYNCED.reduce((n, t) => n + OLD[t].length, 0) + 1 - auto); // 每一列都要傳上去，原本的 99 要從試算表刪掉
  // 新版下載的備份跟舊版同一個格式
  const again = await handle('/api/backup');
  const parsed = JSON.parse(again.content);
  assert.equal(parsed.format, 'finance-watcher-backup');
  for (const t of SYNCED) assert.deepEqual(byId(parsed.tables[t]), byId(READ[t]), t);
  db._reset({});
});
