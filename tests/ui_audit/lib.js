/*
 * 共用：本機靜態伺服器、Playwright 情境（攔截所有對外請求）、錯誤收集、跑版檢查、截圖
 * Playwright 不放在 repo：NODE_PATH 指到裝好 playwright 的資料夾（見 README.md）
 */
const path = require('path'), fs = require('fs'), { spawn } = require('child_process');
const { chromium } = require('playwright');
const makeGas = require('./mock_gas');

const ROOT = path.join(__dirname, '..', '..');
const PORT = Number(process.env.PORT || 8765);
const BASE = `http://127.0.0.1:${PORT}/`;
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = { desktop: { width: 1366, height: 800 }, mobile: { width: 390, height: 844 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const p = spawn('py', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: path.join(ROOT, 'web'), stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + 'daily.html'); if (r.ok) return p; } catch (e) { /* 還沒起來 */ }
    await sleep(200);
  }
  p.kill(); throw new Error('http.server 沒起來');
}

async function launch() {
  const exe = process.env.CHROME || path.join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium_headless_shell-1228', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  return chromium.launch(fs.existsSync(exe) ? { executablePath: exe } : {});
}

/**
 * 開一個隔離的 context + page
 * o.vp 'desktop'|'mobile'；o.season（null = 不設，用網站預設）；o.intro true = 要播開場
 * o.gas 假 Apps Script 實例；o.gasDelay ms；o.gasMode 'ok'|'http500'|'html'|'hang'|'abort'
 * o.arena 'ok'|'404'|{delay}；o.motionDelay ms；o.ls 額外 localStorage
 */
async function open(browser, o = {}) {
  const gas = o.gas || makeGas({ variant: o.variant || 'normal' });
  const ctx = await browser.newContext({ viewport: VIEWPORTS[o.vp || 'desktop'], acceptDownloads: true, reducedMotion: o.reducedMotion || 'no-preference',
    isMobile: o.vp === 'mobile', hasTouch: o.vp === 'mobile', deviceScaleFactor: 1 });
  const ls = Object.assign({}, o.season === null ? {} : { 'nba.season': o.season || '2025-26' }, o.ls || {});
  await ctx.addInitScript(({ ls, intro }) => {
    try {
      if (!sessionStorage.getItem('__init')) {
        sessionStorage.setItem('__init', '1');
        Object.entries(ls).forEach(([k, v]) => localStorage.setItem(k, v));
        if (!intro) sessionStorage.setItem('nba.introSeen', '1');
      }
    } catch (e) { /* about:blank */ }
  }, { ls, intro: !!o.intro });

  const rec = { console: [], pageerror: [], failed: [], http: [], blocked: [], gas: gas.log };
  // 「不回應」的請求等到 context 關掉就放掉（不然 node 要多等 10 分鐘才結束）
  // （ctx.close() 會等 route 處理完，所以要在呼叫 close 時就先放掉，不能等 close 事件）
  let markClosed; const closed = new Promise((r) => { markClosed = r; });
  const origClose = ctx.close.bind(ctx); ctx.close = (...x) => { markClosed(); return origClose(...x); };
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname === 'script.google.com') {
      if (o.gasDelay) await sleep(o.gasDelay);
      const mode = typeof o.gasMode === 'function' ? o.gasMode(req) : (o.gasMode || 'ok');
      if (mode === 'hang') { // 計時器 unref：不要因為它讓 node 結束不了
        await Promise.race([new Promise((r) => setTimeout(r, 600000).unref()), closed]); return route.abort().catch(() => {}); }
      if (mode === 'abort') return route.abort('connectionrefused');
      if (mode === 'http500') return route.fulfill({ status: 500, contentType: 'text/html', body: '<html>Internal error</html>', headers: { 'access-control-allow-origin': '*' } });
      if (mode === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><html><body>Sign in - Google Accounts</body></html>', headers: { 'access-control-allow-origin': '*' } });
      const body = req.method() === 'POST' ? gas.post(req.postData() || '') : gas.get(Object.fromEntries(u.searchParams));
      return route.fulfill({ status: 200, contentType: 'application/json', body, headers: { 'access-control-allow-origin': '*' } });
    }
    if (u.hostname === '127.0.0.1') {
      if (/img\/arena\.jpg$/.test(u.pathname) && o.arena) {
        if (o.arena === '404') return route.fulfill({ status: 404, body: 'not found' });
        if (o.arena.delay) await sleep(o.arena.delay);
      }
      if (/js\/motion\.js$/.test(u.pathname) && o.motionDelay) await sleep(o.motionDelay);
      if (o.slowAll) await sleep(o.slowAll);
      return route.continue();
    }
    // 對外一律不連：sheets.googleapis.com 不該出現；cdn.nba.com 照片、jsdelivr mermaid 記下來回 404
    rec.blocked.push(`${req.method()} ${u.hostname}${u.pathname}`.slice(0, 140));
    if (u.hostname === 'sheets.googleapis.com') return route.abort('blockedbyclient');
    return route.fulfill({ status: 404, body: '' });
  });

  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) rec.console.push(`[${m.type()}] ${m.text()}`.slice(0, 400)); });
  page.on('pageerror', (e) => rec.pageerror.push(String(e && e.stack || e).slice(0, 500)));
  page.on('requestfailed', (r) => { const h = new URL(r.url()).hostname; if (h === '127.0.0.1' || h === 'script.google.com') rec.failed.push(`${r.method()} ${r.url().slice(0, 120)} ${r.failure() && r.failure().errorText}`); });
  page.on('response', (r) => { const h = new URL(r.url()).hostname; if (h === '127.0.0.1' && r.status() >= 400) rec.http.push(`${r.status()} ${r.url()}`); });
  page.on('dialog', (d) => { rec.console.push(`[dialog:${d.type()}] ${d.message()}`.slice(0, 300)); d.dismiss().catch(() => {}); });
  return { ctx, page, rec, gas };
}

/** 等頁面讀完：狀態列不再是「讀取資料…」 */
async function ready(page, timeout = 20000) {
  try {
    await page.waitForFunction(() => {
      const s = document.getElementById('status');
      return s && s.textContent && !/讀取資料/.test(s.textContent) && !document.querySelector('.intro');
    }, null, { timeout });
  } catch (e) { return false; }
  await sleep(250);
  return true;
}

/** 跑版：橫向捲軸、超出視窗（且不在可捲動容器裡）的元素、文字被裁掉的按鈕 */
async function layout(page) {
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const d = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + ` "${(el.innerText || el.value || '').trim().slice(0, 30).replace(/\s+/g, ' ')}"`;
    const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const ox = getComputedStyle(p).overflowX; if (/(auto|scroll|hidden|clip)/.test(ox)) return true; } return false; };
    const over = [], clipped = [];
    document.querySelectorAll('body *').forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if ((r.right > W + 2 || r.left < -2) && !inScroller(el)) over.push(`${d(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      if (/^(BUTTON|A|LABEL|TH)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 2 && cs.overflow !== 'visible') clipped.push(d(el));
    });
    // 只留最外層的（子元素跟著父元素超出就不重複列）
    return { W, scrollW: document.documentElement.scrollWidth, over: over.slice(0, 12), overCount: over.length, clipped: clipped.slice(0, 8) };
  });
}

async function shot(page, name, full = true) {
  const f = path.join(SHOTS, name.replace(/[^\w.-]+/g, '_') + '.png');
  await page.screenshot({ path: f, fullPage: full }).catch((e) => console.log('screenshot fail', name, e.message));
  return path.relative(__dirname, f);
}

const text = (page, sel = '#content') => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : '(沒有 ' + s + ')'; }, sel).catch(() => '');
const status = (page) => text(page, '#status');

module.exports = { BASE, SHOTS, VIEWPORTS, sleep, startServer, launch, open, ready, layout, shot, text, status, makeGas };
