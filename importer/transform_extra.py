"""
raw/（逐回合犯規、選秀、網頁表格）-> out/ 其餘資料表 CSV

用法
  py transform_extra.py --season 2025-26            # 重做這一季，再把所有已做過的賽季合併
  py transform_extra.py --season 2023-24,2024-25    # 一次重做多季
  py transform_extra.py --merge-only                # 不重做，只合併
  py transform_extra.py --season 2023-24,2024-25 --only coaches   # 只重做教練團（其他表沿用）
  （要先跑過 transform.py，因為要用 out/players.csv、games.csv、roster_stints.csv 對照球員與比賽）

多賽季
  每季先寫到 out/extra/<賽季>/*.csv（每天只重做進行中的賽季，舊賽季沿用）
  再合併成 out/*.csv：依賽季排序、contract_id / event_id / suspension_id / injury_id 全部重新編號
  manual_suspensions.csv 只在合併時加一次

輸出（有原始資料才會產生）
  contracts.csv             Basketball-Reference 各隊薪資
  player_advanced_stats.csv Basketball-Reference 進階數據（PER、WS、WS48、BPM、VORP；EPM 為付費資料不抓）
  discipline_events.csv     逐回合紀錄中的技術犯規、惡意犯規、驅逐（球員才算，教練與球隊技術犯規不計）
  suspensions.csv           由犯規累積推算的自動禁賽（個案禁賽請手動補在 manual_suspensions.csv）
  injuries.csv              NBA 官方每日傷病報告（同部位、連續出現 = 一段傷病；下一場不在報告上 = 回歸日）
  draft_picks.csv           該季結束後的選秀（current_team = 選秀當晚使用該籤的球隊）
  coaches.csv               教練團（官方名單 + bbref 總教練與季中換帥；不用多抓資料，用 --rosters 與 bbref 球隊頁的快取）
  out/coaches_coverage.txt  教練資料缺漏清單（哪隊哪季缺總教練、缺助教）
  award_votes.csv           獎項投票結果（manual_award_votes.csv，每年 5 月公布後手動補一次；資料來源 Basketball-Reference awards 頁）
  out/unmatched_names.txt   網頁上的名字對不到 players 的清單（請人工看一下）

限制（報告要註明）
  事後被聯盟撤銷的技術犯規，逐回合紀錄看不出來 -> rescinded 預設 FALSE，知道的請手動改
  draft_picks 的 original_team 無法從官方選秀資料得知 -> 先填與 current_team 相同
  進行中的賽季 -> 另外放未來 7 屆的選秀權（NBA 最多可交易 7 年後的籤），誰持有哪一隊的籤用 RealGM 的真實資料
    （fetch_web.py 抓 raw/web/realgm_future_<年>.html，解析見 realgm_picks.py；條件、保護寫在 note）；
    某一年沒抓到 RealGM 頁面 -> 退回「各隊自己的首輪、次輪」。pick_id = 年份*100 + 序號，不是順位；
    下一屆選秀辦完、抓到 draft_<年>.json 後那一屆自動換成真實順位
"""
import argparse
import csv
import json
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import date
from io import StringIO
from pathlib import Path

HERE = Path(__file__).parent
RAW = HERE / "raw"
OUT = HERE / "out"

COLS = {
    "contracts": ["contract_id", "player_id", "team_id", "season_id", "salary"],
    "player_advanced_stats": ["player_id", "season_id", "metric_id", "as_of_date", "value"],
    "discipline_events": ["event_id", "player_id", "game_id", "season_id", "game_type", "event_type", "points",
                          "rescinded", "event_date"],
    "suspensions": ["suspension_id", "player_id", "reason", "games_total", "games_served", "start_date",
                    "trigger_event_id"],
    "injuries": ["injury_id", "player_id", "reported_date", "body_part", "status", "expected_return",
                 "resolved_date"],
    "draft_picks": ["pick_id", "year", "round", "original_team_id", "current_team_id", "note"],
    "coaches": ["staff_id", "season_id", "team_id", "coach_id", "name", "role", "category", "sort_order",
                "wins", "losses", "playoff_wins", "playoff_losses", "first_game_date", "last_game_date", "source"],
    "award_votes": ["vote_id", "season_id", "award", "player_id", "rank", "first_place", "points_won", "points_max", "share"],
}
METRICS = {"PER": 1, "WS": 2, "WS/48": 3, "BPM": 4, "VORP": 5}  # 對應 advanced_metrics 的 metric_id
# 自動禁賽門檻（與 league_rules 一致）
TECH_FIRST = {"Regular": 16, "Playoffs": 7}
FLAGRANT_PTS = {"Regular": 6, "Playoffs": 4}

unmatched = []


# ---------- 對照表 ----------

def read_csv(name):
    p = OUT / f"{name}.csv"
    if not p.exists():
        raise SystemExit(f"找不到 out/{name}.csv，先跑 transform.py")
    with open(p, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def norm(name: str) -> str:
    """去重音、小寫、去標點與 Jr./III 等字尾 -> 用來比對姓名"""
    name = (name or "").translate(str.maketrans("ёЁеЕаАоОсСрРхХ", "eEeEaAoOcCpPxX"))  # 俄文字母（Dёmin）
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z ]", "", s.lower().replace("-", " "))
    words = [w for w in s.split() if w not in ("jr", "sr", "ii", "iii", "iv", "v")]
    return " ".join(words)


def load_teams():
    import openpyxl
    for p in (HERE.parent / "NBA 試算表.xlsx", HERE / "NBA 試算表.xlsx"):
        if p.exists():
            ws = openpyxl.load_workbook(p, read_only=True)["teams"]
            rows = [r for r in ws.iter_rows(min_row=2, values_only=True) if r[0]]
            return {r[2]: {"id": int(r[0]), "name": r[1], "city": r[3]} for r in rows}
    raise SystemExit("找不到 NBA 試算表.xlsx（要放在 nba_week1 資料夾）")


class People:
    def __init__(self, players):
        self.by_name = defaultdict(list)
        for p in players:
            self.by_name[norm(f"{p['first_name']} {p['last_name']}")].append(int(p["player_id"]))
        self.by_id = {int(p["player_id"]): p for p in players}

    def find(self, name, source):
        ids = self.by_name.get(norm(name), [])
        if len(ids) == 1:
            return ids[0]
        if not ids:
            # 備援：拼法不同（Ron Holland / Ronald Holland II、Hugo González Peña / Hugo Gonzalez）
            # 名字是前綴關係，且姓氏相同或是對方姓氏的開頭 -> 只有一人符合才算
            w = norm(name).split()
            if len(w) >= 2:
                first, rest = w[0], w[1:]
                cand = set()
                for key, pids in self.by_name.items():
                    k = key.split()
                    if len(k) < 2 or not (k[0].startswith(first) or first.startswith(k[0])):
                        continue
                    if k[1:] == rest[:len(k) - 1] or rest == k[1:len(rest) + 1] or "".join(k[1:]) == "".join(rest) \
                            or rest[-1] == k[-1]:
                        cand.update(pids)
                if len(cand) == 1:
                    return cand.pop()
        unmatched.append(f"{source}\t{name}\t{'同名多人' if ids else '找不到'}")
        return None


def fix_encoding(html: str) -> str:
    """舊版 fetch_web.py 用 ISO-8859-1 存檔，Jokić 會變 JokiÄ -> 還原成 UTF-8"""
    if "Ã" in html or "Ä" in html or "Å" in html:
        try:
            return html.encode("latin-1").decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
    return html


def read_tables(html: str):
    """pandas.read_html，連同 Basketball-Reference 藏在註解裡的表格一起讀"""
    import pandas as pd
    html = fix_encoding(html).replace("<!--", "").replace("-->", "")
    return pd.read_html(StringIO(html), extract_links=None)


# ---------- contracts ----------

def build_contracts(season, teams, people, stints):
    year = int(season[:4]) + 1
    last_team = {}
    for s in sorted(stints, key=lambda s: s["start_date"]):
        last_team[int(s["player_id"])] = int(s["team_id"])
    rows = {}
    found_pages = 0
    for ab, t in teams.items():
        p = RAW / "web" / f"bbref_team_{ab}_{year}.html"
        if not p.exists():
            continue
        found_pages += 1
        table = None
        for df in read_tables(p.read_text(encoding="utf-8")):
            cols = [str(c[-1] if isinstance(c, tuple) else c) for c in df.columns]
            if "Salary" in cols:
                # 球員欄沒有標題（Unnamed: 1）-> 薪資表的第 2 欄就是球員
                cols[1] = "Player"
                df.columns = cols
                table = df
        if table is None:
            print(f"  ! {ab} 頁面找不到薪資表")
            continue
        for _, r in table.iterrows():
            name, sal = str(r["Player"]), str(r["Salary"])
            if name in ("nan", "Player", "Team Totals") or not re.search(r"\d", sal):
                continue
            pid = people.find(name, f"contracts {ab}")
            if pid is None:
                continue
            salary = int(re.sub(r"[^\d]", "", sal))
            cand = {"player_id": pid, "team_id": t["id"], "season_id": season, "salary": salary}
            old = rows.get(pid)
            # 同一人出現在兩隊（季中被交易）-> 以季末所屬球隊為準，PK (player_id, season_id) 不重複
            if old is None or (last_team.get(pid) == t["id"] and old["team_id"] != t["id"]):
                rows[pid] = cand
    if not found_pages:
        return None
    out = sorted(rows.values(), key=lambda r: (r["team_id"], -r["salary"]))
    for i, r in enumerate(out, 1):
        r["contract_id"] = i
    return out


# ---------- player_advanced_stats ----------

def build_advanced(season, people, games):
    year = int(season[:4]) + 1
    p = RAW / "web" / f"bbref_advanced_{year}.html"
    if not p.exists():
        return None
    table = None
    for df in read_tables(p.read_text(encoding="utf-8")):
        cols = [str(c[-1] if isinstance(c, tuple) else c) for c in df.columns]
        if "PER" in cols and "VORP" in cols:
            df.columns = cols
            table = df
            break
    if table is None:
        raise SystemExit("進階數據頁找不到表格（網站改版？）把 raw/web 的 html 傳給 Claude 看")
    as_of = max(g["game_date"] for g in games if g["season_id"] == season and g["game_type"] == "Regular")
    out, seen = [], set()
    for _, r in table.iterrows():
        name = str(r["Player"])
        if name in ("Player", "nan", "League Average"):
            continue
        pid = people.find(name, "advanced")
        if pid is None or pid in seen:  # 季中換隊的人：第一列是合計（2TM），後面各隊分列跳過
            continue
        seen.add(pid)
        for code, mid in METRICS.items():
            v = r.get(code)
            try:
                v = float(v)
            except (TypeError, ValueError):
                continue
            if v != v:  # NaN
                continue
            out.append({"player_id": pid, "season_id": season, "metric_id": mid, "as_of_date": as_of, "value": v})
    return out


# ---------- discipline_events / suspensions ----------

def classify(row):
    """回傳 (event_type, points) 或 None。只認球員本人的技術犯規、惡意犯規、驅逐"""
    at = (row.get("actionType") or "").lower()
    st = (row.get("subType") or "").lower()
    desc = (row.get("description") or "").lower()
    if at == "ejection":
        return ("ejection", 0)
    if at != "foul":
        return None
    if "flagrant" in st or "flagrant" in desc:
        if "2" in st or "type 2" in desc or "flagrant.2" in desc:
            return ("flagrant2", 2)
        return ("flagrant1", 1)
    if "technical" in st or "t.foul" in desc or "technical" in desc:
        # 延遲比賽、防守三秒、超時暫停 這類技術犯規不計入個人累積
        if any(k in st + " " + desc for k in ("delay", "3 second", "defensive 3", "three second", "excess timeout",
                                               "non-unsportsmanlike", "non unsportsmanlike", "hanging")):
            return None
        return ("technical", 0)
    return None


def build_discipline(season, people, games):
    base = RAW / season / "pbp"
    if not base.exists():
        return None, None
    gmap = {int(g["game_id"]): g for g in games}
    events, skipped, odd = [], Counter(), Counter()
    for f in sorted(base.glob("*.json")):
        g = gmap.get(int(f.stem))
        if not g:
            continue
        data = json.loads(f.read_text(encoding="utf-8") or "{}")
        seen = set()
        for r in data.get("PlayByPlay", []):
            c = classify(r)
            if (r.get("actionType") or "") == "Foul" and not c and "personal" not in (r.get("subType") or "").lower():
                odd[r.get("subType") or "(空白)"] += 1
            if not c:
                continue
            pid = r.get("personId")
            if not pid or int(pid) not in people.by_id:
                skipped["非球員（教練、球隊）"] += 1
                continue
            key = (int(pid), c[0], r.get("actionNumber"))
            if key in seen:
                continue
            seen.add(key)
            events.append({"player_id": int(pid), "game_id": int(g["game_id"]), "season_id": season,
                           "game_type": g["game_type"], "event_type": c[0], "points": c[1],
                           "rescinded": "FALSE", "event_date": g["game_date"], "_period": r.get("period") or 0,
                           "_num": r.get("actionNumber") or 0})
    events.sort(key=lambda e: (e["event_date"], e["game_id"], e["_period"], e["_num"]))
    for i, e in enumerate(events, 1):
        e["event_id"] = i
    if skipped:
        print("  略過：" + "、".join(f"{k} {v} 筆" for k, v in skipped.items()))
    if odd:
        print("  其他犯規類型（未計入，確認一下有沒有漏）：" + "、".join(f"{k}×{v}" for k, v in odd.most_common(12)))
    return events, build_suspensions(events, games)


def build_suspensions(events, games):
    """依累積門檻推算自動禁賽：技術犯規 例行賽第 16 次起每 2 次 1 場、季後賽第 7 次；惡意犯規點數 例行賽 6 點、季後賽 4 點"""
    team_games = defaultdict(list)
    for g in games:
        for t in (g["home_team_id"], g["away_team_id"]):
            team_games[(int(t), g["game_type"])].append(g["game_date"])
    for v in team_games.values():
        v.sort()
    gteam = {}
    for r in read_csv("player_game_stats"):
        gteam[(int(r["player_id"]), int(r["game_id"]))] = int(r["team_id"])

    out = []
    for gt in ("Regular", "Playoffs"):
        tech, flag = Counter(), Counter()
        for e in (x for x in events if x["game_type"] == gt):
            pid, reason = e["player_id"], None
            if e["event_type"] == "technical":
                tech[pid] += 1
                n, first = tech[pid], TECH_FIRST[gt]
                if n == first or (gt == "Regular" and n > first and (n - first) % 2 == 0):
                    reason = f"第 {n} 次技術犯規（{'例行賽' if gt == 'Regular' else '季後賽'}累積）"
            elif e["event_type"] in ("flagrant1", "flagrant2"):
                before = flag[pid]
                flag[pid] += e["points"]
                if before < FLAGRANT_PTS[gt] <= flag[pid]:
                    reason = f"惡意犯規累積 {flag[pid]} 點（{'例行賽' if gt == 'Regular' else '季後賽'}門檻 {FLAGRANT_PTS[gt]} 點）"
            if not reason:
                continue
            team = gteam.get((pid, e["game_id"]))
            later = [d for d in team_games.get((team, gt), []) if d > e["event_date"]]
            out.append({"player_id": pid, "reason": reason, "games_total": 1,
                        "games_served": 1 if later else 0, "start_date": later[0] if later else "",
                        "trigger_event_id": e["event_id"]})
    for i, s in enumerate(out, 1):
        s["suspension_id"] = i
    return out


# ---------- injuries（NBA 官方每日傷病報告 PDF）----------

STATUSES = {"Out", "Doubtful", "Questionable", "Probable", "Available"}


def parse_injury_pdf(path):
    """NBA 官方傷病報告 PDF -> [{date, team, player, status, reason}]
    用字的 x 座標判斷欄位；日期、隊伍只寫在每組的第一行 -> 依順序往下帶；
    原因太長會折成上下兩行（垂直置中）-> 併到最近的球員列"""
    import pdfplumber
    rows, ctx, bounds = [], {"date": "", "team": ""}, None
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            ws = page.extract_words(x_tolerance=1.5, y_tolerance=2)
            xs = {}
            for w in ws:
                key = {"Matchup": "matchup", "Team": "team", "Player": "player", "Current": "status",
                       "Reason": "reason"}.get(w["text"])
                if key and key not in xs:
                    xs[key] = w["x0"]
                if w["text"] == "Time" and "time" not in xs:
                    xs["time"] = w["x0"] - 30
            if len(xs) >= 5:
                bounds = sorted((v - 3, k) for k, v in xs.items())
            if not bounds:
                continue

            def col(x):
                c = "date"
                for b, k in bounds:
                    if x >= b:
                        c = k
                return c

            top_cut = max([w["bottom"] for w in ws if w["text"] in ("Reason", "Report:")] or [0]) + 2
            foot = [w["top"] for w in ws if w["text"].startswith("Page")]
            bottom_cut = (min(foot) - 2) if foot else page.height - 45
            lines = defaultdict(lambda: defaultdict(list))
            for w in ws:
                if top_cut <= w["top"] <= bottom_cut:
                    lines[round(w["top"])][col(w["x0"])].append(w["text"])
            tops = sorted(lines)
            anchors = [t for t in tops if any(s in STATUSES for s in lines[t].get("status", []))]
            if not anchors:
                for t in tops:  # 整頁都是未提交的球隊，只更新日期
                    if lines[t].get("date"):
                        ctx["date"] = " ".join(lines[t]["date"])
                continue
            parts = {a: defaultdict(list) for a in anchors}
            for t in tops:
                cells = lines[t]
                if "SUBMITTED" in " ".join(cells.get("reason", [])):
                    continue  # 未提交報告的球隊（只有隊名，沒有球員）
                near = min(anchors, key=lambda a: abs(a - t))
                for k in ("player", "status", "reason"):
                    if cells.get(k):
                        parts[near][k].append((t, " ".join(cells[k])))
            ai = 0
            for t in tops:  # 依順序更新日期、隊伍；遇到球員列就輸出
                cells = lines[t]
                if cells.get("date"):
                    ctx["date"] = " ".join(cells["date"])
                if cells.get("team"):
                    ctx["team"] = " ".join(cells["team"])
                if ai < len(anchors) and t == anchors[ai]:
                    p = parts[t]
                    get = lambda k: " ".join(s for _, s in sorted(p[k])).strip()
                    status = next((s for s in get("status").split() if s in STATUSES), "")
                    rows.append({"date": ctx["date"], "team": ctx["team"], "player": get("player"),
                                 "status": status, "reason": get("reason")})
                    ai += 1
    return rows



SEVERITY = {"Out": 4, "Doubtful": 3, "Questionable": 2, "Probable": 1}


def build_injuries_from_reports(season, people, teams, games):
    base = RAW / "web" / "injury_report"
    days = sorted(g["game_date"] for g in games if g["season_id"] == season)
    if not days:
        return None
    # 傷病報告是全部賽季放在同一個資料夾 -> 只取這一季的比賽日範圍
    pdfs = sorted(p for p in base.glob("*.pdf") if days[0] <= p.stem <= days[-1]) if base.exists() else []
    if not pdfs:
        return None
    name2id = {}
    for t in teams.values():
        name2id[f"{t['city']} {t['name']}"] = t["id"]
        name2id[t["name"]] = t["id"]
    name2id["LA Clippers"] = name2id.get("Clippers")

    def team_id(s):
        if s in name2id:
            return name2id[s]
        return next((v for k, v in name2id.items() if s.endswith(k)), None)

    sched = defaultdict(list)  # 球隊的比賽日
    for g in games:
        for t in (g["home_team_id"], g["away_team_id"]):
            sched[int(t)].append(g["game_date"])
    for v in sched.values():
        v.sort()

    # 同一人同一比賽日可能出現在前一天、當天兩份報告 -> 以較晚那份為準
    latest = {}
    for i, p in enumerate(pdfs, 1):
        try:
            rows = parse_injury_pdf(p)
        except Exception as e:
            print(f"  ! {p.name} 解析失敗：{e}")
            continue
        for r in rows:
            if not r["reason"].startswith("Injury/Illness") or r["status"] not in SEVERITY:
                continue
            m = re.match(r"(\d{2})/(\d{2})/(\d{4})", r["date"])
            if not m:
                continue
            gd = f"{m.group(3)}-{m.group(1)}-{m.group(2)}"
            last, _, first = r["player"].partition(",")
            pid = people.find(f"{first.strip()} {last.strip()}", "injury_report")
            tid = team_id(r["team"])
            if pid and tid:
                body = re.sub(r"^Injury/Illness\s*-\s*", "", r["reason"]).strip(" -;")
                latest[(pid, gd)] = {"team": tid, "status": r["status"], "body": body}
        if i % 30 == 0:
            print(f"  傷病報告 {i}/{len(pdfs)}")

    by_player = defaultdict(list)
    for (pid, gd), v in latest.items():
        by_player[pid].append((gd, v))
    out = []
    for pid, lst in by_player.items():
        lst.sort()
        cur = None
        for gd, v in lst:
            part = v["body"].split(";")[0].strip().lower()
            team_days = sched.get(v["team"], [])
            # 同部位、而且中間球隊沒有「他不在報告上」的比賽 -> 同一次受傷
            if cur and cur["_part"] == part and cur["_team"] == v["team"] and \
                    not any(cur["_last"] < d < gd for d in team_days):
                cur["_last"] = gd
                if SEVERITY[v["status"]] > SEVERITY[cur["status"]]:
                    cur["status"] = v["status"]
                continue
            cur = {"player_id": pid, "reported_date": gd, "body_part": v["body"][:100], "status": v["status"],
                   "expected_return": "", "resolved_date": "", "_part": part, "_team": v["team"], "_last": gd}
            out.append(cur)
    for x in out:
        nxt = [d for d in sched.get(x["_team"], []) if d > x["_last"]]
        x["resolved_date"] = nxt[0] if nxt else ""  # 下一場不在報告上 = 回歸；季末仍在報告上 = 空白
        x["status"] = x["status"].lower()
    out.sort(key=lambda x: (x["reported_date"], x["player_id"]))
    for i, x in enumerate(out, 1):
        x["injury_id"] = i
    print(f"  傷病報告 {len(pdfs)} 份 -> {len(latest)} 人次 -> {len(out)} 段傷病")
    return out


def build_injuries(season, people, teams):
    base = RAW / "web" / "injuries"
    pages = sorted(base.glob(f"{season}_*.html")) if base.exists() else []
    if not pages:
        return None
    rows = []
    for p in pages:
        for df in read_tables(p.read_text(encoding="utf-8")):
            cols = [str(c).strip() for c in df.iloc[0]] if "Date" not in map(str, df.columns) else list(map(str, df.columns))
            if "Relinquished" not in cols:
                continue
            df.columns = cols
            for _, r in df.iterrows():
                if str(r["Date"]) == "Date":
                    continue
                rows.append({k: ("" if str(r.get(k)) == "nan" else str(r.get(k))) for k in
                             ("Date", "Team", "Acquired", "Relinquished", "Notes")})
    rows.sort(key=lambda r: r["Date"])

    def names(cell):
        cell = cell.replace("•", "").strip()
        return [n.strip() for n in cell.split("/") if n.strip()]  # 「本名 / 別名」-> 都試

    def pid_of(cell, src):
        for n in names(cell):
            ids = people.by_name.get(norm(n), [])
            if len(ids) == 1:
                return ids[0]
        if cell:
            unmatched.append(f"{src}\t{cell}\t找不到")
        return None

    open_inj, out = {}, []
    for r in rows:
        d = r["Date"][:10]
        if r["Relinquished"]:
            pid = pid_of(r["Relinquished"], "injuries")
            if pid and pid not in open_inj:
                note = r["Notes"]
                status = "out" if re.search(r"out for season|out indefinitely|surgery", note, re.I) else "questionable" \
                    if "DTD" in note else "out"
                body = re.sub(r"\((DTD|out for season|out indefinitely)\)", "", note, flags=re.I).strip(" ()")
                inj = {"player_id": pid, "reported_date": d, "body_part": body[:100], "status": status,
                       "expected_return": "", "resolved_date": ""}
                open_inj[pid] = inj
                out.append(inj)
        if r["Acquired"]:
            pid = pid_of(r["Acquired"], "injuries")
            if pid and pid in open_inj:
                open_inj.pop(pid)["resolved_date"] = d
    out.sort(key=lambda x: (x["reported_date"], x["player_id"]))
    for i, x in enumerate(out, 1):
        x["injury_id"] = i
    return out


# ---------- draft_picks ----------

FUTURE_DRAFTS = 7  # NBA 規定最多可以交易 7 年後的選秀權


def future_picks(year, teams):
    """還沒辦的選秀：每隊自己的首輪、次輪各一支（順位未定，序號 1~30 首輪、31~60 次輪，依縮寫排）"""
    out = []
    for rnd in (1, 2):
        for i, abbr in enumerate(sorted(teams), start=1):
            tid = teams[abbr]["id"]
            out.append({"pick_id": year * 100 + (rnd - 1) * 30 + i, "year": year, "round": rnd,
                        "original_team_id": tid, "current_team_id": tid})
    return out


def build_draft(season, teams):
    from league_config import CURRENT
    year = int(season[:4]) + 1
    p = RAW / season / f"draft_{year}.json"
    out = []
    if p.exists():
        ids = {t["id"] for t in teams.values()}
        for r in json.loads(p.read_text(encoding="utf-8")).get("DraftHistory", []):
            tid = r.get("TEAM_ID")
            if tid not in ids:
                continue
            out.append({"pick_id": int(f"{year}{int(r['OVERALL_PICK']):02d}"), "year": year,
                        "round": int(r["ROUND_NUMBER"]), "original_team_id": tid, "current_team_id": tid})
    elif season != CURRENT:
        return None
    if season == CURRENT:
        # 進行中的賽季：還沒辦的各屆（下一屆辦完就從後一屆開始）；有 RealGM 頁面就用真實持有者，沒有就退回各隊自己的籤
        from realgm_picks import picks_for_year
        ids = {abbr: t["id"] for abbr, t in teams.items()}
        first = year + 1 if p.exists() else year
        real, fallback = [], []
        for y in range(first, year + FUTURE_DRAFTS):
            page = RAW / "web" / f"realgm_future_{y}.html"
            rows = picks_for_year(page.read_text(encoding="utf-8"), y, ids) if page.exists() else []
            (real if rows else fallback).append(y)
            out += rows or future_picks(y, teams)
        print(f"  未來選秀權：RealGM 真實資料 {real or '無'}" + (f"；沒抓到、改放各隊自己的籤 {fallback}" if fallback else ""))
    return sorted(out, key=lambda x: x["pick_id"])


# ---------- coaches（教練團）----------

def coach_category(role: str) -> str:
    """官方職稱 -> head（總教練）/ assistant（助教）/ support（防護、體能）"""
    r = (role or "").lower()
    if r in ("head coach", "interim head coach"):
        return "head"
    if "coach" in r and "strength" not in r and "conditioning" not in r:
        return "assistant"  # Assistant / Associate Head / Lead Assistant / Player Development
    return "support"  # Trainer、Assistant Trainer、Strength and Conditioning Coach


def same_coach(a: str, b: str) -> bool:
    """bbref「Jordi Fernández Torres」= 官方「Jordi Fernandez」：名字相同、姓氏有一個字相同就算同一人"""
    wa, wb = norm(a).split(), norm(b).split()
    return wa == wb or (len(wa) > 1 and len(wb) > 1 and wa[0] == wb[0] and bool(set(wa[1:]) & set(wb[1:])))


def bbref_head_coaches(html: str):
    """Basketball-Reference 球隊頁「Coach: A (7-36), B (8-31)」-> [(姓名, 勝, 敗)]，依執教先後"""
    m = re.search(r"<strong>Coach:</strong>(.*?)</p>", fix_encoding(html), re.S)
    if not m:
        return []
    from html import unescape
    return [(unescape(re.sub(r"<[^>]+>", "", n)).strip(), int(w), int(l))
            for n, w, l in re.findall(r"(<a [^>]*>[^<]+</a>)\s*\((\d+)-(\d+)\)", m.group(1))]


def build_coaches(season, teams, games, is_current=False, issues=None):
    """
    教練團 = NBA 官方名單（raw/<賽季>/roster/<隊>.json 的 Coaches）+ bbref 總教練
    總教練以 bbref 為準：官方舊賽季有少數隊伍缺總教練，而且看不出季中換帥
    換帥的球隊：依 bbref 的場數切比賽（前面的教練帶前 n 場），最後一位帶剩下的例行賽與季後賽
    勝敗用我們自己的比賽資料算（每日更新不必等 bbref 頁面重抓）
    """
    base = RAW / season / "roster"
    if not base.exists():
        return None
    issues = issues if issues is not None else []
    year = int(season[:4]) + 1
    out = []
    for ab, t in sorted(teams.items(), key=lambda kv: kv[1]["id"]):
        tid = t["id"]
        f = base / f"{tid}.json"
        official = json.loads(f.read_text(encoding="utf-8") or "{}").get("Coaches", []) if f.exists() else []
        page = RAW / "web" / f"bbref_team_{ab}_{year}.html"
        heads = bbref_head_coaches(page.read_text(encoding="utf-8")) if page.exists() else []
        off_heads = [c for c in official if coach_category(c.get("COACH_TYPE")) == "head"]
        tag = f"{season} {ab}"
        if not f.exists():
            issues.append(f"{tag}\t沒有官方名單檔（raw/{season}/roster/{tid}.json）")
        if not heads:
            issues.append(f"{tag}\tbbref 找不到總教練" + ("（頁面不存在）" if not page.exists() else "（頁面格式不同？）"))
        if not off_heads:
            issues.append(f"{tag}\t官方名單沒有總教練" + ("，用 bbref 補" if heads else ""))
        if not any(coach_category(c.get("COACH_TYPE")) == "assistant" for c in official):
            issues.append(f"{tag}\t官方名單沒有助教（網頁顯示「官方資料未提供」）")

        # 總教練：bbref 為主；官方有、bbref 沒有的（例如剛換帥、bbref 頁面還沒重抓）-> 進行中的賽季才補在最後
        names = [h[0] for h in heads]
        for c in off_heads:
            if not any(same_coach(c["COACH_NAME"], n) for n in names):
                if is_current or not heads:
                    heads.append((c["COACH_NAME"], None, None))
                    names.append(c["COACH_NAME"])
                    if heads[:-1]:
                        issues.append(f"{tag}\t官方總教練 {c['COACH_NAME']} 不在 bbref 頁面上（可能剛換帥），排在最後；"
                                      f"刪掉 raw/web/{page.name} 再跑 update 可以重抓")
                else:
                    # 舊賽季：官方 API 有時回傳的是後來那季的教練團（例：太陽 2023-24 給了隔年的 Budenholzer）
                    # -> 這隊這季的官方名單整份不採用，助教顯示「官方資料未提供」
                    issues.append(f"{tag}\t官方名單疑似是其他賽季的教練團（總教練寫 {c['COACH_NAME']}，"
                                  f"bbref 是 {'、'.join(names)}），助教不採用")
                    official = []
        off_id, off_role = {}, {}
        for c in official:
            for n in names:
                if same_coach(c["COACH_NAME"], n):
                    off_id[n] = c.get("COACH_ID")
                    if coach_category(c.get("COACH_TYPE")) == "head":
                        off_role[n] = c["COACH_TYPE"]  # 例：Interim Head Coach（代理）

        reg = sorted((g for g in games if g["game_type"] == "Regular" and str(tid) in (g["home_team_id"], g["away_team_id"])),
                     key=lambda g: (g["game_date"], g["game_id"]))
        po = sorted((g for g in games if g["game_type"] == "Playoffs" and str(tid) in (g["home_team_id"], g["away_team_id"])),
                    key=lambda g: (g["game_date"], g["game_id"]))

        def record(gs):
            w = sum(1 for g in gs if (int(g["home_score"] or 0) > int(g["away_score"] or 0)) == (g["home_team_id"] == str(tid)))
            return w, len(gs) - w

        pos = 0
        for i, (name, bw, bl) in enumerate(heads):
            last = i == len(heads) - 1
            gs = reg[pos:] if last else reg[pos:pos + (bw or 0) + (bl or 0)]
            pos += len(gs)
            w, l = record(gs)
            pw, pl = record(po) if last else (0, 0)
            if not last and (w, l) != (bw, bl):
                issues.append(f"{tag}\t{name} 用比賽資料算 {w}-{l}，bbref 寫 {bw}-{bl}")
            span = gs + (po if last else [])
            out.append({"season_id": season, "team_id": tid, "coach_id": off_id.get(name, ""), "name": name,
                        "role": off_role.get(name, "Head Coach"), "category": "head", "sort_order": i + 1,
                        "wins": w, "losses": l,
                        "playoff_wins": pw if last and po else "", "playoff_losses": pl if last and po else "",
                        "first_game_date": span[0]["game_date"] if span else "",
                        "last_game_date": span[-1]["game_date"] if span else "",
                        "source": "bbref" if bw is not None else "nba"})

        # 助教、防護體能：官方名單（首席／Lead 排前面，其餘照官方順序）
        # 依序：助教在前、防護體能在後；首席／Lead 助教排最前；同一級照官方名單順序（sorted 是穩定排序）
        rank = lambda c: (coach_category(c["COACH_TYPE"]) == "support",
                          0 if c["COACH_TYPE"].startswith(("Associate Head", "Lead Assistant")) else 1,
                          c.get("SUB_SORT_SEQUENCE") or 99)
        rest = sorted((c for c in official if coach_category(c.get("COACH_TYPE")) != "head"), key=rank)
        for j, c in enumerate(rest, len(heads) + 1):
            out.append({"season_id": season, "team_id": tid, "coach_id": c.get("COACH_ID") or "",
                        "name": c["COACH_NAME"].strip(), "role": c["COACH_TYPE"],
                        "category": coach_category(c["COACH_TYPE"]), "sort_order": j, "source": "nba"})
    for i, r in enumerate(out, 1):
        r["staff_id"] = i
    nh = sum(r["category"] == "head" for r in out)
    na = sum(r["category"] == "assistant" for r in out)
    print(f"  教練團：總教練 {nh} 人次、助教 {na} 人、防護體能 {len(out) - nh - na} 人")
    return out


# ---------- 輸出與檢查 ----------

def write(name, rows, folder=OUT):
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLS[name], extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in COLS[name]})
    print(f"  {folder.relative_to(HERE)}/{name}.csv  {len(rows)} 列")


def build_one(season, teams, people, all_games, stints, only=None):
    """單季 -> out/extra/<賽季>/*.csv（id 先從 1 編，合併時再重編）；only = 只重做這幾張表"""
    print(f"[{season}]")
    games = [g for g in all_games if g["season_id"] == season]
    if not games:
        print(f"  ! out/games.csv 沒有 {season} 的比賽，先跑 transform.py --seasons 含 {season}")
        return
    from league_config import CURRENT
    folder = OUT / "extra" / season
    issues = []
    jobs = {
        "contracts": lambda: build_contracts(season, teams, people, stints),
        "player_advanced_stats": lambda: build_advanced(season, people, games),
        "injuries": lambda: build_injuries_from_reports(season, people, teams, games)
        or build_injuries(season, people, teams),
        "draft_picks": lambda: build_draft(season, teams),
        "coaches": lambda: build_coaches(season, teams, games, season == CURRENT, issues),
    }
    built = {k: f() for k, f in jobs.items() if not only or k in only}
    if not only or {"discipline_events", "suspensions"} & set(only):
        built["discipline_events"], built["suspensions"] = build_discipline(season, people, games)
    if "coaches" in built:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "coaches_issues.txt").write_text("\n".join(issues), encoding="utf-8")
    for name, rows in built.items():
        if rows is None:
            print(f"  {name}：沒有原始資料，略過")
            stale = folder / f"{name}.csv"
            if stale.exists():
                stale.unlink()
        else:
            write(name, rows, folder)


def read_folder(folder, name):
    p = folder / f"{name}.csv"
    if not p.exists():
        return []
    with open(p, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def close_injuries(injuries):
    """
    每季的傷病報告只看得到該季：季末還在報告上的傷病沒有回歸日，跨季後會一直顯示「缺陣」
    -> 沒有回歸日的，改用這位球員在受傷日「之後」第一場有上場的比賽日期當回歸日（任何賽季都算）
    之後都沒再上場的（退休、整季報銷、還在傷）維持空白
    """
    gdate = {g["game_id"]: g["game_date"] for g in read_csv("games")}
    played = {}
    for r in read_csv("player_game_stats"):
        if r["minutes"] not in ("", "0", "0.0") and r["game_id"] in gdate:
            played.setdefault(r["player_id"], []).append(gdate[r["game_id"]])
    for v in played.values():
        v.sort()
    n = 0
    for x in injuries:
        if x.get("resolved_date"):
            continue
        nxt = next((d for d in played.get(str(x["player_id"]), []) if d > x["reported_date"]), "")
        if nxt:
            x["resolved_date"] = nxt
            n += 1
    return n


def merge():
    """out/extra/*/ -> out/*.csv：依賽季排序、全部 id 重新編號"""
    seasons = sorted(p.name for p in (OUT / "extra").iterdir() if p.is_dir()) if (OUT / "extra").exists() else []
    print("合併 " + ("、".join(seasons) or "（沒有任何賽季）"))
    merged = {name: [] for name in COLS}
    have = {name: False for name in COLS}
    for season in seasons:
        folder = OUT / "extra" / season
        for name in COLS:
            have[name] |= (folder / f"{name}.csv").exists()
        ev_map = {}
        for r in read_folder(folder, "discipline_events"):
            new = len(merged["discipline_events"]) + 1
            ev_map[r["event_id"]] = new
            merged["discipline_events"].append(dict(r, event_id=new))
        for r in read_folder(folder, "suspensions"):
            merged["suspensions"].append(dict(r, trigger_event_id=ev_map.get(r["trigger_event_id"], "")))
        for name in ("contracts", "player_advanced_stats", "injuries", "draft_picks", "coaches"):
            merged[name] += read_folder(folder, name)
    manual = HERE / "manual_suspensions.csv"
    if manual.exists():
        with open(manual, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r.get("player_id"):
                    merged["suspensions"].append({k: r.get(k, "") for k in COLS["suspensions"] if k != "suspension_id"})
                    have["suspensions"] = True
    votes = HERE / "manual_award_votes.csv"
    if votes.exists():
        with open(votes, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r.get("player_id") and r.get("season_id") in seasons:
                    merged["award_votes"].append({k: r.get(k, "") for k in COLS["award_votes"] if k != "vote_id"})
                    have["award_votes"] = True
    n = close_injuries(merged["injuries"])
    if n:
        print(f"  傷病：{n} 段季末還在報告上的，用之後第一場有上場的比賽當回歸日")
    for name, key in (("contracts", "contract_id"), ("suspensions", "suspension_id"), ("injuries", "injury_id"),
                      ("coaches", "staff_id"), ("award_votes", "vote_id")):
        for i, r in enumerate(merged[name], 1):
            r[key] = i
    issues = []
    for season in seasons:
        p = OUT / "extra" / season / "coaches_issues.txt"
        if p.exists() and p.read_text(encoding="utf-8").strip():
            issues += p.read_text(encoding="utf-8").splitlines()
    (OUT / "coaches_coverage.txt").write_text("\n".join(issues), encoding="utf-8")
    print("輸出")
    for name in COLS:
        if have[name]:
            write(name, merged[name])
        else:
            print(f"  {name}：沒有任何賽季有資料，略過")
    return {k: (v if have[k] else None) for k, v in merged.items()}


def check(built, people):
    print("檢查")
    pids = set(people.by_id)
    bad = 0
    for name, rows in built.items():
        if rows is None:
            continue
        miss = [r for r in rows if "player_id" in COLS[name] and int(r["player_id"]) not in pids]
        bad += len(miss)
        print(f"  [{'OK  ' if not miss else '違規'}] {name} FK player_id 不存在：{len(miss)}")
        idcol = {"contracts": "contract_id", "discipline_events": "event_id", "suspensions": "suspension_id",
                 "injuries": "injury_id", "draft_picks": "pick_id", "coaches": "staff_id", "award_votes": "vote_id"}.get(name)
        if idcol:
            dup = [k for k, n in Counter(str(r[idcol]) for r in rows).items() if n > 1]
            bad += len(dup)
            print(f"  [{'OK  ' if not dup else '違規'}] {name} PK {idcol} 重複：{len(dup)}")
    ev = {str(e["event_id"]) for e in built["discipline_events"] or []}
    if built["suspensions"]:
        orphan = [s for s in built["suspensions"] if s.get("trigger_event_id") not in ("", None) and str(s["trigger_event_id"]) not in ev]
        bad += len(orphan)
        print(f"  [{'OK  ' if not orphan else '違規'}] suspensions FK trigger_event_id 不存在：{len(orphan)}")
    c = built["contracts"]
    if c:
        dup = [k for k, n in Counter((r["player_id"], r["season_id"]) for r in c).items() if n > 1]
        bad += len(dup)
        print(f"  [{'OK  ' if not dup else '違規'}] contracts (player_id, season_id) 重複：{len(dup)}")
        for season in sorted({r["season_id"] for r in c}):
            payroll = Counter()
            for r in c:
                if r["season_id"] == season:
                    payroll[r["team_id"]] += int(r["salary"])
            print(f"  {season} 各隊總薪資 ${min(payroll.values()):,} ~ ${max(payroll.values()):,}")
    if built["player_advanced_stats"]:
        dup = [k for k, n in Counter((r["player_id"], r["metric_id"], r["as_of_date"])
                                     for r in built["player_advanced_stats"]).items() if n > 1]
        bad += len(dup)
        print(f"  [{'OK  ' if not dup else '違規'}] player_advanced_stats PK 重複：{len(dup)}")
    if built["coaches"]:
        co = built["coaches"]
        team_ids = {str(t["id"]) for t in load_teams().values()}
        bad_team = [r for r in co if str(r["team_id"]) not in team_ids]
        bad += len(bad_team)
        print(f"  [{'OK  ' if not bad_team else '違規'}] coaches FK team_id 不存在：{len(bad_team)}")
        for season in sorted({r["season_id"] for r in co}):
            rows = [r for r in co if r["season_id"] == season]
            no_head = sorted({r["team_id"] for r in rows} - {r["team_id"] for r in rows if r["category"] == "head"})
            no_asst = sorted({r["team_id"] for r in rows} - {r["team_id"] for r in rows if r["category"] == "assistant"})
            changed = sorted({r["team_id"] for r in rows if r["category"] == "head" and str(r["sort_order"]) != "1"})
            print(f"  {season} 教練團：{len({r['team_id'] for r in rows})} 隊、沒有總教練 {len(no_head)} 隊、"
                  f"沒有助教名單 {len(no_asst)} 隊、季中換帥 {len(changed)} 隊")
        if (OUT / "coaches_coverage.txt").read_text(encoding="utf-8").strip():
            print("  [提醒] 教練資料缺漏清單在 out/coaches_coverage.txt")
    if built["discipline_events"]:
        last = max(e["season_id"] for e in built["discipline_events"])
        top = Counter(int(e["player_id"]) for e in built["discipline_events"]
                      if e["event_type"] == "technical" and e["game_type"] == "Regular" and e["season_id"] == last).most_common(5)
        print(f"  {last} 技術犯規最多（例行賽）：" + "、".join(
            f"{people.by_id[p]['last_name']} {n}" for p, n in top if p in people.by_id))
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", help="逗號分隔，例如 2026-27 或 2023-24,2024-25")
    ap.add_argument("--merge-only", action="store_true")
    ap.add_argument("--only", help="只重做這幾張表，逗號分隔，例如 coaches")
    a = ap.parse_args()
    if not a.season and not a.merge_only:
        ap.error("要給 --season 或 --merge-only")
    teams = load_teams()
    players, games, stints = read_csv("players"), read_csv("games"), read_csv("roster_stints")
    people = People(players)
    if a.season:
        for season in a.season.split(","):
            build_one(season.strip(), teams, people, games, stints, a.only.split(",") if a.only else None)
    built = merge()
    bad = check(built, people)
    if not a.only and not a.merge_only:  # --only coaches、--merge-only 不比對球員姓名 -> 不要把上次的清單蓋成空的
        (OUT / "unmatched_names.txt").write_text("\n".join(sorted(set(unmatched))), encoding="utf-8")
    if unmatched:
        print(f"  [提醒] {len(set(unmatched))} 個名字對不到球員，清單在 out/unmatched_names.txt"
              "（多半是整季沒出賽的人，不在 players 表裡）")
    print(f"\n結果：{'全部通過' if not bad else f'{bad} 筆違規'}")
    print("下一步 -> py upload_sheets.py --sheet <ID> --tables " + ",".join(k for k, v in built.items() if v is not None))
    raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
