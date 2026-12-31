// 程式之間誰可以 import 誰（js/ 底下所有檔案的 import）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

const root = new URL('../', import.meta.url);
const files = readdirSync(new URL('js/', root), { recursive: true }).map((f) => `js/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.js'));
const importsBy = (re) => new Map(files.map((f) => [f,
  [...readFileSync(new URL(f, root), 'utf8').matchAll(re)].map((m) => posix.join(posix.dirname(f), m[1]))]));
const imports = importsBy(/^(?:import|export)\b[^'";]*?['"](\.[^'"]+)['"]/gm);
const lazyImports = importsBy(/\bimport\(\s*['"](\.[^'"]+)['"]/g); // 用到才載入：分層照樣要守，但不會有繞圈的問題

/** [誰, 不能 import 什麼, 該怎麼做] */
const LAYERS = [
  [/^js\/server\//, /^js\/(ui|pages)\/|^js\/(ui|app)\.js$/, 'js/server 只算數字，不碰畫面'],
  [/^js\/ui\//, /^js\/pages\/|^js\/app\.js$/, '共用檔不認得各頁：要用的東西搬到 js/ui，要重畫用 js/ui/nav.js 的 reloadPage，要叫某頁做事用它的 data-action 或 document 事件'],
  [/^js\/pages\//, /^js\/app\.js$/, '換頁、重畫用 js/ui/nav.js（go、goToTab、reloadPage）'],
];

test('import 只往下層：頁面 → 共用畫面 → 計算', () => {
  for (const [file, deps] of imports) {
    for (const [from, to, how] of LAYERS) {
      const bad = from.test(file) && [...deps, ...lazyImports.get(file)].find((d) => to.test(d));
      assert.ok(!bad, `${file} import 了 ${bad}：${how}`);
    }
  }
});

test('import 不繞圈（繞圈時最上層的常數可能還沒初始化）', () => {
  const done = new Set();
  const visit = (file, path) => {
    const at = path.indexOf(file);
    assert.equal(at, -1, `${[...path.slice(at), file].join(' → ')}：把兩邊都要用的搬到另一個檔`);
    if (done.has(file)) return;
    for (const d of imports.get(file) ?? []) visit(d, [...path, file]);
    done.add(file);
  };
  for (const file of files) visit(file, []);
});
