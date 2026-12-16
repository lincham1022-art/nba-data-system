/* 第 3 輪補測：雙擊送出／重置是否繞過「再按一次確定」、確認計時器會不會洗掉正在打的字、狀態看板失敗後輸入是否保留 */
const L = require('./lib');
const go = async (page, p) => { await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' }); return L.ready(page); };
const count = (gas, a) => gas.log.filter((x) => x.action === a).length;
(async () => {
  const server = await L.startServer(); const browser = await L.launch();
  try {
    { const { ctx, page, gas } = await L.open(browser, { gasDelay: 1200 });
      await go(page, 'trade.html?sid=5');
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check(); await L.sleep(150);
      await page.dblclick('#btn-submit'); await L.sleep(100);
      for (let i = 0; i < 4; i++) { await page.click('#btn-submit', { timeout: 400, force: true }).catch(() => {}); await L.sleep(60); }
      await L.sleep(3500);
      console.log('雙擊「送出交易」+ 送出中再按 4 次 -> submitTrade 次數 =', count(gas, 'submitTrade'));
      await page.dblclick('#btn-reset'); await L.sleep(3000);
      console.log('雙擊「一鍵重置」 -> resetScenario 次數 =', count(gas, 'resetScenario'));
      await ctx.close(); }
    { const { ctx, page } = await L.open(browser, {});
      await go(page, 'trade.html?sid=5');
      await page.click('#btn-reset'); // 只按一次 -> 進入「再按一次確定」，4 秒後自動取消並重畫
      await page.click('#n-name', { clickCount: 3 }); await page.keyboard.type('我正在打的名稱');
      await L.sleep(4500);
      console.log('按一次重置後打字，4.5 秒後輸入框 =', JSON.stringify(await page.inputValue('#n-name')));
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check(); await L.sleep(300);
      await page.click('#n-name', { clickCount: 3 }); await page.keyboard.type('勾選後打字');
      await page.locator('#content input[type=checkbox][data-kind]').nth(1).check().catch(() => {}); await L.sleep(300);
      console.log('打完字再勾一位球員後輸入框 =', JSON.stringify(await page.inputValue('#n-name')));
      await ctx.close(); }
    { const { ctx, page } = await L.open(browser, {});
      await go(page, 'status.html?sid=5');
      await page.locator('#content button', { hasText: /新增傷病/ }).first().click();
      await page.fill('#i-player', 'LeBron James #2544'); await page.fill('#i-body', 'Knee'); await page.fill('#i-note', '我的備註');
      await page.fill('#i-reported', '2025-11-05'); await page.fill('#i-resolved', '2025-11-01');
      await page.click('#i-save'); await L.sleep(800);
      const has = await page.locator('#i-player').count();
      console.log('後端擋下（回歸早於回報）後：表單在=', !!has, has ? `球員=${JSON.stringify(await page.inputValue('#i-player'))} 部位=${JSON.stringify(await page.inputValue('#i-body'))} 備註=${JSON.stringify(await page.inputValue('#i-note'))} 回歸=${JSON.stringify(await page.inputValue('#i-resolved'))}` : '');
      await L.shot(page, 'repro2_status_after_reject');
      await ctx.close(); }
  } finally { await browser.close(); server.kill(); }
})();
