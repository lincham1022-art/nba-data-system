/*
 * web/js/trade.js 的 Node mock 測試（不連網路）
 * 其中「一致性」測試會載入真正的 gas/Code.gs，確認前端即時試算與後端 checkTrade_ 的結果一樣
 * 執行：node tests/trade.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DataStore, memoryCache } = require(path.join(__dirname, '..', 'web', 'js', 'datastore.js'));
const T = require(path.join(__dirname, '..', 'web', 'js', 'trade.js'));

const LAL = 1610612747, BOS = 1610612738, DEN = 1610612743, MIA = 1610612748;

/* ---------- 假試算表：LAL、BOS 約 1.7 億（超過上限）、DEN 2.1 億（第二層稅線以上）、MIA 1.3 億（上限以下），各 14 人 ---------- */
function makeSheets() {
  const players = [['player_id', 'first_name', 'last_name', 'position']];
  const contracts = [['contract_id', 'player_id', 'team_id', 'season_id', 'salary']];
  const roster = [['scenario_id', 'player_id', 'team_id']];
  const salary = {};
  let cid = 1;
  const sal0 = { [LAL]: [40e6, 10e6], [BOS]: [35e6, 10e6], [DEN]: [15e6, 15e6], [MIA]: [12e6, 9e6] };
  [[LAL, 100, 'L'], [BOS, 200, 'B'], [DEN, 300, 'D'], [MIA, 400, 'M']].forEach(([tid, base, tag]) => {
    for (let i = 0; i < 14; i++) {
      const pid = base + i, s = i === 0 ? sal0[tid][0] : (tid === DEN && i === 1 ? 30e6 : sal0[tid][1]);
      players.push([pid, tag, 'Player' + i, 'G']);
      contracts.push([cid++, pid, tid, '2025-26', s]);
      roster.push([1, pid, tid]);
      salary[pid] = s;
    }
  });
  players.push([999, 'No', 'Contract', 'F']); // 沒有合約的球員
  roster.push([1, 999, LAL]);
  return {
    metadata: [['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated']],
    teams: [['team_id', 'name', 'abbr', 'city'], [LAL, 'Lakers', 'LAL', 'Los Angeles'], [BOS, 'Celtics', 'BOS', 'Boston'], [DEN, 'Nuggets', 'DEN', 'Denver'], [MIA, 'Heat', 'MIA', 'Miami']],
    players, contracts,
    games: [['game_id', 'season_id', 'game_date', 'home_team_id', 'away_team_id', 'home_score', 'away_score', 'game_type'], [22500001, '2025-26', '2025-10-21', LAL, BOS, 100, 90, 'Regular']],
    player_game_stats: [['game_id', 'player_id', 'season_id', 'team_id', 'starter', 'minutes', 'pts'], [22500001, 100, '2025-26', LAL, true, 30, 20]],
    league_rules: [['season_id', 'rule_code', 'phase', 'threshold', 'description'],
      ['2025-26', 'TECH_SUSPENSION', 'Regular', 16, ''], ['2025-26', 'FLAGRANT_SUSPENSION', 'Regular', 6, ''], ['2025-26', 'FLAGRANT_SUSPENSION', 'Playoffs', 4, ''],
      ['2025-26', 'ROSTER_MIN', 'Regular', 13, ''], ['2025-26', 'ROSTER_MAX', 'Regular', 15, ''], ['2025-26', 'SALARY_MATCH_PCT', 'Regular', 125, ''],
      ['2025-26', 'SALARY_CAP', 'Regular', 154647000, ''], ['2025-26', 'TAX_LINE', 'Regular', 187895000, ''],
      ['2025-26', 'FIRST_APRON', 'Regular', 195945000, ''], ['2025-26', 'SECOND_APRON', 'Regular', 207824000, ''], ['2025-26', 'TRADE_MAX_TEAMS', 'Regular', 5, ''],
      ['2024-25', 'ROSTER_MIN', 'Regular', 99, '']],
    draft_picks: [['pick_id', 'year', 'round', 'original_team_id', 'current_team_id'],
      [202603, 2026, 1, LAL, LAL], [202605, 2026, 1, BOS, BOS], [202633, 2026, 2, LAL, BOS]],
    scenarios: [['scenario_id', 'name', 'base_date', 'created_at'], [1, '交易截止後', 46063, 46100.5], [2, '另一個', 46064, 46101]],
    scenario_rosters: roster,
    trades: [['trade_id', 'trade_date', 'status', 'is_simulated', 'scenario_id'],
      [1, 46100, 'approved', true, 1], [2, 46101, 'rejected', true, 1], [3, 46102, 'approved', true, 2]],
    trade_assets: [['asset_id', 'trade_id', 'from_team_id', 'to_team_id', 'player_id', 'pick_id'],
      [1, 1, LAL, BOS, '', 202603], [2, 1, BOS, LAL, 201, ''],
      [3, 2, BOS, LAL, '', 202605],           // 被擋下的交易：選秀權不能換手
      [4, 3, LAL, BOS, '', 202603]],          // 別的情境
    trade_log: [['log_id', 'trade_id', 'status', 'message', 'created_at'], [1, 1, 'approved', '通過：LAL 得到 B Player1', 46100.5], [2, 2, 'rejected', '擋下：選秀權不屬於 BOS', 46101.5]],
    _salary: salary,
  };
}

function mockFetch(sheets) {
  return async (url) => {
    const ranges = new URL(url).searchParams.getAll('ranges');
    const valueRanges = ranges.map((r) => {
      const m = r.match(/^'?(.+?)'?(?:!(\d+):(\d+))?$/);
      const sh = sheets[m[1]];
      if (!sh) return null;
      return { range: r, values: m[2] ? sh.slice(Number(m[2]) - 1, Number(m[3])) : sh };
    });
    if (valueRanges.some((v) => !v)) return { ok: false, status: 400, text: async () => 'Unable to parse range' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ valueRanges }) };
  };
}

async function loadStore(sheets = makeSheets()) {
  const store = new DataStore({ sheetId: 'X', apiKey: 'K', season: '2025-26', cache: memoryCache(), fetchImpl: mockFetch(sheets) });
  await store.load(['teams', 'players', 'games', 'player_game_stats'], {
    optional: ['contracts', 'league_rules', 'draft_picks', 'scenarios', 'scenario_rosters', 'trades', 'trade_assets', 'trade_log'],
  });
  return { store, sheets };
}

/** 兩隊的簡寫：sel({ players: [LAL 送出] }, { players: [BOS 送出], picks: [] }) */
const sel = (a, b) => {
  const ta = (a && a.team) || LAL, tb = (b && b.team) || BOS;
  const s = T.newSel(1, ta === tb ? [ta] : [ta, tb]);
  [[a, ta], [b, tb]].forEach(([x, t]) => { ((x && x.players) || []).forEach((p) => T.toggle(s, 'player', p, t, true)); ((x && x.picks) || []).forEach((k) => T.toggle(s, 'pick', k, t, true)); });
  return s;
};
/** 多隊：multi([LAL, BOS, DEN], [[球員, from, to], ...]，選秀權用 ['pick', id, from, to]) */
const multi = (teams, moves) => {
  const s = T.newSel(1, teams.slice());
  moves.forEach((m) => {
    const [kind, id, from, to] = m[0] === 'pick' ? m : ['player', ...m];
    T.toggle(s, kind, id, from, true); T.setDest(s, kind, id, to);
  });
  return s;
};

/* ---------- 真正的 Code.gs ---------- */
function loadGas() {
  const p = path.join(__dirname, '..', 'gas', 'Code.gs');
  if (!fs.existsSync(p)) return null;
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(p, 'utf8'), ctx);
  return ctx;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('rules：只取目前球季、例行賽', async () => {
  const { store } = await loadStore();
  assert.deepStrictEqual(T.rules(store), { TECH_SUSPENSION: 16, FLAGRANT_SUSPENSION: 6, ROSTER_MIN: 13, ROSTER_MAX: 15, SALARY_MATCH_PCT: 125,
    SALARY_CAP: 154647000, TAX_LINE: 187895000, FIRST_APRON: 195945000, SECOND_APRON: 207824000, TRADE_MAX_TEAMS: 5 });
  assert.strictEqual(T.rules(store, 'Playoffs').FLAGRANT_SUSPENSION, 4);
});

test('scenarios：新的在前、日期序號轉字串', async () => {
  const { store } = await loadStore();
  const list = T.scenarios(store);
  assert.deepStrictEqual(list.map((s) => s.scenario_id), [2, 1]);
  assert.strictEqual(list[1].name, '交易截止後');
  assert.strictEqual(list[1].base_date, '2026-02-10');
});

test('scenarioState：只看本情境的陣容；選秀權依已通過交易換手，被擋下與別的情境不算', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1);
  assert.strictEqual(st.roster.size, 57);
  assert.strictEqual(st.roster.get(100), LAL);
  assert.strictEqual(st.pickOwner.get(202603), BOS);  // 交易 1 通過：LAL -> BOS
  assert.strictEqual(st.pickOwner.get(202605), BOS);  // 交易 2 被擋下：沒有換手
  assert.strictEqual(st.pickOwner.get(202633), BOS);
  assert.deepStrictEqual(st.trades.map((t) => [t.trade_id, t.status]), [[1, 'approved'], [2, 'rejected']]);
  assert.strictEqual(st.trades[0].message, '通過：LAL 得到 B Player1');
  assert.strictEqual(st.trades[0].assets.length, 2);
  assert.strictEqual(st.trades[0].assets[0].player_id, null);
  assert.strictEqual(st.trades[0].assets[1].pick_id, null);
  assert.strictEqual(T.scenarioState(store, 2).pickOwner.get(202603), BOS); // 另一個情境自己的交易
  assert.strictEqual(T.scenarioState(store, 99), null);
  assert.deepStrictEqual(T.scenarioTeams(st).sort(), [BOS, LAL, DEN, MIA].sort());
});

test('teamAssets：薪資高到低、沒合約的排後面、選秀權依持有者', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1);
  const lal = T.teamAssets(store, st, LAL);
  assert.strictEqual(lal.players.length, 15);
  assert.strictEqual(lal.players[0].player_id, 100);
  assert.strictEqual(lal.players[lal.players.length - 1].salary, null);
  assert.deepStrictEqual(lal.picks.map((p) => p.pick_id), []);
  const bos = T.teamAssets(store, st, BOS);
  assert.deepStrictEqual(bos.picks.map((p) => p.pick_id), [202603, 202605, 202633]);
  assert.strictEqual(T.pickLabel(store, bos.picks[0], BOS), '2026 第 1 輪 #3（原 LAL）');
  assert.strictEqual(T.pickLabel(store, bos.picks[1], BOS), '2026 第 1 輪 #5');
});

test('preview：人數、薪資、薪資配對上限', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1), rl = T.rules(store);
  const ok = T.preview(store, st, rl, sel({ players: [100] }, { players: [200] }));
  assert.strictEqual(ok.ready, true);
  assert.deepStrictEqual(ok.errors, []);
  const lal = ok.teams[0];
  assert.deepStrictEqual([lal.count_before, lal.count_after, lal.out_salary, lal.in_salary, lal.match_limit, lal.match_pct, lal.tier_after], [14, 14, 40e6, 35e6, 50e6, 125, 'over_cap']); // 沒有合約的 999 號不算人數（雙向合約不佔名額）
  assert.ok(T.teamAssets(store, st, LAL).players.length === 15); // 列表照樣列出 15 人
  assert.strictEqual(lal.payroll_after, lal.payroll_before - 5e6);

  const bad = T.preview(store, st, rl, sel({ players: [101] }, { players: [200] })); // LAL 10M 換 35M
  assert.deepStrictEqual(bad.errors.map((e) => e.code), ['SALARY_MATCH']);
  assert.ok(/LAL 換入薪資 \$35,000,000 超過換出 \$10,000,000 x 125% = \$12,500,000/.test(bad.errors[0].message));

  // LAL 14 -> 11 人（低於下限；無合約的不算）；BOS 14 -> 17 人（超過上限），而且 BOS 只收不送，換入薪資 > 換出 0 x 125% -> 也違反薪資配對（後端同樣這樣算）
  const small = T.preview(store, st, rl, sel({ players: [101, 102, 103] }, {}));
  assert.deepStrictEqual(small.errors.map((e) => `${e.message.slice(0, 3)} ${e.code}`), ['LAL ROSTER_SIZE', 'BOS ROSTER_SIZE', 'BOS SALARY_MATCH']);

  const picksOnly = T.preview(store, st, rl, sel({}, { picks: [202605] })); // 只換選秀權：不檢查薪資
  assert.deepStrictEqual(picksOnly.errors, []);
  assert.deepStrictEqual([picksOnly.teams[0].picks_in.length, picksOnly.teams[1].picks_out.length], [1, 1]); // LAL 收 BOS 的籤
  assert.strictEqual(T.pickLabel(store, picksOnly.teams[0].picks_in[0], LAL), '2026 第 1 輪 #5（原 BOS）'); // 是完整的選秀權資訊，不是只有編號
});

test('還沒辦的選秀（進行中賽季的下一屆）：標籤不顯示順位，改顯示是哪一隊的籤', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1);
  const pk = st.picks.get(202605); // BOS 的 2026 首輪
  globalThis.NBA = { DEFAULT_SEASON: '2025-26' }; // 進行中賽季 2025-26 -> 2026 選秀還沒辦
  try {
    assert.strictEqual(T.pickLabel(store, pk, LAL), '2026 第 1 輪・BOS 籤');
    globalThis.NBA.DEFAULT_SEASON = '2026-27'; // 換季後 2026 已選完 -> 顯示真實順位
    assert.strictEqual(T.pickLabel(store, pk, LAL), '2026 第 1 輪 #5（原 BOS）');
  } finally { delete globalThis.NBA; }
});

test('RealGM 條件原文 -> 簡短中文', () => {
  assert.strictEqual(T.pickCondition(''), '');
  assert.strictEqual(T.pickCondition('Own*'), '');
  assert.strictEqual(T.pickCondition('1-4 Own'), '1-4 順位才留下');
  assert.strictEqual(T.pickCondition('NYK 1-16'), '1-16 順位才拿到');
  assert.strictEqual(T.pickCondition('Own or HOU (via HOU swap for BRK)'), '含互換權');
  assert.strictEqual(T.pickCondition('Less favorable of MIL and NOP if either or both 5-30 (via NOP)'), '條件籤');
  assert.strictEqual(T.pickCondition('CLE (via ATL to MIN)'), '');
  const store = { team: (id) => ({ abbr: { 1: 'NYK' }[id] || '?' }) };
  globalThis.NBA = { DEFAULT_SEASON: '2026-27' };
  try {
    assert.strictEqual(T.pickLabel(store, { year: 2027, round: 1, original_team_id: 1, note: 'NYK 1-16' }, 2), '2027 第 1 輪・NYK 籤（1-16 順位才拿到）');
  } finally { delete globalThis.NBA; }
});

test('preview：沒選資產 / 同一隊 / 規則缺漏', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1), rl = T.rules(store);
  assert.strictEqual(T.preview(store, st, rl, sel({}, {})).ready, false);
  const same = T.preview(store, st, rl, sel({ team: BOS, players: [200] }, {})); // 只有一隊：不算交易
  assert.deepStrictEqual([same.ready, same.teams.length], [false, 0]);
  const miss = T.preview(store, st, { ROSTER_MIN: 13 }, sel({ players: [100] }, { players: [200] }));
  assert.deepStrictEqual(miss.errors.map((e) => e.code), ['RULE_MISSING', 'RULE_MISSING']);
  assert.ok(miss.warnings.some((w) => w.code === 'RULE_MISSING' && /SALARY_CAP、FIRST_APRON、SECOND_APRON/.test(w.message))); // 稅線規則沒填只提示不擋
});

test('多賽季：日期屬於哪一季、選秀權只列還沒選的', async () => {
  const sheets = makeSheets();
  sheets.seasons = [['season_id', 'start_date', 'end_date', 'salary_cap'], ['2025-26', '2025-10-21', '2026-04-12', 154647000]];
  sheets.draft_picks.push([202512, 2025, 1, LAL, LAL]); // 2025 年選秀：2025-26 時已經選完
  const { store } = await loadStore(sheets);
  await store.load(['seasons'], { optional: [] });
  assert.strictEqual(T.seasonOfDate(store, '2026-02-10'), '2025-26');
  assert.strictEqual(T.seasonOfDate(store, '2026-11-30'), '2026-27');      // seasons 表沒有 -> 9 月以後算新球季
  assert.strictEqual(T.seasonOfDate(store, '2024-03-01'), '2023-24');
  assert.deepStrictEqual(T.scenarios(store).map((x) => x.season), ['2025-26', '2025-26']);
  const st = T.scenarioState(store, 1);
  assert.ok(st.picks.has(202512));
  assert.deepStrictEqual(T.teamAssets(store, st, LAL).picks.map((p) => p.pick_id), []); // 2025 的籤不列
  assert.strictEqual(T.firstTradablePickYear('2026-27'), 2027);
});

test('選擇狀態：預設送給下一隊、改目的地、換隊、加隊、移除隊', () => {
  const s = T.newSel(1, [LAL, BOS]);
  T.toggle(s, 'player', 100, LAL, true);
  assert.strictEqual(s.assets.get('player:100').to, BOS);           // 兩隊：送給對方
  assert.ok(T.addTeam(s, DEN));
  assert.ok(!T.addTeam(s, DEN));                                     // 不能重複
  T.toggle(s, 'player', 300, DEN, true);
  assert.strictEqual(s.assets.get('player:300').to, LAL);           // 最後一隊送給第一隊
  T.setDest(s, 'player', 100, DEN);
  assert.strictEqual(s.assets.get('player:100').to, DEN);
  T.setDest(s, 'player', 100, LAL);                                  // 不能送給自己
  assert.strictEqual(s.assets.get('player:100').to, DEN);
  T.setTeam(s, 0, BOS);                                              // 選到已在交易裡的隊：對調位置，資產不動
  assert.deepStrictEqual(s.teams, [BOS, LAL, DEN]);
  assert.strictEqual(s.assets.size, 2);
  T.setTeam(s, 2, MIA);                                              // DEN 換成 MIA：DEN 送出的取消，送給 DEN 的改送預設
  assert.deepStrictEqual(s.teams, [BOS, LAL, MIA]);
  assert.deepStrictEqual([...s.assets.keys()], ['player:100']);
  assert.strictEqual(s.assets.get('player:100').to, MIA);            // LAL 的下一隊
  assert.ok(T.removeTeam(s, 2));
  assert.strictEqual(s.assets.get('player:100').to, BOS);
  assert.ok(!T.removeTeam(s, 0));                                    // 至少留 2 隊
  for (const t of [DEN, MIA, 1610612744, 1610612745]) T.addTeam(s, t);
  assert.strictEqual(s.teams.length, 5);                             // 上限 5 隊
});

test('三方交易：每隊用自己的總換入對總換出', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1), rl = T.rules(store);
  // LAL 101(10M) -> BOS；BOS 201(10M) -> MIA；MIA 401(9M) -> LAL；再加 BOS 的籤給 LAL
  const pv = T.preview(store, st, rl, multi([LAL, BOS, MIA], [[101, LAL, BOS], [201, BOS, MIA], [401, MIA, LAL], ['pick', 202605, BOS, LAL]]));
  assert.deepStrictEqual(pv.errors, []);
  assert.deepStrictEqual(pv.teams.map((t) => [t.abbr, t.out_salary, t.in_salary, t.count_after]), [['LAL', 10e6, 9e6, 14], ['BOS', 10e6, 10e6, 14], ['MIA', 9e6, 10e6, 14]]);
  assert.strictEqual(pv.teams[0].picks_in[0].pick_id, 202605);
  const mia = pv.teams[2];
  assert.deepStrictEqual([mia.tier_after, mia.match_limit, mia.match_note], ['under_cap', null, '交易後在薪資上限以下，用薪資空間吸收']);
  assert.deepStrictEqual(T.toAssets(multi([LAL, BOS, MIA], [[101, LAL, BOS], [201, BOS, MIA], ['pick', 202605, BOS, LAL]])), [
    { player_id: 101, from_team_id: LAL, to_team_id: BOS }, { player_id: 201, from_team_id: BOS, to_team_id: MIA }, { pick_id: 202605, from_team_id: BOS, to_team_id: LAL }]);
  // 沒參與的隊只提示
  const idle = T.preview(store, st, rl, multi([LAL, BOS, MIA], [[101, LAL, BOS], [201, BOS, LAL]]));
  assert.deepStrictEqual([idle.teams.length, idle.warnings.map((w) => w.code)], [2, ['NOT_INVOLVED']]);
});

test('稅線規則 salaryMatch：與 Code.gs 的 salaryMatch_ 逐案相同', async () => {
  const { store } = await loadStore();
  const R = T.rules(store), M = 1e6;
  const cases = [
    // [說明, 交易後薪資, 換出球員薪資, 換入薪資, 預期 pct, 預期 limit, 預期錯誤]
    ['上限以下吸收', 150 * M, [], 20 * M, null, null, []],
    ['一般 125%', 180 * M, [30 * M], 36 * M, 125, 37.5 * M, []],
    ['一般 125% 超過', 180 * M, [30 * M], 38 * M, 125, 37.5 * M, ['SALARY_MATCH']],
    ['第一層以上只能 100%', 200 * M, [30 * M], 32 * M, 100, 30 * M, ['SALARY_MATCH']],
    ['第一層以上 100% 剛好', 200 * M, [30 * M], 30 * M, 100, 30 * M, []],
    ['第二層以上合併薪資', 210 * M, [15 * M, 15 * M], 30 * M, 100, 15 * M, ['SECOND_APRON_AGGREGATE']],
    ['第二層以上多送不用合併', 210 * M, [30 * M, 5 * M], 30 * M, 100, 35 * M, []],
    ['第二層以上只收不送', 210 * M, [], 5 * M, 100, 0, ['SALARY_MATCH']],
    ['沒有換入薪資', 300 * M, [10 * M], 0, null, null, []],
  ];
  const gas = loadGas();
  for (const [name, after, outList, inn, pct, limit, errs] of cases) {
    const out = outList.reduce((a, b) => a + b, 0);
    const m = T.salaryMatch(R, after, out, inn, outList);
    assert.deepStrictEqual([m.pct, m.limit, m.errors.map((e) => e.code)], [pct, limit, errs], name);
    if (gas) assert.deepStrictEqual(m, JSON.parse(JSON.stringify(gas.salaryMatch_(R, after, out, inn, outList))), `${name}：前後端不同`);
  }
  assert.deepStrictEqual([150, 160, 190, 200, 210].map((x) => T.payrollTier(R, x * M)), ['under_cap', 'over_cap', 'tax', 'first_apron', 'second_apron']);
  // 2023-24 過渡年：第一層稅線以上 110%、第二層不禁合併
  const R23 = Object.assign({}, R, { APRON_MATCH_PCT: 110, SECOND_APRON_AGGREGATE: 0 });
  for (const [name, after, outList, inn, pct, limit, errs] of [
    ['過渡年 110%', 200 * M, [30 * M], 33 * M, 110, 33 * M, []],
    ['過渡年 110% 超過', 200 * M, [30 * M], 34 * M, 110, 33 * M, ['SALARY_MATCH']],
    ['過渡年可合併', 210 * M, [15 * M, 15 * M], 30 * M, 110, 33 * M, []],
  ]) {
    const out = outList.reduce((x, y) => x + y, 0);
    const m = T.salaryMatch(R23, after, out, inn, outList);
    assert.deepStrictEqual([m.pct, Math.round(m.limit), m.errors.map((e) => e.code)], [pct, limit, errs], name);
    if (gas) assert.deepStrictEqual(m, JSON.parse(JSON.stringify(gas.salaryMatch_(R23, after, out, inn, outList))), `${name}：前後端不同`);
  }
  assert.strictEqual(T.payrollTier({}, 999 * M), '');
});

test('稅線用在交易上：吸收、合併薪資、薪資減少的第二層球隊', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1), rl = T.rules(store);
  // MIA（1.29 億）只收不送：交易後 1.39 億仍在上限以下 -> 不用配對
  const absorb = T.preview(store, st, rl, multi([LAL, MIA], [[101, LAL, MIA], ['pick', 202605, BOS, MIA]]));
  assert.deepStrictEqual(absorb.errors, []);
  // DEN（2.25 億）送 30M + 15M、收 LAL 40M + 無合約球員：薪資有減少，但要合併兩人才配得上 40M -> 擋下
  const agg = T.preview(store, st, rl, multi([LAL, DEN], [[100, LAL, DEN], [999, LAL, DEN], [301, DEN, LAL], [302, DEN, LAL]]));
  assert.deepStrictEqual(agg.errors.map((e) => e.code), ['SECOND_APRON_AGGREGATE']);
  assert.ok(/^DEN 交易後薪資 \$220,000,000 超過第二層稅線 \$207,824,000，不能合併多名球員薪資/.test(agg.errors[0].message));
  const den = agg.teams.find((t) => t.abbr === 'DEN');
  assert.deepStrictEqual([den.tier_before, den.tier_after, den.match_pct, den.match_limit], ['second_apron', 'second_apron', 100, 30e6]);
  // DEN 1 換 1：送 15M 給 MIA、收 MIA 9M -> 合法（MIA 交易後仍在上限以下，吸收）
  assert.deepStrictEqual(T.preview(store, st, rl, multi([DEN, MIA], [[302, DEN, MIA], [401, MIA, DEN]])).errors, []);
});

test('一致性：前端即時試算 = 後端 checkTrade_（真正的 gas/Code.gs）', async () => {
  const gas = loadGas();
  if (!gas) { console.log('       （略過：找不到 gas/Code.gs）'); return; }
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1), rl = T.rules(store);
  const ctx = () => {
    const names = {}, salary = {}, roster = {};
    store.playersById.forEach((p, id) => { names[id] = p.name; });
    st.roster.forEach((t, pid) => { roster[pid] = t; const s = store.playerContract(pid); if (s) salary[pid] = s.salary; });
    const pickOwner = {};
    st.pickOwner.forEach((t, k) => { pickOwner[k] = t; });
    return { scenario_id: 1, season_id: '2025-26', base_date: '2026-02-10', teams: { [LAL]: 'LAL', [BOS]: 'BOS', [DEN]: 'DEN', [MIA]: 'MIA' }, roster, rosterRow: {}, salary, pickOwner, names,
      rules: Object.assign({}, rl), injuries: {}, discipline: {}, suspensions: {} };
  };
  const cases = {
    '40M 換 35M': sel({ players: [100] }, { players: [200] }),
    '10M 換 35M（薪資不配對）': sel({ players: [101] }, { players: [200] }),
    '3 換 0（人數低於下限、對方超過上限）': sel({ players: [101, 102, 103] }, {}),
    '球員 + 選秀權': sel({ players: [100] }, { players: [200], picks: [202605] }),
    '只換選秀權': sel({}, { picks: [202605] }),
    '沒合約的球員': sel({ players: [999] }, { players: [201] }),
    '2 換 1': sel({ players: [101, 102] }, { players: [200] }),
    '三方輪轉 + 選秀權': multi([LAL, BOS, MIA], [[101, LAL, BOS], [201, BOS, MIA], [401, MIA, LAL], ['pick', 202605, BOS, LAL]]),
    '四方交易': multi([LAL, BOS, DEN, MIA], [[100, LAL, DEN], [300, DEN, BOS], [200, BOS, MIA], [400, MIA, LAL], [401, MIA, LAL]]),
    '上限以下吸收': multi([LAL, MIA], [[101, LAL, MIA], ['pick', 202605, BOS, MIA]]),
    '第二層稅線合併薪資': multi([LAL, DEN], [[100, LAL, DEN], [301, DEN, LAL], [302, DEN, LAL]]),
    '跨第一層只能 100%': multi([BOS, DEN], [[200, BOS, DEN], [301, DEN, BOS], [302, DEN, BOS]]),
    '五方交易': multi([LAL, BOS, DEN, MIA], [[101, LAL, BOS], [201, BOS, DEN], [302, DEN, MIA], [401, MIA, LAL]]),
  };
  const CODES = ['ROSTER_SIZE', 'SALARY_MATCH', 'SECOND_APRON_AGGREGATE', 'TEAM_COUNT'];
  for (const [name, s] of Object.entries(cases)) {
    const mine = T.preview(store, st, rl, s);
    const theirs = gas.checkTrade_(ctx(), { assets: T.toAssets(s) });
    const code = (list) => list.map((e) => e.code).filter((c) => CODES.includes(c)).sort().join(',');
    assert.strictEqual(code(mine.errors), code(theirs.errors), `${name}：錯誤代碼不同\n  前端 ${JSON.stringify(mine.errors)}\n  後端 ${JSON.stringify(theirs.errors)}`);
    // vm 內建立的陣列原型不同，先轉成一般 JSON 再比
    const theirMsgs = JSON.parse(JSON.stringify(theirs.errors.filter((e) => CODES.includes(e.code)).map((e) => e.message))).sort();
    assert.deepStrictEqual(mine.errors.filter((e) => e.code !== 'RULE_MISSING').map((e) => e.message).sort(), theirMsgs, `${name}：訊息不同`);
    mine.teams.forEach((t) => {
      const g = theirs.teams.find((x) => x.team_id === t.team_id);
      const k = ['count_before', 'count_after', 'payroll_before', 'payroll_after', 'tier_before', 'tier_after', 'out_salary', 'in_salary', 'match_pct', 'match_limit', 'match_note'];
      assert.deepStrictEqual(k.map((x) => t[x]), k.map((x) => g[x]), `${name}：${t.abbr} 數字不同`);
    });
    assert.strictEqual(mine.teams.length, theirs.teams.length, `${name}：球隊數不同`);
    const warn = (list) => JSON.parse(JSON.stringify(list.filter((w) => /^RECEIVES_NOTHING/.test(w.code)).map((w) => w.message))).sort();
    assert.deepStrictEqual(warn(mine.warnings), warn(theirs.warnings), `${name}：稅線提示不同`);
  }
});

test('leaguePayroll：情境陣容的薪資、級距、距離各條線', async () => {
  const { store, sheets } = await loadStore();
  const R = T.rules(store);
  const rows = T.leaguePayroll(store, R, { state: T.scenarioState(store, 1) });
  assert.strictEqual(rows.length, 4);
  const by = (id) => rows.find((r) => r.team.id === id);
  const sum = (tid) => sheets.contracts.slice(1).filter((c) => c[2] === tid).reduce((s, c) => s + c[4], 0);
  assert.strictEqual(by(LAL).payroll, sum(LAL));            // 999 沒合約，不算錢
  assert.strictEqual(by(LAL).count, 15); assert.strictEqual(by(LAL).noSalary, 1);
  assert.strictEqual(by(LAL).players[by(LAL).players.length - 1].player_id, 999); // 沒合約排最後
  assert.strictEqual(by(MIA).tier, 'under_cap');
  assert.strictEqual(by(MIA).room.cap, 154647000 - sum(MIA));
  assert.strictEqual(by(DEN).tier, 'second_apron');
  assert.ok(by(DEN).room.second < 0);
  assert.strictEqual(by(LAL).tier, T.payrollTier(R, by(LAL).payroll)); // 跟交易檢查同一套
  const noRules = T.leaguePayroll(store, {}, { state: T.scenarioState(store, 1) });
  assert.strictEqual(noRules[0].room.cap, null); assert.strictEqual(noRules[0].tier, '');
});

test('toAssets / describeTrade', async () => {
  const { store } = await loadStore();
  const st = T.scenarioState(store, 1);
  const s = sel({ players: [100], picks: [] }, { players: [200], picks: [202605] });
  assert.deepStrictEqual(T.toAssets(s), [
    { player_id: 100, from_team_id: LAL, to_team_id: BOS },
    { player_id: 200, from_team_id: BOS, to_team_id: LAL },
    { pick_id: 202605, from_team_id: BOS, to_team_id: LAL },
  ]);
  assert.strictEqual(T.describeTrade(store, st, st.trades[0]), 'LAL → BOS：2026 第 1 輪 #3（原 LAL）；BOS → LAL：B Player1');
});

test('gasPost：網址空白、連不到、回傳不是 JSON、成功', async () => {
  await assert.rejects(() => T.gasPost('', {}), /還沒設定 Apps Script 網址/);
  await assert.rejects(() => T.gasPost('https://x', {}, async () => { throw new Error('Failed to fetch'); }), /連不到 Apps Script.*Failed to fetch/);
  await assert.rejects(() => T.gasPost('https://x', {}, async () => ({ text: async () => '<html>登入</html>' })), /不是 JSON/);
  let seen;
  const r = await T.gasPost('https://x/exec', { action: 'ping' }, async (u, o) => { seen = [u, o]; return { text: async () => '{"ok":true,"message":"pong"}' }; });
  assert.strictEqual(r.message, 'pong');
  assert.strictEqual(seen[1].headers['Content-Type'], 'text/plain;charset=utf-8'); // 簡單請求，不觸發預檢
  assert.strictEqual(seen[1].body, '{"action":"ping"}');
});

// 會卡住的 fetch：只有被 abort 才結束（模擬 Apps Script 不回）
const hanging = (calls) => (u, o) => { calls.push(JSON.parse(o.body).action); return new Promise((_, rej) => o.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); })); };

test('gasPost 逾時：寫入不自動重送，訊息提醒先確認有沒有寫進去', async () => {
  const calls = [], slow = [];
  await assert.rejects(() => T.gasPost('https://x/exec', { action: 'submitTrade' }, hanging(calls), { timeoutMs: 60, slowMs: 20, onSlow: (t) => slow.push(t) }),
    /沒有回應，不知道這次有沒有寫進去。系統不會自動重送/);
  assert.deepStrictEqual(calls, ['submitTrade'], '只送一次');
  assert.strictEqual(slow.length, 2);
  assert.ok(/還在等伺服器回應.*不會自動重送/.test(slow[0]), slow[0]);
  assert.strictEqual(slow[1], '', '結束時收掉提示');
  for (const a of ['createScenario', 'resetScenario', 'saveEdit', 'revertEdit', 'setTeam', 'testWrite']) {
    const c = [];
    await assert.rejects(() => T.gasPost('https://x/exec', { action: a }, hanging(c), { timeoutMs: 20, onSlow: () => {} }), /不會自動重送/, a);
    assert.strictEqual(c.length, 1, a);
  }
});

test('gasPost 逾時：只讀的 action（validateTrade）訊息不提寫入；快的請求不會出現慢提示', async () => {
  const calls = [];
  await assert.rejects(() => T.gasPost('https://x/exec', { action: 'validateTrade' }, hanging(calls), { timeoutMs: 30, onSlow: () => {} }),
    (e) => /沒有回應，請過一下再試一次/.test(e.message) && !/寫進去/.test(e.message));
  assert.strictEqual(calls.length, 1);
  const slow = [];
  await T.gasPost('https://x/exec', { action: 'ping' }, async () => ({ text: async () => '{"ok":true}' }), { slowMs: 50, onSlow: (t) => slow.push(t) });
  await new Promise((r) => setTimeout(r, 80));
  assert.deepStrictEqual(slow, []);
});

test('WRITE_ACTIONS 跟 gas/Code.gs 一致', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');
  const m = src.match(/const WRITE_ACTIONS = (\[[^\]]*\])/);
  assert.ok(m, 'Code.gs 找不到 WRITE_ACTIONS');
  assert.deepStrictEqual(T.WRITE_ACTIONS.slice().sort(), JSON.parse(m[1].replace(/'/g, '"')).sort());
});

(async () => {
  let pass = 0, fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 6).join('\n       ')); }
  }
  console.log(`\ntrade：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
