// 年度目標: the goals in an AI's 年度回顧 (a JSON block at its end, asked for by annual_prompt.js), kept with
// that year's review (annual_reviews.goals_json) and followed the year after. The app works out the ones it
// has numbers for (METRICS); the others are ticked by the user.

import { stripCurrency } from './amount.js';

const GOALS_MAX = 10;
const TEXT_MAX = 200;

/**
 * What a goal can be measured by. `of(facts)`: this year's number, null when there is none. `op`: which way is
 * better when the reply doesn't say. `adds`: it only goes up during the year, so once past the target it stays past.
 */
export const METRICS = {
  net_worth: { label: '淨資產', unit: 'twd', op: '>=', note: '年底的淨資產', of: (f) => f.net_worth?.end },
  saving_rate: { label: '儲蓄率', unit: 'pct', op: '>=', note: '（全部收入－支出）÷ 全部收入', of: (f) => f.cashflow.saving_rate },
  work_saving_rate: { label: '工作收入儲蓄率', unit: 'pct', op: '>=', note: '（薪資與獎金－支出）÷ 薪資與獎金', of: (f) => f.cashflow.work_saving_rate },
  expense: { label: '支出', unit: 'twd', op: '<=', adds: true, note: '全年支出，含 #標籤', of: (f) => (f.cashflow.months ? f.cashflow.expense : null) },
  plain_expense: { label: '一般支出', unit: 'twd', op: '<=', adds: true, note: '全年支出，不含 #標籤', of: (f) => (f.cashflow.months ? f.cashflow.plain_expense : null) },
  dividends: { label: '股利', unit: 'twd', op: '>=', adds: true, note: '全年實收股利，已扣預扣稅與補充保費', of: (f) => f.investing.total.dividends },
  max_holding_pct: { label: '最大單一個股', unit: 'pct', op: '<=', note: '最大的一檔個股佔全部股票市值的比例，不算 ETF', of: (f) => f.top_stock_pct },
};

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Where the object opened at `start` closes (the index after its }), -1 when it never does. */
function objectEnd(text, start) {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** '1,200,000'、'70%'、70 → the number; a share written as 0.7 → 70. null when it isn't a positive number. */
function target(v, unit) {
  const n = typeof v === 'number' ? v : Number(stripCurrency(String(v ?? '')).replace(/[,%\s]/g, '') || NaN);
  if (!(Number.isFinite(n) && n > 0)) return null;
  return unit === 'pct' && n < 1 ? n * 100 : n;
}

/** One goal as it is kept: { text, metric, op, target }, or { text, metric: 'manual', done } for one the app can't measure. */
function goalOf(raw) {
  const text = String((isObject(raw) ? raw.text : raw) ?? '').trim().slice(0, TEXT_MAX);
  if (!text) return null;
  const key = isObject(raw) && Object.hasOwn(METRICS, raw.metric) ? raw.metric : '';
  const value = key && target(raw.target, METRICS[key].unit);
  if (!value) return { text, metric: 'manual', done: false };
  const op = /^\s*[<≤]/.test(raw.op) ? '<=' : /^\s*[>≥]/.test(raw.op) ? '>=' : METRICS[key].op;
  return { text, metric: key, op, target: value };
}

/**
 * Splits a pasted reply into the review and its goals: { review, goals, broken }. `goals` null without a list;
 * `broken`: there is one but it can't be read (the review is then kept whole). Copying from a chat often drops
 * the ``` around the block, so it is found by its {"goals": …
 */
export function splitGoals(text) {
  const none = { review: text.trim(), goals: null, broken: false };
  const open = [...text.matchAll(/\{\s*["“”]goals["“”]\s*:/g)].at(-1);
  if (!open) return none;
  const end = objectEnd(text, open.index);
  let list = null;
  try { list = JSON.parse(text.slice(open.index, end)).goals; } catch { /* broken */ }
  if (end < 0 || !Array.isArray(list)) return { ...none, broken: true };
  const seen = new Set();
  const goals = list.map(goalOf).filter((g) => g && !seen.has(g.text) && seen.add(g.text)).slice(0, GOALS_MAX);
  if (!goals.length) return { ...none, broken: true };
  // the block's own ``` and language line go with it
  const before = text.slice(0, open.index).trimEnd().replace(/(?:^|\n)[ \t]*(?:```[ \t]*)?(?:json)?$/i, '');
  const after = text.slice(end).replace(/^\s*```/, '');
  const review = `${before.trimEnd()}\n${after}`.trim();
  return { review, goals, broken: false };
}

/** The goals kept with a saved review ([] for none, or a cell that can't be read). */
export function goalsOf(row) {
  try {
    const list = JSON.parse(row?.goals_json || '[]');
    return Array.isArray(list) ? list.filter((g) => isObject(g) && g.text) : [];
  } catch {
    return [];
  }
}

/** A list read again from a new reply keeps what was ticked on the same goals. */
export const keepDone = (goals, old) => goals.map((g) => (g.metric === 'manual' && old.some((o) => o.text === g.text && o.done) ? { ...g, done: true } : g));

/**
 * done / missed: settled (the year is over, or the number can't come back); on_track / not_yet: where a year in
 * progress stands; unknown: no number for it.
 */
function statusOf(goal, metric, value, current) {
  if (goal.metric === 'manual') return goal.done ? 'done' : current ? 'not_yet' : 'missed';
  if (value == null) return 'unknown';
  const up = goal.op === '>=';
  const ok = up ? value >= goal.target : value <= goal.target;
  const settled = !current || (metric.adds && up === ok);
  if (ok) return settled ? 'done' : 'on_track';
  return settled ? 'missed' : 'not_yet';
}

const STATUS = { done: '達成', missed: '沒達成', on_track: '目前達標', not_yet: '還沒達標', unknown: '沒有資料' };

/** The goals with how the year is going: each { ...goal, label, unit, op_label, value, status, status_label, met }. */
export function goalProgress(goals, facts) {
  return goals.map((g) => {
    const metric = METRICS[g.metric];
    const value = metric?.of(facts) ?? null;
    const status = statusOf(g, metric, value, facts.current);
    return {
      ...g, label: metric?.label ?? '', unit: metric?.unit ?? '', op_label: g.op === '<=' ? '最多' : '至少',
      value, status, status_label: STATUS[status], met: status === 'done' || status === 'on_track',
    };
  });
}
