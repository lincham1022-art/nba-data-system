# UI 稽核（Playwright，無頭 Chrome）

全部離線：script.google.com 的請求交給 `mock_gas.js`（真的 `gas/Code.gs` 跑在 `tests/harness.js` 上，資料是 `tests/datastore.test.js` 的 `makeSheets()`，再補交易頁要用的表）。
其他對外請求（cdn.nba.com 照片、jsdelivr mermaid）一律回 404，sheets.googleapis.com 直接擋掉。不會碰到真的試算表。

準備（Playwright 不放進 repo）：
    mkdir <某資料夾> && cd <某資料夾> && npm i playwright@1.66.0
    set NODE_PATH=<某資料夾>\node_modules
    （瀏覽器：預設用 %LOCALAPPDATA%\ms-playwright\chromium_headless_shell-1228，要換就設 CHROME=exe 路徑）

執行（每支都會自己用 `py -m http.server 8765` 開 web/）：
    node sweep.js      每頁桌機 1366x800 + 手機 390x844，console 錯誤、失敗請求、跑版、全頁截圖
    node interact.js   每頁按鈕／下拉／勾選都按一遍 + 異常輸入 + 缺欄位資料 + 讀取失敗
    node repro.js      用真人鍵盤滑鼠重現可疑點、慢網路、Apps Script 不回應（約 2 分鐘）
    node repro2.js     雙擊確認按鈕、表單輸入被重畫洗掉
    node edit_form.js  球員修改頁：超出範圍的提示、填到一半的數字保留、沒改不寫入
    node intro.js      開場動畫：正常、球館照 404／很慢、motion.js 很慢、手機、跳過、減少動態

輸出：shots/*.png、results/*.json / *.log
