"""
RealGM「NBA Future Drafts By Year」頁 -> 未來選秀權（誰手上有哪一隊的哪一年、哪一輪）

來源：https://basketball.realgm.com/nba/draft/future_drafts/summary/<年>（fetch_web.py --only realgm_picks 抓到 raw/web/）
每隊一張表、每輪一格；格子裡一行一個項目，最後一行是這輪「實際會拿到的支數」（綠色 = 確定、金色 = 有條件、紅 0 = 沒有）

轉換規則（簡化，報告要註明）
  - 「To XXX ...」開頭的是送出去的籤，由收到的那隊列出，這裡略過
  - 其他每一項 = 這隊手上的一支籤：「Own」= 自己的；「NYK 1-16」「CLE (via ...)」= 那一隊的；
    「Less / More / Most favorable of A, B ...」這類條件籤，原屬球隊取第一個列出的隊，完整條件寫在 note
  - 「Two most / more favorable of ...」算兩支
  - 支數以格子最後一行為準：先算單純的項目，條件句裡有「to XXX」的（多半是在描述自己的籤怎麼分出去）只用來補足支數；
    項目比支數少時不補（多半是一項條件籤可能變兩支）
  - 保護條件（1-16 等）、互換權（swap）不實際計算，只寫在 note 給人看
pick_id = 年份 * 100 + 序號（首輪先編、同輪依 RealGM 球隊順序；不是順位）
"""
import re
from html import unescape

# RealGM 縮寫 -> NBA 官方縮寫（其他都相同）
ABBR = {"SAN": "SAS", "UTH": "UTA", "BRK": "BKN", "PHL": "PHI", "GOS": "GSW", "PHO": "PHX", "NOR": "NOP", "CHO": "CHA"}
NBA = ["ATL", "BOS", "BKN", "CHA", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "HOU", "IND", "LAC", "LAL", "MEM", "MIA",
       "MIL", "MIN", "NOP", "NYK", "OKC", "ORL", "PHI", "PHX", "POR", "SAC", "SAS", "TOR", "UTA", "WAS"]
TEAM_NAME = {
    "Atlanta Hawks": "ATL", "Boston Celtics": "BOS", "Brooklyn Nets": "BKN", "Charlotte Hornets": "CHA",
    "Chicago Bulls": "CHI", "Cleveland Cavaliers": "CLE", "Dallas Mavericks": "DAL", "Denver Nuggets": "DEN",
    "Detroit Pistons": "DET", "Golden State Warriors": "GSW", "Houston Rockets": "HOU", "Indiana Pacers": "IND",
    "Los Angeles Clippers": "LAC", "Los Angeles Lakers": "LAL", "Memphis Grizzlies": "MEM", "Miami Heat": "MIA",
    "Milwaukee Bucks": "MIL", "Minnesota Timberwolves": "MIN", "New Orleans Pelicans": "NOP", "New York Knicks": "NYK",
    "Oklahoma City Thunder": "OKC", "Orlando Magic": "ORL", "Philadelphia Sixers": "PHI", "Philadelphia 76ers": "PHI",
    "Phoenix Suns": "PHX", "Portland Trail Blazers": "POR", "Sacramento Kings": "SAC", "San Antonio Spurs": "SAS",
    "Toronto Raptors": "TOR", "Utah Jazz": "UTA", "Washington Wizards": "WAS",
}


def norm_abbr(a):
    a = ABBR.get(a, a)
    return a if a in NBA else None


def _text(html):
    html = re.sub(r"<br\s*/?>|</p>", "\n", html, flags=re.I)
    t = unescape(re.sub(r"<[^>]+>", "", html)).replace("\xa0", " ")
    return "\n".join(re.sub(r"\s+", " ", ln).strip() for ln in t.split("\n"))


def _cell(html):
    """一格 -> (項目清單, 支數)"""
    ps = list(re.finditer(r"<p[^>]*>(.*?)</p>", html, re.S | re.I))
    count, body = None, html
    for m in reversed(ps):
        txt = _text(m.group(1)).strip()
        if txt and re.fullmatch(r"[\d\s+]+", txt):
            count = sum(int(x) for x in re.findall(r"\d+", txt))
            body = html[:m.start()]
            break
    items = []
    for piece in re.split(r";", _text(body).replace("\n", " ")):
        p = re.sub(r"\s+", " ", piece).strip()
        if not p:
            continue
        # 小寫、括號、星號開頭 = 上一項的延續（同一句話裡的分號、via 說明）
        if items and (p[0].islower() or p[0] in "([*" or p.startswith("then ")):
            items[-1] += "; " + p
        else:
            items.append(p)
    return items, count


def _is_out(item):
    return bool(re.match(r"^(\d+-\d+\s+)?to\s+[A-Z]{3}\b", item, re.I))


def _routes(item):
    """條件句裡（括號說明以外）有「to XXX」= 這一項在描述籤的去向"""
    core = re.sub(r"\([^)]*\)|\[[^\]]*\]", "", item)
    return bool(re.search(r"\bto [A-Z]{3}\b", core))


def _origin(item, holder):
    if re.match(r"^(\d+-\d+\s+)?Own\b", item):
        return holder
    for tok in re.findall(r"\b([A-Z]{3})\b", item):
        a = norm_abbr(tok)
        if a:
            return a
    return holder


def parse_year(html, year):
    """一年的頁面 -> [{holder, origin, round, note}]（依 RealGM 球隊順序）"""
    out = []
    blocks = re.split(r"<h2[^>]*>", html)[1:]
    for b in blocks:
        m = re.match(r"\s*(.*?)\s+(\d{4}) NBA Draft Picks\s*</h2>", b, re.S)
        if not m or int(m.group(2)) != year:
            continue
        holder = TEAM_NAME.get(unescape(m.group(1)).strip())
        if not holder:
            raise ValueError(f"RealGM 球隊名稱對不到：{m.group(1)}")
        for rnd_txt, cell in re.findall(r"<tr[^>]*>\s*<td[^>]*>\s*<p[^>]*>\s*(1st|2nd)\s*</p>\s*</td>\s*<td[^>]*>(.*?)</td>\s*</tr>", b, re.S | re.I):
            rnd = 1 if rnd_txt == "1st" else 2
            items, count = _cell(cell)
            sure, routed = [], []
            for it in items:
                it = it.lstrip("*").strip()
                if _is_out(it):
                    continue
                n = 2 if re.match(r"^two most", it, re.I) else 1
                (routed if _routes(it) else sure).extend([it] * n)
            # 先算單純的項目；條件句裡有「to XXX」的（多半在描述自己的籤怎麼分出去）只用來補足支數
            held = sure + routed if count is None else (sure + routed)[:count] if len(sure) < count else sure[:count]
            for it in held:
                out.append({"holder": holder, "origin": _origin(it, holder), "round": rnd,
                            "note": "" if re.fullmatch(r"Own", it) else it})
    return out


def picks_for_year(html, year, team_ids):
    """-> draft_picks 列（pick_id = 年份*100 + 序號，首輪先編）；team_ids: NBA 縮寫 -> team_id"""
    parsed = parse_year(html, year)
    if not parsed:
        return []
    rows, seq = [], 0
    for rnd in (1, 2):
        for p in (x for x in parsed if x["round"] == rnd):
            seq += 1
            if seq > 99:
                raise ValueError(f"{year} 選秀權超過 99 支，pick_id 會跟下一年重疊")
            rows.append({"pick_id": year * 100 + seq, "year": year, "round": rnd,
                         "original_team_id": team_ids[p["origin"]], "current_team_id": team_ids[p["holder"]],
                         "note": p["note"]})
    return rows
