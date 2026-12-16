/*
 * 第 3 輪：把 interact.js 抓到的可疑點用「真人操作」（鍵盤、滑鼠）重現一次，排除測試手法造成的假警報
 * node repro.js -> results/repro.log 由呼叫端導出；截圖 shots/repro_*.png
 */
const L = require('./lib');
const log = (...a) => console.log(...a);
const errs = (rec, from) => rec.console.slice(from).filter((m) => !/status of 404/.test(m)).concat(rec.pageerror.slice(0));

async function withPage(browser, o, name, fn) {
  log(`\n=== ${name}`);
  const x = await L.open(browser, o || {});
  try { await fn(x); } catch (e) { log('  CRASH', e.message.split('\n')[0]); }
  log('  pageerror:', x.rec.pageerror.length ? x.rec.pageerror.map((s) => s.split('\n')[0]).join(' | ') : '無');
  await x.ctx.close();
}
const go = async (page, p) => { await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' }); return L.ready(page); };

(async () => {
  const server = await L.startServer();
  const browser = await L.launch();
  try {
    await withPage(browser, {}, 'player 最少出賽：真人打字 + Enter / Tab / 方向鍵', async ({ page, rec }) => {
      await go(page, 'player.html');
      for (const [how, keys] of [['Enter', ['Control+A', '3', 'Enter']], ['Tab', ['Control+A', '1', 'Tab']], ['ArrowUp', ['ArrowUp']], ['清空+Tab', ['Control+A', 'Backspace', 'Tab']], ['-5+Enter', ['Control+A', '-', '5', 'Enter']]]) {
        const c0 = rec.console.length, p0 = rec.pageerror.length;
        await page.click('#f-min');
        for (const k of keys) await page.keyboard.press(k);
        await L.sleep(400);
        log(`  ${how.padEnd(9)} url=?${page.url().split('?')[1] || ''}  status=${(await L.status(page)).slice(0, 60)}  新錯誤=${rec.console.slice(c0).concat(rec.pageerror.slice(p0)).map((s) => s.slice(0, 90)).join(' | ') || '無'}`);
      }
      await L.shot(page, 'repro_player_min');
      await go(page, 'player.html?type=xyz');
      log('  type=xyz ->', (await L.text(page)).match(/人（[^）]*）/)?.[0]);
    });

    await withPage(browser, {}, 'query 壞掉的分享連結 ?q=', async ({ page }) => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
      for (const [label, spec] of [['只有 from', { from: 'players' }], ['from 不存在', { from: 'nope', joins: [], select: [], where: [], group: [], aggs: [], having: [], order: [] }], ['select 欄位不存在', { from: 'players', joins: [], select: ['zzz'], where: [], group: [], aggs: [], having: [], order: [], limit: 10 }], ['陣列', []], ['null', null]]) {
        const p0 = 0;
        await page.goto(L.BASE + 'query.html?q=' + encodeURIComponent(b64(spec)), { waitUntil: 'domcontentloaded' });
        await L.ready(page, 8000);
        const t = await L.text(page);
        log(`  ${label.padEnd(14)} 內容長度=${t.length} status=${(await L.status(page)).slice(0, 50)} 內容=${t.slice(0, 60)}`);
        if (label === '只有 from') await L.shot(page, 'repro_query_badlink');
      }
    });

    await withPage(browser, { gasDelay: 1500 }, 'trade 新情境：真人輸入名稱與日期（Apps Script 延遲 1.5 秒）', async ({ page, gas }) => {
      await go(page, 'trade.html?sid=5');
      await page.click('#n-name', { clickCount: 3 });
      await page.keyboard.type(`湖人<b>測試</b>'"&`);
      await page.fill('#n-date', '2025-10-23');
      log('  送出前 input 值:', await page.inputValue('#n-name'), await page.inputValue('#n-date'));
      await page.click('#btn-create');
      await L.sleep(300);
      log('  送出中按鈕:', await page.locator('#btn-create').innerText(), 'disabled=', await page.locator('#btn-create').isDisabled());
      await L.sleep(2500); await L.ready(page);
      const c = gas.log.filter((x) => x.action === 'createScenario');
      log('  後端收到:', c.map((x) => x.body).join(' || '));
      log('  回應:', c.map((x) => x.out.slice(0, 160)).join(' || '));
      log('  畫面:', (await L.text(page)).slice(0, 160));
      await L.shot(page, 'repro_trade_create');
      // 空白名稱
      await page.fill('#n-name', '   ');
      await page.click('#btn-create'); await L.sleep(2500); await L.ready(page);
      log('  空白名稱 -> 後端收到:', gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0].body, '| 回', gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0].out.slice(0, 120));
      // 範圍外日期
      await page.fill('#n-name', '範圍外'); await page.fill('#n-date', '1990-01-01');
      await page.click('#btn-create'); await L.sleep(2500); await L.ready(page);
      log('  範圍外日期 -> 後端收到:', gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0].body, '| 回', gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0].out.slice(0, 160));
      log('  畫面:', (await L.text(page, '#content')).slice(0, 200));
    });

    await withPage(browser, { gasDelay: 1200 }, 'trade 送出：雙擊 / 送出中再按（Apps Script 延遲 1.2 秒）', async ({ page, gas }) => {
      await go(page, 'trade.html?sid=5');
      const boxes = page.locator('#content input[type=checkbox][data-kind]');
      await boxes.nth(0).check(); await L.sleep(150);
      await page.dblclick('#btn-submit');
      await L.sleep(200);
      log('  雙擊後按鈕:', await page.locator('#btn-submit').innerText().catch(() => '?'), ' 已送出次數=', gas.log.filter((x) => x.action === 'submitTrade').length);
      for (let i = 0; i < 4; i++) { await page.click('#btn-submit', { timeout: 500, force: true }).catch(() => {}); await L.sleep(60); }
      await L.sleep(3500); await L.ready(page);
      log('  最後已送出次數=', gas.log.filter((x) => x.action === 'submitTrade').length, gas.log.filter((x) => x.action === 'submitTrade').map((x) => JSON.parse(x.out).trade_id + ':' + JSON.parse(x.out).status).join(','));
      log('  交易紀錄:', (await L.text(page)).match(/TRADES \d+ 筆/)?.[0]);
    });

    await withPage(browser, { gasMode: (req) => (/submitTrade/.test(req.postData() || '') ? 'html' : 'ok') }, 'trade 送出時 Apps Script 回 HTML', async ({ page }) => {
      await go(page, 'trade.html?sid=5');
      await page.locator('#content input[type=checkbox][data-kind]').nth(0).check();
      await page.click("#btn-submit"); await L.sleep(500); await page.click("#btn-submit"); await L.sleep(1200);
      log('  #res:', (await L.text(page, '#res')).slice(0, 200));
      log('  status:', (await L.status(page)).slice(0, 200));
      const msg = await page.evaluate(() => [...document.querySelectorAll('.bad, .err, .notice, .warn, [role=alert]')].map((e) => e.innerText).join(' / ').slice(0, 200));
      log('  錯誤區塊:', msg || '（找不到）');
      await L.shot(page, 'repro_trade_submit_html', false);
    });

    await withPage(browser, {}, 'status 新增傷病錯誤訊息是否看得到', async ({ page }) => {
      await go(page, 'status.html?sid=5');
      await page.locator('#content button', { hasText: /新增傷病/ }).first().click();
      await page.click('#i-save'); await L.sleep(300);
      log('  空白球員 ->', await page.evaluate(() => [...document.querySelectorAll('.bad,.ok,.note,.notice')].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 3).join(' / ').slice(0, 200)));
      if (!(await page.locator('#i-player').count())) await page.locator('#content button', { hasText: /新增傷病/ }).first().click();
      await page.fill('#i-player', 'LeBron James #2544'); await page.fill('#i-reported', '2025-11-05'); await page.fill('#i-resolved', '2025-11-01');
      await page.click('#i-save'); await L.sleep(800);
      log('  回歸早於回報 ->', await page.evaluate(() => [...document.querySelectorAll('.bad,.ok,.notice')].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 3).join(' / ').slice(0, 200)));
      log('  表單還在嗎（輸入是否保留）:', await page.locator('#i-player').count() ? await page.inputValue('#i-player') : '表單被收掉了');
      await L.shot(page, 'repro_status_err');
      // 不存在的球員 #424242
      if (!(await page.locator('#i-player').count())) await page.locator('#content button', { hasText: /新增傷病/ }).first().click();
      await page.fill('#i-player', 'Ghost #424242'); await page.fill('#i-resolved', ''); await page.click('#i-save'); await L.sleep(800);
      log('  不存在的球員 ->', await page.evaluate(() => [...document.querySelectorAll('.bad,.ok,.notice')].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 3).join(' / ').slice(0, 200)));
    });

    await withPage(browser, {}, 'compare 從清單選完整名字', async ({ page }) => {
      await go(page, 'compare.html');
      const i = page.locator('input.f-name').first();
      for (const v of ['LeBron James', 'Nobody Here', 'Nikola Jokić']) {
        await i.click(); await page.keyboard.press('Control+A'); await page.keyboard.type(v); await page.keyboard.press('Tab'); await L.sleep(400);
        log(`  輸入 ${v.padEnd(14)} -> url ?${decodeURIComponent(page.url().split('?')[1] || '')} | 第一格：${(await L.text(page, '#content')).slice(70, 150)}`);
        const ii = page.locator('input.f-name').first(); log('     輸入框剩下:', await ii.inputValue());
      }
      await L.shot(page, 'repro_compare_names');
    });

    await withPage(browser, {}, 'daily 日期欄真人操作', async ({ page, rec }) => {
      await go(page, 'daily.html?date=2025-10-21');
      const d = page.locator('#content input[type=date]').first();
      await d.click(); await page.keyboard.press('Delete'); await page.keyboard.press('Tab'); await L.sleep(400);
      log('  刪掉年份後 ->', page.url().split('?')[1], (await L.text(page)).slice(0, 80));
      await page.click('#content button:has-text("後一日")'); await L.sleep(300);
      log('  後一日 ->', page.url().split('?')[1]);
      await page.keyboard.press('ArrowLeft'); await L.sleep(300);
      log('  鍵盤 ← ->', page.url().split('?')[1]);
    });

    await withPage(browser, { vp: 'mobile' }, '手機：設定面板、球季切換、沙盒選單', async ({ page }) => {
      await go(page, 'daily.html');
      await page.click('text=設定'); await L.sleep(400);
      await L.shot(page, 'repro_mobile_settings', false);
      const lay = await L.layout(page); log('  設定面板 overflow:', lay.scrollW, '/', lay.W, lay.over.slice(0, 4).join(' ; '));
      await page.keyboard.press('Escape');
      await page.click('text=沙盒'); await L.sleep(400);
      await L.shot(page, 'repro_mobile_sandbox', false);
      const lay2 = await L.layout(page); log('  沙盒選單 overflow:', lay2.scrollW, '/', lay2.W, lay2.over.slice(0, 4).join(' ; '));
    });

    /* ---------- 慢網路：讀取中畫面 ---------- */
    await withPage(browser, { gasDelay: 4000 }, '慢網路：Apps Script 每個請求 4 秒', async ({ page }) => {
      const t0 = Date.now();
      await page.goto(L.BASE + 'trade.html', { waitUntil: 'domcontentloaded' });
      await L.sleep(1200); await L.shot(page, 'repro_slow_1s_desktop', false);
      log('  1.2s status:', await L.status(page));
      await L.ready(page, 60000);
      log('  全部讀完 ms=', Date.now() - t0);
    });
    await withPage(browser, { gasDelay: 4000, vp: 'mobile' }, '慢網路（手機）', async ({ page }) => {
      await page.goto(L.BASE + 'status.html', { waitUntil: 'domcontentloaded' });
      await L.sleep(1500); await L.shot(page, 'repro_slow_mobile', false);
      log('  1.5s status:', await L.status(page));
    });
    await withPage(browser, { gasMode: 'hang' }, 'Apps Script 完全不回（45 秒逾時要多久才有訊息）', async ({ page }) => {
      const t0 = Date.now();
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'domcontentloaded' });
      const ok = await page.waitForFunction(() => /失敗|沒有回應/.test(document.getElementById('status').textContent), null, { timeout: 120000 }).then(() => true).catch(() => false);
      log(`  出現錯誤訊息=${ok} 經過 ${Math.round((Date.now() - t0) / 1000)} 秒：${(await L.status(page)).slice(0, 120)}`);
      await L.shot(page, 'repro_hang', false);
    });
  } finally { await browser.close(); server.kill(); }
})();
