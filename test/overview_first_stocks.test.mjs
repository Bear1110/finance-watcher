// 總覽的淨資產：有持股、還沒記過快照時，先給股票市值（畫面註明還沒加現金）；記過快照後照原本的公式。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installStorage, memoryStorage } from './helpers/fake-site.mjs';

installStorage(memoryStorage());
const db = await import('../js/db.js');
const { buildOverview } = await import('../js/server/overview.js');
const { replaySymbol } = await import('../js/server/ledger.js');
const { invalidateCache } = await import('../js/server/market.js');

const chart = (price) => ({ chart: { result: [{ meta: { regularMarketPrice: price, chartPreviousClose: price, currency: 'TWD', instrumentType: 'EQUITY' } }] } });

test('stocks but no snapshot: net_worth stays empty, stocks_only is their value; a snapshot brings back the formula', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => new Response(JSON.stringify(chart(2141)));
  invalidateCache();
  db._reset({});
  let { overview } = await buildOverview();
  assert.equal(overview.stocks_only, null, 'nothing held: nothing to show');

  db.insert('stock_transactions', { symbol: '2330.TW', market: 'TW', action: 'BUY', shares: 100, price: 1000, fee: 0, tax: 0, currency: 'TWD', date: '2026-06-01', realized_pl: 0, is_transfer: 1 });
  replaySymbol('2330.TW');
  ({ overview } = await buildOverview());
  assert.equal(overview.net_worth, null);
  assert.equal(overview.stocks_only, 214100);

  db.insert('asset_snapshots', { date: db.today(), cash_twd: 50000, cash_usd: 0, stock_value_twd: 214100, total_asset: 264100, created_at: db.nowSQL() });
  ({ overview } = await buildOverview());
  assert.equal(overview.net_worth, 264100);
  assert.equal(overview.stocks_only, null);
});
