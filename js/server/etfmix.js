// ETF 配息組成: Yahoo doesn't say how much of a 台股 ETF payout is 股利所得 (54C) or 利息所得 (5A), the
// only parts the 二代健保 premium and 綜合所得稅 count. The user's own AI looks it up on the fund house's
// site: a prompt with symbols and ex-dates only (no shares or amounts), its JSON reply pasted back,
// previewed, then kept in etf_payout_mix (one row per payout) with the estimated records corrected.
// The rules that use it (taxedIncome, nhiPremium, isPremiumEstimate) are in dividends.js.

import * as db from './db.js';
import { route } from './router.js';
import { badRequest, body, round2 } from './util.js';
import { extractJson, normDate } from './aiimport.js';
import { isTwEtf } from './lots.js';
import { NHI_RATE, NHI_THRESHOLD, incomeParts, isPremiumEstimate, isUnverified, nhiPremium, payoutDate, payoutMixes, queryDividends, taxedIncome } from './dividends.js';

const TABLE = 'etf_payout_mix';
const FORMAT = 'finance-watcher-etf-mix';

const etfPayouts = () => queryDividends('').filter((d) => isTwEtf(d.symbol)).map((d) => ({ ...d, gross: d.amount + (d.withheld || 0) }));
const code = (symbol) => String(symbol ?? '').trim().toUpperCase().replace(/\.(TW|TWO)$/, '');
const keyOf = (symbol, date) => `${code(symbol)}|${date}`;

/**
 * Payouts to look up: this and last year's (their tax returns), `year`'s (the one on screen), older ones
 * only when the premium may apply; and any record that isn't what its 組成 gives. When everything is
 * known (`again`), this and last year's once more: 投信 correct a 組成 weeks after the ex-date.
 */
function payoutsToAsk(year) {
  const since = `${Number(db.today().slice(0, 4)) - 1}-01-01`;
  const mixOf = payoutMixes();
  const all = etfPayouts();
  const recent = (d) => d.date >= since || d.date.startsWith(`${year}-`);
  const missing = all.filter((d) => isUnverified(d, mixOf(d)) || (!mixOf(d) && (recent(d) || d.gross >= NHI_THRESHOLD)));
  return missing.length ? { payouts: missing, again: false } : { payouts: all.filter(recent), again: true };
}

/** The lookup prompt for `payouts`: symbols and dates only. */
export function mixPrompt(payouts) {
  // two records of one payout: one line, by its ex-date if either has it
  const list = new Map([...payouts].sort((a, b) => !!a.ex_date - !!b.ex_date).map((d) => [keyOf(d.symbol, payoutDate(d)),
    `- ${code(d.symbol)}，${payoutDate(d)}（${d.ex_date ? '除息日' : '入帳日；除息日大約在這之前 2 到 6 週'}）`]));
  const example = {
    format: FORMAT,
    payouts: [
      { symbol: '代號', date: 'YYYY-MM-DD', dividend_pct: 12.34, interest_pct: 0, announced: 'YYYY-MM-DD', source: 'https://…' },
      { symbol: '查不到的代號', date: 'YYYY-MM-DD', dividend_pct: null, interest_pct: null, announced: '', source: '' },
    ],
  };
  return `請上網查下面這幾次台股 ETF 配息的「收益分配組成」，我要用來核對二代健保補充保費和報稅金額。

要查的配息：
${[...list.values()].join('\n')}

每一次配息要的欄位：
- dividend_pct：「股利所得」（扣繳代號 54C）占這次配息的百分比。4.79 代表 4.79%，不要寫成 0.0479。
- interest_pct：「利息所得」（國內利息，扣繳代號 5A）占的百分比，沒有就填 0。
- 已實現資本利得、收益平準金、海外所得都不要算進上面兩項。
- announced：這組數字的公告日期。
- source：你看到這組數字的網頁網址。

注意：
- 以投信公司官網、公開資訊觀測站或基金資訊觀測站的公告為準。組成常會在除息後更新，請用**最後更新**的版本，不要用除息前的預估。
- 一定要對到那一次的除息日，不要拿別次配息的比例代替。
- 查不到就把兩個 pct 填 null，不要猜、不要用平均值。
- symbol 和 date 照上面的清單原樣填回。

只回覆一個 JSON code block，不要其他說明：

${JSON.stringify(example, null, 2)}
`;
}

/** 4.79, "4.79", "4.79%" → 4.79; null / "" → null; anything else NaN. */
const pctOf = (v) => (v == null || String(v).trim() === '' ? null : Number(String(v).replace(/[%％\s]/g, '')));

/**
 * The AI's reply against the records: { rows, missing, errors }. A row is one record with its mix, the
 * premium it gives, and the 實收 / 已扣稅費 it would have: only an estimate changes, never an amount
 * the user typed. missing: payouts the AI couldn't find; errors: entries that can't be used.
 */
export function parseMix(text) {
  const data = extractJson(text);
  const list = Array.isArray(data) ? data : data?.payouts;
  if (!Array.isArray(list)) throw badRequest('回覆裡沒有配息組成（payouts）：請貼上 AI 回覆的整段內容');
  const records = new Map();
  for (const d of etfPayouts()) {
    const k = keyOf(d.symbol, payoutDate(d));
    records.set(k, [...(records.get(k) || []), d]);
  }
  const rows = new Map(); // by record id: a payout listed twice keeps the last one
  const missing = [];
  const errors = [];
  for (const raw of list) {
    const date = normDate(raw?.date);
    const label = `${code(raw?.symbol) || '（沒有代號）'} ${date || raw?.date || ''}`.trim();
    const found = records.get(keyOf(raw?.symbol, date));
    if (!found) { errors.push(`${label}：股利紀錄裡沒有這一筆`); continue; }
    const dividend_pct = pctOf(raw.dividend_pct);
    const interest_pct = pctOf(raw.interest_pct) ?? 0;
    if (dividend_pct === null) { missing.push(label); continue; }
    if (![dividend_pct, interest_pct].every((p) => p >= 0 && p <= 100) || dividend_pct + interest_pct > 100.01) {
      errors.push(`${label}：比例不對（股利所得 ${raw.dividend_pct}、利息所得 ${raw.interest_pct}）`);
      continue;
    }
    const mix = {
      date, dividend_pct, interest_pct,
      announced: normDate(raw.announced) || '', source: String(raw.source ?? '').match(/https?:\/\/[^\s)\]"'<>]+/i)?.[0] || '', // also out of a [Markdown](link)
    };
    for (const d of found) {
      const income = taxedIncome(d.symbol, d.gross, mix);
      const premium = Math.round(nhiPremium(income));
      const withheld = isPremiumEstimate(d) ? premium : d.withheld;
      rows.set(d.id, {
        id: d.id, mix: { ...mix, symbol: d.symbol }, gross: d.gross, parts: incomeParts(income, mix), premium,
        before: { amount: d.amount, withheld: d.withheld }, after: { amount: round2(d.gross - withheld), withheld },
        changed: withheld !== d.withheld,
        // 0.05 may be a fraction: 5%, not 0.05%
        doubt: dividend_pct > 0 && dividend_pct < 1,
      });
    }
  }
  if (!rows.size && !missing.length && !errors.length) throw badRequest('回覆裡沒有任何一筆配息');
  return { rows: [...rows.values()], missing, errors, rate_pct: NHI_RATE * 100, threshold: NHI_THRESHOLD };
}

/** What to ask the AI (`year`: the 年度總覽 on screen); `unverified`: records whose 已扣稅費 is a guess. */
route('GET', '/api/dividends/mix', ({ query }) => {
  const { payouts, again } = payoutsToAsk(query.get('year') || '');
  const mixOf = payoutMixes();
  return {
    count: payouts.length, again, unverified: payouts.filter((d) => isUnverified(d, mixOf(d))).length,
    prompt: payouts.length ? mixPrompt(payouts) : '',
  };
});

route('POST', '/api/dividends/mix/parse', (req) => parseMix(body(req).text));

/** Keeps the ticked rows (`ids`) of the pasted reply, all or none. */
route('POST', '/api/dividends/mix/commit', async (req) => {
  const { text, ids = [] } = body(req);
  const picked = parseMix(text).rows.filter((r) => ids.includes(r.id));
  await db.transaction(async () => {
    for (const r of picked) {
      db.upsert(TABLE, r.mix);
      if (r.changed) db.update('dividends', r.id, { ...r.after, estimated: 1 });
    }
  });
  return { saved: picked.length, changed: picked.filter((r) => r.changed).length };
});
