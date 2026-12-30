/*
 * 沙盒：球員修改頁的表單（2026-12-30 使用者錄影回報）
 *   超出範圍的數字要在欄位旁邊說清楚、不送出；填到一半的其他欄位不能被清掉；沒改東西不留修改紀錄
 */
const { startServer, launch, open, ready, sleep, BASE, SHOTS } = require('./lib');
const path = require('path');
let bad = 0;
const ok = (name, cond, extra = '') => { if (!cond) bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ' -> ' + extra}`); };

(async () => {
  const srv = await startServer(), br = await launch();
  try {
    const { ctx, page, rec, gas } = await open(br, { gasDelay: 700, ls: { 'nba.scenario': '5' } });
    await page.goto(BASE + 'edit.html?player=2544'); await ready(page);
    const writes = () => gas.log.filter((x) => /saveEdit|setTeam|revertEdit/.test(x.action)).length;
    const val = (s) => page.inputValue(s);
    const click = (a) => page.click(`[data-act="${a}"]`);
    const idle = async () => { await sleep(150); await page.waitForFunction(() => !document.querySelector('[data-act="save-bio"]').disabled); await sleep(80); };
    const seen = (re) => page.evaluate((src) => [...document.querySelectorAll('.notice,.field-err')].some((e) => { const r = e.getBoundingClientRect(); return r.height && r.top >= 0 && r.bottom <= innerHeight && new RegExp(src).test(e.textContent); }), re);
    const PTS = '#rate-form [data-k="pts"]', MIN = '#rate-form [data-k="minutes"]', H = '#bio-form [data-k="height_cm"]';

    // 1 薪資超過上限
    let n = writes();
    await page.fill('#f-salary', '90000000'); await click('save-salary'); await idle();
    ok('薪資超過上限：數字留著', await val('#f-salary') === '90000000', await val('#f-salary'));
    ok('薪資超過上限：畫面上看得到原因', await seen('80,000,000'));
    ok('薪資超過上限：沒有送到後端', writes() === n);
    // 2 得分超過上限
    n = writes();
    await page.fill(PTS, '100'); await click('save-rate'); await idle();
    ok('得分超過上限：數字留著', await val(PTS) === '100', await val(PTS));
    ok('得分超過上限：畫面上看得到原因', await seen('0 ~ 60'));
    ok('得分超過上限：沒有送到後端', writes() === n);
    await page.screenshot({ path: path.join(SHOTS, 'edit_errors.png'), fullPage: true });
    // 3 基本資料沒改 -> 不寫入，其他表單填到一半的還在
    n = writes();
    await click('save-bio'); await idle();
    ok('基本資料沒改：不寫入、不留「沒有差異」紀錄', writes() === n && !/沒有差異/.test(await page.textContent('#content')));
    ok('按別區的儲存：填到一半的數字還在', await val(PTS) === '100' && await val('#f-salary') === '90000000');
    // 4 正常儲存薪資：處理中與完成後，能力數據還在；處理中繼續打字不會被清掉
    await page.fill('#f-salary', '50000000'); await page.fill(PTS, '30'); await click('save-salary'); await sleep(250);
    ok('儲存中：畫面不會跳回舊薪資', await val('#f-salary') === '50000000', await val('#f-salary'));
    await page.focus(MIN); await page.keyboard.type('40'); await idle(); await page.keyboard.type('.5');
    ok('儲存中打的字留著、游標還在', await val(MIN) === '40.5', await val(MIN));
    ok('薪資存進去了', await val('#f-salary') === '50000000' && await seen('50,000,000'));
    ok('能力數據沒被清掉', await val(PTS) === '30', await val(PTS));
    // 5 套用能力
    await click('save-rate'); await idle();
    ok('能力套用成功', await val(PTS) === '30.0' && /場均得分[\s\S]*30\.0/.test(await page.textContent('.impact')), await val(PTS));
    // 6 ×1.1 不會超出範圍
    for (let i = 0; i < 6; i++) await page.click('[data-scale="1.1"]');
    ok('×1.1 按很多次：停在上限', Number(await val(MIN)) === 48 && Number(await val(PTS)) <= 60, `${await val(MIN)} ${await val(PTS)}`);
    n = writes(); await click('save-rate'); await idle();
    ok('×1.1 之後可以套用', writes() === n + 1 && gas.log[gas.log.length - 1] && !(await seen('沒有寫入')));
    // 7 改了身高再改回來 -> 修改紀錄消失
    const h0 = await val(H);
    await page.fill(H, '201'); await click('save-bio'); await idle();
    ok('身高有存', /已修改/.test(await page.textContent('.edit-grid')) && await val(H) === '201');
    await page.fill(H, h0); await click('save-bio'); await idle();
    ok('改回原值：修改紀錄拿掉', !/基本資料<\/td>/.test(await page.innerHTML('#content')));
    // 8 換隊：合約球隊跟著；修改紀錄寫真實 -> 沙盒
    await page.selectOption('#f-team', '1610612738'); await click('save-team'); await sleep(1500); await idle();
    const log = await page.textContent('#content');
    ok('修改紀錄：合約列出前後金額與目前球隊', /BOS[^]*→ \$50,000,000/.test(log), log.slice(-500));
    // 9 後端失敗：填的數字留著
    gas.ss.getSheetByName('scenarios').data = gas.ss.getSheetByName('scenarios').data.filter((r) => Number(r[0]) !== 5);
    await page.fill('#f-salary', '1000000'); await click('save-salary'); await idle();
    ok('後端拒絕：數字留著、看得到原因', await val('#f-salary') === '1000000' && await seen('沒有寫入'));
    // 10 換球員不會帶著上一位的草稿
    await page.fill('#f-player', '測試 #1628369'); await page.dispatchEvent('#f-player', 'change'); await sleep(200);
    ok('換球員：草稿不帶過去', await val('#f-salary') !== '1000000');
    ok('沒有程式錯誤', !rec.pageerror.length, rec.pageerror.join());
    await ctx.close();
    // 手機
    const m = await open(br, { vp: 'mobile', ls: { 'nba.scenario': '5' } });
    await m.page.goto(BASE + 'edit.html?player=2544'); await ready(m.page);
    await m.page.fill('#f-salary', '90000000'); await m.page.click('[data-act="save-salary"]'); await sleep(200);
    ok('手機：不撐寬', await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await m.page.screenshot({ path: path.join(SHOTS, 'edit_mobile.png'), fullPage: true });
    await m.ctx.close();
  } finally { await br.close(); srv.kill(); }
  console.log(bad ? `\n${bad} 項失敗` : '\n全部通過');
  process.exit(bad ? 1 : 0);
})();
