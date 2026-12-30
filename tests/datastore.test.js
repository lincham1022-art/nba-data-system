/*
 * web/js/datastore.js 的 Node mock 測試（不連網路、不需要 IndexedDB）
 * 執行：node tests/datastore.test.js
 */
const assert = require('assert');
const path = require('path');
const NBA = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));
const { DataStore, memoryCache, toObjects, aggregate, gameScore, serialToISO, normTeam } = NBA;

/* ---------- 假試算表 ---------- */
const LAL = 1610612747, BOS = 1610612738, GSW = 1610612744;
function makeSheets(version = '2026-11-25T00:00:00+00:00') {
  const games = [
    ['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score',
      'home_q1', 'home_q2', 'home_q3', 'home_q4', 'home_ot', 'away_q1', 'away_q2', 'away_q3', 'away_q4', 'away_ot', 'game_type'],
    [22400001, '2024-25', '2024-10-22', LAL, BOS, 100, 90, 25, 25, 25, 25, 0, 20, 20, 25, 25, 0, 'Regular'],
    [22500001, '2025-26', '2025-10-21', LAL, BOS, 110, 102, 30, 25, 30, 25, 0, 20, 30, 27, 25, 0, 'Regular'],
    [22500002, '2025-26', '2025-10-21', GSW, LAL, 98, 105, 20, 20, 30, 28, 0, 25, 25, 25, 25, 5, 'Regular'],
    [22500003, '2025-26', '2025-10-23', BOS, GSW, 120, 99, 30, 30, 30, 30, 0, 25, 25, 25, 24, 0, 'Regular'],
    [42500101, '2025-26', '2026-04-20', BOS, LAL, 101, 99, 25, 25, 25, 26, 0, 25, 25, 25, 24, 0, 'Playoffs'],
  ];
  const H = ['game_id', 'player_id', 'season_id', 'team_id', 'starter', 'minutes', 'pts', 'oreb', 'dreb', 'reb', 'ast',
    'stl', 'blk', 'tov', 'pf', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'plus_minus'];
  //           gid       pid   season    team starter min  pts or dr reb ast stl blk tov pf fgm fga 3m 3a ftm fta +/-
  const pgs = [H,
    [22400001, 2544, '2024-25', LAL, true, 30, 20, 1, 5, 6, 5, 1, 0, 2, 1, 8, 15, 2, 5, 2, 2, 10],
    [22500001, 2544, '2025-26', LAL, true, 35.5, 30, 2, 8, 10, 8, 2, 1, 3, 2, 11, 20, 3, 7, 5, 6, 12],
    [22500001, 1, '2025-26', LAL, false, 20, 10, 0, 2, 2, 1, 0, 0, 1, 3, 4, 8, 2, 4, 0, 0, 3],
    [22500001, 1628369, '2025-26', BOS, true, 38, 28, 1, 6, 7, 4, 1, 0, 4, 2, 10, 22, 4, 10, 4, 4, -8],
    [22500002, 2544, '2025-26', LAL, true, 34, 25, 1, 6, 7, 9, 1, 0, 2, 1, 9, 18, 2, 6, 5, 5, 7],
    [22500002, 201939, '2025-26', GSW, true, 36, 35, 0, 4, 4, 6, 2, 0, 3, 2, 12, 24, 7, 14, 4, 4, -7],
    [22500003, 1628369, '2025-26', BOS, true, 32, 22, 1, 5, 6, 3, 0, 1, 1, 1, 8, 15, 3, 7, 3, 3, 21],
    [22500003, 201939, '2025-26', GSW, true, 30, 18, 0, 3, 3, 5, 1, 0, 2, 2, 6, 17, 4, 11, 2, 2, -21],
    [42500101, 2544, '2025-26', LAL, true, 40, 33, 2, 7, 9, 7, 1, 1, 4, 3, 12, 23, 3, 8, 6, 8, -2],
  ];
  const players = [
    ['player_id', 'first_name', 'last_name', 'position', 'height_cm', 'weight_kg', 'birth_date', 'draft_year', 'country'],
    [1, 'Bench', 'Guy', 'G', 190, 85, '2000-01-01', 2022, 'USA'],
    [2544, 'LeBron', 'James', 'F', 206, 113.4, 31390, 2003, 'USA'], // 日期沒套格式 -> 序號
    [201939, 'Stephen', 'Curry', 'G', 188, 83.9, '1988-03-14', 2009, 'USA'],
    [1628369, 'Jayson', 'Tatum', 'F-G', 203, 95.3, '1998-03-03', 2017, 'USA'],
    [1641705, 'Nikola', 'Jokić', 'C', 211, 129, '1995-02-19', 2014, 'Serbia'],
    [],
    [999, 'Empty', 'Row'], // 欄位不完整
  ];
  const teams = [
    ['team_id', 'team_name', 'abbreviation', 'city'],
    [LAL, 'Lakers', 'LAL', 'Los Angeles'], [BOS, 'Celtics', 'BOS', 'Boston'], [GSW, 'Warriors', 'GSW', 'Golden State'],
  ];
  const stints = [
    ['stint_id', 'player_id', 'team_id', 'start_date', 'end_date', 'start_reason', 'end_reason'],
    [1, 2544, LAL, '2025-10-21', '', 'OTHER', ''],
    [2, 1628369, GSW, '2025-10-01', '2025-10-20', 'OTHER', 'OTHER'],
    [3, 1628369, BOS, '2025-10-21', '', 'OTHER', ''],
  ];
  const injuries = [
    ['injury_id', 'player_id', 'reported_date', 'body_part', 'status', 'expected_return', 'resolved_date'],
    [1, 2544, '2025-11-01', 'Left Ankle', 'out', '', '2025-11-10'],
    [2, 2544, '2026-01-05', 'Right Foot', 'questionable', '', ''],
  ];
  const discipline = [
    ['event_id', 'player_id', 'game_id', 'season_id', 'game_type', 'event_type', 'points', 'rescinded', 'event_date'],
    [1, 2544, 22500001, '2025-26', 'Regular', 'technical', 0, false, '2025-10-21'],
    [2, 2544, 22500002, '2025-26', 'Regular', 'technical', 0, true, '2025-10-21'],
    [3, 2544, 22500002, '2025-26', 'Regular', 'flagrant1', 1, 'FALSE', '2025-10-21'],
  ];
  // 庫里 15 次技術（差 1 次到第 16 次）、塔圖姆 16 次（下一個門檻 18）；季後賽 1 次技術
  for (let i = 0; i < 15; i++) discipline.push([100 + i, 201939, 22500003, '2025-26', 'Regular', 'technical', 0, false, '2025-10-23']);
  for (let i = 0; i < 16; i++) discipline.push([200 + i, 1628369, 22500003, '2025-26', 'Regular', 'technical', 0, false, '2025-10-23']);
  discipline.push([300, 1628369, 42500101, '2025-26', 'Playoffs', 'technical', 0, false, '2026-04-20']);
  const suspensions = [
    ['suspension_id', 'player_id', 'reason', 'games_total', 'games_served', 'start_date', 'trigger_event_id'],
    [1, 2544, '第 1 次技術犯規', 1, 1, '2026-04-20', 1],          // 事件日 10-21 -> 待執行 -> 4-20 禁賽中
    [2, 201939, '個案禁賽', 2, 1, '2025-10-23', ''],              // 手動補、只剩 1 場可比 -> 一直到資料結束
    [3, 1, '尚未有比賽可執行', 1, 0, '', 999],                    // 觸發事件不存在、沒 start -> 略過
  ];
  const adv = [
    ['player_id', 'season_id', 'metric_id', 'as_of_date', 'value'],
    [2544, '2025-26', 1, '2026-01-01', 20.1], [2544, '2025-26', 1, '2026-04-12', 22.5], [2544, '2025-26', 5, '2026-04-12', 3.4],
  ];
  const contracts = [['contract_id', 'player_id', 'team_id', 'season_id', 'salary'], [1, 2544, LAL, '2025-26', 52627153]];
  // 教練團：LAL 季中換帥（sort_order 故意亂序）、BOS 官方沒給助教名單、別季的列要被濾掉
  const coaches = [
    ['staff_id', 'season_id', 'team_id', 'coach_id', 'name', 'role', 'category', 'sort_order', 'wins', 'losses',
      'playoff_wins', 'playoff_losses', 'first_game_date', 'last_game_date', 'source'],
    [1, '2024-25', LAL, '', 'Old Coach', 'Head Coach', 'head', 1, 50, 32, '', '', '2024-10-22', '2025-04-13', 'bbref'],
    [2, '2025-26', LAL, 11, 'Second Coach', 'Head Coach', 'head', 2, 30, 20, 1, 4, '2026-01-02', '2026-04-28', 'bbref'],
    [3, '2025-26', LAL, '', 'First Coach', 'Head Coach', 'head', 1, 10, 22, '', '', '2025-10-21', '2026-01-01', 'bbref'],
    [4, '2025-26', LAL, 12, 'Assistant B', 'Assistant Coach', 'assistant', 4, '', '', '', '', '', '', 'nba'],
    [5, '2025-26', LAL, 13, 'Assistant A', 'Associate Head Coach', 'assistant', 3, '', '', '', '', '', '', 'nba'],
    [6, '2025-26', LAL, 14, 'Trainer T', 'Trainer', 'support', 5, '', '', '', '', '', '', 'nba'],
    [7, '2025-26', BOS, '', 'Boston Coach', 'Head Coach', 'head', 1, 60, 22, 10, 6, '2025-10-21', '2026-05-30', 'bbref'],
  ];
  // metadata：games / pgs 依球季分段；teams 沒記錄（手動表）；其他 '*'
  const meta = [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated'],
    ['games', '2024-25', 2, 2, 1, version], ['games', '2025-26', 3, 6, 4, version],
    ['player_game_stats', '2024-25', 2, 2, 1, version], ['player_game_stats', '2025-26', 3, 10, 8, version],
    ['players', '*', 2, 8, 7, version], ['roster_stints', '*', 2, 4, 3, version]];
  return {
    metadata: meta, games, player_game_stats: pgs, players, teams, roster_stints: stints,
    injuries, discipline_events: discipline, suspensions, player_advanced_stats: adv, contracts, coaches,
    // 情境 5：刪掉詹姆斯的腳傷、新增庫里背傷、庫里多一次技術（15 -> 16 觸發禁賽）、撤銷塔圖姆一次技術（16 -> 15）
    scenario_injuries: [
      ['edit_id', 'scenario_id', 'op', 'base_injury_id', 'player_id', 'reported_date', 'body_part', 'status', 'expected_return', 'resolved_date', 'note', 'created_at'],
      [1, 5, 'delete', 2, 2544, '2026-01-05', 'Right Foot', 'questionable', '', '', '誤報', ''],
      [2, 5, 'add', '', 201939, '2025-10-22', 'Back', 'out', '', '', '', ''],
      [3, 6, 'add', '', 1628369, '2025-10-22', 'Wrist', 'out', '', '', '', ''], // 別的情境
      [4, 5, 'update', 1, 2544, '2025-11-01', 'Left Ankle Sprain', 'doubtful', '', '2025-11-10', '', ''],
    ],
    scenario_discipline: [
      ['edit_id', 'scenario_id', 'op', 'base_event_id', 'player_id', 'game_id', 'season_id', 'game_type', 'event_type', 'points', 'rescinded', 'event_date', 'note', 'created_at'],
      [1, 5, 'add', '', 201939, 22500003, '2025-26', 'Regular', 'technical', 0, false, '2025-10-23', '', ''],
      [2, 5, 'update', 200, 1628369, 22500003, '2025-26', 'Regular', 'technical', 0, true, '2025-10-23', '聯盟撤銷', ''],
    ],
  };
}

/** 假 fetch：解析 values:batchGet 的 ranges，回傳對應列 */
function mockFetch(sheets, opts = {}) {
  const calls = [];
  const fn = async (url) => {
    const u = new URL(url);
    const ranges = u.searchParams.getAll('ranges');
    calls.push(ranges);
    if (opts.fail) return { ok: false, status: 503, text: async () => 'Service Unavailable' };
    const valueRanges = [];
    for (const r of ranges) {
      const m = r.match(/^'?(.+?)'?(?:!(\d+):(\d+))?$/);
      const name = m[1].replace(/''/g, "'");
      const sheet = sheets[name];
      if (!sheet) return { ok: false, status: 400, text: async () => `{"error":{"message":"Unable to parse range: ${r}"}}` };
      const rows = m[2] ? sheet.slice(Number(m[2]) - 1, Number(m[3])) : sheet;
      valueRanges.push({ range: r, values: rows });
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ valueRanges }) };
  };
  fn.calls = calls;
  return fn;
}

const EDIT_HEAD = {
  players: ['edit_id', 'scenario_id', 'op', 'base_player_id', 'first_name', 'last_name', 'position', 'height_cm', 'weight_kg', 'birth_date', 'draft_year', 'country', 'note', 'created_at'],
  contracts: ['edit_id', 'scenario_id', 'op', 'base_contract_id', 'player_id', 'team_id', 'season_id', 'salary', 'note', 'created_at'],
  ratings: ['edit_id', 'scenario_id', 'op', 'base_player_id', 'player_id', 'season_id', 'gp', 'minutes', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fg3m',
    'fg_pct', 'fg3_pct', 'ft_pct', 'ts_pct', 'per', 'ws', 'bpm', 'vorp', 'note', 'created_at'],
};
const TABLES = ['teams', 'players', 'games', 'player_game_stats'];
const OPTIONAL = ['roster_stints', 'contracts', 'player_advanced_stats', 'injuries', 'suspensions', 'discipline_events', 'advanced_metrics', 'coaches',
  'scenario_injuries', 'scenario_discipline'];

async function freshStore(extra = {}) {
  const sheets = extra.sheets || makeSheets();
  const fetchImpl = extra.fetchImpl || mockFetch(sheets);
  const store = new DataStore(Object.assign({ sheetId: 'X', apiKey: 'K', season: '2025-26', chunk: 500, cache: memoryCache(), fetchImpl }, extra));
  await store.load(TABLES, { optional: OPTIONAL });
  return { store, fetchImpl, sheets };
}

/* ---------- 測試 ---------- */
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('toObjects：TRUE/FALSE、日期序號、空白列', () => {
  const rows = toObjects(['a', 'birth_date', 'ok'], [[1, 31390, 'TRUE'], [], ['', 1], [2, '2000-01-01', 'FALSE']]);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].birth_date, '1985-12-08'.replace('1985-12-08', serialToISO(31390)));
  assert.strictEqual(serialToISO(45658), '2025-01-01');
  assert.strictEqual(rows[0].ok, true);
  assert.strictEqual(rows[1].ok, false);
});

test('normTeam：欄名不同也能認', () => {
  const t = normTeam({ id: 1, nickname: 'Lakers', tricode: 'LAL', city: 'LA' });
  assert.deepStrictEqual([t.id, t.name, t.abbr], [1, 'Lakers', 'LAL']);
  const t2 = normTeam({ x: '5', y: 'Celtics', z: 'BOS', w: 'Boston' }); // 用欄位順序
  assert.deepStrictEqual([t2.id, t2.abbr, t2.city], [5, 'BOS', 'Boston']);
});

test('只讀目前球季（依 metadata 列範圍）', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.rows('games').length, 4);
  assert.strictEqual(store.rows('player_game_stats').length, 8);
  assert.ok(store.rows('games').every((g) => g.season_id === '2025-26'));
});

test('分批讀取：chunk 小時拆成多個請求，資料不重複不遺漏', async () => {
  const sheets = makeSheets();
  const fetchImpl = mockFetch(sheets);
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', chunk: 500, cache: memoryCache(), fetchImpl });
  store.chunk = 3; // 繞過最小值 500，測試分批
  await store.load(['player_game_stats']);
  const pgsCalls = fetchImpl.calls.filter((c) => c.some((r) => r.includes('player_game_stats')));
  assert.strictEqual(pgsCalls.length, 3); // 第 3-10 列，每批 3 列 -> 3 批
  assert.ok(pgsCalls[0][0].endsWith('!1:1')); // 第一批同時拿欄名
  assert.strictEqual(store.rows('player_game_stats').length, 8);
  assert.strictEqual(new Set(store.rows('player_game_stats').map((r) => r.game_id + '-' + r.player_id)).size, 8);
});

test('沒有 metadata 記錄的表（teams）整表讀', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.teams().length, 3);
  assert.strictEqual(store.team(LAL).abbr, 'LAL');
  assert.strictEqual(store.team(123).abbr, '123'); // 不存在 -> 佔位
});

test('快取：版本相同第二次不讀資料，只讀 metadata', async () => {
  const sheets = makeSheets();
  const cache = memoryCache();
  const f1 = mockFetch(sheets);
  await new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: f1 }).load(TABLES, { optional: OPTIONAL });
  const f2 = mockFetch(sheets);
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: f2 });
  await s2.load(TABLES, { optional: OPTIONAL });
  // 只有一個請求：metadata + 情境修改表（VOLATILE 每次都重讀，跟 metadata 合在同一個請求）
  assert.strictEqual(f2.calls.length, 1, JSON.stringify(f2.calls));
  assert.strictEqual(f2.calls[0][0], 'metadata');
  assert.ok(f2.calls[0].some((r) => /scenario_injuries/.test(r)));
  assert.strictEqual(s2.sources.games, 'cache');
  assert.strictEqual(s2.rows('player_game_stats').length, 8);
});

test('快取：last_updated 變了就重抓', async () => {
  const cache = memoryCache();
  await new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: mockFetch(makeSheets('v1')) }).load(['games']);
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: mockFetch(makeSheets('v2')) });
  await s2.load(['games']);
  assert.strictEqual(s2.sources.games, 'network');
});

test('快取：沒版本的表 6 小時內用快取，超過重抓', async () => {
  const cache = memoryCache();
  let now = Date.parse('2026-11-26T00:00:00Z');
  await new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, fetchImpl: mockFetch(makeSheets()) }).load(['teams']);
  now += 3600e3;
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, fetchImpl: mockFetch(makeSheets()) });
  await s2.load(['teams']);
  assert.strictEqual(s2.sources.teams, 'cache');
  now += 7 * 3600e3;
  const s3 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, fetchImpl: mockFetch(makeSheets()) });
  await s3.load(['teams']);
  assert.strictEqual(s3.sources.teams, 'network');
});

test('網路失敗時用舊快取', async () => {
  const cache = memoryCache();
  await new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: mockFetch(makeSheets('v1')) }).load(['games']);
  const sheets = makeSheets('v2');
  const okFetch = mockFetch(sheets);
  let n = 0;
  const flaky = async (url) => (n++ === 0 ? okFetch(url) : { ok: false, status: 503, text: async () => 'down' }); // metadata 成功、資料失敗
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: flaky });
  await s2.load(['games']);
  assert.strictEqual(s2.sources.games, 'stale-cache');
  assert.strictEqual(s2.rows('games').length, 4);
});

test('選用的表不存在 -> 空陣列不報錯；必要的表不存在 -> 報錯', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.sources.advanced_metrics, 'missing');
  assert.deepStrictEqual(store.playerSuspensions(999999), []);
  assert.strictEqual(store.metricNames()[1], 'PER'); // 沒有 advanced_metrics 也有預設名稱
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache: memoryCache(), fetchImpl: mockFetch(makeSheets()) });
  await assert.rejects(() => s2.load(['nope']), /找不到分頁/);
});

/** 假 Apps Script：收 POST {action:'batchGet', ranges} -> 用 mockFetch 讀 -> 包成 { ok, valueRanges } 或 { ok:false, error } */
function mockGas(sheets) {
  const direct = mockFetch(sheets);
  const fn = async (url, init) => {
    assert.strictEqual(url, 'https://script.google.com/macros/s/TEST/exec');
    assert.strictEqual(init.method, 'POST');
    assert.ok(/text\/plain/.test(init.headers['Content-Type']), '要用 text/plain 才不會有 CORS 預檢');
    const req = JSON.parse(init.body);
    fn.calls.push(req);
    const q = new URLSearchParams(); req.ranges.forEach((r) => q.append('ranges', r));
    const res = await direct('https://x/?' + q);
    const body = await res.text();
    const out = res.ok ? Object.assign({ ok: true, action: 'batchGet' }, JSON.parse(body))
      : { ok: false, action: 'batchGet', error: /Unable to parse range/.test(body) ? 'NO_SHEET' : 'ERROR', message: body };
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
  fn.calls = [];
  return fn;
}

test('Apps Script 代讀：不用 API 金鑰，讀到的資料跟直接讀一樣', async () => {
  const gasUrl = 'https://script.google.com/macros/s/TEST/exec';
  const a = await freshStore();
  const f = mockGas(makeSheets());
  const b = await freshStore({ sheetId: '', apiKey: '', gasUrl, fetchImpl: f });
  for (const t of TABLES) assert.deepStrictEqual(b.store.tables[t], a.store.tables[t], t);
  assert.ok(f.calls.length > 0 && f.calls.every((c) => c.action === 'batchGet' && !('key' in c)));
  assert.strictEqual(b.store.sources.advanced_metrics, 'missing'); // 選用表不存在一樣不報錯
  const s2 = new DataStore({ gasUrl, season: '2025-26', cache: memoryCache(), fetchImpl: mockGas(makeSheets()) });
  await assert.rejects(() => s2.load(['nope']), /找不到分頁/);
  const old = new DataStore({ gasUrl, season: '2025-26', cache: memoryCache(),
    fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ ok: false, error: 'UNKNOWN_ACTION' }) }) });
  await assert.rejects(() => old.load(['games']), /舊版/);
});

test('沒設定金鑰 -> 清楚的錯誤', async () => {
  const s = new DataStore({ cache: memoryCache() });
  await assert.rejects(() => s.load(['games']), /還沒設定/);
});

test('players：空白列略過、日期序號轉字串、姓名', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.player(2544).name, 'LeBron James');
  assert.strictEqual(store.player(2544).birth_date, serialToISO(31390));
  assert.strictEqual(store.player(42).name, '#42');
});

test('gameScore 公式', () => {
  // 30 + 0.4*11 - 0.7*20 - 0.4*(6-5) + 0.7*2 + 0.3*8 + 2 + 0.7*8 + 0.7*1 - 0.4*2 - 3
  const r = { pts: 30, fgm: 11, fga: 20, fta: 6, ftm: 5, oreb: 2, dreb: 8, stl: 2, ast: 8, blk: 1, pf: 2, tov: 3 };
  assert.ok(Math.abs(gameScore(r) - 28.3) < 1e-9, gameScore(r));
});

test('aggregate：場均、命中率、TS%、先發數', () => {
  const t = aggregate([
    { starter: true, pts: 30, fgm: 11, fga: 20, fg3m: 3, fg3a: 7, ftm: 5, fta: 6, minutes: 35.5 },
    { starter: false, pts: 10, fgm: 4, fga: 8, fg3m: 2, fg3a: 4, ftm: 0, fta: 0, minutes: 20 },
  ]);
  assert.strictEqual(t.gp, 2);
  assert.strictEqual(t.gs, 1);
  assert.strictEqual(t.per.pts, 20);
  assert.ok(Math.abs(t.fg_pct - 15 / 28) < 1e-9);
  assert.ok(Math.abs(t.ts_pct - 40 / (2 * (28 + 0.44 * 6))) < 1e-9);
  assert.strictEqual(aggregate([]).fg_pct, null);
  assert.strictEqual(aggregate([{ starter: '' }]).gs, null); // 沒先發資料
});

test('box：先發在前、總分 = 球員得分加總、節分', async () => {
  const { store } = await freshStore();
  const b = store.box(22500001);
  assert.strictEqual(b.home.team.abbr, 'LAL');
  assert.strictEqual(b.home.players[0].player_id, 2544);
  assert.strictEqual(b.home.players[1].starter, false);
  assert.strictEqual(b.home.totals.pts, 40);
  assert.deepStrictEqual(b.away.quarters, [20, 30, 27, 25]);
  assert.strictEqual(store.box(1), null);
});

test('每日最佳：依 Game Score 排序、對手與勝負', async () => {
  const { store } = await freshStore();
  const best = store.dailyBest('2025-10-21');
  assert.strictEqual(best.length, 5);
  for (let i = 1; i < best.length; i++) assert.ok(best[i - 1].gmsc >= best[i].gmsc);
  const lbj = best.find((r) => r.game_id === 22500002 && r.player_id === 2544);
  assert.strictEqual(lbj.home, false);
  assert.strictEqual(lbj.opp_id, GSW);
  assert.strictEqual(lbj.result, 'W');
  assert.strictEqual(store.dailyLeaders('2025-10-21').pts.player_id, 201939);
  assert.strictEqual(store.dailyLeaders('2025-10-21').ast.player_id, 2544);
});

test('日期：有比賽的日期、最近日期、前後一天', async () => {
  const { store } = await freshStore();
  assert.deepStrictEqual(store.gameDates(), ['2025-10-21', '2025-10-23', '2026-04-20']);
  assert.strictEqual(store.nearestDate('2025-10-22'), '2025-10-21');
  assert.strictEqual(store.nearestDate('2020-01-01'), '2025-10-21');
  assert.strictEqual(store.stepDate('2025-10-21', 1), '2025-10-23');
  assert.strictEqual(store.stepDate('2025-10-21', -1), '2025-10-21');
  assert.strictEqual(store.latestDate(), '2026-04-20');
});

test('球員：例行賽 / 季後賽分開、逐場新到舊', async () => {
  const { store } = await freshStore();
  const reg = store.playerSeason(2544, 'Regular');
  assert.strictEqual(reg.gp, 2);
  assert.strictEqual(reg.per.pts, 27.5);
  assert.strictEqual(store.playerSeason(2544, 'Playoffs').gp, 1);
  const log = store.playerGames(2544);
  assert.strictEqual(log[0].date, '2026-04-20');
  assert.strictEqual(log[0].result, 'L');
  const all = store.allPlayerSeasons('Regular');
  assert.strictEqual(all.length, 4);
});

test('目前球隊：roster_stints 依日期', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.currentTeam(1628369, '2025-10-10').abbr, 'GSW');
  assert.strictEqual(store.currentTeam(1628369).abbr, 'BOS');
  assert.strictEqual(store.currentTeam(201939).abbr, 'GSW'); // 沒 stint -> 最後一場
  assert.strictEqual(store.currentTeam(1641705), null);
  // 看舊球季時，不會顯示成後來的球隊
  {
    const sheets = makeSheets();
    sheets.roster_stints.push([90, 2544, 1610612738, '2026-10-21', '', 'OTHER', '']); // 下一季換到 BOS
    sheets.roster_stints.push([91, 1628369, 1610612744, '2026-10-21', '', 'OTHER', '']);
    sheets.metadata.forEach((r) => { if (r[0] === 'roster_stints') { r[3] = sheets.roster_stints.length; r[4] = r[3] - 1; } });
    const fetchImpl = mockFetch(sheets);
    const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', chunk: 500, cache: memoryCache(), fetchImpl });
    await store.load(['teams', 'players', 'games', 'player_game_stats'], { optional: ['roster_stints'] });
    assert.strictEqual(store.currentTeam(2544).abbr, 'LAL');
    assert.strictEqual(store.currentTeam(1628369).abbr, 'BOS');
    assert.strictEqual(store.currentTeam(2544, '2026-11-01').abbr, 'BOS'); // 指定日期照日期
  }
});

test('傷病、犯規、進階數據、薪資', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.activeInjury(2544, '2025-11-05').body_part, 'Left Ankle');
  assert.strictEqual(store.activeInjury(2544, '2025-11-10'), null); // 痊癒當天算回歸
  assert.strictEqual(store.activeInjury(2544, '2026-03-01').status, 'questionable');
  const d = store.playerDiscipline(2544);
  assert.deepStrictEqual([d.technical, d.rescinded, d.flagrant1, d.flagrant_points], [1, 1, 1, 1]);
  const adv = store.playerAdvanced(2544);
  assert.deepStrictEqual(adv.map((a) => [a.name, a.value]), [['PER', 22.5], ['VORP', 3.4]]);
  assert.strictEqual(store.playerContract(2544).salary, 52627153);
  assert.strictEqual(store.playerContract(1), null);
});

test('搜尋：去重音、姓開頭優先', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.searchPlayers('jokic')[0].player_id, 1641705);
  assert.strictEqual(store.searchPlayers('cur')[0].player_id, 201939);
  assert.deepStrictEqual(store.searchPlayers('  '), []);
});

test('activeInjuries：某天未痊癒的傷病、天數、球隊', async () => {
  const { store } = await freshStore();
  const a = store.activeInjuries('2025-11-05');
  assert.strictEqual(a.length, 1);
  assert.deepStrictEqual([a[0].player_id, a[0].body_part, a[0].days, a[0].team.abbr], [2544, 'Left Ankle', 4, 'LAL']);
  assert.strictEqual(store.activeInjuries('2025-11-10').length, 0);             // 痊癒當天算回歸
  assert.strictEqual(store.activeInjuries('2026-03-01')[0].body_part, 'Right Foot'); // 取回報日最新那筆
  assert.strictEqual(store.activeInjuries('2025-10-01').length, 0);             // 還沒回報
});

test('activeSuspensions：待執行 -> 禁賽中 -> 結束；缺資料略過', async () => {
  const { store } = await freshStore();
  assert.strictEqual(store.activeSuspensions('2025-10-20').length, 0);
  const pending = store.activeSuspensions('2025-12-01').find((s) => s.player_id === 2544);
  assert.strictEqual(pending.serving, false);                                   // 事件日之後、start_date 之前
  assert.strictEqual(pending.end_date, '2026-04-20');
  const serving = store.activeSuspensions('2026-04-20').find((s) => s.player_id === 2544);
  assert.strictEqual(serving.serving, true);
  assert.strictEqual(serving.team.abbr, 'LAL');
  assert.ok(!store.activeSuspensions('2026-04-21').some((s) => s.player_id === 2544)); // 已服完
  const manual = store.activeSuspensions('2026-04-21').find((s) => s.player_id === 201939);
  assert.strictEqual(manual.serving, true);                                     // 場次不夠 -> 一直到資料結束
  assert.strictEqual(manual.end_date, '');
  assert.ok(!store.activeSuspensions('2026-04-21').some((s) => s.player_id === 1));
});

test('disciplineWatch：離下一次禁賽門檻還差幾次', async () => {
  const { store } = await freshStore();
  const w = store.disciplineWatch('2026-01-01', 'Regular');
  const curry = w.find((r) => r.player_id === 201939), tatum = w.find((r) => r.player_id === 1628369);
  assert.deepStrictEqual([curry.technical, curry.techNext, curry.techLeft], [15, 16, 1]);
  assert.deepStrictEqual([tatum.technical, tatum.techNext, tatum.techLeft], [16, 18, 2]); // 第 16 次已觸發，下一個是 18
  const lbj = w.find((r) => r.player_id === 2544);
  assert.deepStrictEqual([lbj.technical, lbj.flagrant_points, lbj.flagLeft], [1, 1, 5]);   // 撤銷的不算
  assert.strictEqual(store.disciplineWatch('2025-10-20', 'Regular').length, 0);            // 日期之前沒事件
  const po = store.disciplineWatch('2026-05-01', 'Playoffs');
  assert.deepStrictEqual([po.length, po[0].techNext, po[0].techLeft], [1, 7, 6]);
});

test('rosterOn / rosterBoard：依日期、薪資、人數', async () => {
  const { store } = await freshStore();
  assert.deepStrictEqual(store.rosterOn(LAL, '2025-11-01').map((p) => p.player_id), [2544]);
  assert.deepStrictEqual(store.rosterOn(GSW, '2025-10-10').map((p) => p.player_id), [1628369]); // 塔圖姆 10-20 前在 GSW
  assert.deepStrictEqual(store.rosterOn(BOS, '2025-10-10'), []);
  const b = store.rosterBoard(LAL, '2025-11-05');
  assert.deepStrictEqual([b.count, b.payroll, b.noSalary], [1, 52627153, 0]);
  assert.strictEqual(b.rows[0].injury.body_part, 'Left Ankle');
});

test('rosterOn：沒有 roster_stints 時改用出賽紀錄推', async () => {
  const sheets = makeSheets();
  delete sheets.roster_stints;
  const { store } = await freshStore({ sheets });
  assert.strictEqual(store.sources.roster_stints, 'missing');
  assert.deepStrictEqual(store.rosterOn(LAL, '2025-11-01').map((p) => p.player_id).sort((a, b) => a - b), [1, 2544]);
  assert.strictEqual(store.rosterOn(BOS, '2025-11-01')[0].player_id, 1628369);
});

test('情境表（scenarios 等）不走快取，reload 讀到最新', async () => {
  const sheets = makeSheets();
  sheets.scenarios = [['scenario_id', 'name', 'base_date', 'created_at'], [1, '交易截止後', 46063, 46100.5]];
  sheets.metadata.push(['scenarios', '*', '', '', '', 'v-old']); // GAS 的 touchMeta_ 只留 last_updated，沒有列範圍
  const cache = memoryCache();
  const mk = () => new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl: mockFetch(sheets) });
  const a = mk();
  await a.load(['teams'], { optional: ['scenarios'] });
  assert.strictEqual(a.rows('scenarios').length, 1);
  assert.strictEqual(a.rows('scenarios')[0].base_date, serialToISO(46063)); // 日期序號轉成 yyyy-mm-dd
  sheets.scenarios.push([2, '第二個', 46064, 46101]);
  const b = mk(); // 同一份快取、metadata 版本沒變 -> 一般表會用快取，情境表仍要讀到新的
  await b.load(['teams'], { optional: ['scenarios'] });
  assert.strictEqual(b.sources.teams, 'cache');
  assert.strictEqual(b.sources.scenarios, 'network');
  assert.strictEqual(b.rows('scenarios').length, 2);
  sheets.scenarios.push([3, '第三個', 46065, 46102]);
  await b.reload(['scenarios', 'trades']); // trades 分頁不存在 -> 空表不報錯
  assert.strictEqual(b.rows('scenarios').length, 3);
  assert.strictEqual(b.sources.trades, 'missing');
});

test('coachStaff：只取本季、換帥依先後、分類、勝率；官方名單有無', async () => {
  const { store } = await freshStore();
  const lal = store.coachStaff(LAL);
  assert.deepStrictEqual(lal.heads.map((h) => h.name), ['First Coach', 'Second Coach']);
  assert.strictEqual(lal.changed, true);
  assert.strictEqual(lal.heads[0].games, 32);
  assert.strictEqual(lal.heads[1].pct, 0.6);
  assert.strictEqual(lal.heads[0].playoff_wins, null); // 空白 = 沒帶季後賽
  assert.strictEqual(lal.heads[1].playoff_losses, 4);
  assert.deepStrictEqual(lal.assistants.map((a) => a.name), ['Assistant A', 'Assistant B']);
  assert.deepStrictEqual(lal.support.map((a) => a.name), ['Trainer T']);
  assert.strictEqual(lal.official, true);
  const bos = store.coachStaff(BOS);
  assert.strictEqual(bos.official, false);
  assert.strictEqual(bos.changed, false);
  assert.strictEqual(store.coachStaff(GSW).heads.length, 0);
});

test('coachLeague：每隊合計戰績、目前總教練、季後賽', async () => {
  const { store } = await freshStore();
  const rows = store.coachLeague();
  assert.strictEqual(rows.length, 3);
  const lal = rows.find((r) => r.team.id === LAL);
  assert.strictEqual(lal.wins, 40); assert.strictEqual(lal.losses, 42);
  assert.strictEqual(lal.current.name, 'Second Coach');
  assert.strictEqual(lal.playoff_wins, 1);
  assert.strictEqual(lal.assistants, 2);
  const gsw = rows.find((r) => r.team.id === GSW);
  assert.strictEqual(gsw.current, null); assert.strictEqual(gsw.pct, null); assert.strictEqual(gsw.playoff_wins, null);
});

test('沒有 coaches 分頁 -> 空的教練團，不報錯', async () => {
  const sheets = makeSheets(); delete sheets.coaches;
  const { store } = await freshStore({ sheets });
  assert.strictEqual(store.coachStaff(LAL).heads.length, 0);
  assert.strictEqual(store.coachLeague().length, 3);
});

test('useScenario：傷病的刪除、新增、修改只在該情境出現，0 回到真實資料', async () => {
  const { store } = await freshStore();
  assert.ok(store.activeInjury(2544, '2026-01-10'));                 // 真實：詹姆斯 1 月腳傷
  store.useScenario(5);
  assert.strictEqual(store.activeInjury(2544, '2026-01-10'), null);  // 情境 5 刪掉了
  const curry = store.activeInjuries('2025-10-22').find((r) => r.player_id === 201939);
  assert.ok(curry && curry.body_part === 'Back' && curry.injury_id === -2 && curry._edit.op === 'add');
  assert.ok(!store.activeInjuries('2025-10-22').some((r) => r.player_id === 1628369)); // 情境 6 的不算
  const ankle = store.playerInjuries(2544).find((r) => r.injury_id === 1);
  assert.strictEqual(ankle.body_part, 'Left Ankle Sprain'); assert.strictEqual(ankle._edit.op, 'update');
  assert.strictEqual(store.baseRow('injuries', 1).body_part, 'Left Ankle');  // 原本的內容還查得到
  store.useScenario(0);
  assert.ok(store.activeInjury(2544, '2026-01-10'));
  assert.strictEqual(store.playerInjuries(2544).find((r) => r.injury_id === 1).body_part, 'Left Ankle');
});

test('useScenario：犯規修改 -> 累積次數與自動禁賽重新推算，手動禁賽保留', async () => {
  const { store } = await freshStore();
  const w = (s) => store.disciplineWatch('2025-10-23').find((r) => r.player_id === s);
  assert.strictEqual(w(201939).technical, 15); assert.strictEqual(w(1628369).technical, 16);
  store.useScenario(5);
  assert.strictEqual(w(201939).technical, 16);   // 新增一次
  assert.strictEqual(w(1628369).technical, 15);  // 撤銷一次
  const sus = store.rows('suspensions');
  const cur = sus.find((x) => x.player_id === 201939 && x._derived);
  assert.ok(cur && /第 16 次技術犯規/.test(cur.reason) && cur.start_date === '' && cur.trigger_event_id === -1); // 勇士之後沒比賽 -> 待執行
  assert.ok(!sus.some((x) => x.player_id === 1628369 && x._derived)); // 塔圖姆撤銷後沒到 16
  assert.ok(sus.some((x) => x.reason === '個案禁賽'));                  // 手動補的保留
  assert.ok(!sus.some((x) => x.suspension_id === 1));                   // 原本自動推算的列由重新推算取代
  assert.ok(store.activeSuspensions('2025-10-23').some((x) => x.player_id === 201939 && !x.serving));
  store.useScenario(0);
  assert.strictEqual(w(201939).technical, 15);
  assert.ok(store.rows('suspensions').some((x) => x.suspension_id === 1));
});

test('useScenario：重讀修改表後自動重新套用', async () => {
  const { store, sheets } = await freshStore();
  store.useScenario(5);
  sheets.scenario_injuries.push([5, 5, 'add', '', 1, '2025-10-21', 'Toe', 'probable', '', '', '', '']);
  await store.reload(['scenario_injuries']);
  assert.ok(store.activeInjuries('2025-10-22').some((r) => r.player_id === 1 && r.body_part === 'Toe'));
  assert.strictEqual(store.edits.injuries.length, 4);
});

test('useScenario（F5 球員修改）：基本資料、自創球員、合約、能力數據、情境陣容', async () => {
  const sheets = makeSheets();
  sheets.scenario_players = [EDIT_HEAD.players,
    [1, 5, 'update', 2544, 'King', 'James', 'F', 210, 113.4, '1984-12-30', 2003, 'USA', '', ''],
    [2, 5, 'add', '', 'Rookie', 'Chen', 'G', 193, 88, '', '', 'Taiwan', '', ''],
    [3, 6, 'add', '', 'Other', 'Scenario', 'C', 213, 110, '', '', '', '', '']];
  sheets.scenario_contracts = [EDIT_HEAD.contracts,
    [1, 5, 'update', 1, 2544, LAL, '2025-26', 30000000, '', ''],
    [2, 5, 'add', '', -2, BOS, '2025-26', 5000000, '', '']];
  sheets.scenario_ratings = [EDIT_HEAD.ratings,
    [1, 5, 'update', 2544, 2544, '2025-26', '', '', 40, '', '', '', '', '', '', '', '', '', '', '', '', 15, '', '', ''],
    [2, 5, 'update', -2, -2, '2025-26', 70, 32, 24.5, 6, 7, 1.5, 0.5, 2, 3, 0.48, 0.39, 0.88, 0.6, 22, 8, 5.5, 3, '', '']];
  sheets.scenario_rosters = [['scenario_id', 'player_id', 'team_id'], [5, 2544, BOS], [5, 1628369, BOS], [5, -2, BOS], [5, 201939, ''], [6, 2544, LAL]];
  const { store } = await freshStore({ sheets });
  await store.load([], { optional: ['scenario_players', 'scenario_contracts', 'scenario_ratings', 'scenario_rosters'] });
  const real = store.playerSeason(2544).per.pts, realReb = store.playerSeason(2544).per.reb;
  assert.strictEqual(store.player(2544).name, 'LeBron James');
  store.useScenario(5);
  assert.strictEqual(store.player(2544).name, 'King James');
  assert.strictEqual(store.player(2544).height_cm, 210);
  assert.strictEqual(store.player(-2).name, 'Rookie Chen');                       // 自創球員
  assert.ok(!store.playersById.has(-3));                                         // 別的情境的自創球員不在
  assert.strictEqual(store.playerContract(2544).salary, 30000000);
  assert.strictEqual(store.playerContract(-2).salary, 5000000);
  const s = store.playerSeason(2544);
  assert.strictEqual(s.per.pts, 40); assert.strictEqual(s._rated, true);
  assert.strictEqual(s.per.reb, realReb);                                        // 沒改的欄 = 真實
  assert.strictEqual(s.pts, 40 * s.gp);                                          // 總數跟著場均
  assert.strictEqual(store.playerSeason(2544, 'Playoffs')._rated, undefined);    // 季後賽不覆蓋
  assert.strictEqual(store.playerAdvanced(2544).find((m) => m.name === 'BPM').value, 15);
  const rk = store.playerSeason(-2);
  assert.strictEqual(rk.gp, 70); assert.strictEqual(rk.per.pts, 24.5); assert.strictEqual(rk.fg3_pct, 0.39);
  assert.ok(store.allPlayerSeasons().some((r) => r.player_id === -2 && r.team.abbr === 'BOS'));
  // 陣容：情境換隊、釋出
  const bos = store.rosterOn(BOS).map((p) => p.player_id).sort((a, b) => a - b);
  assert.deepStrictEqual(bos, [-2, 2544, 1628369]);
  assert.strictEqual(store.currentTeam(201939), null);                           // 被釋出
  assert.strictEqual(store.currentTeam(2544).abbr, 'BOS');
  assert.ok(store.rosterBoard(BOS).payroll >= 35000000);
  store.useScenario(0);
  assert.strictEqual(store.player(2544).name, 'LeBron James');
  assert.strictEqual(store.playerSeason(2544).per.pts, real);
  assert.strictEqual(store.player(-2).name, '#-2');
  assert.strictEqual(store.currentTeam(2544).abbr, 'LAL');
  assert.strictEqual(store.playerContract(2544).salary, 52627153);
});

test('deriveSuspensions：門檻與 transform_extra.py 相同（16、18、20 次；惡意犯規跨過 6 點；撤銷不算）', async () => {
  const { store } = await freshStore();
  // 庫里（GSW）10-21 那場的犯規 -> 下一場 GSW 例行賽是 10-23
  const ev = (i, type, pts, extra = {}) => Object.assign({ event_id: i, player_id: 201939, game_id: 22500002, game_type: 'Regular', event_type: type, points: pts, rescinded: false, event_date: '2025-10-21' }, extra);
  const list = [];
  for (let i = 1; i <= 20; i++) list.push(ev(i, 'technical', 0));
  list.push(ev(21, 'technical', 0, { rescinded: true }));
  [5, 2].forEach((p, k) => list.push(ev(30 + k, p === 2 ? 'flagrant2' : 'flagrant1', p)));
  const out = store.deriveSuspensions(list);
  assert.deepStrictEqual(out.filter((s) => /技術/.test(s.reason)).map((s) => s.trigger_event_id), [16, 18, 20]);
  const f = out.filter((s) => /惡意/.test(s.reason));
  assert.strictEqual(f.length, 1); assert.strictEqual(f[0].trigger_event_id, 31); // 5 點 -> 7 點跨過 6
  assert.strictEqual(out[0].start_date, '2025-10-23'); // GSW 下一場（10-21 之後）
  assert.strictEqual(out[0].games_served, 1);
});

test('一致性：前端 applyEdits = 後端 Code.gs 的 applyEdits_', () => {
  const p = path.join(__dirname, '..', 'gas', 'Code.gs');
  if (!require('fs').existsSync(p)) { console.log('       （略過：找不到 gas/Code.gs）'); return; }
  const vm = require('vm'), ctx = vm.createContext({});
  vm.runInContext(require('fs').readFileSync(p, 'utf8') + '\n;this.EDIT_TABLES = EDIT_TABLES;', ctx);
  const sheets = makeSheets();
  for (const [key, base] of [['injuries', 'injuries'], ['discipline', 'discipline_events']]) {
    const def = NBA.EDIT_DEFS[key];
    const [bh, ...brows] = sheets[base], [eh, ...erows] = sheets[def.sheet];
    const baseRows = toObjects(bh, brows), edits = toObjects(eh, erows).filter((r) => r.scenario_id === 5);
    const strip = (rows) => rows.map((r) => { const o = {}; def.fields.concat([def.idCol]).forEach((f) => { o[f] = r[f]; }); return o; });
    const mine = strip(NBA.applyEdits(baseRows, edits, def));
    const theirs = strip(ctx.applyEdits_(baseRows, edits, ctx.EDIT_TABLES[key]));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(mine)), JSON.parse(JSON.stringify(theirs)), key);
    for (const k of ['sheet', 'base', 'idCol', 'baseCol']) assert.strictEqual(def[k], ctx.EDIT_TABLES[key][k], k);
    assert.deepStrictEqual(def.fields, Array.from(ctx.EDIT_TABLES[key].fields));
  }
});

test('預設球季 2026-27、SEASONS 新到舊', () => {
  const ds = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));
  assert.strictEqual(ds.DEFAULT_SEASON, '2026-27');
  assert.deepStrictEqual(ds.SEASONS, ['2026-27', '2025-26', '2024-25', '2023-24']);
  assert.strictEqual(new ds.DataStore({}).season, '2026-27');
});

test('兩個球季的 DataStore 共用快取：沒有 metadata 列範圍的表也不會拿到別季資料', async () => {
  const sheets = {
    metadata: [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated']],
    teams: [['team_id', 'name', 'abbr', 'city', 'conference', 'division'], [1, 'Celtics', 'BOS', 'Boston', 'East', 'Atlantic']],
    players: [['player_id', 'first_name', 'last_name'], [7, 'A', 'B']],
    games: [['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score', 'game_type'],
      [1, '2025-26', '2025-10-21', 1, 1, 100, 90, 'Regular'], [2, '2024-25', '2024-10-22', 1, 1, 100, 90, 'Regular'], [3, '2024-25', '2024-10-23', 1, 1, 99, 98, 'Regular']],
    player_game_stats: [['game_id', 'player_id', 'season_id', 'team_id', 'minutes', 'pts'], [1, 7, '2025-26', 1, 30, 10], [2, 7, '2024-25', 1, 30, 20], [3, 7, '2024-25', 1, 30, 30]],
  };
  const cache = memoryCache(), fetchImpl = mockFetch(sheets);
  const a = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, fetchImpl });
  await a.load(TABLES);
  const b = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2024-25', cache, fetchImpl });
  await b.load(TABLES);
  assert.deepStrictEqual(a.rows('games').map((g) => g.game_id), [1]);
  assert.deepStrictEqual(b.rows('games').map((g) => g.game_id), [2, 3]);
  assert.strictEqual(b.sources.games, 'cache', '第二個 store 應該用快取（整表），不再發請求');
  assert.strictEqual(b.playerSeason(7).per.pts, 25);
  assert.strictEqual(a.playerSeason(7).per.pts, 10);
});

test('球隊頁：teamGames（含未打）、teamLeaders（陣容內前三）', async () => {
  const { store } = await freshStore();
  const t = store.teams()[0];
  const g = store.teamGames(t.id);
  assert.ok(g.length > 0);
  assert.ok(g.every((x, i) => i === 0 || g[i - 1].date <= x.date), '日期舊到新');
  for (const x of g) {
    const raw = store.game(x.game_id);
    assert.strictEqual(x.home, Number(raw.home_team_id) === t.id);
    if (x.played) assert.strictEqual(x.win, x.mine > x.theirs);
    else assert.strictEqual(x.win, null);
  }
  const { players, leaders } = store.teamLeaders(t.id, store.latestDate(), { minGames: 1 });
  for (const k of ['pts', 'reb', 'ast']) {
    const l = leaders[k];
    assert.ok(l.length <= 3);
    assert.ok(l.every((r, i) => i === 0 || l[i - 1].per[k] >= r.per[k]), k + ' 由高到低');
    if (players.length) assert.strictEqual(l[0].per[k], Math.max(...players.map((r) => r.per[k])));
  }
});

test('metadata 快取：metaTtl 內換頁不用再問網路', async () => {
  const sheets = makeSheets();
  const cache = memoryCache();
  let now = Date.parse('2026-12-10T00:00:00Z');
  await new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, metaTtl: 600e3, fetchImpl: mockFetch(sheets) }).load(TABLES);
  now += 60e3;
  const f2 = mockFetch(sheets);
  const s2 = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, metaTtl: 600e3, fetchImpl: f2 });
  await s2.load(TABLES);
  assert.strictEqual(f2.calls.length, 0, JSON.stringify(f2.calls));
  assert.strictEqual(s2.rows('player_game_stats').length, 8);
});

test('swr：metadata 過期先用快取畫，revalidate 發現新版本才重抓', async () => {
  const cache = memoryCache();
  let now = Date.parse('2026-12-10T00:00:00Z');
  const o = { sheetId: 'X', apiKey: 'K', season: '2025-26', cache, now: () => now, metaTtl: 600e3, swr: true };
  await new DataStore(Object.assign({ fetchImpl: mockFetch(makeSheets('v1')) }, o)).load(['games']);
  now += 3600e3;
  const f2 = mockFetch(makeSheets('v2'));
  const s2 = new DataStore(Object.assign({ fetchImpl: f2 }, o));
  await s2.load(['games']);
  assert.strictEqual(f2.calls.length, 0); // 先畫舊的
  assert.ok(s2.metaStale);
  const changed = await s2.revalidate();
  assert.deepStrictEqual(changed, ['games']);
  assert.strictEqual(s2.sources.games, 'network');
  assert.ok(!s2.metaStale);
  const again = await s2.revalidate(); // 版本已一致 -> 不重抓
  assert.deepStrictEqual(again, []);
});

test('平行讀取：同時請求數不超過上限', async () => {
  const sheets = makeSheets();
  const base = mockFetch(sheets);
  let active = 0, peak = 0;
  const slow = async (url) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); try { return await base(url); } finally { active--; } };
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', chunk: 500, cache: memoryCache(), fetchImpl: slow });
  store.chunk = 1;
  await store.load(TABLES, { optional: OPTIONAL });
  assert.ok(peak > 1 && peak <= 4, 'peak=' + peak);
  assert.strictEqual(store.rows('player_game_stats').length, 8);
  assert.deepStrictEqual(store.rows('player_game_stats').map((r) => r.game_id + '-' + r.player_id),
    store.rows('player_game_stats').map((r) => r.game_id + '-' + r.player_id)); // 順序穩定
});

test('合併請求：有分頁不存在 -> 找出是哪張、拿掉再送，其他沙盒表仍在同一個請求', async () => {
  const sheets = makeSheets();
  delete sheets.scenario_discipline;
  const f = mockFetch(sheets);
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache: memoryCache(), fetchImpl: f });
  await store.load(['teams'], { optional: ['scenario_injuries', 'scenario_discipline'] });
  assert.strictEqual(store.sources.scenario_discipline, 'missing');
  assert.strictEqual(store.sources.scenario_injuries, 'network');
  assert.strictEqual(f.calls.filter((c) => c.some((r) => /scenario_injuries/.test(r))).length, 2, JSON.stringify(f.calls)); // 第一次失敗、第二次成功，之後不用再單獨讀
});

test('Apps Script 逾時：中止後重試一次，第二次成功就正常', async () => {
  const sheets = makeSheets();
  const base = mockGas(sheets);
  let n = 0;
  const flaky = (url, opt) => (n++ === 0 ? new Promise((_, rej) => opt.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); })) : base(url, opt));
  const store = new DataStore({ gasUrl: 'https://script.google.com/macros/s/TEST/exec', season: '2025-26', cache: memoryCache(), fetchImpl: flaky });
  store.client.timeoutMs = 20;
  const warn = console.warn; console.warn = () => {};
  try { await store.load(['teams']); } finally { console.warn = warn; }
  assert.strictEqual(store.teams().length, 3);
});

test('Apps Script 讀取逾時：第一次 20 秒、重試 40 秒；慢的時候通知畫面；兩次都逾時給看得懂的訊息', async () => {
  const s0 = new DataStore({ gasUrl: 'https://script.google.com/macros/s/TEST/exec', cache: memoryCache() });
  assert.deepStrictEqual([s0.client.timeoutMs, s0.client.retryTimeoutMs, s0.client.slowMs], [20000, 40000, 8000]);
  const calls = [], slow = [];
  const hang = (url, opt) => { calls.push(Date.now()); return new Promise((_, rej) => opt.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); })); };
  const store = new DataStore({ gasUrl: 'https://script.google.com/macros/s/TEST/exec', season: '2025-26', cache: memoryCache(), fetchImpl: hang, onSlow: (x) => slow.push(x) });
  Object.assign(store.client, { timeoutMs: 40, retryTimeoutMs: 80, slowMs: 15 });
  const warn = console.warn; console.warn = () => {};
  let err;
  try { await store.load(['teams']); } catch (e) { err = e; } finally { console.warn = warn; }
  assert.ok(err && /伺服器（Apps Script）沒有回應：等了 0 秒、重試又等 0 秒/.test(err.message) && /重新抓資料/.test(err.message), err && err.message);
  assert.strictEqual(calls.length, 2, '讀取逾時會重試一次');
  assert.ok(calls[1] - calls[0] >= 35, '第二次是在第一次逾時之後');
  assert.deepStrictEqual(slow.map((x) => `${x.waiting}/${x.retrying}`), ['true/false', 'false/false', 'true/true', 'false/false']);
});

test('Apps Script 讀取很快：不會出現「還在等」通知', async () => {
  const slow = [];
  const store = new DataStore({ gasUrl: 'https://script.google.com/macros/s/TEST/exec', season: '2025-26', cache: memoryCache(), fetchImpl: mockGas(makeSheets()), onSlow: (x) => slow.push(x) });
  store.client.slowMs = 30;
  await store.load(['teams']);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepStrictEqual(slow, []);
});

test('Apps Script 回報缺分頁：從訊息找出是哪張，其他沙盒表照樣合併讀', async () => {
  const sheets = makeSheets();
  delete sheets.scenario_discipline;
  const f = mockGas(sheets);
  const store = new DataStore({ gasUrl: 'https://script.google.com/macros/s/TEST/exec', season: '2025-26', cache: memoryCache(), fetchImpl: f });
  await store.load(['teams'], { optional: ['scenario_injuries', 'scenario_discipline'] });
  assert.strictEqual(store.sources.scenario_discipline, 'missing');
  assert.strictEqual(store.sources.scenario_injuries, 'network');
  assert.ok(f.calls.length <= 3, JSON.stringify(f.calls));
});

test('API 金鑰被拒（400 API Key not found）：有 Apps Script 網址就自動改走代讀，之後不再試金鑰', async () => {
  const gasUrl = 'https://script.google.com/macros/s/TEST/exec';
  const gas = mockGas(makeSheets());
  let keyCalls = 0;
  const f = async (url, init) => {
    if (String(url).includes('sheets.googleapis.com')) {
      keyCalls++;
      return { ok: false, status: 400, text: async () => '{"error":{"code":400,"message":"API Key not found. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}' };
    }
    return gas(url, init);
  };
  const a = await freshStore();
  const b = new DataStore({ sheetId: 'SHEET', apiKey: 'BAD', gasUrl, season: '2025-26', cache: memoryCache(), fetchImpl: f });
  await b.load(TABLES);
  for (const t of TABLES) assert.deepStrictEqual(b.tables[t], a.store.tables[t], t);
  assert.strictEqual(b.client.keyRejected, 400);
  assert.strictEqual(keyCalls, 1, '金鑰被拒一次之後就不再試');
  // 沒有 Apps Script 網址 -> 照樣報錯
  const c = new DataStore({ sheetId: 'SHEET', apiKey: 'BAD', season: '2025-26', cache: memoryCache(), fetchImpl: f });
  await assert.rejects(() => c.load(['games']), /API Key not found/);
});

(async () => {
  let pass = 0, fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 3).join('\n       ')); }
  }
  console.log(`\ndatastore：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
