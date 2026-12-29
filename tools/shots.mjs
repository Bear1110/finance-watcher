// 用假資料（tools/fixture.mjs）開網站、四個寬度各拍一次主要頁面，同時檢查：
//   - 有沒有左右捲動（頁面比視窗寬），或有東西超出螢幕被切掉（body 是 overflow-x: clip，捲不到）
//   - 手機（觸控模擬，pointer: coarse）看得到的按鈕、連結、輸入框是否至少 44×44px
//   - 畫面上的 JS 錯誤
// 用法：node tools/shots.mjs <網站資料夾> <輸出資料夾> [前綴]
//   比對改版前後：git worktree add /tmp/fw-old <舊 commit>，兩個資料夾各跑一次，前綴用 before / after
// 環境變數與不連外的說明見 tools/harness.mjs。

import { mkdir } from 'node:fs/promises';
import { serve, launch, seededContext } from './harness.mjs';

const [ROOT, OUT, PREFIX = 'shot'] = process.argv.slice(2);
if (!ROOT || !OUT) { console.error('用法：node tools/shots.mjs <網站資料夾> <輸出資料夾> [前綴]'); process.exit(1); }
await mkdir(OUT, { recursive: true });
const server = await serve(ROOT);
const { base } = server;

const WIDTHS = [[360, 780, true], [390, 844, true], [768, 1024, true], [1440, 900, false]];
const PAGES = [
  ['dashboard', 'dashboard'], ['stocks', 'stocks', 'holdings'], ['realized', 'stocks', 'realized'],
  ['portfolio', 'stocks', 'portfolio'], ['transactions', 'stocks', 'transactions'],
  ['expenses', 'expenses'], ['settings', 'settings'], ['annual', 'annual'], ['ai', 'llm'], ['import', 'import'], ['managed', 'managed'],
];
const browser = await launch();
const report = [];

for (const [w, h, touch] of WIDTHS) {
  const ctx = await seededContext(browser, base, { width: w, height: h, touch });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.waitForTimeout(2500);
  for (const [name, tab, sub] of PAGES) {
    await page.evaluate(([t, s]) => { window.fw?.goToTab(t, s); window.scrollTo(0, 0); }, [tab, sub]);
    await page.waitForTimeout(1200);
    const check = await page.evaluate((coarse) => {
      // body has overflow-x: clip, so scrollWidth can't see a row that runs off the screen: look for elements
      // past the edge that no scrolling / clipping box of their own (a table that scrolls sideways) holds
      const clipped = (el) => {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(a).overflowX)) return true;
        }
        return false;
      };
      const offEdge = [...document.querySelectorAll('body *')].filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || (r.right <= window.innerWidth + 1 && r.left >= -1)) return false;
        const st = getComputedStyle(el);
        return st.visibility !== 'hidden' && st.position !== 'fixed' && !el.closest('[hidden], dialog:not([open]), [popover]') && !clipped(el);
      });
      const overflow = Math.max(document.documentElement.scrollWidth - window.innerWidth, offEdge.length ? 1 : 0);
      const offEdgeNames = offEdge.slice(0, 3).map((el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`);
      const small = [];
      if (coarse) {
        for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, [role=button], summary')) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || el.closest('[hidden], dialog:not([open])')) continue;
          const st = getComputedStyle(el);
          if (st.visibility === 'hidden' || st.display === 'none') continue;
          // 小勾選框包在 label 裡時量 label
          const target = el.matches('input[type=checkbox], input[type=radio]') && el.closest('label') ? el.closest('label').getBoundingClientRect() : r;
          if (target.width < 44 - 0.5 || target.height < 44 - 0.5) small.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}「${(el.innerText || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 12)}」${Math.round(target.width)}×${Math.round(target.height)}`);
        }
      }
      return { overflow, small, offEdgeNames };
    }, touch && w < 900);
    report.push({ width: w, page: name, overflow: check.overflow, offEdge: check.offEdgeNames, small: check.small.length, examples: check.small.slice(0, 5) });
    await page.screenshot({ path: `${OUT}/${PREFIX}-${w}-${name}.png`, fullPage: true });
  }
  // 記帳視窗
  await page.evaluate(() => { window.fw?.goToTab('expenses'); window.fw?.openExpenseModal(); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${PREFIX}-${w}-expense-modal.png` });
  if (errors.length) report.push({ width: w, errors });
  await ctx.close();
}
// 全新使用者（沒有任何資料）的總覽，手機寬度
{
  const ctx = await seededContext(browser, base, { width: 390, height: 844, data: {} });
  const page = await ctx.newPage();
  await page.goto(base);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${OUT}/${PREFIX}-390-new-user.png`, fullPage: true });
  await ctx.close();
}
await browser.close();
server.close();
for (const r of report) {
  if (r.errors) { console.log(`${r.width}px JS 錯誤：`, r.errors.join(' | ')); continue; }
  console.log(`${String(r.width).padStart(4)}px ${r.page.padEnd(12)} 左右捲動 ${r.overflow > 0 ? `⚠ ${r.offEdge.length ? `超出螢幕：${r.offEdge.join('、')}` : `多 ${r.overflow}px`}` : '✓'}  小於 44px：${r.small}${r.examples.length ? ' 例：' + r.examples.join('、') : ''}`);
}
