// AI 分析：勾要給 AI 看的資料、寫想問的問題，提示詞自動整理好（js/server/llm.js）。

import { addQuestion } from '../server/llm.js';
import { onAction } from '../ui/actions.js';
import { checkedValues } from '../ui/controls.js';
import { api, fmtNum } from '../ui/core.js';

const AI_SKIP_KEY = 'aiSkip'; // the parts left unticked, remembered on this device
let _analysisBase = ''; // the prompt without the user's question; '' = not ready
let _analysisEdited = false; // changed by hand: nothing overwrites it until 重新產生
let _analysisRun = 0;

export function initAnalysis() {
  let skip = [];
  try { skip = JSON.parse(localStorage.getItem(AI_SKIP_KEY)) || []; } catch (e) { /* storage blocked or unreadable: all ticked */ }
  document.querySelectorAll('#ai-sections input').forEach(cb => { cb.checked = !skip.includes(cb.value); });
}

function onAISectionsChange() {
  const skip = [...document.querySelectorAll('#ai-sections input:not(:checked)')].map(cb => cb.value);
  try {
    localStorage.setItem(AI_SKIP_KEY, JSON.stringify(skip));
  } catch (e) { /* storage blocked: for this visit only */ }
  return buildAnalysisPrompt({ reuse: true });
}

/** Puts the prompt together from what is ticked. reuse: the numbers haven't changed since the last one (a tick, 關於你). */
export async function buildAnalysisPrompt({ reuse = false } = {}) {
  if (_analysisEdited) return;
  const run = ++_analysisRun;
  const sections = checkedValues('ai-sections');
  _analysisBase = '';
  drawAnalysisPrompt(sections.length ? '' : '至少勾一項資料，才有東西可以分析。');
  if (!sections.length) return;
  let error = '';
  try {
    const { prompt } = await api('/api/llm/prompt', { method: 'POST', body: JSON.stringify({ sections, reuse }) });
    if (run !== _analysisRun) return;
    _analysisBase = prompt;
  } catch (err) {
    if (run !== _analysisRun) return;
    error = `提示詞整理失敗（${err.message}），重新整理網頁再試一次。`;
  }
  drawAnalysisPrompt(error);
}

/** problem: why there is no prompt to hand over (the AI buttons step aside for it). */
function drawAnalysisPrompt(problem = '') {
  const prompt = _analysisBase && addQuestion(_analysisBase, document.getElementById('ai-question').value);
  document.getElementById('ai-prompt').value = prompt;
  drawPromptSize();
  document.getElementById('ai-ready').hidden = !!problem;
  document.getElementById('ai-problem').hidden = !problem;
  document.getElementById('ai-problem').textContent = problem;
}

function drawPromptSize() {
  const n = document.getElementById('ai-prompt').value.length;
  document.getElementById('ai-prompt-size').textContent = n || _analysisEdited ? `（${fmtNum(n)} 字）` : '（整理中…）';
}

function onAIQuestionInput() {
  if (_analysisBase && !_analysisEdited) drawAnalysisPrompt();
}

function setAnalysisEdited(edited) {
  _analysisEdited = edited;
  _analysisRun++; // a prompt still being put together doesn't replace what is typed
  document.getElementById('ai-edited').hidden = !edited;
  if (edited) drawPromptSize();
  else buildAnalysisPrompt();
}

// 這個檔的 data-action 等（js/ui/actions.js）
onAction({
  'analysis-edited': () => setAnalysisEdited(true),
  'analysis-reset': () => setAnalysisEdited(false),
  'ai-question-input': () => onAIQuestionInput(),
  'ai-sections-change': () => onAISectionsChange(),
});
