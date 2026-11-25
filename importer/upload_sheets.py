"""
out/*.csv -> Google Sheets（批次寫入）+ 更新 metadata 分頁

事前準備（一次）
  1 Google Cloud 建專案 -> 啟用 Google Sheets API -> 建「服務帳戶」-> 下載金鑰 JSON 存成 service_account.json
  2 把試算表「共用」給服務帳戶的 email（編輯者）
  3 pip install -r requirements.txt

用法
  python upload_sheets.py --sheet <試算表 ID>
  python upload_sheets.py --sheet <ID> --tables games,player_game_stats   # 只傳部分表
  python upload_sheets.py --sheet <ID> --tables contracts,injuries --skip-validate   # 其他表（transform_extra.py 已檢查過）
  python upload_sheets.py --sheet <ID> --skip-validate                     # 不建議

行為
  只覆寫匯入的表（第 2 列以下的值），第 1 列欄位名稱、資料驗證、格式不動
  手動維護的表（contracts、injuries、discipline_events ...）不會碰
  metadata 分頁記錄每張表每個球季在第幾列到第幾列 -> 前端可以只讀某一季、分批讀
"""
import argparse
import csv
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import gspread

HERE = Path(__file__).parent
OUT = HERE / "out"
CHUNK = 5000  # 每次寫入列數（避免單次請求過大）
DATE_COLS = {"games": ["game_date"], "players": ["birth_date"], "roster_stints": ["start_date", "end_date"],
             "player_advanced_stats": ["as_of_date"], "discipline_events": ["event_date"],
             "suspensions": ["start_date"], "injuries": ["reported_date", "expected_return", "resolved_date"]}
TEXT_COLS = {"season_id", "game_type", "first_name", "last_name", "position", "country",
             "start_reason", "end_reason", "game_date", "birth_date", "start_date", "end_date"}
META_HEADER = ["table_name", "season_id", "start_row", "end_row", "row_count", "last_updated"]


def typed(col, v):
    if v == "":
        return ""
    if v in ("TRUE", "FALSE"):
        return v == "TRUE"
    if col in TEXT_COLS:
        return v
    try:
        f = float(v)
    except ValueError:
        return v  # 文字欄位（reason、body_part、status ...）
    return int(f) if f.is_integer() else f


def col_letter(n):
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet", required=True, help="試算表 ID（網址 /d/ 與 /edit 之間那段）")
    ap.add_argument("--key", default=str(HERE / "service_account.json"))
    ap.add_argument("--tables", default="games,player_game_stats,players,roster_stints")
    ap.add_argument("--skip-validate", action="store_true")
    a = ap.parse_args()

    if not a.skip_validate:
        r = subprocess.run([sys.executable, str(HERE / "validate.py")])
        if r.returncode != 0:
            sys.exit("validate.py 有違規，先修正再上傳（或加 --skip-validate）")

    sh = gspread.service_account(filename=a.key).open_by_key(a.sheet)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    meta_rows = []

    for name in a.tables.split(","):
        with open(OUT / f"{name}.csv", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            cols = reader.fieldnames
            rows = list(reader)
        ws = sh.worksheet(name)
        header = ws.row_values(1)
        if header != cols:
            sys.exit(f"{name} 第 1 列欄位與 CSV 不一致\n  試算表：{header}\n  CSV：{cols}")
        values = [[typed(c, r[c]) for c in cols] for r in rows]
        last = col_letter(len(cols))
        need = len(values) + 1
        if ws.row_count < need:
            ws.add_rows(need - ws.row_count)
        ws.batch_clear([f"A2:{last}{max(ws.row_count, need)}"])
        t0 = time.time()
        for i in range(0, len(values), CHUNK):
            ws.update(values[i:i + CHUNK], f"A{i + 2}", value_input_option="USER_ENTERED")
            print(f"  {name} 寫入 {min(i + CHUNK, len(values))}/{len(values)}")
            time.sleep(1)  # 寫入額度：每分鐘每專案 300 次請求
        for dc in DATE_COLS.get(name, []):
            c = col_letter(cols.index(dc) + 1)
            ws.format(f"{c}2:{c}{need}", {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}})
        print(f"{name}：{len(values)} 列，{time.time() - t0:.1f} 秒")

        if "season_id" in cols:  # 依球季記錄列範圍（transform.py 已依球季排序）
            start = None
            for i, r in enumerate(rows):
                s = r["season_id"]
                if start is None or s != rows[i - 1]["season_id"]:
                    start = i + 2
                if i == len(rows) - 1 or rows[i + 1]["season_id"] != s:
                    meta_rows.append([name, s, start, i + 2, i + 3 - start, now])
        else:
            meta_rows.append([name, "*", 2, len(rows) + 1, len(rows), now])

    try:
        meta = sh.worksheet("metadata")
        old = meta.get_all_values()[1:]
    except gspread.WorksheetNotFound:
        meta = sh.add_worksheet("metadata", rows=200, cols=len(META_HEADER))
        old = []
    done = set(a.tables.split(","))
    keep = [r for r in old if r and r[0] not in done]
    meta.clear()
    meta.update([META_HEADER] + keep + meta_rows, "A1", value_input_option="RAW")
    print("metadata 已更新：", *[f"{r[0]} {r[1]} 第 {r[2]}-{r[3]} 列" for r in meta_rows], sep="\n  ")

    if "games" in done:
        with open(OUT / "games.csv", encoding="utf-8") as f:
            g = [r for r in csv.DictReader(f) if r["game_type"] == "Regular"]
        for s in sorted({r["season_id"] for r in g}):
            ds = sorted(r["game_date"] for r in g if r["season_id"] == s)
            print(f"提醒：seasons 分頁 {s} 例行賽日期 = {ds[0]} ~ {ds[-1]}（黃色格子可照填）")


if __name__ == "__main__":
    main()
