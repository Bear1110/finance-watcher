// 沒有 Yahoo 代理時的報價：試算表 quotes 分頁（sheetId 99，config.js 的 QUOTES_TAB）的 GOOGLEFINANCE 公式。
// 不是資料表：需要時才建分頁，一檔一列（代號、Google 的代號、四個公式），之後只讀。
// 用 reze-helper 共用的 js/cloud/sync.js 的 withSheet（目前的試算表）＋ Spreadsheet 的 ensureTab／readRange／writeRanges。

import { QUOTES_TAB } from '../config.js';

const QUOTE_COLUMNS = ['symbol', 'ticker', 'price', 'prev_close', 'name', 'currency'];

/** Yahoo symbol → GOOGLEFINANCE ticker ('' when unsupported). */
export function toGoogleTicker(sym) {
  const m = sym.match(/^([A-Z0-9]+)=X$/);
  if (m) return `CURRENCY:${m[1]}`;
  if (sym.endsWith('.TW')) return `TPE:${sym.slice(0, -3)}`;
  if (sym.endsWith('.TWO')) return `TPEX:${sym.slice(0, -4)}`;
  if (sym.startsWith('^')) return '';
  return sym.replace('-', '.');
}

/**
 * Live quotes from the quotes tab: { yahooSymbol: { price, prevClose, name, currency } }.
 * Symbols not listed yet get a row of formulas first. `wait` is for tests.
 */
export async function sheetQuotes(sheet, token, symbols, { wait = (ms) => new Promise((res) => setTimeout(res, ms)) } = {}) {
  await sheet.ensureTab(token, QUOTES_TAB);
  const r = sheet.tabRange(QUOTES_TAB);
  const read = () => sheet.readRange(token, r);
  let rows = await read();
  const listed = new Set(rows.slice(1).map((x) => String(x[0])));
  const missing = symbols.filter((s) => !listed.has(s) && toGoogleTicker(s));
  if (missing.length || !rows.length) {
    const start = Math.max(rows.length, 1);
    const values = missing.map((s, i) => {
      const n = start + i + 1;
      return [s, toGoogleTicker(s),
        `=IFERROR(GOOGLEFINANCE(B${n},"price"),"")`,
        `=IFERROR(GOOGLEFINANCE(B${n},"closeyest"),"")`,
        `=IFERROR(GOOGLEFINANCE(B${n},"name"),"")`,
        `=IFERROR(GOOGLEFINANCE(B${n},"currency"),"")`];
    });
    await sheet.writeRanges(token, [{ range: sheet.tabRange(QUOTES_TAB, 'A1'), values: [QUOTE_COLUMNS] },
      ...(values.length ? [{ range: sheet.tabRange(QUOTES_TAB, `A${start + 1}`), values }] : [])], { input: 'USER_ENTERED' });
    rows = await read();
    // Freshly written formulas can still be loading; give them a moment once.
    if (rows.slice(1).some((x) => missing.includes(String(x[0])) && !(Number(x[2]) > 0))) {
      await wait(2000);
      rows = await read();
    }
  }
  const out = {};
  for (const x of rows.slice(1)) {
    const sym = String(x[0] ?? '');
    if (!symbols.includes(sym)) continue;
    const price = Number(x[2]);
    if (!(price > 0)) continue;
    out[sym] = { price, prevClose: Number(x[3]) || 0, name: String(x[4] ?? ''), currency: String(x[5] ?? '') };
  }
  return out;
}
