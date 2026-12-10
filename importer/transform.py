"""
raw/ 快取 -> out/*.csv（欄位名稱、順序與試算表第 1 列完全一致）

用法
  python transform.py --seasons 2024-25,2025-26

輸出（每張表一個 CSV，多個球季合併、依球季排序）
  out/games.csv、out/player_game_stats.csv、out/players.csv、out/roster_stints.csv

約定
  game_id - 存成整數（NBA 官方 "0022500001" -> 22500001），要呼叫 NBA 時前端再補 0 到 10 碼
  game_type - Regular / Playoffs（附加賽 Play-In 不匯入）
  starter - 有抓逐場明細才有 TRUE/FALSE，沒有就留空
  minutes - 有明細用精確分鐘（34:12 -> 34.2），沒有就用 gamelog 的整數分鐘
  roster_stints - 由出賽紀錄推導（連續替同一隊出賽 = 一段期間），起訖原因先填 OTHER，
                  熱門 4 到 6 隊請手動改成 DRAFT / SIGN / TRADE、WAIVE / BUYOUT 等
"""
import argparse
import csv
import json
import re
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).parent
RAW = HERE / "raw"
OUT = HERE / "out"

COLS = {
    "games": ["game_id", "season_id", "game_date", "home_team_id", "away_team_id", "home_score", "away_score",
              "home_q1", "home_q2", "home_q3", "home_q4", "home_ot",
              "away_q1", "away_q2", "away_q3", "away_q4", "away_ot", "game_type"],
    "player_game_stats": ["game_id", "player_id", "season_id", "team_id", "starter", "minutes", "pts",
                          "oreb", "dreb", "reb", "ast", "stl", "blk", "tov", "pf",
                          "fgm", "fga", "fg3m", "fg3a", "ftm", "fta", "plus_minus"],
    "players": ["player_id", "first_name", "last_name", "position", "height_cm", "weight_kg",
                "birth_date", "draft_year", "country"],
    "roster_stints": ["stint_id", "player_id", "team_id", "start_date", "end_date", "start_reason", "end_reason"],
}
TYPES = ["Regular", "Playoffs"]
OPEN_STINT_DAYS = 14  # 最後一季、最後一場在季末 14 天內 -> 視為季末仍在隊上（end_date 留空）


def load(p: Path):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def gid(x) -> int:
    return int(str(x))


def minutes_to_float(s):
    """'34:12' / 'PT34M12.00S' / 34 -> 34.2"""
    if s is None or s == "":
        return None
    if isinstance(s, (int, float)):
        return float(s)
    m = re.match(r"PT(\d+)M([\d.]+)S", s)
    if m:
        return round(int(m.group(1)) + float(m.group(2)) / 60, 1)
    if ":" in s:
        mm, ss = s.split(":")
        return round(int(mm) + int(float(ss)) / 60, 1)
    return float(s)


def height_cm(h):
    """'6-6' -> 198"""
    if not h or "-" not in str(h):
        return None
    ft, inch = str(h).split("-")
    return round((int(ft) * 12 + int(inch)) * 2.54)


def weight_kg(w):
    try:
        return round(float(w) * 0.4536, 1)
    except (TypeError, ValueError):
        return None


def load_manual():
    """manual_linescore.csv：game_id,team_id,q1,q2,q3,q4（API 都抓不到時手動補，例如照 nba.com 比賽頁填）"""
    p = HERE / "manual_linescore.csv"
    out = defaultdict(dict)
    if p.exists():
        with open(p, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r.get("game_id") and r.get("q1"):
                    out[int(r["game_id"])][int(r["team_id"])] = [int(r[f"q{i}"]) for i in range(1, 5)]
    return out


MANUAL = load_manual()


def build_season(season: str):
    base = RAW / season
    games, pgs = {}, []
    team_rows = defaultdict(list)  # game_id -> team gamelog rows

    for t in TYPES:
        tl = load(base / f"gamelog_T_{t}.json")
        if not tl:
            continue
        for r in tl["LeagueGameLog"]:
            team_rows[(gid(r["GAME_ID"]), t)].append(r)

    for (g, t), rows in team_rows.items():
        home = next((r for r in rows if " vs. " in r["MATCHUP"]), None)
        away = next((r for r in rows if " @ " in r["MATCHUP"]), None)
        summ = load(base / "summary" / f"{str(g).zfill(10)}.json")
        if (not home or not away) and len(rows) == 2:
            # 中立場地：兩隊都是 @，用官方 summary 的 homeTeamId 決定主隊
            hid = ((summ or {}).get("GameSummary") or [{}])[0].get("homeTeamId")
            home = next((r for r in rows if r["TEAM_ID"] == hid), None)
            away = next((r for r in rows if r["TEAM_ID"] != hid), None) if home else None
            if home:
                print(f"  中立場地 game {g}：主隊依官方指定 = {home.get('TEAM_ABBREVIATION', home['TEAM_ID'])}")
        if not home or not away:
            print(f"  ! game {g} 主客隊無法判斷，略過（先跑 fetch_nba.py 補抓 summary）")
            continue
        row = {"game_id": g, "season_id": season, "game_date": home["GAME_DATE"][:10],
               "home_team_id": home["TEAM_ID"], "away_team_id": away["TEAM_ID"],
               "home_score": home["PTS"], "away_score": away["PTS"], "game_type": t}
        qs_by_team = {}
        if summ and summ.get("LineScore"):
            for x in summ["LineScore"]:
                qs_by_team[x["teamId"]] = [x.get(f"period{i}Score") or 0 for i in range(1, 5)]
        v2 = load(base / "summary_v2" / f"{str(g).zfill(10)}.json")
        if v2 and v2.get("LineScore"):  # 新版缺資料時的備援
            for x in v2["LineScore"]:
                if x["TEAM_ID"] not in qs_by_team and x.get("PTS_QTR1") is not None:
                    qs_by_team[x["TEAM_ID"]] = [x.get(f"PTS_QTR{i}") or 0 for i in range(1, 5)]
        qs_by_team.update(MANUAL.get(g, {}))  # 手動填的最優先
        for side, tid in (("home", home["TEAM_ID"]), ("away", away["TEAM_ID"])):
            if tid in qs_by_team:
                qs = qs_by_team[tid]
                for i, q in enumerate(qs, 1):
                    row[f"{side}_q{i}"] = q
                row[f"{side}_ot"] = row[f"{side}_score"] - sum(qs)
        games[g] = row

    for t in TYPES:
        pl = load(base / f"gamelog_P_{t}.json")
        if not pl:
            continue
        for r in pl["LeagueGameLog"]:
            g = gid(r["GAME_ID"])
            if g not in games:
                continue
            pgs.append({"game_id": g, "player_id": r["PLAYER_ID"], "season_id": season, "team_id": r["TEAM_ID"],
                        "starter": "", "minutes": minutes_to_float(r["MIN"]), "pts": r["PTS"],
                        "oreb": r["OREB"], "dreb": r["DREB"], "reb": r["REB"], "ast": r["AST"],
                        "stl": r["STL"], "blk": r["BLK"], "tov": r["TOV"], "pf": r["PF"],
                        "fgm": r["FGM"], "fga": r["FGA"], "fg3m": r["FG3M"], "fg3a": r["FG3A"],
                        "ftm": r["FTM"], "fta": r["FTA"], "plus_minus": r["PLUS_MINUS"],
                        "_name": r.get("PLAYER_NAME", "")})

    # 逐場明細補先發與精確分鐘
    box_cache = {}
    for r in pgs:
        g = r["game_id"]
        if g not in box_cache:
            b = load(base / "box" / f"{str(g).zfill(10)}.json")
            box_cache[g] = {x["personId"]: x for x in (b or {}).get("PlayerStats", [])}
        bx = box_cache[g].get(r["player_id"])
        if bx:
            r["starter"] = "TRUE" if (bx.get("position") or "").strip() else "FALSE"
            m = minutes_to_float(bx.get("minutes"))
            if m is not None:
                r["minutes"] = m
    return games, pgs


def build_players(seasons, pgs_all):
    players = {}
    for season in seasons:  # 後面的球季覆蓋前面（資料較新）
        pidx = load(RAW / season / "playerindex.json") or {}
        for r in pidx.get("PlayerIndex", []):
            dy = r.get("DRAFT_YEAR")
            players[r["PERSON_ID"]] = {
                "player_id": r["PERSON_ID"], "first_name": r["PLAYER_FIRST_NAME"],
                "last_name": r["PLAYER_LAST_NAME"], "position": r.get("POSITION") or "",
                "height_cm": height_cm(r.get("HEIGHT")), "weight_kg": weight_kg(r.get("WEIGHT")),
                "birth_date": "", "draft_year": dy if str(dy).isdigit() else "",
                "country": r.get("COUNTRY") or ""}
    for season in seasons:  # 各隊名單：補上整季沒出賽、PlayerIndex 也沒列到的人
        rdir = RAW / season / "roster"
        for f in sorted(rdir.glob("*.json")) if rdir.exists() else []:
            for r in (load(f) or {}).get("CommonTeamRoster", []):
                pid = r["PLAYER_ID"]
                ROSTER_TEAM[pid] = (season, r["TeamID"])
                ROSTERS.setdefault(season, {})[pid] = r["TeamID"]
                if pid not in players:
                    first, _, last = (r.get("PLAYER") or "").partition(" ")
                    players[pid] = {c: "" for c in COLS["players"]} | {
                        "player_id": pid, "first_name": first, "last_name": last,
                        "position": r.get("POSITION") or "", "height_cm": height_cm(r.get("HEIGHT")),
                        "weight_kg": weight_kg(r.get("WEIGHT"))}
    used = {r["player_id"] for r in pgs_all}
    for r in pgs_all:  # 名單裡沒有、但有出賽的球員 -> 用 gamelog 的姓名補
        if r["player_id"] not in players:
            first, _, last = r["_name"].partition(" ")
            players[r["player_id"]] = {c: "" for c in COLS["players"]} | {
                "player_id": r["player_id"], "first_name": first, "last_name": last}
    pos_map = {"Guard": "G", "Forward": "F", "Center": "C", "Guard-Forward": "G-F",
               "Forward-Guard": "F-G", "Forward-Center": "F-C", "Center-Forward": "C-F"}
    for pid, p in players.items():
        info = load(RAW / "playerinfo" / f"{pid}.json")
        if not (info and info.get("CommonPlayerInfo")):
            continue
        ci = info["CommonPlayerInfo"][0]
        p["birth_date"] = (ci.get("BIRTHDATE") or "")[:10]
        # 個人資料比 PlayerIndex 完整：只補空白，不覆蓋
        fill = {"first_name": ci.get("FIRST_NAME"), "last_name": ci.get("LAST_NAME"),
                "position": pos_map.get(ci.get("POSITION") or "", ci.get("POSITION") or ""),
                "height_cm": height_cm(ci.get("HEIGHT")), "weight_kg": weight_kg(ci.get("WEIGHT")),
                "country": ci.get("COUNTRY"),
                "draft_year": ci.get("DRAFT_YEAR") if str(ci.get("DRAFT_YEAR")).isdigit() else ""}
        for k, v in fill.items():
            if p.get(k) in ("", None) and v not in ("", None):
                p[k] = v
    # 保留有出賽的球員 + 整季掛在名單上卻沒出賽的（例如整季養傷），傷病看板與模擬交易要用到
    rostered = {pid for pid, (_, t) in ROSTER_TEAM.items() if t}
    return {pid: p for pid, p in players.items() if pid in used or pid in rostered}


ROSTER_TEAM = {}  # player_id -> (球季, 季末所屬球隊)，來自 PlayerIndex
ROSTERS = {}  # 球季 -> {player_id: team_id}，官方各隊名單（--rosters 快取）；推導陣容時用來補「在名單上但沒出賽」的人


def build_stints(games_all, pgs_all, player_ids=()):
    gdate = {g["game_id"]: g["game_date"] for g in games_all}
    season_end = max(gdate.values())
    season_start = {}
    for g in games_all:
        season_start[g["season_id"]] = min(season_start.get(g["season_id"], g["game_date"]), g["game_date"])
    apps = defaultdict(list)
    for r in pgs_all:
        apps[r["player_id"]].append((gdate[r["game_id"]], r["team_id"]))
    stints = []
    for pid, lst in apps.items():
        lst.sort()
        cur = None
        for d, tid in lst:
            if cur and cur["team_id"] == tid:
                cur["end_date"] = d
            else:
                if cur:
                    stints.append(cur)
                cur = {"player_id": pid, "team_id": tid, "start_date": d, "end_date": d,
                       "start_reason": "OTHER", "end_reason": "OTHER"}
        last_day = date.fromisoformat(season_end) - timedelta(days=OPEN_STINT_DAYS)
        if date.fromisoformat(cur["end_date"]) >= last_day:
            cur["_last"] = cur["end_date"]
            cur["end_date"], cur["end_reason"] = "", ""  # 季末仍在隊上
        stints.append(cur)
    add_roster_stints(stints, games_all, set(player_ids))
    stints.sort(key=lambda s: (s["start_date"], s["player_id"]))
    for i, s in enumerate(stints, 1):
        s["stint_id"] = i
    return stints


def add_roster_stints(stints, games_all, keep):
    """
    用官方名單補陣容（只靠出賽推導會漏人）
      在名單上、但這季還沒替這隊出賽（長傷、剛簽、剛交易來還沒上場）-> 補一段：開季（或這季前一段結束隔天）到季末
      最新一季、在名單上、最後一段就是這隊、只是很久沒上場（季中受傷）-> 這段改成沒結束（end_date 空白）
    名單是抓資料當下的名單：最新一季 = 目前陣容；舊賽季 = 季末陣容
    """
    if not ROSTERS:
        return
    s_start, s_end = {}, {}
    for g in games_all:
        s = g["season_id"]
        s_start[s] = min(s_start.get(s, g["game_date"]), g["game_date"])
        s_end[s] = max(s_end.get(s, g["game_date"]), g["game_date"])
    latest = max(s_start) if s_start else ""
    by_pid = defaultdict(list)
    for x in stints:
        by_pid[x["player_id"]].append(x)
    added = reopened = 0
    for season in sorted(ROSTERS):
        if season not in s_start:
            continue
        a, z, is_latest = s_start[season], s_end[season], season == latest
        for pid, tid in ROSTERS[season].items():
            if not tid or pid not in keep:
                continue
            mine = sorted(by_pid[pid], key=lambda x: x["start_date"])
            here = [x for x in mine if x["team_id"] == tid and x["start_date"] <= z and (x["end_date"] == "" or x["end_date"] >= a)]
            if here:
                last = mine[-1]
                if is_latest and last["team_id"] == tid and last["end_date"]:
                    last["end_date"], last["end_reason"] = "", ""
                    reopened += 1
                continue
            # 這季在別隊打過 -> 從那段結束隔天開始；那段若被當成「季末仍在隊上」，改回最後一場
            start = a
            for x in mine:
                if x["start_date"] <= z and (x["end_date"] == "" or x["end_date"] >= a):
                    if x["end_date"] == "":
                        x["end_date"], x["end_reason"] = x.get("_last", x["start_date"]), "OTHER"
                    start = max(start, (date.fromisoformat(x["end_date"]) + timedelta(days=1)).isoformat())
            if start > z:  # 別隊那段一路延續到季末之後（名單和出賽對不起來）-> 以出賽為準，不補
                continue
            new = {"player_id": pid, "team_id": tid, "start_date": start, "end_date": "" if is_latest else z,
                   "start_reason": "OTHER", "end_reason": "" if is_latest else "OTHER"}
            stints.append(new)
            by_pid[pid].append(new)
            added += 1
    print(f"  官方名單補陣容：新增 {added} 段、改成仍在隊上 {reopened} 段")


def write(name, rows):
    OUT.mkdir(exist_ok=True)
    with open(OUT / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLS[name], extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in COLS[name]})
    print(f"  {name}.csv  {len(rows)} 列")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seasons", required=True, help="逗號分隔，例如 2024-25,2025-26")
    a = ap.parse_args()
    seasons = sorted(a.seasons.split(","))
    games_all, pgs_all = [], []
    for s in seasons:
        g, p = build_season(s)
        print(f"[{s}] games {len(g)}、player_game_stats {len(p)}")
        games_all += sorted(g.values(), key=lambda x: (x["game_date"], x["game_id"]))
        pgs_all += sorted(p, key=lambda x: (x["game_id"], x["team_id"], x["player_id"]))
    write("games", games_all)
    write("player_game_stats", pgs_all)
    players = build_players(seasons, pgs_all)
    write("players", sorted(players.values(), key=lambda p: p["player_id"]))
    write("roster_stints", build_stints(games_all, pgs_all, players.keys()))
    print("下一步 -> python validate.py")


if __name__ == "__main__":
    main()
