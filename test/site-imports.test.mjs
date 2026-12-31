// 程式之間誰可以 import 誰（js/ 底下所有檔案的 import）。繞圈的檢查在共用的 imports.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

const root = new URL('../', import.meta.url);
const files = readdirSync(new URL('js/', root), { recursive: true }).map((f) => `js/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.js'));
/** 檔案最上面的 import，加上用到才載入的 import() */
const importsOf = (f) => [...readFileSync(new URL(f, root), 'utf8').matchAll(/^(?:import|export)\b[^'";]*?['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]/gm)]
  .map((m) => posix.join(posix.dirname(f), m[1] ?? m[2]));

/** [誰, 不能 import 什麼, 該怎麼做] */
const LAYERS = [
  [/^js\/server\//, /^js\/(ui|pages)\/|^js\/(ui|app)\.js$/, 'js/server 只算數字，不碰畫面'],
  [/^js\/ui\//, /^js\/pages\/|^js\/app\.js$/, '共用檔不認得各頁：要用的東西搬到 js/ui，要重畫用 js/ui/nav.js 的 reloadPage，要叫某頁做事用它的 data-action 或 document 事件'],
  [/^js\/pages\//, /^js\/app\.js$/, '換頁、重畫用 js/ui/nav.js（go、goToTab、reloadPage）'],
];

test('import 只往下層：頁面 → 共用畫面 → 計算', () => {
  for (const file of files) {
    const deps = importsOf(file);
    for (const [from, to, how] of LAYERS) {
      const bad = from.test(file) && deps.find((d) => to.test(d));
      assert.ok(!bad, `${file} import 了 ${bad}：${how}`);
    }
  }
});
