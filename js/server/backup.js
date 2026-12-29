// Backup: a JSON dump of the synced tables, all of them or some groups, and the import that reads it back.

import * as db from '../db.js';
import { route } from './router.js';
import { badRequest, body, download, fmtLocal, sum } from './util.js';

const BACKUP_FORMAT = 'finance-watcher-backup';
const BACKUP_VERSION = 1;

/**
 * What a backup can hold, in the groups people pick from. Tables that only make sense together
 * stay together (holdings are derived from trades; a managed account owns its snapshots and cash).
 */
export const BACKUP_GROUPS = [
  { key: 'assets', label: '資產快照', tables: ['asset_snapshots'] },
  { key: 'stocks', label: '股票交易與持倉', tables: ['stock_transactions', 'stock_holdings'] },
  { key: 'dividends', label: '股利', tables: ['dividends', 'etf_payout_mix'] },
  { key: 'expenses', label: '收支', tables: ['expenses'] },
  { key: 'other_assets', label: '其他資產', tables: ['other_assets'] },
  { key: 'annual', label: '年度總覽', tables: ['annual_reviews'] },
  { key: 'managed', label: '代管帳戶', tables: ['managed_accounts', 'managed_snapshots', 'managed_cash_movements'] },
  { key: 'settings', label: '設定', tables: ['settings'] },
];

/** The chosen groups (default: all) in the format the importer accepts. */
export function buildBackup(keys = BACKUP_GROUPS.map((g) => g.key)) {
  const tables = {};
  for (const g of chosenGroups(keys)) for (const name of g.tables) tables[name] = db.all(name);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: new Date().toISOString(), tables };
}

const chosenGroups = (keys) => BACKUP_GROUPS.filter((g) => keys.includes(g.key));

/** Rows per table of a backup file's content; throws when it isn't one of ours. */
function countBackup(data) {
  if (!data || data.format !== BACKUP_FORMAT || !data.tables || typeof data.tables !== 'object') throw badRequest('不是本網站的備份檔');
  const counts = {};
  for (const t of db.SYNCED_TABLES) {
    const rows = data.tables[t];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw badRequest(`${t} 格式錯誤`);
    counts[t] = rows.length;
  }
  if (!Object.keys(counts).length) throw badRequest('檔案裡沒有任何資料表');
  return counts;
}

/** What a file holds, before anything is replaced: { exported_at, groups: [{ key, label, count }] }. */
function inspectBackup(req) {
  const data = body(req);
  const counts = countBackup(data);
  return {
    exported_at: data.exported_at || null,
    groups: BACKUP_GROUPS.filter((g) => g.tables.some((t) => t in counts))
      .map((g) => ({ key: g.key, label: g.label, count: sum(g.tables, (t) => counts[t] || 0) })),
  };
}

/** Replaces the chosen groups' tables with the file's. Rows keep their ids so references (account_id) stay valid. */
async function importBackup(req) {
  const { data, groups } = body(req);
  const counts = countBackup(data);
  const tables = chosenGroups(groups || []).flatMap((g) => g.tables).filter((t) => t in counts);
  if (!tables.length) throw badRequest('請至少勾選一類');
  await db.transaction(async () => {
    for (const t of tables) {
      db.removeWhere(t, () => true);
      for (const r of data.tables[t]) db.insert(t, r);
    }
  });
  return { status: 'imported', count: sum(tables, (t) => counts[t]) };
}

// ?groups=expenses,stocks (default: everything). A partial file is named after what it holds.
function backup({ query }) {
  const raw = query.get('groups');
  const keys = (raw ? chosenGroups(raw.split(',')) : BACKUP_GROUPS).map((g) => g.key);
  if (!keys.length) throw badRequest('沒有選任何資料');
  const stamp = fmtLocal(new Date()).replace(/[-:]/g, '').replace(' ', '-');
  const name = keys.length === BACKUP_GROUPS.length ? 'backup' : keys.join('-');
  return download(`finance-watcher-${name}-${stamp}.json`, JSON.stringify(buildBackup(keys), null, 2));
}

route('GET', '/api/backup', backup);
route('GET', '/api/backup/groups', () => BACKUP_GROUPS.map(({ key, label }) => ({ key, label })));
route('POST', '/api/backup/inspect', inspectBackup);
route('POST', '/api/backup/import', importBackup);
