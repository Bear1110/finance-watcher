// index.html 載入的程式（js/boot.js＋入口模組 js/main.js）與樣式，以及發布的檔案（tools/build.mjs）裡本站自己的規則。
// 共用的部分（版本、sw.js 的 SHELL、模組都包進去）在範本的 test/build.test.mjs。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { build } from '../tools/build.mjs';
import { PAGE_SCRIPTS, STYLES } from './sources.mjs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('index.html loads js/boot.js (a plain script, first) and one module, js/main.js, that imports every js/ui and js/pages file', async () => {
  const scripts = [...index.matchAll(/<script\b[^>]*\bsrc="(js\/[^"]+)"/g)].map((m) => m[0]);
  assert.deepEqual(scripts.map((t) => t.match(/src="([^"]+)"/)[1]), ['js/boot.js', 'js/main.js']);
  assert.match(scripts[1], /type="module"/);
  const { metafile } = await esbuild.build({ entryPoints: [new URL('../js/main.js', import.meta.url).pathname], bundle: true, write: false, metafile: true, format: 'esm' });
  const inputs = Object.keys(metafile.inputs).map((f) => f.slice(f.indexOf('js/')));
  for (const [f] of PAGE_SCRIPTS) if (f !== 'js/boot.js') assert.ok(inputs.includes(f), `js/main.js doesn't import ${f} (directly or through another file)`);
});

test('index.html loads the shared css/style.css first, then css/site.css (every other stylesheet is for the legal pages)', () => {
  const loaded = [...index.matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(loaded, ['css/style.css', 'css/site.css']);
  for (const [f] of STYLES) assert.ok(['css/style.css', 'css/site.css', 'css/legal.css'].includes(f), `${f}: nobody loads it`);
});

const out = mkdtempSync(join(tmpdir(), 'fw-build-'));
after(() => rmSync(out, { recursive: true, force: true }));
const id = await build(out);
const built = (f) => readFileSync(join(out, f), 'utf8');

test('build: every local file the pages and sw.js name is there, nothing points at the sources', () => {
  for (const page of readdirSync(out).filter((f) => f.endsWith('.html'))) {
    for (const [, url] of built(page).matchAll(/(?:src|href)="(?!https?:|#|\.\/"|mailto:)([^"$]+)"/g)) {
      assert.ok(existsSync(join(out, url.split('?')[0])), `${page}: ${url}`);
      if (url.startsWith('js/')) assert.match(url, /\?v=/, `${page}: ${url} has no version`);
    }
  }
  const shell = built('sw.js').match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for (const [url] of built('js/main.js').matchAll(/vendor\/[\w.-]+\.js/g)) assert.ok(shell.includes(`'${url}'`), `sw.js doesn't keep ${url}`);
  for (const [, url] of shell.matchAll(/['`]([^'`]+)['`]/g)) assert.ok(existsSync(join(out, url.split('?')[0])), `sw.js: ${url}`);
});

test('build: index.html and sw.js carry the same version, and the page asks for the files sw.js keeps', () => {
  assert.match(built('index.html'), new RegExp(`<html[^>]* data-build="${id}"`));
  assert.ok(built('sw.js').includes(`const BUILD = '${id}'`));
  for (const f of ['css/style.css', 'css/site.css', 'js/boot.js', 'js/main.js']) assert.ok(built('index.html').includes(`"${f}?v=${id}"`), f);
  for (const f of readdirSync(out, { recursive: true }).filter((f) => /\.(html|js|css)$/.test(f) && !f.startsWith('vendor'))) assert.ok(!built(f).includes('@BUILD@'), f);
});

test('build: js/boot.js reloadClean clears the caches sw.js makes', () => {
  assert.ok(built('js/boot.js').includes(built('sw.js').match(/const PREFIX = '([^']+)'/)[1]));
});

test('build: js/boot.js stays a plain script, js/main.js is one module with nothing left to fetch', () => {
  new vm.Script(built('js/boot.js'));
  assert.doesNotMatch(built('js/main.js'), /^\s*import\b|\bimport\s*\(|from\s*["']\.\.?\//m);
});

test('build: the same sources give the same version', async () => {
  assert.equal(await build(out), id);
});
