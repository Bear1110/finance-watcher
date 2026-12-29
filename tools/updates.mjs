// 用真的瀏覽器檢查「打開用裝置上的版本、有新版換過去」（sw.js、js/update.js）。用建置後的網站，不連外：
//   node tools/updates.mjs        需要的環境變數同 tools/harness.mjs
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from './build.mjs';
import { launch, seededContext, serve } from './harness.mjs';

const site = await mkdtemp(join(tmpdir(), 'fw-updates-'));
const first = join(site, 'first'), live = join(site, 'live');
const id = await build(first);
const CACHE = `finance-watcher-${id}`; // sw.js
const NEXT = 'next0build'; // 下一版的版本：不能是檔案內容裡剛好有的字（例如圖示路徑裡的 v2），sw.js 靠它認版本
const browser = await launch();
let failed = 0;

/** 發布另一版：內容一樣，只有版本不同。 */
async function publish(version, { stale } = {}) {
  for (const f of (await readdir(first, { recursive: true })).filter((f) => /\.(html|js|css)$/.test(f) && !f.startsWith('vendor/') && f !== stale)) {
    await writeFile(join(live, f), (await readFile(join(first, f), 'utf8')).replaceAll(id, version));
  }
}

async function check(name, run) {
  await rm(live, { recursive: true, force: true });
  await cp(first, live, { recursive: true });
  const server = await serve(live);
  const ctx = await seededContext(browser, server.base, { serviceWorkers: 'allow' });
  const errors = [];
  let page;
  const t = {
    ctx, server, errors,
    open: async () => {
      await page?.close();
      page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(server.base);
      return page;
    },
    version: () => page.evaluate(() => document.documentElement.dataset.build),
    /** 等頁面變成某一版（重新整理途中問會失敗，再問就好） */
    becomes: async (v) => {
      for (let i = 0; i < 80; i++) {
        if (await t.version().catch(() => null) === v) return;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      throw new Error(`等不到版本 ${v}，還是 ${await t.version()}`);
    },
    banner: () => page.locator('#update-banner:not([hidden])').waitFor({ state: 'attached', timeout: 8000 }),
    /** 第一次打開，等 service worker 存好整個網站 */
    installed: async () => {
      await t.open();
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10_000 });
      return page;
    },
    foreground: () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
  };
  try {
    await run(t);
    if (errors.length) throw new Error(`JS 錯誤：${errors[0]}`);
    console.log(`✔ ${name}`);
  } catch (e) {
    failed++;
    console.log(`✖ ${name}\n    ${e.message}`);
  }
  await ctx.close();
  server.close();
}

const is = (a, b, what) => { if (a !== b) throw new Error(`${what}：${a}，應該是 ${b}`); };

await check('第二次打開不用等網路，離線也開得起來', async (t) => {
  await t.installed();
  await t.ctx.setOffline(true);
  const page = await t.open();
  await page.locator('.hero-value').first().waitFor({ timeout: 5000 });
  is(await t.version(), id, '版本');
});

await check('打開後沒碰畫面：新版在背景裝好就自己換上', async (t) => {
  await t.installed();
  await publish(NEXT);
  await t.open();
  is(await t.version(), id, '一打開先用存好的版本');
  await t.becomes(NEXT);
});

await check('正在填東西：只顯示提醒，內容還在；按「重新整理」才換', async (t) => {
  const page = await t.installed();
  await page.evaluate(() => fw.openExpenseModal());
  await page.locator('dialog[open] input[data-calc]').first().fill('123');
  await publish(NEXT);
  await t.foreground();
  await t.banner();
  is(await t.version(), id, '版本');
  is(await page.locator('dialog[open] input[data-calc]').first().inputValue(), '123', '填到一半的金額');
  await page.evaluate(() => document.querySelector('dialog[open]').close());
  await page.locator('#update-banner button').click();
  await t.becomes(NEXT);
});

await check('已經在用（點過畫面）：顯示提醒，下次回到前景才自己換', async (t) => {
  const page = await t.installed();
  await publish(NEXT);
  await t.foreground();
  await page.mouse.click(5, 400);
  await t.banner();
  is(await t.version(), id, '版本');
  await t.foreground();
  await t.becomes(NEXT);
});

await check('別的分頁換了新版：這一頁也跟著換', async (t) => {
  const other = await t.installed();
  const page = await t.ctx.newPage();
  await page.goto(t.server.base);
  await publish(NEXT);
  await page.evaluate(() => fw.reloadApp()).catch(() => {}); // the reload cuts the call off
  await t.becomes(NEXT);
  await other.close();
});

for (const stale of ['index.html', 'js/main.js']) await check(`${stale} 還沒換成新版時不裝，換好了再裝`, async (t) => {
  await t.installed();
  await publish(NEXT, { stale });
  const page = await t.open();
  // 等到試裝過而且放棄了
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const worker = reg.installing ?? await new Promise((ok) => reg.addEventListener('updatefound', () => ok(reg.installing), { once: true }));
    while (worker.state !== 'redundant') await new Promise((ok) => setTimeout(ok, 50));
  });
  is(await t.version(), id, '版本');
  is(await page.evaluate(async () => (await caches.keys()).join()), CACHE, '存在裝置上的版本');
  await publish(NEXT);
  await t.foreground();
  await t.becomes(NEXT);
});

await check('存好的檔案被清掉：從網路打開，順便存回來', async (t) => {
  const page = await t.installed();
  await page.evaluate(async () => { for (const k of await caches.keys()) await caches.delete(k); });
  await (await t.open()).waitForFunction(async (k) => !!(await caches.match('./', { cacheName: k })), CACHE);
  await t.ctx.setOffline(true);
  await t.open();
  is(await t.version(), id, '版本');
});

await check('主程式壞掉：按「重新整理」會丟掉存好的檔案，從網路拿', async (t) => {
  const page = await t.installed();
  await page.evaluate(async (k) => {
    const c = await caches.open(k);
    const main = (await c.keys()).find((r) => r.url.includes('/main.js'));
    await c.put(main, new Response('nope(', { headers: { 'content-type': 'text/javascript' } }));
  }, CACHE);
  const broken = await t.open();
  await broken.locator('.load-failure button').click();
  await broken.waitForFunction(() => window.fw, null, { timeout: 10_000 });
  t.errors.length = 0; // 上面故意弄壞的
});

await browser.close();
await rm(site, { recursive: true, force: true });
console.log(failed ? `${failed} 項失敗` : '全部通過');
process.exit(failed ? 1 : 0);
