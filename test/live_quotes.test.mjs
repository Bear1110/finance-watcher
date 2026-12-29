// 美股即時價：Yahoo 沒有夜盤，美股價格改用 Worker 的 /live（Tiingo 24x5）；/live 不能用時照舊用 Yahoo。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.window = { localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) } };
const { fetchQuotes, invalidateCache, lastQuotes, usSession } = await import('../js/server/market.js');
const db = await import('../js/db.js');
const device = await import('../js/server/device.js');

const yahoo = (price, prev) => ({ chart: { result: [{ meta: { regularMarketPrice: price, chartPreviousClose: prev, currency: 'USD', shortName: 'X', exchangeName: 'NMS', instrumentType: 'EQUITY' } }] } });

function mockFetch(t, live) {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const asked = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    asked.push(u.pathname + u.search);
    if (u.pathname === '/live') return live ? new Response(JSON.stringify(live)) : new Response('not configured', { status: 404 });
    return new Response(JSON.stringify(u.pathname.includes('2330') ? yahoo(1000, 990) : yahoo(337.76, 328.73)));
  };
  return asked;
}

test('US quotes take the live price (overnight) and its session; Taiwan ones stay Yahoo', async (t) => {
  invalidateCache();
  const asked = mockFetch(t, [{ ticker: 'AAPL', tngoLast: 336.195, prevClose: 337.76, timestamp: '2026-12-21T00:34:53.406-05:00' }]);
  const q = await fetchQuotes(['AAPL', '2330.TW']);
  assert.equal(q.AAPL.price, 336.195);
  assert.equal(q.AAPL.session, 'overnight');
  assert.equal(q.AAPL.change_percent.toFixed(3), ((336.195 - 337.76) / 337.76 * 100).toFixed(3));
  assert.equal(q.AAPL.exchange, 'NASDAQ'); // the rest stays Yahoo's
  assert.equal(q['2330.TW'].price, 1000);
  assert.equal(q['2330.TW'].session, undefined);
  assert.ok(asked.includes('/live?tickers=AAPL')); // only US symbols go to /live
  await fetchQuotes(['AAPL']);
  assert.equal(asked.filter((a) => a.startsWith('/live')).length, 1); // cached with the quote
});

test('without /live (worker has no token) US quotes keep Yahoo\'s price', async (t) => {
  invalidateCache();
  mockFetch(t, null);
  const q = await fetchQuotes(['AAPL']);
  assert.equal(q.AAPL.price, 337.76);
  assert.equal(q.AAPL.session, undefined);
});

test('usSession: New York time, DST included', () => {
  const at = (iso) => usSession(Date.parse(iso));
  assert.equal(at('2026-12-21T05:34:00Z'), 'overnight'); // 00:34 EST
  assert.equal(at('2026-12-21T09:00:00Z'), 'pre'); // 04:00
  assert.equal(at('2026-12-21T14:30:00Z'), 'regular'); // 09:30
  assert.equal(at('2026-12-21T21:00:00Z'), 'regular'); // 16:00 closing print
  assert.equal(at('2026-12-21T21:01:00Z'), 'post');
  assert.equal(at('2026-12-22T01:00:00Z'), 'overnight'); // 20:00
  assert.equal(at('2026-07-01T13:30:00Z'), 'regular'); // 09:30 EDT
});

test('lastQuotes: the prices seen before the page was closed, only while new ones have to be asked for', async (t) => {
  invalidateCache();
  mem.clear();
  mockFetch(t, null);
  assert.equal(lastQuotes(['AAPL']), null); // never seen
  await fetchQuotes(['AAPL', '2330.TW']);
  assert.equal(lastQuotes(['AAPL']), null); // still fresh
  invalidateCache(); // opened again later
  assert.equal(lastQuotes(['AAPL', '2330.TW'])['2330.TW'].price, 1000);
  assert.deepEqual(Object.keys(lastQuotes(['AAPL', 'VOO'])), ['AAPL']); // one never seen doesn't hold back the rest
  db.clearLocal();
  assert.equal(lastQuotes(['AAPL']), null); // wiped with the rest
});

test('the last quote seen: used when a new one fails, not kept once the data is wiped or after a month', async (t) => {
  invalidateCache();
  mem.clear();
  mockFetch(t, null);
  await fetchQuotes(['2330.TW']);
  const { fallbackPrice } = await import('../js/server/stocks.js');
  assert.deepEqual(fallbackPrice({ symbol: '2330.TW', avg_cost: 500 }), { price: 1000, basis: 'quote', date: db.today() });
  invalidateCache();
  const asking = fetchQuotes(['AAPL']);
  db.clearLocal();
  await asking;
  assert.deepEqual(device.savedQuotes(), {});
  device.saveQuotes({ OLD: { price: 1, fetched_at: '2020-01-01T00:00:00.000Z' } });
  assert.deepEqual(device.savedQuotes(), {});
});
