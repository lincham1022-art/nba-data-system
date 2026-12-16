/*
 * NBA 資料整理系統 - 共用畫面工具（導覽列、設定、讀取狀態、可排序表格、格式）
 * 要先載入 datastore.js
 * 設定存在 localStorage（nba.gasUrl / nba.writeKey / nba.sheetId / nba.apiKey / nba.season），跟 api_test.html 共用
 * 公開網站：SITE.gasUrl 寫死 Apps Script 網址 -> 訪客不用設定就能看；資料由 Apps Script 代讀，網頁上沒有 API 金鑰
 */
(function () {
  'use strict';
  const NBA = window.NBA = window.NBA || {};

  /* ---------- 籃球動態（js/motion.js）：從 ui.js 同一個資料夾自動載入，各頁不用另外加 <script> ---------- */
  const motionReady = new Promise((resolve) => {
    if (NBA.motion) { resolve(NBA.motion); return; }
    const me = document.currentScript;
    const sc = document.createElement('script');
    sc.src = (me && me.src ? me.src.replace(/ui\.js(\?.*)?$/, '') : 'js/') + 'motion.js';
    sc.onload = () => resolve(NBA.motion || null);
    sc.onerror = () => resolve(null); // 沒有動畫檔也照常運作
    document.head.appendChild(sc);
  });
  /** 這一頁的中文標題（<title> 的「 - 」前面）與英文眉標（CSS 的 --eyebrow） */
  function pageLabel() {
    const title = document.title.split(' - ')[0].trim();
    let eyebrow = '';
    try { eyebrow = getComputedStyle(document.body).getPropertyValue('--eyebrow').trim().replace(/^["']|["']$/g, ''); } catch (e) { /* 忽略 */ }
    return { title, eyebrow: eyebrow === 'none' ? '' : eyebrow };
  }

  /* ---------- 設定 ---------- */
  // 網站預設值：部署 Apps Script 後把 /exec 網址貼在這裡（這不是密碼，公開沒關係；寫入另外要「寫入密碼」）
  const SITE = {
    gasUrl: 'https://script.google.com/macros/s/AKfycbxb2t_VSDrFwpxWpGhf4XWoH5tVKkk01hUAi1iTmsUd8eMqU2At9klgaoDgp3w3fp6evg/exec',
  };
  const CFG = [
    ['gasUrl', 'Apps Script 網址（讀取與寫入）', SITE.gasUrl || 'https://script.google.com/macros/s/…/exec'],
    ['writeKey', '寫入密碼（模擬交易、沙盒修改才需要）', 'Apps Script 指令碼屬性 WRITE_KEY'],
    ['sheetId', '試算表 ID（選填，本機直接讀才要）', '網址 /d/ 與 /edit 之間'],
    ['apiKey', 'Google API 金鑰（選填，本機直接讀才要）', 'AIza…'],
    ['season', '球季', NBA.DEFAULT_SEASON],
  ];
  const ls = {
    get: (k) => { try { return localStorage.getItem('nba.' + k) || ''; } catch (e) { return ''; } },
    set: (k, v) => { try { localStorage.setItem('nba.' + k, v); } catch (e) { /* 無痕模式 */ } },
  };
  function config() {
    const c = {};
    CFG.forEach(([k]) => { c[k] = ls.get(k).trim(); });
    c.gasUrl = c.gasUrl || SITE.gasUrl;
    c.season = c.season || NBA.DEFAULT_SEASON;
    return c;
  }

  /* ---------- 格式 ---------- */
  const esc = (v) => String(v === null || v === undefined ? '' : v)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNil = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && isNaN(v));
  const fmt = {
    n0: (v) => (isNil(v) ? '-' : Math.round(v).toLocaleString()),
    n1: (v) => (isNil(v) ? '-' : Number(v).toFixed(1)),
    pct: (v) => (isNil(v) ? '-' : (v * 100).toFixed(1) + '%'),
    signed: (v) => (isNil(v) ? '-' : (v > 0 ? '+' : '') + (Number.isInteger(v) ? v : Number(v).toFixed(1))),
    money: (v) => (isNil(v) ? '-' : '$' + Math.round(v).toLocaleString()),
    ma: (m, a) => `${m ?? 0}-${a ?? 0}`,
    date: (d) => (d ? String(d).slice(0, 10) : '-'),
    weekday: (d) => (d ? '日一二三四五六'[new Date(d + 'T00:00:00').getDay()] : ''),
  };
  const age = (birth, ref) => {
    if (!birth) return null;
    const b = new Date(birth + 'T00:00:00'), r = ref ? new Date(ref + 'T00:00:00') : new Date();
    let a = r.getFullYear() - b.getFullYear();
    if (r.getMonth() < b.getMonth() || (r.getMonth() === b.getMonth() && r.getDate() < b.getDate())) a--;
    return a;
  };
  const GAME_TYPE = { Regular: '例行賽', Playoffs: '季後賽' };
  const STATUS = { out: '缺陣', doubtful: '可能缺陣', questionable: '出賽成疑', probable: '可能出賽', available: '可出賽' };

  /* ---------- 連結 ---------- */
  const link = {
    player: (store, pid) => `<a href="player.html?id=${encodeURIComponent(pid)}">${esc(store.player(pid).name)}</a>`,
    team: (t, text) => (t && t.id ? `<a href="team.html?team=${encodeURIComponent(t.id)}">${text === undefined ? esc(t.abbr) : text}</a>` : esc(text || '-')),
    game: (gid, text) => `<a href="game.html?id=${encodeURIComponent(gid)}">${text}</a>`,
    day: (date, text) => `<a href="daily.html?date=${encodeURIComponent(date)}">${text || esc(date)}</a>`,
  };
  /** 「LAL vs BOS」/「LAL @ BOS」 */
  const matchup = (store, r) => `${esc(store.team(r.team_id).abbr)} ${r.home ? 'vs' : '@'} ${esc(store.team(r.opp_id).abbr)}`;
  /** 「32 分 10 籃板 8 助攻」 */
  /** 「33 分 10 籃板」-> 每組「數字＋單位」包成一個不會被拆開的單位，組與組之間有固定間距（摘要卡用） */
  function numUnits(text) {
    const groups = [];
    String(text).replace(/(-?\d+(?:\.\d+)?%?)\s*([^\d\s-][^\d\s]*)?/g, (m, n, u) => { groups.push(`<span class="sg"><b>${esc(n)}</b>${u ? `<i>${esc(u)}</i>` : ''}</span>`); return m; });
    return `<span class="nu">${groups.join('')}</span>`;
  }
  /** 一串用「・」分開的小字：每段不拆行，段與段之間才換行 */
  const segs = (items) => items.filter(Boolean).map((x) => `<span class="seg">${x}</span>`).join('<span class="dot">・</span>');
  /** 主要三組（得分、籃板、助攻）與額外表現（抄截、阻攻 3 個以上）分開 */
  const statMain = (r) => `${r.pts} 分 ${r.reb} 籃板 ${r.ast} 助攻`;
  const statExtra = (r) => [r.stl >= 3 ? `${r.stl} 抄截` : '', r.blk >= 3 ? `${r.blk} 阻攻` : ''].filter(Boolean).join(' ');

  function statLine(r) {
    const parts = [`${r.pts} 分`, `${r.reb} 籃板`, `${r.ast} 助攻`];
    if (r.stl >= 3) parts.push(`${r.stl} 抄截`);
    if (r.blk >= 3) parts.push(`${r.blk} 阻攻`);
    return parts.join(' ');
  }
  const shooting = (r) => `投 ${fmt.ma(r.fgm, r.fga)}・三分 ${fmt.ma(r.fg3m, r.fg3a)}・罰 ${fmt.ma(r.ftm, r.fta)}`;

  /* ---------- 網址參數 ---------- */
  const param = (k) => new URLSearchParams(location.search).get(k) || '';
  let rerender = null;
  /** 換參數不重新整理頁面（上一頁可回去） */
  function go(params, replace, clean) {
    const q = new URLSearchParams(clean ? '' : location.search); // clean：清掉其他參數（例如從總覽篩選跳到單一球員）
    Object.entries(params).forEach(([k, v]) => (v === '' || v === null || v === undefined ? q.delete(k) : q.set(k, v)));
    history[replace ? 'replaceState' : 'pushState'](null, '', '?' + q.toString());
    if (rerender) rerender();
    if (!replace) window.scrollTo(0, 0);
  }
  window.addEventListener('popstate', () => rerender && rerender());

  /* ---------- 可排序表格 ---------- */
  /**
   * columns: [{ key, label, num, value(r), render(r), fmt(v), title, sort:false }]
   * opts: { rows, sortKey, sortDir, limit, empty, foot (HTML), rowClass(r) }
   */
  // 表頭英文縮寫的中文說明：表格下方直接列出（不靠滑鼠懸停，投影與手機都看得到）
  const ABBR = { GP: '出賽', GS: '先發', MIN: '上場分鐘', PTS: '得分', REB: '籃板', OREB: '進攻籃板', DREB: '防守籃板', AST: '助攻', STL: '抄截',
    BLK: '阻攻', TOV: '失誤', PF: '犯規', FG: '投籃 命中/出手', '3P': '三分 命中/出手', FT: '罰球 命中/出手', 'FG%': '投籃命中率', '3P%': '三分命中率',
    'FT%': '罰球命中率', 'TS%': '真實命中率', '+/-': '在場時球隊淨勝分', PER: '球員效率值', WS: '勝利貢獻值', WS48: '每 48 分鐘勝利貢獻',
    'WS/48': '每 48 分鐘勝利貢獻', BPM: '每百回合正負值貢獻', VORP: '高於替補球員的價值', GmSc: 'Game Score（單場表現分）' };
  const abbrNote = (columns) => {
    const seen = [...new Set(columns.map((c) => c.label).filter((l) => ABBR[l]))];
    return seen.length ? `<div class="abbr-note">${seen.map((l) => `<b>${esc(l)}</b> ${esc(ABBR[l])}`).join('　')}</div>` : '';
  };

  function table(container, columns, opts) {
    const state = { key: opts.sortKey || null, dir: opts.sortDir || 'desc' };
    const val = (c) => c.value || ((r) => r[c.key]);
    function draw() {
      let list = opts.rows.slice();
      const col = columns.find((c) => c.key === state.key);
      if (col) {
        const f = val(col), mul = state.dir === 'asc' ? 1 : -1;
        list.sort((a, b) => {
          const va = f(a), vb = f(b), na = isNil(va), nb = isNil(vb);
          if (na || nb) return na - nb; // 空值永遠在最後
          return (va < vb ? -1 : va > vb ? 1 : 0) * mul;
        });
      }
      if (opts.limit) list = list.slice(0, opts.limit);
      if (!opts.rows.length) { container.innerHTML = `<div class="empty">${opts.empty || '沒有資料'}</div>`; return; }
      const th = columns.map((c) => {
        const cls = [c.num ? 'num' : '', c.sort === false ? '' : 'sortable', state.key === c.key ? state.dir : ''].join(' ');
        return `<th data-k="${esc(c.key)}" class="${cls}"${c.title ? ` title="${esc(c.title)}"` : ''}>${esc(c.label)}</th>`;
      }).join('');
      const body = list.map((r) => `<tr${opts.rowClass ? ` class="${opts.rowClass(r)}"` : ''}>${columns.map((c) => {
        const v = val(c)(r);
        const html = c.render ? c.render(r) : c.fmt ? esc(c.fmt(v)) : esc(isNil(v) ? '-' : v);
        const cls = [c.num ? 'num' : '', c.strong ? 'strong' : '', state.key === c.key ? 'sorted' : ''].filter(Boolean).join(' ');
        return `<td${cls ? ` class="${cls}"` : ''}>${html}</td>`;
      }).join('')}</tr>`).join('');
      container.innerHTML = `<div class="tablewrap"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody>${opts.foot ? `<tfoot>${opts.foot}</tfoot>` : ''}</table></div>${abbrNote(columns)}`;
      container.querySelectorAll('th.sortable').forEach((h) => h.addEventListener('click', () => {
        const k = h.dataset.k, c = columns.find((x) => x.key === k);
        state.dir = state.key === k ? (state.dir === 'asc' ? 'desc' : 'asc') : (c.num ? 'desc' : 'asc');
        state.key = k;
        draw();
      }));
    }
    draw();
  }

  /* ---------- 全站沙盒（F5）：選了情境，各頁看到的就是「真實資料 + 這個情境的修改」 ---------- */
  // 沙盒用到的表（都在 VOLATILE：每次重讀、不進快取）
  const SANDBOX_TABLES = ['scenarios', 'scenario_rosters', 'scenario_players', 'scenario_contracts', 'scenario_ratings', 'scenario_injuries', 'scenario_discipline'];
  const sandboxId = () => Number(ls.get('scenario')) || 0;
  function setSandbox(sid) { ls.set('scenario', sid ? String(sid) : ''); }
  /** 'yyyy-mm-dd' -> 球季（9 月以後算下一季的開頭） */
  function seasonOfDate(d) {
    const y = Number(String(d).slice(0, 4)), m = Number(String(d).slice(5, 7));
    const st = m >= 9 ? y : y - 1;
    return `${st}-${String((st + 1) % 100).padStart(2, '0')}`;
  }
  /** 套用全站沙盒；情境不存在或不是這一季 -> 不套用（回傳原因） */
  function applySandbox(store) {
    const sid = sandboxId();
    if (!sid) return null;
    const sc = store.rows('scenarios').find((r) => Number(r.scenario_id) === sid);
    if (!sc) { setSandbox(0); return { off: '情境已不存在，回到真實資料' }; }
    const season = seasonOfDate(sc.base_date);
    if (season !== store.season) return { off: `沙盒「${sc.name}」是 ${season} 的情境，這一季顯示真實資料`, sc };
    store.useScenario(sid);
    return { sc };
  }
  function sandboxBar(info, page) {
    const old = document.getElementById('sandbox-bar');
    if (old) old.remove();
    if (!info) return;
    const div = document.createElement('div');
    div.id = 'sandbox-bar';
    div.className = 'sandbox-bar' + (info.off ? ' off' : '');
    div.innerHTML = info.off ? `${esc(info.off)}　<button class="ghost sm" data-ui="sb-exit">離開沙盒</button>`
      : `<span class="sb-tag">SANDBOX</span><b>模擬資料</b>　${esc(info.sc.name)}（#${Number(info.sc.scenario_id)}）・看到的是修改後的資料，真實資料沒動
        ${page === 'edit' ? '' : '<a href="edit.html">修改球員 →</a>'}<button class="ghost sm" data-ui="sb-exit">回到真實資料</button>`;
    const st = document.getElementById('status');
    st.parentNode.insertBefore(div, st);
    div.querySelector('[data-ui=sb-exit]').addEventListener('click', () => { setSandbox(0); location.reload(); });
  }

  /* ---------- 導覽列與設定 ---------- */
  function seasonOptions(cur) {
    const list = (NBA.SEASONS || [NBA.DEFAULT_SEASON]).slice();
    if (cur && !list.includes(cur)) list.unshift(cur);
    return list.map((s) => `<option value="${esc(s)}"${s === cur ? ' selected' : ''}>${esc(s)}${s === NBA.DEFAULT_SEASON ? '（進行中）' : ''}</option>`).join('');
  }

  function mountHeader(active) {
    // 頁面代號（CSS 用來決定英文眉標，例如 trade -> TRADE LAB）；每週最佳與每日共用導覽項目，所以用檔名
    document.body.dataset.page = (location.pathname.split('/').pop() || 'daily.html').replace(/\.html$/, '') || 'daily';
    const pages = [['daily', 'daily.html', '每日最佳'], ['standings', 'standings.html', '戰績'], ['team', 'team.html', '球隊'], ['mvp', 'mvp.html', 'MVP'], ['player', 'player.html', '球員'], ['compare', 'compare.html', '比較'], ['status', 'status.html', '狀態看板'], ['coach', 'coach.html', '教練團'], ['salary', 'salary.html', '薪資空間'], ['trade', 'trade.html', '模擬交易'], ['db', 'db.html', '資料庫'], ['query', 'query.html', '查詢']];
    const h = document.createElement('header');
    h.className = 'topbar';
    h.innerHTML = `<div class="wrap">
      <a class="brand" href="daily.html">NBA 資料整理系統</a>
      <nav>${pages.map(([k, href, t]) => `<a href="${href}"${k === active ? ' class="on"' : ''}>${t}</a>`).join('')}</nav>
      <div class="tools"><a class="sandbox-btn${sandboxId() ? ' on' : ''}${active === 'edit' ? ' cur' : ''}" href="edit.html" title="2K 式球員修改：開沙盒改資料，不動真實資料">${sandboxId() ? '沙盒中' : '沙盒'}</a>
        <select class="season-pick" data-ui="season" title="切換球季">${seasonOptions(config().season)}</select>
        <button class="ghost sm" data-ui="refresh" title="不用快取，重新從試算表讀">重新抓資料</button>
        <button class="ghost sm" data-ui="settings">設定</button></div></div>`;
    document.body.prepend(h);
    h.querySelector('[data-ui=settings]').addEventListener('click', () => toggleSettings());
    h.querySelector('[data-ui=season]').addEventListener('change', (e) => {
      ls.set('season', e.target.value);
      // 換季：網址上的日期、情境等參數屬於舊球季，清掉
      location.href = location.pathname;
    });
    h.querySelector('[data-ui=refresh]').addEventListener('click', () => {
      try { sessionStorage.setItem('nba.fresh', '1'); } catch (e) { /* 忽略 */ }
      location.reload();
    });
  }

  function toggleSettings(force) {
    const main = document.querySelector('main');
    let s = document.getElementById('settings');
    if (s && !force) { s.remove(); return; }
    if (s) return;
    const c = config();
    s = document.createElement('section');
    s.id = 'settings';
    s.className = 'settings';
    s.innerHTML = `<h2>設定（存在這個瀏覽器，跟測試頁共用）</h2><div class="row">${CFG.map(([k, label, ph]) =>
      `<label>${esc(label)}<input data-k="${k}" value="${esc(ls.get(k))}" placeholder="${esc(ph)}"${k === 'writeKey' ? ' type="password" autocomplete="off"' : ''}></label>`).join('')}</div>
      <div class="muted" style="margin-top:6px">一般只要 Apps Script 網址（網站已內建的話可以留白）。試算表 ID + API 金鑰兩個都填時改成瀏覽器直接讀（較快），試算表要開「知道連結的任何人可檢視」</div>
      <div class="btns"><button data-ui="save">儲存並重新讀取</button><button class="ghost" data-ui="clear">清除快取</button>
        <button class="ghost" data-ui="images">${imagesOn() ? '不顯示球員照片與隊徽' : '顯示球員照片與隊徽'}</button>
        ${NBA.motion ? `<button class="ghost" data-ui="intro-off">${NBA.motion.introOff() ? '開啟開場動畫' : '關閉開場動畫'}</button>
        <button class="ghost" data-ui="intro-play">重播開場動畫</button>` : ''}</div>`;
    main.prepend(s);
    s.querySelector('[data-ui=save]').addEventListener('click', () => {
      s.querySelectorAll('input[data-k]').forEach((i) => ls.set(i.dataset.k, i.value.trim()));
      location.reload();
    });
    s.querySelector('[data-ui=images]').addEventListener('click', () => { ls.set('noImages', imagesOn() ? '1' : ''); location.reload(); });
    const io = s.querySelector('[data-ui=intro-off]'), ip = s.querySelector('[data-ui=intro-play]');
    if (io) io.addEventListener('click', () => { const off = !NBA.motion.introOff(); NBA.motion.setIntroOff(off); io.textContent = off ? '開啟開場動畫' : '關閉開場動畫'; });
    if (ip) ip.addEventListener('click', () => NBA.motion.intro(Object.assign({ force: true }, pageLabel())));
    s.querySelector('[data-ui=clear]').addEventListener('click', async (e) => {
      const st = new NBA.DataStore({});
      await st.clearCache().catch(() => {});
      e.target.textContent = '已清除';
    });
  }

  function setStatus(msg, bad) {
    const el = document.getElementById('status');
    if (!el) return;
    el.className = 'status' + (bad ? ' bad' : '');
    el.textContent = msg;
  }
  /** 狀態列尾巴的「伺服器很慢」提示：text 空白 = 收掉（讀取、寫入共用；寫入見 trade.js gasPost） */
  function slowNotice(text) {
    const st = document.getElementById('status');
    if (!st) return;
    let tag = st.querySelector('.st-slow');
    if (!text) { if (tag) tag.remove(); return; }
    if (!tag) { tag = document.createElement('span'); tag.className = 'st-warn st-slow'; tag.setAttribute('role', 'status'); st.appendChild(tag); }
    tag.textContent = text;
  }
  /** 狀態列：賽季與更新時間正常顯示，毫秒、快取、請求數等技術資訊放低調的 span */
  function setStatusParts(main, tech) {
    const el = document.getElementById('status');
    if (!el) return;
    el.className = 'status';
    el.innerHTML = `<span class="st-main">${esc(main)}</span><span class="st-tech">${esc(tech)}</span>`;
  }

  /**
   * 每頁進入點：導覽列 -> 檢查設定 -> Data Store 讀表 -> render(store)
   * @param {object} o { active, tables, optional, render(store) }
   */
  /** metadata 裡最新的 last_updated（匯入程式寫的時間），顯示到分鐘 */
  function lastUpdated(store) {
    const t = (store.meta || []).map((r) => String(r.last_updated || '')).filter(Boolean).sort().pop();
    if (!t) return '';
    const d = new Date(t);
    if (isNaN(d)) return t.slice(0, 16).replace('T', ' ');
    const p2 = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  function mountFooter() {
    const f = document.createElement('footer');
    f.className = 'site-foot';
    f.innerHTML = `<div class="wrap">非官方網站，與 NBA 及各球隊無關，僅供資料庫系統課堂作業展示。${imagesOn() ? '球員照片與隊徽連結自 NBA 官方網站，版權屬 NBA 及各球隊。' : ''}數據來源 NBA.com 統計資料、Basketball-Reference。<span class="upd"></span></div>`;
    document.body.appendChild(f);
  }

  // 開場：動畫檔在進站後超過 INTRO_LATE_MS 才到、或頁面已經畫好超過 INTRO_AFTER_RENDER_MS -> 這次不播
  const INTRO_LATE_MS = 1000, INTRO_AFTER_RENDER_MS = 300;

  async function boot(o) {
    mountHeader(o.active);
    mountFooter();
    // 進站開場：每個分頁只播一次，資料同時在背景讀（不會等動畫）
    // 動畫檔來得太晚（網路慢）就不播：頁面已經畫好、使用者已經在看了，突然蓋上全螢幕動畫反而干擾
    const bootAt = performance.now();
    let renderedAt = 0;
    motionReady.then((m) => {
      if (!m) return;
      const now = performance.now();
      const late = now - bootAt > INTRO_LATE_MS || (renderedAt && now - renderedAt > INTRO_AFTER_RENDER_MS);
      if (late) { console.info(`[intro] 動畫檔 ${Math.round(now - bootAt)} ms 才載入，頁面已顯示，這次不播開場`); return; }
      m.intro(pageLabel());
    });
    const c = config();
    if (!c.gasUrl && !(c.sheetId && c.apiKey)) {
      toggleSettings(true);
      setStatus('先填 Apps Script 網址');
      return;
    }
    let fresh = false;
    try { fresh = sessionStorage.getItem('nba.fresh') === '1'; sessionStorage.removeItem('nba.fresh'); } catch (e) { /* 忽略 */ }
    const names = { teams: '球隊', players: '球員', games: '比賽', player_game_stats: '逐場數據' };
    // 全站沙盒：sandbox: false 的頁（資料庫、查詢、模擬交易、狀態看板、薪資）顯示真實資料或自己選情境
    const useSb = o.sandbox !== false && sandboxId() > 0;
    const optional = (o.optional || []).concat(useSb ? SANDBOX_TABLES.filter((t) => !(o.tables || []).includes(t) && !(o.optional || []).includes(t)) : []);
    let booted = false; // 第一次讀完之後，換頁內的重新讀取（例如模擬交易寫入後）不要再蓋掉狀態列
    // 進度：還在等哪幾張表（同時讀很多張，只顯示最後一張會看起來像卡住）
    const pending = new Set((o.tables || []).concat(optional));
    const totalTables = pending.size;
    const batches = {};
    const showProgress = () => {
      if (booted) return;
      const wait = [...pending].map((t) => `${names[t] || t}${batches[t] ? `（${batches[t]}）` : ''}`);
      const msg = `讀取資料… ${totalTables - pending.size}/${totalTables} 張${wait.length ? `，等待：${wait.slice(0, 4).join('、')}${wait.length > 4 ? ` 等 ${wait.length} 張` : ''}` : ''}${slowNote ? `｜${slowNote}` : ''}`;
      setStatus(msg);
      if (loading) loading.text(msg);
    };
    // 等表載入：超過 150ms 才放空心入網（快取命中時一閃而過反而干擾）
    let loading = null;
    const loadingTimer = setTimeout(() => {
      const box = document.getElementById('content');
      if (booted || !box || !NBA.motion) return;
      loading = NBA.motion.loader(box, { title: pageLabel().title || '讀取資料', text: document.getElementById('status').textContent });
    }, 150);
    // 伺服器回應很慢（任一請求等超過 8 秒、或第一次逾時正在重試）：狀態列先說一聲，不要讓人以為當掉
    let slowNote = '';
    const onSlow = ({ waiting, retrying }) => {
      slowNote = waiting ? (retrying ? '伺服器第一次沒有回應，重試中…' : '還在等伺服器回應…') : '';
      if (!booted) showProgress();
      else slowNotice(slowNote); // 畫面已經出來之後的讀取（例如查詢頁執行、換頁內重讀）
    };
    const stopLoading = () => { clearTimeout(loadingTimer); if (loading) { loading.stop(); loading = null; } };
    const store = new NBA.DataStore({
      sheetId: c.sheetId, apiKey: c.apiKey, gasUrl: c.gasUrl, season: c.season,
      metaTtl: 10 * 60e3, swr: true, // 10 分鐘內換頁直接用快取；更久的先畫舊的，再到背景檢查有沒有新資料
      onProgress: (p) => { if (p.total > 1) batches[p.table] = `${p.done}/${p.total} 批`; showProgress(); },
      onTable: (name) => { pending.delete(name); showProgress(); },
      onSlow,
      log: (m) => console.log('[DataStore]', m),
    });
    const t0 = performance.now();
    showProgress();
    try {
      await store.load(o.tables, { optional, fresh });
    } catch (e) {
      console.error(e);
      stopLoading();
      setStatus('讀取失敗：' + e.message, true);
      return;
    }
    stopLoading();
    const src = Object.values(store.sources);
    const n = (s) => src.filter((x) => x === s).length;
    const upd = lastUpdated(store);
    if (upd) { const f = document.querySelector('.site-foot .upd'); if (f) f.textContent = `資料最後更新 ${upd}。`; }
    setStatusParts(`${c.season}${upd ? `｜資料更新 ${upd}` : ''}`, `${Math.round(performance.now() - t0)} ms｜快取 ${n('cache')} 張、網路 ${n('network')} 張${n('stale-cache') ? `、離線舊快取 ${n('stale-cache')} 張` : ''}｜${store.client.requests} 次請求`);
    booted = true;
    if (store.client.keyRejected) {
      // 設定裡的 API 金鑰被 Google 拒絕，這次已改走 Apps Script；提醒到設定清掉，不然每次都會先失敗一次
      const st = document.getElementById('status');
      const warn = document.createElement('span');
      warn.className = 'st-warn';
      warn.innerHTML = '設定裡的 Google API 金鑰無效，已改用 Apps Script 讀取（到「設定」把金鑰清空就不會再出現） <button class="ghost sm" data-ui="clear-key">清掉金鑰</button>';
      st.appendChild(warn);
      warn.querySelector('[data-ui=clear-key]').addEventListener('click', () => { ls.set('apiKey', ''); location.reload(); });
    }
    if (useSb) sandboxBar(applySandbox(store), o.active);
    NBA.store = store; // 方便在 Console 查資料
    rerender = () => {
      try { o.render(store); } catch (e) { console.error(e); setStatus('畫面產生失敗：' + e.message, true); }
    };
    renderedAt = performance.now();
    rerender();
    if (store.metaStale) {
      store.revalidate().then((changed) => {
        if (!changed.length) return;
        setStatus(`${c.season}｜已更新到最新資料（${changed.length} 張表）`);
        rerender();
      }).catch((e) => console.warn('[DataStore] 背景檢查失敗', e));
    }
  }

  /*
   * 球隊代表色（頭像底色用；只是顏色，不放任何標誌）
   * 沒列到的隊用灰色
   */
  const TEAM_COLOR = {
    ATL: '#c8102e', BOS: '#007a33', BKN: '#222222', CHA: '#1d8cab', CHI: '#ce1141', CLE: '#860038', DAL: '#0064b1', DEN: '#0e2240',
    DET: '#c8102e', GSW: '#1d428a', HOU: '#ce1141', IND: '#002d62', LAC: '#1d428a', LAL: '#552583', MEM: '#5d76a9', MIA: '#98002e',
    MIL: '#00471b', MIN: '#0c2340', NOP: '#0c2340', NYK: '#006bb6', OKC: '#007ac1', ORL: '#0077c0', PHI: '#006bb6', PHX: '#1d1160',
    POR: '#e03a3e', SAC: '#5a2d81', SAS: '#55585a', TOR: '#ce1141', UTA: '#002b5c', WAS: '#002b5c',
  };
  const teamColor = (t) => TEAM_COLOR[t && t.abbr] || '#6b7280';

  /*
   * 球員照片、隊徽：直接連 NBA 官方 CDN（不下載、不存進 repo 或試算表）；版權屬 NBA 與各球隊，頁尾有聲明
   * 載不到（新秀、自創球員、CDN 改網址）-> 自動退回縮寫頭像／縮寫；設定裡可整站關掉圖片
   */
  const IMG = {
    face: (pid) => `https://cdn.nba.com/headshots/nba/latest/260x190/${pid}.png`,
    faceBig: (pid) => `https://cdn.nba.com/headshots/nba/latest/1040x760/${pid}.png`,
    logo: (tid) => `https://cdn.nba.com/logos/nba/${tid}/global/L/logo.svg`,
  };
  const imagesOn = () => ls.get('noImages') !== '1';
  const realId = (id) => Number(id) > 0; // 自創球員是負數 id
  const initials = (name) => {
    const w = String(name || '?').replace(/[^\p{L}\s'-]/gu, '').trim().split(/\s+/).filter(Boolean);
    return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase();
  };
  /** 頭像：有 pid 就放官方大頭照，底下墊名字縮寫 + 球隊色（照片載不到就看到縮寫） */
  function avatar(name, team, size = 36, pid) {
    const img = imagesOn() && realId(pid) ? `<img src="${IMG.face(pid)}" alt="" loading="lazy" onload="this.parentNode.classList.add('ok')" onerror="this.remove()">` : '';
    return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;background:${teamColor(team)}" aria-hidden="true">${esc(initials(name))}${img}</span>`;
  }
  /** 大張球員照（球員頁、今日之星）；載不到就整塊移除，由外層版面決定要不要留位置 */
  function headshot(pid, cls = 'headshot') {
    if (!imagesOn() || !realId(pid)) return '';
    return `<img class="${cls}" src="${IMG.faceBig(pid)}" alt="" loading="lazy" onerror="this.remove()">`;
  }
  /** 隊徽：載入成功才蓋掉縮寫 */
  function teamLogo(team, size = 20) {
    const t = team || {};
    const img = imagesOn() && realId(t.id) ? `<img src="${IMG.logo(t.id)}" alt="" loading="lazy" onload="this.parentNode.classList.add('ok')" onerror="this.remove()">` : '';
    return `<span class="tlogo" style="width:${size}px;height:${size}px;font-size:${Math.max(8, Math.round(size * 0.3))}px;--tc:${teamColor(t)}" aria-hidden="true">${esc(t.abbr || '')}${img}</span>`;
  }

  /** 今日之星等卡片：球隊色底 */
  const tint = (team) => ` style="--tc:${teamColor(team)}"`;

  NBA.ui = { slowNotice, motionReady, pageLabel, numUnits, segs, statMain, statExtra, tint, headshot, teamLogo, imagesOn, avatar, teamColor, TEAM_COLOR, sandboxId, setSandbox, applySandbox, sandboxBar, seasonOfDate, SANDBOX_TABLES, boot, config, esc, fmt, age, link, matchup, statLine, shooting, param, go, table, setStatus, GAME_TYPE, STATUS, isNil };
})();
