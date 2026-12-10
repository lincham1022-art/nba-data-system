/*
 * MVP 排行（web/js/datastore.js mvpRace）
 * 執行：node tests/mvp.test.js
 */
const assert = require('assert');
const path = require('path');
const { DataStore, memoryCache } = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));

const A = 1, B = 2;
/*
 * A、B 互打 n 場（A 主場、A 每場贏，所以 A 勝率 1、B 勝率 0）
 * 球員：
 *   10（A）每場 30 分鐘、30 分                        -> 達標
 *   11（A）前 63 場 25 分鐘、接著 3 場 16 分鐘、20 分  -> 63 + 最多 2 = 65 剛好達標
 *   12（A）前 63 場 25 分鐘、接著 1 場 16 分鐘          -> 64，沒達標
 *   20（B）每場 30 分鐘、35 分                          -> 達標
 *   21（B）只打 50 場、40 分                            -> 季末沒達標；有得票 -> appeal
 *   22（B）只打 5 場                                     -> 不到球隊場數一半，不進母體
 */
function makeSheets(n, votes = true) {
  const games = [['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score', 'game_type']];
  const pgs = [['game_id', 'player_id', 'season_id', 'team_id', 'starter', 'minutes', 'pts']];
  const day = (i) => new Date(Date.UTC(2025, 9, 21) + i * 864e5).toISOString().slice(0, 10);
  for (let i = 0; i < n; i++) {
    const gid = 22500001 + i;
    games.push([gid, '2025-26', day(i), A, B, 110, 100, 'Regular']);
    pgs.push([gid, 10, '2025-26', A, true, 30, 30], [gid, 20, '2025-26', B, true, 30, 35]);
    if (i < 63) pgs.push([gid, 11, '2025-26', A, true, 25, 20], [gid, 12, '2025-26', A, true, 25, 20]);
    else if (i < 66) pgs.push([gid, 11, '2025-26', A, false, 16, 20]);
    if (i === 63) pgs.push([gid, 12, '2025-26', A, false, 16, 20]);
    if (i < 50) pgs.push([gid, 21, '2025-26', B, true, 36, 40]);
    if (i < 5) pgs.push([gid, 22, '2025-26', B, false, 10, 2]);
  }
  const adv = [['player_id', 'season_id', 'metric_id', 'as_of_date', 'value']];
  for (const [pid, bpm, ws] of [[10, 8, 10], [11, 2, 5], [12, 1, 4], [20, 6, 3], [21, 9, 6], [22, 20, 0.1]]) {
    adv.push([pid, '2025-26', 4, '2026-01-01', bpm - 1], [pid, '2025-26', 4, '2026-04-12', bpm], [pid, '2025-26', 2, '2026-04-12', ws]);
  }
  return {
    metadata: [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated']],
    teams: [['team_id', 'name', 'abbr', 'city', 'conference', 'division'], [A, 'Aces', 'AAA', 'A', 'East', 'X'], [B, 'Bees', 'BBB', 'B', 'West', 'Y']],
    players: [['player_id', 'first_name', 'last_name', 'position'], ...[10, 11, 12, 20, 21, 22].map((p) => [p, 'P', String(p), 'G'])],
    games, player_game_stats: pgs, player_advanced_stats: adv,
    league_rules: [['season_id', 'rule_code', 'phase', 'threshold', 'description'], ['2025-26', 'AWARD_MIN_GAMES', 'Regular', 65, '']],
    award_votes: votes ? [['vote_id', 'season_id', 'award', 'player_id', 'rank', 'first_place', 'points_won', 'points_max', 'share'],
      [1, '2025-26', 'MVP', 21, 1, 60, 800, 1000, 0.8], [2, '2025-26', 'MVP', 10, 2, 40, 700, 1000, 0.7], [3, '2025-26', 'MVP', 20, 3, 0, 100, 1000, 0.1]]
      : [['vote_id', 'season_id', 'award', 'player_id', 'rank', 'first_place', 'points_won', 'points_max', 'share']],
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
async function loadStore(n = 82, votes = true) {
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache: memoryCache(), fetchImpl: mockFetch(makeSheets(n, votes)) });
  await store.load(['teams', 'players', 'games', 'player_game_stats'], { optional: ['player_advanced_stats', 'league_rules', 'award_votes'] });
  return store;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('資格：20 分鐘場次 + 最多 2 場 15~19 分鐘；季末狀態', async () => {
  const m = (await loadStore()).mvpRace();
  const by = (id) => m.rows.find((r) => r.player_id === id);
  assert.strictEqual(m.done, true); assert.strictEqual(m.need, 65);
  assert.strictEqual(by(10).elig, 82); assert.strictEqual(by(10).status, 'eligible');
  assert.strictEqual(by(11).elig, 65); assert.strictEqual(by(11).status, 'eligible'); // 3 場 16 分鐘只算 2
  assert.strictEqual(by(12).elig, 64); assert.strictEqual(by(12).status, 'ineligible');
  assert.strictEqual(by(21).status, 'appeal'); assert.strictEqual(by(21).vote.rank, 1);   // 沒達標但有得票
  assert.strictEqual(by(12).rank, null);                                                  // 沒資格不給名次
  assert.ok(!m.rows.some((r) => r.player_id === 22));                                     // 不到一半場數，不進母體
});

test('分數 = z(BPM) + z(勝率) + z(場均得分)；BPM 取最新 as_of_date', async () => {
  const m = (await loadStore()).mvpRace();
  const by = (id) => m.rows.find((r) => r.player_id === id);
  assert.strictEqual(by(10).bpm, 8);
  for (const r of m.rows) assert.ok(Math.abs(r.score - (r.parts.bpm + r.parts.win + r.parts.ppg)) < 1e-9);
  const pool = m.rows; // 10、11、12、20、21
  const mean = (k) => pool.reduce((s, r) => s + r[k], 0) / pool.length;
  assert.ok(Math.abs(pool.reduce((s, r) => s + r.parts.bpm, 0)) < 1e-9);     // z 分數平均 0
  assert.ok(Math.abs(mean('win') - 3 / 5) < 1e-9);                           // A 三人勝率 1、B 兩人 0
  assert.deepStrictEqual(m.rows.map((r) => r.player_id).slice(0, 2), [10, 21]); // 10：勝率加分；21：BPM、得分最高
  assert.deepStrictEqual(m.rows.filter((r) => r.rank).map((r) => r.rank), [1, 2, 3, 4]);
});

test('打完的賽季：公式前 5 vs 真實投票', async () => {
  const c = (await loadStore()).mvpRace().check;
  assert.strictEqual(c.winnerHit, false); // 公式第一是 10，實際第一是 21
  assert.deepStrictEqual(c.real, [21, 10, 20]);
  assert.strictEqual(c.top5Hit, 3);
  assert.strictEqual((await loadStore(82, false)).mvpRace().check, null); // 沒投票資料
});

test('進行中：剩下的比賽全打能不能達標（possible / out）', async () => {
  const m = (await loadStore(40, false)).mvpRace();
  const by = (id) => m.rows.find((r) => r.player_id === id);
  assert.strictEqual(m.done, false);
  assert.strictEqual(by(10).left, 42); assert.strictEqual(by(10).status, 'possible'); // 40 + 42 >= 65
  const m2 = (await loadStore(70, false)).mvpRace();
  const b2 = (id) => m2.rows.find((r) => r.player_id === id);
  assert.strictEqual(b2(21).status, 'out');      // 50 場 + 剩 12 = 62 < 65
  assert.strictEqual(b2(10).status, 'eligible'); // 70 場已達標
  assert.strictEqual(b2(21).rank, null);
});

(async () => {
  let ok = 0, bad = 0;
  for (const [name, fn] of tests) {
    try { await fn(); ok++; console.log('  ok  ', name); } catch (e) { bad++; console.log('  FAIL', name, '\n      ', e.message); }
  }
  console.log(`\nmvp：${ok} 通過，${bad} 失敗`);
  process.exit(bad ? 1 : 0);
})();
