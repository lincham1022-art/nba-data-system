NBA 資料整理系統 第 1 週程式包

內容
gas/Code.gs - Apps Script 寫入 API（ping、testWrite、createScenario、resetScenario、validateTrade、submitTrade）
gas/appsscript.json - 資訊清單（已開 Sheets 進階服務、網頁應用程式設定）
web/api_test.html - 讀寫測試頁（CORS POST、Sheets API 分批讀、IndexedDB 快取、交易測試）
importer/ - 本機匯入腳本 fetch_nba.py -> transform.py -> validate.py -> upload_sheets.py
NBA 試算表.xlsx - 原檔 + 已填黃色格子（league_rules 門檻、兩季薪資上限），其他沒動

步驟 1 試算表上雲端
上傳 xlsx 到 Google Drive -> 用 Google 試算表開啟 -> 另存為 Google 試算表格式
共用 -> 知道連結的任何人可檢視（前端用 API 金鑰讀取需要）
記下試算表 ID（網址 /d/ 與 /edit 之間）

步驟 2 部署 Apps Script（打通寫入）
試算表 -> 擴充功能 -> Apps Script -> 貼上 Code.gs
專案設定 -> 勾「在編輯器中顯示 appsscript.json」-> 貼上 appsscript.json（或左側「服務」手動加 Google Sheets API）
執行 setup() -> 授權 -> 建出 metadata、_api_test 分頁
執行 runSelfTest() -> 記錄應該 5 行都是 OK（1 筆合法 + 4 種違規）
部署 -> 新增部署作業 -> 網頁應用程式（執行身分：我、存取權：所有人）-> 複製 /exec 網址
改了程式要「管理部署作業 -> 編輯 -> 新版本」，網址才會跑新程式碼

步驟 3 測試頁
Google Cloud Console -> 啟用 Google Sheets API -> 憑證 -> 建立 API 金鑰（建議限制只能呼叫 Sheets API）
用瀏覽器開 web/api_test.html -> 填 /exec 網址、試算表 ID、API 金鑰
依序按 GET ping -> POST ping -> testWrite（_api_test 多一列 = 寫入打通）
再按 simulateFailure -> 應該回錯誤且沒有新增列（報告「原子性」的展示素材）
直接雙擊開檔（file://）若 fetch 被擋，就在資料夾跑 python -m http.server 再開 http://localhost:8000/web/api_test.html

步驟 4 匯入資料（本機，2 天止損）
cd importer -> pip install -r requirements.txt
python fetch_nba.py --season 2024-25 / --season 2025-26（含逐場明細一季約 1 小時，中斷後重跑同一行會續抓）
趕時間就加 --no-detail（只要 3 個請求，但沒有各節比分與先發，檢核第 54、55 項會亮違規）
python transform.py --seasons 2024-25,2025-26 -> out/*.csv
python validate.py --date 2026-02-10 -> PK/FK、各節加總、oreb+dreb、冗餘 season_id 一致性 + 實測 JSON 大小 + 該日各隊人數
服務帳戶金鑰存成 importer/service_account.json，試算表共用給它（編輯者）
python upload_sheets.py --sheet <試算表 ID> -> 先跑 validate，有違規就不上傳；寫完更新 metadata（每季列範圍）

步驟 5 模擬交易試跑（第 3 週的事，後端已先寫好）
測試頁 createScenario（base_date 2026-02-10 = 交易截止日後）-> 改交易 JSON -> validateTrade -> submitTrade
排練完按 resetScenario -> 刪掉情境內所有模擬交易、陣容重新從真實資料複製

我做的決定（要改就說）
game_id 存整數 - 官方 "0022500001" -> 22500001（Sheets 本來就會吃掉前導 0，乾脆統一；前端要呼叫 NBA 時 padStart(10,'0')）
附加賽 Play-In 不匯入 - games.game_type 驗證只有 Regular、Playoffs
大表不拆分頁 - player_game_stats 仍一張表（維持一個分頁 = 一張資料表），依球季排序，metadata 記每季第幾列到第幾列 -> 前端只讀某季、分批讀
roster_stints 由出賽紀錄推導 - 連續替同一隊出賽 = 一段期間；季末 14 天內還有出賽就視為仍在隊上（end_date 空白）；起訖原因先填 OTHER，熱門 4 到 6 隊手動改
被擋下的交易也寫 trades（rejected）+ trade_log 原因；trade_assets 只寫外鍵都存在的列，避免檢核 FK 違規
沒有合約資料的球員 -> 薪資以 0 計並回傳提示（只有 4 到 6 隊有合約時，其他隊的交易仍能跑）
寫入時間 created_at 用日期時間格式、trade_date 用日期格式（不是文字），資料驗證不會亮紅
讀取參數 valueRenderOption=UNFORMATTED_VALUE + dateTimeRenderOption=FORMATTED_STRING -> 數字不帶格式、日期回 yyyy-mm-dd 字串

已填的規則門檻（2025-26，依官方規則與報導）
TECH_SUSPENSION 16（之後每多 2 次再禁 1 場）、FLAGRANT_SUSPENSION 例行賽 6 點、季後賽 4 點、AWARD_MIN_GAMES 65（20 分鐘以上才算，可有 2 場 15 到 19 分鐘）
ROSTER_MIN 13、ROSTER_MAX 15、SALARY_MATCH_PCT 125 - 照規劃的簡化值
薪資上限 2024-25 $140,588,000、2025-26 $154,647,000
seasons 的起訖日期還空著 -> upload_sheets.py 跑完會印出資料裡的例行賽第一天與最後一天，照填

測過的
匯入 - 用模擬的 nba_api 回應跑 transform + validate 全過；故意塞 6 種錯誤都抓得到
Apps Script - 用 Node 模擬 SpreadsheetApp / Sheets API 跑端對端 29 項全過（合法交易、球員已換隊、選秀權重複交易、薪資不配對、batchUpdate 整批失敗不寫入、逐筆模式補償還原、重置）
沒測的 - 真的連 stats.nba.com、真的 Google 部署（我這邊連不出去），第一次跑有錯把訊息貼給我

還沒做
GBPM - 站上「指標說明」我抓不到，要你自己看一下；還原不了就照規劃放 player_advanced_stats 外部匯入
ERD - 這次沒有新增欄位，metadata、_api_test 是系統分頁不算資料表，不用畫進 ERD

tests/ - 重跑測試用（cd tests -> node e2e.js ../gas/Code.gs headers.json）；mock_raw.py 產生假的 nba_api 回應
