// 各頁怎麼載入、啟動（DOMContentLoaded：js/main.js 載入資料之後）。網址與換頁在 js/ui/nav.js。

import { _aiImportParsed, drawImportPreview, loadAIImport } from './pages/ai-import.js';
import { buildAnalysisPrompt, initAnalysis } from './pages/ai.js';
import { _annualFacts, drawAnnual, loadAnnual } from './pages/annual.js';
import { _overview, initDashboard, loadDashboard, redrawDashboard } from './pages/dashboard.js';
import { loadDividends } from './pages/dividends.js';
import { initExpenseDefaults } from './pages/expense-form.js';
import { initExpenses, loadExpenses } from './pages/expenses.js';
import { _stocks, drawHoldings, initHoldings, loadHoldings } from './pages/holdings.js';
import { _mngData, drawManaged, initManaged, loadManagedAccounts } from './pages/managed.js';
import { initPerf, loadPerformance, loadXirr } from './pages/performance.js';
import { initPortfolio, loadPortfolioAnalysis } from './pages/portfolio.js';
import { _profile, loadProfile, renderProfileSummary } from './pages/profile.js';
import { initRealized, loadRealized } from './pages/realized.js';
import { initDisplay, loadSettings } from './pages/settings.js';
import { loadTransactions } from './pages/transactions.js';
import { renderAISites } from './ui/ai-links.js';

import { applyIcons, refreshUSDTWDRate } from './ui/core.js';
import { loadDataCheckBadge } from './ui/datacheck.js';
import { initCalcInputs } from './ui/forms.js';
import { initListTables, initSegmented, initTapTips } from './ui.js';
import { currentTab, initNav, navigate, reloadPage } from './ui/nav.js';
import { loadStockNames } from './ui/stocks.js';

/** Set once the page has started loading its data (before that there is nothing to redraw). */
let appStarted = false;

/** The eye was pressed (js/boot.js): redraw so every formatted number picks up the mode. */
document.addEventListener('privacychange', () => onPrivacyChange());
function onPrivacyChange() {
  if (!appStarted) return;
  const tab = currentTab();
  // From what is already loaded: working it out again takes a while, and would drop what is half typed
  if (tab === 'annual' && _annualFacts) drawAnnual();
  else if (tab === 'llm' && _profile) renderProfileSummary();
  else if (tab === 'import' && _aiImportParsed) drawImportPreview();
  else if (tab === 'managed' && _mngData) drawManaged();
  else if (tab === 'dashboard' && _overview) redrawDashboard();
  else if (tab === 'stocks' && _stocks.total && document.querySelector('#subtab-holdings.active')) drawHoldings();
  else reloadPage();
}

/** What each 股票 sub-tab loads when it is shown (only the visible one loads). */
const STOCKS_SUBTAB_LOADERS = {
  holdings: [loadHoldings],
  performance: [loadXirr, loadPerformance, loadDataCheckBadge],
  realized: [loadRealized],
  portfolio: [loadPortfolioAnalysis],
  transactions: [loadTransactions],
  dividends: [loadDividends],
};

/** Loads the page's data; resolves once it is drawn (總覽, 收支, 股票; the others don't say). */
function loadPageData(tab) {
  switch (tab) {
    case 'dashboard': return loadDashboard();
    case 'stocks': {
      const sub = document.querySelector('#tab-stocks .sub-tab-btn.active')?.dataset.subtab || 'holdings';
      return Promise.allSettled((STOCKS_SUBTAB_LOADERS[sub] || []).map(load => load()));
    }
    case 'expenses': return loadExpenses();
    case 'managed': return loadManagedAccounts();
    case 'llm': buildAnalysisPrompt(); return loadProfile();
    case 'import': return loadAIImport();
    case 'annual': return loadAnnual();
    case 'settings': return loadSettings();
  }
}

// ============================================================
// Initialization
// ============================================================

document.addEventListener('DOMContentLoaded', () => {
  appStarted = true;
  initDisplay();
  applyIcons();
  initTapTips();
  initCalcInputs();
  initNav(loadPageData);
  initPerf();
  initSegmented();
  initExpenseDefaults();
  initExpenses();
  renderAISites();
  initAnalysis();

  // Draw the page the address names (once the cached stock names are in, so it draws with them)
  loadStockNames().finally(navigate);

  initDashboard();
  initHoldings();
  initManaged();
  initRealized();
  initPortfolio();
  initListTables();

  // Refresh USD/TWD in the background (best-effort, won't block the first paint). Redraw the
  // dashboard only when the rate moved enough to show (≥ 0.1%), not on every start.
  refreshUSDTWDRate().then(r => {
    const moved = r && r.previous > 0 && Math.abs(r.usd_twd_rate / r.previous - 1) >= 0.001;
    if (moved && document.querySelector('#tab-dashboard.active')) loadDashboard();
  });
});
