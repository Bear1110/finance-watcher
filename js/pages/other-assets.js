// 設定 › 其他資產：房子、車子這類自己填價值的資產（js/server/other_assets.js）。

let _otherAssets = [];
async function loadOtherAssets() {
  const [list, settings] = await Promise.all([api('/api/other-assets').catch(() => []), api('/api/settings').catch(() => ({}))]);
  _otherAssets = list;
  const include = settings.include_other_assets !== '0';
  document.getElementById('other-include').checked = include;
  document.getElementById('other-include-row').hidden = !list.length; // nothing to count yet
  // Each row's own tick only matters while the setting above is on
  document.getElementById('other-list').innerHTML = list.map(a => { const on = a.counted !== 0; return `
    <div class="settings-row">
      <label class="inline-check other-name">
        <input type="checkbox" ${on ? 'checked' : ''} ${include ? '' : 'disabled'} onchange="setOtherCounted(${a.id}, this.checked)" aria-label="${escapeAttr(a.name)} 計入淨資產">
        <span class="check-text"><strong>${escapeHtml(a.name)}</strong><small>${on ? '' : '不計入淨資產 · '}更新於 ${a.updated ? fullDate(a.updated) : '--'}</small></span>
      </label>
      <div class="other-actions">
        <span class="other-value${on && include ? '' : ' text-muted'}">${fmtTWD(a.value)}</span>
        ${rowBtn('edit', `openOtherAssetForm(${a.id})`)}
        ${rowBtn('delete', `deleteOtherAsset(${a.id})`)}
      </div>
    </div>`; }).join('');
}

async function saveOtherInclude(on) {
  await saveSetting('include_other_assets', on ? '1' : '0');
  loadOtherAssets();
}

async function setOtherCounted(id, on) {
  try {
    await api(`/api/other-assets/${id}/counted`, { method: 'PUT', body: JSON.stringify({ counted: on }) });
    showToast(on ? '已計入淨資產' : '已改成不計入淨資產', 'success');
    loadOtherAssets();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

/** The form is only there while adding (no id) or editing one. */
function openOtherAssetForm(id = '') {
  const a = _otherAssets.find(x => x.id === id);
  const f = document.getElementById('other-form');
  f.reset();
  fillForm(f, { other_id: id, other_name: a?.name ?? '', other_value: a?.value ?? '' });
  f.querySelector('[type=submit]').textContent = a ? '更新' : '新增';
  f.hidden = false;
  (a ? f.other_value : f.other_name).focus();
}

function closeOtherAssetForm() {
  document.getElementById('other-form').hidden = true;
}

async function submitOtherAsset(e) {
  e.preventDefault();
  const f = e.target;
  const id = f.other_id.value;
  try {
    await api(id ? `/api/other-assets/${id}` : '/api/other-assets', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({ name: f.other_name.value, value: f.other_value.value }),
    });
    showToast(id ? '已更新' : '已新增', 'success');
    closeOtherAssetForm();
    await loadOtherAssets();
  } catch (err) {
    showToast('儲存失敗: ' + err.message, 'error');
  }
}

async function deleteOtherAsset(id) {
  if (!confirm('確定要刪除這筆資產嗎？')) return;
  try {
    await api(`/api/other-assets/${id}`, { method: 'DELETE' });
    closeOtherAssetForm(); // it may be editing this one
    loadOtherAssets();
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}
