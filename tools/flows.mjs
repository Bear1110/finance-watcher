// 用假資料在瀏覽器裡跑一遍容易出事的流程，每項印 ✓／✖，有失敗就以非 0 結束。
// 用法：node tools/flows.mjs [網站資料夾，預設目前目錄] [截圖資料夾，選填]
// 環境變數與不連外的說明見 tools/harness.mjs。

import { mkdir, readFile } from 'node:fs/promises';
import { serve, launch, seededContext } from './harness.mjs';
import { buildFixture } from './fixture.mjs';

const [ROOT = '.', OUT] = process.argv.slice(2);
if (OUT) await mkdir(OUT, { recursive: true });
const server = await serve(ROOT);
const browser = await launch();
let failed = 0;

/** Runs one flow in a fresh seeded page; `fn(page)` returns a list of [ok, description]. */
async function flow(name, fn, opts) {
  const ctx = await seededContext(browser, server.base, opts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(server.base);
    await page.waitForFunction(() => window.fw);
    await page.waitForTimeout(1500); // first load: quotes fail (offline) and the 總覽 settles
    const checks = await fn(page);
    if (errors.length) checks.push([false, `JS 錯誤：${errors.join(' | ')}`]);
    for (const [ok, what] of checks) {
      if (!ok) failed++;
      console.log(`${ok ? '✓' : '✖'} ${name}：${what}`);
    }
    if (OUT) await page.screenshot({ path: `${OUT}/flow-${name}.png`, fullPage: true });
  } catch (err) {
    failed++;
    console.log(`✖ ${name}：${err.message.split('\n').slice(0, process.env.FLOW_DEBUG ? 20 : 1).join('\n')}`);
  }
  await ctx.close();
}

const scrollY = (page) => page.evaluate(() => window.scrollY);
/** 範本的確認（#confirm，confirmOver）一跳出來就按確定；重新載入後也是 */
async function acceptConfirms(page) {
  const auto = () => setInterval(() => document.querySelector('#confirm[open] button[value=ok]')?.click(), 50);
  await page.addInitScript(auto);
  await page.evaluate(auto);
}

async function reloadApp(page) {
  await page.reload();
  await page.waitForFunction(() => window.fw);
  await page.waitForTimeout(1000);
}
const count = (page, path) => page.evaluate(async (p) => (await fw.handle(p, { method: 'GET' })).length, path);
/** Waits until there are n records, then a little longer (one too many would show up); returns how many. */
async function settledCount(page, path, n) {
  await page.waitForFunction(async ([p, want]) => (await fw.handle(p, { method: 'GET' })).length === want, [path, n], { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(300);
  return count(page, path);
}
/** Waits for a condition in the page; false when it never came (the check then says what's wrong). */
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 10000 }).then(() => true, () => false);
/** Waits until nothing pushes the page around any more (cards that come in late move what's below, and a tap lands on the wrong thing). */
const settled = (page) => page.evaluate(async () => {
  const end = Date.now() + 10000;
  for (let h = 0, since = Date.now(); Date.now() - since < 400 && Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    if (document.documentElement.scrollHeight !== h) { h = document.documentElement.scrollHeight; since = Date.now(); }
  }
});
const statusText = (page) => page.locator('#data-status').innerText();
const freshText = (page) => page.locator('.hero-fresh').innerText();

await flow('資料狀態不佔最上面', async (page) => {
  const t = await freshText(page);
  return [
    [await page.locator('#data-status').isHidden(), '沒出錯時最上面沒有狀態列'],
    [/報價|沒抓到/.test(t) && t.includes('匯率'), `淨資產卡片底部寫報價、匯率狀態（${t.replace(/\s+/g, ' ').slice(0, 50)}）`],
    [!t.includes('雲端') && !t.includes('登入'), '雲端狀態不重複（右上角有）'],
  ];
});

await flow('報價、字型很慢時，先用上次的報價', async (page) => {
  let slow = false;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.context().route((u) => u.hostname === 'fonts.googleapis.com', () => {}); // never answers
  await page.context().route((u) => u.href.includes('/v8/finance/chart/'), async (route) => {
    if (slow) await held;
    const price = slow ? 1200 : 1100;
    await route.fulfill({ json: { chart: { result: [{ meta: { regularMarketPrice: price, chartPreviousClose: 1000, currency: 'TWD', gmtoffset: 0 }, timestamp: [], indicators: { quote: [{ close: [] }] } }] } } }).catch(() => {});
  });
  await page.evaluate(() => fw.api('/api/stocks/refresh', { method: 'POST' }).then(fw.loadDashboard));
  const last = await page.locator('#dash-net-worth').innerText();
  slow = true;
  await page.reload({ waitUntil: 'commit' });
  const first = await page.waitForFunction(() => document.getElementById('dash-net-worth')?.textContent.includes('NT$') && document.getElementById('dash-net-worth').innerText, null, { timeout: 8000 }).then((h) => h.jsonValue(), () => '');
  const updating = await freshText(page);
  await page.click('.privacy-toggle');
  const hidden = await page.waitForFunction(() => document.getElementById('dash-net-worth').textContent.includes('****'), null, { timeout: 2000 }).then(() => true, () => false);
  await page.click('.privacy-toggle');
  await page.waitForTimeout(300);
  await page.evaluate(() => { fw.editLivingCost(); document.getElementById('dash-living').value = '50000'; });
  release();
  const fresh = await page.waitForFunction((t) => !document.getElementById('data-status-items').textContent.includes('更新中') && document.getElementById('dash-net-worth').innerText !== t, first, { timeout: 8000 }).then(() => true, () => false);
  return [
    [first === last, `不等報價就顯示上次的淨資產（${first}）`],
    [updating.includes('更新中'), '標明報價還在更新'],
    [hidden, '還在更新時按眼睛，金額馬上遮住'],
    [fresh, '新報價回來後自動換上'],
    [await page.locator('#dash-living').inputValue({ timeout: 1000 }).catch(() => '') === '50000', '打到一半的每月生活費還在'],
  ];
});

await flow('全新使用者', async (page) => {
  return [
    [!/NaN|undefined/.test(await page.locator('main, body').first().innerText()), '沒有 NaN／undefined'],
    [!(await page.locator('#dash-trend, #perf-dash, #dash-tx').filter({ visible: true }).count()), '總覽不顯示還沒有資料的卡片'],
  ];
}, { data: {} });

await flow('總覽：從近期交易賣出，數字跟著變', async (page) => {
  const newest = page.locator('#dash-tx-body tr').first();
  const before = await newest.innerText();
  await page.locator('#dash-tx-body tr', { hasText: '2330' }).first().click();
  await page.locator('#modal-stock .btn-sell:visible').waitFor(); // the position is in
  const held = await page.locator('#stock-modal-pos').innerText();
  await page.locator('#modal-stock .btn-sell').click();
  await page.fill('#trade-form [name=shares]', '1');
  await page.fill('#trade-form [name=price]', '123');
  await page.click('#trade-submit-btn');
  const changed = await until(page, () => document.querySelector('#dash-tx-body tr').innerText.includes('123'));
  const closed = await page.locator('#modal-trade').isHidden();
  await newest.click();
  await page.locator('#modal-stock .btn-sell:visible').waitFor();
  const again = await page.locator('#stock-modal-pos').innerText();
  return [
    [changed && await newest.innerText() !== before, '賣完還在總覽，近期交易已經有這一筆'],
    [closed && (await page.locator('.toast').allInnerTexts()).some((t) => t.includes('已實現損益')), '賣出視窗自己關掉，提示說已實現損益'],
    [held && again !== held, '再打開個股，股數已經是賣完的'],
    [await page.evaluate(() => document.body.dataset.tab) === 'dashboard', '沒有跳到別頁'],
  ];
}, { width: 1440, height: 900, touch: false });

await flow('總覽：今日和今年、近期交易、快照', async (page) => {
  const moves = await page.locator('#dash-moves').innerText();
  const order = await page.evaluate(() => document.querySelector('.hero-card').compareDocumentPosition(document.getElementById('dash-alerts')) & Node.DOCUMENT_POSITION_FOLLOWING);
  await page.evaluate(() => fw.setStockNames({ '2330.TW': '台積電' }));
  await page.locator('#dash-tx-body .sym-name').first().click(); // the name has a title of its own
  await page.waitForSelector('#modal-stock[open]');
  const tip = await page.locator('#tip-bubble').isVisible();
  await page.keyboard.press('Escape');
  await page.locator('#dash-tx').getByRole('button', { name: '看全部' }).click();
  const hash = await page.evaluate(() => location.hash);
  await page.evaluate(() => fw.goToTab('dashboard'));
  await settled(page);
  await page.locator('#snap-history > summary').click();
  const listed = await page.locator('#snapshot-history .snap-row').count();
  await page.locator('#snap-months .done').last().click();
  const editMode = await page.locator('#snapshot-form').evaluate((f) => [f.elements.mode.value, f.elements.cash_twd.value]);
  await page.keyboard.press('Escape');
  await page.locator('#snap-strip-btn').click();
  const before = await count(page, '/api/assets');
  const manualHidden = !(await page.locator('#snapshot-manual-fields').isVisible());
  await page.locator('#snapshot-form').evaluate((f) => f.requestSubmit());
  await page.waitForSelector('#modal-snapshot[open]', { state: 'detached' });
  await page.waitForFunction(() => /已記/.test(document.getElementById('snap-strip-hint').textContent));
  return [
    [/今日/.test(moves) && /今年/.test(moves), '淨資產下面直接看到今日和今年的變化'],
    [!!order, '提醒在淨資產下面'],
    [!tip, '點一筆近期交易只打開個股，不會多跳說明'],
    [hash === '#transactions', '近期交易：點一筆看個股，「看全部」到交易頁'],
    [listed > 0, `展開所有快照看得到清單（${listed} 筆）`],
    [editMode[0] === 'manual' && Number(editMode[1]) > 0, '點章打開那個月的快照，數字都帶入'],
    [manualHidden && (await count(page, '/api/assets')) === before + 1, '記這個月的快照只要填現金，記完顯示已記'],
  ];
});

await flow('重新讀取失敗', async (page) => {
  await page.evaluate(async () => {
    const real = fw.apiBackend.handle;
    fw.apiBackend.handle = (url, o) => (url.startsWith('/api/overview') ? Promise.reject(new Error('離線')) : real(url, o));
    await fw.loadDashboard();
    fw.apiBackend.handle = real;
  });
  const t = await statusText(page);
  return [
    [t.includes('重新讀取失敗'), '狀態列說明讀取失敗'],
    [/\d{1,2}:\d{2}/.test(t), '並寫出畫面上是幾點的資料'],
    [/\d/.test(await page.locator('#dash-net-worth').innerText()), '上一次的數字還在畫面上'],
  ];
});

await flow('更新報價', async (page) => {
  const btn = page.locator('#ds-refresh');
  await btn.click();
  const toast = page.locator('.toast').last();
  await toast.waitFor();
  const text = await toast.innerText();
  await page.waitForFunction(() => !document.getElementById('ds-refresh').disabled);
  return [
    [/已更新|更新失敗/.test(text), `有結果提示（${text.trim().slice(0, 30)}）`],
    [await btn.locator('.spinner').count() === 0, '結束後按鈕回到原樣'],
    [/\d/.test(await page.locator('#dash-net-worth').innerText()), '淨資產數字還在'],
  ];
});

await flow('記帳連按兩次儲存', async (page) => {
  const before = await count(page, '/api/expenses');
  await page.evaluate(() => { fw.goToTab('expenses'); fw.openExpenseModal(); });
  await page.fill('#expense-amount', '123');
  await page.locator('#expense-cat-chips .cat-chip').first().click();
  await page.locator('#expense-form .form-actions .btn-primary').dblclick(); // 第二下時按鈕已停用
  const after = await settledCount(page, '/api/expenses', before + 1);
  return [[after === before + 1, `只多一筆（${before} → ${after}）`]];
});

await flow('選取刪除後復原', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await page.locator('#exp-card .exp-row').first().waitFor();
  await settled(page);
  const before = await count(page, '/api/expenses');
  await acceptConfirms(page);
  await page.locator('#exp-card .select-btn').click();
  const rows = page.locator('#exp-card .exp-row');
  await rows.nth(0).click();
  await rows.nth(1).click();
  await page.locator('#exp-card .select-delete').click();
  const undo = page.locator('.toast button', { hasText: '復原' });
  const hasUndo = await undo.waitFor({ timeout: 10000 }).then(() => true, () => false);
  const mid = await count(page, '/api/expenses');
  if (hasUndo) await undo.click();
  const after = await settledCount(page, '/api/expenses', before);
  return [
    [mid === before - 2, `刪掉兩筆（${before} → ${mid}）`],
    [hasUndo, '提示裡有「復原」'],
    [after === before, `按復原後回到 ${before} 筆（現在 ${after}）`],
  ];
});

await flow('清除資料後不能復原', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await page.locator('#exp-card .exp-row').first().waitFor();
  await settled(page);
  await acceptConfirms(page);
  await page.locator('#exp-card .select-btn').click();
  await page.locator('#exp-card .exp-row').first().click();
  await page.locator('#exp-card .select-delete').click();
  await page.locator('.toast button', { hasText: '復原' }).waitFor();
  await page.evaluate(() => fw.goToTab('settings'));
  await settled(page);
  await page.locator('.danger-zone .settings-row', { hasText: '清除這台裝置的資料' }).getByRole('button', { name: '清除' }).click();
  await page.fill('#confirm-word', '清除');
  await page.locator('#modal [type=submit]').click();
  await settledCount(page, '/api/expenses', 0);
  await page.locator('.toast button', { hasText: '復原' }).click();
  await page.locator('.toast-error', { hasText: '復原' }).waitFor({ timeout: 10000 }).catch(() => {});
  const left = await count(page, '/api/expenses');
  const msg = await page.locator('.toast-error').last().innerText().catch(() => '');
  return [
    [left === 0, `舊資料沒有被放回清空後的裝置（${left} 筆）`],
    [msg.includes('不能復原'), `說明為什麼不能復原（${msg.trim().slice(0, 30)}）`],
  ];
});

await flow('清除這台裝置要打字確認', async (page) => {
  const before = await count(page, '/api/expenses');
  await page.evaluate(() => fw.goToTab('settings'));
  await settled(page);
  await page.locator('.danger-zone .settings-row', { hasText: '清除這台裝置的資料' }).getByRole('button', { name: '清除' }).click();
  const ok = page.locator('#modal [type=submit]');
  const open = await page.locator('#modal[open]').count() === 1;
  const startDisabled = await ok.isDisabled();
  await page.fill('#confirm-word', '清');
  const partialDisabled = await ok.isDisabled();
  await page.fill('#confirm-word', '清除');
  const enabled = await ok.isEnabled();
  await page.locator('#modal button', { hasText: '取消' }).click();
  await page.waitForTimeout(200);
  const after = await count(page, '/api/expenses');
  return [
    [open, '跳出確認視窗'],
    [startDisabled && partialDisabled, '沒打完整「清除」前按鈕不能按'],
    [enabled, '打對之後可以按'],
    [after === before, `按取消資料都還在（${after} 筆）`],
  ];
});

await flow('清除台股要打字確認', async (page) => {
  await page.evaluate(() => fw.goToTab('settings'));
  await settled(page);
  const row = page.locator('.danger-zone .settings-row', { hasText: '清除股票交易與持倉' });
  await row.getByRole('radio', { name: '台股', exact: true }).click(); // 分段按鈕（原生 select 藏起來）
  const tradesBefore = await count(page, '/api/transactions');
  await row.getByRole('button', { name: '清除' }).click();
  await page.waitForSelector('#modal[open]');
  const body = await page.locator('#modal .modal').innerText();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const afterEsc = await count(page, '/api/transactions');
  await row.getByRole('button', { name: '清除' }).click();
  await page.waitForSelector('#modal[open]');
  await page.fill('#confirm-word', '清除');
  await page.locator('#modal [type=submit]').click();
  await until(page, async () => (await fw.handle('/api/stocks', { method: 'GET' })).holdings.every((h) => !h.symbol.endsWith('.TW')));
  const holdings = await page.evaluate(async () => (await fw.handle('/api/stocks', { method: 'GET' })).holdings);
  return [
    [/\d+ 筆交易/.test(body) && body.includes('美股'), '視窗寫出要刪幾筆、美股不受影響'],
    [afterEsc === tradesBefore, `按 Esc 不刪（${afterEsc} 筆）`],
    [holdings.every((h) => !h.symbol.endsWith('.TW')) && holdings.length > 0, `確認後只剩美股持倉（${holdings.map((h) => h.symbol).join('、')}）`],
  ];
});

await flow('開始使用（新使用者）', async (page) => {
  const card = page.locator('#getting-started');
  const visible = await card.isVisible();
  const progress = await page.locator('#gs-progress').innerText();
  await card.getByRole('button', { name: '記一筆' }).click();
  const opened = await page.locator('#modal-expense[open]').count() === 1;
  await page.keyboard.press('Escape');
  await page.evaluate(() => fw.goToTab('dashboard'));
  await settled(page);
  await card.getByRole('button', { name: '不用了' }).click();
  await reloadApp(page);
  return [
    [visible && progress.startsWith('0／3'), `全新使用者看到三個步驟（${progress}）`],
    [opened, '「記一筆」直接打開記帳視窗'],
    [!(await card.isVisible()), '按「不用了」後重新整理也不再出現'],
  ];
}, { data: {} });

await flow('第一次打開不跳導覽', async (page) => {
  await page.evaluate(() => localStorage.removeItem('tourSeen')); // the fixture marks it seen (for older versions)
  await reloadApp(page);
  const auto = await page.locator('.tour-card').count();
  const gs = await until(page, () => !document.getElementById('getting-started').hidden);
  await page.evaluate(() => fw.goToTab('settings'));
  await page.locator('[data-action="start-tour"]').click();
  const manual = await page.locator('.tour-card').isVisible();
  return [
    [auto === 0, '導覽沒有自己跳出來'],
    [gs, '總覽顯示「開始使用」'],
    [manual, '設定頁的「開始導覽」還能打開'],
  ];
}, { data: {} });

await flow('匯入持倉：儲存並再記一檔，沒快照時先看股票市值', async (page) => {
  await page.locator('#getting-started').getByRole('button', { name: '匯入持倉' }).click();
  const form = page.locator('#holding-form');
  const fill = async (symbol, shares, cost) => {
    await form.locator('[name="symbol"]').fill(symbol);
    await form.locator('[name="shares"]').fill(shares);
    await form.locator('[name="avg_cost"]').fill(cost);
  };
  await form.locator('[name="date"]').fill('2026-06-01');
  await fill('2330', '100', '1000');
  await form.getByRole('button', { name: '儲存並再記一檔' }).click();
  await until(page, () => document.querySelector('#holding-form [name="symbol"]').value === '');
  const kept = await page.locator('#modal-holding[open]').count() === 1 && await form.locator('[name="date"]').inputValue() === '2026-06-01'
    && await form.locator('[name="shares"]').inputValue() === '';
  const focused = await page.evaluate(() => document.activeElement?.name);
  await fill('0050', '10', '150');
  await form.locator('[name="avg_cost"]').press('Enter'); // Enter is the plain 儲存
  await until(page, () => !document.querySelector('#modal-holding[open]'));
  const held = (await page.evaluate(async () => (await fw.handle('/api/stocks', { method: 'GET' })).holdings.map((h) => h.symbol))).sort();
  await page.evaluate(() => fw.goToTab('dashboard'));
  await until(page, () => /NT\$/.test(document.getElementById('dash-net-worth').textContent));
  return [
    [kept, '存好後視窗還開著，日期留著、股數清空'],
    [focused === 'symbol', `游標回到股票代號（${focused}）`],
    [held.join() === '0050.TW,2330.TW', `兩檔都匯入（${held.join('、')}）`],
    [/NT\$/.test(await page.locator('#dash-net-worth').innerText()) && (await page.locator('#dash-net-date').innerText()).includes('還沒加現金'),
      `淨資產先顯示股票市值並註明還沒加現金（${await page.locator('#dash-net-worth').innerText()}）`],
  ];
}, { data: {} });

await flow('新使用者的版面和顏色', async (page) => {
  const top = (sel) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().top);
  await until(page, () => !document.getElementById('getting-started').hidden);
  return [
    [await top('.hero-card') < await top('#getting-started'), '淨資產在最上面，「開始使用」在它下面'],
    [await page.evaluate(() => document.documentElement.dataset.updown) === 'red-up', '新使用者預設紅漲綠跌'],
  ];
}, { data: {} });

await flow('老使用者沒選過漲跌顏色：維持綠漲紅跌', async (page) => [[await page.evaluate(() => document.documentElement.dataset.updown) === 'green-up', `原本看到的顏色不變（${await page.evaluate(() => document.documentElement.dataset.updown)}）`]]);

await flow('手機收支頁：往下滑時 ＋ 先藏起來', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await settled(page);
  const fab = page.locator('.fab');
  const shown = await fab.isVisible();
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(600);
  const hiddenDown = !(await fab.isVisible());
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(600);
  return [[shown && hiddenDown, '往下滑時藏起來'], [await fab.isVisible(), '往上滑又出現']];
});

await flow('開始使用（老使用者）', async (page) => [[!(await page.locator('#getting-started').isVisible()), '三步都做過就不出現']]);

/** Taps a bottom-nav tab like a person: scrolled down, the bar is a dot that first opens on a tap. */
async function tapNav(page, tab) {
  if (await page.locator('.tabbar-collapsed').count()) await page.locator('.nav-tabs').click();
  await page.locator(`.tab-btn[data-tab="${tab}"]`).click();
  await page.waitForTimeout(700);
}

await flow('回到上一頁保留捲動位置', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await settled(page);
  await page.waitForTimeout(800);
  await page.evaluate(() => window.scrollTo(0, 1200));
  await page.waitForTimeout(300);
  const y = await scrollY(page);
  await tapNav(page, 'dashboard');
  await tapNav(page, 'expenses');
  const back = await scrollY(page);
  await tapNav(page, 'expenses');
  const top = await scrollY(page);
  return [
    [y > 0 && Math.abs(back - y) < 5, `收支捲到 ${y}，切走再回來在 ${back}`],
    [top === 0, `再按一次同一個分頁回到最上面（${top}）`],
  ];
});

await flow('每頁有自己的網址，上一頁回上一頁', async (page) => {
  await tapNav(page, 'stocks');
  await page.locator('.sub-tab-btn[data-subtab="transactions"]').click();
  await page.waitForTimeout(700);
  const h1 = await page.evaluate(() => location.hash);
  await tapNav(page, 'expenses');
  await page.goBack();
  await page.waitForTimeout(800);
  const back = await page.evaluate(() => [location.hash, document.querySelector('#subtab-transactions').classList.contains('active'),
    document.querySelector('.tab-btn.active')?.dataset.tab]);
  await page.reload();
  await page.waitForFunction(() => window.fw);
  await page.waitForTimeout(1200);
  const reloaded = await page.evaluate(() => [location.hash, document.querySelector('#subtab-transactions').classList.contains('active')]);
  await page.goBack();
  await page.waitForTimeout(800);
  const back2 = await page.evaluate(() => location.hash);
  return [
    [h1 === '#transactions', `交易紀錄的網址是 #transactions（${h1}）`],
    [back[0] === '#transactions' && back[1] && back[2] === 'stocks', `從收支按上一頁回到交易紀錄（${back.join(' ')}）`],
    [reloaded[0] === '#transactions' && reloaded[1], '重新整理還在交易紀錄'],
    [back2 === '#holdings', `再上一頁回到持倉（${back2}）`],
  ];
});

await flow('上一頁的捲動位置不被瀏覽器蓋掉；直接開子頁面的返回是設定', async (page) => {
  await tapNav(page, 'stocks');
  await page.locator('.sub-tab-btn[data-subtab="transactions"]').click();
  await page.waitForTimeout(700);
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(300);
  await tapNav(page, 'expenses');
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(300);
  const exp = await scrollY(page);
  await page.goBack();
  await page.waitForTimeout(900);
  await page.goForward();
  await page.waitForTimeout(900);
  const again = await scrollY(page);
  await page.goto(page.url().replace(/#.*$/, '') + '#annual');
  await page.reload();
  await page.waitForFunction(() => window.fw);
  await page.waitForTimeout(1200);
  const back = await page.locator('#tab-annual > .back-link').innerText();
  return [
    [exp > 0 && Math.abs(again - exp) < 5, `收支捲到 ${exp}，上一頁再下一頁回來在 ${again}`],
    [back.includes('設定'), `直接開 #annual 的返回寫「${back}」`],
  ];
});

await flow('年度總覽：回覆裡的目標隔年顯示進度、可以自己勾', async (page) => {
  const y = new Date().getFullYear();
  await page.evaluate((year) => { fw.goToTab('annual'); return fw.loadAnnual(year); }, y - 1);
  await settled(page);
  const goals = [{ text: '淨資產達到 NT$ 100,000', metric: 'net_worth', op: '>=', target: 100000 }, { text: '最大一檔個股降到 1% 以下', metric: 'max_holding_pct', op: '<=', target: 1 }, { text: '每季看一次持股比例', metric: 'manual' }, { text: '娛樂每月最多 NT$ 5000', metric: 'manual' }];
  await page.evaluate(() => { document.getElementById('annual-make').open = true; });
  await page.fill('#annual-review', `## 一句話總結\n存了不少\n\njson\n${JSON.stringify({ goals }, null, 2)}`);
  await page.locator('#tab-annual .form-actions .btn-primary').click();
  const link = page.locator('#annual-next-goals button');
  await link.waitFor({ timeout: 10000 }).catch(() => {});
  const review = await page.locator('#annual-saved').innerText();
  await link.click();
  await page.waitForFunction(() => !document.getElementById('annual-goals-card').hidden && document.querySelector('#annual-goals input'), null, { timeout: 15000 }).catch(() => {});
  const card = await page.locator('#annual-goals-card').innerText();
  const masked = await page.evaluate(() => { const eye = document.querySelector('.privacy-toggle'); eye.click(); const t = document.getElementById('annual-goals').innerText; eye.click(); return t; });
  await page.locator('#annual-goals input').first().check();
  const inPrompt = await until(page, () => document.getElementById('annual-prompt').value.includes('每季看一次持股比例：使用者標記已完成'));
  await page.evaluate((year) => fw.loadAnnual(year - 1), y);
  await page.evaluate((year) => fw.loadAnnual(year), y);
  return [
    [!review.includes('goals') && !/json/i.test(review) && review.includes('存了不少'), '存好的回顧不顯示那段程式碼'],
    [card.includes(`${y} 年的目標`) && /目前達標/.test(card) && /還沒達標/.test(card), `隔年列出目標和目前進度（${card.replace(/\s+/g, ' ')}）`],
    [!/100,000|5000/.test(masked), '按眼睛，目標裡的金額也遮住'],
    [inPrompt && await page.locator('#annual-goals input').first().isChecked(), '自己勾的目標記得住，提示詞也帶上'],
  ];
});

await flow('年度總覽：產生提示詞、存回顧', async (page) => {
  // the fixture only has an ETF payout without its 組成, which isn't counted as 股利所得
  await page.evaluate((d) => fw.api('/api/dividends/batch', { method: 'POST', body: JSON.stringify([{ symbol: '2330.TW', amount: 10000, withheld: 0, date: d }]) }), `${new Date().getFullYear()}-01-02`);
  await page.evaluate(() => fw.goToTab('annual'));
  await settled(page);
  await page.waitForFunction(() => document.getElementById('annual-prompt').value.length > 0);
  const thisYear = new Date().getFullYear();
  await page.evaluate((y) => fw.loadAnnual(y), thisYear); // 1、2 月打開時是去年
  const prompt = await page.locator('#annual-prompt').inputValue();
  await page.fill('#annual-review', '今年的回覆');
  await page.evaluate((y) => fw.loadAnnual(y - 1), thisYear);
  const other = await page.locator('#annual-review').inputValue();
  await page.evaluate((y) => fw.loadAnnual(y), thisYear);
  const kept = await page.locator('#annual-review').inputValue();
  await page.fill('#annual-review', '## 一句話總結\n- **存了不少**');
  const paste = await page.locator('#annual-review').isVisible(); // no review yet: the steps are open
  await page.locator('#tab-annual .form-actions .btn-primary').dblclick();
  await page.waitForFunction(() => !document.getElementById('annual-review-delete').hidden && !document.getElementById('annual-make').open, null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(300); // the second tap must not open the steps again
  const masked = await page.evaluate(() => { const eye = document.querySelector('.privacy-toggle'); eye.click(); const t = document.getElementById('annual-body').innerText; eye.click(); return t; });
  const saved = await page.evaluate(async () => (await fw.handle('/api/annual/reviews', { method: 'GET' })));
  const html = await page.locator('.annual-review-text').first().innerHTML();
  return [
    [/年度財務回顧/.test(prompt) && !/undefined|NaN/.test(prompt), `提示詞有內容（${prompt.length} 字）`],
    [saved.length === 1, `存了一份回顧（${saved.length}）`],
    [html.includes('<h4>') && html.includes('<strong>存了不少</strong>'), '回顧的標題、粗體照 Markdown 顯示'],
    [await page.locator('#annual-review').inputValue() === '', '存好後貼上的框清空'],
    [masked.includes('****') && !/NT\$ ?\d/.test(masked), '按眼睛，金額馬上遮住'],
    [other === '' && kept === '今年的回覆', '貼到一半換年份，不會存到別的年份，換回來還在'],
    [paste && !(await page.locator('#annual-review').isVisible()) && await page.locator('#annual-review-delete').isVisible(), '存好後直接看到回顧，重寫的步驟收起來'],
    [/股價漲跌[\s\S]*存入與其他/.test(await page.locator('#annual-worth').innerText()) && /花在哪裡[\s\S]*固定支出/.test(await page.locator('#annual-cash').innerText()), '看得到淨資產變化的來源、錢花在哪裡、固定支出'],
    [await page.locator('#annual-tax-card').isVisible() && !/undefined|NaN/.test(await page.locator('#annual-tax-card').innerText()), '有股利的年份列出報稅資料'],
    [/股利怎麼報比較划算[\s\S]*股利所得超過約[\s\S]*合併計稅/.test(await page.locator('#annual-tax-card').innerText()), '報稅資料列出股利合併或分開計稅哪個划算'],
  ];
});

await flow('績效頁的交易成本', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'performance'));
  await settled(page);
  await page.waitForFunction(() => !/載入中/.test(document.getElementById('costs-body').textContent), null, { timeout: 15000 });
  const text = await page.locator('#costs-card').innerText();
  return [
    [/\d+\.\d{2}%/.test(text) && /手續費 NT\$/.test(text), '每年列出成本、佔市值與週轉率'],
    [!/undefined|NaN/.test(text), '沒有 undefined／NaN'],
  ];
});

await flow('績效頁：期間和市場管整頁', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'performance'));
  await settled(page);
  await page.waitForFunction(() => document.getElementById('perf-twr').textContent !== '--', null, { timeout: 15000 });
  const tab = page.locator('#subtab-performance');
  const text = (id) => page.locator(id).innerText();
  const before = await text('#perf-pnl');
  await tab.getByRole('radio', { name: '台股' }).click();
  const tw = await text('#perf-pnl');
  const heat = await text('#heatmap-seg');
  await page.locator('#perf-body tr', { hasText: '全部' }).click();
  const period = await page.locator('#perf-period').evaluate((s) => s.value);
  await tab.getByRole('radio', { name: 'SPY' }).click();
  const vs = await text('#perf-vs-label');
  for (const mode of ['市值', '損益']) await tab.getByRole('radio', { name: mode }).click();
  await page.locator('#chart-perf', { hasText: '累計已實現' }).waitFor({ timeout: 10000 }).catch(() => {}); // the chart is drawn after the numbers
  const note = await text('#chart-perf');
  // 沒有交易時，走勢的按鈕還在：按了不能出錯（JS 錯誤由 flow 檢查）
  await page.evaluate(async () => { // the page as it is without trades
    const real = fw.apiBackend.handle;
    fw.apiBackend.handle = (url, o) => (url.startsWith('/api/stocks/performance') ? Promise.resolve({ periods: [] }) : real(url, o));
    fw.invalidatePerf();
    try { await fw.loadPerformance(); } finally { fw.apiBackend.handle = real; }
  });
  await tab.getByRole('radio', { name: '市值' }).click();
  await page.evaluate(() => { fw.invalidatePerf(); return fw.loadPerformance(); });
  const all = await tab.innerText();
  return [
    [before !== tw && heat === '台股', `選台股，賺賠和月報酬都跟著換（${before} → ${tw}）`],
    [period === 'ALL', '點表格的「全部」那列，期間跟著換'],
    [vs.includes('SPY'), '大盤可以換成 SPY'],
    [note.includes('累計已實現'), '走勢可以切到損益'],
    [!/undefined|NaN|載入中/.test(all), '沒有 undefined／NaN／一直載入中'],
  ];
}, { width: 390, touch: true });

await flow('股利頁接下來的股利（離線）', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'dividends'));
  await settled(page);
  await page.waitForFunction(() => !/載入中/.test(document.getElementById('div-fc-hint').textContent), null, { timeout: 15000 });
  const text = await page.locator('#div-fc-card').innerText();
  const hint = await page.locator('#div-fc-hint').innerText();
  return [
    [await page.locator('#div-fc-card').isVisible() && /查不到除息資料/.test(hint), `取不到 Yahoo 時說明原因（${hint}）`],
    [!/undefined|NaN/.test(text), '沒有 undefined／NaN'],
  ];
});

await flow('股利頁接下來的股利是時間軸', async (page) => {
  // Fake Yahoo payouts around today: one ex-date just passed, one announced, one only known from last year
  const day = (n) => Math.floor(Date.now() / 864e5 + n) * 86400 + 3600;
  await page.context().route((u) => u.href.includes('/v8/finance/chart/') && u.href.includes('events=div'), (route) => {
    const days = decodeURIComponent(route.request().url()).includes('2330.TW') ? [-300, -200, -100, -5, 20] : [];
    const dividends = Object.fromEntries(days.map((n) => [day(n), { amount: 5, date: day(n) }]));
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ chart: { result: [{ events: { dividends } }] } }) });
  });
  await page.evaluate(() => fw.goToTab('stocks', 'dividends'));
  await settled(page);
  await page.locator('#div-fc-rows .fc-item').first().waitFor({ timeout: 15000 }).catch(() => {});
  const text = await page.locator('#div-fc-rows').innerText();
  return [
    [/約 \d+\/\d+\s+\d+ 天後[\s\S]*已除息[\s\S]*已公告[\s\S]*[上中下]旬[\s\S]*參考 NT\$/.test(text), '由近到遠：已除息、已公告、照去年推估'],
    [!/undefined|NaN/.test(text), '沒有 undefined／NaN'],
  ];
});

await flow('待記錄的股利：自動比對、略過、放回來、記下', async (page) => {
  const sec = (n) => Math.floor(Date.now() / 864e5 + n) * 86400 + 3600;
  await page.context().route((u) => u.href.includes('/v8/finance/chart/') && u.href.includes('events=div'), (route) => {
    const days = decodeURIComponent(route.request().url()).includes('2330.TW') ? [-150, -60, -5] : [];
    const dividends = Object.fromEntries(days.map((n) => [sec(n), { amount: 5, date: sec(n) }]));
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ chart: { result: [{ events: { dividends } }] } }) });
  });
  await page.evaluate(() => fw.goToTab('stocks', 'dividends'));
  await settled(page);
  const rows = page.locator('#div-suggest-body tr');
  const hint = page.locator('#div-todo-hint');
  await rows.first().waitFor({ timeout: 15000 });
  const listed = await rows.count();
  const records = await page.locator('#div-body tr').count();
  await rows.nth(1).locator('input').uncheck();
  await page.locator('#div-skip-btn').click();
  await hint.locator('button', { hasText: '放回來' }).waitFor({ timeout: 5000 });
  const skipped = await rows.count();
  await hint.locator('button', { hasText: '放回來' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#div-suggest-body tr').length === 2, null, { timeout: 5000 });
  await rows.nth(1).locator('input').uncheck();
  await hint.locator('button', { hasText: '已經收到了' }).click();
  const kept = await page.locator('.div-suggest-cb:checked').count();
  await rows.nth(1).locator('input').check();
  const all = [await rows.count(), await page.locator('.div-suggest-cb:checked').count()];
  await page.locator('#div-import-btn').click();
  await page.waitForFunction((n) => document.querySelectorAll('#div-body tr').length === n, records + 2, { timeout: 5000 });
  return [
    [listed === 2 && skipped === 1, `開頁就列出該入帳的 2 筆，略過後剩 1 筆（${listed}、${skipped}）`],
    [kept === 1, '重畫清單時保留自己取消的勾選'],
    [all.join() === '3,2', `等入帳的要自己打開，預設不勾（${all}）`],
    [await page.waitForFunction(() => /都記好了/.test(document.getElementById('div-todo-hint').textContent), null, { timeout: 5000 }).then(() => true, () => false), '記下後只剩一行「都記好了」'],
  ];
});

await flow('股利紀錄的單次殖利率，對不到的可以補除息日', async (page) => {
  // Monthly payouts: the amount matches none of them, so the record can't be placed until the user picks one
  const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const sec = (d) => Date.parse(`${d}T01:00:00Z`) / 1000;
  const exDates = [iso(-70), iso(-40)];
  await page.context().route((u) => u.href.includes('/v8/finance/chart/') && u.href.includes('2330.TW'), (route) => {
    const url = route.request().url();
    const days = Array.from({ length: 100 }, (_, i) => sec(iso(i - 100)));
    const result = url.includes('events=div')
      ? { events: { dividends: Object.fromEntries(exDates.map((d) => [sec(d), { amount: 5, date: sec(d) }])) } }
      : { meta: { gmtoffset: 28800 }, timestamp: days, indicators: { quote: [{ close: days.map(() => 400) }] } };
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ chart: { result: [result] } }) });
  });
  await page.evaluate((date) => fw.api('/api/dividends', { method: 'POST', body: JSON.stringify({ symbol: '2330.TW', amount: 7, withheld: 0, date }) }), iso(-15));
  await page.evaluate(() => fw.goToTab('stocks', 'dividends'));
  await settled(page);
  const row = page.locator('#div-body tr', { hasText: iso(-15) });
  await row.locator('button', { hasText: '補除息日' }).click({ timeout: 15000 });
  await page.locator('#div-ex-near button', { hasText: exDates[1] }).click();
  await page.locator('#div-form button[type=submit]').click();
  await page.locator('#modal-dividend').waitFor({ state: 'hidden', timeout: 5000 });
  await row.locator('[title]', { hasText: '1.25%' }).click({ timeout: 15000 });
  const tip = await page.locator('#tip-bubble').innerText();
  return [
    [/每股 5\.00 ÷ .* 400\.00/.test(tip) && tip.includes(exDates[1]), '補上後顯示單次殖利率，點了看得到算式'],
  ];
});

await flow('AI 查 ETF 組成', async (page) => {
  const date = `${new Date().getFullYear()}-01-02`;
  await page.evaluate((d) => fw.api('/api/dividends/batch', { method: 'POST', body: JSON.stringify([{ symbol: '0050.TW', amount: 500000, withheld: 0, date: d, ex_date: d }]) }), date);
  await page.evaluate(() => fw.goToTab('stocks', 'dividends'));
  const flagged = await page.locator('#div-body', { hasText: '待核對' }).waitFor({ timeout: 15000 }).then(() => true, () => false);
  await settled(page);
  await page.locator('#div-mix-btn').click();
  await page.locator('#mix-text').waitFor();
  const prompt = await page.locator('#mix-prompt').inputValue();
  await page.locator('#mix-text').fill(JSON.stringify({ payouts: [{ symbol: '0050', date, dividend_pct: 5, interest_pct: 0, source: 'https://example.com' }] }));
  await page.locator('#mix-apply:enabled').click();
  await page.locator('#modal-mix').waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(() => document.getElementById('div-body').textContent.includes('499,472'), null, { timeout: 5000 }).catch(() => {});
  const text = await page.locator('#div-body').innerText();
  await page.locator('#div-body small[title]', { hasText: '股利所得' }).click();
  const tip = await page.locator('#tip-bubble').innerText();
  const source = await page.locator('#tip-bubble a').evaluate((a) => a.href);
  return [
    [flagged, '匯入的 ETF 標「待核對」'],
    [prompt.includes(date) && !/500,?000/.test(prompt), '提示詞有日期、沒有金額'],
    [text.includes('528') && !text.includes('待核對'), '套用後改成只扣股利所得的部分'],
    [/500,000 × 5\.00%/.test(tip) && source === 'https://example.com/', `點「股利所得 5.00%」看得到算式和來源`],
  ];
});

await flow('股票子分類', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'realized'));
  await settled(page);
  await page.waitForFunction(() => document.getElementById('rpl-total').textContent !== '--', null, { timeout: 15000 });
  const labels = await page.locator('[data-tour="stock-subtabs"] .sub-tab-btn').allInnerTexts();
  return [
    [await page.locator('#rpl-total').isVisible(), '損益頁有已實現損益'],
    [labels.join('') === '持倉績效損益股利分析交易', `子分類是 ${labels.join('／')}`],
  ];
});

/** Fake Yahoo ETF holdings: 0050 and VOO; the other symbols are plain stocks. */
const FUNDS = { '0050.TW': [['2330.TW', 0.6], ['2454.TW', 0.05]], VOO: [['AAPL', 0.07], ['MSFT', 0.06]] };
const fakeFunds = (page) => page.context().route((u) => u.href.includes('/v10/finance/quoteSummary/'), (route) => {
  const held = FUNDS[decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1))];
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ quoteSummary: { result: [{
    quoteType: { quoteType: held ? 'ETF' : 'EQUITY' },
    ...(held && { topHoldings: { holdings: held.map(([symbol, w]) => ({ symbol, holdingName: symbol, holdingPercent: { raw: w } })) } }),
  }] } }) });
});

await flow('分析頁：拆開 ETF、大跌', async (page) => {
  await fakeFunds(page);
  await page.evaluate(() => fw.goToTab('stocks', 'portfolio'));
  await settled(page);
  await page.waitForFunction(() => /已拆開 ETF/.test(document.getElementById('pf-top-sub').textContent), null, { timeout: 15000 });
  const tab = page.locator('#subtab-portfolio');
  const pick = async (name) => { await tab.getByRole('radio', { name }).click(); return page.locator('#dist-rows').innerText(); };
  const held = await pick('每一檔');
  const all = await pick('拆開 ETF');
  const etf = await pick('只看 ETF');
  // 2330 直接 800 × 1050，加上 0050（2000 × 140）裡的 60%
  const tsmc = await page.evaluate(() => fw.lookthrough().rows.find((r) => r.key === '2330.TW').value);
  const whole = await tab.innerText();
  await reloadApp(page);
  const kept = await page.locator('#dist-mode').inputValue();
  await pick('每一檔');
  await page.locator('#dist-rows .sym-link').first().click();
  await page.waitForSelector('#modal-stock[open]');
  return [
    [tsmc === 800 * 1050 + 2000 * 140 * 0.6 && /2330/.test(await page.locator('#pf-top-sub').textContent()), `最大的一家含 ETF 裡的（${tsmc}）`],
    [/0050/.test(held) && !/MSFT/.test(held) && /照成本/.test(held), '每一檔：列出買的股票，和照成本的比重'],
    [/MSFT[\s\S]*只在 ETF 裡/.test(all) && /其他成分股/.test(all), '拆開 ETF：看得到只在 ETF 裡的公司'],
    [/2330[\s\S]*也有直接買/.test(etf), '只看 ETF：標出也有直接買的'],
    [kept === 'etf', '重新整理後記得選的看法'],
    [/股市跌 30% 時/.test(whole) && /剩 .*萬/.test(whole), '上面的卡片和下面的清單都有大跌的影響'],
    [!/undefined|NaN|Infinity/.test(whole), '沒有 undefined／NaN'],
  ];
}, { width: 390, touch: true });

await flow('分析頁：查不到 ETF 成分股', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'portfolio'));
  await settled(page);
  await page.locator('#subtab-portfolio').getByRole('radio', { name: '只看 ETF' }).click();
  await page.waitForFunction(() => /查不到/.test(document.getElementById('dist-rows').textContent), null, { timeout: 15000 });
  const text = await page.locator('#dist-rows').innerText();
  return [[!/沒有持有 ETF/.test(text), `說查不到，不說沒有 ETF（${text.slice(0, 40)}）`]];
});

/** One loss in 台股 (2024) and one gain in 美股 (2025), both imported history. */
const realizedData = {
  db: {
    settings: [{ id: 1, key: 'usd_twd_rate', value: '32' }],
    stock_transactions: [
      { symbol: '2317.TW', market: 'TW', currency: 'TWD', shares: 100, price: 100, date: '2024-05-02', realized_pl: -2000 },
      { symbol: 'TSLA', market: 'US', currency: 'USD', shares: 10, price: 200, date: '2025-05-02', realized_pl: 625 },
    ].map((t, i) => ({ id: i + 1, action: 'SELL', fee: 0, tax: 0, pl_manual: 1, lots_consumed: 0, ...t })),
  },
};

await flow('損益頁：市場、年度、排序、點一檔', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'realized'));
  await settled(page);
  await page.locator('.rpl-year').first().waitFor();
  const tab = page.locator('#subtab-realized');
  const text = (id) => page.locator(id).innerText();
  const symbols = () => page.locator('#rpl-stock-body tr').evaluateAll((rs) => rs.map((r) => r.dataset.symbol));
  const all = [await text('#rpl-total'), await symbols()];
  await tab.getByRole('radio', { name: '賠最多' }).click();
  const losses = await symbols();
  await tab.getByRole('radio', { name: '美股' }).click();
  const us = [await text('#rpl-total'), await symbols()];
  await tab.getByRole('radio', { name: '全部', exact: true }).click();
  const year = page.locator('.rpl-year', { hasText: '2024' });
  await year.click();
  await page.locator('.rpl-year.active').waitFor();
  const picked = [await text('#rpl-total'), await page.locator('#rpl-year').inputValue(), await text('#rpl-div')];
  const whole = await tab.innerText();
  await year.click();
  await page.waitForFunction(() => !document.querySelector('.rpl-year.active'));
  const back = await text('#rpl-total');
  await page.locator('#rpl-stock-body tr').first().locator('td').nth(2).click();
  await page.waitForSelector('#modal-stock[open]');
  return [
    [all[0] === '+NT$18,000' && String(all[1]) === 'TSLA,2317.TW', `美股換算台幣後加總，賺最多的在前（${all}）`],
    [String(losses) === '2317.TW,TSLA', '可以改成賠最多的在前'],
    [us[0] === '+NT$20,000' && String(us[1]) === 'TSLA', `只看美股（${us}）`],
    [picked[0] === '-NT$2,000' && picked[1] === '2024' && picked[2] === '--', `點每年損益的 2024，整頁只看那一年（${picked}）`],
    [back === all[0], '再點一次回到全部年度'],
    [(await text('#stock-modal-title')).includes('2317'), '點一檔打開個股'],
    [!/undefined|NaN|Infinity/.test(whole), '沒有 undefined／NaN'],
  ];
}, { width: 390, touch: true, data: realizedData });

await flow('交易頁：每年合計、搜尋、補登台股代號、選取', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'transactions'));
  await settled(page);
  await page.waitForSelector('#tx-body tr[data-sel]');
  const years = await page.locator('#tx-body .tx-year').allInnerTexts();
  const rows = await page.locator('#tx-body tr[data-sel]').count();
  await page.fill('#tx-search', '賣');
  await page.waitForFunction(() => /找到/.test(document.getElementById('tx-search-summary').textContent)); // typing is debounced
  const sells = await page.locator('#tx-body tr[data-sel]').count();
  const summary = await page.locator('#tx-search-summary').innerText();
  await page.fill('#tx-search', '');
  await page.evaluate(() => fw.openTxModal());
  const feesHidden = !(await page.locator('#tx-fees').isVisible());
  await page.fill('#tx-form [name=symbol]', 'AAPL');
  const feesForUS = await page.locator('#tx-fees').isVisible();
  await page.fill('#tx-form [name=shares]', '10');
  await page.fill('#tx-form [name=price]', '100');
  await page.fill('#tx-form [name=fee]', '5');
  await page.locator('#modal-tx').getByRole('radio', { name: '賣出' }).click();
  const sellPreview = await page.locator('#tx-amount').innerText();
  await page.locator('#modal-tx').getByRole('radio', { name: '買入' }).click();
  await page.fill('#tx-form [name=fee]', 'abc'); // then hidden again: must not block saving
  await page.fill('#tx-form [name=symbol]', '2330');
  await page.fill('#tx-form [name=shares]', '1000');
  await page.fill('#tx-form [name=price]', '500');
  const preview = await page.locator('#tx-amount').innerText();
  await page.locator('#tx-form').evaluate((f) => f.requestSubmit());
  await page.waitForSelector('#modal-tx[open]', { state: 'detached' });
  const added = await page.evaluate(async () => (await fw.handle('/api/transactions', { method: 'GET' })).sort((a, b) => b.id - a.id)[0]);
  await page.locator('#tx-card .select-btn').click();
  await page.locator('#tx-body tr[data-sel]').first().click();
  const picked = await page.locator('#tx-body tr.selected').count();
  const opened = await page.locator('#modal-tx[open]').count();
  await page.evaluate(() => fw.goToTab('expenses'));
  await settled(page);
  await page.fill('#exp-search', '沒有這種東西');
  const none = page.locator('#exp-search-summary', { hasText: '找到 0 筆' });
  await none.waitFor({ timeout: 5000 }).catch(() => {});
  return [
    [years.length > 0 && years.every((y) => /\d{4}[\s\S]*筆/.test(y)), `每年一個標題（${years.length} 年）`],
    [years.some((y) => y.includes('台股 買 NT$')) && years.some((y) => y.includes('美股 買 US$')), '台股、美股的買賣金額分開寫，美元標 US$'],
    [sells > 0 && sells < rows && summary.includes(`找到 ${sells} 筆`), `搜尋「賣」只剩賣出（${sells}／${rows}）`],
    [feesHidden && feesForUS, '台股自動估費用時不顯示手續費欄，美股才顯示'],
    [sellPreview.includes('實拿') && sellPreview.includes('995'), `改成賣出，金額跟著變（${sellPreview}）`],
    [preview.includes('500,000'), `打完就看到金額（${preview}）`],
    [await none.isVisible(), '收支搜尋找不到時，看得到「找到 0 筆」'],
    [added.symbol === '2330.TW' && added.currency === 'TWD' && added.fee > 0, `只打 2330 會記成台股（${added.symbol} ${added.currency}）`],
    [picked === 1 && !opened, '選取時點一筆是勾選，不會開視窗'],
  ];
});

await flow('持倉：排序、點一檔看細節', async (page) => {
  await page.evaluate(() => fw.goToTab('stocks', 'holdings'));
  await settled(page);
  const row = page.locator('#holdings-body tr[data-symbol]');
  await row.first().waitFor();
  const names = () => row.evaluateAll((rs) => rs.map((r) => r.dataset.symbol));
  const expected = (field) => page.evaluate(async (f) => {
    const d = await fw.handle('/api/stocks', { method: 'GET' });
    return d.markets.flatMap((m) => d.holdings.filter((h) => h.market === m.market).sort((a, b) => b[f] - a[f]).map((h) => h.symbol));
  }, field);
  const same = async (field) => String(await names()) === String(await expected(field));
  const byValue = await same('market_value');
  await page.locator('#subtab-holdings').getByRole('button', { name: '更新報價' }).click();
  const refreshed = await page.locator('.toast', { hasText: '已更新' }).waitFor({ timeout: 15000 }).then(() => true, () => false);
  await page.locator('#subtab-holdings').getByRole('radio', { name: '報酬' }).click();
  const byReturn = await same('pl_percent');
  await reloadApp(page);
  await row.first().waitFor();
  const kept = await same('pl_percent');
  const symbol = await row.first().getAttribute('data-symbol');
  await row.first().locator('.c-mv').click();
  await page.waitForSelector('#modal-stock[open]');
  const facts = await page.locator('#stock-modal-hold').innerText();
  await page.locator('#modal-stock').getByRole('button', { name: '買', exact: true }).click();
  await page.waitForSelector('#modal-trade[open]');
  return [
    [byValue, '預設照市值排'],
    [refreshed, '按更新報價後有結果提示'],
    [byReturn && kept, '改照報酬排，重新整理後記得'],
    [['市值', '未實現損益', '今日', '含股利報酬'].every((t) => facts.includes(t)) && !/NaN|undefined/.test(facts), '點一列打開個股，看得到市值、損益、報酬'],
    [await page.locator('#trade-form [name=symbol]').inputValue() === symbol, `從個股按買，帶入 ${symbol}`],
  ];
}, { width: 390, touch: true });

await flow('收支頁：上月同期、點分類看明細、篩選', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await page.waitForSelector('#exp-cat-list .cat-row');
  await settled(page);
  const thisMonth = await page.locator('#exp-sum-expense-sub').innerText();
  const recurring = page.locator('#exp-recurring-card');
  const shown = await recurring.isVisible();
  await page.locator('#exp-prev').click();
  await page.locator('#exp-sum-expense-sub', { hasText: '比上月' }).waitFor({ timeout: 10000 }).catch(() => {});
  const lastMonth = await page.locator('#exp-sum-expense-sub').innerText();
  const stillShown = await recurring.isVisible();
  const all = await page.locator('#expense-list .exp-row').count();
  const cat = page.locator('#exp-cat-list .cat-row').last();
  const n = Number((await cat.locator('.cat-sub').innerText()).match(/(\d+) 筆/)[1]);
  await cat.click();
  await until(page, () => { const t = document.getElementById('exp-card').getBoundingClientRect().top; return t > -5 && t < 500; }); // it scrolls there
  const rows = await page.locator('#expense-list .exp-row').count();
  const top = await page.locator('#exp-card').evaluate((el) => el.getBoundingClientRect().top);
  const said = await page.locator('#exp-search-summary').innerText();
  await page.locator('#exp-cat-chip').click();
  const back = await page.locator('#expense-list .exp-row').count();
  return [
    [thisMonth.includes('上月同期') && !lastMonth.includes('同期') && lastMonth.includes('比上月'), `月中跟上月同期比，過完的月份跟上月比（${thisMonth}；${lastMonth}）`],
    [shown && stillShown, '每月固定還沒記的，換月份也看得到'],
    [rows === n && rows < all && top > -5 && top < 500, `點分類就捲到它的明細（${rows}／${all} 筆，卡片在 ${Math.round(top)}px）`],
    [said.includes(`${n} 筆`), `篩選時看得到合計（${said}）`],
    [back === all && !(await page.locator('#exp-cat-chip').isVisible()), '按掉篩選回到全部'],
  ];
}, { width: 390, touch: true });

await flow('每月固定提醒', async (page) => {
  // the fixture's 房租 comes on the 1st every month and this month has none yet
  const alerts = await page.locator('#dash-alerts').textContent(); // folded ones too
  // the 收支 page left on last month: 去記 must still land on this month's list
  await tapNav(page, 'expenses');
  await page.locator('#exp-prev').click();
  await page.waitForTimeout(400);
  await tapNav(page, 'dashboard');
  const more = page.locator('#dash-alerts .fold:not([open]) > summary');
  if (await more.count()) await more.click(); // after a real warning it's folded under 還有 N 項提醒
  await page.locator('#dash-alerts button', { hasText: '去記' }).first().click();
  await until(page, () => { const c = document.getElementById('exp-recurring-card'); const t = c.getBoundingClientRect().top; return c.offsetHeight > 0 && t > -20 && t < 200; }); // it scrolls there
  const top = await page.locator('#exp-recurring-card').evaluate((el) => el.getBoundingClientRect().top);
  return [
    [/每月固定/.test(alerts), `總覽提醒每月固定還沒記（${alerts.replace(/\s+/g, ' ').slice(0, 40)}）`],
    [top > -20 && top < 200, `按「去記」捲到收支頁的每月固定清單（卡片頂端在 ${Math.round(top)}px）`],
  ];
});

await flow('底部分頁列縮成小圓', async (page) => {
  await page.evaluate(() => fw.goToTab('settings')); // not the first tab: the hidden ones sit before it
  await settled(page);
  await page.waitForTimeout(600);
  await page.mouse.wheel(0, 1500);
  await page.waitForTimeout(900);
  const r = await page.evaluate(() => {
    const nav = document.querySelector('.nav-tabs').getBoundingClientRect();
    const a = document.querySelector('.tab-btn.active').getBoundingClientRect();
    return { collapsed: !!document.querySelector('.tabbar-collapsed'), inside: a.left >= nav.left - 1 && a.right <= nav.right + 1 };
  });
  return [[r.collapsed && r.inside, '往下滑縮起來時，小圓裡看得到現在這頁的圖示']];
});

await flow('鍵盤操作', async (page) => {
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    return { tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 10), ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 };
  });
  await page.evaluate(() => { fw.goToTab('expenses'); fw.openExpenseModal(); });
  await page.waitForSelector('#modal-expense[open]');
  await page.keyboard.press('Escape');
  const closed = await page.locator('#modal-expense[open]').count() === 0;
  return [
    [ring.ring, `Tab 移到的按鈕有清楚的焦點框（${ring.tag}「${ring.text}」）`],
    [closed, 'Esc 關掉視窗'],
  ];
}, { width: 1440, height: 900, touch: false });

const promptReady = (page) => page.waitForFunction(() => document.getElementById('ai-prompt').value, null, { timeout: 20000 });

await flow('AI 分析', async (page) => {
  await page.evaluate(() => fw.goToTab('llm'));
  await settled(page);
  await promptReady(page);
  const prompt = () => page.locator('#ai-prompt').inputValue();
  const all = await prompt();
  await page.fill('#ai-question', '現金是不是太多');
  const asked = await prompt();
  await page.locator('#ai-sections input[value=expenses]').uncheck();
  await promptReady(page);
  const fewer = await prompt();
  await page.locator('#profile-toggle').click();
  await page.locator('[data-pf=income]').fill('50000+12000');
  await page.locator('[data-pf=income]').blur();
  await page.waitForFunction(() => document.getElementById('ai-prompt').value.includes('62,000'), null, { timeout: 20000 });
  await page.locator('#ai-ready summary').click();
  await page.fill('#ai-prompt', '我自己改的');
  await page.locator('#ai-sections input[value=assets]').uncheck();
  await page.waitForTimeout(500);
  const edited = await prompt();
  await reloadApp(page);
  await promptReady(page);
  const ticks = await page.$$eval('#ai-sections input:checked', (l) => l.map((c) => c.value).join());
  for (const v of ['portfolio', 'realized']) await page.locator(`#ai-sections input[value=${v}]`).uncheck();
  const none = await page.locator('#ai-problem').isVisible() && !(await page.locator('#ai-ready').isVisible());
  return [
    [/資產總覽/.test(all) && /收支/.test(all) && !/undefined|NaN/.test(all), `打開就有提示詞，不用再按產生（${all.length} 字）`],
    [asked.startsWith(all) && asked.includes('現金是不是太多'), '想問的問題馬上接在後面'],
    [!/收支與消費行為/.test(fewer) && fewer.includes('現金是不是太多'), '取消勾選，提示詞跟著變，問題還在'],
    [edited === '我自己改的', '自己改過的提示詞不會被蓋掉'],
    [ticks === 'portfolio,realized', `勾選記在這台裝置（${ticks}）`],
    [none, '一項都沒勾時說明原因，不給空的提示詞'],
  ];
});

await flow('AI 匯入', async (page) => {
  await page.evaluate(() => fw.goToTab('expenses'));
  await settled(page);
  const before = await count(page, '/api/expenses');
  await page.evaluate(() => fw.openAIImport('expenses'));
  await page.waitForSelector('#ai-import-steps:not([hidden])');
  const ticked = await page.$$eval('#ai-import-kinds input:checked', (l) => l.map((c) => c.value).join());
  const back = await page.locator('#tab-import .back-link').innerText();
  const reply = '```json\n{"expenses":[{"date":"2026-01-03","type":"expense","category":"交通","amount":123,"note":"流程測試"}]}\n```';
  await page.evaluate((text) => { // a real paste: the event comes before the text is in
    const box = document.getElementById('ai-import-text');
    box.dispatchEvent(new Event('paste', { bubbles: true }));
    box.value = text;
  }, reply);
  const confirm = page.locator('#ai-import-preview .btn-primary');
  await confirm.waitFor();
  await page.locator('#ai-import-text').press('End');
  await page.locator('#ai-import-text').press('Space');
  const gone = await confirm.count() === 0;
  await page.getByRole('button', { name: '預覽' }).click();
  await confirm.dblclick();
  const after = await settledCount(page, '/api/expenses', before + 1);
  const go = page.getByRole('button', { name: '看收支' });
  await go.waitFor(); // the second tap must not land on it
  const said = await page.locator('body').innerText();
  await go.click();
  await page.locator('#tab-expenses').waitFor({ timeout: 10000 }).catch(() => {});
  return [
    [ticked === 'expenses' && back === '‹ 收支', `從收支打開：只勾收支，返回也是回收支（${ticked}、${back}）`],
    [gone, '貼上就自動預覽；之後改了文字，舊的預覽不能再按確認'],
    [after === before + 1, `連按兩下只匯入一次（${before} → ${after}）`],
    [said.includes('已匯入收支 1 筆') && await page.locator('#tab-expenses').isVisible(), '說明匯入幾筆，可以直接去看'],
  ];
});

await flow('設定', async (page) => {
  await acceptConfirms(page);
  await page.evaluate(() => fw.goToTab('settings'));
  await settled(page);
  const checks = page.locator('#data-check-list');
  await checks.getByText('項沒問題').waitFor({ timeout: 20000 });
  const okHidden = await checks.locator('.check-ok').first().isHidden();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  // 其他資產: the form comes and goes
  await page.locator('#tab-settings').getByRole('button', { name: '＋ 新增' }).click();
  await page.fill('#other-form [name=other_name]', '車子');
  await page.fill('#other-form [name=other_value]', '300000+50000');
  await page.locator('#other-form [type=submit]').click();
  await page.locator('#other-list', { hasText: '車子' }).waitFor();
  const other = [await page.locator('#other-list').innerText(), await page.locator('#other-form').isHidden(), await page.locator('#other-include-row').isVisible()];
  // 起算日: a year being typed isn't saved, the finished date is
  const start = () => page.evaluate(async () => (await fw.api('/api/settings')).perf_start_date || '');
  await page.fill('#perf-start-date', '0202-03-04');
  await page.waitForTimeout(1000);
  const half = await start();
  await page.fill('#perf-start-date', '2025-03-04');
  await page.locator('#perf-start-clear').waitFor({ timeout: 10000 });
  const full = await start();
  // 顯示: remembered
  await page.locator('#tab-settings').getByRole('radio', { name: '大', exact: true }).click();
  await page.locator('#tab-settings').getByRole('radio', { name: '紅漲綠跌' }).click();
  await reloadApp(page);
  const look = await page.evaluate(() => [document.documentElement.dataset.font === 'l', document.documentElement.dataset.updown].join());
  // 備份 → 還原
  const before = await count(page, '/api/expenses');
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#tab-settings').getByRole('button', { name: '下載', exact: true }).click()]);
  const path = await file.path();
  await page.evaluate(async () => { const [e] = await fw.api('/api/expenses'); await fw.api(`/api/expenses/${e.id}`, { method: 'DELETE' }); });
  await page.setInputFiles('#backup-file', { name: 'backup.json', mimeType: 'application/json', buffer: await readFile(path) });
  await page.getByRole('button', { name: '還原勾選的類別' }).click();
  await page.fill('#confirm-word', '還原');
  await page.locator('#modal [type=submit]').click();
  const after = await settledCount(page, '/api/expenses', before);
  await page.setInputFiles('#backup-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('oops') });
  await page.locator('#backup-preview', { hasText: '備份檔' }).waitFor({ timeout: 10000 }).catch(() => {});
  const bad = await page.locator('#backup-preview').innerText();
  return [
    [okHidden, `沒問題的檢查收成一行（整頁 ${height}px）`],
    [/350,000/.test(other[0]) && other[1] && other[2], '其他資產按「新增」才出現表單，金額可以打算式，存好收起來'],
    [half === '' && full === '2025-03-04', `起算日打完才存，打到一半的年份不會存（${half || '沒存'} → ${full}）`],
    [look === 'true,red-up', `字體和漲跌顏色重新整理後還在（${look}）`],
    [after === before, `下載備份、刪一筆、還原後回到原本的筆數（${after}／${before}）`],
    [bad.includes('不是本網站的備份檔'), '選錯檔案會說明'],
  ];
});

/** The fixture with two years of 2330 closes in the cache. */
function withCloses() {
  const data = buildFixture();
  const cost = 580;
  data.cache.price_history = Array.from({ length: 700 }, (_, i) => {
    const date = new Date(Date.now() - (699 - i) * 864e5).toISOString().slice(0, 10);
    return { symbol: '2330.TW', date, close: cost + i * 0.6, adj_close: cost + i * 0.6 };
  });
  return data;
}

await flow('走勢圖：滑動看數字、放大、點名稱隱藏；每月長條可以點', async (page) => {
  await page.waitForFunction(() => fw.charts.get('chart-asset-trend')?.spec.dates.length > 100); // 每月快照先頂著，等每天的資料
  const read = (id) => page.locator(`#${id} .chart-read`).innerText();
  const last = await read('chart-asset-trend');
  const all = page.locator('#chart-asset-trend .chart-all');
  await page.evaluate(() => document.getElementById('chart-asset-trend').scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await page.locator('#chart-asset-trend .chart-plot').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const y = box.y + 100;
  const touch = (type, ...xs) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ x: box.x + x, y, id })) });
  await touch('touchStart', 60);
  for (let x = 70; x <= 130; x += 10) await touch('touchMove', x);
  await touch('touchEnd');
  const slid = await read('chart-asset-trend');
  await touch('touchStart', 130, 170);
  for (let d = 10; d <= 80; d += 10) await touch('touchMove', 130 - d, 170 + d);
  await touch('touchEnd');
  await all.waitFor();
  await all.tap();
  await all.waitFor({ state: 'hidden' });
  await page.touchscreen.tap(3, box.y - 100);
  const back = await read('chart-asset-trend');
  await page.evaluate(() => fw.goToTab('stocks', 'performance'));
  await settled(page);
  const tw = page.locator('#chart-perf button[data-line="台股"]');
  await tw.tap();
  const off = await tw.getAttribute('aria-pressed');
  await page.evaluate(() => fw.renderPerf());
  await page.getByRole('radio', { name: '報酬率' }).waitFor();
  const still = await tw.getAttribute('aria-pressed');
  await page.evaluate(() => fw.goToTab('expenses'));
  await settled(page);
  await page.locator('#chart-exp-monthly [data-month="1"]').tap();
  const month = await page.locator('#exp-month-filter').inputValue();
  return [
    [slid !== last && slid.includes('NT$'), `手指滑過去，上面的數字跟著變（${slid.replace(/\s+/g, ' ').slice(0, 30)}）`],
    [true, '兩指放大後有「看全部」，按了回到全部'],
    [back === last, '點別的地方，回到最新的數字'],
    [off === 'false' && still === 'false', '點名稱藏起那條線，重畫後還是藏著'],
    [month === '1', '點長條，換到那個月'],
  ];
}, { width: 390, touch: true });

await flow('個股的走勢圖：買賣點、均價', async (page) => {
  await page.evaluate(() => fw.openStockModal('2330.TW'));
  await page.waitForFunction(() => fw.charts.get('chart-stock')?.spec);
  await page.evaluate(() => document.getElementById('stock-modal-chart').scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await page.locator('#chart-stock .chart-plot').boundingBox();
  const x = await page.evaluate(() => { const c = fw.charts.get('chart-stock'); return c.time.logicalToCoordinate(c.spec.marks.find((m) => m.shape === 'down').i); });
  await page.touchscreen.tap(box.x + x - 5, box.y + 80); // a finger next to the arrow
  const read = await page.locator('#chart-stock .chart-read').innerText();
  const unknown = page.locator('#stock-modal-chart');
  await page.evaluate(() => { fw.closeModal('modal-stock'); return fw.openStockModal('9999.TW'); });
  await unknown.waitFor({ state: 'hidden' });
  return [
    [/賣 200 股 @ NT\$950/.test(read), `點箭頭附近，寫出那筆交易（${read.replace(/\s+/g, ' ').slice(0, 40)}）`],
    [/現在的均價\s*NT\$580/.test(read), '有現在的均價'],
    [true, '查不到股價的股票不放空的圖'],
  ];
}, { width: 390, touch: true, data: withCloses() });

await flow('收支：常用項目、每日收支月曆', async (page) => {
  // 早餐每天都一樣、午餐金額不同
  await page.evaluate(async () => {
    for (let n = 0; n < 5; n++) {
      for (const [note, amount] of [['早餐', 60], ['午餐', 100 + n]]) {
        await fw.api('/api/expenses', { method: 'POST', body: JSON.stringify({ type: 'expense', amount, currency: 'TWD', category: '飲食', date: fw.daysAgoStr(n), note }) });
      }
    }
    fw.goToTab('expenses');
  });
  const before = await count(page, '/api/expenses');
  await page.locator('#exp-cal .cal-day').first().waitFor();
  await settled(page);
  const today = page.locator('#exp-cal .cal-day.today');
  await today.tap();
  const detail = page.locator('#exp-cal-detail');
  const listed = await detail.innerText();
  await page.locator('#exp-cal-add').tap();
  const chips = page.locator('#expense-usual-chips .cat-chip');
  await chips.filter({ hasText: '午餐' }).tap();
  const lunch = await page.evaluate(() => [fw.expField('amount').value, fw.expField('note').value, document.activeElement.id].join());
  await chips.filter({ hasText: '早餐' }).tap();
  const breakfast = await page.evaluate(() => [fw.expField('amount').value, fw.expField('note').value, fw.chosenCategory(), fw.expField('date').value === fw.todayStr()].join());
  await page.locator('#expense-form .form-actions [type=submit]').first().tap();
  await page.waitForFunction(() => document.querySelectorAll('#exp-cal-detail .exp-row').length >= 3);
  const after = await count(page, '/api/expenses');
  const oneLine = await page.evaluate(() => {
    const top = (r, s) => r.querySelector(s).getBoundingClientRect().top;
    return [...document.querySelectorAll('#exp-cal-detail .exp-row, #exp-recent-detail .exp-row')]
      .every((r) => !r.querySelector('.sel-box') && Math.abs(top(r, '.e-cat') - top(r, '.e-amt')) < 20);
  });
  await page.locator('#exp-cal-detail .exp-row').first().tap();
  const editing = await page.locator('#expense-usual').isHidden();
  await page.evaluate(() => { fw.closeModal('modal-expense'); document.getElementById('exp-month-filter').value = '0'; fw.renderExpensePage(); });
  return [
    [/早餐/.test(listed) && /午餐/.test(listed), '點月曆的一天，下面列出那天的紀錄'],
    [lunch === ',午餐,expense-amount', '金額不固定的：填好備註，游標停在金額'],
    [breakfast === '60,早餐,飲食,true', '固定的：整筆填好，日期不變'],
    [after === before + 1, '存一筆，月曆跟著更新'],
    [oneLine, '月曆、最近 7 天：沒有勾選框，分類跟金額同一行'],
    [editing, '編輯舊紀錄時不顯示常用'],
    [await page.locator('#exp-cal-card').isHidden(), '看全年時沒有月曆'],
  ];
}, { width: 390, touch: true });

await flow('代管帳戶', async (page) => {
  await acceptConfirms(page);
  await page.evaluate(() => fw.goToTab('managed'));
  await settled(page);
  const view = page.locator('#tab-managed');
  await page.locator('#mng-chart-box').waitFor({ timeout: 20000 });
  const get = (path) => page.evaluate((p) => fw.api(`/api/managed/accounts/${p}`), path);
  const [s, h] = [await get('1/summary'), await get('1/history')];
  const noButton = await view.getByText('記錄當前快照').count();
  const old = await page.locator('#mng-snapshots-card summary').innerText();
  // 記交易: the same window as 股票 › 交易, writing to this account
  const own = await count(page, '/api/transactions');
  await page.getByRole('button', { name: '+ 記交易' }).click();
  await page.fill('#tx-form [name=symbol]', '2330');
  await page.fill('#tx-form [name=shares]', '10');
  await page.fill('#tx-form [name=price]', '1000');
  const title = await page.locator('#tx-modal-title').innerText();
  await page.locator('#tx-form [type=submit]:visible, .modal-header-save:visible').first().click();
  await page.locator('#mng-holdings tr[data-symbol="2330.TW"]').waitFor();
  const bought = (await get('1/summary')).account.cash_twd;
  // a row opens the trade; deleting it gives the cash back
  await page.locator('#mng-trades tr', { hasText: '2330' }).click();
  await page.locator('#tx-delete-btn').click();
  await page.locator('#mng-holdings tr[data-symbol="2330.TW"]').waitFor({ state: 'detached' });
  const back = (await get('1/summary')).account.cash_twd;
  // 存入
  await view.getByRole('button', { name: '存入', exact: true }).click();
  await page.fill('#managed-cash-form [name=amount]', '1000+500');
  await page.locator('#managed-cash-submit-btn').click();
  await page.locator('#mng-moves', { hasText: '1,500' }).waitFor();
  const total = (await get('1/summary')).total_value_twd;
  // a second account: picked from the bar, then deleted by typing
  await view.getByRole('button', { name: '新增帳戶' }).click();
  await page.fill('#managed-account-form [name=name]', '媽媽');
  await page.fill('#managed-account-form [name=cash_twd]', '8000');
  await page.locator('#managed-account-form [type=submit]').click();
  await view.getByRole('radio', { name: '媽媽' }).waitFor();
  await page.waitForFunction(() => document.getElementById('mng-total').textContent.includes('8,000'));
  await page.waitForFunction(() => document.getElementById('mng-chart-note').textContent !== '計算中…', null, { timeout: 15000 }); // 走勢比數字晚出來
  const empty = await page.locator('#mng-chart-note').innerText();
  await view.getByRole('button', { name: '編輯帳戶' }).click();
  await page.locator('#managed-account-delete-btn').click();
  await page.fill('#confirm-word', '刪除');
  await page.locator('#modal [type=submit]').click();
  await page.waitForFunction(() => document.getElementById('mng-title').textContent.includes('弟弟'));
  // the trade window is your own again afterwards
  await page.evaluate(() => { fw.goToTab('stocks', 'transactions'); fw.openTxModal(); });
  const ownTitle = await page.locator('#tx-modal-title').innerText();
  return [
    [noButton === 0 && old.includes('1 筆'), `不用手動記快照，以前記的還在（${old.trim()}）`],
    [h.total.at(-1) === Math.round(s.total_value_twd) && h.dates.length > 300, `走勢從第一筆算到今天，最後一天等於總價值（${h.dates.length} 天）`],
    [title.includes('弟弟') && bought < 42000 - 10000 && back === 42000, `交易記到這個帳戶，現金含手續費一起扣，刪掉會加回來（${bought} → ${back}）`],
    [await count(page, '/api/transactions') === own && ownTitle === '補登交易', '自己的交易不受影響'],
    [Math.round(total - s.total_value_twd) === 1500, '存入可以打算式，總價值跟著變'],
    [empty.includes('明天'), `剛開的帳戶說明走勢什麼時候會有（${empty}）`],
    [(await page.evaluate(() => fw.api('/api/managed/accounts'))).length === 1, '刪除帳戶要打字確認，只刪那一個'],
  ];
});

await browser.close();
server.close();
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
