import { test } from 'node:test';
import assert from 'node:assert/strict';
import { incomeTax, dividendTax } from '../js/server/incometax.js';

const at = (salary, dividend, year = 2026) => {
  const r = dividendTax({ year, salary, dividend });
  return { ...r, combined: Math.round(r.combined), separate: Math.round(r.separate) };
};

test('incomeTax: same as rate × 淨額 − 累進差額 of the announced table', () => {
  const b = [610_000, 1_380_000, 2_770_000, 5_190_000];
  for (const [net, rate, less] of [[500_000, 0.05, 0], [1_000_000, 0.12, 42_700], [2_000_000, 0.2, 153_100], [4_000_000, 0.3, 430_100], [6_000_000, 0.4, 949_100]]) {
    assert.equal(Math.round(incomeTax(net, b)), Math.round(net * rate - less));
  }
  assert.equal(incomeTax(-5, b), 0);
});

test('dividendTax: 5% bracket: 合併, and the 8.5% credit is more than the tax it adds', () => {
  const r = at(800_000, 100_000); // 淨額 336,000
  assert.deepEqual([r.best, r.combined, r.separate], ['combined', 5_000 - 8_500, 28_000]);
});

test('dividendTax: deductions the salary doesn\'t use up cover the dividends', () => {
  assert.equal(at(0, 200_000).combined, -17_000);
});

test('dividendTax: the credit stops at NT$ 80,000', () => {
  assert.equal(at(4_000_000, 1_000_000).combined, 300_000 - 80_000); // 淨額 3,536,000: 30%
});

test('dividendTax: the threshold is where the better one changes', () => {
  // 30% bracket all the way: 30% × D − 80,000 = 28% × D at 4,000,000, but the 40% one starts at 淨額 5,190,000:
  // 0.3 × 1,654,000 + 0.4 × (D − 1,654,000) − 80,000 = 0.28 × D
  const { threshold } = at(4_000_000, 0);
  assert.ok(Math.abs(threshold - (80_000 + 165_400) / 0.12) <= 1);
  assert.equal(at(4_000_000, threshold - 10).best, 'combined');
  assert.equal(at(4_000_000, threshold + 10).best, 'separate');
});

test('dividendTax: 40% bracket: 分開 from the first dollar', () => {
  const r = at(8_000_000, 50_000);
  assert.deepEqual([r.best, r.threshold], ['separate', 0]);
});

test('dividendTax: each year by its own amounts, none for a year not announced', () => {
  assert.notEqual(at(1_500_000, 0, 2025).threshold, at(1_500_000, 0).threshold);
  assert.equal(dividendTax({ year: 2024, salary: 1_000_000, dividend: 1 }), null);
});
