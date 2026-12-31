// 網址與換頁。頁面要換頁或重畫都從這裡 import，不 import app.js（各頁怎麼載入由 app.js 用 initNav 交進來）。

import { onAction } from './actions.js';
import { todayStr } from './core.js';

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
export function navigate() {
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
  const loaded = new Promise(resolve => resolve(loadPage(tab))).then(() => { // a throw still settles go()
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

let _load = () => {};
let _loadedDay = ''; // the day the page on screen was loaded

function loadPage(tab) {
  _loadedDay = todayStr();
  document.body.dataset.tab = tab; // CSS shows tab-specific controls (e.g. the 收支 + button)
  return _load(tab);
}

/** The page on screen (some, e.g. 代管帳戶, have no nav button of their own). */
export const currentTab = () => document.body.dataset.tab || 'dashboard';

/**
 * Loads the page on screen again: after anything was saved, deleted or synced, whichever page it was done from.
 * The other pages load when they are next shown, so nothing else has to be told.
 */
export const reloadPage = () => loadPage(currentTab());

/** Phone left open overnight: when the page comes back, the pages about today and this month move to the new day. */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && _shown && todayStr() !== _loadedDay && ['dashboard', 'expenses'].includes(currentTab())) reloadPage();
});

/** Wires the nav buttons. load(tab) loads a page's data and draws it, resolving once it is drawn (app.js; the pages import this file). */
export function initNav(load) {
  _load = load;
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => go(routeOf(btn.dataset.tab))));
  document.querySelectorAll('#tab-stocks .sub-tab-btn').forEach(btn => btn.addEventListener('click', () => go(btn.dataset.subtab)));
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'go-tab': (el) => goToTab(el.dataset.go, el.dataset.sub),
  'go-route': (el) => go(el.dataset.route, { top: true }),
  'go-back': () => goBack(),
});
