"""
一鍵更新：抓資料 -> 轉換 -> 檢查 -> 上傳 Google Sheets（update.bat / backfill.bat 會呼叫這支）

用法（在 importer 資料夾）
  py update.py                      # 每日更新：進行中的賽季（league_config.CURRENT）抓新比賽，再上傳全部賽季
  py update.py --backfill 2023-24   # 補一整個舊賽季（含逐場明細、犯規、傷病報告、薪資、選秀；約 2~3 小時，可中斷後重跑續抓）
  py update.py --backfill all       # league_config.SEASONS 裡除了進行中以外的每一季
  py update.py --no-upload          # 只抓與轉換，不上傳（先在本機看 out/*.csv）

第一次執行會問試算表 ID，存在 importer/local_settings.json（已在 .gitignore）
每次執行的完整輸出也會存一份在 importer/logs/
"""
import argparse
import json
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

from league_config import CURRENT, SEASONS

HERE = Path(__file__).parent
SETTINGS = HERE / "local_settings.json"
LOGS = HERE / "logs"
PY = sys.executable


class Tee:
    """畫面與 log 檔同時輸出"""

    def __init__(self, path):
        self.f = open(path, "a", encoding="utf-8")

    def __call__(self, line=""):
        print(line, flush=True)
        self.f.write(line + "\n")
        self.f.flush()


def sheet_id():
    if SETTINGS.exists():
        sid = json.loads(SETTINGS.read_text(encoding="utf-8")).get("sheet_id", "")
        if sid:
            return sid
    sid = input("試算表 ID（網址 /d/ 與 /edit 之間那段）：").strip()
    if not sid:
        sys.exit("沒有試算表 ID，停止")
    SETTINGS.write_text(json.dumps({"sheet_id": sid}, ensure_ascii=False, indent=2), encoding="utf-8")
    return sid


def run(log, title, args):
    log(f"\n==== {title} ====")
    log("> py " + " ".join(args))
    t0 = time.time()
    p = subprocess.Popen([PY, "-u", *args], cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, encoding="utf-8", errors="replace")
    for line in p.stdout:
        log(line.rstrip("\n"))
    p.wait()
    log(f"---- {title}：{'完成' if p.returncode == 0 else f'失敗（代碼 {p.returncode}）'}，{time.time() - t0:.0f} 秒")
    if p.returncode != 0:
        raise SystemExit(f"\n「{title}」失敗，後面的步驟沒有執行。把上面的訊息（或 logs 裡的檔案）貼給 Claude。"
                         "\n抓資料中斷的話，直接再跑一次會從中斷的地方續抓。")


def seasons_with_raw():
    return [s for s in SEASONS if (HERE / "raw" / s / "gamelog_T_Regular.json").exists()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--backfill", help="補舊賽季：例如 2023-24，或 all")
    ap.add_argument("--no-upload", action="store_true")
    a = ap.parse_args()

    LOGS.mkdir(exist_ok=True)
    log = Tee(LOGS / f"update_{datetime.now():%Y%m%d_%H%M%S}.log")
    sid = None if a.no_upload else sheet_id()
    t0 = time.time()

    if a.backfill:
        todo = [s for s in SEASONS if s != CURRENT] if a.backfill == "all" else a.backfill.split(",")
        bad = [s for s in todo if s not in SEASONS]
        if bad:
            sys.exit(f"{bad} 不在 league_config.SEASONS {SEASONS} 裡（要加新賽季先改 league_config.py）")
        log(f"補舊賽季：{'、'.join(todo)}")
        for s in todo:
            run(log, f"{s} 抓 NBA 官方資料（比賽、明細、犯規、名單、選秀、球員資料）",
                ["fetch_nba.py", "--season", s, "--pbp", "--rosters", "--draft", "--birthdates"])
    else:
        todo = [CURRENT]
        log(f"每日更新：{CURRENT}")
        run(log, f"{CURRENT} 抓新比賽", ["fetch_nba.py", "--season", CURRENT, "--refresh", "--pbp", "--rosters", "--birthdates"])

    have = seasons_with_raw()
    run(log, f"轉換比賽資料（{'、'.join(have)}）", ["transform.py", "--seasons", ",".join(have)])

    for s in todo:
        refresh = [] if a.backfill else ["--refresh"]
        run(log, f"{s} 抓薪資與進階數據（Basketball-Reference）", ["fetch_web.py", "--season", s, *refresh])
        run(log, f"{s} 抓 NBA 官方傷病報告", ["fetch_web.py", "--season", s, "--only", "injury_report"])
    # 已經有原始資料、但還沒做過 out/extra/<賽季> 的舊賽季也一起做（例如第一次升級，2025-26 已經抓過）
    extra = sorted(set(todo) | {s for s in have if not (HERE / "out" / "extra" / s).exists()})
    # 舊賽季還沒有教練團（這個功能後來才加）-> 只補 coaches，其他表沿用，不用重跑傷病報告
    no_coach = [s for s in have if s not in extra and not (HERE / "out" / "extra" / s / "coaches.csv").exists()]
    if no_coach:
        run(log, f"補教練團（{'、'.join(no_coach)}）", ["transform_extra.py", "--season", ",".join(no_coach), "--only", "coaches"])
    run(log, f"轉換薪資、犯規、傷病、選秀（重做 {'、'.join(extra)}，其他賽季沿用）",
        ["transform_extra.py", "--season", ",".join(extra)])
    run(log, "賽季與規則表", ["league_config.py"])

    if a.no_upload:
        log("\n--no-upload：沒有上傳。檢查 out/*.csv 後再跑一次不加 --no-upload")
    else:
        run(log, "檢查並上傳 Google Sheets", ["upload_sheets.py", "--sheet", sid])
    log(f"\n全部完成，共 {(time.time() - t0) / 60:.1f} 分鐘。網頁按「重新抓資料」就會看到新資料。")


if __name__ == "__main__":
    main()
