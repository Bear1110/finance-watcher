# 開發說明

## 程式結構

畫面（`index.html`、`js/ui/`、`js/pages/`、`js/app.js`、`css/`）一律呼叫 `api('/api/...')` 取資料。
`api()` 不走網路，而是交給 `js/server/router.js`，由瀏覽器裡的 handler 回應：

畫面程式都是 ES module：要用別的檔的東西就 `import`，給別處用的才 `export`，不經過全域變數。`index.html` 只載入 `js/boot.js`（一般 script，見下）和入口模組 `js/main.js`，其他檔都由它（直接或間接）import。
按鈕、輸入框不寫 `onclick=` 這類行內程式（CSP 不允許）：HTML 標 `data-action="名稱"`（輸入框 `data-change`／`data-input`、表單 `data-submit`），參數放 `data-*`，函式用 `js/ui/actions.js` 的 `onAction({ 名稱: (el, e) => … })` 登記在同一個檔的最後（`test/actions.test.mjs` 擋沒登記、重複登記、沒人用的名稱）。`js/ui` 的共用檔不要 import `js/pages`（會繞成循環，最上層的常數可能還沒初始化）；需要通知頁面時發 document 事件（例如更新報價後的 `quotesrefreshed`）：

| 檔案 | 負責 |
| --- | --- |
| `js/ui.js`、`js/db.js`、`js/cloud/*`、`js/update.js`、`js/fontsize.js`、`css/style.css` 等 | reze-helper 範本的共用檔（`reze.lock.json` 列的那些）：不在這裡改，改 reze-helper 再用它的 `tools/sync.mjs` 帶過來。訊息 `toast`、圖示、按鈕式選單（`data-segmented`）、手機清單（`initListTables`）、進行中的按鈕（`withBusy`）、字體大小（三段，`finance-watcher.fontSize`）都在這裡 |
| `js/ui/*.js` | 兩頁以上會用的東西：`core.js`（格式、跳脫、`api()`；範本的 `toast`、圖示等也從這裡轉出去）、`controls.js`（年份按鈕、ⓘ 說明、各自的視窗、打字確認）、`forms.js`（金額算式、防連按）、`lists.js`（手機清單、選取刪除、復原）、`stocks.js`（股票名稱、持股和交易的一列）、`trade-form.js`（記交易的視窗）、`charts.js`、`datacheck.js`（資料檢查） |
| `js/pages/*.js` | 一頁一個檔（`holdings.js` 持倉、`expenses.js` 收支…，檔頭寫負責什麼）。只有這一頁用的放這裡，第二頁也要用時移到 `js/ui/` |
| `js/app.js` | 網址與換頁、啟動（DOMContentLoaded） |
| `js/main.js` | 入口：載入本機資料、登記 `/api`、開始同步，import 畫面程式；`window.fw` 只給 `tools/` 的瀏覽器檢查用 |
| `js/boot.js` | 一般 script、在 `<head>` 最先執行：眼睛（隱藏金額）在程式載完前就能按、字型樣式檔載到才套用、`main.js` 沒載入時顯示「重新整理」 |
| `js/ui/cloud.js` | 右上角同步狀態、帳號與同步、登入登出、清除這台裝置的資料、新版提醒條；`refreshPage` 用 `sync.onRemoteChange` 登記，拉到新資料後重畫；換帳號時 `sync.onAccountChange` 用範本的 `confirmOver` 問（跟範本 app.js 一樣） |
| `css/style.css` | 範本的共用樣式（不在這裡改） |
| `css/site.css` | 本站的樣式，蓋在 `style.css` 後面：最上面的 `:root` 是本站色票，接著依區塊（導覽列、卡片、按鈕、表格、各頁…）；「跟範本預設不同的地方」一段放範本有、本站不要的；手機按鈕大小一定在最後。手機版（`@media (max-width: 599px)`）寫在電腦版後面 |
| `css/legal.css` | 隱私權政策、服務條款（另外載入 `style.css`、`site.css`） |

新增檔案時：JS 從用到它的檔 import（新的一頁從 `app.js` import）；CSS 寫進 `css/site.css`（不要再開小檔，打開速度見 reze-helper 的 docs/speed.md）。測試會擋漏掉的。

| 模組（js/server） | 負責 |
| --- | --- |
| `../db.js`（範本） | 記憶體資料表 + localStorage、待同步紀錄；表格定義在 `js/config.js` 的 `TABLES` |
| `device.js` | 只存在這台裝置的東西：上次看到的報價（`fw.quotes.v1`）、舊版留下的鍵（字體大小搬到 `finance-watcher.fontSize`、刪 `fw.localSettings.v1`） |
| `sheet_quotes.js` | 沒有代理時，試算表 `quotes` 分頁（sheetId 99）的 `GOOGLEFINANCE` 報價 |
| `router.js` + 各模組的 `route()` | `/api` 路由 |
| `util.js` | 共用的請求解析、回應、日期與數字格式 |
| `amount.js` | 讀使用者打或貼上的金額：去掉幣別符號、全形轉半形、算式（`120000+35000`，金額欄位的 `data-calc`，存檔時用 `amountField` 讀）；收支幣別清單 `EXPENSE_CURRENCIES` 也在這裡（`expenses.js` 轉出）；畫面即時結果、存檔和 AI 匯入共用 |
| `ledger.js` / `lots.js` | 自有帳戶交易的 FIFO 重播（持倉、已實現損益）；`lots.js` 是批次規則，績效的逐日持有成本也用它 |
| `stocks.js` | 持倉、交易、已實現損益；個股視窗（點持倉、總覽近期交易、已實現損益、股利紀錄、持股分布的股票名稱）的最近交易、上次買賣（`/api/stocks/{symbol}/activity`）；它的走勢圖（收盤價、買賣點、均價）在 `twr.js` 的 `/api/stocks/{symbol}/history` |
| `assets.js` / `expenses.js` / `dividends.js` / `managed.js` / `llm.js` / `settings.js` / `backup.js`（備份與還原） | 各功能頁 |
| `managed_history.js` | 代管帳戶每天的價值：持股 × 當天收盤價＋現金（從目前餘額往回推），所以不用記快照 |
| `twr.js` / `twr_calc.js` / `performance.js` / `datacheck.js` | 投資績效（TWR / XIRR）與資料檢查 |
| `market.js` | 報價、匯率、歷史股價、股利歷史、ETF 前十大成分股 |
| `portfolio.js` / `lookthrough.js` | 分析頁：集中度（ETF 本身不標集中，看拆開後最大的公司）、美元佔比；穿透持股（ETF 拆成分股，跟直接持有合併並記下來源） |
| `spending.js` | 收支「跟過去的自己比」：每個支出分類的「平常」（前 12 個月的中位數與中間一半的範圍；至少 2/3 的月份有花才算經常性）、高於平常（去年同月也一樣高的算每年固定費用）、連續偏高的月數、本月到目前 vs 平常一個月，年度跟去年同一段日期比（工作收入＝薪資＋獎金；兩年筆數差兩倍以上就不比次數與每筆金額）、全年預估（已經花的＋已先記的未來支出，都含 #標籤，＋剩下的天數照今年平均）、其他支出＋未分類佔比，歷年分類支出；有 #標籤 的紀錄算一次性，不算進平常也不拿來比。收支頁、總覽提醒、AI 提示詞共用（`/api/expenses/insights`） |
| `expenses.js` | 收支的紀錄、分類、標籤、每月統計；最近 7 天、月曆（`monthDays`，顏色跟這個月花錢日子的中位數比）、記帳視窗的「常用」（`usualItems`，90 天內記過 4 次以上，`/api/expenses/usual`）也在這裡算 |
| `recurring.js` | 收支頁「每月固定」：從紀錄找出每月固定的同一筆（同類型、分類、幣別、金額；最近 4 個完整月份有 3 個月、上個月也有、每月最多 2 筆、日期前後 5 天內，#標籤 不算），列出這個月還沒記的；「記上」打開預先填好的記帳視窗，✕ 只略過這個月（同步的設定 `recurring_dismissed`）（`/api/expenses/recurring`） |
| `annual.js` / `annual_tax.js` / `annual_prompt.js` | 年度總覽（`#annual`；依序是數字與存下的回顧、報稅資料、提示詞）：一年的淨資產變化與來源、收支與儲蓄率、固定支出、投資報酬與大盤、交易成本、股利、已實現損益；產生給使用者自己 AI 的年度回顧提示詞（帶上去年存下的回顧，讓 AI 對照計畫）；貼回來的回顧一年一份存在同步的 `annual_reviews` 表（連同當時的數字）。稅務、健保門檻每年可能修法，提示詞只列相關數字和股利計稅方式的粗估（`incometax.js`），請 AI 提醒以官方公告為準 |
| `profile.js` | 關於你：使用者自填的財務狀況（存成一個 `profile` 設定；每月生活費仍是 `monthly_expense`），帶進 AI 提示詞；「股市大跌時」壓力測試（`/api/profile/stress`） |
| `names.js` | 股票名稱（代號旁的「台積電」「Apple Inc.」）：台股用證交所公開資料的中文名稱（經代理的 `/tw-names`），其他用 Yahoo 的名稱；存在本機快取表 `stock_names`（不同步），頁面和 AI 提示詞共用。畫面上一律用 `ui/stocks.js` 的 `stockHTML` / `stockText` 顯示股票 |
| `aiimport.js` | AI 匯入（收支、股票交易、資產快照）：產生只有格式說明的提示詞、寬鬆解析 AI 回覆、預覽與判斷重複、整批寫入；過去日期的資產快照用績效序列補當天的股票市值與匯率 |

## 資料與同步

- `js/config.js` 的 `TABLES` 定義每張表的欄位型別與 sheetId；有 sheetId 的表同步到試算表，`price_history*`、`stock_names` 只是本機快取。資料層（`js/db.js`、`js/cloud/*`）是範本的，舊版的 `fw.db.v1`／`fw.cache.v1` 第一次打開時搬成每表一個鍵（`fw.t.<表>.v1`），待同步的修改一起搬（`test/site-compat.test.mjs`）
- 每次寫入先存 localStorage 並記為待同步（`pending`），之後：讀整份試算表 → 以列為單位套上本機的修改（最後寫入者勝）→ 寫回有變動的分頁
- 新增列的 id 以時間產生（範本 `db.js` 的 `nextId`：`Date.now()*100+亂數`，一定比表裡現有的大），兩台裝置離線新增不會撞號；匯入的舊 id 保留，外鍵（`account_id`）不用轉換
- 列的身分：多數表用 `id`，`stock_holdings` 用 `symbol`，`settings` 用 `key`
- 分頁用固定 sheetId 辨識（`js/config.js` 的 `TABLES`，只能新增不能改號），使用者改分頁名稱不會壞；欄位依標題名稱對應
- 寫入分頁時一次寫完，多出來的尾巴在同一次寫入裡清成空白，寫到一半失敗也不會留下空分頁；使用者自己加的欄位照原樣留著
- 收支可以記外幣（`expenses.js` 的 `EXPENSE_CURRENCIES`）：每筆存當天的市場匯率 `fx_rate`（`{幣別}TWD=X` 當日或前一個交易日收盤，可手動改），統計一律換算台幣；沒有 `fx_rate` 的舊美金紀錄用設定的 USD/TWD 匯率。離線時查不到匯率就先用同幣別最近一筆的匯率估算（`fx_pending=1`），之後有網路時 `/api/expenses/refresh-fx`（收支頁載入、恢復連線時）換成市場匯率；從沒記過的幣別離線時要手動填匯率。新增時預設上次用的幣別（本機 localStorage `expenseCurrency`）
- 收支的 #標籤（一趟旅行、一個專案）就寫在備註裡（`#日本2026`，手機的全形 `＃` 也算，存原文），不另開欄位：記帳視窗列出最近用過的標籤一鍵加上（每顆有 ✕ 可以不再推薦，存在同步的設定 `hidden_tags`；新增紀錄（含 AI 匯入）又用到就自動恢復，改舊紀錄不算）。什麼算標籤（`TAG_RE` / `noteTags`）和隱藏規則都在 `expenses.js`，半形 `#` 直接接在文字後面不算（信用卡帳單的店名），接在另一個標籤後面、或全形 `＃` 照算；明細點標籤＝搜尋該標籤（不分月份），搜尋結果顯示日期範圍與前三大支出分類
- 收支分類可以在「設定 › 收支分類」合併（`/api/expenses/merge-category`，舊紀錄一起改）或隱藏（同步的設定 `hidden_categories`，`"type:名稱"`）；隱藏的分類不出現在記帳視窗，新增紀錄（含 AI 匯入）又用到就自動恢復

## AI 匯入

流程：勾選種類 → 產生提示詞（只有格式說明，不含使用者資料）→ 用 `chatgpt.com/?q=` / `claude.ai/new?q=` 開啟或複製 →
使用者在 AI 那邊貼上自己的資料或截圖 → 把回覆貼回來 → `/api/ai-import/parse` 預覽 → `/api/ai-import/commit` 寫入。

回覆格式是一個外框分區：`{ "format": "finance-watcher-import", "version": 1, "expenses": [...] }`。
目前有收支（`expenses`）、股票交易（`transactions`）與資產快照（`asset_snapshots`）。新增一種（例如股利）只要在 `aiimport.js` 的 `KINDS`
登記一項（介面見檔案開頭說明），再在 `pages/ai-import.js` 的 `IMPORT_COLUMNS` 補上預覽欄位、`IMPORT_PAGES` 補上匯入後看哪一頁。

股票交易的特別處理：
- 分割：成交價約為當日（已還原分割的）收盤價整數倍時，視為分割前的交易，換算成分割後的股數與價格（需要行情代理）
- 賣出時持股不足（例如對帳單只涵蓋後面幾個月）：有損益金額就當「歷史損益」匯入（`pl_manual`，不扣持股），沒有就列為錯誤
- 已有「匯入持倉」建立的持股時提醒，避免實際買進再匯入一次造成重複
- 沒給手續費與稅的台股交易依設定的折扣估算
- 「以對帳單取代」（`mode: 'replace'`，`transactions.plan()`）：對帳單期間（AI 抄的查詢期間，沒有就用最早～最晚交易日）內，
  這次出現的股票的自有帳戶舊交易全部刪掉、換成對帳單；期間開始前的持股 = 目前持股 − 對帳單淨買進 − 留下來的交易淨買進，
  存成一筆匯入持倉（沿用舊匯入持倉的成本，沒有就用目前均價）。合計列對不上、有無法匯入的列、倒推出負數時不允許取代

停用的表（`budgets`、`stock_snapshots`、`llm_conversations`）已不在 `TABLES`，不再同步；試算表裡的舊分頁可以自行刪除。它們的 sheetId（7、8、12、13）列在 `js/config.js` 的 `RETIRED_SHEET_IDS`，新表不能再用。本機殘留的待同步紀錄在載入時略過。

## 股利頁

由上而下：數字 → 待記錄的股利（主要的記錄方式，開頁就自動比對）→ 接下來的股利／股利來源（電腦並排）→ 紀錄。手動新增和編輯是例外情況，放在視窗 `modal-dividend`。

## 待記錄的股利

`dividends.js` 的 `dividendSuggestions`：Yahoo 的除息（`events=div`）與分割（`events=splits`）× 除權息前持股。
- 台股配股在 Yahoo 是比例小於 2 的「分割」（`1030:1000` = 每千股配 30 股），列成配股建議；匯入後是交易紀錄裡**價格 0 的買入**（日期為除權日，不足一股的不列）。比例 ≥ 2 是真的分割（0050 的 1 拆 4），不當配股；美股的分割也不處理（AI 匯入已換算）
- Yahoo 的舊現金股利已經除以之後每次的分割比例，台股估算時把配股的部分乘回來（例：2884 2024 年 1.188101 → 1.2）
- 估計入帳日到了的才算「待記錄」（`due`，預設勾選）；還沒到的在時間軸，要提早記時從說明行打開
- 不想記的按「略過選取的」：存在設定 `dividends_skipped`（`代號|除權息日|cash 或 stock`），建議、時間軸、資料檢查都不再列出，可以整批放回來
- 價格 0 的買入：不算投入的錢，TWR 不用它的 0 當當天的價格；已實現損益的 % 本來就把零成本的賣出排除

## 報稅資料（年度總覽）

`annual_tax.js` 的 `taxSummary`，頁面與 AI 提示詞共用：
- 美元一律依當天匯率（`price_history` 的 USDTWD 收盤，`rateOn`）；沒有每日匯率時退回目前匯率並在卡片註明
- 年度總覽的「已實現損益」跟績效頁同一個定義（帳本的 realized_pl × 賣出日匯率）；「損益」頁（`stocks.js` 的 `summarizeRealized`）的損益和股利則都用目前匯率；報稅卡的美股已實現損益是報稅口徑：賣出價款（賣出日匯率）－各批成本（買進日匯率），含匯差（`usdGainsTWD`，走帳本同一套 `walkFIFO`／`sellPL` 規則）。海外財產交易虧損以 0 計
- 補充保費是股利紀錄「已扣稅費」的加總，不另外重算；卡片逐筆列算式，金額和 `NHI_RATE` 算出來的對不上就標「股利紀錄填的」
- 台股 ETF 只有股利所得（54C）、利息所得（5A）要扣補充保費、要報稅，見下一節；沒查組成的不猜，另外列出筆數
- 配股以面額 10 元計入股利所得（`tw_bonus`）
- 股利合併／分開計稅（`incometax.js`）：以全年薪資粗估哪個划算，和換另一種的股利門檻。薪資用收支的薪資＋獎金，今年還沒過完時和「關於你」的收入取大的；假設單身、無扶養、標準扣除額
- 級距、免稅額、扣除額每年公告，放在 `incometax.js` 的 `YEARS`（一年一筆、附出處）；沒有的年度不估，不拿別年的代用。每年底財政部公告後加一筆。最低稅負制的門檻仍不寫死

## ETF 配息組成

`etfmix.js`，畫面是股利頁「股利紀錄」的「AI 查 ETF 組成」視窗（報稅卡也能開）：
- Yahoo 沒有配息組成，所以產生提示詞請使用者自己的 AI 上網查，貼回 JSON、預覽、勾選後套用。提示詞只放代號和日期，不放股數、金額
- 查到的存同步表 `etf_payout_mix`，一次配息一筆（代號＋除息日，沒有除息日的用紀錄日期）；規則 `taxedIncome`／`nhiPremium` 在 `dividends.js`，匯入估算、接下來的股利、報稅卡共用
- 只更正程式估的金額，使用者自己填的不動：股利紀錄的 `estimated`（1 程式估的、0 使用者填的、null 舊紀錄，看金額是不是整筆 × 2.11%），改過金額就變 0。沒查過的 ETF 不扣、標「待核對」

## 接下來的股利（未來 12 個月）

`dividends.js` 的 `forecastDividends`（`GET /api/dividends/forecast`），跟股利建議共用同一份 Yahoo 資料與快取（至少往回兩年、往後一年，才抓得到已公告的除息日）：
- 待入帳＝股利建議裡還沒記錄的現金股利（除息日當時的股數），不另算一套；過了估計的入帳日就移到「待記錄的股利」
- 已公告的除息日照公告；其餘是過去一年每次配息、一年後用現在的股數再配一次。和真實除息日相差不到「配息間隔的一半」的視為同一次，不重複算
- 入帳日＝除息日＋這檔過去紀錄的入帳天數中位數（沒有除息日的紀錄對到 Yahoo 的除息日；日期等於除息日的是匯入後沒改過的，不採計），沒有紀錄時台股 30 天、美股 14 天
- 畫面是時間軸，重點是時間點：不加總、不畫長條、不列沒配息的月份（每年配的都不一樣，去年的金額加起來沒有意義）。還沒公告的只寫到上／中／下旬，金額標「參考」

## 單次殖利率

`divyield.js`（`GET /api/dividends/yields`），股利紀錄和接下來的股利（已除息的）共用：每股配息 ÷ 除息前一個交易日收盤價，稅前、不換算年化。
- 顯示時才算，不寫進紀錄。沒有除息日的紀錄用入帳日對 Yahoo 的除息日（`matchPayout`），附近有好幾次時看「股數 × 每股」和金額差不到 10% 的；對不到不猜，顯示「補除息日」
- 使用者填了除息日但 Yahoo 沒有那次配息時，每股用紀錄的稅前金額 ÷ 除息前股數
- 收盤價用 `twr.js` 的快取。股票分割或配股後 Yahoo 會改寫整段歷史，`syncPriceHistory` 發現同一天的收盤價不同時整檔重抓

## 行情

Yahoo Finance 沒有 CORS，瀏覽器不能直接呼叫。`market.js` 的請求經過代理轉送：大多是 Yahoo chart API（`/v8/finance/chart`），穿透持股另用 `quoteSummary` 的 `topHoldings`（`/v10/finance/quoteSummary`，Yahoo 要 cookie + crumb，由 Worker 代拿；只允許 `quoteType`、`topHoldings` 兩個模組）。台股中文名稱走 Worker 的 `/tw-names?codes=2330,0050`（Worker 用證交所的上市每日收盤清單，查不到的上櫃／興櫃再逐一查證交所 ISIN 頁；結果快取一天。櫃買中心的 openapi 會擋 Cloudflare，不能用）。美股現價另外走 Worker 的 `/live?tickers=AAPL,VOO`（Tiingo 24x5 報價）：Yahoo 只有正規盤和盤前／盤後，沒有 2026-12-06 起的夜盤；Tiingo 有每個時段，報價會帶時段（盤前／盤後／夜盤，畫面標在漲跌幅旁）。token 存在 Worker 的 secret（`cd worker && npx wrangler secret put TIINGO_TOKEN`），不進 repo；沒設或 Tiingo 不回（免費方案每小時 50 次）時，美股照舊用 Yahoo 的價格。Worker 改過要重新部署：

1. Cloudflare 後台 → Workers → 建立 → 貼上 `worker/yahoo-proxy.js` → 部署
2. 把 `ALLOWED_ORIGINS` 改成自己的 GitHub Pages 網域
3. 網址填進 `js/config.js` 的 `DEFAULT_YAHOO_PROXY`

某一檔的報價沒抓到（代理掛掉、Tiingo 額度用完、離線）時，`stocks.js` 的 `fallbackPrice` 用本機快取的最近一天收盤價，沒有就用均價，不會把它當成市值 0；持倉現價底下標出來源，總覽淨資產下方提醒哪幾檔是估的（`missing_quotes`）。自動擷取快照的股票市值（`portfolioValues`）沒有套用這個備援。

沒有代理時：即時報價與 USD/TWD 匯率改用試算表 `quotes` 分頁的 `GOOGLEFINANCE` 公式（需登入）；
投資績效、股利建議、資料檢查的漏記股利項目、穿透持股、股票名稱無法使用，會顯示說明。部分台股 ETF 在 `GOOGLEFINANCE` 可能查不到報價（已知限制，平常走代理不受影響）。

## Google Cloud 設定

1. 建立專案，啟用 **Google Sheets API** 與 **Google Drive API**
2. OAuth 同意畫面：外部；範圍 `drive.file`、`openid`、`userinfo.email`（都是非敏感範圍）
3. 憑證 → OAuth 用戶端 ID → 網頁應用程式；已授權的 JavaScript 來源：`https://<帳號>.github.io`、`http://localhost:8000`
4. 用戶端 ID 填進 `js/config.js` 的 `CLIENT_ID`
5. 只給自己用可以停在「測試中」並把自己加為測試使用者；要公開時把 `privacy.html`、`terms.html`（英文版 `-en.html`）的網址填進 OAuth 同意畫面，再改成「正式版」。改了權限範圍或外部服務記得同步更新這兩頁

## 本機開發

```sh
npm ci                       # 只有 esbuild（合併壓縮用，測試也會跑一次）
python -m http.server 8000   # ES modules 必須透過 HTTP 載入；直接開原始檔，不用先建置
node --test                  # 單元測試（FIFO、TWR、代管帳戶、股利估算、收支統計與跟過去比、AI 匯入、配色對比）
```

瀏覽器檢查（用 `tools/fixture.mjs` 的假資料，不碰真的資料、不連外；需要 playwright-core，見 `tools/harness.mjs` 開頭）：

```sh
export PLAYWRIGHT=<playwright-core 的 index.js> BROWSER=<chrome 執行檔>
node tools/flows.mjs .               # 容易出事的流程：未登入、讀取失敗、連按儲存、刪除後復原、打字確認、網址與上一頁、捲動位置、鍵盤…（有失敗就非 0 結束）
node tools/shots.mjs . /tmp/shots after   # 360／390／768／1440 各頁截圖，同時查左右捲動／超出螢幕、手機上小於 44px 的按鈕
node tools/updates.mjs               # 建置後的網站：離線打開、有新版時換過去（改 sw.js、js/update.js、tools/build.mjs 要跑）
# 前兩個也可以對建置後的網站跑：npm run build，再把 . 換成 dist
# 改版前後對照：git worktree add /tmp/fw-old <舊 commit>，再對那個資料夾跑一次 shots（前綴 before）
```

網址（`https://bear1110.github.io/finance-watcher/`）寫死在：`index.html` 的 canonical 與 `og:*`、`worker/yahoo-proxy.js` 的 `ALLOWED_ORIGINS`、Google Cloud 的 OAuth 已授權來源。換網域或 repo 名稱時要一起改。

新手導覽：步驟在 `js/tour.js` 的 `TOUR_STEPS`，要框住的元素在 `index.html` 用 `data-tour` 標記。改版面時保留這些屬性，否則該步會改成畫面中央、沒有框。

## 打開要快

數字先出來，慢的東西在後面補：

- 報價：剛打開時先用這台裝置上次看到的報價（`?quotes=saved`，存在 `fw.quotes.v1`）顯示並標「更新中…」，新報價回來再換上
- 圖表：`js/ui/charts.js` 的 `drawLines` 等數字顯示後才載入 Lightweight Charts、畫圖；內容沒變就不重畫
- 外部的字型、程式不可以擋住畫面：樣式檔用 `media="print" onload`，程式庫放 `vendor/`

量速度時要讓報價「慢慢回來」，不能只擋掉：擋掉會立刻失敗，看不出在等誰。

## 安全：CSP

`index.html` 開頭的 Content-Security-Policy 限制網頁只能連到列出的網域，就算有惡意程式碼混進來也很難把資料送出去。

- 新增外部服務（換 Yahoo 代理網址、加新 API）時，要同步更新 `connect-src`，不然請求會被瀏覽器擋下來
- 走勢圖的 Lightweight Charts（TradingView，Apache-2.0）放在 `vendor/`，跟網站一起發布（從別的網站載入，那邊慢的話圖就出不來）。升級時用 npm 官方套件的 `dist/lightweight-charts.standalone.production.js`，檔名的版本要一起換，`js/ui/charts.js`、`sw.js` 也要改。授權要求標示出處：圖上的標誌關掉了，改寫在「設定 › 關於」，那一行和連結不能刪

## 部署

推到 `main` 後，GitHub Actions（`.github/workflows/site.yml`）會跑測試、用 `tools/build.mjs` 產生網站、發布到 GitHub Pages；**測試沒過就不發布**，線上維持原本的版本。倉庫 Settings → Pages 的 Source 要選「GitHub Actions」。

`tools/build.mjs`（跟 reze-helper 的同一套做法）用 esbuild 從 `js/main.js` 把所有模組打包成一檔（路徑不變），`js/boot.js` 只壓縮，CSS 一個檔一份（`css/style.css`、`css/site.css`，加上版本），並把這一版的內容雜湊寫進 `index.html`（`data-build`）和 `sw.js`。不用手動改版本號；沒有改到網站內容的 push（文件、測試）雜湊不變，使用者也不會收到更新。

使用者打開時直接用裝置上存好的版本，新版在背景下載：

- `sw.js`：整套檔案一起存、一起換；新版裝好先等著，不會新舊檔案混用。
- `js/update.js`：決定什麼時候換。剛打開還沒碰畫面就自動換；已經在用就顯示提醒條，不打斷正在填的內容。

## UI 準則

`test/ui.test.mjs` 會檢查標題列、提示行和下拉選單的規則。

### 卡片標題列（`.card-header`）

```
┌──────────────────────────────────────────────────────────┐
│ 標題 ⓘ 狀態小字             [切換][篩選] [次要按鈕] [主要按鈕] │  ← .card-header
│ 這張卡是什麼、怎麼用的一行說明                                │  ← p.form-hint.card-hint
│ 內容…                                                     │
│ 內容下方的補充（選用）                                       │  ← p.form-hint.chart-note
```

- **左邊是標題** `<h3>`：名詞定義、公式放在 h3 的 `title` 並加「ⓘ」（手機點了也會顯示，見 `initTapTips`；要附來源連結就加 `data-tip-href`）；會變的狀態（報價時間、日期區間、筆數）放在 h3 裡，用 `<small class="card-meta">`。
- **右邊只放控制項**：切換、篩選、按鈕、圖表圖例，包在 `<div class="header-actions">`。
- **按鈕順序**：切換／篩選 → 次要（`btn btn-outline btn-sm`）→ 主要（`btn btn-primary btn-sm`，一張卡最多一個，放最右）。成對的動作（買入／賣出）維持自然順序。AI 匯入是 outline 按鈕加 `sparkles` 圖示。
- **說明行**：標題列正下方 `<p class="form-hint card-hint">`；內容下方的補充用 `form-hint chart-note`。不要用 inline `style` 調間距，也不要另外取 `xxx-hint` 的 class（真的要微調就用 id）。

### 數字、顏色、圖表、表單

- 數字卡片：`.dash-stats` 網格 + `.stat-card`（`.stat-label` / `.stat-value` / `.stat-sub`），用 `setStat(id, html, sub)` 寫入。一排 4 張；分組時上方加 `.stats-group-label`。
- **配色**：`css/site.css` 的 `:root`（蓋過範本 `css/style.css` 的 `:root`）是唯一的顏色來源（Warm Minimal 深色）：三層底色 `--bg-primary`（頁面）／`--bg-card`（卡片）／`--bg-input`（輸入框、hover），用底色深淺分層、少用框線陰影。文字色在三層上都要 ≥ 4.5:1，`test/contrast.test.mjs` 會擋；換色也要同步 `theme-color`（index、privacy、terms、manifest，同一個測試會擋）。半透明底用 `color-mix(in srgb, var(--x) 10%, transparent)`（舊瀏覽器的備援在 `:root` 下面的 `@supports`）。`:root` 有 `color-scheme: dark`：日期選擇器的圖示和彈出的日曆、下拉選單、捲軸才會是深色（拿掉的話日曆圖示會變成黑色、在深色欄位上看不到；測試會擋）。圖表不能用 `var()`：讀 `THEME`（載入時讀一次）或 `cssVar('--x')`，不要在 js 寫死色碼。
- 成功／警告／危險（`--green` / `--yellow` / `--red`）**不能是唯一的訊號**：配 ✓ ⚠ 圖示、+/−、或文字。實心綠／紅按鈕上的字用 `--on-status-fill`（深色；白字在上面不到 3:1）。
- 藍色：亮藍 `--accent` 只給小東西（文字、連結、圖示、圓點）；大面積用沉穩的藍：實心塊配 `--on-accent-fill` 字用 `--accent-fill`（選到的日期、切換按鈕、右下 ＋），主要按鈕是深藍淡底配淺藍字（`--accent-tint` / `--accent-on-tint`，`.btn-primary` 已經套好），勾選框也用 `--accent-fill`。不要寫 `background: var(--accent)`（`test/ui.test.mjs` 會擋）。
- 金額與百分比用 `fmtTWD` / `fmtPL` / `fmtPct` / `fmtWan`（隱私模式自動遮蔽），正負色用 `plSpan(v, fmt)` / `plClass(v)`，不要自己 `toLocaleString`。
- 長條用 `.source-bar.cat-track`；多個來源堆疊加 `.lt-stack`，顏色 `--lt-0`…`--lt-5`（`--lt-5` 是「其他」）。列表的一列用 `.pf-row`（`.pf-row-head` / `.pf-row-sub`）。
- 折線圖用 `drawLines` + `chartLine`（% 的加 `...PCT_AXIS`），大盤線顏色用 `BENCH_COLORS`。數字顯示在圖的上方，不用跳出的小框。線上的記號（買賣點、最大跌幅）用 `marks`，正負分色用 `under`。長條圖用網頁本身畫（`.month-bars`），不用圖表庫。
- 彈出視窗用 `<dialog class="modal-overlay">` 包 `.modal`，開一律用 `openForm(id)`（`ui/controls.js`：先算好計算欄位再呼叫範本的 `openDialog`），存好要關用範本的 `closeDialog(id)`；✕、Esc、點背景走範本的 `dismissDialog`：填到一半會先問要不要放棄（瀏覽器內建：焦點留在視窗裡、背景不能操作；手機全螢幕）。開著的視窗在瀏覽器最上層，z-index 蓋不過它：要浮在視窗上面的東西（訊息、點 ⓘ 的說明小框）做成 `popover` 並用 `raise(el)` 拉到最前面。
- 彈出視窗的表單是**一欄、由上往下讀**，照使用者想的順序排欄位；儲存列（`.form-actions`）固定在視窗底部，長表單捲動時也按得到。
- 開視窗時焦點放哪由 `openDialog` 處理（`focusFirstField`）：有滑鼠的電腦放在第一個欄位，手機放在視窗本身；要從別的欄位開始就在開完後自己 `focus()`（例如收支先填金額）。
- **滑過效果（`:hover`）一律包在 `@media (hover: hover)` 裡**：手機點一下會一直留著 :hover，看起來像選到。`test/hover.test.mjs` 會擋沒包的。
- 離開欄位時不要立刻改下面的版面（收起 ＋−×÷、多一行訊息）：手機上點別的按鈕時焦點在按下那一刻就離開，版面一跳點擊就落空，要等點擊結束再改（見 `initCalcInputs` 的 `afterTap`）。
- 單一勾選框（勾選＋一句說明）用 `<label class="inline-check">`；一組選項清單用 `.llm-check`；每項要多一行說明時外面包 `.check-grid`、文字包 `<span class="check-text"><strong>名稱</strong><small>說明</small></span>`。
- **金額欄位可以打算式**（`120+85`、`1860/3`、`總成本÷股數`）：收支、股利、手續費、稅、均價、現金、市值、其他資產這類「錢」的欄位用 `<input data-calc>`（不要 `type="number"`；文字框、手機數字鍵盤由 `initCalcInputs` 設定）。底下會自動出現計算結果，手機點進欄位時多一排 ＋−×÷。送出時傳原本打的文字，由 `js/server/*` 用 `amount.js` 的 `amountField` 算（也擋負數；編輯時原本就是負數的可以照存，畫面上則是開啟／填入表單時的值可以照存）；畫面自己要用數字（例如換算台幣的提示）就用 `calcValue(input)`。股數、成交價、匯率、百分比、年份維持一般數字框。`test/ui.test.mjs` 會擋沒標的金額欄位。
- **寫入防呆**：會寫資料的表單一律 `data-submit="save-x"` 加上 `onAction({ 'save-x': (el, e) => guardSubmit(e.target, () => submitX(e)) })`（範本的 `guardSubmit`：儲存中不能再送；`test/site-ui.test.mjs` 會擋），表單外的寫入按鈕用 `(el) => withBusy(el, fn)`。刪掉就回不來、又影響很多筆的動作（清除資料、清除交易）用範本的 `confirmTyped({ title, body, restore, word, confirmLabel, onConfirm })`（開在 `#modal`）：列出影響、要打字才能按；一次刪多筆後用 `undoToast` 給 15 秒「復原」（server 端 `db.takeWhere` 取回刪掉的列、`db.insertMissing` 放回）。
- 清單要一次刪多筆（交易紀錄、收支明細）用範本的 `ListSelect`（`js/ui.js`，樣式在 `css/style.css`；寫法見 reze-helper 的 docs/ui-guidelines.md）：選取刪除按鈕放在搜尋框旁邊 `.list-search-row`；只刪目前列出的，`remove` 裡先用 `confirmOver` 列出會刪什麼，刪完用 `ui/lists.js` 的 `undoToast` 給 15 秒「復原」。
- 不用瀏覽器的 `confirm()`／`alert()`／`prompt()`（範本的 `test/ui.test.mjs` 會擋）：要問用 `confirmOver`（單筆刪除用 `ui/lists.js` 的 `deleteRecord(url, { title, items }, reload)`）、`confirmModal`、`confirmTyped`。
- 表格在手機（< 600px）預設左右滑動。一列一筆的清單（交易、股利、快照…）加 `class="m-list"`：手機上每列變成一塊，欄位名稱自動從表頭抓（`ui/lists.js` 的 `labelListTable`，不用改產生列的程式）。在表頭 `<th>` 標 `data-m` 決定位置：`top` 第一行、`end` 第一行右邊的主要數字、`wide` 自己一行（備註）、`act` 按鈕、`end-act` 按鈕接在 `end` 後面（欄位少的清單）、`hide` 手機不顯示；沒標的是下方有小標的欄位，名稱太長用 `data-short`。本來就是矩陣的（績效的各期間比較、滾動一年）標 `class="scroll-grid"`；持倉表是例外，手機上有自己的三行版面（`.holdings-table`），其餘細節點開個股看（`test/ui.test.mjs` 會擋兩者都沒標的新表格）。
- **少用下拉選單**：固定的少數選項（5 個以內、名稱短，例如市場、買賣、幣別、比較大盤）直接顯示成一排按鈕：在 `<select>` 加 `data-segmented` 即可（照常用 `onchange`、`.value`；按鈕字太長就給 `<option data-short="短名">`；程式重建選項後呼叫 `segmentSelect(sel)`）。會隨資料增加的清單（年份篩選）用 `data-segmented="6"`：前 6 個是按鈕，其餘收進「更多 ▾」（`data-more` 改文字，例如「更早」）。選項很多又沒有常用的幾個（幣別清單、分類）、或像收支頁那樣有前後箭頭的月份／年份，才用下拉；真的要保留下拉就加 `data-keep-select`。圖表的檢視切換（期間、市場）沿用 `.chart-type-toggle` 按鈕組。
- **一排按鈕要不要拉滿**：手機（< 600px）上自己佔一行的（包在 `.chart-controls`）和表單欄位裡的（`.form-group`）拉滿，跟卡片、輸入框對齊；和標題或按鈕同一行的（`.header-actions`、`.card-header`）維持原寬。電腦一律不拉滿。樣式已經共用，放對容器就好，不要各頁自己寫。

### 版面

- **每個畫面一個網址**（`app.js` 的 `ROUTES`）：`#overview`、`#holdings`、`#transactions`、`#expenses`、`#settings`、`#ai`、`#import`… 瀏覽器的上一頁回到上一個畫面，重新整理、加書籤也停在同一頁。換頁一律走 `go("路由")`／`goToTab(tab, sub)`（改網址 → `hashchange` → `navigate()`），不要直接切 class；新的頁面或子分頁要加進 `ROUTES`。每個網址記住自己捲到哪（上一頁、按分頁回去回到原位），從卡片或連結特地過去的（`goToTab`）從最上面開始。視窗（`<dialog>`）和篩選不進網址。
- **手機（`pointer: coarse`）可以點的東西至少 44×44px**：規則在 `css/site.css` 的最後一段（元件自己的 min-width 才蓋不掉）；句子或表格裡的按鈕用負的上下 margin，點擊範圍夠大但不撐高那一行；要一起分寬度的一排（底部分頁、快照月份）在那裡設 `min-width: 0`。`tools/shots.mjs` 會列出還不到 44px 的。
- 鍵盤：全站一致的焦點框 `--focus-outline`（不要 `outline: none`；在會裁切的框裡用負的 `outline-offset`）。
- 資料新不新要看得到：淨資產卡片底部的資料狀態（`renderDataStatus`）分開寫各市場報價、匯率各自上次成功的時間，缺報價或匯率太舊變 ⚠；雲端同步看右上角，不重複。只有讀取失敗會放到總覽最上面：保留上次的數字並說明是幾點的資料，不要清成 0。「沒有資料」和「真的是 0」要分開（收支圖沒紀錄的月份不畫，server 給 `no_data`）。
- 每頁最重要的數字要在手機第一個畫面就看得到：提醒一次只攤開一則（其他收在「還有 N 項提醒」），教學說明用 `<details>` 預設收起。
- 一列有兩組以上的切換按鈕時包在 `.chart-controls`（放不下就換行，手機上每組自己左右滑）；不要用大顆的 pill 按鈕當篩選。

### 文字

- 說明寫「使用者能做什麼、這個數字代表什麼」，不寫實作細節。
- 數字附單位與比較基準（「比上月同期」「佔淨資產」）；估算或假設要寫出來。

## 待辦

- [x] 建 OAuth 用戶端 ID，填進 `js/config.js`（專案 finance-watcher-513403）
- [x] 部署 Yahoo 代理（`cd worker && npx wrangler deploy`），填進 `js/config.js` 的 `DEFAULT_YAHOO_PROXY`
- [x] 隱私權政策頁與服務條款（`privacy.html`、`terms.html`（英文版 `-en.html`），OAuth 正式版需要）
- [x] Logo 與圖示（焦慮看盤小熊）：原圖在 `icons/src/`，用 `python tools/make-icons.py` 產生所有尺寸，分享預覽圖的模板是 `tools/og.html`（用法見腳本開頭）
