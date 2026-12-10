/*
 * 資料庫綱要（web/js/schema.js）：定義與 headers.json 一致、完整性檢查抓得到違規
 * 執行：node tests/schema.test.js
 */
const assert = require('assert');
const path = require('path');
const S = require(path.join(__dirname, '..', 'web', 'js', 'schema.js'));
const headers = require(path.join(__dirname, 'headers.json'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('schema 的欄位與 tests/headers.json（試算表第 1 列）一致', () => {
  for (const [name, cols] of Object.entries(headers)) {
    if (!S.TABLES[name]) continue;
    assert.deepStrictEqual(S.TABLES[name].colNames, cols, name);
  }
});

test('每個外鍵都指到存在的表與欄位；主鍵欄位都存在', () => {
  for (const t of Object.values(S.TABLES)) {
    for (const k of t.pk) assert.ok(t.colNames.includes(k), `${t.name}.${k}`);
    for (const [col, ref, refCol] of t.fk) {
      assert.ok(t.colNames.includes(col), `${t.name}.${col}`);
      assert.ok(S.TABLES[ref] && S.TABLES[ref].colNames.includes(refCol), `${t.name}.${col} -> ${ref}.${refCol}`);
    }
  }
});

test('integrity：PK 重複／空白、FK 不存在、CHECK、UNIQUE、跨賽季略過', () => {
  const data = {
    teams: [{ team_id: 1, abbr: 'A', conference: 'East' }, { team_id: 2, abbr: 'A', conference: 'North' }],
    players: [{ player_id: 10, height_cm: 200 }, { player_id: 10, height_cm: '' }, { player_id: '', height_cm: 300 }],
    contracts: [{ contract_id: 1, player_id: 10, team_id: 1, season_id: '2025-26', salary: 5 }, { contract_id: 2, player_id: 99, team_id: 1, season_id: '2025-26', salary: 0 }],
    seasons: [{ season_id: '2025-26', start_date: '2025-10-21', end_date: '' }],
    suspensions: [{ suspension_id: 1, player_id: 10, games_total: 1, games_served: 2, trigger_event_id: 5 }],
    discipline_events: [],
  };
  const res = S.integrity((n) => data[n] || null, (n) => (n === 'discipline_events' ? '2025-26' : '*'));
  const get = (table, label) => res.find((r) => r.table === table && r.label.includes(label));
  assert.strictEqual(get('teams', 'East').bad, 1);
  assert.strictEqual(get('teams', '(abbr)').bad, 2);
  assert.strictEqual(get('players', '主鍵').bad, 3);         // 兩列重複 + 一列空白
  assert.strictEqual(get('players', '身高').bad, 1);         // 空白不檢查、300 違規
  assert.strictEqual(get('contracts', 'player_id →').bad, 1);
  assert.deepStrictEqual(get('contracts', 'player_id →').samples, [99]);
  assert.strictEqual(get('contracts', '薪資').bad, 1);
  assert.strictEqual(get('seasons', '季末').bad, 0);         // 進行中的球季季末空白
  assert.strictEqual(get('suspensions', '已執行').bad, 1);
  assert.ok(get('suspensions', 'trigger_event_id').skipped); // 子表整表、父表只讀本季
  assert.ok(!res.some((r) => r.table === 'games'));           // 沒讀的表不檢查
});

let ok = 0, bad = 0;
for (const [name, fn] of tests) {
  try { fn(); ok++; console.log('  ok  ', name); } catch (e) { bad++; console.log('  FAIL', name, '\n      ', e.message); }
}
console.log(`\nschema：${ok} 通過，${bad} 失敗`);
process.exit(bad ? 1 : 0);
