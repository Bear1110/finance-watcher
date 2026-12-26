// 股利所得 (54C) can be taxed two ways, the whole 申報戶 picking one (所得稅法 15 條):
// - 合併計稅: added to the other income; 8.5% of it comes off the tax, up to NT$ 80,000 (the excess is refunded)
// - 分開計稅 (分離課稅): 28%, apart from the rest
// Which one costs less for a salary, and from how much 股利所得 the other one does. A rough estimate:
// single, no dependents, 標準扣除額, salary and dividends only.
//
// 規則: https://www.etax.nat.gov.tw/etwmain/tax-info/understanding/tax-q-and-a/national/individual-income-tax/taxation-scope/which-income/YmDoYM2

const CREDIT_RATE = 0.085;
const CREDIT_MAX = 80000;
const SEPARATE_RATE = 0.28;
const RATES = [0.05, 0.12, 0.2, 0.3, 0.4];

/**
 * The amounts are announced for each 所得年度: add a year once 財政部 has announced it (the end of the
 * year before); a year that isn't here gets no estimate, never another year's numbers.
 * `brackets`: the top of the 5% / 12% / 20% / 30% brackets (綜合所得淨額).
 */
const YEARS = {
  // 114 年度: https://blog.104.com.tw/tax-points
  2025: { exemption: 97000, standard: 131000, salary: 218000, brackets: [590000, 1330000, 2660000, 4980000] },
  // 115 年度: https://taxmeow.com.tw/articles/income-tax-brackets-2026/
  2026: { exemption: 101000, standard: 136000, salary: 227000, brackets: [610000, 1380000, 2770000, 5190000] },
};

/** Tax on a 綜合所得淨額 (0 or below: none). */
export function incomeTax(net, brackets) {
  let tax = 0;
  let from = 0;
  RATES.forEach((rate, i) => {
    const to = brackets[i] ?? Infinity;
    if (net > from) tax += (Math.min(net, to) - from) * rate;
    from = to;
  });
  return tax;
}

/**
 * 合併 or 分開計稅 for `dividend` 股利所得 on top of a year's `salary` (TWD):
 * `best`, what each adds to the tax without the dividends (合併 below 0: it takes tax off or is refunded),
 * and `threshold`: 合併 costs less up to this much 股利所得, 分開 above it (0: 分開 from the first dollar).
 * The rates come along for the page's explanation. null for a year without its amounts.
 */
export function dividendTax({ year, salary, dividend }) {
  const t = YEARS[year];
  if (!t) return null;
  const net = Math.max(0, salary - t.salary) - t.exemption - t.standard; // below 0: deductions left for the dividends
  const base = incomeTax(net, t.brackets);
  const combined = (d) => incomeTax(net + d, t.brackets) - base - Math.min(d * CREDIT_RATE, CREDIT_MAX);
  const separate = (d) => d * SEPARATE_RATE;
  // 合併 − 分開 is convex and 0 at 0, and its last slope is 40% − 28%: below 0 up to one crossing, above it after
  const separateWins = (d) => combined(d) > separate(d);
  let lo = 0;
  let hi = 1;
  while (!separateWins(hi)) { lo = hi; hi *= 2; }
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2;
    if (separateWins(mid)) hi = mid; else lo = mid;
  }
  return {
    best: separateWins(dividend) ? 'separate' : 'combined',
    combined: combined(dividend), separate: separate(dividend), threshold: Math.floor(lo),
    credit_pct: CREDIT_RATE * 100, credit_max: CREDIT_MAX, separate_pct: SEPARATE_RATE * 100,
  };
}
