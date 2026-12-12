"""
抓 nba_api 沒有的資料（網頁表格）-> raw/web/ 快取（可中斷續抓）

用法
  py fetch_web.py --season 2025-26                 # 全部
  py fetch_web.py --season 2025-26 --only bbref    # 只抓 Basketball-Reference（薪資 30 頁 + 進階數據 1 頁，約 3 分鐘）
  py fetch_web.py --season 2025-26 --only injury_report --limit 1   # NBA 官方傷病報告 PDF，先抓 1 天測試
  py fetch_web.py --season 2025-26 --only injury_report             # 整季（約 170 個比賽日）
  py fetch_web.py --season 2026-27 --refresh       # 進行中的賽季：進階數據每次重抓、各隊薪資超過 7 天才重抓

來源
  Basketball-Reference - 各隊薪資 /teams/<隊>/<年>.html、進階數據 /leagues/NBA_<年>_advanced.html
                         （網站限制每分鐘 20 次請求，這裡每次間隔 4 秒）
  Pro Sports Transactions - 因傷缺陣 / 回歸的異動紀錄（Missed games due to injury）
  RealGM - 未來 7 屆選秀權誰持有（/nba/draft/future_drafts/summary/<年>，7 頁；進行中的賽季才抓，--refresh 時超過 1 天重抓）
           抓不到不會中斷更新：transform_extra.py 會退回「各隊自己的籤」
"""
import argparse
import random
import time
from pathlib import Path

import requests

RAW = Path(__file__).parent / "raw" / "web"
HERE_OUT = Path(__file__).parent / "out"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 (student database course project)"}
# NBA 官方縮寫 -> Basketball-Reference 縮寫（只有這 3 隊不同）
BBREF_ABBR = {"BKN": "BRK", "CHA": "CHO", "PHX": "PHO"}
NBA_ABBR = ["ATL", "BOS", "BKN", "CHA", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "HOU", "IND", "LAC", "LAL",
            "MEM", "MIA", "MIL", "MIN", "NOP", "NYK", "OKC", "ORL", "PHI", "PHX", "POR", "SAC", "SAS", "TOR",
            "UTA", "WAS"]


def get(url: str, path: Path, sleep: float, retries: int = 3) -> str:
    if path.exists():
        return path.read_text(encoding="utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(1, retries + 1):
        try:
            r = requests.get(url, headers=UA, timeout=60)
            if r.status_code == 429:
                raise RuntimeError("429 請求太頻繁（被限流）")
            r.raise_for_status()
            r.encoding = "utf-8"  # 網站沒宣告編碼時 requests 會猜 ISO-8859-1，外國球員名字會變亂碼
            path.write_text(r.text, encoding="utf-8")
            time.sleep(sleep + random.uniform(0, 1))
            return r.text
        except Exception as e:
            wait = 30 * attempt
            print(f"  ! {path.name} 第 {attempt} 次失敗：{e}；{wait} 秒後重試")
            time.sleep(wait)
    raise SystemExit(f"連續失敗，先停下。稍後重跑同一行會從 {path.name} 續抓。")


def refresh_bbref(season: str, days: int = 7):
    """進行中的賽季：刪掉舊的網頁快取，下面 fetch_bbref 會重抓"""
    year = int(season[:4]) + 1
    old = [RAW / f"bbref_advanced_{year}.html"]
    old += [p for p in RAW.glob(f"bbref_team_*_{year}.html") if time.time() - p.stat().st_mtime > days * 86400]
    n = 0
    for p in old:
        if p.exists():
            p.unlink()
            n += 1
    print(f"[bbref] --refresh：重抓 {n} 頁（進階數據每次、各隊薪資超過 {days} 天）")


def fetch_bbref(season: str):
    year = int(season[:4]) + 1  # 2025-26 -> 2026
    print(f"[bbref] 進階數據 {year}")
    get(f"https://www.basketball-reference.com/leagues/NBA_{year}_advanced.html",
        RAW / f"bbref_advanced_{year}.html", 4)
    print(f"[bbref] 30 隊薪資 {year}")
    for i, ab in enumerate(NBA_ABBR, 1):
        b = BBREF_ABBR.get(ab, ab)
        get(f"https://www.basketball-reference.com/teams/{b}/{year}.html", RAW / f"bbref_team_{ab}_{year}.html", 4)
        if i % 10 == 0:
            print(f"  {i}/30")


def fetch_injuries(season: str):
    y = int(season[:4])
    begin, end = f"{y}-10-01", f"{y + 1}-06-30"
    print(f"[injuries] {begin} ~ {end}（每頁 25 筆，抓到沒有資料為止）")
    start = 0
    while True:
        url = ("https://www.prosportstransactions.com/basketball/Search/SearchResults.php?"
               f"Player=&Team=&BeginDate={begin}&EndDate={end}&InjuriesChkBx=yes&Submit=Search&start={start}")
        html = get(url, RAW / "injuries" / f"{season}_{start:05d}.html", 2)
        n = html.count("<tr") - 1
        if start % 500 == 0:
            print(f"  第 {start} 筆起")
        if n <= 0 or "datatable" not in html.lower() and start > 0:
            break
        if f"start={start + 25}" not in html:  # 沒有下一頁連結
            break
        start += 25
    print(f"  共 {start // 25 + 1} 頁")


def fetch_injury_reports(season: str, limit: int = 0):
    """NBA 官方每日傷病報告 PDF（比賽日下午 5 點 ET 那份）。網址格式歷年有改過，依序嘗試"""
    import csv as _csv
    games = HERE_OUT / "games.csv"
    if not games.exists():
        raise SystemExit("找不到 out/games.csv，先跑 transform.py")
    with open(games, encoding="utf-8") as f:
        days = sorted({r["game_date"] for r in _csv.DictReader(f) if r["season_id"] == season})
    if limit:
        days = days[:limit]
    base = RAW / "injury_report"
    base.mkdir(parents=True, exist_ok=True)
    print(f"[injury_report] {len(days)} 個比賽日（已抓過的跳過）")
    miss = []
    for i, d in enumerate(days, 1):
        path = base / f"{d}.pdf"
        if path.exists() or (base / f"{d}.none").exists():
            continue
        ok = False
        for suffix in ("05_00PM", "05PM", "04_45PM", "05_15PM", "05_30PM", "06_00PM", "01_30PM", "12_00PM"):
            url = f"https://ak-static.cms.nba.com/referee/injury/Injury-Report_{d}_{suffix}.pdf"
            try:
                r = requests.get(url, headers=UA, timeout=60)
            except Exception as e:
                print(f"  ! {d} 連線失敗：{e}")
                time.sleep(10)
                continue
            if r.status_code == 200 and r.content[:4] == b"%PDF":
                path.write_bytes(r.content)
                ok = True
                break
            time.sleep(0.5)
        if not ok:
            (base / f"{d}.none").write_text("", encoding="utf-8")
            miss.append(d)
        time.sleep(1)
        if i % 20 == 0:
            print(f"  {i}/{len(days)}")
    print(f"  完成；找不到報告的日子 {len(miss)} 天" + (f"（例：{miss[:5]}）" if miss else ""))


REALGM_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,zh-TW;q=0.8",
    "Referer": "https://basketball.realgm.com/nba/draft/future_drafts",
}


def _realgm_get(url):
    """RealGM 會擋 Python requests（403）：有裝 curl_cffi 就用它模仿 Chrome 連線，沒有就用 requests + 瀏覽器標頭"""
    try:
        from curl_cffi import requests as creq  # py -m pip install curl_cffi
        r = creq.get(url, headers=REALGM_HEADERS, impersonate="chrome", timeout=60)
    except ImportError:
        r = requests.get(url, headers=REALGM_HEADERS, timeout=60)
    r.raise_for_status()
    r.encoding = "utf-8"
    return r.text


def fetch_realgm_picks(season: str, refresh: bool = False, years: int = 7):
    """
    未來選秀權（交易會改變持有者，所以進行中的賽季每天重抓）；失敗只印警告，舊的快取留著繼續用
    被擋（403）時：py -m pip install curl_cffi 再跑一次；或用瀏覽器打開網址、另存成 raw/web/realgm_future_<年>.html
    """
    first = int(season[:4]) + 1
    got, blocked = [], False
    for y in range(first, first + years):
        path = RAW / f"realgm_future_{y}.html"
        fresh = path.exists() and time.time() - path.stat().st_mtime < 86400
        if path.exists() and (fresh or not refresh):
            got.append(y)
            continue
        try:
            html = _realgm_get(f"https://basketball.realgm.com/nba/draft/future_drafts/summary/{y}")
            if f"{y} NBA Draft Picks" not in html:
                raise RuntimeError("頁面裡沒有選秀權表格")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(html, encoding="utf-8")
            got.append(y)
            time.sleep(3 + random.uniform(0, 1))
        except Exception as e:
            blocked |= "403" in str(e)
            old = "（沿用上次抓到的）" if path.exists() else "（這一年先放各隊自己的籤）"
            print(f"  ! RealGM {y} 選秀權抓不到：{e}{old}")
            if path.exists():
                got.append(y)
    print(f"[realgm] 未來選秀權 {len(got)}/{years} 年" + (f"：{got[0]}~{got[-1]}" if got else ""))
    if blocked:
        print("  RealGM 擋掉了程式連線（403）。py -m pip install curl_cffi 後再跑一次；"
              "還是不行就用瀏覽器打開上面的網址，另存成 importer/raw/web/realgm_future_<年>.html")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", required=True)
    ap.add_argument("--only", choices=["bbref", "injuries", "injury_report", "realgm_picks"])
    ap.add_argument("--limit", type=int, default=0, help="injury_report 只抓前幾天（測試用）")
    ap.add_argument("--refresh", action="store_true", help="進行中的賽季：重抓會變動的網頁")
    a = ap.parse_args()
    if a.refresh and a.only in (None, "bbref"):
        refresh_bbref(a.season)
    if a.only == "injury_report":
        fetch_injury_reports(a.season, a.limit)
        return
    if a.only in (None, "bbref"):
        fetch_bbref(a.season)
    if a.only == "realgm_picks" or (a.only is None and a.season == __import__("league_config").CURRENT):
        fetch_realgm_picks(a.season, a.refresh)
    if a.only == "injuries":  # Pro Sports Transactions 會擋程式（403），預設不跑，改用 injury_report
        fetch_injuries(a.season)
    print("完成 -> 下一步：py transform_extra.py --season", a.season)


if __name__ == "__main__":
    main()
