// index.html 的載入順序，以及發布的檔案（tools/build.mjs）：該有的都在、名稱沒被改掉、版本對得上。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { CSS, SCRIPT, build, takeTags } from '../tools/build.mjs';
import { PAGE_SCRIPTS, STYLES } from './sources.mjs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const inOrder = (group) => assert.deepEqual(group, [...group].sort());

test('index.html loads every js/ui and js/pages script, shared ones first and app.js after them', () => {
  const loaded = takeTags(index, SCRIPT, '').files;
  for (const [f] of PAGE_SCRIPTS) assert.ok(loaded.includes(f), `${f} is not loaded by index.html`);
  inOrder(loaded.map((f) => (f.startsWith('js/ui/') ? 0 : f.startsWith('js/pages/') ? 1 : 2)));
});

test('index.html loads every stylesheet: base first, the pages after the shared ones, touch.css last', () => {
  const loaded = takeTags(index, CSS, '').files;
  for (const [f] of STYLES) if (f !== 'css/legal.css') assert.ok(loaded.includes(f), `${f} is not loaded by index.html`);
  inOrder(loaded.map((f) => (f === 'css/base.css' ? 0 : f === 'css/touch.css' ? 3 : f.startsWith('css/pages/') ? 2 : 1)));
});

const out = mkdtempSync(join(tmpdir(), 'fw-build-'));
after(() => rmSync(out, { recursive: true, force: true }));
const id = await build(out);
const built = (f) => readFileSync(join(out, f), 'utf8');

test('build: every local file the pages and sw.js name is there, nothing points at the sources', () => {
  for (const page of readdirSync(out).filter((f) => f.endsWith('.html'))) {
    for (const [, url] of built(page).matchAll(/(?:src|href)="(?!https?:|#|\.\/"|mailto:)([^"$]+)"/g)) {
      assert.ok(existsSync(join(out, url.split('?')[0])), `${page}: ${url}`);
      assert.doesNotMatch(url, /^(?:css|js)\//, page);
    }
  }
  const shell = built('sw.js').match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for (const [url] of built('app.js').matchAll(/vendor\/[\w.-]+\.js/g)) assert.ok(shell.includes(`'${url}'`), `sw.js doesn't keep ${url}`);
  for (const [, url] of shell.matchAll(/['`]([^'`]+)['`]/g)) assert.ok(existsSync(join(out, url.split('?')[0])), `sw.js: ${url}`);
});

test('build: index.html and sw.js carry the same version, and the page asks for the files sw.js keeps', () => {
  assert.match(built('index.html'), new RegExp(`<html[^>]* data-build="${id}"`));
  assert.ok(built('sw.js').includes(`const BUILD = '${id}'`));
  for (const f of ['app.css', 'app.js', 'main.js']) assert.ok(built('index.html').includes(`"${f}?v=${id}"`), f);
  for (const f of readdirSync(out).filter((f) => /\.(html|js|css)$/.test(f))) assert.ok(!built(f).includes('@BUILD@'), f);
});

test('build: app.js reloadClean clears the caches sw.js makes', () => {
  assert.ok(built('app.js').includes(built('sw.js').match(/const PREFIX = '([^']+)'/)[1]));
});

test('build: app.js keeps every top-level name (onclick and other scripts use them)', () => {
  new vm.Script(built('app.js')); // still a classic script
  for (const [file, src] of PAGE_SCRIPTS) {
    for (const [, name] of src.matchAll(/^(?:async )?(?:function\*?|const|let|class) ([\w$]+)/gm)) {
      assert.match(built('app.js'), new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}(?![\\w$])`), `${file}: ${name}`);
    }
  }
});

test('build: the same sources give the same version', async () => {
  assert.equal(await build(out), id);
});
