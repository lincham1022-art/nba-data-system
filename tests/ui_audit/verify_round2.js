/*
 * 驗證第二輪修正：#3 查詢頁壞掉的分享連結、#6 動畫檔太晚到不播開場、#10 player type 亂填、
 * #11 最少出賽負數／小數、#12 查詢頁 LIMIT 與數字條件、#13 比較頁找不到球員要提示
 * node verify_round2.js -> 每項 PASS/FAIL；有失敗 exit code 1
 */
const L = require('./lib');
let fails = 0;
const expect = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const go = async (page, p) => { await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' }); return L.ready(page); };
const b64 = (o) => encodeURIComponent(Buffer.from(JSON.stringify(o)).toString('base64'));
const realErrors = (rec) => rec.pageerror.concat(rec.console.filter((m) => /^\[error\]/.test(m) && !/status of 404/.test(m)));
const noErr = (rec, label) => expect(`${label}：沒有 JS 錯誤`, !realErrors(rec).length, realErrors(rec).join(' | ').slice(0, 240));
const sql = (page) => page.locator('#sql').innerText().catch(() => '');
const run = async (page) => { await page.click('#run'); await page.waitForFunction(() => !/執行中/.test(document.getElementById('run').textContent)); await L.sleep(150); };
/** 真人打字：點進去、全選、打字、按 Tab（觸發原生 change） */
const typeIn = async (page, sel, text, key = 'Tab') => { await page.click(sel); await page.keyboard.press('Control+A'); if (text) await page.keyboard.type(text); else await page.keyboard.press('Backspace'); await page.keyboard.press(key); await L.sleep(300); };

(async () => {
  const server = await L.startServer(); const browser = await L.launch();
  try {
    console.log('--- #3 查詢頁：壞掉／舊版的分享連結');
    { const { ctx, page, rec } = await L.open(browser, {});
      for (const [label, q, want] of [
        ['只有 from（舊版）', b64({ from: 'players' }), { rows: true, note: null }],
        ['from 不存在', b64({ from: 'nope', joins: [] }), { note: /讀不出來/ }],
        ['陣列', b64([]), { note: /讀不出來/ }],
        ['亂碼', 'garbage%%%', { note: /讀不出來/ }],
        ['欄位不存在', b64({ from: 'players', select: ['zzz', 'last_name'], where: [{ col: 'zzz', op: '=', val: 1 }], limit: '-3' }), { note: /3 項.*略過/, rows: true }],
        ['XSS 欄位名', b64({ from: 'players', select: ['<img src=x onerror=window.__xss=1>'] }), { note: /略過/ }],
      ]) {
        await go(page, 'query.html?q=' + q);
        await page.waitForFunction(() => document.getElementById('run') && !/執行中/.test(document.getElementById('run').textContent), null, { timeout: 8000 }).catch(() => {});
        const t = await L.text(page);
        const note = await page.locator('#content .notice').first().innerText().catch(() => '');
        expect(`${label}：頁面有畫出來`, t.length > 500 && /執行查詢/.test(t), `長度 ${t.length}`);
        if (want.note) expect(`${label}：有提示`, want.note.test(note), note.slice(0, 90));
        else expect(`${label}：沒有多餘提示`, !/讀不出來|略過/.test(note), note.slice(0, 90));
        if (want.rows) expect(`${label}：查詢有執行出結果`, /結果 \d+ 筆/.test(t));
      }
      expect('XSS 欄位名沒有被執行', !(await page.evaluate(() => window.__xss)));
      await page.selectOption('#ex', '1'); await L.sleep(500);
      expect('改用範例後連結提示收掉', !(await page.locator('#content .notice', { hasText: /略過|讀不出來/ }).count()));
      noErr(rec, '#3');
      await ctx.close(); }

    console.log('--- #12 查詢頁：數字條件與 LIMIT');
    { const { ctx, page, rec } = await L.open(browser, {});
      await go(page, 'query.html');
      await page.waitForFunction(() => /結果 \d+ 筆/.test(document.getElementById('content').innerText), null, { timeout: 8000 }).catch(() => {});
      const val = 'input[data-k=where][data-i="0"][data-f=val]';
      await typeIn(page, val, '');
      expect('WHERE 得分 ≥ 空白：輸入框標紅', await page.getAttribute(val, 'aria-invalid') === 'true');
      expect('WHERE 空白：表單上直接說明', /得分」是數字欄，值不能空白/.test(await L.text(page)));
      await run(page);
      let t = await L.text(page);
      expect('WHERE 空白：按執行被擋下、不顯示結果', /條件有錯，沒有執行/.test(t) && !/結果 \d+ 筆/.test(t));
      await typeIn(page, val, 'abc');
      await run(page);
      t = await L.text(page);
      expect('WHERE 文字 abc：擋下並說明', /「abc」不是數字/.test(t) && /條件有錯，沒有執行/.test(t));
      await typeIn(page, val, '20');
      expect('改成 20：紅框消失', await page.getAttribute(val, 'aria-invalid') === null);
      await run(page);
      t = await L.text(page);
      expect('改成 20：正常執行', /結果 \d+ 筆/.test(t) && !/條件有錯/.test(t), (t.match(/結果 \d+ 筆/) || [''])[0]);
      expect('SQL 是數值比較', /t\.pts >= 20\b/.test(await sql(page)));
      for (const [v, ok] of [['-5', false], ['2.5', false], ['e', false], ['7', true], ['', true]]) {
        await typeIn(page, '#limit', v);
        const s = await sql(page), msg = await page.locator('#content .notice.bad', { hasText: 'LIMIT' }).count();
        if (ok) expect(`LIMIT 填 ${JSON.stringify(v)}：接受`, !msg && (v ? new RegExp(`LIMIT ${v};`).test(s) : !/LIMIT/.test(s)), (s.match(/LIMIT.*$/m) || ['(無 LIMIT)'])[0]);
        else expect(`LIMIT 填 ${JSON.stringify(v)}：拒絕並提示，SQL 維持原值`, msg && /LIMIT 7;|LIMIT 100;/.test(s), (s.match(/LIMIT.*$/m) || ['(無 LIMIT)'])[0]);
      }
      noErr(rec, '#12');
      await L.shot(page, 'verify2_query');
      await ctx.close(); }

    console.log('--- #10 / #11 球員總覽');
    { const { ctx, page, rec } = await L.open(browser, {});
      for (const q of ['type=xyz', 'type=', 'type=<b>x</b>']) {
        await go(page, 'player.html?' + q);
        const c = await page.locator('#count').innerText();
        expect(`${q}：顯示例行賽，沒有 undefined`, /例行賽/.test(c) && !/undefined/.test(c), c);
      }
      await go(page, 'player.html?type=Playoffs');
      expect('type=Playoffs 照常', /季後賽/.test(await page.locator('#count').innerText()));
      for (const q of ['min=-5', 'min=abc', 'min=2.7']) {
        await go(page, 'player.html?' + q);
        const c = await page.locator('#count').innerText();
        expect(`網址 ${q}：門檻收斂`, { 'min=-5': /≥ 0 場/, 'min=abc': /≥ 10 場/, 'min=2.7': /≥ 2 場/ }[q].test(c), c);
      }
      await go(page, 'player.html');
      for (const [v, key, want, url] of [['-5', 'Enter', '0', 'min=0'], ['2.7', 'Tab', '2', 'min=2'], ['', 'Tab', '10', ''], ['3', 'Enter', '3', 'min=3'], ['e', 'Tab', '3', 'min=3']]) {
        await typeIn(page, '#f-min', v, key);
        const shown = await page.inputValue('#f-min'), c = await page.locator('#count').innerText(), q = page.url().split('?')[1] || '';
        expect(`最少出賽打 ${JSON.stringify(v)}+${key}：輸入框 ${want}、網址 ${url || '(預設)'}`, shown === want && q === url && c.includes(`≥ ${want} 場`), `輸入框=${shown} 網址=${q} ${c}`);
      }
      noErr(rec, '#10/#11');
      await ctx.close(); }

    console.log('--- #13 比較頁：名字對不上要提示');
    { const { ctx, page, rec } = await L.open(browser, {});
      await go(page, 'compare.html?p=2544:2025-26,201939:2025-26');
      const inp = 'input.f-name[data-i="0"]', msg = '.f-msg[data-i="0"]';
      await typeIn(page, inp, 'Nobody Here');
      expect('找不到：有提示並說明這格仍是誰', /找不到「Nobody Here」，這格仍是 LeBron James/.test(await page.locator(msg).innerText()), await page.locator(msg).innerText());
      expect('找不到：輸入框標紅、格子沒換', await page.getAttribute(inp, 'aria-invalid') === 'true' && /p=2544/.test(decodeURIComponent(page.url())));
      await typeIn(page, inp, 'e');
      expect('多人符合：提示從清單選', /符合 \d+\+? 位，請從清單選一位/.test(await page.locator(msg).innerText()), await page.locator(msg).innerText());
      await typeIn(page, inp, 'jokic');
      expect('只有一人符合（不分重音）：直接選他', /p=1641705/.test(decodeURIComponent(page.url())) && await page.inputValue(inp) === 'Nikola Jokić', decodeURIComponent(page.url().split('?')[1]));
      expect('選到後提示清掉', (await page.locator(msg).innerText()) === '' && await page.getAttribute(inp, 'aria-invalid') === null);
      await typeIn(page, inp, '');
      expect('清空離開：還原成目前球員', await page.inputValue(inp) === 'Nikola Jokić');
      await typeIn(page, inp, 'tatum');
      expect('小寫姓氏也能選', /p=1628369/.test(decodeURIComponent(page.url())));
      await typeIn(page, inp, '<img src=x onerror=window.__xss=2>');
      expect('提示裡的名字有跳脫', !(await page.evaluate(() => window.__xss)) && /找不到「<img/.test(await page.locator(msg).innerText()));
      noErr(rec, '#13');
      await L.shot(page, 'verify2_compare');
      await ctx.close(); }

    console.log('--- #6 開場：動畫檔太晚到就不播');
    const introCase = async (label, o, wantIntro, url = 'daily.html') => {
      const { ctx, page, rec } = await L.open(browser, Object.assign({ intro: true }, o));
      // init script 執行時還沒有 <html>，掛不了 MutationObserver -> 每 20 ms 看一次開場框出現沒
      await page.addInitScript(() => {
        const timer = setInterval(() => {
          if (!document.body || !document.querySelector('.intro')) return;
          const c = document.getElementById('content');
          window.__introSeenAt = { t: performance.now(), contentLen: c ? c.innerText.trim().length : 0 };
          clearInterval(timer);
        }, 20);
      });
      const t0 = Date.now();
      await page.goto(L.BASE + url, { waitUntil: 'commit' });
      await L.ready(page, 30000);
      await L.sleep(Math.max(0, (o.motionDelay || o.slowAll * 4 || 0) + 5000 - (Date.now() - t0)));
      const seen = await page.evaluate(() => window.__introSeenAt || null);
      const info = rec.console.concat(await page.evaluate(() => [])).join(' ');
      expect(`${label}：${wantIntro ? '有播開場' : '不播開場'}`, !!seen === wantIntro, seen ? `出現於 ${Math.round(seen.t)} ms，當時頁面文字 ${seen.contentLen}` : '沒出現');
      if (seen) expect(`${label}：開場出現時頁面還沒畫好`, seen.contentLen < 200, `頁面文字 ${seen.contentLen}`);
      expect(`${label}：最後頁面可用、沒有殘留開場`, !(await page.locator('.intro').count()) && (await L.text(page)).length > 200);
      noErr(rec, label);
      await ctx.close();
    };
    await introCase('正常網路', {}, true);
    await introCase('手機正常網路', { vp: 'mobile' }, true);
    await introCase('資料很慢、動畫檔正常', { gasDelay: 3000 }, true);
    await introCase('球館照 404', { arena: '404' }, true);
    await introCase('motion.js 慢 3 秒', { motionDelay: 3000 }, false);
    await introCase('所有本機檔案各慢 0.8 秒', { slowAll: 800 }, false);
    await introCase('減少動態', { reducedMotion: 'reduce' }, false);
  } finally { await browser.close(); server.kill(); }
  console.log(`\n${fails ? fails + ' 項失敗' : '全部通過'}`);
  process.exit(fails ? 1 : 0);
})();
