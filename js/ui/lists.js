// 清單共用：刪除前問、復原（選取刪除 ListSelect、點一列打開、手機清單在範本的 js/ui.js）。

import { dataEpoch } from '../db.js';
import { api, toast } from './core.js';
import { reloadPage } from './nav.js';
import { confirmOver, toastUndo } from '../ui.js';


/** Deletes one record after asking (confirmOver: title, items = what happens), says so, then loads the page on screen again. */
export async function deleteRecord(url, { title, items = [] }, done = '已刪除') {
  if (!(await confirmOver({ title, items, confirm: '刪除', danger: true }))) return;
  try {
    await api(url, { method: 'DELETE' });
    toast(done, 'success');
    await reloadPage();
  } catch (err) {
    toast('刪除失敗: ' + err.message, 'error');
  }
}

/**
 * After a 選取刪除: a toast whose 復原 (for 15 s) puts the same records back with their own ids.
 * Not after this device's data was wiped meanwhile (sign-out, another account): they'd land in the wrong data.
 */
export function undoToast(message, { path, rows, noun, reload = reloadPage }) {
  const epoch = dataEpoch();
  const undo = () => (dataEpoch() === epoch ? restoreDeleted(path, rows, noun, reload)
    : toast('這台裝置的資料已經換過（登出或清除），不能復原', 'error'));
  toastUndo(message, undo, { type: 'success', timeout: 15000 });
}

async function restoreDeleted(path, rows, noun, reload) {
  try {
    const r = await api(path, { method: 'POST', body: JSON.stringify({ rows }) });
    toast(`已復原 ${r.restored} 筆${noun}`, 'success');
    reload();
  } catch (err) {
    toast('復原失敗: ' + err.message, 'error');
  }
}
