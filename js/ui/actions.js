// 事件委派：畫面上的按鈕、輸入框不寫 onclick= 這類行內程式（CSP 不允許），改在 HTML 標上名稱，
// 由這裡在 document 上統一接住，叫各檔用 onAction() 登記的函式：
//   點擊 data-action="名稱"、輸入框 data-change／data-input、表單 data-submit、貼上 data-paste、按鍵 data-keydown
// 參數放在 data-*（例如 data-id、data-modal），函式收到 (標著名稱的元素, 事件)。
// 名稱清單：各檔的 onAction({...})（test/actions.test.mjs 檢查 HTML 用到的名稱都有登記、沒有重複）。
// 眼睛（data-action="toggle-privacy"）例外：在 js/boot.js，程式還沒載完就要能按。

const ACTIONS = {};

/** 登記 data-action 等屬性的名稱 → 函式 (el, event)。同一個名稱只能登記一次。 */
export function onAction(map) {
  for (const [name, fn] of Object.entries(map)) {
    if (name in ACTIONS) throw new Error(`data-action「${name}」重複登記`);
    ACTIONS[name] = fn;
  }
}

/** { id: 3, symbol: 'VOO' } → ' data-id="3" data-symbol="VOO"'（值已跳脫） */
export const dataAttrs = (data = {}) => Object.entries(data)
  .map(([k, v]) => ` data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`).join('');

const EVENTS = { click: 'action', change: 'change', input: 'input', submit: 'submit', paste: 'paste', keydown: 'keydown' };

for (const [type, key] of Object.entries(EVENTS)) {
  document.addEventListener(type, (e) => {
    const el = e.target.closest?.(`[data-${key}]`);
    const fn = el && ACTIONS[el.dataset[key]];
    if (!fn) return;
    // 表單：不真的送出（各頁自己存）；<a href="#…">：不換網址（以前行內程式的 return false）
    if (type === 'submit' || (type === 'click' && el.tagName === 'A')) e.preventDefault();
    fn(el, e);
  });
}

onAction({
  // role="button" 的列（不是真的按鈕）：Enter／空白鍵也能按
  'enter-clicks': (el, e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    el.click();
  },
});
