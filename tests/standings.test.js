/*
 * 戰績排名、兩隊對戰、背靠背（web/js/datastore.js standings / headToHead / backToBacks）
 * 執行：node tests/standings.test.js
 */
const assert = require('assert');
const path = require('path');
const { DataStore, memoryCache } = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));

const BOS = 1, NYK = 2, MIA = 3, LAL = 4, GSW = 5;
/*
 * 東區 BOS、NYK（Atlantic）、MIA（Southeast）；西區 LAL、GSW（Pacific）
 * 賽程（日期, 主, 客, 主分, 客分）：BOS 10-21、10-22 背靠背；10-25 那場還沒打（比分空白）
 */
const G = [
  ['2025-10-21', BOS, NYK, 110, 100], // BOS 勝（同組）
  ['2025-10-22', MIA, BOS, 99, 101],  // BOS 客場勝（背靠背第二場；MIA 前一天沒打 -> 對手以逸待勞）
  ['2025-10-22', LAL, GSW, 120, 118],
  ['2025-10-23', NYK, BOS, 105, 95],  // BOS 負
  ['2025-10-23', GSW, LAL, 100, 90],  // LAL 背靠背第二場（10-22、10-23）輸；GSW 前一天也打 -> 不算以逸待勞
  ['2025-10-24', BOS, LAL, 100, 90],  // 跨區
  ['2025-10-25', NYK, MIA, '', ''],   // 還沒打
  ['2026-04-20', BOS, NYK, 120, 100, 'Playoffs'],
];

function makeSheets() {
  const games = [['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score', 'game_type']];
  G.forEach((g, i) => games.push([22500001 + i, '2025-26', g[0], g[1], g[2], g[3], g[4], g[5] || 'Regular']));
  return {
    metadata: [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated']],
    teams: [['team_id', 'name', 'abbr', 'city', 'conference', 'division'],
      [BOS, 'Celtics', 'BOS', 'Boston', 'East', 'Atlantic'], [NYK, 'Knicks', 'NYK', 'New York', 'East', 'Atlantic'],
      [MIA, 'Heat', 'MIA', 'Miami', 'East', 'Southeast'], [LAL, 'Lakers', 'LAL', 'Los Angeles', 'West', 'Pacific'],
      [GSW, 'Warriors', 'GSW', 'Golden State', 'West', 'Pacific']],
    players: [['player_id', 'first_name', 'last_name', 'position'], [10, 'Jay', 'Tatum', 'F'], [11, 'Jay', 'Brown', 'G'], [20, 'Jal', 'Brunson', 'G']],
    games,
    player_game_stats: [['game_id', 'player_id', 'season_id', 'team_id', 'starter', 'minutes', 'pts'],
      [22500001, 10, '2025-26', BOS, true, 36, 30], [22500001, 11, '2025-26', BOS, true, 34, 25], [22500001, 20, '2025-26', NYK, true, 35, 40],
      [22500004, 11, '2025-26', BOS, true, 30, 22], [22500004, 20, '2025-26', NYK, true, 30, 18]],
  };
}

function mockFetch(sheets) {
  return async (url) => {
    const valueRanges = new URL(url).searchParams.getAll('ranges').map((r) => {
      const m = r.match(/^'?(.+?)'?(?:!(\d+):(\d+))?$/);
      return sheets[m[1]] ? { range: r, values: m[2] ? sheets[m[1]].slice(Number(m[2]) - 1, Number(m[3])) : sheets[m[1]] } : null;
    });
    if (valueRanges.some((v) => !v)) return { ok: false, status: 400, text: async () => 'Unable to parse range' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ valueRanges }) };
  };
}

async function loadStore() {
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache: memoryCache(), fetchImpl: mockFetch(makeSheets()) });
  await store.load(['teams', 'players', 'games', 'player_game_stats']);
  return store;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('standings：勝敗、主客場、同區同組、勝差、連勝、近 10 場；沒打的比賽與季後賽不算', async () => {
  const s = (await loadStore()).standings();
  const by = (id) => s.find((r) => r.team.id === id);
  const bos = by(BOS);
  assert.deepStrictEqual([bos.wins, bos.losses], [3, 1]);
  assert.deepStrictEqual(bos.home, [2, 0]); assert.deepStrictEqual(bos.away, [1, 1]);
  assert.deepStrictEqual(bos.conf, [2, 1]); assert.deepStrictEqual(bos.div, [1, 1]);
  assert.strictEqual(bos.streak, 'W1'); assert.deepStrictEqual(bos.last10, [3, 1]);
  assert.strictEqual(bos.pct, 0.75); assert.strictEqual(bos.ppg, (110 + 101 + 95 + 100) / 4);
  assert.strictEqual(bos.diff, (10 + 2 - 10 + 10) / 4);
  assert.strictEqual(by(NYK).wins, 1); assert.strictEqual(by(NYK).losses, 1); // 10-25 沒比分、4-20 季後賽 都不算
  assert.strictEqual(by(LAL).streak, 'L2');
});

test('standings：分區內排名、勝差、seed；日期截止', async () => {
  const store = await loadStore();
  const s = store.standings();
  const east = s.filter((r) => r.conference === 'East');
  assert.deepStrictEqual(east.map((r) => r.team.abbr), ['BOS', 'NYK', 'MIA']);
  assert.deepStrictEqual(east.map((r) => r.gb), [0, 1, 1.5]);     // NYK 1-1：((3-1)+(1-1))/2 = 1；MIA 0-1：((3-0)+(1-1))/2 = 1.5
  assert.deepStrictEqual(east.map((r) => r.seed), ['playoff', 'playoff', 'playoff']);
  const west = s.filter((r) => r.conference === 'West');
  assert.deepStrictEqual(west.map((r) => r.team.abbr), ['GSW', 'LAL']); // GSW 1-1 > LAL 1-2
  const early = store.standings({ date: '2025-10-21' });
  assert.deepStrictEqual(early.find((r) => r.team.id === BOS).wins, 1);
  assert.strictEqual(early.find((r) => r.team.id === GSW).seed, ''); // 還沒打過 -> 沒有 seed
  const po = store.standings({ type: 'Playoffs' });
  assert.strictEqual(po.find((r) => r.team.id === BOS).wins, 1);
});

test('headToHead：交手場次（含季後賽）、各自勝場、場均得分、得分王', async () => {
  const h = (await loadStore()).headToHead(BOS, NYK);
  assert.strictEqual(h.games.length, 3);
  assert.deepStrictEqual([h.aWins, h.bWins], [2, 1]);
  assert.strictEqual(h.aPpg, (110 + 95 + 120) / 3); assert.strictEqual(h.bPpg, (100 + 105 + 100) / 3);
  const g1 = h.games[0];
  assert.strictEqual(g1.aHome, true); assert.strictEqual(g1.topA.player.name, 'Jay Tatum'); assert.strictEqual(g1.topB.pts, 40);
  assert.strictEqual(h.games[1].aHome, false); assert.strictEqual(h.games[1].winner, NYK);
  assert.strictEqual(h.games[2].game_type, 'Playoffs'); assert.strictEqual(h.games[2].topA, null); // 沒有逐人資料
  const rev = (await loadStore()).headToHead(NYK, BOS);
  assert.deepStrictEqual([rev.aWins, rev.bWins], [1, 2]);
});

test('backToBacks：連續兩天、第二場戰績、對手以逸待勞', async () => {
  const b = (await loadStore()).backToBacks();
  const by = (id) => b.find((r) => r.team.id === id);
  // BOS：10-21、10-22 一組；10-22、10-23 第二組；10-23、10-24 第三組
  assert.strictEqual(by(BOS).count, 3);
  assert.deepStrictEqual([by(BOS).secondW, by(BOS).secondL], [2, 1]);
  assert.strictEqual(by(BOS).sets[0].second.date, '2025-10-22');
  assert.strictEqual(by(BOS).sets[0].restedOpp, true);   // MIA 10-21 沒打
  assert.strictEqual(by(BOS).sets[1].restedOpp, true);   // NYK 10-22 沒打
  assert.strictEqual(by(BOS).sets[2].restedOpp, false);  // LAL 10-23 也有打
  assert.strictEqual(by(LAL).count, 2);                  // 10-22/23、10-23/24
  assert.deepStrictEqual([by(LAL).secondW, by(LAL).secondL], [0, 2]);
  assert.strictEqual(by(MIA).count, 0); assert.strictEqual(by(MIA).secondPct, null);
});

(async () => {
  let ok = 0, bad = 0;
  for (const [name, fn] of tests) {
    try { await fn(); ok++; console.log('  ok  ', name); } catch (e) { bad++; console.log('  FAIL', name, '\n      ', e.message); }
  }
  console.log(`\nstandings：${ok} 通過，${bad} 失敗`);
  process.exit(bad ? 1 : 0);
})();
