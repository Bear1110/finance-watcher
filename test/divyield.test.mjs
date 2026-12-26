import test from 'node:test';
import assert from 'node:assert/strict';

import { payoutYields } from '../js/server/divyield.js';
import { dividendAlreadyRecorded } from '../js/server/dividends.js';

const rec = (id, date, amount, ex_date = '') => ({ id, symbol: '0056.TW', market: 'TW', amount, withheld: 0, date, ex_date });
const buy = (date, shares) => ({ symbol: '0056.TW', action: 'BUY', date, shares });
const close = (date, c) => ({ date, close: c });
const run = (dividends, cash, { trades = [buy('2025-01-02', 1000)], bars = [], splits = [] } = {}) => payoutYields({
  dividends, trades, history: new Map([['0056.TW', { cash, splits }]]), closes: { '0056.TW': bars }, today: '2026-12-26',
});

test('payoutYields: per share over the last close before the ex-date', () => {
  const { events, records } = run([rec(1, '2026-02-15', 600)],
    [{ ex_date: '2026-01-19', per_share: 0.6 }, { ex_date: '2027-01-19', per_share: 0.7 }],
    { bars: [close('2026-01-15', 41), close('2026-01-16', 40), close('2026-01-19', 39)] });
  const ev = events['0056.TW|2026-01-19'];
  assert.deepEqual([ev.close_date, ev.close, ev.pct.toFixed(4)], ['2026-01-16', 40, '1.5000']);
  assert.equal(records[1].event, ev);
  assert.equal(events['0056.TW|2027-01-19'], undefined); // announced, not ex-dividend yet
});

test('payoutYields: a monthly payer\'s record goes by its amount, else its likely wait; no fit = not guessed', () => {
  const cash = [{ ex_date: '2026-03-17', per_share: 0.5 }, { ex_date: '2026-04-17', per_share: 0.6 }];
  const ex = (d, c = cash) => run([d], c).records[1].event?.ex_date;
  assert.equal(ex(rec(1, '2026-05-10', 500)), '2026-03-17');
  assert.equal(ex(rec(1, '2026-05-10', 600)), '2026-04-17');
  assert.equal(ex(rec(1, '2026-05-10', 9000)), undefined);
  assert.deepEqual(run([rec(1, '2026-05-10', 9000)], cash).records[1].near.map((n) => n.ex_date), ['2026-03-17', '2026-04-17']);
  // same amount each month, paid 28 days after 3-17 and 3 days before 4-17
  assert.equal(ex(rec(1, '2026-04-14', 500), cash.map((c) => ({ ...c, per_share: 0.5 }))), '2026-03-17');
});

test('payoutYields: an ex-date Yahoo has no payout for uses the record\'s own amount and the shares held then', () => {
  const r = run([rec(1, '2026-05-10', 800, '2026-04-10')], [],
    { trades: [buy('2025-01-02', 1000), buy('2026-04-10', 500)], bars: [close('2026-04-09', 40)] }).records[1];
  assert.deepEqual([r.own, r.event.per_share, r.event.pct], [true, 0.8, 2]);
});

test('payoutYields: 配股 is undone in both the payout and the price; a real split is only flagged', () => {
  const cash = [{ ex_date: '2025-08-01', per_share: 1 }];
  const bars = [close('2025-07-31', 20)];
  const bonus = run([], cash, { bars, splits: [{ ex_date: '2026-08-01', ratio: 1.1 }] }).events['0056.TW|2025-08-01'];
  assert.deepEqual([bonus.per_share, bonus.close, bonus.pct, bonus.split], [1.1, 22, 5, false]);
  const split = run([], cash, { bars, splits: [{ ex_date: '2026-08-01', ratio: 4 }] }).events['0056.TW|2025-08-01'];
  assert.deepEqual([split.per_share, split.close, split.split], [1, 20, true]);
});

test('dividendAlreadyRecorded: an ex-date typed a day off is still the same payout', () => {
  const typed = [rec(1, '2026-05-10', 500, '2026-04-16')];
  assert.equal(dividendAlreadyRecorded(typed, '0056.TW', '2026-04-17'), true);
  assert.equal(dividendAlreadyRecorded(typed, '0056.TW', '2026-05-18'), false);
});
