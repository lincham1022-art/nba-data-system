/*
 * 開場動畫：正常、球館照 404、球館照很慢、motion.js 很慢、全部資源很慢、手機、跳過、減少動態
 * node intro.js -> shots/intro_*.png
 */
const L = require('./lib');
const log = (...a) => console.log(...a);

/** 每隔一段時間記一次：開場框在不在、畫布有沒有畫東西（取樣中心點顏色）、底下頁面內容看不看得到 */
async function probe(page) {
  return page.evaluate(() => {
    const box = document.querySelector('.intro');
    const cv = box && box.querySelector('canvas');
    let px = '';
    if (cv) { try { const d = cv.getContext('2d').getImageData(400, 120, 1, 1).data; px = `rgb(${d[0]},${d[1]},${d[2]})`; } catch (e) { px = 'err'; } }
    const cs = box ? getComputedStyle(box) : null;
    const content = document.getElementById('content');
    return { intro: !!box, cls: box ? box.className : '', bg: cs ? cs.backgroundColor : '', opacity: cs ? cs.opacity : '', px,
      contentLen: content ? content.innerText.trim().length : -1, htmlCls: document.documentElement.className };
  });
}

async function timeline(browser, name, o, times = [100, 500, 900, 1600, 2500, 3500, 4500, 6000], url = 'daily.html') {
  log(`\n=== ${name}`);
  const { ctx, page, rec } = await L.open(browser, Object.assign({ intro: true }, o));
  const t0 = Date.now();
  await page.goto(L.BASE + url, { waitUntil: 'commit' });
  for (const t of times) {
    const wait = t - (Date.now() - t0); if (wait > 0) await L.sleep(wait);
    const p = await probe(page);
    log(`  t=${String(t).padStart(5)}ms intro=${p.intro ? 'Y' : '-'} cls="${p.cls}" bg=${p.bg} op=${p.opacity} canvas@center=${p.px} 頁面文字=${p.contentLen}`);
    if (o.shots && o.shots.includes(t)) await L.shot(page, `intro_${name}_${t}ms`, false);
  }
  log('  console:', rec.console.filter((m) => !/status of 404/.test(m) || /arena/.test(m)).join(' | ') || '無', '| http:', rec.http.join(' | ') || '無', '| pageerror:', rec.pageerror.join(' | ') || '無');
  await ctx.close();
}

(async () => {
  const server = await L.startServer();
  const browser = await L.launch();
  try {
    await timeline(browser, 'normal', { shots: [500, 1600, 3500] });
    await timeline(browser, 'arena404', { arena: '404', shots: [500, 1600, 2500] });
    await timeline(browser, 'arenaSlow6s', { arena: { delay: 6000 }, shots: [500, 1600, 3500, 6000] }, [100, 500, 900, 1600, 2500, 3500, 4500, 6000, 7000]);
    await timeline(browser, 'motionSlow3s', { motionDelay: 3000, shots: [1500, 3500, 4500] }, [300, 1500, 2900, 3300, 3600, 4500, 6000, 8000]);
    await timeline(browser, 'allSlow800', { slowAll: 800, shots: [1000, 3000, 5000] }, [500, 1000, 2000, 3000, 4000, 5000, 7000, 9000]);
    await timeline(browser, 'gasSlow', { gasDelay: 5000, shots: [4500, 6000] }, [1000, 2500, 4500, 6000, 9000, 12000]);
    await timeline(browser, 'mobile', { vp: 'mobile', shots: [500, 1600, 3500] });
    await timeline(browser, 'mobileArena404', { vp: 'mobile', arena: '404', shots: [1600] });
    await timeline(browser, 'reducedMotion', { reducedMotion: 'reduce' }, [300, 1000]);

    log('\n=== 跳過按鈕 / Esc / 點畫面 / 同分頁第二次');
    for (const how of ['button', 'Escape', 'click']) {
      const { ctx, page } = await L.open(browser, { intro: true });
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'commit' });
      await page.waitForSelector('.intro', { timeout: 5000 }).catch(() => {});
      await L.sleep(700);
      const t = Date.now();
      if (how === 'button') await page.click('.intro-skip').catch((e) => log('  skip click fail', e.message.split('\n')[0]));
      else if (how === 'Escape') await page.keyboard.press('Escape');
      else await page.mouse.click(300, 300);
      await page.waitForSelector('.intro', { state: 'detached', timeout: 3000 }).then(() => log(`  ${how}: 開場在 ${Date.now() - t} ms 內收掉`)).catch(() => log(`  ${how}: 3 秒後開場還在!`));
      const focus = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
      log(`     收掉後 focus=${focus} html.class="${await page.evaluate(() => document.documentElement.className)}"`);
      if (how === 'button') {
        await page.goto(L.BASE + 'player.html', { waitUntil: 'commit' }); await L.sleep(800);
        log('  同分頁換頁還播嗎:', (await probe(page)).intro ? '有播' : '沒播');
      }
      await ctx.close();
    }
    // 開場期間鍵盤：Tab 會不會跑到底下的頁面
    {
      const { ctx, page } = await L.open(browser, { intro: true });
      await page.goto(L.BASE + 'daily.html', { waitUntil: 'commit' });
      await page.waitForSelector('.intro'); await L.sleep(1200);
      await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
      const f = await page.evaluate(() => { const a = document.activeElement; return a ? a.tagName + ' ' + (a.className || '') + ' ' + (a.innerText || '').slice(0, 20) + ' inIntro=' + !!a.closest('.intro') : ''; });
      log('  開場期間按 2 次 Tab，焦點在:', f);
      await ctx.close();
    }
  } finally { await browser.close(); server.kill(); }
})();
