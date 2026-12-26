import test from 'node:test';
import assert from 'node:assert/strict';

import * as db from '../js/server/db.js';
import { syncPriceHistory } from '../js/server/twr.js';

const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** Cached at 100 a day for 30 days up to `last` days ago, then synced against a Yahoo closing at `price`. */
async function resync(t, price) {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  db._reset({
    settings: [{ key: 'yahoo_proxy', value: 'https://proxy.test' }],
    price_history: Array.from({ length: 30 }, (_, i) => ({ symbol: '0050.TW', date: iso(i - 32), close: 100, adj_close: 100 })),
    price_history_sync: [{ symbol: '0050.TW', from_date: iso(-32), synced_at: new Date(Date.now() - 864e5).toISOString() }],
  });
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    const from = Number(new URL(url).searchParams.get('period1') || /period1=(\d+)/.exec(decodeURIComponent(url))[1]);
    const ts = [];
    for (let s = from; s * 1000 < Date.now(); s += 86400) ts.push(s);
    return new Response(JSON.stringify({ chart: { result: [{ meta: { gmtoffset: 0 }, timestamp: ts, indicators: { quote: [{ close: ts.map(() => price) }] } }] } }));
  };
  const closes = (await syncPriceHistory({ '0050.TW': iso(-32) }))['0050.TW'];
  return { calls, closes: new Set(closes.map((c) => c.close)) };
}

test('syncPriceHistory: closes cached before a split are fetched again, all of them', async (t) => {
  assert.deepEqual(await resync(t, 25), { calls: 2, closes: new Set([25]) });
});

test('syncPriceHistory: without a split only the last days are fetched', async (t) => {
  assert.deepEqual(await resync(t, 100), { calls: 1, closes: new Set([100]) });
});
