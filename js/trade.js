/*
 * NBA 資料整理系統 - 模擬交易邏輯（純函式，Node 可測）
 *
 * 後端（gas/Code.gs）才是正式驗證：validateTrade / submitTrade 在 Apps Script 內用 LockService + batchUpdate 寫入。
 * 這裡做的是
 *   1 讀出情境目前的狀態：誰在哪隊（scenario_rosters）、選秀權目前屬於誰（draft_picks + 本情境已通過的交易）
 *   2 即時試算：勾選資產時馬上算出各隊（2~5 隊）交易後人數、薪資、稅線、薪資配對（規則與 checkTrade_ 一致，僅供預覽）
 *   3 呼叫 Apps Script（POST text/plain，避免 CORS 預檢）
 *
 * 試算表欄位（來自 Code.gs）
 *   scenarios        scenario_id, name, base_date, created_at
 *   scenario_rosters scenario_id, player_id, team_id
 *   trades           trade_id, trade_date, status(approved/rejected), is_simulated, scenario_id
 *   trade_assets     asset_id, trade_id, from_team_id, to_team_id, player_id, pick_id（球員與選秀權擇一）
 *   trade_log        log_id, trade_id, status, message, created_at
 *   league_rules     season_id, rule_code, phase, threshold, description
 *                    交易用：ROSTER_MIN、ROSTER_MAX、SALARY_MATCH_PCT（必填）；SALARY_CAP、TAX_LINE、FIRST_APRON、SECOND_APRON、TRADE_MAX_TEAMS（選填）
 *   draft_picks      pick_id(年份*100+順位), year, round, original_team_id, current_team_id
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.NBA = root.NBA || {}).trade = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const REQUIRED_RULES = ['ROSTER_MIN', 'ROSTER_MAX', 'SALARY_MATCH_PCT'];
  const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
  const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

  /** league_rules -> { ROSTER_MIN: 13, ... }（目前球季、例行賽） */
  function rules(store, phase = 'Regular') {
    const out = {};
    for (const r of store.rows('league_rules')) {
      if ((r.season_id && r.season_id !== store.season) || (r.phase && r.phase !== phase)) continue;
      if (r.threshold !== '' && r.threshold !== null && r.threshold !== undefined) out[r.rule_code] = Number(r.threshold);
    }
    return out;
  }

  /** 日期屬於哪一季（與 Code.gs seasonOf_ 相同：seasons 表的起訖，沒有就 9 月以後算新球季） */
  function seasonOfDate(store, ymd) {
    const d = String(ymd || '').slice(0, 10);
    for (const r of store.rows('seasons')) {
      const st = r.start_date ? String(r.start_date).slice(0, 10) : '', en = r.end_date ? String(r.end_date).slice(0, 10) : '';
      if (st && st <= d && (!en || en >= d)) return r.season_id;
    }
    const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
    const start = m >= 9 ? y : y - 1;
    return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
  }

  /** 情境清單（新的在前），每個情境標上所屬賽季 */
  function scenarios(store) {
    return store.rows('scenarios').map((r) => ({ scenario_id: Number(r.scenario_id), name: String(r.name || ''), base_date: r.base_date, season: seasonOfDate(store, r.base_date) }))
      .sort((a, b) => b.scenario_id - a.scenario_id);
  }

  /** 選秀權：pick_id = 年份 * 100 + 順位（transform_extra.py） */
  function pickInfo(r) {
    const id = Number(r.pick_id), year = Number(r.year);
    return { pick_id: id, year, round: Number(r.round), overall: id - year * 100, original_team_id: Number(r.original_team_id), note: String(r.note || '') };
  }

  /**
   * 情境目前狀態
   *   roster     Map player_id -> team_id
   *   pickOwner  Map pick_id -> team_id（真實持有者，再依序套用本情境已通過的交易）
   *   trades     本情境的交易（舊到新），含資產與 trade_log 的說明
   */
  function scenarioState(store, sid) {
    sid = Number(sid);
    const sc = store.rows('scenarios').find((r) => Number(r.scenario_id) === sid);
    if (!sc) return null;
    const roster = new Map();
    for (const r of store.rows('scenario_rosters')) if (Number(r.scenario_id) === sid) roster.set(Number(r.player_id), Number(r.team_id));
    const picks = new Map(), pickOwner = new Map();
    for (const r of store.rows('draft_picks')) {
      const p = pickInfo(r);
      picks.set(p.pick_id, p);
      pickOwner.set(p.pick_id, Number(r.current_team_id));
    }
    const assetsBy = new Map();
    for (const a of store.rows('trade_assets')) {
      const k = Number(a.trade_id);
      if (!assetsBy.has(k)) assetsBy.set(k, []);
      assetsBy.get(k).push({ from: Number(a.from_team_id), to: Number(a.to_team_id), player_id: numOrNull(a.player_id), pick_id: numOrNull(a.pick_id) });
    }
    const logBy = new Map();
    for (const l of store.rows('trade_log')) logBy.set(Number(l.trade_id), String(l.message || ''));
    const trades = store.rows('trades').filter((t) => Number(t.scenario_id) === sid)
      .map((t) => ({ trade_id: Number(t.trade_id), trade_date: t.trade_date, status: t.status, assets: assetsBy.get(Number(t.trade_id)) || [], message: logBy.get(Number(t.trade_id)) || '' }))
      .sort((a, b) => a.trade_id - b.trade_id);
    for (const t of trades) {
      if (t.status !== 'approved') continue;
      for (const a of t.assets) if (a.pick_id !== null) pickOwner.set(a.pick_id, a.to);
    }
    return { scenario_id: sid, name: String(sc.name || ''), base_date: sc.base_date, roster, picks, pickOwner, trades };
  }

  /** 情境內有球員的球隊 id */
  function scenarioTeams(state) {
    return [...new Set(state.roster.values())];
  }

  const salaryOf = (store, pid) => { const c = store.playerContract(pid); return c ? c.salary : null; };

  /** 賽季 '2025-26' -> 這季可以交易的最早選秀年份 2026（更早的選秀已經選完） */
  const firstTradablePickYear = (season) => Number(String(season).slice(0, 4)) + 1;

  /** 某隊在情境內的球員（薪資高到低）與持有的選秀權（只列這季還沒選的） */
  function teamAssets(store, state, teamId) {
    const tid = Number(teamId);
    const players = [];
    for (const [pid, t] of state.roster) {
      if (t === tid) players.push({ player_id: pid, player: store.player(pid), salary: salaryOf(store, pid) });
    }
    players.sort((a, b) => (b.salary || 0) - (a.salary || 0) || a.player.name.localeCompare(b.player.name));
    const picks = [];
    const minYear = firstTradablePickYear(store.season);
    for (const [pk, owner] of state.pickOwner) if (owner === tid && state.picks.has(pk) && state.picks.get(pk).year >= minYear) picks.push(state.picks.get(pk));
    picks.sort((a, b) => a.pick_id - b.pick_id);
    return { players, picks };
  }

  /**
   * 「2026 第 1 輪 #5（原 LAL）」；還沒辦的選秀（進行中賽季的下一屆）順位未定 ->「2027 第 1 輪・DAL 籤」
   * 未來籤的 pick_id 序號只是編號（transform_extra.future_picks），不是順位
   */
  function pickLabel(store, info, ownerId) {
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    const cur = g.NBA && g.NBA.DEFAULT_SEASON; // 進行中的賽季（datastore.js）；Node 測試沒有 -> 一律用舊標籤
    if (cur && info.year >= firstTradablePickYear(cur)) {
      const own = info.original_team_id ? store.team(info.original_team_id).abbr : '';
      const cond = pickCondition(info.note);
      return `${info.year} 第 ${info.round} 輪${own ? `・${own} 籤` : ''}${cond ? `（${cond}）` : ''}`;
    }
    const orig = info.original_team_id && info.original_team_id !== ownerId ? `（原 ${store.team(info.original_team_id).abbr}）` : '';
    return `${info.year} 第 ${info.round} 輪 #${info.overall}${orig}`;
  }

  /** RealGM 條件原文 -> 簡短中文（完整原文放在畫面的小字與滑過說明） */
  function pickCondition(note) {
    const n = String(note || '').trim();
    if (!n || /^Own\*?$/.test(n)) return '';
    let m = n.match(/^(\d+-\d+) Own\b/);
    if (m) return `${m[1]} 順位才留下`;
    m = n.match(/^[A-Z]{3} (\d+-\d+)\b/);
    if (m) return `${m[1]} 順位才拿到`;
    if (/swap/i.test(n)) return '含互換權';
    if (/favorable|\bif\b|cannot be/i.test(n)) return '條件籤';
    return '';
  }

  /* ---------- 稅線：與 Code.gs 的 payrollTier_ / salaryMatch_ 同一套規則 ---------- */

  const TIER_LABEL = { under_cap: '上限以下', over_cap: '超過上限', tax: '奢侈稅', first_apron: '第一層稅線', second_apron: '第二層稅線', '': '' };

  function payrollTier(R, p) {
    if (R.SECOND_APRON && p > R.SECOND_APRON) return 'second_apron';
    if (R.FIRST_APRON && p > R.FIRST_APRON) return 'first_apron';
    if (R.TAX_LINE && p > R.TAX_LINE) return 'tax';
    if (R.SALARY_CAP) return p > R.SALARY_CAP ? 'over_cap' : 'under_cap';
    return '';
  }

  /**
   * 某隊的薪資配對（簡化版 2023 CBA，依交易後薪資判斷）
   *   交易後 <= SALARY_CAP   用薪資空間吸收，不用配對
   *   一般                     換入 <= 換出 x SALARY_MATCH_PCT%
   *   交易後 > FIRST_APRON   換入 <= 換出 x APRON_MATCH_PCT%（沒填 = 100；2023-24 過渡年 110）
   *   交易後 > SECOND_APRON  另外不能合併 2 名以上球員薪資：換入 <= 換出中最高的單一薪資（SECOND_APRON_AGGREGATE = 0 時不限，2023-24）
   */
  function salaryMatch(R, after, out, inn, outList) {
    const res = { pct: null, limit: null, note: '', errors: [] };
    if (!(inn > 0)) return res;
    if (R.SALARY_CAP && after <= R.SALARY_CAP) { res.note = '交易後在薪資上限以下，用薪資空間吸收'; return res; }
    const overFirst = !!(R.FIRST_APRON && after > R.FIRST_APRON);
    const apronPct = R.APRON_MATCH_PCT !== undefined ? R.APRON_MATCH_PCT : 100;
    const pct = overFirst ? apronPct : R.SALARY_MATCH_PCT;
    if (pct === undefined) return res;
    res.pct = pct;
    res.limit = out * pct / 100;
    if (overFirst) res.note = `交易後超過第一層稅線，只能 ${apronPct}%`;
    if (inn > res.limit) {
      res.errors.push({ code: 'SALARY_MATCH', message: `換入薪資 ${money(inn)} 超過換出 ${money(out)} x ${pct}% = ${money(res.limit)}` +
        (overFirst ? `（交易後薪資 ${money(after)} 超過第一層稅線 ${money(R.FIRST_APRON)}，換入不能超過換出的 ${apronPct}%）` : '') });
    }
    if (R.SECOND_APRON && after > R.SECOND_APRON && R.SECOND_APRON_AGGREGATE !== 0) {
      const maxOne = outList.length ? Math.max(...outList) : 0;
      res.note = '交易後超過第二層稅線，只能 100% 且不能合併薪資';
      if (outList.length >= 2 && inn > maxOne) {
        res.limit = Math.min(res.limit, maxOne);
        res.errors.push({ code: 'SECOND_APRON_AGGREGATE', message: `交易後薪資 ${money(after)} 超過第二層稅線 ${money(R.SECOND_APRON)}` +
          `，不能合併多名球員薪資來配對（換入 ${money(inn)} > 換出球員中最高的 ${money(maxOne)}）` });
      }
    }
    return res;
  }

  /* ---------- 薪資空間（salary.html）：各隊薪資總額與距離各條線還差多少 ---------- */

  /**
   * 各隊薪資（級距判斷與交易檢查同一套 payrollTier）
   *   opt.date   真實陣容（roster_stints，該日在隊上的人）
   *   opt.state  情境陣容（scenarioState：複製的陣容 + 已通過的模擬交易）
   * 每隊 { team, players（薪資高到低）, count, payroll, noSalary, tier, room: { cap, tax, first, second } }
   *   room.x = 該條線 - 薪資總額（正 = 還差多少到線、負 = 超過多少）；規則沒填的線是 null
   */
  function leaguePayroll(store, R, opt = {}) {
    const teams = store.teams();
    const ids = new Map(teams.map((t) => [t.id, []]));
    if (opt.state) {
      for (const [pid, tid] of opt.state.roster) if (ids.has(tid)) ids.get(tid).push(pid);
    } else {
      const d = opt.date || store.latestDate();
      for (const t of teams) ids.set(t.id, store.rosterOn(t.id, d).map((p) => Number(p.player_id)));
    }
    const line = (k, p) => (R[k] ? R[k] - p : null);
    return teams.map((t) => {
      const players = ids.get(t.id).map((pid) => ({ player_id: pid, player: store.player(pid), salary: salaryOf(store, pid) }))
        .sort((a, b) => (b.salary || 0) - (a.salary || 0) || a.player.name.localeCompare(b.player.name));
      const payroll = players.reduce((s, p) => s + (p.salary || 0), 0);
      return {
        team: t, players, count: players.length, payroll, noSalary: players.filter((p) => p.salary === null).length,
        tier: payrollTier(R, payroll),
        room: { cap: line('SALARY_CAP', payroll), tax: line('TAX_LINE', payroll), first: line('FIRST_APRON', payroll), second: line('SECOND_APRON', payroll) },
      };
    });
  }

  /* ---------- 選擇狀態：參與球隊 + 每筆資產自己的 from -> to ---------- */
  /*
   * sel = { sid, teams: [team_id, ...]（畫面上的順序）, assets: Map('player:123' | 'pick:202605' -> { kind, id, from, to }) }
   * 兩隊時預設送給對方；三隊以上預設送給下一隊（最後一隊送給第一隊），可以在每筆資產旁改
   */
  const MAX_TEAMS_DEFAULT = 5;
  const keyOf = (kind, id) => `${kind}:${id}`;

  function newSel(sid, teams) { return { sid, teams: teams.filter(Boolean), assets: new Map() }; }

  function defaultTo(sel, from) {
    const i = sel.teams.indexOf(from);
    return sel.teams.length < 2 || i < 0 ? 0 : sel.teams[(i + 1) % sel.teams.length];
  }

  function toggle(sel, kind, id, from, on) {
    const k = keyOf(kind, id);
    if (on) sel.assets.set(k, { kind, id: Number(id), from: Number(from), to: defaultTo(sel, Number(from)) });
    else sel.assets.delete(k);
  }

  function setDest(sel, kind, id, to) {
    const a = sel.assets.get(keyOf(kind, id));
    if (a && sel.teams.includes(Number(to)) && Number(to) !== a.from) a.to = Number(to);
  }

  /** 換掉第 idx 隊：如果選到已經在交易裡的隊就兩格對調（資產不動）；否則原本那隊送出的資產取消、送給它的改送預設對象 */
  function setTeam(sel, idx, tid) {
    tid = Number(tid);
    const old = sel.teams[idx];
    if (old === tid) return;
    const j = sel.teams.indexOf(tid);
    if (j >= 0) { sel.teams[j] = old; sel.teams[idx] = tid; return; }
    sel.teams[idx] = tid;
    dropTeam(sel, old);
  }

  function addTeam(sel, tid, max = MAX_TEAMS_DEFAULT) {
    tid = Number(tid);
    if (!tid || sel.teams.includes(tid) || sel.teams.length >= max) return false;
    sel.teams.push(tid);
    return true;
  }

  function removeTeam(sel, idx) {
    if (sel.teams.length <= 2) return false;
    const [old] = sel.teams.splice(idx, 1);
    dropTeam(sel, old);
    return true;
  }

  function dropTeam(sel, old) {
    for (const [k, a] of [...sel.assets]) {
      if (a.from === old) sel.assets.delete(k);
      else if (a.to === old) a.to = defaultTo(sel, a.from);
    }
  }

  /**
   * 即時試算（規則同 checkTrade_，僅供預覽；以後端回傳為準）
   * 回傳 { ready, errors, warnings, teams:[{ team_id, abbr, count_before, count_after, payroll_before, payroll_after, tier_before, tier_after,
   *         out_salary, in_salary, match_pct, match_limit, match_note, players_in, players_out, picks_in, picks_out }] }
   */
  function preview(store, state, R, sel) {
    const errors = [], warnings = [];
    const E = (code, message) => errors.push({ code, message });
    const W = (code, message) => warnings.push({ code, message });
    const assets = [...sel.assets.values()].filter((a) => sel.teams.includes(a.from) && sel.teams.includes(a.to) && a.from !== a.to);
    const involved = sel.teams.filter((t) => assets.some((a) => a.from === t || a.to === t));
    const maxTeams = R.TRADE_MAX_TEAMS || MAX_TEAMS_DEFAULT;
    const ready = assets.length > 0 && involved.length >= 2;

    REQUIRED_RULES.forEach((k) => { if (!(k in R)) E('RULE_MISSING', `league_rules 缺 ${k}（${store.season} Regular），請先填黃色格子`); });
    if (!ready) return { ready, errors, warnings, teams: [] };
    if (involved.length > maxTeams) E('TEAM_COUNT', `交易要 2 ~ ${maxTeams} 隊（目前涉及 ${involved.length} 隊）`);
    const missingApron = ['SALARY_CAP', 'FIRST_APRON', 'SECOND_APRON'].filter((k) => !(k in R));
    if (missingApron.length) W('RULE_MISSING', `league_rules 沒有 ${missingApron.join('、')}，略過對應的薪資上限／稅線檢查`);
    sel.teams.filter((t) => !involved.includes(t)).forEach((t) => W('NOT_INVOLVED', `${store.team(t).abbr} 沒有送出也沒有收到資產，不會算在這筆交易裡`));

    const sal = (pid) => salaryOf(store, pid) || 0;
    const sum = (list) => list.reduce((x, p) => x + sal(p), 0);
    const teams = involved.map((t) => {
      const abbr = store.team(t).abbr;
      const mine = (dir, kind) => assets.filter((a) => a[dir] === t && a.kind === kind).map((a) => a.id);
      const pOut = mine('from', 'player'), pIn = mine('to', 'player'), kOut = mine('from', 'pick'), kIn = mine('to', 'pick');
      const before = [...state.roster].filter(([, x]) => x === t).map(([p]) => p);
      const after = before.filter((p) => !pOut.includes(p)).concat(pIn);
      const counted = (list) => list.filter((p) => salaryOf(store, p) !== null).length; // 無合約（雙向合約等）不佔名額，與 Code.gs 一致
      const pb = sum(before), pa = sum(after), out = sum(pOut), inn = sum(pIn);
      const m = salaryMatch(R, pa, out, inn, pOut.map(sal));
      const info = (p) => ({ player_id: p, name: store.player(p).name, salary: sal(p) });
      const row = {
        team_id: t, abbr,
        count_before: counted(before), count_after: counted(after),
        payroll_before: pb, payroll_after: pa, tier_before: payrollTier(R, pb), tier_after: payrollTier(R, pa),
        out_salary: out, in_salary: inn, match_pct: m.pct, match_limit: m.limit, match_note: m.note,
        players_out: pOut.map(info), players_in: pIn.map(info),
        picks_out: kOut.map((k) => state.picks.get(k)).filter(Boolean), picks_in: kIn.map((k) => state.picks.get(k)).filter(Boolean),
      };
      if (!pIn.length && !kIn.length) W('RECEIVES_NOTHING', `${abbr} 在這筆交易沒有換到任何球員或選秀權`);
      if ('ROSTER_MIN' in R && counted(after) < R.ROSTER_MIN) E('ROSTER_SIZE', `${abbr} 交易後剩 ${counted(after)} 人（不含無合約），低於下限 ${R.ROSTER_MIN}`);
      if ('ROSTER_MAX' in R && counted(after) > R.ROSTER_MAX) E('ROSTER_SIZE', `${abbr} 交易後有 ${counted(after)} 人（不含無合約），超過上限 ${R.ROSTER_MAX}`);
      m.errors.forEach((e) => E(e.code, `${abbr} ${e.message}`));
      return row;
    });
    return { ready, errors, warnings, teams };
  }

  /** 前端選擇 -> GAS 的 assets（依畫面球隊順序，球員在前） */
  function toAssets(sel) {
    const out = [];
    for (const kind of ['player', 'pick']) {
      for (const t of sel.teams) {
        for (const a of sel.assets.values()) {
          if (a.kind !== kind || a.from !== t || !sel.teams.includes(a.to) || a.to === a.from) continue;
          out.push(kind === 'player' ? { player_id: a.id, from_team_id: a.from, to_team_id: a.to } : { pick_id: a.id, from_team_id: a.from, to_team_id: a.to });
        }
      }
    }
    return out;
  }

  /** 交易紀錄一行說明：「LAL → BOS：LeBron James、2026 第 1 輪 #5；BOS → LAL：…」 */
  function describeTrade(store, state, t) {
    const groups = new Map();
    for (const a of t.assets) {
      const k = `${a.from}>${a.to}`;
      if (!groups.has(k)) groups.set(k, { from: a.from, to: a.to, items: [] });
      groups.get(k).items.push(a.player_id !== null ? store.player(a.player_id).name : (state.picks.has(a.pick_id) ? pickLabel(store, state.picks.get(a.pick_id)) : `選秀權 ${a.pick_id}`));
    }
    return [...groups.values()].map((g) => `${store.team(g.from).abbr} → ${store.team(g.to).abbr}：${g.items.join('、')}`).join('；');
  }

  // 會寫入試算表的 action（跟 gas/Code.gs 的 WRITE_ACTIONS 一致）：逾時時「可能已經寫進去了」，訊息要提醒先確認
  const WRITE_ACTIONS = ['testWrite', 'createScenario', 'resetScenario', 'submitTrade', 'saveEdit', 'revertEdit', 'setTeam'];
  const GAS_POST_TIMEOUT_MS = 60000; // 寫入比讀取慢（要鎖、要寫好幾張表），給 60 秒
  const GAS_POST_SLOW_MS = 8000;

  /**
   * POST 到 Apps Script（text/plain 是簡單請求，不會有 OPTIONS 預檢）
   * 刻意「不」自動重試：寫入請求逾時時伺服器可能已經做完了，重送會變成重複交易／重複修改
   * @param {object} [opts] { timeoutMs, slowMs, onSlow(text) }；onSlow 預設用 NBA.ui.slowNotice（狀態列尾巴的提示）
   */
  async function gasPost(url, payload, fetchImpl, opts = {}) {
    if (!url) throw new Error('還沒設定 Apps Script 網址（右上角「設定」）');
    const f = fetchImpl || ((...a) => fetch(...a));
    const timeoutMs = opts.timeoutMs || GAS_POST_TIMEOUT_MS;
    const ui = globalThis.NBA && globalThis.NBA.ui;
    const onSlow = opts.onSlow || (ui && ui.slowNotice) || (() => {});
    const isWrite = WRITE_ACTIONS.includes(payload && payload.action);
    // 寫入密碼（設定裡的 nba.writeKey）自動帶上；Apps Script 沒設 WRITE_KEY 時會忽略
    if (payload && payload.writeKey === undefined) {
      let k = '';
      try { k = (globalThis.localStorage && globalThis.localStorage.getItem('nba.writeKey')) || ''; } catch (e) { /* 無痕模式 */ }
      if (k) payload = Object.assign({}, payload, { writeKey: k.trim() });
    }
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
    let slow = false;
    const slowTimer = setTimeout(() => {
      slow = true;
      try { onSlow(isWrite ? '還在等伺服器回應…（寫入不會自動重送，請不要重複按）' : '還在等伺服器回應…'); } catch (e) { /* 畫面的事 */ }
    }, opts.slowMs || GAS_POST_SLOW_MS);
    let res, text;
    try {
      res = await f(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow',
        signal: ac ? ac.signal : undefined });
      text = await res.text();
    } catch (e) {
      if (e && e.name === 'AbortError') {
        const sec = Math.round(timeoutMs / 1000);
        throw new Error(isWrite
          ? `伺服器（Apps Script）${sec} 秒沒有回應，不知道這次有沒有寫進去。系統不會自動重送（避免重複寫入）：請先按右上角「重新抓資料」看結果，確定沒有寫入再重新操作。`
          : `伺服器（Apps Script）${sec} 秒沒有回應，請過一下再試一次。`);
      }
      throw new Error('連不到 Apps Script（網址是否正確？部署的存取權要選「所有人」）：' + e.message);
    } finally {
      if (timer) clearTimeout(timer);
      clearTimeout(slowTimer);
      if (slow) { try { onSlow(''); } catch (e) { /* 畫面的事 */ } }
    }
    try { return JSON.parse(text); } catch (e) {
      throw new Error('Apps Script 回傳的不是 JSON（可能需要重新部署，或網址不是 /exec）：' + text.slice(0, 120));
    }
  }

  return { rules, scenarios, scenarioState, scenarioTeams, teamAssets, pickLabel, pickCondition, pickInfo, preview, toAssets, describeTrade, gasPost, WRITE_ACTIONS, money, REQUIRED_RULES,
    payrollTier, salaryMatch, TIER_LABEL, leaguePayroll, seasonOfDate, firstTradablePickYear, MAX_TEAMS_DEFAULT, newSel, defaultTo, toggle, setDest, setTeam, addTeam, removeTeam };
});
