"""
raw/（逐回合犯規、選秀、網頁表格）-> out/ 其餘資料表 CSV

用法
  py transform_extra.py --season 2025-26
  （要先跑過 transform.py，因為要用 out/players.csv、games.csv、roster_stints.csv 對照球員與比賽）

輸出（有原始資料才會產生）
  contracts.csv             Basketball-Reference 各隊薪資
  player_advanced_stats.csv Basketball-Reference 進階數據（PER、WS、WS48、BPM、VORP；EPM 為付費資料不抓）
  discipline_events.csv     逐回合紀錄中的技術犯規、惡意犯規、驅逐（球員才算，教練與球隊技術犯規不計）
  suspensions.csv           由犯規累積推算的自動禁賽（個案禁賽請手動補在 manual_suspensions.csv）
  injuries.csv              NBA 官方每日傷病報告（同部位、連續出現 = 一段傷病；下一場不在報告上 = 回歸日）
  draft_picks.csv           該季結束後的選秀（current_team = 選秀當晚使用該籤的球隊）
  out/unmatched_names.txt   網頁上的名字對不到 players 的清單（請人工看一下）

限制（報告要註明）
  事後被聯盟撤銷的技術犯規，逐回合紀錄看不出來 -> rescinded 預設 FALSE，知道的請手動改
  draft_picks 的 original_team 無法從官方選秀資料得知 -> 先填與 current_team 相同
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
    "draft_picks": ["pick_id", "year", "round", "original_team_id", "current_team_id"],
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
    manual = HERE / "manual_suspensions.csv"
    if manual.exists():
        with open(manual, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r.get("player_id"):
                    out.append({k: r.get(k, "") for k in COLS["suspensions"] if k != "suspension_id"})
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
    pdfs = sorted(base.glob("*.pdf")) if base.exists() else []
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

def build_draft(season, teams):
    year = int(season[:4]) + 1
    p = RAW / season / f"draft_{year}.json"
    if not p.exists():
        return None
    ids = {t["id"] for t in teams.values()}
    out = []
    for r in json.loads(p.read_text(encoding="utf-8")).get("DraftHistory", []):
        tid = r.get("TEAM_ID")
        if tid not in ids:
            continue
        out.append({"pick_id": int(f"{year}{int(r['OVERALL_PICK']):02d}"), "year": year,
                    "round": int(r["ROUND_NUMBER"]), "original_team_id": tid, "current_team_id": tid})
    return sorted(out, key=lambda x: x["pick_id"])


# ---------- 輸出與檢查 ----------

def write(name, rows):
    with open(OUT / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLS[name], extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in COLS[name]})
    print(f"  {name}.csv  {len(rows)} 列")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", required=True)
    a = ap.parse_args()
    teams = load_teams()
    players, games, stints = read_csv("players"), read_csv("games"), read_csv("roster_stints")
    people = People(players)
    games = [g for g in games if g["season_id"] == a.season] or games

    built = {
        "contracts": build_contracts(a.season, teams, people, stints),
        "player_advanced_stats": build_advanced(a.season, people, games),
        "injuries": build_injuries_from_reports(a.season, people, teams, games)
        or build_injuries(a.season, people, teams),
        "draft_picks": build_draft(a.season, teams),
    }
    built["discipline_events"], built["suspensions"] = build_discipline(a.season, people, games)

    print("輸出")
    for name, rows in built.items():
        if rows is None:
            print(f"  {name}：沒有原始資料，略過")
        else:
            write(name, rows)

    print("檢查")
    pids = set(people.by_id)
    bad = 0
    for name, rows in built.items():
        if rows is None:
            continue
        miss = [r for r in rows if "player_id" in COLS[name] and int(r["player_id"]) not in pids]
        bad += len(miss)
        print(f"  [{'OK  ' if not miss else '違規'}] {name} FK player_id 不存在：{len(miss)}")
    c = built["contracts"]
    if c:
        dup = [k for k, n in Counter((r["player_id"], r["season_id"]) for r in c).items() if n > 1]
        bad += len(dup)
        print(f"  [{'OK  ' if not dup else '違規'}] contracts (player_id, season_id) 重複：{len(dup)}")
        payroll = Counter()
        for r in c:
            payroll[r["team_id"]] += r["salary"]
        lo, hi = min(payroll.values()), max(payroll.values())
        print(f"  各隊總薪資 ${lo:,} ~ ${hi:,}（合理範圍約 1.3 億 ~ 2.1 億）")
    if built["player_advanced_stats"]:
        dup = [k for k, n in Counter((r["player_id"], r["metric_id"], r["as_of_date"])
                                     for r in built["player_advanced_stats"]).items() if n > 1]
        bad += len(dup)
        print(f"  [{'OK  ' if not dup else '違規'}] player_advanced_stats PK 重複：{len(dup)}")
    if built["discipline_events"]:
        top = Counter(e["player_id"] for e in built["discipline_events"]
                      if e["event_type"] == "technical" and e["game_type"] == "Regular").most_common(5)
        print("  技術犯規最多（例行賽）：" + "、".join(
            f"{people.by_id[p]['last_name']} {n}" for p, n in top) + "（可和官方技術犯規統計對照）")
    (OUT / "unmatched_names.txt").write_text("\n".join(sorted(set(unmatched))), encoding="utf-8")
    if unmatched:
        print(f"  [提醒] {len(set(unmatched))} 個名字對不到球員，清單在 out/unmatched_names.txt"
              "（多半是整季沒出賽的人，不在 players 表裡）")
    print(f"\n結果：{'全部通過' if not bad else f'{bad} 筆違規'}")
    print("下一步 -> py upload_sheets.py --sheet <ID> --tables " + ",".join(k for k, v in built.items() if v is not None))


if __name__ == "__main__":
    main()
