// 資料檢查：總覽、績效、設定共用。

import { api, esc } from './core.js';

/** /api/data-check (price history, Yahoo dividends: slow), shared until data changes (invalidateDataCheck). */
let _dataCheckPromise = null;
export function getDataCheck() {
  _dataCheckPromise ||= api('/api/data-check').catch(err => { _dataCheckPromise = null; throw err; });
  return _dataCheckPromise;
}
export let _dashChecks = []; // its warnings as 總覽's alerts (dashboard.js), kept while the page is drawn again
export const setDashChecks = (list) => { _dashChecks = list; };
export function invalidateDataCheck() { _dataCheckPromise = null; _dashChecks = []; }
export const dataCheckWarnings = (d) => (d.checks || []).filter(c => c.level === 'warn');

/** A data check's affected records, collapsed. withDetail: put the explanation inside (the dashboard has no room for it). */
export function checkItemsHtml(c, withDetail = false) {
  if (!c.items || !c.items.length) return '';
  return `<details class="check-items"><summary>看明細（${c.items.length}）</summary>
    ${withDetail && c.detail ? `<p>${esc(c.detail)}</p>` : ''}<ul>${c.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>`;
}

/** Warning count next to the performance note, linking to the settings page */
export async function loadDataCheckBadge() {
  const badge = document.getElementById('perf-check-badge');
  if (!badge) return;
  let d;
  try {
    d = await getDataCheck();
  } catch (_) { return; }
  const warns = dataCheckWarnings(d).length;
  badge.innerHTML = warns ? ` · <a href="#settings" data-action="go-tab" data-go="settings">⚠ 資料檢查 ${warns} 項提醒</a>` : '';
}

export const CHECK_ICONS = { warn: '⚠', info: 'ℹ', ok: '✓' };
/** [button text, the data-action it runs]: a page's own action, or the page to go to. */
const CHECK_ACTIONS = {
  assets: ['新增快照', 'data-action="new-snapshot"'],
  start_date: ['設定起算日', 'data-action="edit-perf-start"'],
  transactions: ['到交易', 'data-action="go-tab" data-go="stocks" data-sub="transactions"'],
  dividends: ['到股利', 'data-action="go-tab" data-go="stocks" data-sub="dividends"'],
  portfolio: ['看分析', 'data-action="go-tab" data-go="stocks" data-sub="portfolio"'],
  expenses: ['去記帳', 'data-action="go-tab" data-go="expenses"'],
  recurring: ['去記', 'data-action="show-recurring"'],
  settings: ['去設定', 'data-action="go-tab" data-go="settings"'],
};
/** The button of a check or reminder ({ action }) that has somewhere to go. */
export function checkActionBtn({ action }) {
  const [label, attrs] = CHECK_ACTIONS[action] || [];
  return label ? `<button type="button" class="btn btn-outline btn-sm" ${attrs}>${label}</button>` : '';
}
