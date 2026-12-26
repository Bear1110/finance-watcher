import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

// sw.js precaches SHELL with cache.addAll, which fails the whole install if one file is missing.
const root = new URL('../', import.meta.url);
const shell = [...readFileSync(new URL('sw.js', root), 'utf8').match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('sw.js SHELL: every entry exists', () => {
  for (const f of shell.filter((f) => f !== './')) assert.ok(existsSync(new URL(f, root)), `${f} is in SHELL but missing`);
});

test('sw.js SHELL: lists every script', () => {
  const scripts = ['js', 'js/ui', 'js/pages', 'js/cloud', 'js/server'].flatMap((d) =>
    readdirSync(new URL(d, root)).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`));
  for (const f of scripts) assert.ok(shell.includes(f), `${f} is missing from SHELL`);
});

test('index.html loads every js/ui and js/pages script, shared ones first and app.js after them', () => {
  const loaded = [...readFileSync(new URL('index.html', root), 'utf8').matchAll(/<script src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
  for (const d of ['js/ui', 'js/pages']) {
    for (const f of readdirSync(new URL(d, root))) assert.ok(loaded.includes(`${d}/${f}`), `${d}/${f} is not loaded by index.html`);
  }
  const group = loaded.map((f) => (f.startsWith('js/ui/') ? 0 : f.startsWith('js/pages/') ? 1 : 2));
  assert.deepEqual(group, [...group].sort(), 'order: js/ui, js/pages, then app.js');
});
