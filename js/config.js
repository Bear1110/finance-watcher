// 網站自己的設定（reze-helper 的共用檔 js/db.js、js/cloud/*、js/ui.js 讀這裡；說明見 reze-helper 的 docs/cloud-sync.md）。

// 專案代號：備份檔格式（finance-watcher-backup）、每台裝置自己的設定（js/ui.js 的 local：finance-watcher.fontSize）
export const APP_ID = 'finance-watcher';
export const APP_NAME = 'Finance Watcher';

// 部署前必填：Google Cloud Console → API 和服務 → 憑證 → OAuth 2.0 用戶端 ID（網頁應用程式）
// 用戶端 ID 本來就會公開在前端；真正的保護是「已授權的 JavaScript 來源」設定。
// 留空時網站仍可用，資料只存在這台裝置的瀏覽器裡（不同步）。
export const CLIENT_ID = '568631908966-ovff6v05svkj614270d6q2a4l098o6r1.apps.googleusercontent.com';

// drive.file：只能存取本網站建立或使用者親自選取的檔案（非敏感權限）
// openid email：顯示目前登入的帳號
export const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email';

// 固定一份試算表：網站自己建立、自己找回（使用者不用選表）
export const SHEET_MODE = 'own';
export const PICKER_API_KEY = '';
export const LOG_TABS = [];

// 標記在試算表的 Drive appProperties 上，用來找回網站建立的那份檔案（上線後就是這個，不能改：改了就找不到使用者現有的表）
export const APP_PROPERTY = { key: 'financeWatcher', value: '1' };
export const SPREADSHEET_TITLE = 'Finance Watcher 財務紀錄';

// localStorage 的鍵沿用舊版的前綴：fw.t.<表>.v1、fw.pending.v1、fw.sheetId、fw.token…
// 舊版的 fw.db.v1（全部同步的表一包）、fw.cache.v1（快取一包）第一次打開時由 js/db.js 拆成一表一個鍵
export const STORAGE_PREFIX = 'fw';

// Yahoo Finance 不允許瀏覽器直接呼叫（沒有 CORS），行情要經過一個轉送代理。
// 部署 worker/yahoo-proxy.js 到 Cloudflare Workers 後把網址填在這裡（結尾不加斜線）。
// 留空時：即時報價與匯率改用 Google 試算表的 GOOGLEFINANCE（需登入），歷史股價相關功能（績效、股利建議）無法使用。
export const DEFAULT_YAHOO_PROXY = 'https://finance-watcher-yahoo.bearcc01205.workers.dev';

// 資料表（js/db.js 讀這裡）。欄位型別：int、real、text、nint（選填的 id：不是正整數就是 null）、nullint（可以空白的整數，0 照樣留著）。
// key：跨裝置辨識一列的欄位（預設 id）。sheetId：試算表分頁的固定編號，只能新增、不能改號或重用（分頁名稱是表名，使用者改名沒關係）。
// blankUsesDefault：舊版的規則，文字欄位空白也套 defaults（例如 market 空白 = US）。
export const TABLES = {
  asset_snapshots: {
    synced: true, sheetId: 2,
    columns: { id: 'int', date: 'text', cash_twd: 'real', cash_usd: 'real', stock_tw_value: 'real', stock_us_value: 'real', stock_value_twd: 'real', usd_twd_rate: 'real', total_asset: 'real', other_assets: 'real', note: 'text', created_at: 'text' },
    defaults: { usd_twd_rate: 32 },
  },
  stock_holdings: {
    synced: true, sheetId: 4, key: 'symbol', blankUsesDefault: true,
    columns: { id: 'int', symbol: 'text', market: 'text', shares: 'real', avg_cost: 'real', currency: 'text', note: 'text' },
    defaults: { market: 'US', currency: 'USD' },
  },
  stock_transactions: {
    synced: true, sheetId: 3, blankUsesDefault: true,
    // account_id：代管帳戶的 id；自己的帳戶是 null
    columns: { id: 'int', symbol: 'text', market: 'text', action: 'text', shares: 'real', price: 'real', fee: 'real', tax: 'real', currency: 'text', date: 'text', realized_pl: 'real', pl_manual: 'int', lots_consumed: 'int', is_transfer: 'int', account_id: 'nint', note: 'text', created_at: 'text' },
    defaults: { market: 'US', currency: 'USD', lots_consumed: 1, account_id: null },
  },
  dividends: {
    synced: true, sheetId: 5, blankUsesDefault: true,
    columns: { id: 'int', symbol: 'text', market: 'text', currency: 'text', amount: 'real', withheld: 'real', date: 'text', ex_date: 'text', note: 'text', created_at: 'text', estimated: 'nullint' },
    defaults: { market: 'TW', currency: 'TWD' }, // estimated: 1 = 已扣稅費 worked out here, 0 = typed by the user, null = from before this was kept
  },
  expenses: {
    synced: true, sheetId: 6, blankUsesDefault: true,
    columns: { id: 'int', type: 'text', amount: 'real', currency: 'text', fx_rate: 'real', fx_pending: 'int', category: 'text', date: 'text', note: 'text', created_at: 'text' },
    defaults: { type: 'expense', currency: 'TWD' },
  },
  other_assets: {
    synced: true, sheetId: 14,
    columns: { id: 'int', name: 'text', value: 'real', counted: 'int', updated: 'text', note: 'text', created_at: 'text' },
    defaults: { counted: 1 }, // counted: 0 = listed for the record only, never in net worth
  },
  managed_accounts: {
    synced: true, sheetId: 9,
    columns: { id: 'int', name: 'text', cash_twd: 'real', cash_usd: 'real', note: 'text', created_at: 'text' },
    defaults: {},
  },
  managed_snapshots: {
    synced: true, sheetId: 10, blankUsesDefault: true,
    columns: { id: 'int', account_id: 'int', date: 'text', cash_twd: 'real', cash_usd: 'real', cash_total_twd: 'real', stock_tw_value_twd: 'real', stock_us_value_twd: 'real', stock_value_twd: 'real', cost_twd: 'real', unrealized_pl_twd: 'real', realized_pl_twd: 'real', total_value_twd: 'real', usd_twd_rate: 'real', detail_json: 'text', note: 'text', created_at: 'text' },
    defaults: { usd_twd_rate: 32, detail_json: '[]' },
  },
  managed_cash_movements: {
    synced: true, sheetId: 11,
    columns: { id: 'int', account_id: 'int', type: 'text', currency: 'text', amount: 'real', date: 'text', note: 'text', created_at: 'text' },
    defaults: {},
  },
  // ETF 配息組成 the user's AI looked up (etfmix.js), one per payout: date = its ex-date, else the record's date
  etf_payout_mix: {
    synced: true, sheetId: 16, key: (r) => `${r.symbol}|${r.date}`,
    columns: { id: 'int', symbol: 'text', date: 'text', dividend_pct: 'real', interest_pct: 'real', announced: 'text', source: 'text', created_at: 'text' },
    defaults: {},
  },
  // 年度總覽: the AI's review the user pasted back, one per year, with the numbers it was based on (annual.js)
  annual_reviews: {
    synced: true, sheetId: 15, key: 'year', blankUsesDefault: true,
    columns: { id: 'int', year: 'int', review: 'text', facts_json: 'text', created_at: 'text', updated_at: 'text', goals_json: 'text' },
    defaults: { facts_json: '{}', goals_json: '[]' },
  },
  settings: {
    synced: true, sheetId: 1, key: 'key',
    columns: { id: 'int', key: 'text', value: 'text' },
    defaults: {},
  },
  // Local caches of Yahoo daily closes (filled and read by twr.js)
  price_history: {
    synced: false, key: (r) => `${r.symbol}|${r.date}`,
    columns: { symbol: 'text', date: 'text', close: 'real', adj_close: 'real' },
    defaults: {},
  },
  price_history_sync: {
    synced: false, key: 'symbol',
    columns: { symbol: 'text', from_date: 'text', synced_at: 'text' },
    defaults: {},
  },
  // Local cache of stock names shown next to symbols (filled by names.js)
  stock_names: {
    synced: false, key: 'symbol',
    columns: { symbol: 'text', name: 'text', fetched_at: 'text' },
    defaults: {},
  },
};

// 停用的表用過的 sheetId（試算表裡可能還留著那個分頁當封存，新表不能再用）：
// 7 budgets（年度收支計畫）、8 stock_snapshots、12 llm_conversations、13 liabilities（負債）
export const RETIRED_SHEET_IDS = [7, 8, 12, 13];

// GOOGLEFINANCE 報價分頁（沒有 Yahoo 代理時用，js/server/sheet_quotes.js）：不是資料表，需要時才建
export const QUOTES_TAB = { sheetId: 99, title: 'quotes' };

// 設定還沒存過時的值（db.getSetting）
export const SETTING_DEFAULTS = { usd_twd_rate: '32.0' };
// 程式自己存的設定（自動抓的 USD/TWD 匯率，server/util.js 的 persistRate）：照常同步，但不算進右上角的待同步筆數
export const AUTO_SETTINGS = ['usd_twd_rate', 'usd_twd_rate_updated_at'];

// 自訂清單（reze-helper 的 js/lists.js）：這個網站沒有
export const LISTS = {};

// 網站自己的圖示（跟 js/ui.js 的共用圖示合併，同名蓋過）：24×24 線條
/** 只有本站用的線條圖示（共用的在 js/ui.js；同名的蓋過共用的） */
export const ICONS = {
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  pie: '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
  dollar: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 18V6"/>',
  coins: '<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18M7 6h1v4M16.71 13.88l.7.71-2.82 2.82"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  trending: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  'add-box': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
};

// 共用檔的字（reze-helper docs/i18n.md）：同步出錯時本站一直寫「同步失敗」
export const t = { 'sync.st.error': '同步失敗' };
