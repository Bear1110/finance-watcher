import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/server/db.js';
import { BACKUP_GROUPS, buildBackup } from '../js/server/backup.js';

test('backup groups: every synced table in exactly one group', () => {
  const tables = BACKUP_GROUPS.flatMap((g) => g.tables);
  assert.deepEqual([...tables].sort(), [...db.SYNCED_TABLES].sort());
  assert.equal(new Set(tables).size, tables.length);
});

test('buildBackup: all by default, only the chosen groups otherwise', async () => {
  db._reset({ expenses: [{ id: 1, type: 'expense', amount: 10, currency: 'TWD', category: '餐飲', date: '2026-01-01' }] });
  assert.deepEqual(Object.keys(buildBackup().tables).sort(), [...db.SYNCED_TABLES].sort());
  const part = buildBackup(['expenses', 'stocks']);
  assert.deepEqual(Object.keys(part.tables).sort(), ['expenses', 'stock_holdings', 'stock_transactions']);
  assert.equal(part.tables.expenses.length, 1);
  const { handle } = await import('../js/server/router.js');
  const file = await handle('/api/backup?groups=expenses');
  assert.match(file.filename, /^finance-watcher-expenses-/);
  await assert.rejects(handle('/api/backup?groups=nope'), /沒有選任何資料/);
});

test('還原：先看檔案裡有什麼，只換勾選的類別', async () => {
  const { handle } = await import('../js/server/router.js');
  const post = (path, body) => handle(path, { method: 'POST', body });
  const row = (id, amount) => ({ id, type: 'expense', amount, currency: 'TWD', category: '餐飲', date: '2026-01-01' });
  db._reset({ expenses: [row(1, 10), row(2, 20)], dividends: [] });
  const data = JSON.parse(JSON.stringify(buildBackup(['expenses', 'dividends'])));
  assert.deepEqual((await post('/api/backup/inspect', data)).groups.map((g) => [g.key, g.count]), [['dividends', 0], ['expenses', 2]]);
  db._reset({ expenses: [row(9, 99)], dividends: [{ id: 5, symbol: '2330.TW', amount: 1, date: '2026-02-01' }] });
  assert.equal((await post('/api/backup/import', { data, groups: ['expenses'] })).count, 2);
  assert.deepEqual(db.all('expenses').map((e) => [e.id, e.amount]), [[1, 10], [2, 20]]);
  assert.equal(db.all('dividends').length, 1); // in the file but not ticked
  await assert.rejects(post('/api/backup/import', { data, groups: ['stocks'] }), /至少勾選一類/); // not in the file
  await assert.rejects(post('/api/backup/inspect', { format: 'x' }), /不是本網站的備份檔/);
});
