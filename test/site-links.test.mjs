// 同一件事寫在兩個地方的（網址、頁面清單、外部服務），兩邊要對得上。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_YAHOO_PROXY } from '../js/config.js';
import '../js/server/aiimport.js'; // registers /api/ai-import/kinds
import { handle } from '../js/server/router.js';
import { PAGE_SCRIPTS } from './sources.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const html = read('index.html');
const nav = read('js/ui/nav.js');

test('每個畫面都有網址：index.html 的分頁和 js/ui/nav.js 的 ROUTES 一一對應', () => {
  const routes = [...nav.match(/const ROUTES = \{([\s\S]*?)\n\};/)[1].matchAll(/tab: '(\w+)'(?:, sub: '(\w+)')?/g)];
  const ids = (re) => [...html.matchAll(re)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(routes.map((r) => r[1]))].sort(), ids(/id="tab-(\w+)" class="tab-content/g));
  assert.deepEqual(routes.map((r) => r[2]).filter(Boolean).sort(), ids(/id="subtab-(\w+)" class="subtab-content/g));
});

test('換頁只走 js/ui/nav.js 的 go／goToTab（改網址，上一頁才回得去），不直接切分頁或改 hash', () => {
  for (const [file, src] of PAGE_SCRIPTS) {
    if (file === 'js/ui/nav.js') continue;
    const m = src.match(/location\.hash\s*=(?!=)|['"`][^'"`\n]*\.(?:sub)?tab-content\b/);
    assert.ok(!m, `${file}: ${m?.[0]}：用 js/ui/nav.js 的 go／goToTab`);
  }
});

test('網站網址：index.html 的 canonical、og:url、og:image 一樣，行情代理也放行', () => {
  const site = html.match(/rel="canonical" href="([^"]+)"/)[1];
  assert.equal(html.match(/property="og:url" content="([^"]+)"/)[1], site);
  assert.ok(html.match(/property="og:image" content="([^"]+)"/)[1].startsWith(site));
  assert.ok(read('worker/yahoo-proxy.js').match(/const ALLOWED_ORIGINS = \[([\s\S]*?)\]/)[1].includes(`'${new URL(site).origin}'`), 'worker/yahoo-proxy.js 的 ALLOWED_ORIGINS');
});

test('CSP 的 connect-src 放行行情代理（js/config.js 的 DEFAULT_YAHOO_PROXY），不然請求會被瀏覽器擋掉', () => {
  assert.ok(html.match(/connect-src ([^;]*);/)[1].split(/\s+/).includes(new URL(DEFAULT_YAHOO_PROXY).origin));
});

test('用 TradingView 的圖表就要在「設定 › 關於」標示出處（授權要求）', () => {
  assert.match(html, /TradingView Lightweight Charts™，Copyright © \d{4} TradingView, Inc\./);
  assert.match(html, /href="https:\/\/www\.tradingview\.com\/"/);
});

test('AI 匯入的每一種都有預覽欄位、匯入後看哪一頁（js/pages/ai-import.js 的 IMPORT_COLUMNS、IMPORT_PAGES）', async () => {
  const page = read('js/pages/ai-import.js');
  const kinds = (await handle('/api/ai-import/kinds')).map((k) => k.id).sort();
  assert.ok(kinds.length > 1);
  assert.deepEqual([...page.match(/^const IMPORT_PAGES = \{(.*)\};/m)[1].matchAll(/(\w+):/g)].map((m) => m[1]).sort(), kinds);
  assert.deepEqual([...page.match(/^const IMPORT_COLUMNS = \{([\s\S]*?)^\};/m)[1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).sort(), kinds);
});
