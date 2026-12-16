/*
 * 第 1 輪：每頁桌機 + 手機各開一次，收 console 錯誤、失敗請求、跑版，全頁截圖
 * node sweep.js  -> shots/sweep_*.png、results/sweep.json
 */
const fs = require('fs'), path = require('path');
const L = require('./lib');

const PAGES = [
  'daily.html', 'daily.html?date=2025-10-23', 'player.html', 'player.html?id=2544', 'player.html?id=201939', 'game.html?id=22500001', 'game.html?id=42500101',
  'status.html', 'status.html?tab=discipline', 'status.html?tab=suspension', 'trade.html', 'query.html', 'compare.html', 'compare.html?p=2544,201939',
  'db.html', 'db.html?tab=erd', 'db.html?tab=tables', 'standings.html', 'team.html', 'weekly.html', 'mvp.html', 'salary.html', 'coach.html', 'edit.html', 'api_test.html',
];

(async () => {
  const server = await L.startServer();
  const browser = await L.launch();
  const out = [];
  try {
    for (const vp of ['desktop', 'mobile']) {
      for (const p of PAGES) {
        const { ctx, page, rec } = await L.open(browser, { vp });
        const t0 = Date.now();
        await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' });
        const ok = await L.ready(page);
        const lay = await L.layout(page);
        const file = await L.shot(page, `sweep_${vp}_${p}`);
        const st = await L.status(page);
        out.push({ vp, page: p, ok, ms: Date.now() - t0, status: st, layout: lay, ...rec, gas: undefined, shot: file });
        console.log(`${vp.padEnd(7)} ${p.padEnd(30)} ${ok ? 'ok ' : 'TIMEOUT'} scrollW=${lay.scrollW}/${lay.W} over=${lay.overCount} err=${rec.console.length + rec.pageerror.length} fail=${rec.failed.length + rec.http.length}  ${st.slice(0, 70)}`);
        await ctx.close();
      }
    }
  } finally {
    await browser.close(); server.kill();
    fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'results', 'sweep.json'), JSON.stringify(out, null, 1));
  }
})();
