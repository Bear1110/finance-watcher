// 「複製提示詞」和各家 AI 的按鈕（AI 分析、AI 匯入、年度回顧、查 ETF 組成共用）。

import { applyIcons } from './core.js';

// Encoded prompts longer than this aren't put in links: chat sites reject very long URLs.
const AI_LINK_MAX = 7000;

/** AI chat sites. prefill: ?q= on the url fills the chat box (without sending); the rest get the prompt by paste. */
const AI_SITES = [
  { name: 'ChatGPT', url: 'https://chatgpt.com/', prefill: true },
  { name: 'Claude', url: 'https://claude.ai/new', prefill: true },
  { name: 'Gemini', url: 'https://gemini.google.com/app' },
  { name: 'Copilot', url: 'https://copilot.microsoft.com/' },
  { name: 'Grok', url: 'https://grok.com/' },
  { name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
];

/** In each `<div class="ai-actions" data-prompt="id of the prompt's textarea">`: 複製提示詞 plus every AI site button, always all of them (drawn once; the prompt is read on click),
 *  and a line that first says how it works, then what a click did (it stays: a toast is gone by the
 *  time the user is back from the AI's tab). */
export function renderAISites() {
  const buttons = '<button type="button" class="btn btn-primary btn-sm" data-copy><span class="i" data-icon="copy"></span>複製提示詞</button>' +
    AI_SITES.map(s =>
      `<a class="btn btn-outline btn-sm" data-site="${s.name}" href="${s.url}" target="_blank" rel="noopener noreferrer">${s.name}</a>`).join('') +
    '<p class="ai-status" aria-live="polite">點一個 AI 會開新分頁，也幫你複製好提示詞；對話框是空的就貼上（電腦 Ctrl+V，手機長按）。</p>';
  document.querySelectorAll('.ai-actions[data-prompt]').forEach(el => { el.innerHTML = buttons; applyIcons(el); });
}

function setAIStatus(block, text, ok = true) {
  const el = block.querySelector('.ai-status');
  el.textContent = text;
  el.classList.toggle('done', ok);
  el.classList.toggle('error', !ok);
}

// A click copies the prompt and opens the site, pre-filled where the site supports it and the prompt
// fits in a URL — so the buttons never come and go with the prompt's length, and the mobile apps
// that ignore ?q= still get it by paste. The href is set before the browser follows the link.
document.addEventListener('click', (e) => {
  const block = e.target.closest('.ai-actions[data-prompt]');
  const button = block && e.target.closest('[data-site], [data-copy]');
  if (!button) return;
  const prompt = document.getElementById(block.dataset.prompt).value; // the user may have edited it
  if (!prompt) { e.preventDefault(); setAIStatus(block, '提示詞還在準備，等一下再按一次', false); return; }
  const site = AI_SITES.find(s => s.name === button.dataset.site);
  const q = encodeURIComponent(prompt);
  const prefilled = site && site.prefill && q.length <= AI_LINK_MAX;
  if (site) button.href = prefilled ? `${site.url}?q=${q}` : site.url;
  const time = new Date().toTimeString().slice(0, 5);
  let msg;
  if (!site) msg = `✓ 已複製提示詞（${time}），到 AI 對話框貼上即可`;
  else if (prefilled) msg = `✓ 已開啟 ${site.name} 並帶入提示詞，也複製了一份（${time}）`;
  else msg = `✓ 已開啟 ${site.name} 並複製提示詞（${time}）：${site.prefill ? '提示詞太長帶不進去，' : ''}在對話框貼上即可`;
  navigator.clipboard.writeText(prompt)
    .then(() => setAIStatus(block, msg))
    .catch(() => setAIStatus(block, '複製失敗：請打開下面的「看提示詞」，全選後手動複製', false));
});
