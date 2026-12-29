// 事件委派（js/ui/actions.js）：HTML 不寫行內程式（CSP 沒有 'unsafe-inline'），用到的 data-action 等名稱都有登記。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE_SCRIPTS } from './sources.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const PAGES = ['index.html', 'privacy.html', 'privacy-en.html', 'terms.html', 'terms-en.html'];
const sources = [...PAGES.map((f) => [f, read(f)]), ...PAGE_SCRIPTS];
const lineOf = (src, i) => src.slice(0, i).split('\n').length;

test('no inline event handlers or inline <script>, and the CSP allows no inline script', () => {
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/<[a-z][^>]*?\son[a-z]+\s*=/g)) assert.fail(`${file}:${lineOf(src, m.index)} inline handler: use data-action (js/ui/actions.js)`);
    if (file.endsWith('.html')) for (const m of src.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>/g)) assert.fail(`${file}:${lineOf(src, m.index)} inline <script>`);
  }
  const csp = read('index.html').match(/^\s*script-src ('[^;]*);/m)[1];
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

// onAction({ 'name': … }) in the page scripts (and js/boot.js's own two)
const registered = new Map();
for (const [file, src] of PAGE_SCRIPTS) {
  for (const block of src.matchAll(/^onAction\(\{([\s\S]*?)^\}\);/gm)) {
    for (const m of block[1].matchAll(/^\s+'([\w-]+)':/gm)) {
      assert.ok(!registered.has(m[1]), `${file}: data-action「${m[1]}」is already registered in ${registered.get(m[1])}`);
      registered.set(m[1], file);
    }
  }
}
for (const name of ['toggle-privacy', 'reload-clean']) registered.set(name, 'js/boot.js');

test('every data-action / data-change / data-input / data-submit / data-paste / data-keydown name is registered', () => {
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/data-(?:action|change|input|submit|paste|keydown)="([\w-]+)"/g)) {
      assert.ok(registered.has(m[1]), `${file}:${lineOf(src, m.index)} data-*="${m[1]}" has no onAction({ '${m[1]}': … })`);
    }
  }
});

test('every registered name is used somewhere', () => {
  const all = sources.map(([, src]) => src).join('\n');
  for (const [name, file] of registered) {
    const uses = all.split(new RegExp(`["']${name}["']`)).length - 1;
    assert.ok(uses >= 2, `${file}: '${name}' is registered but nothing uses it`);
  }
});
