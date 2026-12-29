// 設定 › 備份與還原：下載整份或一部分、選檔案還原（js/server/backup.js）。

import { onAction } from '../ui/actions.js';
import { refreshPage } from '../ui/cloud.js';
import { checkedValues } from '../ui/controls.js';
import { api, escapeHtml, toast } from '../ui/core.js';
import { confirmTyped, withBusy } from '../ui.js';


const groupCheck = (g) =>
  `<label class="llm-check"><input type="checkbox" value="${g.key}" checked> ${escapeHtml(g.label)}${g.count == null ? '' : `（${g.count} 筆）`}</label>`;

export async function loadBackupGroups() {
  const box = document.getElementById('backup-groups');
  if (!box.children.length) box.innerHTML = (await api('/api/backup/groups')).map(groupCheck).join('');
}

/** The fold's title says when the download isn't everything. */
function onBackupGroupsChange() {
  const picked = checkedValues('backup-groups').length;
  const all = document.getElementById('backup-groups').children.length;
  document.getElementById('backup-part-title').textContent = picked === all ? '只下載一部分' : `只下載一部分（選了 ${picked}／${all} 類）`;
}

async function downloadBackup() {
  const keys = checkedValues('backup-groups');
  if (!keys.length) return toast('請至少勾選一類', 'error');
  try {
    await api(`/api/backup?groups=${keys.join(',')}`);
  } catch (err) {
    toast('下載失敗: ' + err.message, 'error');
  }
}

let _backupFile = null; // the file picked, read but not imported yet

async function onBackupFile(input) {
  const file = input.files[0];
  const box = document.getElementById('backup-preview');
  input.value = ''; // the same file can be picked again
  box.innerHTML = '';
  _backupFile = null;
  if (!file) return;
  try {
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { throw new Error('不是本網站的備份檔'); }
    const { exported_at: at, groups } = await api('/api/backup/inspect', { method: 'POST', body: data });
    _backupFile = data;
    box.innerHTML = `<p class="import-step">${escapeHtml(file.name)}</p>
      <p class="form-hint">${at ? `${escapeHtml(new Date(at).toLocaleString())} 下載的備份。` : ''}勾選的類別會換成檔案裡的內容，沒勾的不受影響。</p>
      <div class="llm-checkboxes backup-groups" id="restore-groups">${groups.map(groupCheck).join('')}</div>
      <div class="settings-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="restore-backup">還原勾選的類別</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="close-backup-preview">取消</button>
      </div>`;
  } catch (err) {
    box.innerHTML = `<p class="import-error">${escapeHtml(err.message)}</p>`;
  }
}

function closeBackupPreview() {
  _backupFile = null;
  document.getElementById('backup-preview').innerHTML = '';
}

async function restoreBackup() {
  const groups = checkedValues('restore-groups');
  if (!groups.length) return toast('請至少勾選一類', 'error');
  const names = [...document.querySelectorAll('#restore-groups input:checked')].map(cb => cb.parentElement.textContent.trim());
  confirmTyped({
    title: '還原備份',
    body: `<ul class="plain-list"><li>目前的 <strong>${names.map(escapeHtml).join('、')}</strong> 會換成備份檔的內容</li><li>登入時也會同步到試算表，無法復原</li></ul>`,
    restore: '建議先下載一份目前的備份。',
    word: '還原',
    confirmLabel: '還原',
    onConfirm: async () => { // 失敗時寫在視窗裡（資料沒有動）
      const { count } = await api('/api/backup/import', { method: 'POST', body: { data: _backupFile, groups } });
      toast(`已還原 ${count} 筆`, 'success');
      closeBackupPreview();
      refreshPage();
    },
  });
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'download-backup': (el) => withBusy(el, downloadBackup),
  'backup-file': (el) => onBackupFile(el),
  'backup-groups-change': () => onBackupGroupsChange(),
  'restore-backup': (el) => withBusy(el, restoreBackup),
  'close-backup-preview': () => closeBackupPreview(),
});
