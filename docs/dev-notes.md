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

多賽季與每日更新（2026-12 起）
資料範圍 - 2023-24 ~ 2026-27 四季（importer/league_config.py 的 SEASONS；加新賽季改這裡，網頁 web/js/datastore.js 的 SEASONS 也要加）
第一次 - 雙擊 backfill.bat：補 2023-24、2024-25（一季約 2~3 小時，關掉再點會續抓），2025-26 已抓過很快，最後上傳
每天 - 雙擊 update.bat：重抓 2026-27 的整季清單，只補新比賽的明細、犯規、傷病報告，再上傳
  第一次執行會問試算表 ID，存在 importer/local_settings.json；每次輸出也存在 importer/logs/
  上傳時內容沒變的表會略過；舊賽季沒變，metadata 的 last_updated 也不變 -> 網頁上舊賽季的快取繼續有效
seasons、league_rules 兩張表改由 importer/league_config.py 產生並整張覆寫（薪資上限、稅線、各季規則都在那裡改）
網頁右上角可切換球季；模擬交易只列該季的情境，選秀權只列該季還沒選的

教練團（2026-12-06）
資料 - importer/transform_extra.py 產生 coaches 表（官方球隊名單的教練團 + bbref 總教練與季中換帥），不用多抓資料
  總教練以 bbref 為準、戰績用本系統比賽資料算；官方舊賽季少數隊伍缺名單或給成別季的名單，清單在 importer/out/coaches_coverage.txt
  只重做教練團 -> py transform_extra.py --season 2023-24,2024-25,2025-26,2026-27 --only coaches
網頁 - web/coach.html（各隊教練團、全聯盟總教練一覽）

情境修改 F4（2026-12-06）
傷病、犯規紀錄的新增／修改／刪除做成跟模擬交易一樣的沙盒 -> 寫在 scenario_injuries、scenario_discipline，真實資料不動
  為什麼 - update.bat 會整張覆寫匯入的表，直接改真實表隔天就消失；而且不同情境要互不影響
  每一列 = 某情境對一筆紀錄的修改（op = add / update / delete）；情境裡的資料 = 真實資料套用修改（Code.gs applyEdits_ = datastore.js applyEdits）
  犯規有修改時，自動禁賽依情境裡的犯規重新推算（datastore.js deriveSuspensions，與 transform_extra.py 同規則）
網頁 - status.html 上方「資料」選情境 -> 傷病、犯規分頁可新增、修改、刪除、撤銷；「修改紀錄」分頁逐筆還原；模擬交易頁的一鍵重置會連修改一起清
後端 - Code.gs 新增 saveEdit、revertEdit；改完要「部署 > 管理部署作業 > 編輯 > 新版本」，並在編輯器執行一次 setup() 建出兩張修改表

測試（在專案資料夾執行）
node tests/datastore.test.js   資料層 36 項（含情境修改、禁賽推算、前後端 applyEdits 一致）
node tests/trade.test.js       模擬交易 14 項（含前後端一致）
cd tests -> node e2e.js ../gas/Code.gs headers.json   後端端對端 76 項（交易 + 情境修改，真正的 Code.gs）
node tests/suspensions_real.js 用 importer/out 的真實資料比對前端禁賽推算 = importer（要先跑過 update）
Code.gs 編輯器執行 runSelfTest() 25 項（交易 11 + 修改 14）

薪資空間 F3（2026-12-09）
web/salary.html - 各隊薪資總額、級距（上限以下／超過上限／奢侈稅／第一層／第二層）、距離各條線還差或超過多少、薪資長條圖
  資料切換 - 真實陣容（任一天）或某個情境（套用模擬交易後，多一欄「變化」跟起點比）
  點球隊 -> 陣容薪資明細（佔全隊、累計）
  計算在 trade.js leaguePayroll，級距用交易檢查同一套 payrollTier（tests/trade.test.js 有測）
  限制 - 死薪資不計入；roster_stints 推導的陣容可能比實際多幾人（例：NYK 18 人）；沒有合約資料的球員以 0 計（表上標「無合約」）

戰績 F2（2026-12-09）
web/standings.html（導覽列「戰績」）三個分頁，全部由 games 算，不另存表
  戰績排名 - 東西區、截至任一天；勝敗、勝率、勝差、主客場、同分區、同組、近 10 場、連勝敗、得失分；1~6 季後賽、7~10 附加賽
    同勝率依勝場、再依淨勝分（官方 tiebreaker 先比對戰成績，可能不同）；2025-26 例行賽 30 隊勝敗與 bbref 完全一致
  兩隊對戰 - 本季交手（含季後賽）、各自勝場、場均得分、每場雙方得分王
  背靠背 - 連續兩天出賽的組數、第二場與其他場勝率差、第二場對手是否以逸待勞（2025-26 全聯盟第二場勝率 48.3%）
  計算在 datastore.js standings / headToHead / backToBacks；node tests/standings.test.js 4 項

每週最佳（2026-12-09）
web/weekly.html（從「每日最佳」頁的「看每週最佳」進去）- 仿 NBA 官方 Player of the Week：週一到週日、東西區各一位
  公式 - 出賽至少 2 場（可切成 1 場）、Game Score 平均最高，同分看球隊這週勝場；分區依該週最後一場的球隊；沒上場（0 分鐘）不算出賽
  東西區前 10 名（場均、命中率、TS%、最佳一場）+ 歷週得主一覽 + 最多次得主（2025-26：Jokić 9 次）
  官方是聯盟評選、也看球隊戰績 -> 公式得主有時球隊那週是輸球的（報告可討論）
  datastore.js weeks / weekBest / weeklyWinners；node tests/weekly.test.js 4 項

MVP 排行（2026-12-09）
web/mvp.html（導覽列「MVP」）
  分數 = z(BPM) + z(球隊勝率) + z(場均得分) 三項等權；母體 = 出賽達球隊場數一半以上、有進階數據的球員
  公式校準 - 用 2023-24 ~ 2025-26 真實投票比較多組權重：三季 MVP 都對、前 5 名 15 人中 13 人相同（只 WS 一項：前 5 只對 9 人）；只用 3 季，可能過度擬合
  65 場規則 - 20 分鐘以上場次 + 最多 2 場 15~19 分鐘；狀態：已達標／還來得及（球隊剩餘場次全打）／已無法達標／季末未達標／未達標但有得票（官方認定，例：2025-26 Dončić、Cunningham 申訴成功）
  打完的賽季顯示「公式 vs 真實投票」對照
  投票資料 - importer/manual_award_votes.csv（每年 5 月公布後手動補一次，已填 3 季 MVP，來源 Basketball-Reference awards 頁）-> award_votes 表
  datastore.js mvpRace；node tests/mvp.test.js 4 項

資料庫頁（2026-12-09）
web/db.html（導覽列「資料庫」）四個分頁
  總覽 - 24 張表依用途分組：說明、主鍵、欄位數、本季／全部筆數、資料來源、最後更新（metadata）
  ER 圖 - 由 js/schema.js 自動產生（Mermaid，要連網）；預設只列主鍵與外鍵、可切全部欄位；附原始碼可貼 mermaid.live 匯出放報告
  欄位 - 每張表的欄位、型別、中文說明、PK／FK／UNIQUE、CHECK 約束、被哪些表參照
  完整性檢查 - 讀每張分頁第 1 列比對結構 + 在瀏覽器跑 PK／UNIQUE／FK／CHECK（同試算表「檢核」分頁那套，另補 player_game_stats 等大表）
    2025-26 真實資料 66 項檢查約 60 ms 全過（跨賽季的外鍵無法判斷時標「略過」）
js/schema.js - 資料庫綱要（之後查詢頁也用）；node tests/schema.test.js 3 項（含與 headers.json 一致）

查詢頁 F1（2026-12-09）
web/query.html（導覽列「查詢」）- 用表單組 SQL 查詢，在瀏覽器裡對所選球季執行
  FROM（24 張表）-> JOIN（依外鍵帶入參照表，LEFT JOIN 一層）-> SELECT -> WHERE（AND／OR；= ≠ > ≥ < ≤ 包含 開頭是 是空白）
  -> GROUP BY + 聚合（COUNT、COUNT DISTINCT、SUM、AVG、MIN、MAX）-> HAVING -> ORDER BY（多鍵；空白排最後）-> LIMIT
  右邊同步顯示等價 SQL（依球季分段的表多 season_id 條件）；結果下載 CSV（UTF-8 BOM，Excel 開中文不亂碼；可不套 LIMIT 全部下載）
  7 個範例一鍵套用（單場 40 分、各隊出賽與總得分、場均 25 分以上 HAVING、技術犯規排行、各隊薪資總和、目前傷兵、延長賽）
  查詢存在網址 ?q=（可加書籤、重新整理不會不見）
  js/query.js = 查詢引擎（run、toSQL、toCSV）；node tests/query.test.js 7 項
導覽列 - 「測試頁」移到資料庫頁的連結（導覽列項目太多）；修手機版導覽列撐寬整頁（nav 加 min-width: 0）

球隊頁（2026-12-09）
web/team.html?team=球隊ID（導覽列「球隊」；戰績頁點隊名也會進來）- 一隊的東西集中在一頁，當導覽中心
  上方 - 戰績與分區排名、近 10 場與連勝敗、場均得失分、薪資總額與級距、傷兵／禁賽數
  賽程結果 - 每場一格（綠勝、紅敗、灰未打，點了進比賽）；球季進行中顯示最近 10 場 + 接下來，結束後顯示例行賽最後 10 場 + 季後賽
  數據領先者（場均、出賽 5 場以上，前三）、陣容表（年齡、場均、薪資、傷病）、傷兵禁賽、教練團、薪資離各條線多遠
  每塊都有連到原本頁面的連結（對戰、背靠背、狀態看板、教練團、薪資、模擬交易）
  基準日 - 這隊最後一場的日期（季末被淘汰的隊，陣容和合約在最後一場後就結束）
  datastore 新增 teamGames、teamLeaders；ui.link.team；頭像 = 名字縮寫 + 球隊色（不用真實照片）

球員比較（2026-12-09）
web/compare.html?p=球員ID:賽季,…（導覽列「比較」）- 2 到 4 位並排，每位可選不同賽季（例如同一人今年跟去年；「同一人換成前一季」一鍵加）
  雷達圖 - 得分、籃板、助攻、真實命中率、BPM；百分位 = 和「自己那一季」的合格球員比（出賽達該季最多出賽數一半、場均 15 分鐘以上）
  比較表 - 18 項（場均、命中率、Game Score、PER、WS、BPM、VORP），粗體 = 該列最好（失誤越少越好）
  其他賽季各開一個 DataStore（同試算表、不同 season）；顏色固定順序藍、橘、綠、黃（色盲可分辨）
  js/compare.js；node tests/compare.test.js 4 項
修正 - 沒有 metadata 列範圍的表，快取存的是篩過球季的資料 -> 換球季（或比較頁同時開兩季）會拿到上一季的資料
  -> 快取改存整表、讀出後才篩球季（key 改成 表名|*all，舊快取自動失效）；datastore.test.js 加測試（共 38 項）
陣容補官方名單（2026-12-09）- 球隊頁、薪資空間的陣容原本只靠出賽推導，會漏掉「在名單上但還沒上場」的人（例：上季有打、這季開季就受傷）
  transform.py add_roster_stints：用 --rosters 抓的官方名單
    這季還沒替該隊出賽 -> 補一段（開季或前一段結束隔天 -> 最新一季不結束、舊賽季到季末）
    最新一季、最後一段就是這隊、只是很久沒上場（季中長傷）-> 改成仍在隊上
  要重跑 transform.py 再上傳 roster_stints（官方名單是抓的當下：最新一季 = 目前陣容）

F5 球員修改沙盒（2K 式，2026-12-09）
web/edit.html（頁首「沙盒」按鈕；球員頁「在沙盒修改」）
  沙盒 = 情境（跟模擬交易同一份）；改的東西寫進覆蓋表，真實表不動 -> 每日匯入覆寫也不影響
  基本資料 - 名字、位置、身高、體重、生日、選秀年、國籍（scenario_players，update）
  自創球員 - scenario_players op = add，id = -edit_id；刪除時陣容、合約、能力數據一起清
  球隊 - setTeam 直接改 scenario_rosters（不走交易規則；空白 = 自由球員；超過 18 人提示）；換隊時合約跟著移
  合約 - scenario_contracts（同季一人一份；0~8000 萬）；交易檢查、薪資空間都用沙盒裡的薪資
  能力數據 - scenario_ratings：覆蓋該季例行賽的場均、命中率、PER／WS／BPM／VORP；空白 = 真實數字
    影響球員頁、球隊頁、MVP 排行、球員比較；單場紀錄（每日最佳、週最佳、比賽頁）維持真實比賽
  頁面上「影響」區塊 - 真實 -> 沙盒：MVP 排名、得分、BPM、球隊、薪資、球隊薪資總額與級距
全站沙盒 - 在 edit.html 選了沙盒（存在 localStorage nba.scenario）-> 各頁頂端黃色橫幅、讀資料時多讀沙盒表並套用
  資料庫、查詢頁永遠看真實表；狀態看板、模擬交易、薪資空間自己有情境選單（網址沒指定時預設全站沙盒）
後端 Code.gs - EDIT_TABLES 加 players、contracts、ratings；新 action setTeam；resetScenario 連沙盒修改一起清
  第一次用要重新部署 Apps Script，並執行 setup() 建 scenario_players、scenario_contracts、scenario_ratings 分頁
測試 - runSelfTest 多 18 項（球員、合約、能力數據規則）；e2e.js 加 F5 流程 22 項；datastore.test.js 加情境套用測試

公開網站（GitHub Pages，2026-12-10）
讀取改由 Apps Script 代讀 -> 網頁上沒有 API 金鑰；試算表可以改回只有自己能看（程式用部署者身分讀）
  Code.gs 新 action batchGet（回傳格式同 Sheets API values:batchGet）；datastore.js 有 gasUrl 就走它（試算表 ID + API 金鑰都填時仍直接讀，本機比較快）
  寫入密碼 - Apps Script 專案設定 -> 指令碼屬性 WRITE_KEY；所有寫入 action（含 setTeam）要帶 writeKey，沒設 = 不檢查
  網頁「設定」多一欄寫入密碼（type=password，存在自己的瀏覽器）；trade.js gasPost、api_test.html 自動帶上
步驟
  1 Apps Script 貼上新 Code.gs -> 指令碼屬性加 WRITE_KEY -> 管理部署作業 -> 編輯 -> 新版本
  2 web/js/ui.js 最上面 SITE.gasUrl 貼 /exec 網址（不是密碼，公開沒關係）
  3 GitHub 建 repo（免費帳號要 Public 才能開 Pages）-> push -> Settings -> Pages -> Source 選 GitHub Actions
     .github/workflows/pages.yml 只發佈 web/（importer、gas、tests 不會上網站）；之後改 web/ 再 push 就自動更新
     網址 https://<帳號>.github.io/<repo>/
  4 確認網站能看之後，試算表共用改回「限制」（不再需要知道連結的任何人可檢視），舊的 API 金鑰可以刪掉
  service_account.json、local_settings.json 在 .gitignore；git 歷史裡也沒有（2026-12-10 查過）
測試 - datastore.test.js 加代讀 1 項（共 40）；e2e.js 加 batchGet 與寫入密碼 7 項

