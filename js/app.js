// 網址與換頁、啟動（DOMContentLoaded：js/main.js 載入資料之後）。

import { _aiImportParsed, drawImportPreview, loadAIImport } from './pages/ai-import.js';
import { buildAnalysisPrompt, initAnalysis } from './pages/ai.js';
import { _annualFacts, drawAnnual, loadAnnual } from './pages/annual.js';
import { _overview, initDashboard, loadDashboard, redrawDashboard } from './pages/dashboard.js';
import { loadDividends } from './pages/dividends.js';
import { initExpenseDefaults } from './pages/expense-form.js';
import { loadExpenses } from './pages/expenses.js';
import { _stocks, drawHoldings, initHoldings, loadHoldings } from './pages/holdings.js';
import { _mngData, drawManaged, initManaged, loadManagedAccounts } from './pages/managed.js';
import { initPerf, loadPerformance, loadXirr } from './pages/performance.js';
import { initPortfolio, loadPortfolioAnalysis } from './pages/portfolio.js';
import { _profile, loadProfile, renderProfileSummary } from './pages/profile.js';
import { initRealized, loadRealized } from './pages/realized.js';
import { initDisplay, loadSettings } from './pages/settings.js';
import { loadTransactions } from './pages/transactions.js';
import { onAction } from './ui/actions.js';
import { renderAISites } from './ui/ai-links.js';

import { applyIcons, refreshUSDTWDRate, todayStr } from './ui/core.js';
import { loadDataCheckBadge } from './ui/datacheck.js';
import { initCalcInputs } from './ui/forms.js';
import { initListTables, initSegmented, initTapTips } from './ui.js';
import { loadStockNames } from './ui/stocks.js';

// ============================================================
// Tab Navigation
// ============================================================

// Every page has its own #address (ROUTES), so the browser's back button returns to the previous page
// and a page can be bookmarked or reloaded where it was. 股票's sub-tabs are pages of their own
// (#holdings, #transactions …): the nav highlights 股票 for them. Pages without a nav button (#managed,
// #ai, #import, #annual: `parent`) keep the nav tab they were opened from highlighted (opened straight from an address:
// their parent) and their ‹ back link returns there.
const ROUTES = {
  overview: { tab: 'dashboard' },
  holdings: { tab: 'stocks', sub: 'holdings' },
  performance: { tab: 'stocks', sub: 'performance' },
  realized: { tab: 'stocks', sub: 'realized' },
  portfolio: { tab: 'stocks', sub: 'portfolio' },
  transactions: { tab: 'stocks', sub: 'transactions' },
  dividends: { tab: 'stocks', sub: 'dividends' },
  expenses: { tab: 'expenses' },
  settings: { tab: 'settings' },
  managed: { tab: 'managed', parent: 'settings' },
  ai: { tab: 'llm', parent: 'settings' },
  import: { tab: 'import', parent: 'settings' },
  annual: { tab: 'annual', parent: 'settings' },
};
export const routeName = () => (ROUTES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');
/** The route of a page (股票: the sub-tab it was last on) */
const routeOf = (tab, sub = tab === 'stocks' && document.querySelector('#tab-stocks .sub-tab-btn.active')?.dataset.subtab) =>
  Object.keys(ROUTES).find(r => ROUTES[r].tab === tab && (!ROUTES[r].sub || ROUTES[r].sub === sub)) || 'overview';
const activeNav = () => document.querySelector('.tab-btn.active');

// Where each page was scrolled to: back / the nav buttons return there (filters stay too, they're kept
// in memory); going somewhere on purpose (goToTab: a card, a link) starts at the top.
const _tabScroll = new Map();
let _shown = ''; // route on screen
let _routeTop = false; // set by go(): the next page starts at the top
let _routeDone = null; // go()'s promise: resolved once the page it asked for has loaded
history.scrollRestoration = 'manual'; // navigate() puts each page where it was; the browser restoring first would be saved as the page left

/** Draws the page the address names (on hashchange: back / forward, go(), a typed address). */
function navigate() {
  const name = routeName();
  const { tab, sub, parent } = ROUTES[name];
  const top = _routeTop;
  const done = _routeDone;
  _routeTop = false;
  _routeDone = null;
  if (_shown) _tabScroll.set(_shown, window.scrollY);
  const same = _shown === name;
  const first = !_shown;
  _shown = name;
  if (parent) {
    if (first) document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === parent)); // opened from an address
    const label = activeNav().querySelector('.tab-label').textContent;
    document.querySelectorAll(`#tab-${tab} > .back-link`).forEach(b => { b.textContent = `‹ ${label}`; });
  } else {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  }
  if (sub) {
    document.querySelectorAll('#tab-stocks .sub-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.subtab === sub));
    document.querySelectorAll('#tab-stocks .subtab-content').forEach(c => c.classList.toggle('active', c.id === 'subtab-' + sub));
  }
  document.querySelectorAll('.tab-content').forEach(tc => tc.classList.toggle('active', tc.id === 'tab-' + tab));
  // the page's last render is still there, so its height is right before it reloads; the same page again → top
  // instant: a smooth scroll would read as the user scrolling down (tabbar.js folds the bar)
  const y = top || same ? 0 : _tabScroll.get(name) || 0;
  window.scrollTo({ top: y, behavior: 'instant' });
  const at = window.scrollY; // less than y while the page is still short (a list that loads again)
  const loaded = new Promise(resolve => resolve(onTabActivated(tab))).then(() => { // a throw still settles go()
    // still on this page and not scrolled meanwhile
    if (_shown === name && at !== y && window.scrollY === at) window.scrollTo({ top: y, behavior: 'instant' });
  });
  loaded.finally(() => done?.());
  return loaded;
}
// Registered before main.js's initTabbar() (main.js runs after the modules it imports): the bar unfolds after the page has scrolled
window.addEventListener('hashchange', () => navigate());

/** Go to a route (a new history entry); resolves once that page has loaded. The page it is on → drawn again from the top. */
export function go(name, { top = false } = {}) {
  _routeTop = top;
  _routeDone?.(); // an earlier go() whose page never came (this one replaces it): don't leave it waiting
  _routeDone = null;
  if (routeName() === name && (location.hash || name === 'overview')) return navigate();
  return new Promise(resolve => { _routeDone = resolve; location.hash = name; });
}

/** Show a page (and optionally a 股票 sub-tab), from the top; also for pages without a nav button */
export function goToTab(tab, subtab) { return go(routeOf(tab, subtab), { top: true }); }
function goBack() { return go(routeOf(activeNav().dataset.tab)); }

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => go(routeOf(btn.dataset.tab))));
  document.querySelectorAll('#tab-stocks .sub-tab-btn').forEach(btn => btn.addEventListener('click', () => go(btn.dataset.subtab)));
}

/** Set once the page has started loading its data (before that there is nothing to redraw). */
let appStarted = false;

/** The eye was pressed (js/boot.js): redraw so every formatted number picks up the mode. */
document.addEventListener('privacychange', () => onPrivacyChange());
function onPrivacyChange() {
  if (!appStarted) return;
  const tab = document.body.dataset.tab || 'dashboard';
  // From what is already loaded: working it out again takes a while, and would drop what is half typed
  if (tab === 'annual' && _annualFacts) drawAnnual();
  else if (tab === 'llm' && _profile) renderProfileSummary();
  else if (tab === 'import' && _aiImportParsed) drawImportPreview();
  else if (tab === 'managed' && _mngData) drawManaged();
  else if (tab === 'dashboard' && _overview) redrawDashboard();
  else if (tab === 'stocks' && _stocks.total && document.querySelector('#subtab-holdings.active')) drawHoldings();
  else onTabActivated(tab);
}

/** Phone left open overnight: when the page comes back, the pages about today and this month move to the new day. */
document.addEventListener('visibilitychange', () => {
  const tab = document.body.dataset.tab;
  if (!document.hidden && appStarted && todayStr() !== _loadedDay && ['dashboard', 'expenses'].includes(tab)) onTabActivated(tab);
});
let _loadedDay = ''; // the day the page on screen was loaded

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
export function onTabActivated(tab) {
  _loadedDay = todayStr();
  document.body.dataset.tab = tab; // CSS shows tab-specific controls (e.g. the 收支 + button)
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
  initTabs();
  initPerf();
  initSegmented();
  initExpenseDefaults();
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

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'go-tab': (el) => goToTab(el.dataset.go, el.dataset.sub),
  'go-route': (el) => go(el.dataset.route, { top: true }),
  'go-back': () => goBack(),
});
