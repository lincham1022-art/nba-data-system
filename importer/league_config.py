"""
賽季設定（要加新賽季、改規則都改這一個檔）-> out/seasons.csv、out/league_rules.csv

用法
  py league_config.py            # 依 out/games.csv 填各季例行賽起訖日，寫出兩張表的 CSV（update.py 會自動跑）

league_rules 由這裡產生、每次更新整張覆寫 -> 想改門檻請改下面的 RULES，不要直接改試算表
薪資數字：NBA 官方公告（2023-24 ~ 2026-27）
"""
import csv
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE / "out"

SEASONS = ["2023-24", "2024-25", "2025-26", "2026-27"]  # 由舊到新
CURRENT = SEASONS[-1]  # 每日更新的賽季

# 薪資上限、奢侈稅線、第一層、第二層稅線
CAP = {
    "2023-24": (136_021_000, 165_294_000, 172_346_000, 182_794_000),
    "2024-25": (140_588_000, 170_814_000, 178_132_000, 188_931_000),
    "2025-26": (154_647_000, 187_895_000, 195_945_000, 207_824_000),
    "2026-27": (164_961_000, 200_428_000, 209_015_000, 221_686_000),
}

# 每季都一樣的規則：(rule_code, phase, threshold, description)
COMMON = [
    ("TECH_SUSPENSION", "Regular", 16, "技術犯規累積達此數禁賽"),
    ("FLAGRANT_SUSPENSION", "Regular", 6, "惡意犯規點數累積達此數禁賽"),
    ("FLAGRANT_SUSPENSION", "Playoffs", 4, "季後賽惡意犯規點數門檻"),
    ("AWARD_MIN_GAMES", "Regular", 65, "個人獎項資格最低出賽場數"),
    ("ROSTER_MIN", "Regular", 13, "陣容人數下限（模擬交易用，可自訂）"),
    ("ROSTER_MAX", "Regular", 15, "陣容人數上限（模擬交易用，可自訂）"),
    ("SALARY_MATCH_PCT", "Regular", 125, "換入薪資上限＝換出薪資 × 此比例（簡化規則，可自訂）"),
    ("TRADE_MAX_TEAMS", "Regular", 5, "一筆交易最多幾隊"),
]

# 2023-24 是新勞資協議的過渡年：超過稅線的球隊可換回 110%，第二層稅線還沒有禁止合併薪資（2024-25 起才有）
SEASON_RULES = {
    "2023-24": [("APRON_MATCH_PCT", "Regular", 110, "交易後超過第一層稅線時的換入比例（過渡年 110%）"),
                ("SECOND_APRON_AGGREGATE", "Regular", 0, "第二層稅線以上禁止合併多名球員薪資（1 = 禁止，0 = 不限）")],
}


def rules_rows():
    rows = []
    for s in SEASONS:
        cap, tax, first, second = CAP[s]
        rows += [(s,) + r for r in COMMON]
        rows += [(s, "SALARY_CAP", "Regular", cap, "薪資上限（交易後在此以下不用配對薪資）"),
                 (s, "TAX_LINE", "Regular", tax, "奢侈稅線"),
                 (s, "FIRST_APRON", "Regular", first, "第一層稅線（交易後超過只能換回 100%）"),
                 (s, "SECOND_APRON", "Regular", second, "第二層稅線（交易後超過不能合併多名球員薪資）")]
        rows += [(s,) + r for r in SEASON_RULES.get(s, [])]
    return rows


def season_dates():
    """out/games.csv 的例行賽第一天與最後一天；目前賽季還沒打完 -> 結束日留空"""
    p = OUT / "games.csv"
    out = {}
    if not p.exists():
        return out
    with open(p, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["game_type"] != "Regular":
                continue
            lo, hi = out.get(r["season_id"], (r["game_date"], r["game_date"]))
            out[r["season_id"]] = (min(lo, r["game_date"]), max(hi, r["game_date"]))
    return out


def main():
    OUT.mkdir(exist_ok=True)
    dates = season_dates()
    with open(OUT / "seasons.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["season_id", "start_date", "end_date", "salary_cap"])
        for s in SEASONS:
            lo, hi = dates.get(s, ("", ""))
            w.writerow([s, lo, "" if s == CURRENT else hi, CAP[s][0]])
    with open(OUT / "league_rules.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["season_id", "rule_code", "phase", "threshold", "description"])
        w.writerows(rules_rows())
    print(f"  seasons.csv {len(SEASONS)} 列、league_rules.csv {len(rules_rows())} 列")


if __name__ == "__main__":
    main()
