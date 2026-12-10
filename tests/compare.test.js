/*
 * 球員比較（web/js/compare.js）：百分位、最佳值、網址參數、合格母體
 * 執行：node tests/compare.test.js
 */
const assert = require('assert');
const path = require('path');
const C = require(path.join(__dirname, '..', 'web', 'js', 'compare.js'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('percentile：最低 / 中間 / 最高 / 同分 / 空值', () => {
  const s = [1, 2, 3, 4];
  assert.strictEqual(C.percentile(s, 0), 0);
  assert.strictEqual(C.percentile(s, 5), 100);
  assert.strictEqual(C.percentile(s, 2.5), 50);
  assert.strictEqual(C.percentile([1, 2, 2, 3], 2), 50); // 同分取中間
  assert.strictEqual(C.percentile(s, null), null);
  assert.strictEqual(C.percentile([], 3), null);
});

test('best：高越好 / 低越好（失誤）/ 平手 / 只有一個值不標', () => {
  assert.deepStrictEqual(C.best([10, 30, 20], 'high'), [1]);
  assert.deepStrictEqual(C.best([3, 1.5, 2], 'low'), [1]);
  assert.deepStrictEqual(C.best([5, 5, 1], 'high'), [0, 1]);
  assert.deepStrictEqual(C.best([5, null], 'high'), []);
});

test('parseSlots / formatSlots：最多 4 個、不認得的賽季改成預設', () => {
  const S = ['2026-27', '2025-26'];
  const s = C.parseSlots('1:2025-26,2:1999-00,3:2026-27,4:2026-27,5:2026-27', S, '2026-27');
  assert.strictEqual(s.length, 4);
  assert.deepStrictEqual(s[1], { pid: 2, season: '2026-27' });
  assert.strictEqual(C.formatSlots(s), '1:2025-26,2:2026-27,3:2026-27,4:2026-27');
  assert.deepStrictEqual(C.parseSlots('', S, '2026-27'), []);
});

test('pool：出賽未達一半或場均不到 15 分鐘不算；radar 用同季母體算百分位', () => {
  const mk = (id, gp, min, pts) => ({ player_id: id, gp, per: { minutes: min, pts, reb: 5, ast: 5 }, ts_pct: 0.55 });
  const memo = {};
  const rows = [mk(1, 80, 30, 30), mk(2, 70, 25, 20), mk(3, 60, 20, 10), mk(4, 30, 35, 40), mk(5, 80, 10, 5)];
  const store = {
    season: '2025-26', _memo: (k, fn) => memo[k] || (memo[k] = fn()), allPlayerSeasons: () => rows,
    playerAdvanced: (pid) => [{ name: 'BPM', value: pid }],
  };
  const P = C.pool(store);
  assert.strictEqual(P.minGp, 40);
  assert.deepStrictEqual(P.rows.map((r) => r.player_id), [1, 2, 3]);
  const r = C.radar(store, Object.assign({}, rows[0], { bpm: 1 }));
  assert.strictEqual(r.find((d) => d.key === 'pts').pct, 83.3); // 3 人中最高 -> (2+3)/2/3
  assert.strictEqual(r.find((d) => d.key === 'bpm').pct, 16.7);
  const outsider = C.radar(store, Object.assign({}, rows[3], { bpm: 4 })); // 不在母體也能算（40 分 > 全部）
  assert.strictEqual(outsider.find((d) => d.key === 'pts').pct, 100);
});

(async () => {
  let pass = 0, fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  ok   ' + name); }
    catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 3).join('\n       ')); }
  }
  console.log(`\ncompare：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
