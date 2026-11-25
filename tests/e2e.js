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
add('draft_picks', [[1, 2026, 1, A, A], [2, 2026, 2, B, B]]);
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
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }, { pick_id: 2, from_team_id: B, to_team_id: A }] });
expect('approved', r.ok && r.status === 'approved', r.summary);
const sr = S('scenario_rosters').data.slice(1);
expect('scenario_rosters updated', sr.find(x => x[1] === 100)[2] === B && sr.find(x => x[1] === 200)[2] === A);
expect('real roster_stints untouched', S('roster_stints').data.find(x => x[1] === 100)[2] === A);
expect('trades/assets/log written', S('trades').getLastRow() === 2 && S('trade_assets').getLastRow() === 4 && S('trade_log').getLastRow() === 2);
expect('metadata has trades row', S('metadata').data.some(x => x[0] === 'trades'));
console.log('     trades row:', JSON.stringify(S('trades').data[1]));

console.log('--- submit illegal (player already moved, pick re-trade, salary)');
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { pick_id: 2, from_team_id: B, to_team_id: A }] });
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
r = post({ action: 'submitTrade', scenario_id: sid, assets: [{ player_id: 100, from_team_id: A, to_team_id: B }, { player_id: 200, from_team_id: B, to_team_id: A }, { pick_id: 2, from_team_id: B, to_team_id: A }] });
expect('same trade approves again after reset', r.status === 'approved');

console.log('--- missing rules');
S('league_rules').data = S('league_rules').data.slice(0, 1);
r = post({ action: 'validateTrade', scenario_id: sid, assets: [{ player_id: 102, from_team_id: A, to_team_id: B }] });
expect('RULE_MISSING reported', r.errors.some(e => e.code === 'RULE_MISSING'));
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
