// 設計 token 的文字顏色要過 WCAG AA（一般字 4.5:1）：在頁面底色、卡片、輸入框（三層底色）上都要。
// 改 css/style.css 的 :root（換主題色）時這裡會擋。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
const root = css.slice(css.indexOf(':root {'), css.indexOf('\n}', css.indexOf(':root {')));
const token = (name) => {
  const m = root.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\b`, 'i'));
  assert.ok(m, `找不到 --${name}（要寫成 #rrggbb）`);
  return m[1];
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

test('*-rgb 和同名的 #rrggbb 是同一個顏色（rgba() 半透明底用的）', () => {
  for (const name of ['accent', 'green', 'red', 'yellow']) {
    const m = root.match(new RegExp(`--${name}-rgb:\\s*([0-9, ]+);`));
    assert.ok(m, `找不到 --${name}-rgb`);
    assert.equal(m[1].trim(), hexToRgb(token(name)), `--${name}-rgb 和 --${name} 不一致`);
  }
});

test('樣式表裡沒有寫死舊主題的顏色（改用 token）', () => {
  const body = css.slice(css.indexOf('\n}', css.indexOf(':root {')));
  for (const old of ['#4e8cff', '#34d399', '#f87171', '#fbbf24', '#0f1724', '#1e2a3a', 'color: #fff']) {
    assert.ok(!body.toLowerCase().includes(old), `還有 ${old}`);
  }
});
