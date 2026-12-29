// 設計 token 的文字顏色要過 WCAG AA（一般字 4.5:1）：在頁面底色、卡片、輸入框（三層底色）上都要。
// 改 css/site.css 的 :root（換主題色）時這裡會擋。token 先看範本 css/style.css 的 :root，再被 site.css 的 :root 蓋過。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE_SCRIPTS, STYLES } from './sources.mjs';

const read = (f) => readFileSync(new URL(`../css/${f}`, import.meta.url), 'utf8');
// 只取最外層的 :root { }（不含 @supports 裡的備援、:root[data-updown] 這種變體）
const rootOf = (css) => [...css.matchAll(/(?:^|\n):root\s*\{([^}]*)\}/g)].map((m) => m[1]).join('\n');
const root = rootOf(read('style.css')) + '\n' + rootOf(read('site.css'));
const token = (name, seen = []) => {
  const all = [...root.matchAll(new RegExp(`--${name}:\\s*([^;}]+)`, 'gi'))];
  assert.ok(all.length, `找不到 --${name}`);
  const v = all.at(-1)[1].trim();
  const ref = v.match(/^var\(--([\w-]+)\)$/);
  if (ref && !seen.includes(ref[1])) return token(ref[1], [...seen, name]);
  assert.match(v, /^#[0-9a-f]{6}$/i, `--${name} 要寫成 #rrggbb（現在是 ${v}）`);
  return v;
};
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');

test('文字顏色在頁面、卡片、輸入框三層底色上都過 4.5:1', () => {
  for (const bg of ['bg-primary', 'bg-card', 'bg-input']) {
    for (const fg of ['text-primary', 'text-secondary', 'text-muted', 'text-heading', 'accent', 'green', 'red', 'yellow', 'series-expense']) {
      const r = ratio(token(fg), token(bg));
      assert.ok(r >= 4.5, `--${fg} 在 --${bg} 上只有 ${r.toFixed(2)}:1`);
    }
  }
});

test('實心按鈕上的字過 4.5:1', () => {
  const pairs = [['on-accent-fill', 'accent-fill'], ['on-accent-fill', 'accent-fill-hover'], ['accent-on-tint', 'accent-tint'], ['accent-on-tint', 'accent-tint-hover'],
    ['on-status-fill', 'green'], ['on-status-fill', 'red']];
  for (const [fg, bg] of pairs) {
    const r = ratio(token(fg), token(bg));
    assert.ok(r >= 4.5, `--${fg} 在 --${bg} 上只有 ${r.toFixed(2)}:1`);
  }
});

test('網址列／啟動畫面的底色（theme-color）跟頁面底色 --bg-primary 一樣', () => {
  const bg = token('bg-primary').toLowerCase();
  for (const f of ['index.html', 'privacy.html', 'terms.html', 'privacy-en.html', 'terms-en.html']) {
    const m = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').match(/name="theme-color" content="(#[0-9a-f]{6})"/i);
    assert.equal(m?.[1].toLowerCase(), bg, `${f} 的 theme-color`);
  }
  const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.theme_color.toLowerCase(), bg);
  assert.equal(manifest.background_color.toLowerCase(), bg);
});

test('樣式表和畫面程式沒有寫死舊主題的顏色（改用 token、cssVar）', () => {
  for (const old of ['#4e8cff', '#34d399', '#f87171', '#fbbf24', '#0f1724', '#1e2a3a', '#8a9ab5', 'color: #fff', '-rgb)']) {
    for (const [file, src] of STYLES) assert.ok(!src.replace(/(?:^|\n):root\s*\{[^}]*\}/g, '').toLowerCase().includes(old), `${file} 還有 ${old}`);
    for (const [file, src] of PAGE_SCRIPTS) assert.ok(!src.toLowerCase().includes(old), `${file} 還有 ${old}`);
  }
});

test('native controls (date picker icon and popup, select menus, scrollbars) are told the theme is dark', () => {
  assert.match(root, /color-scheme:\s*dark/, ':root needs color-scheme: dark, or the date picker icon is drawn black on the dark field');
});
