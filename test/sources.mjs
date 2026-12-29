// The stylesheets and the scripts that draw the page (js/ui, js/pages, js/app.js, js/tour.js, js/boot.js) as [file, source], for the tests that check their HTML.
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const inDir = (d) => readdirSync(new URL(d, root)).map((f) => `${d}/${f}`);
export const PAGE_SCRIPTS = [...inDir('js/ui'), ...inDir('js/pages'), 'js/app.js', 'js/tour.js', 'js/boot.js', 'js/main.js'].map((f) => [f, readFileSync(new URL(f, root), 'utf8')]);
export const STYLES = inDir('css').filter((f) => f.endsWith('.css')).map((f) => [f, readFileSync(new URL(f, root), 'utf8')]);
