"""
本機抓 NBA 資料（nba_api）-> raw/ 快取（可中斷續抓）

用法
  python fetch_nba.py --season 2025-26                 # 例行賽 + 季後賽，含逐場明細（各節比分、先發）
  python fetch_nba.py --season 2024-25 --no-detail     # 只抓 3 個整季請求（最快，但沒有各節比分與先發）
  python fetch_nba.py --season 2025-26 --pbp --no-detail   # 逐回合紀錄只留犯規、驅逐（discipline_events 用，約 1315 次請求）
  python fetch_nba.py --season 2025-26 --draft --no-detail # 該季結束後的選秀結果（draft_picks 用，1 次請求）
  python fetch_nba.py --season 2025-26 --rosters --birthdates --no-detail  # 30 隊名單 + 名單上新球員的個人資料
  python fetch_nba.py --season 2025-26 --birthdates   # 另外逐人抓個人資料：生日、身高、體重、位置、國籍（約 600 次請求，10 到 15 分鐘）
  python fetch_nba.py --season 2026-27 --refresh --pbp --rosters --birthdates   # 每日更新：重抓整季清單，只補新比賽的明細

請求數 - 整季 3 次（球員單場、球隊單場、球員名單）+ 明細每場 2 次（約 2600 次，一季約 1 小時）
每次請求後 sleep，已抓過的檔案不會重抓，被擋 IP 就停一陣子再跑同一行指令
"""
import argparse
import json
import random
import time
from pathlib import Path

from nba_api.stats.endpoints import (
    boxscoresummaryv2,
    boxscoresummaryv3,
    boxscoretraditionalv3,
    commonplayerinfo,
    commonteamroster,
    drafthistory,
    leaguegamelog,
    playbyplayv3,
    playerindex,
)

RAW = Path(__file__).parent / "raw"
SEASON_TYPES = {"Regular": "Regular Season", "Playoffs": "Playoffs"}


def cached(path: Path, fn, sleep: float, retries: int = 3):
    """有快取就讀檔，沒有就呼叫 API 存檔。失敗會退避重試。"""
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, UnicodeDecodeError):
            # 快取檔壞掉（上次寫到一半被中斷、雲端同步、防毒軟體等）-> 刪掉重抓
            print(f"  ! 快取檔壞掉，重抓：{path.relative_to(RAW)}", flush=True)
            path.unlink()
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(1, retries + 1):
        try:
            data = fn()
            tmp = path.with_suffix(".tmp")  # 先寫暫存檔再改名：中途關掉不會留下寫一半的檔案
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            tmp.replace(path)
            time.sleep(sleep + random.uniform(0, sleep / 2))
            return data
        except (AttributeError, TypeError, KeyError) as e:
            # 解析錯誤（回應內容缺欄位）：同一場重試只會得到同樣結果 -> 略過該場，記錄後繼續
            print(f"  ! {path.name} 回應資料不完整，略過（{type(e).__name__}: {e}）")
            path.write_text("{}", encoding="utf-8")
            with open(RAW / "skipped.txt", "a", encoding="utf-8") as f:
                f.write(f"{path.parent.name}/{path.name}\t{type(e).__name__}: {e}\n")
            time.sleep(sleep)
            return {}
        except Exception as e:  # 連線逾時、被擋等
            wait = 10 * attempt
            print(f"  ! {path.name} 第 {attempt} 次失敗：{e}；{wait} 秒後重試")
            time.sleep(wait)
    raise SystemExit(f"連續失敗，先停下（可能被擋 IP）。稍後再跑同一行指令會從 {path.name} 續抓。")


def frames(endpoint) -> dict:
    """把 nba_api 回應轉成 {資料集名稱: [ {欄位: 值}, ... ]}"""
    return {k: v for k, v in endpoint.get_normalized_dict().items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", required=True, help="例如 2025-26")
    ap.add_argument("--types", default="Regular,Playoffs")
    ap.add_argument("--no-detail", action="store_true", help="不抓逐場明細")
    ap.add_argument("--birthdates", action="store_true")
    ap.add_argument("--pbp", action="store_true", help="逐回合紀錄（只存犯規與驅逐）")
    ap.add_argument("--draft", action="store_true", help="球季結束後的選秀結果")
    ap.add_argument("--rosters", action="store_true", help="30 隊名單（含整季沒出賽的人，30 次請求）")
    ap.add_argument("--refresh", action="store_true",
                    help="進行中的賽季：刪掉整季清單（gamelog、名單）重抓，已抓過的單場明細不重抓")
    ap.add_argument("--sleep", type=float, default=0.8)
    a = ap.parse_args()

    base = RAW / a.season
    if a.refresh:
        old = list(base.glob("gamelog_*.json")) + [base / "playerindex.json"]
        if a.rosters and (base / "roster").exists():
            old += list((base / "roster").glob("*.json"))
        # 比賽進行中抓到、內容不完整（{}）的單場明細也重抓
        for sub in ("summary", "box", "pbp"):
            if (base / sub).exists():
                old += [p for p in (base / sub).glob("*.json") if p.stat().st_size <= 2]
        n = 0
        for p in old:
            if p.exists():
                p.unlink()
                n += 1
        print(f"[{a.season}] --refresh：刪掉 {n} 個舊清單檔，重新抓")
    for t in a.types.split(","):
        st = SEASON_TYPES[t]
        print(f"[{a.season} {t}] 球員單場 / 球隊單場")
        cached(base / f"gamelog_P_{t}.json",
               lambda: frames(leaguegamelog.LeagueGameLog(season=a.season, season_type_all_star=st,
                                                          player_or_team_abbreviation="P", timeout=60)), a.sleep)
        cached(base / f"gamelog_T_{t}.json",
               lambda: frames(leaguegamelog.LeagueGameLog(season=a.season, season_type_all_star=st,
                                                          player_or_team_abbreviation="T", timeout=60)), a.sleep)

    print(f"[{a.season}] 球員名單 PlayerIndex")
    pidx = cached(base / "playerindex.json",
                  lambda: frames(playerindex.PlayerIndex(season=a.season, timeout=60)), a.sleep)

    # 中立場地（NBA Cup 準決賽、海外例行賽）兩隊的 MATCHUP 都是「@」-> 抓 summary 取得官方指定的主隊
    for t in a.types.split(","):
        log = json.loads((base / f"gamelog_T_{t}.json").read_text(encoding="utf-8"))
        marks = {}
        for r in log["LeagueGameLog"]:
            marks.setdefault(r["GAME_ID"], []).append(" vs. " in r["MATCHUP"])
        odd = [g for g, m in marks.items() if len(m) == 2 and m[0] == m[1]]
        if odd:
            print(f"[{a.season} {t}] 中立場地 {len(odd)} 場，補抓 summary 以確認主隊")
        for gid in odd:
            cached(base / "summary" / f"{gid}.json",
                   lambda: frames(boxscoresummaryv3.BoxScoreSummaryV3(game_id=gid, timeout=60)), a.sleep)

    if not a.no_detail:
        game_ids = set()
        for t in a.types.split(","):
            log = json.loads((base / f"gamelog_T_{t}.json").read_text(encoding="utf-8"))
            game_ids |= {r["GAME_ID"] for r in log["LeagueGameLog"]}
        game_ids = sorted(game_ids)
        print(f"[{a.season}] 逐場明細 {len(game_ids)} 場 x 2 請求（已抓過的會跳過）")
        for i, gid in enumerate(game_ids, 1):
            cached(base / "summary" / f"{gid}.json",
                   lambda: frames(boxscoresummaryv3.BoxScoreSummaryV3(game_id=gid, timeout=60)), a.sleep)
            cached(base / "box" / f"{gid}.json",
                   lambda: frames(boxscoretraditionalv3.BoxScoreTraditionalV3(game_id=gid, timeout=60)), a.sleep)
            if i % 50 == 0:
                print(f"  {i}/{len(game_ids)}")

    # 新版 summary 資料不完整的場次 -> 改用舊版 v2 補抓各節比分
    bad = [p.stem for p in (base / "summary").glob("*.json") if p.read_text(encoding="utf-8").strip() == "{}"]
    if bad:
        print(f"[{a.season}] {len(bad)} 場 summary 不完整，改用舊版 v2 補抓各節比分")
        for gid in sorted(bad):
            cached(base / "summary_v2" / f"{gid}.json",
                   lambda: frames(boxscoresummaryv2.BoxScoreSummaryV2(game_id=gid, timeout=60)), a.sleep)

    if a.rosters:
        log = json.loads((base / "gamelog_T_Regular.json").read_text(encoding="utf-8"))
        team_ids = sorted({r["TEAM_ID"] for r in log["LeagueGameLog"]})
        print(f"[{a.season}] 30 隊名單")
        for tid in team_ids:
            cached(base / "roster" / f"{tid}.json",
                   lambda: frames(commonteamroster.CommonTeamRoster(team_id=tid, season=a.season, timeout=60)), a.sleep)

    if a.pbp:
        game_ids = set()
        for t in a.types.split(","):
            log = json.loads((base / f"gamelog_T_{t}.json").read_text(encoding="utf-8"))
            game_ids |= {r["GAME_ID"] for r in log["LeagueGameLog"]}
        game_ids = sorted(game_ids)
        print(f"[{a.season}] 逐回合紀錄 {len(game_ids)} 場（只存犯規、驅逐，已抓過的跳過）")

        def fouls_only(gid):
            d = frames(playbyplayv3.PlayByPlayV3(game_id=gid, timeout=60))
            keep = [r for r in d.get("PlayByPlay", []) if (r.get("actionType") or "") in ("Foul", "Ejection")]
            return {"PlayByPlay": keep}

        for i, gid in enumerate(game_ids, 1):
            cached(base / "pbp" / f"{gid}.json", lambda: fouls_only(gid), a.sleep)
            if i % 50 == 0:
                print(f"  {i}/{len(game_ids)}")

    if a.draft:
        year = str(int(a.season[:4]) + 1)
        print(f"[{a.season}] {year} 選秀結果")
        cached(base / f"draft_{year}.json",
               lambda: frames(drafthistory.DraftHistory(season_year_nullable=year, timeout=60)), a.sleep)

    if a.birthdates:
        # 以「有出賽的球員」為準（PlayerIndex 沒列到的人也要補）
        ids = set()
        for t in a.types.split(","):
            log = json.loads((base / f"gamelog_P_{t}.json").read_text(encoding="utf-8"))
            ids |= {r["PLAYER_ID"] for r in log["LeagueGameLog"]}
        for f in (base / "roster").glob("*.json") if (base / "roster").exists() else []:
            ids |= {r["PLAYER_ID"] for r in json.loads(f.read_text(encoding="utf-8")).get("CommonTeamRoster", [])}
        ids = sorted(ids)
        print(f"[{a.season}] 球員個人資料（生日、身高、體重、國籍、選秀年）{len(ids)} 人，已抓過的跳過")
        for pid in ids:
            cached(RAW / "playerinfo" / f"{pid}.json",
                   lambda: frames(commonplayerinfo.CommonPlayerInfo(player_id=pid, timeout=60)), a.sleep)

    sk = RAW / "skipped.txt"
    if sk.exists():
        print(f"提醒：有 {len(sk.read_text(encoding='utf-8').splitlines())} 個請求資料不完整被略過，清單在 {sk}")
    print("完成 -> 下一步：python transform.py --seasons", a.season)


if __name__ == "__main__":
    main()
