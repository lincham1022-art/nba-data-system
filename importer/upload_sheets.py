"""
out/*.csv -> Google Sheets（批次寫入）+ 更新 metadata 分頁

事前準備（一次）
  1 Google Cloud 建專案 -> 啟用 Google Sheets API -> 建「服務帳戶」-> 下載金鑰 JSON 存成 service_account.json
  2 把試算表「共用」給服務帳戶的 email（編輯者）
  3 pip install -r requirements.txt

用法
  python upload_sheets.py --sheet <試算表 ID>                               # 全部匯入的表（沒有 CSV 的表略過）
  python upload_sheets.py --sheet <ID> --tables games,player_game_stats   # 只傳部分表
  python upload_sheets.py --sheet <ID> --tables contracts,injuries --skip-validate   # 其他表（transform_extra.py 已檢查過）
  python upload_sheets.py --sheet <ID> --skip-validate                     # 不建議
  python upload_sheets.py --sheet <ID> --force                             # 內容沒變的表也重寫

行為
  只覆寫匯入的表（第 2 列以下的值），第 1 列欄位名稱、資料驗證、格式不動
  手動維護的表（contracts、injuries、discipline_events ...）不會碰
  試算表還沒有這張表的分頁（例如新加的 coaches）-> 自動建立並寫好第 1 列欄名
  metadata 分頁記錄每張表每個球季在第幾列到第幾列 -> 前端可以只讀某一季、分批讀
  內容沒變的表不重寫；某一季內容沒變，metadata 的 last_updated 也不變 -> 網頁上舊賽季的快取不會每天失效
  （上次上傳的內容雜湊記在 out/upload_state.json）
"""
import argparse
import csv
import hashlib
import json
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
             "suspensions": ["start_date"], "injuries": ["reported_date", "expected_return", "resolved_date"],
             "seasons": ["start_date", "end_date"], "coaches": ["first_game_date", "last_game_date"]}
ALL_TABLES = ("games,player_game_stats,players,roster_stints,contracts,player_advanced_stats,discipline_events,"
              "suspensions,injuries,draft_picks,seasons,league_rules,coaches,award_votes")
TEXT_COLS = {"season_id", "game_type", "first_name", "last_name", "position", "country",
             "start_reason", "end_reason", "game_date", "birth_date", "start_date", "end_date",
             "rule_code", "phase", "description", "name", "role", "category", "source",
             "first_game_date", "last_game_date", "award", "note"}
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
    ap.add_argument("--tables", default=ALL_TABLES)
    ap.add_argument("--skip-validate", action="store_true")
    ap.add_argument("--force", action="store_true", help="內容沒變的表也重寫")
    a = ap.parse_args()

    if not a.skip_validate:
        r = subprocess.run([sys.executable, str(HERE / "validate.py")])
        if r.returncode != 0:
            sys.exit("validate.py 有違規，先修正再上傳（或加 --skip-validate）")

    sh = gspread.service_account(filename=a.key).open_by_key(a.sheet)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    meta_rows = []
    state_path = OUT / "upload_state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    if state.get("_sheet") != a.sheet:
        state = {"_sheet": a.sheet}  # 換了試算表 -> 全部重寫
    try:
        meta = sh.worksheet("metadata")
        old = meta.get_all_values()[1:]
    except gspread.WorksheetNotFound:
        meta = None
        old = []
    old_meta = {(r[0], r[1]): r for r in old if len(r) >= 6}
    digest = lambda text: hashlib.sha1(text.encode("utf-8")).hexdigest()

    tables = [t for t in a.tables.split(",") if (OUT / f"{t}.csv").exists()]
    skipped = [t for t in a.tables.split(",") if t not in tables]
    if skipped:
        print("沒有 CSV，略過：" + "、".join(skipped))
    written = []
    for name in tables:
        text = (OUT / f"{name}.csv").read_text(encoding="utf-8")
        h_all = digest(text)
        if not a.force and state.get(name, {}).get("_all") == h_all and any(k[0] == name for k in old_meta):
            print(f"{name}：內容和上次上傳一樣，略過")
            continue
        reader = csv.DictReader(text.splitlines())
        cols = reader.fieldnames
        rows = list(reader)
        try:
            ws = sh.worksheet(name)
        except gspread.WorksheetNotFound:  # 新加的表（例如 coaches）-> 自動建分頁並寫第 1 列欄名
            ws = sh.add_worksheet(name, rows=len(rows) + 1, cols=len(cols))
            ws.update([cols], "A1", value_input_option="RAW")
            ws.freeze(rows=1)
            print(f"  新建分頁 {name}")
        header = ws.row_values(1)
        if header != cols and header == cols[:len(header)]:  # CSV 在最後面多了新欄位（例如 draft_picks.note）-> 自動補欄名
            if ws.col_count < len(cols):
                ws.add_cols(len(cols) - ws.col_count)
            ws.update([cols], "A1", value_input_option="RAW")
            print(f"  {name} 新增欄位：{'、'.join(cols[len(header):])}")
            header = cols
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

        written.append(name)
        st = {"_all": h_all}

        def stamp(season, start, end, part):
            """這一季內容與列範圍都沒變 -> 沿用舊的 last_updated（網頁快取不失效）"""
            h = digest(json.dumps(part, ensure_ascii=False))
            st[season] = h
            o = old_meta.get((name, season))
            same = o and str(o[2]) == str(start) and str(o[3]) == str(end) and state.get(name, {}).get(season) == h
            meta_rows.append([name, season, start, end, end - start + 1, o[5] if same else now])

        if "season_id" in cols:  # 依球季記錄列範圍（transform.py 已依球季排序）
            start = None
            for i, r in enumerate(rows):
                s = r["season_id"]
                if start is None or s != rows[i - 1]["season_id"]:
                    start = i + 2
                if i == len(rows) - 1 or rows[i + 1]["season_id"] != s:
                    stamp(s, start, i + 2, rows[start - 2:i + 1])
        else:
            stamp("*", 2, len(rows) + 1, rows)
        state[name] = st

    if meta is None:
        meta = sh.add_worksheet("metadata", rows=200, cols=len(META_HEADER))
    done = set(written)
    keep = [r for r in old if r and r[0] not in done]
    meta.clear()
    meta.update([META_HEADER] + keep + meta_rows, "A1", value_input_option="RAW")
    state_path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    print("metadata 已更新：", *[f"{r[0]} {r[1]} 第 {r[2]}-{r[3]} 列" + ("（新版本）" if r[5] == now else "（沒變，網頁快取繼續有效）")
                               for r in meta_rows], sep="\n  ")



if __name__ == "__main__":
    main()
