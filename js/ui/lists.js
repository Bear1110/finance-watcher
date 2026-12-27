// 清單共用：手機版面、點一列打開、選取刪除、復原。

/**
 * Phone list layout for tables marked .m-list (css/lists.css): each body/foot cell gets its column header as
 * data-label and the header's data-m role (top: first line, end: the number on the right, wide: own
 * line, act: buttons, hide: not on phones). Renderers stay plain <tr>s; labelListTables runs whenever
 * rows change (initListTables).
 */
function labelListTable(table) {
  const ths = [...(table.tHead?.rows[0]?.cells || [])];
  const labels = ths.map(th => th.dataset.short || th.textContent.replace('ⓘ', '').trim());
  for (const tr of table.querySelectorAll('tbody tr, tfoot tr')) {
    let col = 0;
    for (const td of tr.cells) {
      const i = col;
      col += td.colSpan;
      if (!ths[i] || td.colSpan > 1) continue;
      td.dataset.label = labels[i];
      if (ths[i].dataset.m) td.dataset.m = ths[i].dataset.m;
    }
  }
}

/** Relabel when rows come or go (not when a cell's content changes, e.g. stock names arriving). */
function initListTables() {
  document.querySelectorAll('table.m-list').forEach(labelListTable);
  const ROWS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR']);
  new MutationObserver(muts => {
    const tables = new Set();
    for (const m of muts) {
      if (ROWS.has(m.target.nodeName)) {
        const t = m.target.closest('table.m-list');
        if (t) tables.add(t);
      } else {
        for (const n of m.addedNodes) n.querySelectorAll?.('table.m-list').forEach(x => tables.add(x));
      }
    }
    tables.forEach(labelListTable);
  }).observe(document.body, { childList: true, subtree: true });
}

/**
 * Tapping a row inside `box` opens what it stands for: open(its data-<key>). Links and buttons in the row keep
 * their own tap; Enter on a focused table row works too. ListSelect lists, 收支「最近 7 天」, 持倉, 損益, 總覽's 近期交易.
 * The tap is marked `rowOpened` so initTapTips doesn't also pop up a title in the row over what opened.
 */
function onRowOpen(box, open, key = 'sel') {
  box.addEventListener('click', (e) => {
    const row = e.target.closest(`[data-${key}]`);
    const inner = e.target.closest('a, button');
    if (!row || (inner && inner !== row && row.contains(inner))) return;
    e.rowOpened = true;
    open(row.dataset[key]);
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches(`tr[data-${key}]`)) e.target.click();
  });
}

/**
 * 選取刪除 on a list (交易紀錄, 收支明細). The card has button.select-btn (span.select-btn-label) beside the search box
 * and an empty div.select-bar above the list (filled here); each listed row has data-sel="<id>" and a .sel-box.
 * The card's .selecting class is the mode: it shows the boxes and the bar (css).
 * render() lists the rows and calls list(records); open(id) is a tap outside the mode;
 * remove(picked) deletes and reloads, false = cancelled.
 * Only rows currently listed count, so changing the filter never deletes records you can't see.
 */
class ListSelect {
  constructor(cardId, { render, open, remove }) {
    this.card = document.getElementById(cardId);
    this.ids = new Set();
    this.shown = [];
    this.card.querySelector('.select-bar').innerHTML = `
      <label class="inline-check"><input type="checkbox" class="select-all">全選列出的 <span class="select-shown">0</span> 筆</label>
      <button type="button" class="btn btn-danger btn-sm select-delete" disabled></button>`;
    const $ = (sel) => this.card.querySelector(sel);
    [this.btn, this.label, this.all, this.count, this.del] =
      ['.select-btn', '.select-btn-label', '.select-all', '.select-shown', '.select-delete'].map($);

    this.btn.addEventListener('click', () => { this.set(!this.on); render(); });
    this.all.addEventListener('change', () => {
      this.card.querySelectorAll('[data-sel]').forEach(row => this.mark(row, this.all.checked));
      this.update();
    });
    this.del.addEventListener('click', () => withBusy(this.del, async () => {
      try {
        if (await remove(this.picked()) !== false) this.set(false);
      } catch (err) {
        showToast('刪除失敗: ' + err.message, 'error');
      }
    }));
    // Picking: catch the tap before anything inside the row (a #標籤 link) handles it
    this.card.addEventListener('click', (e) => {
      const row = this.on && e.target.closest('[data-sel]');
      if (!row) return;
      e.stopPropagation();
      e.preventDefault();
      this.mark(row, !row.classList.contains('selected'));
      this.update();
    }, { capture: true });
    onRowOpen(this.card, id => open(Number(id)));
  }

  get on() { return this.card.classList.contains('selecting'); }

  /** Enter / leave the mode: red 選取刪除 normally, solid blue 完成 while picking. */
  set(on) {
    this.ids.clear();
    this.card.classList.toggle('selecting', on);
    this.btn.classList.toggle('btn-danger', !on);
    this.btn.classList.toggle('btn-primary', on);
    this.label.textContent = on ? '完成' : '選取刪除';
  }

  /** The records render() just listed. */
  list(records) {
    this.shown = records;
    this.update();
  }

  rowClass(id) { return this.ids.has(id) ? ' selected' : ''; }

  mark(row, on) {
    const id = Number(row.dataset.sel);
    if (on) this.ids.add(id); else this.ids.delete(id);
    row.classList.toggle('selected', on);
  }

  picked() { return this.shown.filter(r => this.ids.has(r.id)); }

  update() {
    const n = this.picked().length;
    this.all.checked = n > 0 && n === this.shown.length;
    this.all.indeterminate = n > 0 && n < this.shown.length;
    this.all.disabled = !this.shown.length;
    this.count.textContent = this.shown.length;
    this.del.disabled = !n;
    this.del.textContent = n ? `刪除 ${n} 筆` : '刪除已選';
  }
}

/** Deletes one record after asking, says so, then reload(). */
async function deleteRecord(url, question, reload, done = '已刪除') {
  if (!confirm(question)) return;
  try {
    await api(url, { method: 'DELETE' });
    showToast(done, 'success');
    await reload();
  } catch (err) {
    showToast('刪除失敗: ' + err.message, 'error');
  }
}

/**
 * After a 選取刪除: a toast whose 復原 (for 15 s) puts the same records back with their own ids.
 * Not after this device's data was wiped meanwhile (sign-out, another account): they'd land in the wrong data.
 */
function undoToast(message, { path, rows, noun, reload }) {
  const epoch = window.fwDataEpoch?.();
  showToast(message, 'success', {
    timeout: 15000,
    action: {
      label: '復原',
      run: () => (window.fwDataEpoch?.() === epoch ? restoreDeleted(path, rows, noun, reload)
        : showToast('這台裝置的資料已經換過（登出或清除），不能復原', 'error')),
    },
  });
}

async function restoreDeleted(path, rows, noun, reload) {
  try {
    const r = await api(path, { method: 'POST', body: JSON.stringify({ rows }) });
    showToast(`已復原 ${r.restored} 筆${noun}`, 'success');
    reload();
  } catch (err) {
    showToast('復原失敗: ' + err.message, 'error');
  }
}
