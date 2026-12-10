/*
 * 真實資料一致性檢查：前端 deriveSuspensions（情境修改後重新推算禁賽用）
 * 跟 importer 的 transform_extra.py build_suspensions 算出來的 suspensions.csv 是否一模一樣
 * 執行：node tests/suspensions_real.js [importer/out 資料夾]（找不到 CSV 就略過）
 */
const fs = require('fs');
const path = require('path');
const { DataStore, memoryCache } = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));

const OUT = process.argv[2] || path.join(__dirname, '..', 'importer', 'out');
const need = ['games', 'player_game_stats', 'discipline_events', 'suspensions', 'roster_stints'];
if (!need.every((n) => fs.existsSync(path.join(OUT, n + '.csv')))) {
  console.log(`略過：${OUT} 沒有 ${need.join('、')}.csv（先跑 update.bat）`);
  process.exit(0);
}

/** 簡單 CSV（importer 輸出的欄位沒有換行；有逗號的欄位會加引號） */
function readCsv(name) {
  const lines = fs.readFileSync(path.join(OUT, name + '.csv'), 'utf8').split(/\r?\n/).filter(Boolean);
  const split = (line) => {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const [h, ...rows] = lines.map(split);
  return rows.map((r) => {
    const o = {};
    h.forEach((k, i) => {
      const v = r[i] ?? '';
      o[k] = v === 'TRUE' ? true : v === 'FALSE' ? false : v !== '' && !isNaN(v) && !/date|season_id|game_type/.test(k) ? Number(v) : v;
    });
    return o;
  });
}

const all = Object.fromEntries(need.map((n) => [n, readCsv(n)]));
const evSeason = new Map(all.discipline_events.map((e) => [Number(e.event_id), e.season_id]));
const key = (s) => [s.player_id, s.trigger_event_id, s.start_date, s.games_served, s.reason].join('|');
let bad = 0;
for (const season of [...new Set(all.games.map((g) => g.season_id))].sort()) {
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season, cache: memoryCache() });
  for (const n of ['games', 'player_game_stats', 'discipline_events']) store._set(n, all[n].filter((r) => r.season_id === season), 'test');
  store._set('roster_stints', all.roster_stints, 'test');
  const mine = store.deriveSuspensions(store.rows('discipline_events')).map(key).sort();
  const real = all.suspensions.filter((s) => s.trigger_event_id !== '' && evSeason.get(Number(s.trigger_event_id)) === season).map(key).sort();
  const same = JSON.stringify(mine) === JSON.stringify(real);
  if (!same) bad++;
  console.log(`${same ? 'OK  ' : 'FAIL'} ${season}：前端推算 ${mine.length} 筆、importer ${real.length} 筆`);
  if (!same) {
    console.log('  只有前端：', mine.filter((x) => !real.includes(x)));
    console.log('  只有 importer：', real.filter((x) => !mine.includes(x)));
  }
}
console.log(bad ? `\n${bad} 季不一致` : '\n全部一致');
process.exit(bad ? 1 : 0);
