# NBA 資料整理系統

大葉大學 資料庫系統（115 學年度第 1 學期）期末專題
F1306022 林癸燁｜指導老師 蔡瓊輝

用 **HTML5 前端 + Google Sheets 後端** 做的 NBA 資料管理與分析網站。試算表沒有 SQL、外鍵與交易機制，這些能力改由程式在應用層補上。

- 網站：<https://lincham1022-art.github.io/nba-data-system/>
- **技術手冊（程式碼說明）：[docs/technical-manual.md](docs/technical-manual.md)**
- 開發筆記（各功能的設計紀錄）：[docs/dev-notes.md](docs/dev-notes.md)

## 內容

| 項目 | 數量 |
|---|---|
| 球季 | 4 季（2023-24 ～ 2026-27，最新一季持續更新） |
| 資料表 | 27 張（7 類） |
| 功能頁 | 15 頁 |
| 自動測試 | Node.js 222 項 + Apps Script 43 項 |

主要功能：每日／每週最佳、球員與球隊資料、戰績與對戰、MVP 排行、球員比較、傷病與禁賽看板、薪資空間、模擬交易、球員修改沙盒、資料庫結構檢視與完整性檢查、視覺化查詢（同步顯示等價 SQL）。

## 資料夾

```
web/        網站（HTML、CSS、JavaScript），自動發佈到 GitHub Pages
gas/        Google Apps Script 後端 API
importer/   Python 匯入程式：抓取 → 轉換 → 檢查 → 上傳
tests/      自動測試
docs/       技術手冊、開發筆記
```

## 快速開始

看網站：直接開上面的網址，不用設定。

本機執行：

```
cd web
py -m http.server 8000
```

瀏覽器開 <http://localhost:8000/>。

跑測試（需要 Node.js）：

```
node tests/datastore.test.js
node tests/trade.test.js
cd tests
node e2e.js ../gas/Code.gs headers.json
```

自己架一套（試算表、Apps Script、匯入）的步驟在[技術手冊第 8 節](docs/technical-manual.md#8-安裝與部署)。

## 聲明

非官方網站，與 NBA 無關，僅供課程作業使用。球員照片與隊徽版權屬 NBA 及各球隊。資料來源：NBA 官方 API 與傷病報告、Basketball-Reference、RealGM。
