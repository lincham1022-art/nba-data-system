/*
 * 查詢引擎（web/js/query.js）：JOIN、WHERE、GROUP BY、HAVING、ORDER BY、LIMIT、SQL、CSV
 * 執行：node tests/query.test.js
 */
const assert = require('assert');
const path = require('path');
const Q = require(path.join(__dirname, '..', 'web', 'js', 'query.js'));

const DATA = {
  teams: [{ team_id: 1, abbr: 'BOS', name: 'Celtics' }, { team_id: 2, abbr: 'LAL', name: 'Lakers' }],
  players: [{ player_id: 10, first_name: 'Jay', last_name: 'Tatum', position: 'F' }, { player_id: 20, first_name: 'Le', last_name: 'James', position: 'F' },
    { player_id: 21, first_name: 'Aus', last_name: 'Reaves', position: 'G' }],
  games: [{ game_id: 100, game_date: '2025-10-21', home_team_id: 1, away_team_id: 2 }, { game_id: 101, game_date: '2025-10-23', home_team_id: 2, away_team_id: 1 }],
  player_game_stats: [
    { game_id: 100, player_id: 10, team_id: 1, pts: 30, minutes: 36, starter: true },
    { game_id: 100, player_id: 20, team_id: 2, pts: 25, minutes: 35, starter: true },
    { game_id: 100, player_id: 21, team_id: 2, pts: 10, minutes: 30, starter: false },
    { game_id: 101, player_id: 10, team_id: 1, pts: 42, minutes: 38, starter: true },
    { game_id: 101, player_id: 20, team_id: 2, pts: '', minutes: 0, starter: false },
    { game_id: 101, player_id: 99, team_id: 2, pts: 5, minutes: 10, starter: false }, // 99 不在 players -> JOIN 出來空白
  ],
};
const get = (t) => DATA[t] || [];

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('WHERE + LEFT JOIN + ORDER BY + LIMIT', () => {
  const r = Q.run({ from: 'player_game_stats', joins: ['player_id'], select: ['player_id.last_name', 'pts'],
    where: [{ col: 'pts', op: '>=', val: '10' }], order: [{ col: 'pts', dir: 'desc' }], limit: 2 }, get);
  assert.deepStrictEqual(r.rows.map((x) => x['player_id.last_name']), ['Tatum', 'Tatum']);
  assert.strictEqual(r.total, 4); assert.strictEqual(r.scanned, 6);
  assert.strictEqual(r.columns[0].label, '球員．姓');
  const j = Q.run({ from: 'player_game_stats', joins: ['player_id'], select: ['player_id', 'player_id.last_name'], where: [{ col: 'player_id', op: '=', val: '99' }] }, get);
  assert.strictEqual(j.rows[0]['player_id.last_name'], '');   // LEFT JOIN 對不到 -> 空白
});

test('WHERE：OR、包含、開頭、空白、是非、不分大小寫', () => {
  const n = (where, logic) => Q.run({ from: 'player_game_stats', joins: ['player_id'], where, logic }, get).total;
  assert.strictEqual(n([{ col: 'pts', op: '>', val: '40' }, { col: 'pts', op: '<', val: '6' }], 'or'), 2);
  assert.strictEqual(n([{ col: 'player_id.last_name', op: 'contains', val: 'AV' }]), 1);  // Reaves
  assert.strictEqual(n([{ col: 'player_id.last_name', op: 'starts', val: 'ja' }]), 2);
  assert.strictEqual(n([{ col: 'pts', op: 'empty', val: '' }]), 1);
  assert.strictEqual(n([{ col: 'starter', op: '=', val: '是' }]), 3);
  assert.strictEqual(n([{ col: 'player_id.last_name', op: '=', val: 'tatum' }]), 2);
  assert.strictEqual(n([{ col: 'pts', op: '!=', val: '30' }]), 4);                        // 空白不算
});

test('GROUP BY + 聚合 + HAVING + ORDER BY 聚合欄', () => {
  const r = Q.run({ from: 'player_game_stats', joins: ['team_id'], where: [{ col: 'minutes', op: '>', val: '0' }],
    group: ['team_id.abbr'], aggs: [{ fn: 'count' }, { fn: 'countd', col: 'player_id' }, { fn: 'sum', col: 'pts' }, { fn: 'avg', col: 'pts' }, { fn: 'max', col: 'pts' }],
    order: [{ col: 'sum(pts)', dir: 'asc' }] }, get);
  assert.deepStrictEqual(r.rows.map((x) => x['team_id.abbr']), ['LAL', 'BOS']);
  const lal = r.rows[0];
  assert.deepStrictEqual([lal['count(*)'], lal['countd(player_id)'], lal['sum(pts)'], lal['avg(pts)'], lal['max(pts)']], [3, 3, 40, 40 / 3, 25]);
  assert.strictEqual(r.columns.find((c) => c.key === 'countd(player_id)').label, '不重複數（球員）');
  const h = Q.run({ from: 'player_game_stats', group: ['player_id'], aggs: [{ fn: 'avg', col: 'pts' }],
    having: [{ col: 'avg(pts)', op: '>=', val: '25' }], order: [{ col: 'avg(pts)', dir: 'desc' }] }, get);
  assert.deepStrictEqual(h.rows.map((x) => x.player_id), [10, 20]); // 20 只有一場有得分（空白不算進平均）
  const all = Q.run({ from: 'player_game_stats', aggs: [{ fn: 'count' }] }, get);  // 只有聚合、沒有 group -> 一列
  assert.deepStrictEqual(all.rows, [{ 'count(*)': 6 }]);
});

test('ORDER BY：空白排最後（不論升降冪）、多個排序鍵', () => {
  const r = Q.run({ from: 'player_game_stats', select: ['player_id', 'pts'], order: [{ col: 'pts', dir: 'desc' }] }, get);
  assert.strictEqual(r.rows[r.rows.length - 1].pts, '');
  const r2 = Q.run({ from: 'player_game_stats', select: ['team_id', 'pts'], order: [{ col: 'team_id', dir: 'asc' }, { col: 'pts', dir: 'desc' }] }, get);
  assert.deepStrictEqual(r2.rows.map((x) => x.pts), [42, 30, 25, 10, 5, '']);
});

test('toSQL：JOIN 別名、球季條件、OR 加括號、HAVING 用聚合、LIKE、IS NULL', () => {
  const sql = Q.toSQL({ from: 'player_game_stats', joins: ['player_id', 'team_id'], where: [{ col: 'pts', op: '>=', val: '30' }, { col: 'player_id.last_name', op: 'contains', val: "O'N" }], logic: 'or',
    group: ['team_id.abbr'], aggs: [{ fn: 'avg', col: 'pts' }, { fn: 'countd', col: 'player_id' }], having: [{ col: 'avg(pts)', op: '>', val: '20' }],
    order: [{ col: 'avg(pts)', dir: 'desc' }], limit: 10 }, '2025-26');
  assert.ok(sql.includes('LEFT JOIN players AS player ON t.player_id = player.player_id'), sql);
  assert.ok(sql.includes('LEFT JOIN teams AS team ON t.team_id = team.team_id'));
  assert.ok(sql.includes("WHERE t.season_id = '2025-26' AND (t.pts >= 30 OR player.last_name LIKE '%O''N%')"), sql);
  assert.ok(sql.includes('GROUP BY team.abbr'));
  assert.ok(sql.includes('COUNT(DISTINCT t.player_id)'));
  assert.ok(sql.includes('HAVING AVG(t.pts) > 20'), sql);
  assert.ok(sql.includes('ORDER BY "avg(pts)" DESC') && sql.trim().endsWith('LIMIT 10;'));
  assert.ok(Q.toSQL({ from: 'injuries', where: [{ col: 'resolved_date', op: 'empty' }] }, '2025-26').includes('WHERE t.resolved_date IS NULL')); // injuries 不分季
});

test('toCSV：BOM、引號跳脫、是非、中文標題', () => {
  const csv = Q.toCSV([{ key: 'a', label: '名稱' }, { key: 'b', label: 'B' }], [{ a: 'x,"y"', b: true }, { a: '', b: 3 }]);
  assert.ok(csv.startsWith('﻿名稱,B\r\n'));
  assert.ok(csv.includes('"x,""y""",TRUE'));
  assert.ok(csv.endsWith(',3'));
});

test('範例查詢都能執行', () => {
  for (const e of Q.EXAMPLES) {
    const r = Q.run(e.spec, get);
    assert.ok(Array.isArray(r.rows), e.name);
    assert.ok(Q.toSQL(e.spec, '2025-26').startsWith('SELECT'), e.name);
  }
});

test('數字欄條件值空白：不符合（不能被當成 0）', () => {
  const r = Q.run({ from: 'player_game_stats', where: [{ col: 'pts', op: '>=', val: '' }] }, get);
  assert.strictEqual(r.total, 0);
  const r2 = Q.run({ from: 'player_game_stats', where: [{ col: 'pts', op: '>=', val: '  ' }] }, get);
  assert.strictEqual(r2.total, 0);
});

test('toSQL：數字欄的值不是數字時標成 ?，不假裝成字串比較', () => {
  const s = (val) => Q.toSQL({ from: 'player_game_stats', where: [{ col: 'pts', op: '>=', val }] });
  assert.ok(s('30').includes('t.pts >= 30'));
  assert.ok(s('').includes('t.pts >= ? /* 值空白，不會執行 */'));
  assert.ok(s('   ').includes('值空白'));
  assert.ok(s('abc').includes(`t.pts >= ? /* 「abc」不是數字，不會執行 */`));
  assert.ok(s('1e400').includes('不是數字'));
  assert.ok(!s('x*/ DROP').includes('x*/'), '註解不能被提前關掉');
});

test('parseLimit：空白／0 = 全部；負數、小數、文字不行', () => {
  assert.deepStrictEqual(Q.parseLimit(''), { ok: true, value: 0 });
  assert.deepStrictEqual(Q.parseLimit('0'), { ok: true, value: 0 });
  assert.deepStrictEqual(Q.parseLimit(' 25 '), { ok: true, value: 25 });
  assert.deepStrictEqual(Q.parseLimit(100), { ok: true, value: 100 });
  for (const v of ['-5', '2.5', 'abc', 'Infinity', '1e400']) assert.strictEqual(Q.parseLimit(v).ok, false, v);
});

test('problems：數字欄（含聚合）填空白或非數字會被抓出來；是空白、文字欄不算', () => {
  const p = Q.problems({ from: 'player_game_stats', joins: ['player_id'],
    where: [{ col: 'pts', op: '>=', val: '' }, { col: 'pts', op: '>', val: 'abc' }, { col: 'pts', op: 'empty', val: '' },
      { col: 'pts', op: '>', val: '5' }, { col: 'player_id.last_name', op: '=', val: '' }, { col: 'minutes', op: '<', val: '1e400' }],
    group: ['team_id'], aggs: [{ fn: 'avg', col: 'pts' }], having: [{ col: 'avg(pts)', op: '>=', val: 'x' }] });
  assert.deepStrictEqual(p.map((x) => `${x.kind}${x.i}`), ['where0', 'where1', 'where5', 'having0']);
  assert.ok(p[0].message.includes('不能空白') && p[1].message.includes('不是數字'));
  assert.deepStrictEqual(Q.problems(Q.EXAMPLES[0].spec), []);
});

test('normalize：壞掉／舊版的網址查詢', () => {
  for (const raw of [null, [], 'x', 5, {}, { from: 'nope' }, { from: '__proto__' }, { from: 'constructor' }, { from: ['players'] }]) {
    assert.strictEqual(Q.normalize(raw), null, JSON.stringify(raw));
  }
  // 只有 from（舊版、手改）-> 補齊所有欄位，可以執行
  const a = Q.normalize({ from: 'players' });
  assert.deepStrictEqual(a.dropped, []);
  assert.deepStrictEqual(Object.keys(a.spec).sort(), ['aggs', 'from', 'group', 'having', 'joins', 'limit', 'logic', 'order', 'select', 'where']);
  assert.ok(Array.isArray(Q.run(a.spec, get).rows));
  // 不存在的欄位、運算子、JOIN、聚合 -> 拿掉並回報
  const b = Q.normalize({ from: 'player_game_stats', joins: ['player_id', 'nope', 7], select: ['pts', 'zzz', 'player_id.last_name'],
    where: [{ col: 'pts', op: '>=', val: 40 }, { col: 'zzz', op: '=', val: 1 }, { col: 'pts', op: 'evil', val: 1 }, 'x'],
    order: [{ col: 'pts', dir: 'sideways' }], limit: '2.5', logic: 'xor' });
  assert.deepStrictEqual(b.spec.joins, ['player_id']);
  assert.deepStrictEqual(b.spec.select, ['pts', 'player_id.last_name']);
  assert.deepStrictEqual(b.spec.where, [{ col: 'pts', op: '>=', val: '40' }]);
  assert.deepStrictEqual(b.spec.order, [{ col: 'pts', dir: 'asc' }]);
  assert.strictEqual(b.spec.limit, 100);
  assert.strictEqual(b.spec.logic, 'and');
  assert.strictEqual(b.dropped.length, 7, b.dropped.join(' | '));
  // 欄位不是陣列也不會炸
  const c = Q.normalize({ from: 'players', select: 'pts', where: { col: 'x' } });
  assert.deepStrictEqual([c.spec.select, c.spec.where], [[], []]);
  // 範例原封不動
  for (const e of Q.EXAMPLES) assert.deepStrictEqual(Q.normalize(e.spec).dropped, [], e.name);
});

let ok = 0, bad = 0;
for (const [name, fn] of tests) {
  try { fn(); ok++; console.log('  ok  ', name); } catch (e) { bad++; console.log('  FAIL', name, '\n      ', e.message); }
}
console.log(`\nquery：${ok} 通過，${bad} 失敗`);
process.exit(bad ? 1 : 0);
