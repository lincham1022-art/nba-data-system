/*
 * 驗證修正：#1 新情境名稱／日期、#2 雙擊不算確認（trade + status 的 bindConfirm）、#5 狀態看板表單被擋下後保留輸入
 * node verify_fixes.js -> 每項 PASS/FAIL，最後印總數；失敗時 exit code 1
 */
const L = require('./lib');
let fails = 0;
const expect = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const go = async (page, p) => { await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' }); return L.ready(page); };
// 等寫入 + 重讀表都結束：模擬交易看「建立情境」按鈕恢復可按；狀態看板看「寫入中…」消失
const idle = (page) => page.waitForFunction(() => {
  const b = document.getElementById('btn-create'); if (b) return !b.disabled;
  return !/寫入中/.test((document.getElementById('content') || {}).innerText || '');
}, null, { timeout: 20000 }).then(() => L.sleep(200));
const calls = (gas, a) => gas.log.filter((x) => x.action === a);
const last = (gas, a) => { const c = calls(gas, a); return c.length ? JSON.parse(c[c.length - 1].body) : null; };
const noErr = (rec, label) => expect(`${label}：沒有 JS 錯誤`, !rec.pageerror.length && !rec.console.some((m) => /\[error\]/.test(m) && !/status of 404/.test(m)), rec.pageerror.concat(rec.console).join(' | ').slice(0, 200));

(async () => {
  const server = await L.startServer(); const browser = await L.launch();
  try {
    console.log('--- #1 模擬交易：新情境名稱與日期');
    { const { ctx, page, rec, gas } = await L.open(browser, { gasDelay: 800 });
      await go(page, 'trade.html?sid=5');
      await page.click('#n-name', { clickCount: 3 }); await page.keyboard.type(`湖人<b>測試</b>'"&`);
      await page.fill('#n-date', '2025-10-23');
      await page.click('#btn-create'); await L.sleep(200);
      expect('建立中：輸入框沒有被蓋回預設值', await page.inputValue('#n-name') === `湖人<b>測試</b>'"&`, await page.inputValue('#n-name'));
      await L.sleep(100); await idle(page);
      const b = last(gas, 'createScenario');
      expect('後端收到打的名稱', b && b.name === `湖人<b>測試</b>'"&`, JSON.stringify(b));
      expect('後端收到選的日期', b && b.base_date === '2025-10-23');
      expect('成功後表單回到預設名稱', await page.inputValue('#n-name') === '交易截止後');
      expect('成功訊息顯示新名稱（有跳脫）', /已建立情境 #7「湖人<b>測試<\/b>'"&」/.test(await L.text(page)) && !(await page.locator('#content b:text("測試")').count()));
      // 失敗：範圍外日期 -> 後端 EMPTY_ROSTER，輸入要留著
      await page.fill('#n-name', '範圍外'); await page.fill('#n-date', '1990-01-01');
      await page.click('#btn-create'); await L.sleep(100); await idle(page);
      expect('範圍外日期送到後端', (last(gas, 'createScenario') || {}).base_date === '1990-01-01');
      expect('後端錯誤有顯示', /EMPTY_ROSTER/.test(await L.text(page)));
      expect('失敗後輸入保留', await page.inputValue('#n-name') === '範圍外' && await page.inputValue('#n-date') === '1990-01-01');
      // 空白名稱 -> 後端給預設「情境 yyyy-mm-dd」
      await page.fill('#n-name', ''); await page.fill('#n-date', '2025-10-23');
      await page.click('#btn-create'); await L.sleep(100); await idle(page);
      expect('空白名稱照送，後端自動命名', (last(gas, 'createScenario') || {}).name === '' && /已建立情境 #8「情境 2025-10-23」/.test(await L.text(page)));
      noErr(rec, '#1');
      await L.shot(page, 'verify_trade_create');
      await ctx.close(); }
    { const { ctx, page } = await L.open(browser, {});
      await go(page, 'trade.html?sid=5');
      await page.click('#btn-reset'); // 只按一次：4 秒後自動取消並重畫
      await page.click('#n-name', { clickCount: 3 }); await page.keyboard.type('正在打的名稱');
      await L.sleep(4500);
      expect('確認計時器重畫後輸入保留', await page.inputValue('#n-name') === '正在打的名稱', await page.inputValue('#n-name'));
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check();
      await page.locator('#content select[data-slot]').nth(0).selectOption({ index: 1 }).catch(() => {}); // 換球隊 -> 整頁重畫
      await L.sleep(300);
      expect('換球隊整頁重畫後輸入保留', await page.inputValue('#n-name') === '正在打的名稱', await page.inputValue('#n-name'));
      await ctx.close(); }

    console.log('--- #2 模擬交易：雙擊不算確認');
    { const { ctx, page, rec, gas } = await L.open(browser, { gasDelay: 600 });
      await go(page, 'trade.html?sid=5');
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check(); await L.sleep(150);
      await page.dblclick('#btn-submit'); await L.sleep(1200);
      expect('雙擊「送出交易」沒有送出', calls(gas, 'submitTrade').length === 0);
      expect('雙擊後停在「再按一次確定送出」', /再按一次確定送出/.test(await page.locator('#btn-submit').innerText()));
      await L.sleep(300); await page.click('#btn-submit'); await L.sleep(100); await idle(page);
      expect('間隔夠久的第二下才送出（1 次）', calls(gas, 'submitTrade').length === 1);
      await page.dblclick('#btn-reset'); await L.sleep(1200);
      expect('雙擊「一鍵重置」沒有重置', calls(gas, 'resetScenario').length === 0);
      await L.sleep(300); await page.click('#btn-reset'); await L.sleep(100); await idle(page);
      expect('間隔夠久的第二下才重置（1 次）', calls(gas, 'resetScenario').length === 1);
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check(); await L.sleep(150);
      await page.click('#btn-submit'); await L.sleep(500);
      for (let i = 0; i < 5; i++) { await page.click('#btn-submit', { timeout: 300, force: true }).catch(() => {}); await L.sleep(40); }
      await L.sleep(1800);
      expect('送出中狂按不會重複送出', calls(gas, 'submitTrade').length === 2, String(calls(gas, 'submitTrade').length));
      noErr(rec, '#2 trade');
      await ctx.close(); }

    console.log('--- #2 狀態看板 bindConfirm：雙擊不算確認');
    { const { ctx, page, rec, gas } = await L.open(browser, {});
      await go(page, 'status.html?sid=5');
      const del = () => page.locator('#content [data-act^="del-inj:"]').first();
      expect('傷病列表有「刪除」按鈕', await del().count() > 0);
      await del().dblclick(); await L.sleep(600);
      expect('雙擊「刪除」沒有寫入', calls(gas, 'saveEdit').length === 0);
      expect('雙擊後停在「再按一次確定」', /再按一次確定/.test(await del().innerText()));
      await L.sleep(200); await del().click(); await L.sleep(100); await idle(page);
      expect('間隔夠久的第二下才刪除（1 次 saveEdit delete）', calls(gas, 'saveEdit').length === 1 && last(gas, 'saveEdit').op === 'delete');
      await go(page, 'status.html?sid=5&tab=edits');
      const rev = () => page.locator('#content [data-act^="rev:"]').first();
      expect('修改紀錄有「還原」按鈕', await rev().count() > 0);
      await rev().dblclick(); await L.sleep(600);
      expect('雙擊「還原」沒有寫入', calls(gas, 'revertEdit').length === 0);
      await L.sleep(200); await rev().click(); await L.sleep(100); await idle(page);
      expect('間隔夠久的第二下才還原（1 次）', calls(gas, 'revertEdit').length === 1);
      await go(page, 'status.html?sid=5&tab=discipline&p=201939');
      const dev = () => page.locator('#content [data-act^="del-ev:"]').first();
      if (await dev().count()) {
        await dev().dblclick(); await L.sleep(600);
        expect('雙擊犯規「刪除」沒有寫入', calls(gas, 'saveEdit').length === 1);
      } else console.log('(略過：犯規紀錄沒有刪除按鈕)');
      noErr(rec, '#2 status');
      await ctx.close(); }

    console.log('--- #5 狀態看板：被擋下後保留輸入');
    { const { ctx, page, rec, gas } = await L.open(browser, { gasDelay: 500 });
      await go(page, 'status.html?sid=5');
      const add = page.locator('#content button', { hasText: /新增傷病/ }).first();
      await add.click();
      await page.fill('#i-player', 'LeBron James #2544'); await page.fill('#i-body', 'Knee <b>x</b>'); await page.fill('#i-note', '我的備註');
      await page.selectOption('#i-status', 'doubtful');
      await page.fill('#i-reported', '2025-11-05'); await page.fill('#i-resolved', '2025-11-01');
      await page.click('#i-save'); await L.sleep(150);
      expect('寫入中：輸入沒有被清掉', await page.inputValue('#i-body') === 'Knee <b>x</b>');
      await L.sleep(100); await idle(page);
      expect('後端擋下的訊息有顯示', /EDIT_REJECTED/.test(await L.text(page)));
      const vals = await page.evaluate(() => ['i-player', 'i-body', 'i-note', 'i-status', 'i-reported', 'i-resolved'].map((id) => (document.getElementById(id) || {}).value));
      expect('被擋下後全部欄位保留', JSON.stringify(vals) === JSON.stringify(['LeBron James #2544', 'Knee <b>x</b>', '我的備註', 'doubtful', '2025-11-05', '2025-11-01']), JSON.stringify(vals));
      // 前端擋（沒選球員）也要保留
      await page.fill('#i-player', 'LeBron'); await page.click('#i-save'); await L.sleep(300);
      expect('前端擋下（沒有 #編號）後其他欄位保留', await page.inputValue('#i-body') === 'Knee <b>x</b>' && await page.inputValue('#i-player') === 'LeBron');
      // 修正後成功 -> 表單收掉；再開是空白
      await page.fill('#i-player', 'LeBron James #2544'); await page.fill('#i-resolved', '');
      await page.click('#i-save'); await L.sleep(100); await idle(page);
      expect('改好後儲存成功', calls(gas, 'saveEdit').filter((x) => x.ok).length === 1 && last(gas, 'saveEdit').fields.body_part === 'Knee <b>x</b>' && last(gas, 'saveEdit').note === '我的備註');
      expect('成功後表單收掉', await page.locator('#i-save').count() === 0);
      await add.click(); await L.sleep(200);
      expect('再開新增表單是空白', await page.inputValue('#i-body') === '' && await page.inputValue('#i-note') === '');
      await page.click('#i-cancel');
      // 犯規表單：先打備註、再換球員（會重畫）-> 備註與類型保留
      await go(page, 'status.html?sid=5&tab=discipline');
      await page.locator('#content button', { hasText: /新增犯規/ }).first().click();
      await page.fill('#d-note', '對裁判抗議'); await page.selectOption('#d-type', { index: 1 });
      const typeVal = await page.inputValue('#d-type');
      await page.fill('#d-player', 'Stephen Curry #201939'); await page.locator('#d-player').dispatchEvent('change'); await L.sleep(300);
      expect('換球員重畫後備註、類型保留', await page.inputValue('#d-note') === '對裁判抗議' && await page.inputValue('#d-type') === typeVal);
      expect('換球員後比賽清單是新球員的、可儲存', !(await page.locator('#d-save').isDisabled()) && (await page.inputValue('#d-game')) !== '');
      await page.click('#d-save'); await L.sleep(100); await idle(page);
      const d = last(gas, 'saveEdit');
      expect('犯規送出帶著備註與類型', d && d.table === 'discipline' && d.note === '對裁判抗議' && d.fields.event_type === typeVal && d.fields.player_id === 201939, JSON.stringify(d));
      noErr(rec, '#5');
      await L.shot(page, 'verify_status_forms');
      await ctx.close(); }
  } finally { await browser.close(); server.kill(); }
  console.log(`\n${fails ? fails + ' 項失敗' : '全部通過'}`);
  process.exit(fails ? 1 : 0);
})();
