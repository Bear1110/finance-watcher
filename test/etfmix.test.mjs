import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/server/db.js';
import { handle } from '../js/server/router.js';
import '../js/server/etfmix.js';

const etf = (o) => ({ symbol: '00999.TW', market: 'TW', currency: 'TWD', note: 'Yahoo 估算：每股 1 × 1 股', ...o });
const post = (url, body) => handle(url, { method: 'POST', body: JSON.stringify(body) });
const reply = (payouts) => 'Here you go:\n```json\n' + JSON.stringify({ format: 'finance-watcher-etf-mix', payouts }) + '\n```';
const day = `${db.today().slice(0, 4)}-01-02`;
const seed = () => db._reset({ dividends: [
  etf({ id: 1, amount: 489450, withheld: 10550, date: '2020-08-18', ex_date: '2020-08-18' }), // whole-payout estimate
  etf({ id: 2, amount: 400000 - 77, withheld: 77, date: '2020-05-18', ex_date: '2020-05-18', note: '' }), // typed by the user
  etf({ id: 3, amount: 5000, date: '2020-02-18', ex_date: '2020-02-18' }), // old and small: not asked
  etf({ id: 4, amount: 5000, date: day, ex_date: '', note: '' }), // small, but this year's tax return
  etf({ id: 5, symbol: '2330.TW', amount: 48945, withheld: 1055, date: day, ex_date: day }), // a stock
] });

test('etf mix prompt: this and last year\'s ETF payouts plus older big ones, no shares or amounts', async () => {
  seed();
  const { count, prompt } = await handle('/api/dividends/mix');
  assert.equal(count, 3);
  assert.match(prompt, /- 00999，2020-08-18（除息日）/);
  assert.match(prompt, new RegExp(`- 00999，${day}（入帳日`));
  assert.doesNotMatch(prompt, /2330|2020-02-18|489450|500,?000|10550/);
  const flags = Object.fromEntries((await handle('/api/dividends')).map((d) => [d.id, d.unverified]));
  assert.deepEqual(flags, { 1: true, 2: false, 3: false, 4: false, 5: false });
});

test('etf mix reply: estimates are corrected, typed amounts kept, the rest reported', async () => {
  seed();
  const text = reply([
    { symbol: '00999', date: '2020/08/18', dividend_pct: '4.79%', interest_pct: 0, announced: '2020-08-31', source: '[公告](https://example.com/a)' },
    { symbol: '00999.TW', date: '2020-05-18', dividend_pct: 10, interest_pct: null, source: 'javascript:alert(1)' },
    { symbol: '00999', date: day, dividend_pct: null, interest_pct: null },
    { symbol: '00999', date: '2020-02-18', dividend_pct: 90, interest_pct: 20 },
    { symbol: '00123', date: '2020-02-18', dividend_pct: 1 },
  ]);
  const r = await post('/api/dividends/mix/parse', { text });
  assert.deepEqual(r.rows.map((x) => [x.id, x.parts[0].amount, x.premium, x.after, x.changed]), [
    [1, 23950, 505, { amount: 499495, withheld: 505 }, true],
    [2, 40000, 844, { amount: 399923, withheld: 77 }, false], // what the user typed stays
  ]);
  assert.equal(r.rows[0].mix.source, 'https://example.com/a');
  assert.equal(r.rows[1].mix.source, ''); // only http(s) links
  assert.deepEqual([r.missing.length, r.errors.length], [1, 2]);

  assert.deepEqual(await post('/api/dividends/mix/commit', { text, ids: [1, 2] }), { saved: 2, changed: 1 });
  assert.deepEqual([db.get('dividends', 1).amount, db.get('dividends', 1).withheld, db.get('dividends', 2).withheld], [499495, 505, 77]);
  assert.equal((await handle('/api/dividends/mix')).count, 1); // the one the AI couldn't find
  assert.equal((await handle('/api/dividends')).some((d) => d.unverified), false);

  const shown = (await handle('/api/dividends')).find((d) => d.id === 1).mix; // what the list shows
  assert.deepEqual([shown.dividend_pct, shown.premium, shown.source], [4.79, 505, 'https://example.com/a']);

  // a later 組成 replaces the first and corrects the estimate again
  const later = reply([{ symbol: '00999', date: '2020-08-18', dividend_pct: 5, interest_pct: 0 }]);
  await post('/api/dividends/mix/commit', { text: later, ids: [1] });
  assert.equal(db.get('dividends', 1).withheld, 528);
  assert.equal(db.all('etf_payout_mix').length, 2);
});

test('etf mix reply: unticked rows change nothing; a reply without payouts is refused', async () => {
  seed();
  const text = reply([{ symbol: '00999', date: '2020-08-18', dividend_pct: 5, interest_pct: 0 }]);
  await post('/api/dividends/mix/commit', { text, ids: [] });
  assert.equal(db.get('dividends', 1).withheld, 10550);
  assert.equal(db.all('etf_payout_mix').length, 0);
  await assert.rejects(post('/api/dividends/mix/parse', { text: '{"a":1}' }), /payouts/);
  await assert.rejects(post('/api/dividends/mix/parse', { text: 'sorry' }), /JSON/);
});

test('etf records: an imported estimate is corrected whatever its note; amounts edited by hand never are', async () => {
  db._reset({});
  const row = (o) => ({ symbol: '00999.TW', market: 'TW', currency: 'TWD', amount: 500000, withheld: 0, ...o });
  await post('/api/dividends/batch', [row({ date: '2020-08-18', ex_date: '2020-08-18' }), row({ date: '2020-05-18', ex_date: '2020-05-18' })]);
  await post('/api/dividends', row({ date: '2020-02-18' })); // typed: nothing withheld
  const id = (date) => db.findBy('dividends', 'date', date).id;
  const put = (i, o) => handle(`/api/dividends/${i}`, { method: 'PUT', body: JSON.stringify(row(o)) });
  await put(id('2020-08-18'), { date: '2020-09-15', note: '入帳' }); // only its date and note
  await put(id('2020-05-18'), { date: '2020-05-18', amount: 499472 }); // what the bank paid
  const pct = (dividend_pct) => reply(['2020-08-18', '2020-05-18', '2020-02-18'].map((date) => ({ symbol: '00999', date, dividend_pct })));
  const rows = (await post('/api/dividends/mix/parse', { text: pct(5) })).rows;
  assert.deepEqual(rows.map((r) => r.after.withheld), [528, 0, 0]);
  await post('/api/dividends/mix/commit', { text: pct(5), ids: rows.map((r) => r.id) });
  assert.equal(db.get('dividends', id('2020-05-18')).amount, 499472);

  // a record without an ex-date keeps its 組成 when its date is corrected
  await put(id('2020-02-18'), { date: '2020-02-20' });
  assert.equal((await handle('/api/dividends/mix')).count, 0);
  // an old backup put back: the estimate no longer follows its 組成
  db.update('dividends', id('2020-09-15'), { amount: 489450, withheld: 10550, estimated: null });
  assert.equal((await handle('/api/dividends/mix')).unverified, 1);
});

test('etf mix prompt: the year on screen however old; everything known → ask again for updates', async () => {
  db._reset({ dividends: [etf({ id: 1, amount: 5000, date: '2020-02-18' }), etf({ id: 2, amount: 5000, date: day })] });
  assert.equal((await handle('/api/dividends/mix')).count, 1);
  assert.equal((await handle('/api/dividends/mix?year=2020')).count, 2);
  await post('/api/dividends/mix/commit', { text: reply([{ symbol: '00999', date: day, dividend_pct: 5 }]), ids: [2] });
  const r = await handle('/api/dividends/mix');
  assert.deepEqual([r.count, r.again], [1, true]);
});

test('etf mix reply: .TW and .TWO records of one payout both keep the 組成', async () => {
  db._reset({ dividends: [etf({ id: 1, amount: 5000, date: day }), etf({ id: 2, symbol: '00999.TWO', amount: 5000, date: day })] });
  await post('/api/dividends/mix/commit', { text: reply([{ symbol: '00999', date: day, dividend_pct: 5 }]), ids: [1, 2] });
  assert.equal((await handle('/api/dividends/mix')).again, true);
});
