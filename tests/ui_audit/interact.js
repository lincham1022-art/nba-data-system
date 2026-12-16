/*
 * 第 2 輪：每頁把按鈕、下拉、勾選都操作一遍（通用爬蟲），再跑各頁的異常輸入
 * node interact.js [頁名過濾]  -> results/interact.json、shots/act_*.png
 */
const fs = require('fs'), path = require('path');
const L = require('./lib');
const only = process.argv[2] || '';
const results = [];
let cur = null;

function note(kind, msg, extra) { cur.notes.push({ kind, msg, ...(extra || {}) }); console.log(`   ${kind === 'BUG?' ? '!!' : '  '} ${kind} ${msg}`); }
async function step(label, page, rec, fn) {
  const c0 = rec.console.length, p0 = rec.pageerror.length, f0 = rec.failed.length;
  let err = null;
  try { await fn(); } catch (e) { err = e.message.split('\n')[0].slice(0, 200); }
  await L.sleep(250);
  const newC = rec.console.slice(c0).filter((m) => !/Failed to load resource: the server responded with a status of 404/.test(m));
  const newP = rec.pageerror.slice(p0), newF = rec.failed.slice(f0);
  const st = await L.status(page);
  const bad = /失敗|錯誤|Error|undefined|NaN|null|\[object/i.test(st);
  const s = { label, err, console: newC, pageerror: newP, failed: newF, status: st.slice(0, 160) };
  cur.steps.push(s);
  const flag = err || newC.length || newP.length || newF.length || bad;
  console.log(`   ${flag ? '!!' : 'ok'} ${label}${err ? '  ERR ' + err : ''}${newP.length ? '  PAGEERROR ' + newP[0].slice(0, 160) : ''}${newC.length ? '  CONSOLE ' + newC[0].slice(0, 160) : ''}${bad ? '  STATUS ' + st.slice(0, 100) : ''}`);
  return s;
}

/** 找出 #content 裡可以操作的東西（每次重新找，因為畫面會整塊重畫） */
async function controls(page) {
  return page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden'; };
    const root = document.getElementById('content') || document.body;
    const list = [];
    root.querySelectorAll('button, select, input[type=checkbox], th[data-k], th.sortable, [role=tab], summary').forEach((el, i) => {
      if (!vis(el) || el.disabled) return;
      const key = el.tagName + '|' + (el.id || '') + '|' + Object.entries(el.dataset).map(([k, v]) => k + '=' + v).join(',') + '|' + (el.innerText || '').trim().slice(0, 20);
      list.push({ i, tag: el.tagName, key, text: (el.innerText || el.value || '').trim().slice(0, 24), danger: /重置|刪除|送出|還原|清空|reset/i.test(el.innerText || '') });
    });
    return list;
  });
}
async function nth(page, i) {
  return page.locator('#content').locator('button, select, input[type=checkbox], th[data-k], th.sortable, [role=tab], summary').nth(i);
}

async function crawl(page, rec, url, max = 45) {
  const done = new Set();
  for (let n = 0; n < max; n++) {
    const list = await controls(page);
    const c = list.find((x) => !done.has(x.key));
    if (!c) break;
    done.add(c.key);
    const el = await nth(page, c.i);
    await step(`點 ${c.tag.toLowerCase()} "${c.text}"`, page, rec, async () => {
      if (c.tag === 'SELECT') {
        const opts = await el.evaluate((s) => [...s.options].map((o) => o.value));
        for (const v of opts.slice(0, 4)) { await el.selectOption(v).catch(() => {}); await L.sleep(120); if (!(await el.isVisible().catch(() => false))) break; }
      } else {
        await el.click({ timeout: 2000 });
        if (c.danger) { await L.sleep(500); const again = await nth(page, c.i); await again.click({ timeout: 1500 }).catch(() => {}); }
      }
    });
    await L.sleep(150);
    if (!page.url().startsWith(url.split('?')[0])) { await page.goBack().catch(() => {}); await L.ready(page, 8000); }
  }
}

async function scenario(browser, name, o, fn) {
  if (only && !name.includes(only)) return;
  console.log(`\n=== ${name}`);
  const { ctx, page, rec, gas } = await L.open(browser, o || {});
  cur = { name, steps: [], notes: [], shots: [] };
  try { await fn({ page, rec, gas, ctx }); } catch (e) { note('CRASH', e.message.split('\n')[0]); }
  cur.blocked = [...new Set(rec.blocked)].length;
  cur.gas = gas.log.filter((x) => x.action !== 'batchGet').map((x) => ({ action: x.action, ok: x.ok, out: x.out.slice(0, 200) }));
  results.push(cur);
  await ctx.close();
}
const go = async (page, p) => { await page.goto(L.BASE + p, { waitUntil: 'domcontentloaded' }); return L.ready(page); };
const snap = async (page, name, full = true) => cur.shots.push(await L.shot(page, 'act_' + name, full));
const content = (page) => L.text(page);

(async () => {
  const server = await L.startServer();
  const browser = await L.launch();
  try {
    /* ---------- 通用：每頁把東西都按一遍（桌機） ---------- */
    for (const p of ['daily.html', 'player.html', 'player.html?id=2544', 'game.html?id=22500001', 'status.html', 'trade.html', 'query.html', 'compare.html?p=2544,201939', 'db.html']) {
      await scenario(browser, 'crawl ' + p, {}, async ({ page, rec }) => {
        await go(page, p);
        await crawl(page, rec, L.BASE + p);
        await snap(page, 'crawl_' + p);
      });
    }

    /* ---------- daily ---------- */
    await scenario(browser, 'daily 異常日期', {}, async ({ page, rec }) => {
      for (const d of ['1999-01-01', 'abc', '2025-13-45', '<img src=x onerror=alert(1)>', '', '2025-10-22']) {
        await step(`date=${d}`, page, rec, async () => { await go(page, 'daily.html?date=' + encodeURIComponent(d)); });
        const t = await content(page);
        note('info', `date=${d} -> ${t.slice(0, 150)}`);
      }
      await snap(page, 'daily_nogame_date');
      // 前一日 / 後一日 鍵盤
      await go(page, 'daily.html?date=2025-10-21');
      await step('按 前一日（第一天應該 disabled）', page, rec, async () => { const b = page.locator('#prev'); note('info', 'prev disabled=' + await b.isDisabled()); });
      await step('日期欄手動清空', page, rec, async () => { const i = page.locator('#content input[type=date]').first(); await i.fill(''); await i.dispatchEvent('change'); });
      note('info', 'after empty date -> ' + (await content(page)).slice(0, 120) + ' url=' + page.url());
    });
    await scenario(browser, 'daily 預設球季 2026-27（fixture 沒資料）', { season: null }, async ({ page, rec }) => {
      await step('開 daily', page, rec, () => go(page, 'daily.html'));
      note('info', (await L.status(page)) + ' | ' + (await content(page)).slice(0, 200));
      await snap(page, 'daily_empty_season');
      for (const p of ['player.html', 'status.html', 'trade.html', 'compare.html', 'standings.html', 'mvp.html']) {
        await step('空球季 ' + p, page, rec, () => go(page, p));
        note('info', `${p} -> ${(await content(page)).slice(0, 140)}`);
      }
      await snap(page, 'mvp_empty_season');
    });

    /* ---------- player ---------- */
    await scenario(browser, 'player 異常 id 與篩選', {}, async ({ page, rec }) => {
      for (const id of ['999999', 'abc', '999', '1641705', '-5', '<script>alert(1)</script>', '2544%22%3E%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E', '']) {
        await step('id=' + id, page, rec, () => go(page, 'player.html?id=' + id));
        note('info', `id=${id} -> ${(await content(page)).slice(0, 160)}`);
        if (id === '999999') await snap(page, 'player_notfound');
        if (id === '1641705') await snap(page, 'player_nogames');
      }
      await go(page, 'player.html');
      for (const v of ['-5', '', '1e9', 'abc', '0']) {
        await step('最少場次=' + JSON.stringify(v), page, rec, async () => { const i = page.locator('#f-min'); await i.fill(v).catch(async () => { await i.evaluate((e, v) => { e.value = v; }, v); }); await i.dispatchEvent('change'); });
        note('info', `min=${v} -> url ${page.url().split('?')[1] || ''} | ${(await content(page)).slice(0, 100)}`);
      }
      for (const q of ['type=Playoffs', 'type=xyz', 'team=999', 'pos=Z', 'log=Playoffs&id=2544', 'id=2544&log=zzz']) {
        await step(q, page, rec, () => go(page, 'player.html?' + q));
        note('info', `${q} -> ${(await content(page)).slice(0, 120)}`);
      }
    });

    /* ---------- game ---------- */
    await scenario(browser, 'game 異常 id', {}, async ({ page, rec }) => {
      for (const id of ['', '0', 'nope', '22400001', '0022500001', '99999999', '<b>x</b>']) {
        await step('id=' + id, page, rec, () => go(page, 'game.html' + (id === '' ? '' : '?id=' + encodeURIComponent(id))));
        note('info', `id=${id} -> ${(await content(page)).slice(0, 160)}`);
      }
      await snap(page, 'game_bad');
    });

    /* ---------- status ---------- */
    await scenario(browser, 'status 情境編修（異常輸入）', {}, async ({ page, rec, gas }) => {
      await go(page, 'status.html?sid=5');
      await snap(page, 'status_sid5');
      note('info', 'sid=5 -> ' + (await content(page)).slice(0, 200));
      const addBtn = page.locator('#content button', { hasText: /新增傷病/ }).first();
      if (!(await addBtn.count())) { note('BUG?', '找不到「新增傷病」按鈕'); return; }
      await step('開新增傷病表單', page, rec, () => addBtn.click());
      await step('空白球員直接儲存', page, rec, () => page.click('#i-save'));
      note('info', 'empty -> ' + (await content(page)).slice(0, 140));
      await step('不存在的球員', page, rec, async () => { await page.fill('#i-player', 'Nobody Here #424242'); await page.click('#i-save'); });
      note('info', 'nonexistent -> ' + (await content(page)).slice(0, 200));
      await step('只打名字沒有 #編號', page, rec, async () => { await page.fill('#i-player', 'LeBron James'); await page.click('#i-save'); });
      note('info', 'name only -> ' + (await content(page)).slice(0, 200));
      const evil = `<img src=x onerror="window.__xss=1">'"; DROP TABLE--`;
      await step('特殊字元部位/備註 + 回歸日早於回報日', page, rec, async () => {
        await page.fill('#i-player', 'LeBron James #2544'); await page.fill('#i-body', evil); await page.fill('#i-note', evil);
        await page.fill('#i-reported', '2025-11-05'); await page.fill('#i-resolved', '2025-11-01'); await page.click('#i-save');
      });
      await L.sleep(500);
      note('info', 'resolved<reported -> ' + (await content(page)).slice(0, 220));
      await step('特殊字元 + 合法日期 儲存', page, rec, async () => {
        if (!(await page.locator('#i-save').count())) await addBtn.click();
        await page.fill('#i-player', 'LeBron James #2544').catch(() => {}); await page.fill('#i-body', evil); await page.fill('#i-note', evil);
        await page.fill('#i-reported', '2025-10-22'); await page.fill('#i-resolved', ''); await page.click('#i-save');
      });
      await L.sleep(800); await L.ready(page);
      note('info', 'saved -> ' + (await content(page)).slice(0, 220));
      note(await page.evaluate(() => window.__xss) ? 'BUG?' : 'info', 'XSS 標記 window.__xss=' + await page.evaluate(() => window.__xss));
      await snap(page, 'status_after_special');
      // 修改紀錄分頁：還原
      for (const tab of ['edits', 'discipline', 'suspension', 'roster']) {
        await step('tab ' + tab, page, rec, () => go(page, `status.html?sid=5&tab=${tab}`));
      }
      await snap(page, 'status_edits');
      note('info', 'edits tab -> ' + (await content(page)).slice(0, 300));
      note('info', 'XSS after edits tab=' + await page.evaluate(() => window.__xss));
      // 犯規表單
      await go(page, 'status.html?sid=5&tab=discipline');
      const addD = page.locator('#content button', { hasText: /新增犯規/ }).first();
      if (await addD.count()) {
        await step('新增犯規：不存在的球員', page, rec, async () => { await addD.click(); await page.fill('#d-player', 'zzz'); await page.locator('#d-player').dispatchEvent('change'); });
        note('info', 'disc nonexistent -> save disabled=' + await page.locator('#d-save').isDisabled().catch(() => 'n/a'));
        await step('新增犯規：庫里 + 技術', page, rec, async () => { await page.fill('#d-player', 'Stephen Curry #201939'); await page.locator('#d-player').dispatchEvent('change'); await L.sleep(200); await page.click('#d-save'); });
        await L.sleep(600); await L.ready(page);
        note('info', 'disc saved -> ' + (await content(page)).slice(0, 200));
      } else note('BUG?', '找不到「新增犯規」按鈕');
      note('info', 'gas writes: ' + gas.log.filter((x) => x.action !== 'batchGet').map((x) => `${x.action}:${x.ok}`).join(' '));
      for (const q of ['sid=99999', 'sid=abc', 'date=1990-01-01', 'date=xyz', 'team=999', 'type=Playoffs', 'st=zzz', 'tab=zzz', 'p=999999&tab=discipline']) {
        await step('status ' + q, page, rec, () => go(page, 'status.html?' + q));
        note('info', `${q} -> ${(await content(page)).slice(0, 120)}`);
      }
    });

    /* ---------- trade ---------- */
    await scenario(browser, 'trade 完整流程 + 異常', {}, async ({ page, rec, gas }) => {
      await go(page, 'trade.html?sid=5');
      note('info', 'sid=5 -> ' + (await content(page)).slice(0, 160));
      await step('什麼都沒勾就檢查', page, rec, async () => { const b = page.locator('#btn-check'); note('info', 'btn-check disabled=' + await b.isDisabled()); });
      await step('勾 LeBron', page, rec, async () => {
        const box = page.locator('#content input[type=checkbox][data-kind]').first(); await box.check();
      });
      note('info', 'preview -> ' + (await L.text(page, '#pv')).slice(0, 200));
      await step('後端檢查', page, rec, async () => { await page.click('#btn-check'); });
      await L.sleep(500);
      note('info', 'check -> ' + (await L.text(page, '#res')).slice(0, 250));
      await step('全部勾起來', page, rec, async () => { const all = page.locator('#content input[type=checkbox][data-kind]'); for (let i = 0; i < await all.count(); i++) await all.nth(i).check().catch(() => {}); });
      await step('送出（按兩次確認）', page, rec, async () => { await page.click("#btn-submit"); await L.sleep(500); await page.click("#btn-submit"); });
      await L.sleep(800); await L.ready(page);
      note('info', 'submit -> ' + (await content(page)).slice(0, 300));
      await snap(page, 'trade_after_submit');
      await step('連點送出 5 次（重複送出？）', page, rec, async () => {
        const all = page.locator('#content input[type=checkbox][data-kind]'); if (await all.count()) await all.first().check().catch(() => {});
        for (let i = 0; i < 5; i++) await page.click('#btn-submit', { timeout: 800 }).catch(() => {});
      });
      await L.sleep(800);
      note('info', 'submit calls so far: ' + gas.log.filter((x) => x.action === 'submitTrade').length);
      await step('新情境：空白名稱', page, rec, async () => { await page.fill('#n-name', ''); await page.click('#btn-create'); });
      await L.sleep(600); await L.ready(page);
      note('info', 'empty name -> ' + (gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0] || {}).out + ' | ' + (await L.status(page)).slice(0, 120));
      await step('新情境：特殊字元名稱 + 範圍外日期', page, rec, async () => { await page.fill('#n-name', `<img src=x onerror="window.__xss=2">'"\\`); await page.fill('#n-date', '1990-01-01'); await page.click('#btn-create'); });
      await L.sleep(800); await L.ready(page);
      note('info', 'evil name -> ' + (gas.log.filter((x) => x.action === 'createScenario').slice(-1)[0] || {}).out);
      note(await page.evaluate(() => window.__xss) ? 'BUG?' : 'info', 'XSS window.__xss=' + await page.evaluate(() => window.__xss));
      await snap(page, 'trade_after_create');
      await step('重置（按兩次）', page, rec, async () => { await page.click("#btn-reset"); await L.sleep(500); await page.click("#btn-reset"); });
      await L.sleep(800); await L.ready(page);
      note('info', 'reset -> ' + (gas.log.filter((x) => x.action === 'resetScenario').slice(-1)[0] || {}).out);
      note('info', 'gas writes: ' + gas.log.filter((x) => x.action !== 'batchGet').map((x) => `${x.action}:${x.ok}`).join(' '));
      for (const q of ['sid=99999', 'sid=-1', 'sid=abc']) { await step('trade ' + q, page, rec, () => go(page, 'trade.html?' + q)); note('info', `${q} -> ${(await content(page)).slice(0, 100)}`); }
    });
    await scenario(browser, 'trade 寫入失敗（Apps Script 回 500 / HTML）', { gasMode: (req) => (/submitTrade|validateTrade|createScenario/.test(req.postData() || '') ? 'html' : 'ok') }, async ({ page, rec }) => {
      await go(page, 'trade.html?sid=5');
      await step('勾一個 + 後端檢查', page, rec, async () => { await page.locator('#content input[type=checkbox][data-kind]').first().check(); await page.click('#btn-check'); });
      await L.sleep(800);
      note('info', 'check (html) -> ' + (await L.text(page, '#res')).slice(0, 200) + ' | status ' + (await L.status(page)).slice(0, 120));
      await step('送出', page, rec, async () => { await page.click("#btn-submit"); await L.sleep(500); await page.click("#btn-submit"); });
      await L.sleep(800);
      note('info', 'submit (html) -> ' + (await content(page)).slice(0, 250));
      note('info', 'buttons disabled after failure: check=' + await page.locator('#btn-check').isDisabled().catch(() => 'n/a') + ' submit=' + await page.locator('#btn-submit').isDisabled().catch(() => 'n/a'));
      await snap(page, 'trade_write_fail');
    });

    /* ---------- query ---------- */
    await scenario(browser, 'query 異常輸入', {}, async ({ page, rec }) => {
      await go(page, 'query.html');
      const ex = page.locator('#content select').first();
      const opts = await ex.evaluate((s) => [...s.options].map((o) => o.value));
      for (const v of opts.slice(1)) { await step('範例 ' + v, page, rec, async () => { await ex.selectOption(v); await L.sleep(200); const run = page.locator('#content button', { hasText: '執行查詢' }); if (await run.count()) await run.click(); }); }
      await go(page, 'query.html');
      for (const v of ['', 'abc', `'; DROP TABLE players;--`, '<img src=x onerror=window.__xss=3>', '1e400', '-0', '   ']) {
        await step('WHERE 值=' + JSON.stringify(v), page, rec, async () => {
          const i = page.locator('input[data-f=val]').first(); await i.fill(v); await i.dispatchEvent('change');
          await page.locator('#content button', { hasText: '執行查詢' }).click();
        });
        note('info', `val=${JSON.stringify(v)} -> ${(await L.text(page, '#content')).match(/結果[^。]{0,60}/)?.[0] || ''} | SQL: ${((await page.locator('pre, code').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').match(/WHERE.{0,80}/)?.[0] || ''}`);
      }
      note(await page.evaluate(() => window.__xss) ? 'BUG?' : 'info', 'XSS window.__xss=' + await page.evaluate(() => window.__xss));
      for (const v of ['-5', '0', '1e9', 'abc', '2.5']) {
        await step('LIMIT=' + v, page, rec, async () => { const i = page.locator('#limit'); await i.evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v); await page.locator('#content button', { hasText: '執行查詢' }).click(); });
        note('info', `limit=${v} -> ${(await L.text(page, '#content')).match(/結果 ?\d+ ?筆/)?.[0] || '?'} SQL ${((await page.locator('pre').first().innerText().catch(() => '')) || '').match(/LIMIT.*$/m)?.[0] || '(no LIMIT)'}`);
      }
      await step('清空 SELECT 全部欄位後執行', page, rec, async () => { await page.locator('#content button', { hasText: '清除' }).first().click(); await page.locator('#content button', { hasText: '執行查詢' }).click(); });
      note('info', 'no select -> ' + (await L.text(page, '#content')).match(/結果.{0,80}/)?.[0]);
      await step('下載 CSV', page, rec, async () => {
        await go(page, 'query.html'); const i = page.locator('input[data-f=val]').first(); await i.fill('0'); await i.dispatchEvent('change');
        await page.locator('#content button', { hasText: '執行查詢' }).click(); await L.sleep(200);
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 4000 }), page.click('#csv')]);
        const f = path.join(__dirname, 'results', 'query.csv'); await dl.saveAs(f);
        const buf = fs.readFileSync(f); note('info', `csv ${dl.suggestedFilename()} ${buf.length}B BOM=${buf[0] === 0xef} head=${buf.toString('utf8').split('\n')[0].slice(0, 120)}`);
      });
      for (const q of ['q=garbage', 'q=%7B%22from%22%3A%22nope%22%7D', 'q=' + encodeURIComponent(Buffer.from('{"from":"players","select":["<img src=x onerror=window.__xss=4>"]}').toString('base64'))]) {
        await step('query ' + q.slice(0, 40), page, rec, () => go(page, 'query.html?' + q));
        note('info', `${q.slice(0, 40)} -> ${(await content(page)).slice(0, 120)}`);
      }
      note(await page.evaluate(() => window.__xss) ? 'BUG?' : 'info', 'XSS window.__xss=' + await page.evaluate(() => window.__xss));
      await snap(page, 'query_bad');
    });

    /* ---------- compare ---------- */
    await scenario(browser, 'compare 異常輸入', {}, async ({ page, rec }) => {
      for (const p of ['garbage', '999999', '2544,2544,2544,2544,2544,2544,2544', '2544@1999-00,201939', ',,,', '<img src=x onerror=window.__xss=5>', '2544@2024-25,2544@2025-26']) {
        await step('p=' + p, page, rec, () => go(page, 'compare.html?p=' + encodeURIComponent(p)));
        note('info', `p=${p} -> ${(await content(page)).slice(0, 160)}`);
      }
      await snap(page, 'compare_multi');
      await go(page, 'compare.html');
      for (const v of ['Nobody', '', '<b>x</b>', 'james', 'Jokić', 'jokic']) {
        await step('名字=' + JSON.stringify(v), page, rec, async () => { const i = page.locator('input.f-name').first(); await i.fill(v); await i.dispatchEvent('change'); await i.press('Enter').catch(() => {}); });
        note('info', `name=${v} -> url ${decodeURIComponent(page.url().split('?')[1] || '')} | ${(await content(page)).slice(0, 100)}`);
      }
      note(await page.evaluate(() => window.__xss) ? 'BUG?' : 'info', 'XSS window.__xss=' + await page.evaluate(() => window.__xss));
    });

    /* ---------- db ---------- */
    await scenario(browser, 'db 各分頁 + 異常參數', {}, async ({ page, rec }) => {
      await go(page, 'db.html');
      const tabs = await page.locator('#content button[data-tab]').evaluateAll((bs) => bs.map((b) => b.dataset.tab));
      for (const t of tabs) { await step('tab ' + t, page, rec, () => go(page, 'db.html?tab=' + t)); await snap(page, 'db_' + t); }
      for (const q of ['tab=zzz', 'tab=tables&t=nope', 'tab=tables&t=__proto__', 'tab=tables&t=constructor', 'tab=erd&g=zzz', 'tab=erd&full=1']) {
        await step('db ' + q, page, rec, () => go(page, 'db.html?' + q));
        note('info', `${q} -> ${(await content(page)).slice(0, 120)}`);
      }
    });

    /* ---------- 資料缺欄位 ---------- */
    for (const p of ['daily.html', 'player.html', 'player.html?id=2544', 'game.html?id=22500001', 'status.html', 'trade.html?sid=5', 'query.html', 'compare.html?p=2544,201939', 'db.html?tab=tables&t=players', 'standings.html']) {
      await scenario(browser, 'broken ' + p, { variant: 'broken' }, async ({ page, rec }) => {
        await step('開 ' + p, page, rec, () => go(page, p));
        note('info', (await L.status(page)).slice(0, 120) + ' | ' + (await content(page)).slice(0, 220));
        await snap(page, 'broken_' + p);
      });
    }

    /* ---------- 讀取失敗 ---------- */
    for (const [mode, label] of [['http500', 'Apps Script 500'], ['html', 'Apps Script 回登入頁 HTML'], ['abort', '連線失敗']]) {
      await scenario(browser, 'readfail ' + label, { gasMode: mode }, async ({ page, rec }) => {
        await step('開 daily', page, rec, () => go(page, 'daily.html'));
        await page.waitForFunction(() => /失敗|沒有|不是/.test((document.getElementById('status') || {}).textContent || ''), null, { timeout: 15000 }).catch(() => {});
        note('info', 'status -> ' + (await L.status(page)).slice(0, 200) + ' | content: ' + (await content(page)).slice(0, 120));
        await snap(page, 'readfail_' + mode, false);
      });
    }
  } finally {
    await browser.close(); server.kill();
    fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'results', `interact${only ? '_' + only.replace(/\W+/g, '_') : ''}.json`), JSON.stringify(results, null, 1));
  }
})();
