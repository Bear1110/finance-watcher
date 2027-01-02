// 「開始使用」的三步（總覽的清單、導覽的建議順序共用，兩邊的字和順序才不會分家）。

export const GETTING_STARTED = [
  { key: 'expense', text: '記第一筆收支' },
  { key: 'stock', text: '記你的持股' },
  { key: 'snapshot', text: '記這個月的資產快照' },
];

/** 「2. 記你的持股」 */
export const gsStepTitle = (key) => {
  const i = GETTING_STARTED.findIndex((s) => s.key === key);
  return `${i + 1}. ${GETTING_STARTED[i].text}`;
};
