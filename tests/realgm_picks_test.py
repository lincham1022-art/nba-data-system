"""
importer/realgm_picks.py 的測試（用 2026-12-12 存下來的 RealGM 2027 頁面片段）
執行：py tests/realgm_picks_test.py
"""
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "importer"))
import realgm_picks as R  # noqa: E402

html = (HERE / "fixtures" / "realgm_future_2027.html").read_text(encoding="utf-8")
picks = R.parse_year(html, 2027)
fails = 0


def expect(label, cond, extra=""):
    global fails
    print(("ok   " if cond else "FAIL ") + label + (f"  {extra}" if extra else ""))
    fails += 0 if cond else 1


def held(team, rnd):
    return [(p["origin"], p["note"]) for p in picks if p["holder"] == team and p["round"] == rnd]


expect("30 隊都讀到（CLE、MIN 兩輪都送光，沒有籤）", {p["holder"] for p in picks} | {"CLE", "MIN"} == set(R.NBA))
expect("送出去的籤不算（ATL 首輪送 SAS，手上是 MIL/NOP 條件籤）", held("ATL", 1) == [("MIL", "Less favorable of MIL and NOP if either or both 5-30 (via NOP)")])
expect("支數 0 = 沒有（CLE、MIN、NYK 首輪）", not held("CLE", 1) and not held("MIN", 1) and not held("NYK", 1))
expect("自己的 + 別隊的（CHA：自己、DAL 3-30、MIA 15-30）", [o for o, _ in held("CHA", 1)] == ["CHA", "DAL", "MIA"])
expect("縮寫換成 NBA 官方（SAN -> SAS、UTH -> UTA）", ("SAS", "SAN 17-30 (via SAC)") in held("OKC", 1) and held("MEM", 1)[2][0] == "UTA")
expect("Two most... 算兩支（OKC 首輪共 3 支）", len(held("OKC", 1)) == 3, str(held("OKC", 1)))
expect("1-4 Own：保護範圍內自己留", held("LAL", 1) == [("LAL", "1-4 Own")])
expect("描述自己籤去向的句子不搶名額（DAL 次輪只有 ATL 56-60）", held("DAL", 2) == [("ATL", "ATL 56-60")])
expect("同上（OKC 次輪是 CHA、CHI、SAC）", [o for o, _ in held("OKC", 2)] == ["CHA", "CHI", "SAC"])
expect("Own 的 note 留白", held("BOS", 1) == [("BOS", "")])
rows = R.picks_for_year(html, 2027, {a: i for i, a in enumerate(R.NBA, 1)})
ids = [r["pick_id"] for r in rows]
expect("pick_id 不重複、在 202701~202799", len(set(ids)) == len(ids) and min(ids) > 202700 and max(ids) < 202800, f"{len(ids)} 支")
expect("首輪先編號", all(r["round"] == 1 for r in rows[:sum(1 for r in rows if r["round"] == 1)]))
expect("跟 NYK 有關的首輪籤：BKN 1-16、NOP 17-30", Counter(p["holder"] for p in picks if p["round"] == 1 and p["origin"] == "NYK") == {"BKN": 1, "NOP": 1})
print(f"\nrealgm_picks：{'全部通過' if not fails else f'{fails} 失敗'}")
sys.exit(1 if fails else 0)
