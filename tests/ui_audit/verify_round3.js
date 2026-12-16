/*
 * 驗證第三輪修正：#9 Apps Script 沒回應（讀取 20 秒逾時 + 重試、8 秒先提示、寫入不重送）、
 * #7 開場不等球館照片、#15 開場時焦點在「跳過」、底下 inert、結束後還原
 * node verify_round3.js -> 每項 PASS/FAIL；有失敗 exit code 1（逾時情境用真的時間，約 1.5 分鐘）
 */
const L = require('./lib');
let fails = 0;
const expect = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const realErrors = (rec, allow = /$^/) => rec.pageerror.concat(rec.console.filter((m) => /^\[error\]/.test(m) && !/status of 404/.test(m) && !allow.test(m)));
const noErr = (rec, label, allow) => expect(`${label}：沒有預期外的 JS 錯誤`, !realErrors(rec, allow).length, realErrors(rec, allow).join(' | ').slice(0, 240));
const action = (req) => { try { return JSON.parse(req.postData() || '{}').action; } catch (e) { return '?'; } };
/** 從 t0 起等到第 ms 毫秒 */
const at = async (t0, ms) => { const w = ms - (Date.now() - t0); if (w > 0) await L.sleep(w); };

async function readHang(browser) {
  const out = [];
  const log = (...a) => out.push(a.join(' '));
  const { ctx, page, rec, gas } = await L.open(browser, { gasMode: (req) => (action(req) === 'batchGet' ? 'hang' : 'ok') });
  let posts = 0; page.on('request', (r) => { if (/script\.google\.com/.test(r.url()) && action(r) === 'batchGet') posts++; });
  const t0 = Date.now();
  await page.goto(L.BASE + 'daily.html', { waitUntil: 'domcontentloaded' });
  await at(t0, 4000); const s4 = await L.status(page);
  await at(t0, 10000); const s10 = await L.status(page);
  await at(t0, 23000); const s23 = await L.status(page);
  const ok = await page.waitForFunction(() => /讀取失敗/.test(document.getElementById('status').textContent), null, { timeout: 75000 }).then(() => true).catch(() => false);
  const sec = Math.round((Date.now() - t0) / 1000);
  const fin = await L.status(page);
  await L.shot(page, 'verify3_read_timeout', false);
  log(['讀取 4 秒', s4], ['讀取 10 秒', s10], ['讀取 23 秒', s23]);
  await ctx.close();
  return () => {
    expect('讀取：4 秒時還沒有「還在等」', !/還在等伺服器/.test(s4), s4.slice(0, 80));
    expect('讀取：10 秒時狀態列顯示「還在等伺服器回應…」', /還在等伺服器回應…/.test(s10), s10.slice(0, 100));
    expect('讀取：23 秒時（第一次 20 秒逾時後）顯示「重試中」', /第一次沒有回應，重試中/.test(s23), s23.slice(0, 100));
    expect('讀取：約 60 秒後給錯誤（不是 90 秒）', ok && sec >= 55 && sec <= 70, `${sec} 秒`);
    expect('讀取：錯誤訊息看得懂（說明等了多久、下一步）', /伺服器（Apps Script）沒有回應：等了 20 秒、重試又等 40 秒/.test(fin) && /重新抓資料/.test(fin), fin.slice(0, 140));
    expect('讀取：同一批範圍只重試一次（2 次 POST）', posts === 2, `${posts} 次`);
    noErr(rec, '讀取逾時', /沒有回應/);
  };
}

async function writeHang(browser) {
  const { ctx, page, rec, gas } = await L.open(browser, { gasMode: (req) => (action(req) === 'submitTrade' ? 'hang' : 'ok') });
  let submits = 0; page.on('request', (r) => { if (/script\.google\.com/.test(r.url()) && action(r) === 'submitTrade') submits++; });
  await page.goto(L.BASE + 'trade.html?sid=5', { waitUntil: 'domcontentloaded' }); await L.ready(page);
  await page.locator('#content input[type=checkbox][data-kind]').nth(0).check(); await L.sleep(200);
  await page.click('#btn-submit'); await L.sleep(500); await page.click('#btn-submit');
  const t0 = Date.now();
  await at(t0, 4000); const s4 = await L.status(page);
  await at(t0, 10000); const s10 = await L.status(page);
  const btn10 = await page.locator('#btn-submit').innerText().catch(() => '');
  for (let i = 0; i < 3; i++) await page.click('#btn-submit', { force: true, timeout: 500 }).catch(() => {}); // 等太久狂按
  const ok = await page.waitForFunction(() => /不知道這次有沒有寫進去/.test(document.getElementById('content').innerText), null, { timeout: 70000 }).then(() => true).catch(() => false);
  const sec = Math.round((Date.now() - t0) / 1000);
  const res = await L.text(page, '#res');
  const sEnd = await L.status(page);
  await L.shot(page, 'verify3_write_timeout', false);
  await ctx.close();
  return () => {
    expect('寫入：4 秒時還沒有提示', !/還在等伺服器/.test(s4));
    expect('寫入：10 秒時狀態列提示，並說明不會自動重送', /還在等伺服器回應…（寫入不會自動重送，請不要重複按）/.test(s10), s10.slice(0, 120));
    expect('寫入：等待中按鈕顯示「送出中…」', /送出中/.test(btn10), btn10);
    expect('寫入：約 60 秒逾時並顯示錯誤', ok && sec >= 55 && sec <= 70, `${sec} 秒`);
    expect('寫入：錯誤訊息說明可能已寫入、要先重新抓資料確認', /不知道這次有沒有寫進去。系統不會自動重送/.test(res) && /重新抓資料/.test(res), res.slice(0, 160));
    expect('寫入：逾時後沒有自動重送、狂按也沒多送（submitTrade 只有 1 次）', submits === 1, `${submits} 次`);
    expect('寫入：結束後「還在等」提示收掉', !/還在等伺服器/.test(sEnd), sEnd.slice(0, 100));
    noErr(rec, '寫入逾時');
  };
}

async function readSlowButOk(browser) {
  const { ctx, page, rec } = await L.open(browser, { gasDelay: 9500 });
  const t0 = Date.now();
  await page.goto(L.BASE + 'daily.html', { waitUntil: 'domcontentloaded' });
  await at(t0, 9000); const s9 = await L.status(page);
  await L.ready(page, 40000);
  const sEnd = await L.status(page);
  await ctx.close();
  return () => {
    expect('讀取慢但有回（9.5 秒）：中途顯示「還在等」', /還在等伺服器回應…/.test(s9), s9.slice(0, 100));
    expect('讀取慢但有回：讀完後提示消失、正常顯示', !/還在等|重試|失敗/.test(sEnd) && /2025-26/.test(sEnd), sEnd.slice(0, 100));
    noErr(rec, '讀取慢但有回');
  };
}

(async () => {
  const server = await L.startServer(); const browser = await L.launch();
  try {
    console.log('--- #9 伺服器沒回應（讀取、寫入、慢但有回 同時跑，約 70 秒）');
    const checks = await Promise.all([readHang(browser), writeHang(browser), readSlowButOk(browser)]);
    checks.forEach((c) => c());

    console.log('--- #7 開場不等球館照片');
    // 中心 (400,120) 是場景；左上 (60,60) 在照片範圍：沒照片時是底色 #10212e = rgb(16,33,46)
    const px = (page, x, y) => page.evaluate(([x, y]) => { const c = document.querySelector('.intro canvas'); if (!c) return null; const d = c.getContext('2d').getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; }, [x, y]);
    const isBase = (p) => p && Math.abs(p[0] - 16) < 4 && Math.abs(p[1] - 33) < 4 && Math.abs(p[2] - 46) < 4;
    for (const [label, arena, photoAt] of [['照片慢 2.5 秒', { delay: 2500 }, 2900], ['照片 404', '404', null], ['照片正常', null, 400]]) {
      const { ctx, page, rec } = await L.open(browser, Object.assign({ intro: true }, arena ? { arena } : {}));
      const t0 = Date.now();
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'commit' });
      await page.waitForSelector('.intro canvas', { timeout: 5000 });
      const tIntro = Date.now() - t0;
      await at(t0, 250);
      const early = await px(page, 400, 120), earlyTop = await px(page, 60, 60);
      const title = await page.locator('.intro-skip').isVisible();
      if (label === '照片慢 2.5 秒') await L.shot(page, 'verify3_intro_photo_slow_250ms', false);
      expect(`${label}：開場馬上開始畫（250 ms 時畫布不是全黑）`, early && early.some((v) => v > 5), `出現 ${tIntro} ms，中心 ${early}`);
      expect(`${label}：一開始就看得到「跳過」`, title);
      if (photoAt) {
        if (label === '照片慢 2.5 秒') expect(`${label}：照片還沒到時是深色底`, isBase(earlyTop), String(earlyTop));
        await at(t0, photoAt + 500);
        const later = await px(page, 60, 60);
        expect(`${label}：照片到了之後出現在背景`, later && !isBase(later), String(later));
        if (label === '照片慢 2.5 秒') await L.shot(page, 'verify3_intro_photo_arrived', false);
      } else {
        await at(t0, 1500);
        expect(`${label}：一直是深色底、照常播放`, isBase(await px(page, 60, 60)) && await page.locator('.intro').count() === 1);
      }
      await page.waitForSelector('.intro', { state: 'detached', timeout: 8000 }).catch(() => {});
      expect(`${label}：播完收掉`, !(await page.locator('.intro').count()));
      noErr(rec, label);
      await ctx.close();
    }

    console.log('--- #15 開場時的焦點與 inert');
    for (const how of ['Enter', 'Escape', 'click', 'auto']) {
      const { ctx, page, rec } = await L.open(browser, { intro: true });
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'commit' });
      await page.waitForSelector('.intro'); await L.sleep(300);
      const st = await page.evaluate(() => {
        const a = document.activeElement;
        const kids = [...document.body.children].filter((e) => !e.classList.contains('intro') && !/^(SCRIPT|STYLE|LINK)$/.test(e.tagName));
        return { focus: a && a.className, kidsInert: kids.length > 0 && kids.every((e) => e.inert), n: kids.length,
          role: document.querySelector('.intro').getAttribute('role'), modal: document.querySelector('.intro').getAttribute('aria-modal') };
      });
      if (how === 'Enter') {
        expect('開場時焦點在「跳過」', st.focus === 'intro-skip', st.focus);
        expect(`開場時底下 ${st.n} 個區塊都是 inert`, st.kidsInert);
        expect('開場是 dialog（aria-modal），螢幕閱讀器找得到「跳過」', st.role === 'dialog' && st.modal === 'true' && await page.getByRole('button', { name: /跳過/ }).count() === 1);
        await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
        const f = await page.evaluate(() => { const a = document.activeElement; return a ? { tag: a.tagName, inIntro: !!a.closest('.intro'), inert: !!(a.closest && [...document.body.children].some((k) => k.inert && k.contains(a))) } : null; });
        expect('開場時按 Tab 不會跑到被蓋住的頁面', !f || f.tag === 'BODY' || f.inIntro || !f.inert, JSON.stringify(f));
        await page.focus('.intro-skip');
      }
      const t = Date.now();
      if (how === 'Enter') await page.keyboard.press('Enter');
      else if (how === 'Escape') await page.keyboard.press('Escape');
      else if (how === 'click') await page.click('.intro-skip');
      await page.waitForSelector('.intro', { state: 'detached', timeout: 8000 }).catch(() => {});
      const after = await page.evaluate(() => ({ inert: [...document.body.querySelectorAll('*')].filter((e) => e.inert).length, cls: document.documentElement.className, focus: document.activeElement && document.activeElement.tagName }));
      expect(`${how} 結束後：inert 全部還原、焦點不在消失的按鈕上`, after.inert === 0 && !/intro-on/.test(after.cls) && after.focus === 'BODY', JSON.stringify(after));
      await page.keyboard.press('Tab');
      const first = await page.evaluate(() => document.activeElement && (document.activeElement.innerText || document.activeElement.tagName).trim().slice(0, 12));
      expect(`${how} 結束後：Tab 可以進到頁面`, first && first !== 'BODY', first);
      if (how === 'auto') expect('自動播完也會還原', Date.now() - t < 9000);
      noErr(rec, `#15 ${how}`);
      await ctx.close();
    }
    // 設定裡「重播開場動畫」：結束後焦點回到那顆按鈕
    { const { ctx, page, rec } = await L.open(browser, {});
      await page.goto(L.BASE + 'daily.html'); await L.ready(page);
      await page.click('text=設定'); await L.sleep(300);
      await page.click('[data-ui=intro-play]');
      await page.waitForSelector('.intro'); await L.sleep(200);
      expect('重播：焦點在「跳過」', await page.evaluate(() => document.activeElement.className) === 'intro-skip');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.intro', { state: 'detached', timeout: 3000 }).catch(() => {});
      expect('重播結束：焦點回到「重播開場動畫」按鈕', await page.evaluate(() => document.activeElement && document.activeElement.dataset.ui) === 'intro-play');
      expect('重播結束：沒有殘留 inert', await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.inert).length) === 0);
      noErr(rec, '重播');
      await ctx.close(); }
    // 開場期間才加進 body 的東西也要 inert、結束後還原
    { const { ctx, page } = await L.open(browser, { intro: true });
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'commit' });
      await page.waitForSelector('.intro');
      const late = await page.evaluate(() => { const d = document.createElement('div'); d.id = 'late'; d.innerHTML = '<button>晚到</button>'; document.body.appendChild(d); return new Promise((r) => setTimeout(() => r(d.inert), 50)); });
      expect('開場期間新加進 body 的元素也 inert', late === true);
      await page.keyboard.press('Escape'); await L.sleep(600);
      expect('結束後新元素也還原', await page.evaluate(() => document.getElementById('late').inert) === false);
      await ctx.close(); }
  } finally { await browser.close(); server.kill(); }
  console.log(`\n${fails ? fails + ' 項失敗' : '全部通過'}`);
  process.exit(fails ? 1 : 0);
})();
