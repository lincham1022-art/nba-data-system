"""
上傳前檢查 out/*.csv（大表的 PK/FK 不放試算表公式，改在這裡做）+ 實測 JSON 大小

用法
  python validate.py                       # teams 從 ../NBA 試算表.xlsx 讀（找不到就用 out/ 內出現過的球隊）
  python validate.py --xlsx 你的檔案.xlsx --date 2026-02-10   # --date：印出該日各隊陣容人數（模擬交易起始日用）

結束碼 - 有違規回傳 1（upload_sheets.py 會先跑這支，違規就不上傳）
"""
import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE / "out"
LIMIT_BYTES = 2 * 1024 * 1024  # Google 建議單次請求 2 MB 內


def read(name):
    p = OUT / f"{name}.csv"
    if not p.exists():
        return []
    with open(p, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def num(x):
    if x in ("", None):
        return None
    f = float(x)
    return int(f) if f.is_integer() else f


def team_ids(xlsx):
    try:
        import openpyxl
        ws = openpyxl.load_workbook(xlsx, read_only=True)["teams"]
        return {int(r[0]) for r in ws.iter_rows(min_row=2, values_only=True) if r[0] is not None}
    except Exception as e:
        print(f"  （讀不到 {xlsx} 的 teams：{e}；改用資料內出現過的球隊）")
        return None


class Report:
    def __init__(self):
        self.bad = 0

    def check(self, label, violations, show=3):
        n = len(violations)
        self.bad += n > 0
        mark = "OK  " if n == 0 else "違規"
        print(f"  [{mark}] {label}：{n}" + (f"  例：{violations[:show]}" if n else ""))


def json_size(rows, cols):
    values = [[num(r[c]) if c not in ("season_id", "game_date", "game_type", "starter", "first_name",
                                     "last_name", "position", "birth_date", "country", "start_date",
                                     "end_date", "start_reason", "end_reason") else r[c] for c in cols]
              for r in rows]
    return len(json.dumps({"values": values}, ensure_ascii=False).encode("utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", default=str(HERE.parent / "NBA 試算表.xlsx"))
    ap.add_argument("--date", help="印出此日各隊陣容人數，例如 2026-02-10")
    a = ap.parse_args()

    games, pgs, players, stints = read("games"), read("player_game_stats"), read("players"), read("roster_stints")
    if not games:
        sys.exit("out/games.csv 不存在，先跑 transform.py")
    rep = Report()
    teams = team_ids(a.xlsx) or {int(g["home_team_id"]) for g in games} | {int(g["away_team_id"]) for g in games}
    gmap = {int(g["game_id"]): g for g in games}
    pids = {int(p["player_id"]) for p in players}

    print("games")
    rep.check("PK game_id 重複", [k for k, c in Counter(int(g["game_id"]) for g in games).items() if c > 1])
    rep.check("主隊 = 客隊", [g["game_id"] for g in games if g["home_team_id"] == g["away_team_id"]])
    rep.check("FK 球隊不存在", [g["game_id"] for g in games
                             if int(g["home_team_id"]) not in teams or int(g["away_team_id"]) not in teams])
    no_q = [g["game_id"] for g in games if g["home_q1"] == ""]
    for side in ("home", "away"):
        rep.check(f"{side} 各節（含延長賽）加總 ≠ 得分", [
            g["game_id"] for g in games if g["home_q1"] != "" and
            sum(num(g[f"{side}_q{i}"]) for i in range(1, 5)) + num(g[f"{side}_ot"]) != num(g[f"{side}_score"])])
    if no_q:
        print(f"  [提醒] {len(no_q)} 場沒有各節比分（沒跑逐場明細）-> 試算表檢核第 54、55 項會顯示違規")
    rep.check("延長賽分數為負", [g["game_id"] for g in games if g["home_ot"] != "" and
                              (num(g["home_ot"]) < 0 or num(g["away_ot"]) < 0)])

    print("player_game_stats")
    rep.check("複合 PK (game_id, player_id) 重複",
              [k for k, c in Counter((r["game_id"], r["player_id"]) for r in pgs).items() if c > 1])
    rep.check("FK game_id 不存在", [r["game_id"] for r in pgs if int(r["game_id"]) not in gmap])
    rep.check("FK player_id 不存在", [r["player_id"] for r in pgs if int(r["player_id"]) not in pids])
    rep.check("team_id 不是該場主隊或客隊", [(r["game_id"], r["player_id"]) for r in pgs
                                     if int(r["game_id"]) in gmap and r["team_id"] not in
                                     (gmap[int(r["game_id"])]["home_team_id"], gmap[int(r["game_id"])]["away_team_id"])])
    rep.check("冗餘 season_id 與 games 不一致", [(r["game_id"], r["player_id"]) for r in pgs
                                         if int(r["game_id"]) in gmap and
                                         r["season_id"] != gmap[int(r["game_id"])]["season_id"]])
    for a_, b_ in (("fgm", "fga"), ("fg3m", "fg3a"), ("ftm", "fta"), ("fg3m", "fgm")):
        rep.check(f"{a_} <= {b_}", [(r["game_id"], r["player_id"]) for r in pgs if num(r[a_]) > num(r[b_])])
    rep.check("oreb + dreb = reb", [(r["game_id"], r["player_id"]) for r in pgs
                                    if num(r["oreb"]) + num(r["dreb"]) != num(r["reb"])])
    team_pts = defaultdict(int)
    for r in pgs:
        team_pts[(int(r["game_id"]), r["team_id"])] += num(r["pts"])
    rep.check("球員得分加總 ≠ 球隊得分（不建 team_game_stats 的依據）", [
        g["game_id"] for g in games if team_pts[(int(g["game_id"]), g["home_team_id"])] != num(g["home_score"])
        or team_pts[(int(g["game_id"]), g["away_team_id"])] != num(g["away_score"])])

    print("players")
    rep.check("PK player_id 重複", [k for k, c in Counter(p["player_id"] for p in players).items() if c > 1])
    rep.check("超過試算表驗證範圍（1499 人）", ["共 %d 人" % len(players)] if len(players) > 1499 else [])

    print("roster_stints")
    rep.check("end_date 早於 start_date", [s["stint_id"] for s in stints if s["end_date"] and s["end_date"] < s["start_date"]])
    by_p = defaultdict(list)
    for s in stints:
        by_p[s["player_id"]].append(s)
    overlap = []
    for pid, lst in by_p.items():
        lst.sort(key=lambda s: s["start_date"])
        for x, y in zip(lst, lst[1:]):
            if not x["end_date"] or x["end_date"] >= y["start_date"]:
                overlap.append((pid, x["stint_id"], y["stint_id"]))
    rep.check("同一球員期間重疊", overlap)

    print("\n實測 JSON 大小（Sheets API values 回傳格式，UNFORMATTED_VALUE）")
    cols = {"games": list(games[0].keys()), "player_game_stats": list(pgs[0].keys()) if pgs else []}
    for name, rows in (("games", games), ("player_game_stats", pgs)):
        for season in sorted({r["season_id"] for r in rows}):
            part = [r for r in rows if r["season_id"] == season]
            size = json_size(part, cols[name])
            batches = -(-size // LIMIT_BYTES)
            print(f"  {name} {season}：{len(part)} 列、{size / 1024 / 1024:.2f} MB"
                  + (f" -> 超過 2 MB，分 {batches} 批讀（每批約 {-(-len(part) // batches)} 列）" if batches > 1 else ""))

    if a.date:
        print(f"\n{a.date} 各隊陣容人數（roster_stints 推導，含雙向合約球員）")
        cnt = Counter(s["team_id"] for s in stints
                      if s["start_date"] <= a.date and (not s["end_date"] or s["end_date"] >= a.date))
        print("  " + "、".join(f"{t}:{c}" for t, c in sorted(cnt.items(), key=lambda x: -x[1])))

    print(f"\n結果：{'全部通過' if rep.bad == 0 else f'{rep.bad} 項違規'}")
    sys.exit(1 if rep.bad else 0)


if __name__ == "__main__":
    main()
