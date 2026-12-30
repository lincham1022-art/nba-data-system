/* 球員修改頁（web/edit.html）的可填範圍要跟後端 gas/Code.gs 一樣：node tests/edit.test.js */
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const page = read('web', 'edit.html'), gas = read('gas', 'Code.gs');
const pick = (src, name) => new Function(`return ${src.match(new RegExp(`const ${name} = ([\\s\\S]*?);\\r?\\n`))[1]}`)();
let ok = 0, bad = 0;
const test = (name, fn) => { try { fn(); ok++; console.log('  ok   ' + name); } catch (e) { bad++; console.log('  FAIL ' + name + '\n' + e.message); } };
test('能力數據範圍 = 後端', () => assert.deepStrictEqual(pick(page, 'RATING_RANGE'), pick(gas, 'RATING_RANGE')));
test('薪資上限 = 後端', () => assert.strictEqual(pick(page, 'MAX_SALARY'), pick(gas, 'MAX_SALARY')));
test('身高、體重、選秀年範圍 = 後端', () => {
  for (const [k, [lo, hi]] of Object.entries(pick(page, 'BIO_RANGE'))) assert.ok(gas.includes(`['${k}', ${lo}, ${hi},`), k);
});
console.log(`\nedit：${ok} 通過，${bad} 失敗`);
process.exit(bad ? 1 : 0);
