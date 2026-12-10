/*
 * 每週最佳（web/js/datastore.js weeks / weekBest / weeklyWinners）
 * 執行：node tests/weekly.test.js
 */
const assert = require('assert');
const path = require('path');
const NBA = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));
const { DataStore, memoryCache } = NBA;

const BOS = 1, MIA = 2, LAL = 3, GSW = 4;
/*
 * 2025-10-20 是週一。第 1 週：10-21（二）、10-23（四）、10-26（日）；第 2 週：10-27（一）
 * 球員 10、11 BOS（東）；12 MIA（東）；20 LAL（西）；21 GSW（西）
 */
const G = [
  [1, '2025-10-21', BOS, MIA, 110, 100], [2, '2025-10-21', LAL, GSW, 100, 101],
  [3, '2025-10-23', MIA, BOS, 90, 95], [4, '2025-10-23', GSW, LAL, 99, 120],
  [5, '2025-10-26', BOS, LAL, 100, 102], [6, '2025-10-27', MIA, GSW, 100, 90],
];
// 簡化：只給 pts（Game Score = pts），其他 0
const S = [
  [1, 10, BOS, 30], [1, 11, BOS, 10], [1, 12, MIA, 25],
  [3, 10, BOS, 20], [3, 11, BOS, 10], [3, 12, MIA, 35],
  [5, 10, BOS, 40], [5, 11, BOS, 0, 0], // 11 這場沒上場（minutes 0）-> 不算出賽
  [2, 20, LAL, 22], [4, 20, LAL, 28], [5, 20, LAL, 25],
  [2, 21, GSW, 40], // 21 第 1 週只打 1 場有紀錄 -> 未達 2 場
  [6, 12, MIA, 50], [6, 21, GSW, 10],
];

function makeSheets() {
  return {
    metadata: [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated']],
    teams: [['team_id', 'name', 'abbr', 'city', 'conference', 'division'], [BOS, 'Celtics', 'BOS', 'Boston', 'East', 'Atlantic'],
      [MIA, 'Heat', 'MIA', 'Miami', 'East', 'Southeast'], [LAL, 'Lakers', 'LAL', 'LA', 'West', 'Pacific'], [GSW, 'Warriors', 'GSW', 'GS', 'West', 'Pacific']],
    players: [['player_id', 'first_name', 'last_name', 'position'], [10, 'A', 'Ten', 'F'], [11, 'B', 'Eleven', 'G'], [12, 'C', 'Twelve', 'C'], [20, 'D', 'Twenty', 'F'], [21, 'E', 'TwentyOne', 'G']],
    games: [['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score', 'game_type']]
      .concat(G.map((g) => [22500000 + g[0], '2025-26', g[1], g[2], g[3], g[4], g[5], 'Regular'])),
    player_game_stats: [['game_id', 'player_id', 'season_id', 'team_id', 'starter', 'minutes', 'pts']]
      .concat(S.map((s) => [22500000 + s[0], s[1], '2025-26', s[2], true, s[4] === undefined ? 30 : s[4], s[3]])),
  };
}
function mockFetch(sheets) {
  return async (url) => {
    const valueRanges = new URL(url).searchParams.getAll('ranges').map((r) => {
      const m = r.match(/^'?(.+?)'?(?:!(\d+):(\d+))?$/);
      return sheets[m[1]] ? { range: r, values: sheets[m[1]] } : null;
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

test('mondayOf / addDays：跨月、週日算前一個週一', () => {
  assert.strictEqual(NBA.mondayOf('2025-10-26'), '2025-10-20'); // 週日
  assert.strictEqual(NBA.mondayOf('2025-10-27'), '2025-10-27'); // 週一
  assert.strictEqual(NBA.mondayOf('2025-11-02'), '2025-10-27');
  assert.strictEqual(NBA.addDays('2025-12-29', 6), '2026-01-04');
  assert.strictEqual(NBA.mondayOf('2024-03-10'), '2024-03-04');   // 美國日光節約那天
});

test('weeks：週一到週日分組、新到舊、第幾週', async () => {
  const w = (await loadStore()).weeks();
  assert.deepStrictEqual(w.map((x) => [x.n, x.start, x.end]), [[2, '2025-10-27', '2025-11-02'], [1, '2025-10-20', '2025-10-26']]);
  assert.deepStrictEqual(w[1].dates, ['2025-10-21', '2025-10-23', '2025-10-26']);
});

test('weekBest：至少 2 場、Game Score 平均、東西區、這週戰績、沒上場不算', async () => {
  const b = (await loadStore()).weekBest('2025-10-20');
  assert.deepStrictEqual(b.east.map((r) => r.player_id), [10, 12, 11]); // 10：(30+20+40)/3=30；12：(25+35)/2=30 同分 -> 10 隊伍贏 2 場排前；11：10
  assert.strictEqual(b.east[0].gmsc, 30); assert.deepStrictEqual([b.east[0].wins, b.east[0].losses], [2, 1]);
  assert.strictEqual(b.east[1].gmsc, 30); assert.deepStrictEqual([b.east[1].wins, b.east[1].losses], [0, 2]);
  assert.strictEqual(b.east[2].gp, 2);                         // 10-26 沒上場
  assert.strictEqual(b.east[0].best.pts, 40); assert.strictEqual(b.east[0].best.date, '2025-10-26');
  assert.deepStrictEqual(b.west.map((r) => r.player_id), [20]); // 21 只有 1 場
  assert.strictEqual(b.west[0].gmsc, 25); assert.strictEqual(b.west[0].team.abbr, 'LAL');
  assert.deepStrictEqual((await loadStore()).weekBest('2025-10-20', { minGames: 1 }).west.map((r) => r.player_id), [21, 20]);
});

test('weeklyWinners：每週東西區第一名，沒人達標就是 null', async () => {
  const w = (await loadStore()).weeklyWinners();
  assert.strictEqual(w[1].east.player_id, 10); assert.strictEqual(w[1].west.player_id, 20);
  assert.strictEqual(w[0].east, null); assert.strictEqual(w[0].west, null); // 第 2 週每人只打 1 場
});

(async () => {
  let ok = 0, bad = 0;
  for (const [name, fn] of tests) {
    try { await fn(); ok++; console.log('  ok  ', name); } catch (e) { bad++; console.log('  FAIL', name, '\n      ', e.message); }
  }
  console.log(`\nweekly：${ok} 通過，${bad} 失敗`);
  process.exit(bad ? 1 : 0);
})();
