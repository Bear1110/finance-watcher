// 總覽的「每月快照」：一個月一格的章、所有快照、新增／編輯視窗。

import { onAction } from '../ui/actions.js';
import { fillYearFilter, openForm } from '../ui/controls.js';
import { api, changeHtml, esc, fmtNum, fmtTWD, fmtUSD, rowBtn, shortDate, toast, todayStr } from '../ui/core.js';
import { fillForm } from '../ui/forms.js';
import { deleteRecord } from '../ui/lists.js';
import { reloadPage } from '../ui/nav.js';
import { closeDialog, guardSubmit } from '../ui.js';

export let _snapshots = []; // newest first (/api/assets)
let _carriedCash = null; // /api/overview's cash carried forward to today: prefills a new snapshot

/** One history row: date, total and change in the summary; tap for the rest. */
function snapshotRowHtml(a, prev) {
  return `<details class="snap-row">
    <summary>
      <span class="snap-date">${shortDate(a.date)}</span>
      <span class="snap-total">${fmtTWD(a.net_worth)}</span>
      <span class="snap-delta">${prev ? changeHtml(a.net_worth, prev.net_worth, true) : ''}</span>
    </summary>
    <div class="snap-detail">
      <dl>
        <div><dt>台幣現金</dt><dd>${fmtTWD(a.cash_twd)}</dd></div>
        <div><dt>美金現金</dt><dd>${fmtUSD(a.cash_usd)}</dd></div>
        <div><dt>台股市值</dt><dd>${fmtTWD(a.stock_tw_value)}</dd></div>
        <div><dt>美股市值</dt><dd>${fmtTWD(a.stock_us_value)}</dd></div>
        <div><dt>匯率</dt><dd>${fmtNum(a.usd_twd_rate, 2)}</dd></div>
        ${prev ? `<div><dt>較上一筆</dt><dd>${changeHtml(a.net_worth, prev.net_worth)}</dd></div>` : ''}
      </dl>
      ${a.note ? `<p class="snap-note">${esc(a.note)}</p>` : ''}
      <div class="snap-actions">
        ${rowBtn('edit', 'edit-snapshot', { id: a.id })}
        ${rowBtn('delete', 'delete-snapshot', { id: a.id })}
      </div>
    </div>
  </details>`;
}

/**
 * 每月快照 card (overview.js snapshotMonths / snapshotStreak): a stamp card, one stamp a month.
 * A stamped month opens that snapshot; an empty one records that month (dated its last day).
 */
export function renderSnapshotStrip(months, streak) {
  const cur = months.at(-1); // this month
  const done = cur?.snapshot;
  const month = cur && Number(cur.ym.slice(5));
  const badge = document.getElementById('snap-streak');
  badge.hidden = !(streak >= 2);
  badge.textContent = `🔥 連續 ${streak} 個月`;
  document.getElementById('snap-strip-hint').textContent = !cur ? '填一次銀行和券商裡的現金餘額，就算得出你的淨資產；之後每個月記一次，這裡會集滿一排章。'
    : done ? `✓ ${month} 月已記（${shortDate(done.date)}）` : `${month} 月還沒記。填銀行和券商的現金餘額就好，股票市值會自己算。`;
  const btn = document.getElementById('snap-strip-btn');
  btn.textContent = !cur ? '記第一筆快照' : done ? '+ 新增快照' : `記 ${month} 月快照`;
  btn.className = `btn btn-sm ${done ? 'btn-outline' : 'btn-primary'}`; // recorded: nothing left to do this month
  document.getElementById('snap-months').innerHTML = months.map(({ ym, date, snapshot: s }, i) => {
    const m = Number(ym.slice(5));
    const label = m === 1 || i === 0 ? `${ym.slice(2, 4)}/${m}` : `${m}月`; // the year where it changes
    const [cls, action, title, glyph] = s
      ? ['done', `data-action="edit-snapshot" data-id="${s.id}"`, `${s.date} 的快照，點一下查看或修改`, '✓']
      : [i === months.length - 1 ? 'now' : '', `data-action="new-snapshot" data-date="${date}"`, `${m} 月沒有快照，點一下補記`, '+'];
    return `<button type="button" class="snap-month ${cls}" ${action} title="${title}"><span class="snap-dot">${glyph}</span>${label}</button>`;
  }).join('');
}

/** 所有快照 (folded): one year at a time (year buttons), newest first; rows expand. */
export function renderSnapshots(assets, cash) {
  _snapshots = assets;
  _carriedCash = cash;
  document.getElementById('snap-history').hidden = !assets.length;
  if (!assets.length) return;
  document.getElementById('snap-history-title').textContent = `所有快照（${assets.length} 筆）`;
  fillYearFilter(document.getElementById('snap-year'), assets.map(a => a.date), null);
  renderSnapshotYear();
}

function renderSnapshotYear() {
  const y = document.getElementById('snap-year').value;
  // newest first: the previous snapshot of [i] is [i + 1]
  const rows = _snapshots.map((a, i) => [a, _snapshots[i + 1]]).filter(([a]) => a.date.startsWith(y));
  // the year's change is on 淨資產走勢 › 每年成長 (overview.js yearlyGrowth), not recomputed here
  document.getElementById('snap-year-meta').textContent =
    `${y} 年 ${rows.length} 筆 · ${y === todayStr().slice(0, 4) ? '最新' : '年末'} ${fmtTWD(rows[0][0].net_worth)}`;
  document.getElementById('snapshot-history').innerHTML = rows.map(([a, prev]) => snapshotRowHtml(a, prev)).join('');
}

// ---- 新增／編輯視窗 ----

/** 'auto': the server fills in stock values and the rate; 'manual': the user types them. */
function setSnapshotMode(mode) {
  document.getElementById('snapshot-form').elements.mode.value = mode;
  document.getElementById('snapshot-manual-fields').style.display = mode === 'manual' ? '' : 'none';
  document.getElementById('snapshot-auto-info').textContent = mode === 'manual'
    ? '補很久以前的快照，或自動抓的不對時用' : '填現金就好，那一天的股票市值和匯率會自己帶入';
}

/** New snapshot, dated today unless backfilling a month (date). */
export function openSnapshotModal(date = todayStr()) {
  const form = document.getElementById('snapshot-form');
  form.reset();
  form.querySelector('[name="id"]').value = '';
  form.querySelector('[name="date"]').value = date;
  const carried = date === todayStr() && _carriedCash; // today's cash estimate; a past month starts empty
  if (carried) { // the user corrects it to the real balance
    form.querySelector('[name="cash_twd"]').value = Math.max(0, Math.round(carried.twd));
    form.querySelector('[name="cash_usd"]').value = Math.max(0, Math.round(carried.usd * 100) / 100);
  }
  document.getElementById('snapshot-modal-title').textContent = '新增資產快照';
  setSnapshotMode('auto');
  document.getElementById('snapshot-cash-hint').hidden = !carried;
  openForm('modal-snapshot');
}

function editSnapshot(id) {
  const a = _snapshots.find(x => x.id === id);
  if (!a) return;
  const num = (key) => a[key] || 0;
  fillForm(document.getElementById('snapshot-form'), {
    id: a.id, date: a.date, note: a.note || '', total_asset_override: '',
    cash_twd: num('cash_twd'), cash_usd: num('cash_usd'),
    stock_tw_value: num('stock_tw_value'), stock_us_value: num('stock_us_value'), usd_twd_rate: num('usd_twd_rate'),
  });
  document.getElementById('snapshot-modal-title').textContent = '編輯資產快照';
  setSnapshotMode('manual'); // editing always shows all fields
  document.getElementById('snapshot-cash-hint').hidden = true;
  openForm('modal-snapshot');
}

async function submitSnapshot(e) {
  e.preventDefault();
  const form = e.target;
  const id = form.querySelector('[name="id"]').value;
  const data = {
    date: form.querySelector('[name="date"]').value,
    cash_twd: form.querySelector('[name="cash_twd"]').value, // may be a sum: the server works it out
    cash_usd: form.querySelector('[name="cash_usd"]').value,
    note: form.querySelector('[name="note"]').value,
  };

  // Manual mode: include stock value, rate, and optional total override
  const mode = form.elements.mode.value;
  if (mode === 'manual') {
    const twInput = form.querySelector('[name="stock_tw_value"]').value;
    const usInput = form.querySelector('[name="stock_us_value"]').value;
    const rateInput = form.querySelector('[name="usd_twd_rate"]').value;
    const totalInput = form.querySelector('[name="total_asset_override"]').value;
    // the money fields may be sums: sent as typed, the server works them out (and totals the two markets)
    if (twInput) data.stock_tw_value = twInput;
    if (usInput) data.stock_us_value = usInput;
    if (rateInput) data.usd_twd_rate = Number(rateInput);
    if (totalInput) data.total_asset = totalInput;
  }

  try {
    if (id) {
      await api(`/api/assets/${id}`, { method: 'PUT', body: JSON.stringify(data) });
      toast('快照已更新', 'success');
    } else {
      const msg = mode === 'auto' ? '快照已新增（股票市值已自動擷取）' : '快照已新增（手動填入）';
      await api('/api/assets', { method: 'POST', body: JSON.stringify(data) });
      toast(msg, 'success');
    }
    closeDialog('modal-snapshot');
    reloadPage();
  } catch (err) {
    toast('儲存失敗: ' + err.message, 'error');
  }
}

const deleteSnapshot = (id) => deleteRecord(`/api/assets/${id}`, { title: '刪除這筆快照？' }, reloadPage, '快照已刪除');

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'new-snapshot': (el) => openSnapshotModal(el.dataset.date),
  'edit-snapshot': (el) => editSnapshot(Number(el.dataset.id)),
  'delete-snapshot': (el) => deleteSnapshot(Number(el.dataset.id)),
  'render-snapshot-year': () => renderSnapshotYear(),
  'set-snapshot-mode': (el) => setSnapshotMode(el.value),
  'save-snapshot': (el, e) => guardSubmit(e.target, () => submitSnapshot(e)),
});
