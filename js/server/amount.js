// Reading money amounts people type or paste: "NT$ 120,000", "１２０＋３０", "1200+350.5".
// Shared by the money fields' typed sums (calcInfo for the live result on the page, amountField when
// saving: the same calculation) and AI 匯入 (aiimport.js normAmount). Imports nothing but util.js, so
// the 收支 currencies (whose symbols it strips) are defined here; expenses.js re-exports them.

import { badRequest } from './util.js';

/**
 * Currencies a record can be in (the add/edit dialog lists them in this order; TWD first = default).
 * aliases: other ways people write it, for AI import.
 */
export const EXPENSE_CURRENCIES = [
  { code: 'TWD', flag: '🇹🇼', symbol: 'NT$', name: '台幣', decimals: 0, aliases: ['新台幣', 'ntd', '元'] },
  { code: 'JPY', flag: '🇯🇵', symbol: '¥', name: '日圓', decimals: 0, aliases: ['日幣', '日元', '円'] },
  { code: 'USD', flag: '🇺🇸', symbol: 'US$', name: '美金', decimals: 2, aliases: ['美元'] },
  { code: 'KRW', flag: '🇰🇷', symbol: '₩', name: '韓元', decimals: 0, aliases: ['韓幣', '韓圜'] },
  { code: 'EUR', flag: '🇪🇺', symbol: '€', name: '歐元', decimals: 2, aliases: [] },
  { code: 'HKD', flag: '🇭🇰', symbol: 'HK$', name: '港幣', decimals: 2, aliases: ['港元'] },
  { code: 'THB', flag: '🇹🇭', symbol: '฿', name: '泰銖', decimals: 2, aliases: ['泰幣'] },
  { code: 'CNY', flag: '🇨🇳', symbol: 'CN¥', name: '人民幣', decimals: 2, aliases: ['rmb'] },
];

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Full-width (中文輸入法) letters, digits and signs → ASCII; the full-width space → space. */
export const toHalfWidth = (s) => String(s ?? '')
  .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');

// Currency symbols (longest first, so US$ goes before $) and units
const CURRENCY_JUNK = new RegExp([...EXPENSE_CURRENCIES.map((c) => c.symbol).sort((a, b) => b.length - a.length), '$', '￥', '元', '円']
  .map(escapeRe).join('|'), 'gi');

/** Text without currency symbols / units, half-width: "NT$ 1,200元" → " 1,200". */
export const stripCurrency = (s) => toHalfWidth(s).replace(CURRENCY_JUNK, '');

// A number: commas only as thousands separators (350,5 is not 3505), no leading zeros (2026-01 is a
// date, not 2025), optional decimals. The whole may start with a minus (an old negative balance being
// edited); the caller decides whether a negative result is allowed.
const NUM = String.raw`(?:(?:\d{1,3}(?:,\d{3})+|0|[1-9]\d*)(?:\.\d*)?|\.\d+)`;
const CALC_RE = new RegExp(String.raw`^-?${NUM}(?:[-+*/]${NUM})*$`);
const CALC_TERM = new RegExp(String.raw`(^-?|[-+*/])(${NUM})`, 'g');
const OPEN_RE = /[-+*/]$/;

// Two numbers with only a space between them (120000 35000: a + left out) are not joined into one
const SPACED_NUMS = /[\d.]\s+[\d.]/;
const normCalc = (s) => stripCurrency(s).replace(/\s/g, '')
  .replace(/[−–]/g, '-').replace(/[×xX]/g, '*').replace(/÷/g, '/');

/**
 * A typed sum like "120,000+35000-2*500" → { value: 154000, sum: true, open: false }: + − × ÷ with
 * × ÷ first, no brackets; only the first number may have a sign. Spaces (not between two numbers),
 * full-width characters, ×÷ and currency symbols are fine. value is null when it isn't such a sum (or divides by zero); sum: it has an operator
 * (worth showing the result); open: it ends in an operator (the next term is still being typed).
 */
export function calcInfo(s) {
  const t = normCalc(s);
  const open = OPEN_RE.test(t);
  if (SPACED_NUMS.test(stripCurrency(s)) || !CALC_RE.test(t)) return { value: null, sum: false, open };
  let total = 0, term = 0, n = 0;
  for (const [, op, num] of t.matchAll(CALC_TERM)) {
    const v = Number(num.replace(/,/g, ''));
    n++;
    if (op === '*') term *= v;
    else if (op === '/') term /= v;
    else { total += term; term = op.endsWith('-') ? -v : v; }
  }
  total += term;
  const value = Number.isFinite(total) ? Math.round(total * 1e8) / 1e8 : null; // 0.1+0.2 → 0.3
  return { value, sum: n > 1, open };
}

/** calcInfo's number, or null. */
export const calcExpr = (s) => calcInfo(s).value;

/**
 * A money field of a form that may hold a typed sum (`<input data-calc>`): a number stays as it is
 * (AI 匯入, restore), text goes through calcExpr, empty is 0. An unreadable sum or a negative is a 400
 * naming the field, except a negative equal to `keep`: the stored value of the row being edited (an
 * old negative balance can be saved again as it is, like the form allows).
 */
export function amountField(v, label, keep) {
  const n = v == null || v === '' ? 0 : typeof v === 'number' ? v : calcExpr(v);
  if (n == null) throw badRequest(`${label}看不懂「${v}」：只能用數字和 + − × ÷`);
  if (n < 0 && n !== keep) throw badRequest(`${label}不能是負數（${v}）`);
  return n;
}
