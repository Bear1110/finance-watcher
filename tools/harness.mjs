// tools/shots.mjs 和 tools/flows.mjs 共用：本機開網站（帶 ETag）、啟動瀏覽器、開一個塞好假資料的分頁。
// 需要 playwright-core：PLAYWRIGHT=<playwright-core 的 index.js 路徑>，BROWSER=<chrome 執行檔>（不設就用 Playwright 自己的）
// 不連外：除了圖表套件的 CDN，所有對外請求（報價代理、Google）都擋掉，畫面是離線狀態（報價用本機快取或成本估）。

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { buildFixture } from './fixture.mjs';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/json', '.json': 'application/json' };

/** Serves `root` on a free port; returns { base, close }. */
export function serve(root) {
  const server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    try {
      const body = await readFile(join(resolve(root), p));
      res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream', ETag: '"fixture"' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  }).listen(0);
  return { base: `http://localhost:${server.address().port}/`, close: () => server.close() };
}

export async function launch() {
  const pw = await import(process.env.PLAYWRIGHT || 'playwright-core');
  const chromium = pw.chromium ?? pw.default.chromium; // CommonJS 套件從 ESM 載入時在 default 底下
  return chromium.launch(process.env.BROWSER ? { executablePath: process.env.BROWSER } : {});
}

/**
 * A browser context whose first page load gets the fake data (later reloads keep whatever the page
 * saved). `data` defaults to buildFixture(); pass { db: {}, cache: {} } for a brand-new user.
 */
export async function seededContext(browser, base, { width = 390, height = 844, touch = true, data = buildFixture() } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch && width < 600, hasTouch: touch, locale: 'zh-TW', serviceWorkers: 'block' });
  await ctx.route((url) => !url.href.startsWith(base) && !url.hostname.endsWith('jsdelivr.net'), (route) => route.abort());
  await ctx.addInitScript((f) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.clear();
    if (f.db) localStorage.setItem('fw.db.v1', JSON.stringify(f.db));
    if (f.cache) localStorage.setItem('fw.cache.v1', JSON.stringify(f.cache));
    localStorage.setItem('tourSeen', '1');
    sessionStorage.setItem('seeded', '1');
  }, data);
  return ctx;
}
