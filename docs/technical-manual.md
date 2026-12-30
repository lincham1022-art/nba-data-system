# NBA 資料整理系統 技術手冊

F1306022 林癸燁｜資料庫系統 115 學年度第 1 學期

目錄

1. [系統架構](#1-系統架構)
2. [資料庫設計](#2-資料庫設計)
3. [資料匯入程式（Python）](#3-資料匯入程式python)
4. [後端 API（Apps Script）](#4-後端-apiapps-script)
5. [前端資料層](#5-前端資料層)
6. [主要功能的程式說明](#6-主要功能的程式說明)
7. [測試](#7-測試)
8. [安裝與部署](#8-安裝與部署)
9. [安全設計](#9-安全設計)
10. [已知限制](#10-已知限制)

## 1. 系統架構

```mermaid
flowchart TD
  A["外部來源<br>NBA API、傷病報告、Basketball-Reference、RealGM"] --> B["importer/ Python<br>抓取 → 轉換 → 檢查 → 上傳"]
  B --> C[("Google Sheets<br>27 張資料表")]
  C -- 讀取 --> D["gas/Code.gs<br>Apps Script API"]
  D -- 寫入沙盒表 --> C
  D <--> E["web/ HTML5 + JavaScript<br>IndexedDB 快取"]
```

| 層 | 技術 | 負責的事 |
|---|---|---|
| 資料儲存 | Google Sheets | 一個分頁 = 一張資料表，第 1 列是欄位名稱 |
| 匯入 | Python | 從外部來源取得真實資料，檢查後上傳 |
| 後端 | Google Apps Script | 代讀試算表；檢查並寫入沙盒資料 |
| 前端 | HTML5、CSS、原生 JavaScript | JOIN、統計、查詢、畫面 |

真實資料只有匯入程式會寫；網頁上的修改一律寫進沙盒表。

### 用應用層補上資料庫能力

| 資料庫概念 | 本系統的做法 | 程式 |
|---|---|---|
| Schema、PK、FK、UNIQUE、CHECK | 定義欄位與約束，再由程式檢查 | `web/js/schema.js`、`importer/validate.py` |
| 索引 | `metadata` 記錄每張表每季的列範圍，只讀需要的列；記憶體用 Map | `web/js/datastore.js` |
| JOIN、GROUP BY、HAVING | JavaScript 查詢引擎 | `web/js/query.js` |
| 並行控制 | `LockService`，同時只有一個寫入 | `gas/Code.gs` `handle_` |
| 原子寫入 | 多張表的寫入合成一個 `batchUpdate` | `gas/Code.gs` `commitBatch_` |

這不等於完整的 ACID：沒有隔離等級，也沒有復原日誌。

## 2. 資料庫設計

完整欄位、型別與約束定義在 [`web/js/schema.js`](../web/js/schema.js)，網站的「資料庫」頁可以直接看 ER 圖。

| 分類 | 資料表 |
|---|---|
| 基本資料（3） | `teams`、`players`、`seasons` |
| 比賽與數據（5） | `games`、`player_game_stats`、`roster_stints`、`advanced_metrics`、`player_advanced_stats` |
| 合約與規則（3） | `contracts`、`draft_picks`、`league_rules` |
| 傷病與紀律（3） | `injuries`、`discipline_events`、`suspensions` |
| 教練與獎項（2） | `coaches`、`award_votes` |
| 情境沙盒（10） | `scenarios`、`scenario_rosters`、`trades`、`trade_assets`、`trade_log`、`scenario_injuries`、`scenario_discipline`、`scenario_players`、`scenario_contracts`、`scenario_ratings` |
| 系統（1） | `metadata` |

核心關聯：

```mermaid
erDiagram
  seasons ||--o{ games : season_id
  teams ||--o{ games : "home / away"
  games ||--o{ player_game_stats : game_id
  players ||--o{ player_game_stats : player_id
  teams ||--o{ player_game_stats : team_id
  players ||--o{ contracts : player_id
  players ||--o{ injuries : player_id
  discipline_events ||--o{ suspensions : trigger_event_id
  scenarios ||--o{ scenario_rosters : scenario_id
  scenarios ||--o{ trades : scenario_id
  trades ||--o{ trade_assets : trade_id
```

設計重點：

- `player_game_stats` 是球員與比賽的多對多中介表，主鍵是 `(game_id, player_id)`。
- `player_game_stats.team_id` 記的是當場所屬球隊，球員轉隊後舊紀錄不會變。
- `player_game_stats.season_id` 是刻意的反正規化，篩選球季時不用再 JOIN `games`。
- `trade_assets` 的 `player_id` 與 `pick_id` 恰好一個有值，用 CHECK 檢查。
- `league_rules` 把薪資線、禁賽門檻放在資料裡，不寫死在程式。

`schema.js` 的定義方式（節錄）：

```js
contracts: { group: 'money', source: 'import', desc: '球員每季合約薪資', season: true,
  pk: ['contract_id'], unique: [['player_id', 'season_id']],
  fk: [['player_id', 'players', 'player_id'], ['team_id', 'teams', 'team_id'], ['season_id', 'seasons', 'season_id']],
  checks: [['薪資大於 0', (r) => Number(r.salary) > 0]] },
```

資料庫頁的 ER 圖、欄位說明、完整性檢查，以及查詢頁的 JOIN 選項，都由這份定義產生。

## 3. 資料匯入程式（Python）

| 檔案 | 用途 |
|---|---|
| `update.py` | 主程式，依序呼叫下面各支（`update.bat`、`backfill.bat` 會執行它） |
| `fetch_nba.py` | 用 `nba_api` 抓比賽、球員單場、逐回合犯規、名單、選秀，存進 `raw/` |
| `fetch_web.py` | 抓 Basketball-Reference（薪資、進階數據）、官方傷病報告 PDF、RealGM 選秀權 |
| `transform.py` | 產生 `games`、`player_game_stats`、`players`、`roster_stints` 的 CSV |
| `transform_extra.py` | 產生合約、進階數據、犯規、禁賽、傷病、選秀權、教練、獎項的 CSV |
| `realgm_picks.py` | 解析 RealGM 頁面，判斷每支未來選秀權在誰手上 |
| `league_config.py` | 球季、薪資上限、聯盟規則的唯一設定處 |
| `validate.py` | 上傳前檢查 PK、FK 與數據合理性，有違規就停止 |
| `upload_sheets.py` | 上傳到 Google Sheets，並更新 `metadata` |

流程：

```
update.bat → fetch_nba → transform → fetch_web → transform_extra → league_config → validate → upload_sheets
```

三個重點設計：

1. **可中斷續抓。** 每個請求的結果存成一個檔案，重跑時已有的就略過。寫檔時先寫暫存檔再改名，中途關掉不會留下壞檔（`fetch_nba.py` 的 `cached`）。

```python
tmp = path.with_suffix(".tmp")  # 先寫暫存檔再改名：中途關掉不會留下寫一半的檔案
tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
tmp.replace(path)
```

2. **檢查沒過就不上傳。** 例如各節得分加總要等於總分、進攻加防守籃板要等於總籃板。
3. **增量上傳。** 對每張表每季算雜湊值，內容沒變就不重寫，`last_updated` 也不變，瀏覽器的舊球季快取因此繼續有效。

## 4. 後端 API（Apps Script）

全部在 [`gas/Code.gs`](../gas/Code.gs)。前端用 POST 送 JSON，`Content-Type` 設為 `text/plain`，避免瀏覽器發出 Apps Script 不支援的 CORS 預檢請求。

| action | 類型 | 用途 |
|---|---|---|
| `ping` | 讀 | 測試連線 |
| `batchGet` | 讀 | 代讀試算表，網頁不需要 API 金鑰 |
| `getMeta` | 讀 | 讀 `metadata` |
| `validateTrade` | 讀 | 只檢查交易，不寫入 |
| `createScenario` | 寫 | 建立情境，複製指定日期的真實陣容 |
| `submitTrade` | 寫 | 檢查交易並寫入結果 |
| `saveEdit` | 寫 | 新增、修改、刪除情境裡的資料 |
| `revertEdit` | 寫 | 還原一筆修改 |
| `setTeam` | 寫 | 在沙盒直接更換球員球隊 |
| `resetScenario` | 寫 | 清除情境的交易與修改，陣容重新複製 |
| `testWrite` | 寫 | 測試寫入 |

請求與錯誤格式：

```js
{ "action": "validateTrade", "scenario_id": 1,
  "assets": [{ "from_team_id": 1, "to_team_id": 2, "player_id": 100, "pick_id": "" }] }

{ "ok": false, "action": "submitTrade", "error": "BUSY", "message": "其他人正在寫入，請稍後再試" }
```

寫入流程：

```
核對寫入密碼 → 取得鎖 → 讀資料 → 在記憶體檢查全部規則 → batchUpdate 一次寫入 → 釋放鎖
```

`commitBatch_` 把跨多張表的刪除、新增、修改放進同一個 `batchUpdate`。只要其中一個請求無效，整批都不會套用：

```js
try {
  Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
} catch (e) {
  throw err_('WRITE_FAILED_ATOMIC', 'batchUpdate 失敗，整批 ' + requests.length + ' 個請求都沒有套用：' + e.message);
}
```

沒有啟用 Sheets 進階服務時，會改成逐筆寫入，失敗時執行補償動作還原（`commitSequential_`）。

## 5. 前端資料層

| 檔案 | 用途 |
|---|---|
| `js/datastore.js` | 讀取、快取、索引、JOIN 與各種統計 |
| `js/schema.js` | 資料庫結構定義與完整性檢查 |
| `js/query.js` | 查詢引擎、產生 SQL、輸出 CSV |
| `js/trade.js` | 交易試算、薪資級距、呼叫後端 |
| `js/compare.js` | 球員比較與百分位 |
| `js/ui.js` | 導覽列、表格、設定、頁面啟動 |
| `js/motion.js` | 開場與載入動畫 |

讀取流程（`DataStore.load`）：

1. 讀 `metadata`，10 分鐘內用快取。
2. 比對每張表的版本與 IndexedDB 裡的版本，相同就直接用。
3. 版本不同才讀取，只讀該球季的列範圍；大表分批，同時最多 4 個請求。
4. 沙盒表永遠重讀，不快取。

`metadata` 快取過期時，畫面先用舊資料顯示，再到背景檢查版本，有更新才重畫。

讀取逾時會自動重試一次。寫入逾時不重試，因為無法確定後端是否已經寫入，重送可能造成重複。

## 6. 主要功能的程式說明

### 6.1 視覺化查詢（`query.js`）

表單組成一個查詢物件，`run` 負責執行，`toSQL` 把同一個物件轉成等價的 SQL。

```
FROM → LEFT JOIN（依外鍵）→ WHERE → GROUP BY + 聚合 → HAVING → ORDER BY → LIMIT
```

欄位與運算子只能從選單選，不執行使用者輸入的字串。

### 6.2 模擬交易（`trade.js`、`Code.gs`）

前端 `preview` 即時試算，送出後由後端 `checkTrade_` 重新檢查，不信任前端結果。兩邊規則相同，並有一致性測試。

| 交易後薪資 | 規則 |
|---|---|
| 薪資上限以下 | 用薪資空間吸收，不用配對 |
| 一般 | 換入 ≤ 換出 × 125% |
| 超過第一層稅線 | 換入 ≤ 換出 × 100%（2023-24 為 110%） |
| 超過第二層稅線 | 另外不能合併多名球員薪資（2023-24 不限） |

```js
const overFirst = !!(R.FIRST_APRON && after > R.FIRST_APRON);
const pct = overFirst ? apronPct : R.SALARY_MATCH_PCT;
res.limit = out * pct / 100;
if (inn > res.limit) { /* 回報 SALARY_MATCH */ }
```

其他檢查：2～5 隊、交易後 13～15 人（不含沒有本季合約的球員）、球員與選秀權確實屬於送出的球隊、同一資產不能重複。被擋下的交易也會留下紀錄，但陣容不變。

### 6.3 沙盒與差異儲存（`applyEdits`）

沙盒只存「改了什麼」，讀取時才套用到真實資料：

```
情境資料 = 真實資料 + 修改紀錄（op = add / update / delete）
```

- 新增的資料用 `-edit_id` 當編號，不會和真實編號衝突。
- 還原一筆修改 = 刪掉那一列修改紀錄。
- 前端 `applyEdits` 與後端 `applyEdits_` 做同一件事，有測試比對結果。
- 例外是陣容：`scenario_rosters` 在建立情境時整份複製。

### 6.4 MVP 排行（`mvpRace`）

```
分數 = z(BPM) + z(球隊勝率) + z(場均得分)
```

以 2023-24 到 2025-26 三季真實投票校準，三季的 MVP 都選中，前五名 15 人中 13 人相同。這是用同一批資料校準與比較的結果，不代表預測能力。

### 6.5 禁賽推算（`deriveSuspensions`）

依犯規紀錄與 `league_rules` 門檻推算禁賽，已撤銷的不計。在沙盒增刪犯規後會重新推算。

### 6.6 完整性檢查（`schema.js` 的 `integrity`）

| 檢查 | 做法 |
|---|---|
| PK、UNIQUE | 用 Map 計算重複的鍵 |
| FK | 到父表的鍵集合查是否存在 |
| CHECK | 每列執行定義的條件 |

2025-26 球季結果：130 項檢查，124 項通過，6 項因為跨球季無法判斷而略過，違規 0 筆。

## 7. 測試

| 測試檔 | 項數 | 內容 |
|---|---|---|
| `datastore.test.js` | 49 | 讀取、快取、逾時重試、沙盒套用 |
| `trade.test.js` | 20 | 交易試算、前後端一致 |
| `query.test.js` | 12 | 查詢引擎、SQL、CSV |
| `compare.test.js` | 4 | 球員比較 |
| `mvp.test.js` | 4 | MVP 公式 |
| `standings.test.js` | 4 | 戰績、對戰、背靠背 |
| `weekly.test.js` | 4 | 每週最佳 |
| `schema.test.js` | 3 | 結構定義與試算表欄名一致 |
| `e2e.js` | 122 | 用模擬的試算表執行真正的 `Code.gs` |
| **Node.js 合計** | **222** | |
| `Code.gs` `runSelfTest()` | 43 | 交易與修改規則 |

另外有 `realgm_picks_test.py`（選秀權解析）、`edit.test.js`（球員修改頁的可填範圍與後端一致）、`suspensions_real.js`（用真實資料比對禁賽推算，要先跑過匯入）、`ui_audit/`（Playwright 操作畫面）。

執行（在專案資料夾）：

```
node tests/datastore.test.js
node tests/trade.test.js
node tests/query.test.js
node tests/compare.test.js
node tests/mvp.test.js
node tests/standings.test.js
node tests/weekly.test.js
node tests/schema.test.js
py tests/realgm_picks_test.py
cd tests
node e2e.js ../gas/Code.gs headers.json
```

## 8. 安裝與部署

### 試算表

1. 把 `NBA 試算表.xlsx` 上傳到 Google Drive，另存成 Google 試算表。
2. 記下試算表 ID（網址 `/d/` 和 `/edit` 中間那段）。

### Apps Script

1. 試算表 → 擴充功能 → Apps Script，貼上 `gas/Code.gs`。
2. 左側「服務」加入 Google Sheets API。
3. 專案設定 → 指令碼屬性，新增 `WRITE_KEY`（寫入密碼，自己訂）。
4. 執行 `setup()` 建立系統與沙盒分頁，再執行 `runSelfTest()`，43 行都要是 OK。
5. 部署 → 新增部署作業 → 網頁應用程式，執行身分選「我」，存取權選「所有人」，複製 `/exec` 網址。

之後改了程式，要到「管理部署作業 → 編輯 → 新版本」才會生效。

### 匯入資料（Windows）

1. `cd importer`，執行 `py -m pip install -r requirements.txt`。
2. 建立 Google 服務帳戶，金鑰存成 `importer/service_account.json`，並把試算表共用給該帳戶（編輯者）。
3. 雙擊 `backfill.bat` 補舊球季（每季要數小時，可以中斷再繼續）。
4. 之後雙擊 `update.bat` 更新進行中的球季。第一次會問試算表 ID。
5. 要每天自動更新時，雙擊一次 `install_auto_5pm.bat`，之後每天 17:00 會執行 `update_auto.bat`。15:00 以前不會抓資料，避免抓到還沒打完的比賽。

### 網站

1. 把 `/exec` 網址填到 `web/js/ui.js` 的 `SITE.gasUrl`。
2. push 到 GitHub。`.github/workflows/pages.yml` 會把 `web/` 發佈到 `gh-pages` 分支。
3. Settings → Pages → Source 選「Deploy from a branch」，分支選 `gh-pages`。

### 新增球季

改兩個地方：`importer/league_config.py` 的 `SEASONS`、`CURRENT`、`CAP`，以及 `web/js/datastore.js` 的 `SEASONS`。

## 9. 安全設計

- 公開網站上沒有 API 金鑰，讀取由 Apps Script 代理。
- 設定 `WRITE_KEY` 後，所有寫入都要密碼。沒有設定就不檢查，公開前一定要設。
- 服務帳戶金鑰、試算表 ID 設定檔、原始資料都列在 `.gitignore`。
- 後端會重新檢查每一筆寫入，不依賴前端的檢查。
- 查詢條件限定在選單內的欄位與運算子。

## 10. 已知限制

- 進階數據只有 PER、WS、WS/48、BPM、VORP。
- 交易規則是簡化版：薪資配對用單一 125%，沒有現金、交易特例、先簽後換與首輪籤凍結規則。
- 選秀權的保護與互換條件只顯示文字，不參與計算。
- 沒有本季合約資料的球員視為不佔陣容名額；名字對不到合約的球員也會被歸在這裡。
- 被裁球員的死薪資沒有計入，球隊薪資可能偏低。
- 陣容期間由出賽紀錄與官方名單推導，簽約、裁員等原因沒有區分。
- 被撤銷的技術犯規無法從來源資料得知。
- 每週最佳與 MVP 是公式計算，不是官方評選。
- 查詢只支援一層 JOIN，沒有子查詢。
