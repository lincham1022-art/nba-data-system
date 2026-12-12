const { api, ss, ctx } = require('./harness.js');
const S = n => ss.getSheetByName(n);
const add = (n, rows) => rows.forEach(r => S(n).data.push(r));
const post = (o) => JSON.parse(api.doPost({ postData: { contents: typeof o === 'string' ? o : JSON.stringify(o) } }).s);
const snap = () => JSON.stringify(ss.sheets.map(s => [s.name, s.data.filter(r=>r.some(v=>v!==''))]));
let fails = 0; const expect = (label, cond, extra='') => { console.log((cond ? 'OK   ' : 'FAIL ') + label + (extra ? '  ' + extra : '')); if (!cond) fails++; };
const A = 1610612747, B = 1610612738;

console.log('--- runSelfTest'); const st = api.runSelfTest(); expect('self tests all OK', st.every(s => s.startsWith('OK')));

add('teams', [[A, 'Lakers', 'LAL', 'Los Angeles', 'West', 'Pacific'], [B, 'Celtics', 'BOS', 'Boston', 'East', 'Atlantic']]);
add('seasons', [['2025-26', '2025-10-21', '2026-04-12', 154647000]]);
for (let i = 0; i < 14; i++) {
  add('players', [[100 + i, 'A', 'Player' + i, 'G', 200, 100, '', 2020, 'USA'], [200 + i, 'B', 'Player' + i, 'F', 200, 100, '', 2020, 'USA']]);
  add('roster_stints', [[i * 2 + 1, 100 + i, A, '2025-10-21', '', 'OTHER', ''], [i * 2 + 2, 200 + i, B, '2025-10-21', '', 'OTHER', '']]);
  add('contracts', [[i * 2 + 1, 100 + i, A, '2025-26', i ? 10e6 : 40e6], [i * 2 + 2, 200 + i, B, '2025-26', i ? 10e6 : 35e6]]);
}
add('roster_stints', [[99, 150, A, '2025-10-21', '2025-12-01', 'OTHER', 'WAIVE']]); // 已離隊，不該被複製
add('draft_picks', [[202601, 2026, 1, A, A, ''], [202602, 2026, 1, B, B, '']]); // pick_id = 年份*100+順位（2026 選秀在 2025-26 還能交易）
[['ROSTER_MIN',13],['ROSTER_MAX',15],['SALARY_MATCH_PCT',125],['TECH_SUSPENSION',16],['FLAGRANT_SUSPENSION',6]].forEach(([k,v]) => add('league_rules', [['2025-26', k, 'Regular', v, '']]));
add('injuries', [[1, 200, '2026-02-01', 'Ankle', 'out', '2026-03-01', '']]);
for (let i = 0; i < 15; i++) add('discipline_events', [[i + 1, 200, 22500001 + i, '2025-26', 'Regular', 'technical', 0, i === 14, '2026-01-0' + (i % 9 + 1)]]);

console.log('--- ping / bad json / unknown');
expect('ping', post({ action: 'ping' }).message === 'pong');
expect('GET ping', JSON.parse(api.doGet({ parameter: {} }).s).ok);
expect('bad json', post('{oops').error === 'BAD_JSON');
expect('unknown action', post({ action: 'nope' }).error === 'UNKNOWN_ACTION');
ctx.setup ? 0 : 0;
let r = post({ action: 'testWrite', message: 'hello', client: 'node' });
expect('testWrite', r.ok && S('_api_test').getLastRow() === 2, JSON.stringify(r));

console.log('--- createScenario');
r = post({ action: 'createScenario', name: '交易截止後', base_date: '2026-02-10' });
expect('scenario created with 28 players (waived one excluded)', r.ok && r.players === 28, JSON.stringify(r));
const sid = r.scenario_id;

console.log('--- validate (dry run) does not write');
let before = snap();
r = post({ action: 'validateTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }] });
expect('validate passes, with injury + near-tech warnings', r.ok && r.passed && r.warnings.some(w=>w.code==='INJURED') && r.warnings.some(w=>w.code==='NEAR_TECH'), r.warnings.map(w=>w.message).join(' | '));
expect('rescinded tech excluded (14 counted)', r.warnings.some(w => w.message.includes('14 次')));
expect('dry run wrote nothing', snap() === before);

console.log('--- submit legal');
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }, { pick_id: 202602, from_team_id: B, to_team_id: A }] });
expect('approved', r.ok && r.status === 'approved', r.summary);
const sr = S('scenario_rosters').data.slice(1);
expect('scenario_rosters updated', sr.find(x => x[1] === 100)[2] === B && sr.find(x => x[1] === 200)[2] === A);
expect('real roster_stints untouched', S('roster_stints').data.find(x => x[1] === 100)[2] === A);
expect('trades/assets/log written', S('trades').getLastRow() === 2 && S('trade_assets').getLastRow() === 4 && S('trade_log').getLastRow() === 2);
expect('metadata has trades row', S('metadata').data.some(x => x[0] === 'trades'));
console.log('     trades row:', JSON.stringify(S('trades').data[1]));

console.log('--- submit illegal (player already moved, pick re-trade, salary)');
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { pick_id: 202602, from_team_id: B, to_team_id: A }] });
expect('rejected PLAYER_NOT_ON_TEAM + PICK_NOT_OWNED', r.status === 'rejected' && ['PLAYER_NOT_ON_TEAM','PICK_NOT_OWNED'].every(c => r.errors.some(e => e.code === c)), r.errors.map(e=>e.code).join(','));
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 101, from_team_id: A, to_team_id: B }, { player_id: 100, from_team_id: B, to_team_id: A }] });
expect('rejected SALARY_MATCH', r.status === 'rejected' && r.errors.some(e => e.code === 'SALARY_MATCH'), r.errors.map(e=>e.message).join(' | '));
expect('rejected trade logged, roster unchanged', S('trade_log').data[S('trade_log').getLastRow()-1][2] === 'rejected' && S('scenario_rosters').data.find(x => x[1] === 101)[2] === A);

console.log('--- simulated failure: batchUpdate (atomic)');
before = snap();
r = post({ action: 'submitTrade', scenario_id: sid, simulateFailure: true, assets: [{ player_id: 101, from_team_id: A, to_team_id: B }, { player_id: 201, from_team_id: B, to_team_id: A }] });
expect('error WRITE_FAILED_ATOMIC', r.error === 'WRITE_FAILED_ATOMIC', r.message);
expect('nothing written', snap() === before);

console.log('--- simulated failure: sequential + compensation');
const saved = ctx.Sheets; ctx.Sheets = undefined;
before = snap();
r = post({ action: 'submitTrade', scenario_id: sid, simulateFailure: true, assets: [{ player_id: 101, from_team_id: A, to_team_id: B }, { player_id: 201, from_team_id: B, to_team_id: A }] });
expect('error WRITE_FAILED_COMPENSATED', r.error === 'WRITE_FAILED_COMPENSATED', r.message);
expect('state restored', snap() === before);
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 101, from_team_id: A, to_team_id: B }, { player_id: 201, from_team_id: B, to_team_id: A }] });
expect('sequential mode approves normally', r.status === 'approved');
ctx.Sheets = saved;

console.log('--- resetScenario');
r = post({ action: 'resetScenario', scenario_id: sid });
expect('reset ok', r.ok && r.removed_trades === 4, JSON.stringify(r));
const sr2 = S('scenario_rosters').data.slice(1).filter(x => x[0] === sid);
expect('roster restored to real', sr2.length === 28 && sr2.find(x => x[1] === 100)[2] === A && sr2.find(x => x[1] === 101)[2] === A);
expect('scenario trades removed', S('trades').getLastRow() === 1 && S('trade_assets').getLastRow() === 1 && S('trade_log').getLastRow() === 1);
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }, { pick_id: 202602, from_team_id: B, to_team_id: A }] });
expect('same trade approves again after reset', r.status === 'approved');

console.log('--- 情境修改（傷病、犯規）');
add('games', [[22500001, '2025-26', '2026-01-01', A, B, 100, 90, '', '', '', '', '', '', '', '', '', '', 'Regular'], [22400001, '2024-25', '2025-01-01', A, B, 100, 90, '', '', '', '', '', '', '', '', '', '', 'Regular']]);
r = post({ action: 'createScenario', name: '修改測試', base_date: '2026-02-10' });
const sid2 = r.scenario_id;
const tradeAB = [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }];
const codes = (x) => (x.warnings || []).map((w) => w.code);
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('新情境：200 受傷提示還在', codes(r).includes('INJURED'));
const realInj = JSON.stringify(S('injuries').data);
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'injuries', op: 'delete', base_id: 1, note: '其實沒受傷' });
expect('刪除真實傷病 -> 寫一列 delete', r.ok && r.op === 'delete' && r.mode === 'append' && S('scenario_injuries').getLastRow() === 2, JSON.stringify(r));
expect('真實 injuries 沒被動到', JSON.stringify(S('injuries').data) === realInj);
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('這個情境的交易檢查不再提示受傷', !codes(r).includes('INJURED'), codes(r).join(','));
r = post({ action: 'validateTrade', scenario_id: sid, assets: [{ player_id: 201, from_team_id: B, to_team_id: A }, { player_id: 101, from_team_id: A, to_team_id: B }] });
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'injuries', op: 'add', fields: { player_id: 100, reported_date: '2026-02-05', body_part: 'Left Hamstring', status: 'out' } });
const addId = r.edit_id;
expect('新增傷病', r.ok && r.op === 'add', JSON.stringify(r));
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('換到 100 的 BOS 收到受傷提示（情境新增的傷）', r.warnings.some((w) => w.code === 'INJURED' && w.message.includes('Hamstring')), codes(r).join(','));
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'injuries', op: 'update', edit_id: addId, fields: { resolved_date: '2026-02-08' } });
expect('修改情境新增的傷：同一列覆寫', r.ok && r.mode === 'replace' && r.op === 'add' && S('scenario_injuries').getLastRow() === 3);
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('2-08 已回歸 -> base_date 2-10 不再提示', !codes(r).includes('INJURED'));

before = snap();
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'injuries', op: 'add', fields: { player_id: 100, reported_date: '2026-02-05', body_part: 'Foot', status: 'out', resolved_date: '2026-02-01' } });
expect('不合法（回歸日早於回報日）-> 擋下、沒寫入', !r.ok && r.error === 'EDIT_REJECTED' && snap() === before, r.message);
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'discipline', op: 'add', fields: { player_id: 200, game_id: 22400001, event_type: 'technical' } });
expect('別季的比賽 -> 擋下', !r.ok && r.detail.errors[0].code === 'GAME_OTHER_SEASON', r.message);

r = post({ action: 'saveEdit', scenario_id: sid2, table: 'discipline', op: 'add', fields: { player_id: 200, game_id: 22500001, event_type: 'technical' } });
expect('新增技術犯規', r.ok && S('scenario_discipline').getLastRow() === 2, JSON.stringify(r));
const drow = S('scenario_discipline').data[1];
expect('日期、賽別、點數由後端依比賽填', drow[7] === 'Regular' && drow[9] === 0 && drow[10] === false && drow[11] instanceof Date, JSON.stringify(drow));
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('技術犯規累積 14 -> 15', r.warnings.some((w) => w.code === 'NEAR_TECH' && w.message.includes('15 次')), r.warnings.map((w) => w.message).join(' | '));
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'discipline', op: 'update', base_id: 1, fields: { rescinded: true } });
expect('撤銷一次真實的技術犯規', r.ok && r.op === 'update');
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('撤銷後 15 -> 14', r.warnings.some((w) => w.code === 'NEAR_TECH' && w.message.includes('14 次')), r.warnings.map((w) => w.message).join(' | '));

before = snap();
r = post({ action: 'saveEdit', scenario_id: sid2, table: 'injuries', op: 'delete', edit_id: addId, simulateFailure: true });
expect('修改也走 batchUpdate：失敗整批不套用', r.error === 'WRITE_FAILED_ATOMIC' && snap() === before, r.message);

r = post({ action: 'revertEdit', scenario_id: sid2, table: 'injuries', edit_id: 1 });
expect('還原「刪除 200 的傷」', r.ok && r.reverted === 'delete');
r = post({ action: 'validateTrade', scenario_id: sid2, assets: tradeAB });
expect('還原後受傷提示回來', codes(r).includes('INJURED'));
r = post({ action: 'revertEdit', scenario_id: sid2, table: 'injuries', edit_id: 999 });
expect('還原不存在的修改 -> EDIT_NOT_FOUND', r.error === 'EDIT_NOT_FOUND');
r = post({ action: 'saveEdit', scenario_id: sid, table: 'injuries', op: 'add', fields: { player_id: 101, reported_date: '2026-02-01', body_part: 'Wrist', status: 'out' } });
expect('另一個情境的修改', r.ok);
r = post({ action: 'resetScenario', scenario_id: sid2 });
expect('一鍵重置連同修改一起清掉', r.ok && r.removed_edits === 3, JSON.stringify(r));
expect('只清自己情境的修改', S('scenario_injuries').data.slice(1).filter((x) => x[0] !== '').every((x) => x[1] === sid) && S('scenario_discipline').getLastRow() === 1);
expect('metadata 有修改表的版本', ['scenario_injuries', 'scenario_discipline'].every((t) => S('metadata').data.some((x) => x[0] === t)));

console.log('--- 球員修改沙盒（F5）');
r = post({ action: 'createScenario', name: '2K 測試', base_date: '2026-02-10' });
const sid3 = r.scenario_id;
const realPlayers = JSON.stringify(S('players').data), realContracts = JSON.stringify(S('contracts').data);
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'players', op: 'update', base_id: 100, fields: { first_name: 'Super', height_cm: 221, position: 'c' } });
expect('改真實球員名字、身高', r.ok && r.op === 'update', JSON.stringify(r));
expect('真實 players 沒被動到', JSON.stringify(S('players').data) === realPlayers);
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'players', op: 'delete', base_id: 100 });
expect('真實球員不能刪', r.error === 'EDIT_REJECTED' && r.detail.errors[0].code === 'CANNOT_DELETE_REAL');
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'players', op: 'add', fields: { first_name: 'Rookie', last_name: 'Chen', position: 'G', height_cm: 193 } });
const newPid = r.player_id;
expect('自創球員 -> id = -edit_id', r.ok && newPid === -r.edit_id && newPid < 0, JSON.stringify(r));
r = post({ action: 'setTeam', scenario_id: sid3, player_id: newPid, team_id: A });
expect('自創球員加入 LAL（新增 scenario_rosters 列）', r.ok && r.to_team_id === A && r.team_count === 15, JSON.stringify(r));
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'contracts', op: 'add', fields: { player_id: newPid, team_id: A, salary: 5000000 } });
expect('自創球員簽約', r.ok && r.op === 'add', JSON.stringify(r));
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'contracts', op: 'add', fields: { player_id: newPid, team_id: A, salary: 6000000 } });
expect('同季第二份合約 -> 擋下', r.error === 'EDIT_REJECTED' && r.detail.errors[0].code === 'DUPLICATE_CONTRACT', r.message);
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'ratings', op: 'update', base_id: newPid, fields: { pts: 28.5, bpm: 6.2, fg_pct: 0.51 } });
expect('自創球員能力數據', r.ok && S('scenario_ratings').data[1][4] === newPid && S('scenario_ratings').data[1][5] === '2025-26', JSON.stringify(S('scenario_ratings').data[1]));
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'ratings', op: 'update', base_id: 100, fields: { pts: 99 } });
expect('能力數據超出範圍 -> 擋下', r.error === 'EDIT_REJECTED' && r.detail.errors[0].code === 'BAD_RATING');
r = post({ action: 'setTeam', scenario_id: sid3, player_id: 201, team_id: A });
expect('直接換隊（不走交易規則）：201 -> LAL', r.ok && r.from_team_id === B && r.to_team_id === A && r.team_count === 16);
expect('scenario_rosters 改成 LAL', S('scenario_rosters').data.some((x) => x[0] === sid3 && x[1] === 201 && x[2] === A));
r = post({ action: 'setTeam', scenario_id: sid3, player_id: 202, team_id: '' });
expect('釋出 202（球隊空白）', r.ok && r.to_team_id === '' && S('scenario_rosters').data.some((x) => x[0] === sid3 && x[1] === 202 && x[2] === ''));
r = post({ action: 'setTeam', scenario_id: sid3, player_id: 999, team_id: A });
expect('換隊：球員不存在', r.error === 'PLAYER_NOT_FOUND');
// 改薪資影響交易：101（10M）薪資改成 45M -> 換 201（10M）超過 125% 配對
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'contracts', op: 'update', base_id: 3, fields: { salary: 45000000 } });
expect('改真實合約薪資（101 -> 45M）', r.ok, JSON.stringify(r));
expect('真實 contracts 沒被動到', JSON.stringify(S('contracts').data) === realContracts);
r = post({ action: 'validateTrade', scenario_id: sid3, assets: [{ player_id: 101, from_team_id: A, to_team_id: B }, { player_id: 203, from_team_id: B, to_team_id: A }] });
expect('交易檢查用情境裡的薪資（換入 45M 超過 125% 配對）', r.errors.some((e) => e.message.includes('$45,000,000')), JSON.stringify(r.errors.concat(r.warnings).map((e) => e.message)).slice(0, 300));
r = post({ action: 'validateTrade', scenario_id: sid3, assets: [{ player_id: newPid, from_team_id: A, to_team_id: B }, { player_id: 204, from_team_id: B, to_team_id: A }] });
expect('自創球員可以被交易（有名字、有薪資）', !r.errors.some((e) => e.code === 'PLAYER_NOT_FOUND' || e.code === 'NOT_ON_TEAM'), JSON.stringify(r.errors));
r = post({ action: 'saveEdit', scenario_id: sid3, table: 'players', op: 'delete', edit_id: -newPid });
expect('刪除自創球員', r.ok && r.mode === 'remove');
expect('他的陣容、合約、能力數據一起清掉', !S('scenario_rosters').data.some((x) => x[1] === newPid) && !S('scenario_contracts').data.some((x) => x[4] === newPid) && !S('scenario_ratings').data.some((x) => x[4] === newPid));
r = post({ action: 'resetScenario', scenario_id: sid3 });
expect('重置清掉球員、合約、能力數據修改', r.ok && r.removed_edits === 2 && S('scenario_players').getLastRow() === 1 && S('scenario_contracts').getLastRow() === 1, JSON.stringify(r));
expect('重置後 201 回到 BOS、202 回來', S('scenario_rosters').data.some((x) => x[0] === sid3 && x[1] === 201 && x[2] === B) && S('scenario_rosters').data.some((x) => x[0] === sid3 && x[1] === 202 && x[2] === B));

console.log('--- missing rules');
S('league_rules').data = S('league_rules').data.slice(0, 1);
r = post({ action: 'validateTrade', scenario_id: sid, assets: [{ player_id: 102, from_team_id: A, to_team_id: B }] });
expect('RULE_MISSING reported', r.errors.some(e => e.code === 'RULE_MISSING'));
console.log('--- batchGet（網頁代讀）與寫入密碼');
const a1 = (rg) => { const m = /^'((?:[^']|'')+)'(?:!(\d+):(\d+))?$/.exec(rg); if (!m) throw new Error('Unable to parse range: ' + rg);
  const sh = S(m[1].replace(/''/g, "'")); if (!sh) throw new Error('Unable to parse range: ' + rg);
  const rows = sh.data.filter((x) => x.some((v) => v !== '' && v !== null && v !== undefined));
  return m[2] ? rows.slice(Number(m[2]) - 1, Number(m[3])) : rows; };
ctx.Sheets.Spreadsheets.Values = { batchGet: (id, o) => ({ valueRanges: o.ranges.map((rg) => { const v = a1(rg); return v.length ? { values: v } : {}; }) }) };
r = post({ action: 'batchGet', ranges: ["'teams'", "'teams'!1:1", "'teams'!2:2"] });
expect('batchGet 回傳格式同 Sheets API', r.ok && r.valueRanges.length === 3 && r.valueRanges[0].values.length === 3 && r.valueRanges[1].values[0][0] === 'team_id' && r.valueRanges[2].values[0][0] === A, JSON.stringify(r).slice(0, 200));
r = post({ action: 'batchGet', ranges: ["'沒有這張'"] });
expect('batchGet 找不到分頁 -> NO_SHEET', !r.ok && r.error === 'NO_SHEET', JSON.stringify(r));
expect('batchGet ranges 空 -> BAD_REQUEST', post({ action: 'batchGet' }).error === 'BAD_REQUEST');
let props = { WRITE_KEY: 'k123' };
ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) };
before = snap();
r = post({ action: 'testWrite', message: 'no key' });
expect('設了 WRITE_KEY：沒帶密碼的寫入被擋、沒寫入', !r.ok && r.error === 'WRITE_KEY' && snap() === before, JSON.stringify(r));
r = post({ action: 'setTeam', scenario_id: sid, player_id: 100, team_id: B, writeKey: 'wrong' });
expect('setTeam 也要密碼', !r.ok && r.error === 'WRITE_KEY');
r = post({ action: 'testWrite', message: 'with key', writeKey: 'k123' });
expect('帶對的密碼可以寫', r.ok, JSON.stringify(r));
expect('讀取不用密碼', post({ action: 'batchGet', ranges: ["'teams'"] }).ok && post({ action: 'ping' }).writeKey === true);
props = {};
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
