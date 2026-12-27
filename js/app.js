// 網址與換頁、啟動。最後載入：這時各頁的函式都已經在了。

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
const routeName = () => (ROUTES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');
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
// Registered before main.js's tabbar (module scripts run later): the bar unfolds after the page has scrolled
window.addEventListener('hashchange', () => navigate());

/** Go to a route (a new history entry); resolves once that page has loaded. The page it is on → drawn again from the top. */
function go(name, { top = false } = {}) {
  _routeTop = top;
  _routeDone?.(); // an earlier go() whose page never came (this one replaces it): don't leave it waiting
  _routeDone = null;
  if (routeName() === name && (location.hash || name === 'overview')) return navigate();
  return new Promise(resolve => { _routeDone = resolve; location.hash = name; });
}

/** Show a page (and optionally a 股票 sub-tab), from the top; also for pages without a nav button */
function goToTab(tab, subtab) { return go(routeOf(tab, subtab), { top: true }); }
function goBack() { return go(routeOf(activeNav().dataset.tab)); }

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => go(routeOf(btn.dataset.tab))));
  document.querySelectorAll('#tab-stocks .sub-tab-btn').forEach(btn => btn.addEventListener('click', () => go(btn.dataset.subtab)));
}

/** Set once the page has started loading its data (before that there is nothing to redraw). */
let appStarted = false;

/** Called by togglePrivacy() (index.html): redraw so every formatted number picks up the mode. */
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
function onTabActivated(tab) {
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

/**
 * js/main.js (the data layer) failed to load — e.g. a page opened while a deploy was
 * landing, with files from two versions. Say so with a reload button instead of loading forever.
 */
function showLoadFailure() {
  document.body.dataset.loadFailed = ''; // tour.js doesn't start over it
  const box = document.createElement('div');
  box.className = 'load-failure';
  box.setAttribute('role', 'alert');
  box.innerHTML = '<p>⚠️ 網站剛更新，有部分檔案沒有載入完成</p><button type="button" class="btn btn-primary" onclick="reloadClean()">重新整理</button>';
  document.body.appendChild(box);
}

/** Drops the copy sw.js keeps on this device, so the reload gets every file from the server. Not in js/update.js: that's part of what failed to load. */
async function reloadClean() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.unregister();
    for (const k of await caches.keys()) if (k.startsWith('finance-watcher-')) await caches.delete(k);
  } catch (e) { console.warn(e); }
  location.reload();
}

document.addEventListener('DOMContentLoaded', () => {
  // Module scripts run before DOMContentLoaded, so no LocalAPI here means main.js failed.
  if (!window.LocalAPI) return showLoadFailure();
  appStarted = true;
  initDisplay();
  applyIcons();
  initTapTips();
  initCalcInputs();
  applyPrivacyUI();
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
