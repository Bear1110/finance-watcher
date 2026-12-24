// 截圖、瀏覽器測試用的假資料（全部是編的，不是任何人的紀錄）。tools/shots.mjs 灌進 localStorage。
// 日期以 today 為準往回推，任何一天跑出來的畫面都差不多。

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function buildFixture(today = new Date()) {
  let id = 1;
  const day = (monthsAgo, d) => {
    const x = new Date(today.getFullYear(), today.getMonth() - monthsAgo, 1);
    x.setDate(Math.min(d, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
    return ymd(x);
  };
  const todayStr = ymd(today);
  const expenses = [];
  const daily = [['飲食', 180, 420], ['交通', 60, 300], ['飲料', 50, 120], ['日用品', 150, 900], ['購物', 300, 2500], ['娛樂', 200, 1500]];
  for (let m = 23; m >= 0; m--) {
    for (let d = 1; d <= 28; d += 2) {
      const date = day(m, d);
      if (date > todayStr) break;
      const [category, lo, hi] = daily[(d * 7 + m) % daily.length];
      expenses.push({ id: id++, type: 'expense', amount: lo + ((d * 37 + m * 53) % (hi - lo)), currency: 'TWD', category, date, note: d === 3 ? '午餐' : '' });
    }
    const rent = day(m, 1);
    if (rent <= todayStr && m > 0) expenses.push({ id: id++, type: 'expense', amount: 18000, currency: 'TWD', category: '住房', date: rent, note: '房租' });
    const sub = day(m, 28);
    if (sub <= todayStr && m > 0) expenses.push({ id: id++, type: 'expense', amount: 390, currency: 'TWD', category: '娛樂', date: sub, note: '影音訂閱' });
    const pay = day(m, 5);
    if (pay <= todayStr) expenses.push({ id: id++, type: 'income', amount: 68000, currency: 'TWD', category: '薪資', date: pay, note: '' });
  }
  expenses.push({ id: id++, type: 'expense', amount: 12000, currency: 'JPY', fx_rate: 0.21, category: '飲食', date: day(5, 12), note: '#東京2026 拉麵' });

  const tx = (symbol, market, action, shares, price, monthsAgo, d) => ({
    id: id++, symbol, market, action, shares, price, fee: market === 'TW' ? 20 : 1, tax: action === 'SELL' && market === 'TW' ? Math.round(shares * price * 0.003) : 0,
    currency: market === 'TW' ? 'TWD' : 'USD', date: day(monthsAgo, d), realized_pl: 0,
  });
  const stock_transactions = [
    tx('2330.TW', 'TW', 'BUY', 1000, 580, 22, 10), tx('0050.TW', 'TW', 'BUY', 2000, 140, 20, 2),
    tx('VOO', 'US', 'BUY', 20, 420, 18, 1), tx('AAPL', 'US', 'BUY', 15, 180, 17, 15), tx('2330.TW', 'TW', 'SELL', 200, 950, 4, 1),
  ];
  stock_transactions[4].realized_pl = 200 * (950 - 580) - 20 - 570;
  const stock_holdings = [
    { id: 1, symbol: '2330.TW', market: 'TW', shares: 800, avg_cost: 580, currency: 'TWD' },
    { id: 2, symbol: '0050.TW', market: 'TW', shares: 2000, avg_cost: 140, currency: 'TWD' },
    { id: 3, symbol: 'VOO', market: 'US', shares: 20, avg_cost: 420, currency: 'USD' },
    { id: 4, symbol: 'AAPL', market: 'US', shares: 15, avg_cost: 180, currency: 'USD' },
  ];
  const asset_snapshots = [];
  for (let m = 23; m >= 1; m--) {
    const i = 23 - m;
    const s = { id: id++, date: day(m, 28), cash_twd: 500000 + i * 15000, cash_usd: 3000, stock_tw_value: 900000 + i * 20000, stock_us_value: 16000 + i * 300, usd_twd_rate: 32 };
    s.stock_value_twd = s.stock_tw_value + s.stock_us_value * 32;
    s.total_asset = s.cash_twd + s.cash_usd * 32 + s.stock_value_twd;
    asset_snapshots.push(s);
  }
  return {
    db: {
      expenses, stock_transactions, stock_holdings, asset_snapshots,
      dividends: [{ id: id++, symbol: '0050.TW', market: 'TW', currency: 'TWD', amount: 4000, withheld: 0, date: day(5, 20) }],
      settings: [{ id: 1, key: 'usd_twd_rate', value: '32' }],
      other_assets: [], managed_accounts: [],
    },
    // 本機快取的日收盤（沒網路時持倉用它估市值）
    cache: { price_history: [{ symbol: '2330.TW', date: day(0, 1), close: 1050, adj_close: 1050 }, { symbol: 'VOO', date: day(0, 1), close: 600, adj_close: 600 }] },
  };
}
