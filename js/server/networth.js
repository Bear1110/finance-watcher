// Net worth: the one formula, the snapshots it is read from, the cash carried forward from the latest one
// and the daily series. Saving snapshots is in assets.js (that needs 績效, which needs this).

import * as db from '../db.js';
import { cmp, tradeCash } from './util.js';
import { includeOtherAssets } from './other_assets.js';

/** A snapshot as the API returns it. */
export const assetJSON = (s) => ({
  id: s.id, date: s.date, cash_twd: s.cash_twd, cash_usd: s.cash_usd,
  stock_tw_value: s.stock_tw_value, stock_us_value: s.stock_us_value, stock_value_twd: s.stock_value_twd,
  usd_twd_rate: s.usd_twd_rate, total_asset: s.total_asset, other_assets: s.other_assets || 0,
  // total_asset is cash + stocks; 其他資產 join net worth when the setting says so
  net_worth: s.total_asset + (includeOtherAssets() ? s.other_assets || 0 : 0), note: s.note, created_at: s.created_at,
});

/** Snapshots, newest first. */
export function listSnapshots() {
  return db.all('asset_snapshots')
    .sort((a, b) => cmp(b.date, a.date) || cmp(b.created_at, a.created_at))
    .map(assetJSON);
}

/** Is a dated record newer than the snapshot? Same-day ties go by entry time. */
export const afterSnapshot = (r, snap) => r.date > snap.date
  || (r.date === snap.date && !!r.created_at && !!snap.created_at && r.created_at > snap.created_at);

/** Net worth in TWD: the one formula every page uses. */
export const netWorthOf = ({ cashTWD, cashUSD, rate, stocks, other = 0 }) => cashTWD + cashUSD * rate + stocks + other;

/**
 * Daily net worth aligned to the performance series' dates: rebuilt stock values, with cash and
 * 其他資產 (when counted) from the snapshot on or before each day (null before the first snapshot).
 * snaps: chronological.
 */
export function netWorthSeries({ dates, value, fx }, snaps, includeOther = true) {
  let j = -1;
  return dates.map((d, i) => {
    while (j + 1 < snaps.length && snaps[j + 1].date <= d) j++;
    if (j < 0) return null;
    const s = snaps[j];
    return Math.round(netWorthOf({ cashTWD: s.cash_twd || 0, cashUSD: s.cash_usd || 0, rate: fx[i],
      stocks: value.TW[i] + value.US[i], other: includeOther ? s.other_assets || 0 : 0 }));
  });
}

/**
 * The latest snapshot's cash carried forward by what the app records since: own trades
 * (imported positions moved no cash; managed accounts have their own cash) and dividends
 * (net of withholding). So buying stock after a snapshot moves money instead of adding it.
 * Returns null without snapshots; amounts in native currency.
 */
export function carriedCash(snap = listSnapshots()[0]) {
  if (!snap) return null;
  const out = { date: snap.date, twd: snap.cash_twd || 0, usd: snap.cash_usd || 0, trades: 0, dividends: 0, moved_twd: 0, moved_usd: 0 };
  const add = (currency, n) => { out[currency === 'USD' ? 'moved_usd' : 'moved_twd'] += n; };
  for (const t of db.where('stock_transactions', (t) => t.account_id == null && !t.is_transfer && afterSnapshot(t, snap))) {
    add(t.currency, tradeCash(t));
    out.trades++;
  }
  for (const d of db.where('dividends', (d) => afterSnapshot(d, snap))) {
    add(d.currency, d.amount || 0);
    out.dividends++;
  }
  out.twd += out.moved_twd;
  out.usd += out.moved_usd;
  return out;
}
