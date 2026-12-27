// 產生要發布的網站：node tools/build.mjs [輸出資料夾，預設 dist]（GitHub Actions 發布前會跑，見 .github/workflows/site.yml）
// 原始檔拆得很細，直接發布的話瀏覽器開一次要拿將近一百個檔；這裡依各頁面 HTML 寫的順序合併、壓縮成
// 幾個檔，並把版本（內容的雜湊）寫進 HTML 和 sw.js。原始檔本身不用建置就能在本機開。

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LEGAL = ['privacy.html', 'privacy-en.html', 'terms.html', 'terms-en.html'];
const STAMP = '/* @BUILD@ */\n'; // sw.js 靠這行確認拿到的是這一版
const MINIFY = { minify: true, charset: 'utf8', legalComments: 'none' };

export const CSS = /<link rel="stylesheet" href="(css\/[^"]+)">/g;
export const SCRIPT = /<script src="(js\/[^"]+)"><\/script>/g;
const MODULE = '<script type="module" src="js/main.js"></script>';

/** The local files a page loads with `re`, in order, and the page with those tags replaced by one `tag`. */
export function takeTags(html, re, tag) {
  const files = [...html.matchAll(re)].map((m) => m[1]);
  let first = true;
  return { files, html: html.replace(re, () => (first ? ((first = false), tag) : '')).replace(/\n(?:[ \t]*\n){2,}/g, '\n\n') };
}

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`build：找不到（或不只一個）${from}`);
  return text.replace(from, () => to);
}

/** Builds the site into `out` (emptied first). Returns the build id. */
export async function build(out, root = ROOT) {
  const read = (f) => readFile(join(root, f), 'utf8');
  const minify = async (files, loader) => {
    const source = (await Promise.all(files.map(read))).join('\n');
    return STAMP + (await esbuild.transform(source, { ...MINIFY, loader })).code;
  };

  // 畫面程式是一般 script，HTML 的 onclick 直接叫名稱：只接在一起壓縮，不能包成模組（最上層的名稱會被改掉）
  const css = takeTags(await read('index.html'), CSS, '<link rel="stylesheet" href="app.css?v=@BUILD@">');
  const app = takeTags(css.html, SCRIPT, '<script src="app.js?v=@BUILD@"></script>');
  const files = {
    'app.css': await minify(css.files, 'css'),
    'app.js': await minify(app.files, 'js'),
    'main.js': STAMP + (await esbuild.build({ ...MINIFY, entryPoints: [join(root, 'js/main.js')], bundle: true, format: 'esm', write: false })).outputFiles[0].text,
    'index.html': replaceOnce(replaceOnce(app.html, MODULE, '<script type="module" src="main.js?v=@BUILD@"></script>'),
      '<html lang="zh-TW">', '<html lang="zh-TW" data-build="@BUILD@">'),
    'sw.js': await read('sw.js'),
  };
  for (const page of LEGAL) {
    const { files: sheets, html } = takeTags(await read(page), CSS, '<link rel="stylesheet" href="legal.css?v=@BUILD@">');
    const css = await minify(sheets, 'css');
    if ((files['legal.css'] ??= css) !== css) throw new Error(`build：${page} 用的樣式檔跟其他法務頁不同`);
    files[page] = html;
  }

  const icons = (await readdir(join(root, 'icons'))).filter((f) => f.endsWith('.png')).map((f) => `icons/${f}`);
  const vendor = (await readdir(join(root, 'vendor'))).map((f) => `vendor/${f}`); // 別人的程式庫：已經壓縮過，檔名有版本
  const copies = ['manifest.webmanifest', ...icons, ...vendor];
  const hash = createHash('sha256');
  for (const [name, text] of Object.entries(files)) hash.update(name).update(text);
  for (const f of copies) hash.update(f).update(await readFile(join(root, f)));
  const id = hash.digest('hex').slice(0, 10);

  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(out, name), text.replaceAll('@BUILD@', id));
  }
  for (const f of copies) await cp(join(root, f), join(out, f));
  return id;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] || join(ROOT, 'dist'));
  console.log(`${out}（版本 ${await build(out)}）`);
}
