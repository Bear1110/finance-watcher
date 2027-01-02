import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE_SCRIPTS, STYLES } from './sources.mjs';
import { GETTING_STARTED } from '../js/ui/getting-started.js';

// This site's own UI rules, over index.html and the HTML that the page scripts build (the ones every site shares: ui.test.mjs).
const root = new URL('../', import.meta.url);
const sources = [['index.html', readFileSync(new URL('index.html', root), 'utf8')], ...PAGE_SCRIPTS];
const lineOf = (src, i) => src.slice(0, i).split('\n').length;

test('UI: header buttons go secondary → primary, one primary per card at most, on the right', () => {
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/^( *)<div class="header-actions[^>]*>(?:\n([\s\S]*?)^\1<\/div>|(.+)<\/div>)/gm)) {
      const at = [...(m[2] ?? m[3]).matchAll(/<button\b[^>]*class="btn ([^"]*)"/g)].map((b) => b[1].includes('btn-primary'));
      assert.ok(!at.slice(0, -1).includes(true), `${file}:${lineOf(src, m.index)} .btn-primary must be the last button of .header-actions, and the only one`);
    }
  }
});

test('UI: dialogs written in index.html open with openForm (js/ui/controls.js: clears last time\'s typed-sum results first)', () => {
  for (const [file, src] of PAGE_SCRIPTS) {
    if (file === 'js/ui/controls.js') continue;
    const m = src.match(/\bopenDialog\(|\.showModal\(/);
    assert.ok(!m, `${file}:${m && lineOf(src, m.index)} ${m?.[0]}: use openForm(id) from js/ui/controls.js`);
  }
});

test('UI: numbers are written with fmtTWD / fmtPL / fmtPct / fmtNum (js/ui/core.js: they hide amounts in privacy mode)', () => {
  for (const [file, src] of PAGE_SCRIPTS) {
    for (const m of src.matchAll(/(new Date\([^)]*\))?\.toLocaleString\(/g)) {
      assert.ok(m[1] || file === 'js/ui/core.js', `${file}:${lineOf(src, m.index)} toLocaleString: use a fmt… function from js/ui/core.js`);
    }
  }
});

test('UI: the focus ring stays (only fields, which have a border and glow of their own, go without)', () => {
  for (const [file, css] of STYLES) {
    if (file === 'css/style.css') continue; // the template's
    for (const m of css.matchAll(/([^{}]*)\{[^{}]*\boutline:\s*(?:none|0)\b/g)) {
      assert.equal(m[1].trim().split('\n').at(-1), ':is(input, select, textarea):focus-visible', `${file}:${lineOf(css, m.index)} outline: none: use var(--focus-outline), with a negative outline-offset inside a box that clips`);
    }
  }
});

test('every tour step points at something on the page (data-tour in index.html)', () => {
  const html = sources[0][1];
  const targets = [...PAGE_SCRIPTS.find(([f]) => f === 'js/tour.js')[1].matchAll(/^ {4}target: '([\w-]+)'/gm)].map((m) => m[1]);
  assert.ok(targets.length);
  for (const t of targets) assert.ok(html.includes(`data-tour="${t}"`), `js/tour.js: nothing in index.html has data-tour="${t}"`);
});

test('the tour only opens from 設定 (first visit is 總覽\'s 開始使用) and suggests the same order as 開始使用', () => {
  const tour = PAGE_SCRIPTS.find(([f]) => f === 'js/tour.js')[1];
  assert.ok(!/DOMContentLoaded|tourSeen/.test(tour),
    'js/tour.js: don\'t start the tour by itself; 開始使用 on 總覽 guides a first visit, the tour opens from 設定 (data-action="start-tour")');
  const order = GETTING_STARTED.map((s) => s.key);
  const inTour = [...tour.matchAll(/^ {4}gs: '(\w+)'/gm)].map((m) => m[1]);
  assert.deepEqual(inTour, order, 'js/tour.js: the steps marked gs come in the order of GETTING_STARTED (js/ui/getting-started.js)');
});

test('UI: money fields take typed sums (data-calc); shares, prices, rates and % stay plain numbers', () => {
  const src = readFileSync(new URL('index.html', root), 'utf8');
  const money = /name="(amount|withheld|fee|tax|avg_cost|cash_\w+|other_value|stock_\w+_value|total_asset\w*)"/;
  for (const m of src.matchAll(/<input[^>]*>/g)) {
    if (!money.test(m[0]) || /type="(hidden|checkbox)"/.test(m[0])) continue;
    assert.ok(/data-calc/.test(m[0]) && !/type="number"/.test(m[0]),
      `index.html:${lineOf(src, m.index)} money field: use <input data-calc> (not type="number"): ${m[0].slice(0, 80)}`);
  }
});

test('UI: forms that save go through guardSubmit (a double tap or Enter twice saves once)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const guarded = new Set(PAGE_SCRIPTS.flatMap(([, src]) => [...src.matchAll(/'([\w-]+)': \(el, e\) => guardSubmit\(e\.target, \(\) => submit\w+\(e\)\)/g)].map((m) => m[1])));
  for (const m of html.matchAll(/<form\b[^>]*>/g)) {
    const name = m[0].match(/data-submit="([^"]*)"/)?.[1];
    if (!name) continue;
    assert.ok(guarded.has(name), `index.html: ${m[0].slice(0, 80)} — register onAction({ '${name}': (el, e) => guardSubmit(e.target, () => submitX(e)) }) (js/ui.js)`);
  }
});
