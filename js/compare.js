/*
 * 球員比較：雷達圖的百分位、比較表的欄位
 * 每個人用「自己那一季」的合格球員當母體算百分位 -> 不同賽季也能放在同一張圖
 * 合格：出賽 >= 該季最多出賽數的一半（至少 5 場），且場均上場 >= 15 分鐘
 */
(function (root) {
  const NBA = root.NBA || (root.NBA = {});
  const BPM_ID = 4;

  /** 雷達的五個軸：key、標題、取值 */
  const AXES = [
    { key: 'pts', label: '得分', get: (r) => r.per.pts },
    { key: 'reb', label: '籃板', get: (r) => r.per.reb },
    { key: 'ast', label: '助攻', get: (r) => r.per.ast },
    { key: 'ts', label: '真實命中率', get: (r) => r.ts_pct },
    { key: 'bpm', label: 'BPM', get: (r) => r.bpm },
  ];

  /** 比較表的列；better = 'high' 或 'low'（失誤、犯規越少越好） */
  const ROWS = [
    ['gp', '出賽', (r) => r.gp, 0, 'high'],
    ['min', '上場分鐘', (r) => r.per.minutes, 1, 'high'],
    ['pts', '得分', (r) => r.per.pts, 1, 'high'],
    ['reb', '籃板', (r) => r.per.reb, 1, 'high'],
    ['ast', '助攻', (r) => r.per.ast, 1, 'high'],
    ['stl', '抄截', (r) => r.per.stl, 1, 'high'],
    ['blk', '阻攻', (r) => r.per.blk, 1, 'high'],
    ['tov', '失誤', (r) => r.per.tov, 1, 'low'],
    ['fg3m', '三分命中', (r) => r.per.fg3m, 1, 'high'],
    ['fg_pct', '投籃命中率', (r) => r.fg_pct, 'pct', 'high'],
    ['fg3_pct', '三分命中率', (r) => r.fg3_pct, 'pct', 'high'],
    ['ft_pct', '罰球命中率', (r) => r.ft_pct, 'pct', 'high'],
    ['ts_pct', '真實命中率 TS%', (r) => r.ts_pct, 'pct', 'high'],
    ['gmsc', 'Game Score', (r) => r.gmsc, 1, 'high'],
    ['per_m', 'PER', (r) => r.adv.PER, 1, 'high'],
    ['ws', 'WS', (r) => r.adv.WS, 1, 'high'],
    ['bpm', 'BPM', (r) => r.adv.BPM, 1, 'high'],
    ['vorp', 'VORP', (r) => r.adv.VORP, 1, 'high'],
  ];

  const nil = (v) => v === null || v === undefined || Number.isNaN(v);

  /** 球員某季的資料（例行賽）：賽季平均 + 進階數據；沒出賽回 null */
  function profile(store, pid, gameType = 'Regular') {
    const s = store.playerSeason(pid, gameType);
    if (!s.gp) return null;
    const adv = {};
    for (const m of store.playerAdvanced(pid)) adv[m.name] = m.value;
    return Object.assign(s, { player_id: Number(pid), player: store.player(pid), adv, bpm: nil(adv.BPM) ? null : adv.BPM, season: store.season });
  }

  /** 該季合格球員（memo 在 store 上，換賽季的 store 各自算） */
  function pool(store, gameType = 'Regular') {
    return store._memo(`cmp-pool:${gameType}`, () => {
      const all = store.allPlayerSeasons(gameType);
      const maxGp = all.reduce((m, r) => Math.max(m, r.gp), 0);
      const minGp = Math.max(5, Math.round(maxGp / 2));
      const rows = all.filter((r) => r.gp >= minGp && (r.per.minutes || 0) >= 15).map((r) => {
        const adv = {};
        for (const m of store.playerAdvanced(r.player_id)) adv[m.name] = m.value;
        return Object.assign({}, r, { adv, bpm: nil(adv.BPM) ? null : adv.BPM });
      });
      const sorted = {};
      for (const a of AXES) sorted[a.key] = rows.map(a.get).filter((v) => !nil(v)).sort((x, y) => x - y);
      return { rows, minGp, sorted };
    });
  }

  /** 百分位：母體中 <= v 的比例（同分取中間），0~100；母體空或 v 空 -> null */
  function percentile(sorted, v) {
    if (nil(v) || !sorted.length) return null;
    let lo = 0, hi = 0;
    for (const x of sorted) { if (x < v) lo++; if (x <= v) hi++; }
    return Math.round(((lo + hi) / 2 / sorted.length) * 1000) / 10;
  }

  /** 雷達用：每軸 { key, label, value, pct } */
  function radar(store, prof) {
    const P = pool(store);
    return AXES.map((a) => { const v = a.get(prof); return { key: a.key, label: a.label, value: nil(v) ? null : v, pct: percentile(P.sorted[a.key], v) }; });
  }

  /** 每列最好的是哪幾欄（index 陣列）；全部空值回 [] */
  function best(values, better) {
    const ok = values.map((v, i) => [v, i]).filter(([v]) => !nil(v));
    if (ok.length < 2) return [];
    const t = better === 'low' ? Math.min(...ok.map(([v]) => v)) : Math.max(...ok.map(([v]) => v));
    return ok.filter(([v]) => v === t).map(([, i]) => i);
  }

  /** 網址參數 p=pid:season,pid:season -> [{ pid, season }]，最多 4 個 */
  function parseSlots(s, seasons, fallbackSeason) {
    return String(s || '').split(',').filter(Boolean).slice(0, 4).map((x) => {
      const [pid, season] = x.split(':');
      return { pid: Number(pid) || null, season: seasons.includes(season) ? season : fallbackSeason };
    });
  }
  const formatSlots = (slots) => slots.map((x) => `${x.pid || ''}:${x.season}`).join(',');

  NBA.compare = { AXES, ROWS, profile, pool, percentile, radar, best, parseSlots, formatSlots, BPM_ID };
  if (typeof module !== 'undefined') module.exports = NBA.compare;
})(typeof window !== 'undefined' ? window : globalThis);
