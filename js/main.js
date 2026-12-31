// 入口模組（index.html 只載入這一個；發布時 tools/build.mjs 從這裡打包）：載入本機資料表、登記 /api 的處理函式、
// 開始 Google 試算表同步。畫面（js/app.js 和它 import 的各頁）在 DOMContentLoaded 時開始畫，那時資料已經載入。

import './server/device.js'; // 最先：舊版留下的鍵（字體大小）要在 js/fontsize.js 載入之前搬好
import './fontsize.js';
import * as db from './db.js';
import { handle, route } from './server/router.js';
import { VERSION } from './version.js';
import { watchForUpdate } from './update.js';
import { initTabbar } from './tabbar.js';
import * as sync from './cloud/sync.js';
import { setQuoteFallback } from './server/market.js';
import { sheetQuotes } from './server/sheet_quotes.js';

// Route registration happens on import.
import './server/assets.js';
import './server/stocks.js';
import './server/portfolio.js';
import './server/lookthrough.js';
import './server/overview.js';
import './server/other_assets.js';
import './server/twr.js';
import './server/performance.js';
import './server/datacheck.js';
import './server/dividends.js';
import './server/divyield.js';
import './server/etfmix.js';
import './server/expenses.js';
import './server/spending.js';
import './server/recurring.js';
import './server/llm.js';
import './server/annual.js';
import './server/managed.js';
import './server/managed_history.js';
import './server/settings.js';
import './server/backup.js';
import './server/aiimport.js';
import './server/profile.js';
import './server/names.js';
import { renderCloudStatus, updateAutoReconnect, updateUI } from './ui/cloud.js';
import { invalidatePerf } from './pages/performance.js';
import { invalidateDataCheck } from './ui/datacheck.js';
import { goToTab } from './ui/nav.js';
import './app.js';
import './tour.js';
import { api, apiBackend, todayStr } from './ui/core.js';

import { setStockNames } from './ui/stocks.js';
import { _charts } from './ui/charts.js';
import { lookthrough } from './pages/portfolio.js';
import { editLivingCost, loadDashboard } from './pages/dashboard.js';
import { loadAnnual } from './pages/annual.js';
import { loadPerformance, renderPerf } from './pages/performance.js';
import { openTxModal } from './pages/transactions.js';
import { chosenCategory, daysAgoStr, expField, openExpenseModal } from './pages/expense-form.js';
import { renderExpensePage } from './pages/expenses.js';
import { openAIImport } from './pages/ai-import.js';
import { openStockModal } from './pages/holdings.js';
import { reloadApp } from './ui/cloud.js';
import { closeDialog, initDataToasts } from './ui.js';

db.load();

route('GET', '/api/version', () => ({ version: VERSION }));

// 存不進瀏覽器（空間滿了）、同步時整理過試算表（缺 id、重複的列）的提示（js/ui.js，reze-helper 共用）
initDataToasts({ db, sync });
sync.onStatus(renderCloudStatus);
sync.onStatus(updateAutoReconnect);
db.onChange(() => { invalidatePerf(); invalidateDataCheck(); }); // trades, dividends, settings: derived data is stale

db.onChange(() => renderCloudStatus());
// 沒有 Yahoo 代理時，報價改用試算表的 GOOGLEFINANCE（需登入）
setQuoteFallback((symbols) => {
  if (!sync.auth.getToken()) throw new Error('GOOGLEFINANCE 報價需要登入 Google');
  return sync.withSheet((sheet, token) => sheetQuotes(sheet, token, symbols));
});
sync.initSync();
initTabbar(); // 手機底部分頁列：往下滑縮成左下角小圓（js/tabbar.js，來源：reze-helper）

// 有新版時換過去（js/update.js，reze-helper 共用）：發布的網站（tools/build.mjs 寫了 data-build、data-sw）才用 service worker
watchForUpdate(updateUI);

// 給 tools/flows.mjs、shots.mjs、updates.mjs 在瀏覽器裡叫的（畫面程式之間一律用 import，不經過這裡）
window.fw = {
  handle, api, apiBackend, todayStr, goToTab, closeModal: closeDialog, setStockNames, editLivingCost, loadDashboard, loadAnnual, loadPerformance, renderPerf, invalidatePerf,
  openTxModal, openExpenseModal, expField, chosenCategory, daysAgoStr, renderExpensePage, openAIImport, openStockModal, reloadApp,
  charts: _charts, lookthrough,
};

document.dispatchEvent(new Event('fw-ready')); // js/boot.js: 程式都載入了，不用顯示「重新整理」
