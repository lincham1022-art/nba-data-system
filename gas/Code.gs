/**
 * NBA 資料整理系統 - Apps Script 寫入 API
 *
 * 部署 - 部署 > 新增部署作業 > 網頁應用程式，執行身分「我」，存取權「所有人」
 * 第一次 - 先在編輯器執行 setup()（建 metadata、_api_test 分頁）與 runSelfTest()（交易規則單元測試）
 * 前端呼叫 - fetch(url, {method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify(payload)})
 *            用 text/plain 是為了不觸發 CORS 預檢（Apps Script 不回應 OPTIONS）
 *
 * action 一覽
 *   ping            讀  - 測連線
 *   batchGet        讀  - 代讀試算表（ranges 陣列，回傳格式同 Sheets API values:batchGet）
 *                         -> 網頁不需要 API 金鑰，試算表也可以只開給自己（程式用部署者身分讀）
 *   getMeta         讀  - metadata 分頁內容（前端判斷快取是否過期）
 *   testWrite       寫  - 在 _api_test 新增一列（第 1 週打通寫入用）
 *   createScenario  寫  - 建情境，從 roster_stints 複製 base_date 當天的真實陣容到 scenario_rosters
 *   resetScenario   寫  - 一鍵重置：刪掉情境內的模擬交易與傷病／犯規修改，陣容重新從真實資料複製
 *   validateTrade   讀  - 只檢查不寫入（前端預檢、報告展示用）
 *   submitTrade     寫  - 檢查 -> 通過就寫入 4 張分頁；不通過寫 rejected 與原因
 *   saveEdit        寫  - 情境裡新增／修改／刪除傷病或犯規紀錄（寫在 scenario_injuries / scenario_discipline，真實資料不動）
 *   revertEdit      寫  - 還原一筆情境修改
 *   setTeam         寫  - 沙盒直接改球員球隊
 *
 * 寫入密碼 - 專案設定 > 指令碼屬性 新增 WRITE_KEY（自己取一串）-> 所有「寫」的 action 要帶 writeKey 才會執行
 *            沒設 WRITE_KEY = 不檢查（舊行為）。網頁公開後一定要設，否則看得到網址的人都能寫入
 *
 * 一致性做法（報告「與關聯式資料庫的差異」）
 *   1 LockService 取得鎖 -> 同時間只有一個寫入
 *   2 寫入前在記憶體把全部規則驗完，全過才寫
 *   3 寫入用 Sheets API spreadsheets.batchUpdate 包成一個請求（官方文件：任一請求無效則整批不套用）
 *   4 沒開進階服務時退回 SpreadsheetApp 逐筆寫，失敗就執行補償動作（Compensating Action）還原
 */

const CONFIG = {
  SPREADSHEET_ID: '',          // 留空 = 這支程式所綁定的試算表
  USE_BATCH_UPDATE: true,      // 需要在「服務」加入 Google Sheets API（進階服務），否則自動改用逐筆寫 + 補償
  LOCK_WAIT_MS: 10000,
  ALLOW_FAILURE_TEST: true,    // 允許請求帶 simulateFailure:true 來展示「寫入失敗 -> 整批不套用 / 補償還原」，正式展示後可關
  TIMEZONE: 'Asia/Taipei',
};

/* ========== 進入點 ========== */

function doGet(e) {
  return handle_(Object.assign({ action: 'ping' }, (e && e.parameter) || {}));
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return json_({ ok: false, error: 'BAD_JSON', message: 'Body 不是合法 JSON（前端要 JSON.stringify）' });
  }
  return handle_(req);
}

const ACTIONS = {
  ping: () => ({ message: 'pong', time: nowIso_(), mode: useBatch_() ? 'batchUpdate' : 'sequential+compensation', writeKey: !!writeKey_() }),
  batchGet: batchGet_,
  getMeta: () => ({ metadata: readTable_('metadata', true).rows }),
  testWrite: testWrite_,
  createScenario: createScenario_,
  resetScenario: resetScenario_,
  validateTrade: (req) => tradeCheck_(req).result,
  submitTrade: submitTrade_,
  saveEdit: saveEdit_,
  revertEdit: revertEdit_,
  setTeam: setTeam_,
};
const WRITE_ACTIONS = ['testWrite', 'createScenario', 'resetScenario', 'submitTrade', 'saveEdit', 'revertEdit', 'setTeam'];
const BATCH_GET_MAX_RANGES = 50;

function handle_(req) {
  const started = Date.now();
  const fn = ACTIONS[req && req.action];
  if (!fn) return json_({ ok: false, error: 'UNKNOWN_ACTION', message: '可用 action：' + Object.keys(ACTIONS).join(', ') });
  const needLock = WRITE_ACTIONS.indexOf(req.action) >= 0;
  const key = needLock ? writeKey_() : '';
  if (key && String(req.writeKey || '') !== key) {
    return json_({ ok: false, action: req.action, error: 'WRITE_KEY', message: '寫入密碼不對或沒填（網頁右上角「設定」的「寫入密碼」）' });
  }
  const lock = needLock ? LockService.getScriptLock() : null;
  if (lock && !lock.tryLock(CONFIG.LOCK_WAIT_MS)) {
    return json_({ ok: false, error: 'BUSY', message: '其他人正在寫入，請稍後再試' });
  }
  try {
    const out = fn(req) || {};
    return json_(Object.assign({ ok: true, action: req.action, ms: Date.now() - started }, out));
  } catch (err) {
    return json_({ ok: false, action: req.action, error: err.code || 'ERROR', message: String(err.message || err), detail: err.detail });
  } finally {
    if (lock) lock.releaseLock();
  }
}

/** 指令碼屬性 WRITE_KEY；沒設回傳空字串 = 不檢查 */
function writeKey_() {
  try {
    return (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties().getProperty('WRITE_KEY')) || '';
  } catch (e) {
    return '';
  }
}

/* ========== 代讀（網頁不用 API 金鑰） ========== */

/**
 * req.ranges = ["'players'", "'player_game_stats'!1:1", "'player_game_stats'!2:8001", ...]
 * 回傳 { valueRanges: [{ values: [[...], ...] }, ...] }，跟 Sheets API values:batchGet 一樣（前端 SheetsClient 直接沿用）
 * 讀取參數同前端原本的：UNFORMATTED_VALUE + 日期 FORMATTED_STRING
 */
function batchGet_(req) {
  const ranges = Array.isArray(req.ranges) ? req.ranges.map(String) : [];
  if (!ranges.length) throw err_('BAD_REQUEST', 'ranges 要是非空陣列');
  if (ranges.length > BATCH_GET_MAX_RANGES) throw err_('BAD_REQUEST', '一次最多 ' + BATCH_GET_MAX_RANGES + ' 個範圍');
  if (typeof Sheets === 'undefined' || !Sheets.Spreadsheets || !Sheets.Spreadsheets.Values) {
    throw err_('NO_SHEETS_SERVICE', '要在 Apps Script 左側「服務」加入 Google Sheets API');
  }
  let res;
  try {
    res = Sheets.Spreadsheets.Values.batchGet(ss_().getId(), {
      ranges: ranges, valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
    });
  } catch (e) {
    const msg = String(e.message || e);
    if (/Unable to parse range/i.test(msg)) throw err_('NO_SHEET', '找不到分頁：' + msg);
    throw e;
  }
  return { valueRanges: (res.valueRanges || []).map(function (v) { return { values: v.values || [] }; }) };
}

/* ========== 第 1 週：寫入測試 ========== */

function testWrite_(req) {
  const sh = ensureSheet_('_api_test', ['id', 'created_at', 'message', 'client']);
  const t = readTable_('_api_test');
  const id = nextId_(t.rows, 'id');
  const plan = [{ type: 'append', sheet: '_api_test', rows: [[id, { datetime: new Date() }, String(req.message || ''), String(req.client || '')]] }];
  touchMeta_(plan, ['_api_test']);
  commit_(plan, req);
  return { id: id, sheetRows: sh.getLastRow() };
}

/* ========== 模擬沙盒 ========== */

function createScenario_(req) {
  const base = ymd_(req.base_date);
  if (!base) throw err_('BAD_REQUEST', 'base_date 格式要 yyyy-MM-dd');
  const name = String(req.name || '').trim() || ('情境 ' + base);
  const id = nextId_(readTable_('scenarios').rows, 'scenario_id');
  const roster = rosterAt_(base);
  if (!roster.length) throw err_('EMPTY_ROSTER', base + ' 在 roster_stints 找不到任何球員（日期是否在資料範圍內？）');
  const plan = [
    { type: 'append', sheet: 'scenarios', rows: [[id, name, { date: base }, { datetime: new Date() }]] },
    { type: 'append', sheet: 'scenario_rosters', rows: roster.map((r) => [id, r.player_id, r.team_id]) },
  ];
  touchMeta_(plan, ['scenarios', 'scenario_rosters']);
  commit_(plan, req);
  return { scenario_id: id, name: name, base_date: base, players: roster.length, by_team: countBy_(roster, 'team_id') };
}

function resetScenario_(req) {
  const sid = Number(req.scenario_id);
  const sc = readTable_('scenarios').rows.filter((r) => Number(r.scenario_id) === sid)[0];
  if (!sc) throw err_('SCENARIO_NOT_FOUND', '找不到 scenario_id=' + sid);
  const trades = readTable_('trades').rows.filter((r) => Number(r.scenario_id) === sid);
  const tradeIds = trades.map((r) => Number(r.trade_id));
  const inTrades = (r) => tradeIds.indexOf(Number(r.trade_id)) >= 0;
  const roster = rosterAt_(ymd_(sc.base_date));
  const edits = Object.keys(EDIT_TABLES).map((k) => ({ sheet: EDIT_TABLES[k].sheet,
    rowNums: readTable_(EDIT_TABLES[k].sheet, true).rows.filter((r) => Number(r.scenario_id) === sid).map((r) => r._row) }));
  const plan = [
    { type: 'delete', sheet: 'scenario_rosters', rowNums: readTable_('scenario_rosters').rows.filter((r) => Number(r.scenario_id) === sid).map((r) => r._row) },
  ].concat(edits.map((e) => ({ type: 'delete', sheet: e.sheet, rowNums: e.rowNums }))).concat([
    { type: 'delete', sheet: 'trade_log', rowNums: readTable_('trade_log').rows.filter(inTrades).map((r) => r._row) },
    { type: 'delete', sheet: 'trade_assets', rowNums: readTable_('trade_assets').rows.filter(inTrades).map((r) => r._row) },
    { type: 'delete', sheet: 'trades', rowNums: trades.map((r) => r._row) },
    { type: 'append', sheet: 'scenario_rosters', rows: roster.map((r) => [sid, r.player_id, r.team_id]) },
  ]);
  const nEdits = edits.reduce((n, e) => n + e.rowNums.length, 0);
  touchMeta_(plan, ['scenario_rosters', 'trades', 'trade_assets', 'trade_log'].concat(edits.filter((e) => e.rowNums.length).map((e) => e.sheet)));
  commit_(plan, req);
  return { scenario_id: sid, removed_trades: tradeIds.length, removed_edits: nEdits, players: roster.length };
}

/** base 當天在隊上的球員（start_date <= base 且 end_date 空白或 >= base） */
function rosterAt_(base) {
  const seen = {};
  return readTable_('roster_stints').rows.filter((r) => {
    const s = ymd_(r.start_date), e = ymd_(r.end_date);
    const ok = s && s <= base && (!e || e >= base) && !seen[r.player_id];
    if (ok) seen[r.player_id] = true;
    return ok;
  }).map((r) => ({ player_id: Number(r.player_id), team_id: Number(r.team_id) }));
}

/* ========== 模擬交易 ========== */

function submitTrade_(req) {
  const chk = tradeCheck_(req);
  const result = chk.result;
  const tradeId = nextId_(readTable_('trades').rows, 'trade_id');
  let assetId = nextId_(readTable_('trade_assets').rows, 'asset_id');
  const logId = nextId_(readTable_('trade_log').rows, 'log_id');
  const status = result.passed ? 'approved' : 'rejected';
  const message = result.passed
    ? '通過：' + result.summary
    : '擋下：' + result.errors.map((e) => e.message).join('；');

  // 被擋下的交易也留紀錄，但只寫外鍵都存在的資產列，避免「檢核」分頁出現 FK 違規
  const ctx = chk.ctx;
  const fkOk = (a) => num_(a.from_team_id) in ctx.teams && num_(a.to_team_id) in ctx.teams &&
    ((num_(a.player_id) !== '' && num_(a.pick_id) === '' && num_(a.player_id) in ctx.names) ||
     (num_(a.pick_id) !== '' && num_(a.player_id) === '' && num_(a.pick_id) in ctx.pickOwner));
  const plan = [
    { type: 'append', sheet: 'trades', rows: [[tradeId, { date: today_() }, status, true, Number(req.scenario_id)]] },
    { type: 'append', sheet: 'trade_assets', rows: (req.assets || []).filter(fkOk).map((a) => [
      assetId++, tradeId, num_(a.from_team_id), num_(a.to_team_id), num_(a.player_id), num_(a.pick_id)]) },
    { type: 'append', sheet: 'trade_log', rows: [[logId, tradeId, status, message.slice(0, 1000), { datetime: new Date() }]] },
  ];
  if (result.passed) {
    // 只改 scenario_rosters 的 team_id 欄（第 3 欄），不動真實陣容
    (req.assets || []).filter((a) => a.player_id).forEach((a) => {
      plan.push({ type: 'update', sheet: 'scenario_rosters', row: chk.ctx.rosterRow[Number(a.player_id)], col: 3, values: [[Number(a.to_team_id)]] });
    });
  }
  touchMeta_(plan, result.passed ? ['trades', 'trade_assets', 'trade_log', 'scenario_rosters'] : ['trades', 'trade_assets', 'trade_log']);
  commit_(plan, req);
  return Object.assign({ trade_id: tradeId, status: status }, result);
}

function tradeCheck_(req) {
  if (!req || !req.scenario_id) throw err_('BAD_REQUEST', '缺 scenario_id');
  const ctx = loadTradeCtx_(Number(req.scenario_id), req.season_id);
  return { ctx: ctx, result: checkTrade_(ctx, req) };
}

/** 從試算表讀出交易檢查需要的全部資料（一次讀完，在記憶體檢查） */
function loadTradeCtx_(sid, seasonOverride) {
  const sc = readTable_('scenarios').rows.filter((r) => Number(r.scenario_id) === sid)[0];
  if (!sc) throw err_('SCENARIO_NOT_FOUND', '找不到 scenario_id=' + sid + '（先 createScenario）');
  const base = ymd_(sc.base_date);
  const season = seasonOverride || seasonOf_(base);
  const ctx = {
    scenario_id: sid, season_id: season, base_date: base,
    teams: {}, roster: {}, rosterRow: {}, salary: {}, pickOwner: {}, names: {},
    rules: {}, injuries: {}, discipline: {}, suspensions: {},
  };
  readTable_('teams').rows.forEach((r) => { ctx.teams[Number(r.team_id)] = r.abbr; });
  effectiveRows_('players', sid).forEach((r) => { ctx.names[Number(r.player_id)] = (r.first_name + ' ' + r.last_name).trim(); });
  readTable_('scenario_rosters').rows.filter((r) => Number(r.scenario_id) === sid).forEach((r) => {
    ctx.roster[Number(r.player_id)] = Number(r.team_id);
    ctx.rosterRow[Number(r.player_id)] = r._row;
  });
  effectiveRows_('contracts', sid).filter((r) => r.season_id === season).forEach((r) => { // 情境裡改過的薪資也算
    ctx.salary[Number(r.player_id)] = Number(r.salary) || 0;
  });
  readTable_('draft_picks').rows.forEach((r) => { ctx.pickOwner[Number(r.pick_id)] = Number(r.current_team_id); });
  // 選秀權在情境內的目前持有者 = 真實持有者 + 依序套用本情境已通過的模擬交易
  const approved = readTable_('trades').rows
    .filter((r) => Number(r.scenario_id) === sid && r.status === 'approved')
    .map((r) => Number(r.trade_id)).sort((a, b) => a - b);
  const assets = readTable_('trade_assets').rows;
  approved.forEach((tid) => assets.filter((a) => Number(a.trade_id) === tid && a.pick_id !== '')
    .forEach((a) => { ctx.pickOwner[Number(a.pick_id)] = Number(a.to_team_id); }));
  readTable_('league_rules').rows.filter((r) => r.season_id === season && r.phase === 'Regular').forEach((r) => {
    if (r.threshold !== '' && r.threshold !== null) ctx.rules[r.rule_code] = Number(r.threshold);
  });
  // 傷病、犯規用「情境裡看到的」資料（真實資料 + 這個情境的修改）
  effectiveRows_('injuries', sid).filter((r) => ymd_(r.reported_date) <= base && (!ymd_(r.resolved_date) || ymd_(r.resolved_date) > base)).forEach((r) => {
    ctx.injuries[Number(r.player_id)] = { status: r.status, body_part: r.body_part, expected_return: ymd_(r.expected_return) };
  });
  effectiveRows_('discipline', sid)
    .filter((r) => r.season_id === season && r.game_type === 'Regular' && !isTrue_(r.rescinded) && ymd_(r.event_date) <= base)
    .forEach((r) => {
      const d = ctx.discipline[Number(r.player_id)] = ctx.discipline[Number(r.player_id)] || { tech: 0, flagrant: 0 };
      if (r.event_type === 'technical') d.tech += 1;
      if (r.event_type === 'flagrant1' || r.event_type === 'flagrant2') d.flagrant += Number(r.points) || 0;
    });
  readTable_('suspensions').rows.forEach((r) => {
    const left = (Number(r.games_total) || 0) - (Number(r.games_served) || 0);
    if (left > 0 && ymd_(r.start_date) <= base) ctx.suspensions[Number(r.player_id)] = left;
  });
  return ctx;
}

/**
 * 純函式：只看 ctx 與 req，不碰試算表 -> 可以單元測試（runSelfTest）
 * req = { scenario_id, assets: [{ from_team_id, to_team_id, player_id | pick_id }] }
 */
function checkTrade_(ctx, req) {
  const errors = [], warnings = [];
  const E = (code, message) => errors.push({ code: code, message: message });
  const assets = (req && req.assets) || [];
  const name = (pid) => ctx.names[pid] || ('球員 ' + pid);
  const abbr = (tid) => ctx.teams[tid] || String(tid);

  ['ROSTER_MIN', 'ROSTER_MAX', 'SALARY_MATCH_PCT'].forEach((k) => {
    if (!(k in ctx.rules)) E('RULE_MISSING', 'league_rules 缺 ' + k + '（' + ctx.season_id + ' Regular），請先填黃色格子');
  });
  if (!assets.length) E('BAD_REQUEST', '交易內容是空的');
  const missingApron = ['SALARY_CAP', 'FIRST_APRON', 'SECOND_APRON'].filter((k) => !(k in ctx.rules));
  if (missingApron.length) warnings.push({ code: 'RULE_MISSING', message: 'league_rules 沒有 ' + missingApron.join('、') + '，略過對應的薪資上限／稅線檢查' });

  // 1 參與球隊：2 ~ TRADE_MAX_TEAMS 隊（沒填預設 5；多方交易每筆資產各自有 from -> to）
  const teamSet = {};
  assets.forEach((a) => { teamSet[num_(a.from_team_id)] = 1; teamSet[num_(a.to_team_id)] = 1; });
  const teams = Object.keys(teamSet).map(Number);
  const maxTeams = ctx.rules.TRADE_MAX_TEAMS || 5;
  if (assets.length && (teams.length < 2 || teams.length > maxTeams)) E('TEAM_COUNT', '交易要 2 ~ ' + maxTeams + ' 隊（目前涉及 ' + teams.length + ' 隊）');
  teams.forEach((t) => { if (!(t in ctx.teams)) E('TEAM_NOT_FOUND', '球隊不存在：' + t); });

  // 2 每筆資產：方向、球員/選秀權擇一、所有權、不重複
  const seenP = {}, seenK = {};
  assets.forEach((a, i) => {
    const from = num_(a.from_team_id), to = num_(a.to_team_id), pid = num_(a.player_id), pk = num_(a.pick_id);
    const tag = '第 ' + (i + 1) + ' 筆';
    if (from === to) E('SAME_TEAM', tag + '：換出與換入是同一隊');
    if ((pid === '') === (pk === '')) { E('ASSET_TYPE', tag + '：player_id 與 pick_id 要恰好填一個'); return; }
    if (pid !== '') {
      if (seenP[pid]) E('DUPLICATE_PLAYER', name(pid) + ' 在同一筆交易出現兩次');
      seenP[pid] = 1;
      if (!(pid in ctx.roster)) E('PLAYER_NOT_IN_SCENARIO', name(pid) + ' 不在這個情境的陣容裡');
      else if (ctx.roster[pid] !== from) E('PLAYER_NOT_ON_TEAM', name(pid) + ' 目前在 ' + abbr(ctx.roster[pid]) + '，不在 ' + abbr(from) + '（球員不能同時在兩隊）');
    } else {
      if (seenK[pk]) E('DUPLICATE_PICK', '選秀權 ' + pk + ' 在同一筆交易出現兩次');
      seenK[pk] = 1;
      if (!(pk in ctx.pickOwner)) E('PICK_NOT_FOUND', '選秀權不存在：' + pk);
      else if (Math.floor(pk / 100) < Number(String(ctx.season_id).slice(0, 4)) + 1) E('PICK_USED', '選秀權 ' + pk + ' 是 ' + Math.floor(pk / 100) + ' 年選秀，' + ctx.season_id + ' 時已經選完，不能交易');
      else if (ctx.pickOwner[pk] !== from) E('PICK_NOT_OWNED', '選秀權 ' + pk + ' 目前屬於 ' + abbr(ctx.pickOwner[pk]) + '，' + abbr(from) + ' 不能交易（不可重複交易）');
    }
  });

  // 3 交易前後陣容與薪資（球員薪資用當季 contracts；選秀權薪資 = 0）
  const sal = (pid) => ctx.salary[pid] || 0;
  const noContract = {};
  const side = {};
  teams.forEach((t) => {
    const before = Object.keys(ctx.roster).map(Number).filter((p) => ctx.roster[p] === t);
    side[t] = { team_id: t, abbr: abbr(t), before: before, out: [], in: [], outSalary: 0, inSalary: 0, sent: 0, got: 0 };
  });
  assets.forEach((a) => {
    const pid = num_(a.player_id);
    if (!side[num_(a.from_team_id)] || !side[num_(a.to_team_id)]) return;
    side[num_(a.from_team_id)].sent += 1; side[num_(a.to_team_id)].got += 1;
    if (pid === '') return;
    side[num_(a.from_team_id)].out.push(pid); side[num_(a.from_team_id)].outSalary += sal(pid);
    side[num_(a.to_team_id)].in.push(pid); side[num_(a.to_team_id)].inSalary += sal(pid);
    if (!(pid in ctx.salary)) noContract[pid] = 1;
  });
  Object.keys(noContract).forEach((pid) => warnings.push({ code: 'NO_CONTRACT', message: name(Number(pid)) + ' 沒有 ' + ctx.season_id + ' 合約資料，薪資以 0 計算' }));

  const teamsOut = teams.map((t) => {
    const s = side[t];
    const after = s.before.filter((p) => s.out.indexOf(p) < 0).concat(s.in);
    // 陣容人數只算有本季合約的球員：沒有合約資料的多半是雙向合約，不佔 15 人名額
    const counted = (list) => list.filter((p) => p in ctx.salary).length;
    const payroll = (list) => list.reduce((x, p) => x + sal(p), 0);
    const pb = payroll(s.before), pa = payroll(after);
    const m = salaryMatch_(ctx.rules, pa, s.outSalary, s.inSalary, s.out.map(sal));
    const row = {
      team_id: t, abbr: s.abbr,
      count_before: counted(s.before), count_after: counted(after),
      payroll_before: pb, payroll_after: pa,
      tier_before: payrollTier_(ctx.rules, pb), tier_after: payrollTier_(ctx.rules, pa),
      out_salary: s.outSalary, in_salary: s.inSalary,
      match_pct: m.pct, match_limit: m.limit, match_note: m.note,
      players_in: s.in.map((p) => ({ player_id: p, name: name(p), salary: sal(p) })),
      players_out: s.out.map((p) => ({ player_id: p, name: name(p), salary: sal(p) })),
    };
    if (!s.got) warnings.push({ code: 'RECEIVES_NOTHING', message: s.abbr + ' 在這筆交易沒有換到任何球員或選秀權' });
    // 4 陣容人數上下限
    if ('ROSTER_MIN' in ctx.rules && counted(after) < ctx.rules.ROSTER_MIN) E('ROSTER_SIZE', s.abbr + ' 交易後剩 ' + counted(after) + ' 人（不含無合約），低於下限 ' + ctx.rules.ROSTER_MIN);
    if ('ROSTER_MAX' in ctx.rules && counted(after) > ctx.rules.ROSTER_MAX) E('ROSTER_SIZE', s.abbr + ' 交易後有 ' + counted(after) + ' 人（不含無合約），超過上限 ' + ctx.rules.ROSTER_MAX);
    // 5 薪資配對（依交易後薪資所在的稅線，見 salaryMatch_）
    m.errors.forEach((e) => E(e.code, s.abbr + ' ' + e.message));
    // 6 提示（不擋）：換來的人受傷、禁賽中、接近禁賽
    s.in.forEach((p) => {
      const inj = ctx.injuries[p];
      if (inj) warnings.push({ code: 'INJURED', message: s.abbr + ' 換來的 ' + name(p) + ' 傷病中（' + inj.body_part + '，' + inj.status + (inj.expected_return ? '，預計 ' + inj.expected_return + ' 回歸' : '') + '）' });
      if (ctx.suspensions[p]) warnings.push({ code: 'SUSPENDED', message: s.abbr + ' 換來的 ' + name(p) + ' 禁賽中，還剩 ' + ctx.suspensions[p] + ' 場' });
      const d = ctx.discipline[p];
      if (d && ctx.rules.TECH_SUSPENSION && ctx.rules.TECH_SUSPENSION - d.tech <= 2) warnings.push({ code: 'NEAR_TECH', message: s.abbr + ' 換來的 ' + name(p) + ' 已累積 ' + d.tech + ' 次技術犯規，距離禁賽 ' + Math.max(0, ctx.rules.TECH_SUSPENSION - d.tech) + ' 次' });
      if (d && ctx.rules.FLAGRANT_SUSPENSION && ctx.rules.FLAGRANT_SUSPENSION - d.flagrant <= 2) warnings.push({ code: 'NEAR_FLAGRANT', message: s.abbr + ' 換來的 ' + name(p) + ' 惡意犯規 ' + d.flagrant + ' 點，距離禁賽 ' + Math.max(0, ctx.rules.FLAGRANT_SUSPENSION - d.flagrant) + ' 點' });
    });
    return row;
  });

  const summary = teamsOut.map((t) => t.abbr + ' 得到 ' + (t.players_in.map((p) => p.name).join('、') || '（無球員）')).join('；');
  return { passed: errors.length === 0, errors: errors, warnings: warnings, season_id: ctx.season_id, teams: teamsOut, summary: summary };
}

/**
 * 薪資所在級距（league_rules 的門檻；沒填的那一級跳過）
 * under_cap 薪資上限以下 / over_cap 超過上限 / tax 超過奢侈稅線 / first_apron 超過第一層稅線 / second_apron 超過第二層稅線
 */
function payrollTier_(R, p) {
  if (R.SECOND_APRON && p > R.SECOND_APRON) return 'second_apron';
  if (R.FIRST_APRON && p > R.FIRST_APRON) return 'first_apron';
  if (R.TAX_LINE && p > R.TAX_LINE) return 'tax';
  if (R.SALARY_CAP) return p > R.SALARY_CAP ? 'over_cap' : 'under_cap';
  return '';
}

/**
 * 某隊的薪資配對（簡化版 2023 CBA，依交易後薪資判斷）
 *   交易後 <= SALARY_CAP          用薪資空間吸收，不用配對
 *   一般                            換入 <= 換出 x SALARY_MATCH_PCT%
 *   交易後 > FIRST_APRON          換入 <= 換出 x APRON_MATCH_PCT%（沒填 = 100；2023-24 過渡年 110）
 *   交易後 > SECOND_APRON         另外不能合併 2 名以上球員薪資：換入 <= 換出中最高的單一薪資（SECOND_APRON_AGGREGATE = 0 時不限）
 * 多方交易：每隊用自己的「總換入」對「總換出」
 * 回傳 { pct, limit, note, errors[{code, message(不含隊名)}] }；limit = null 表示不受限或沒有換入薪資
 */
function salaryMatch_(R, after, out, inn, outList) {
  const res = { pct: null, limit: null, note: '', errors: [] };
  if (!(inn > 0)) return res;
  if (R.SALARY_CAP && after <= R.SALARY_CAP) { res.note = '交易後在薪資上限以下，用薪資空間吸收'; return res; }
  const overFirst = !!(R.FIRST_APRON && after > R.FIRST_APRON);
  const apronPct = R.APRON_MATCH_PCT !== undefined ? R.APRON_MATCH_PCT : 100;
  const pct = overFirst ? apronPct : R.SALARY_MATCH_PCT;
  if (pct === undefined) return res;
  res.pct = pct;
  res.limit = out * pct / 100;
  if (overFirst) res.note = '交易後超過第一層稅線，只能 ' + apronPct + '%';
  if (inn > res.limit) {
    res.errors.push({ code: 'SALARY_MATCH', message: '換入薪資 ' + money_(inn) + ' 超過換出 ' + money_(out) + ' x ' + pct + '% = ' + money_(res.limit) +
      (overFirst ? '（交易後薪資 ' + money_(after) + ' 超過第一層稅線 ' + money_(R.FIRST_APRON) + '，換入不能超過換出的 ' + apronPct + '%）' : '') });
  }
  if (R.SECOND_APRON && after > R.SECOND_APRON && R.SECOND_APRON_AGGREGATE !== 0) {
    const maxOne = outList.length ? Math.max.apply(null, outList) : 0;
    res.note = '交易後超過第二層稅線，只能 100% 且不能合併薪資';
    if (outList.length >= 2 && inn > maxOne) {
      res.limit = Math.min(res.limit, maxOne);
      res.errors.push({ code: 'SECOND_APRON_AGGREGATE', message: '交易後薪資 ' + money_(after) + ' 超過第二層稅線 ' + money_(R.SECOND_APRON) +
        '，不能合併多名球員薪資來配對（換入 ' + money_(inn) + ' > 換出球員中最高的 ' + money_(maxOne) + '）' });
    }
  }
  return res;
}

/* ========== 情境修改（傷病、犯規紀錄）==========
 * 跟模擬交易一樣是沙盒：修改寫在覆蓋表（scenario_injuries、scenario_discipline），真實的 injuries、discipline_events 不動
 *   每一列 = 這個情境對一筆紀錄的修改：op = add（情境裡新增）/ update（改真實紀錄）/ delete（刪真實紀錄）
 *   同一筆真實紀錄在同一情境只會有一列修改（再改一次就覆寫那一列）
 *   情境裡看到的資料 = 真實資料 套用 該情境的修改（applyEdits_，前端 datastore.js 的 useScenario 是同一套規則）
 * 為什麼不直接改真實表：每日 update.bat 會整張覆寫匯入的表，直接改的內容隔天就消失；而且不同情境要互不影響
 */

const EDIT_TABLES = {
  injuries: {
    sheet: 'scenario_injuries', base: 'injuries', idCol: 'injury_id', baseCol: 'base_injury_id',
    header: ['edit_id', 'scenario_id', 'op', 'base_injury_id', 'player_id', 'reported_date', 'body_part', 'status',
      'expected_return', 'resolved_date', 'note', 'created_at'],
    fields: ['player_id', 'reported_date', 'body_part', 'status', 'expected_return', 'resolved_date'],
    dates: ['reported_date', 'expected_return', 'resolved_date'],
  },
  discipline: {
    sheet: 'scenario_discipline', base: 'discipline_events', idCol: 'event_id', baseCol: 'base_event_id',
    header: ['edit_id', 'scenario_id', 'op', 'base_event_id', 'player_id', 'game_id', 'season_id', 'game_type', 'event_type',
      'points', 'rescinded', 'event_date', 'note', 'created_at'],
    fields: ['player_id', 'game_id', 'season_id', 'game_type', 'event_type', 'points', 'rescinded', 'event_date'],
    dates: ['event_date'],
  },
  // F5 球員修改沙盒（2K 式）：基本資料、合約、能力數據；所屬球隊直接改 scenario_rosters（setTeam）
  players: {
    sheet: 'scenario_players', base: 'players', idCol: 'player_id', baseCol: 'base_player_id',
    header: ['edit_id', 'scenario_id', 'op', 'base_player_id', 'first_name', 'last_name', 'position', 'height_cm', 'weight_kg',
      'birth_date', 'draft_year', 'country', 'note', 'created_at'],
    fields: ['first_name', 'last_name', 'position', 'height_cm', 'weight_kg', 'birth_date', 'draft_year', 'country'],
    dates: ['birth_date'],
  },
  contracts: {
    sheet: 'scenario_contracts', base: 'contracts', idCol: 'contract_id', baseCol: 'base_contract_id',
    header: ['edit_id', 'scenario_id', 'op', 'base_contract_id', 'player_id', 'team_id', 'season_id', 'salary', 'note', 'created_at'],
    fields: ['player_id', 'team_id', 'season_id', 'salary'],
    dates: [],
  },
  // 能力數據：覆蓋「情境那一季」的季平均與進階數據；沒有真實表（base 是每個球員一列空白），留空的欄 = 用真實數字
  ratings: {
    sheet: 'scenario_ratings', base: null, idCol: 'player_id', baseCol: 'base_player_id',
    header: ['edit_id', 'scenario_id', 'op', 'base_player_id', 'player_id', 'season_id', 'gp', 'minutes', 'pts', 'reb', 'ast', 'stl', 'blk',
      'tov', 'fg3m', 'fg_pct', 'fg3_pct', 'ft_pct', 'ts_pct', 'per', 'ws', 'bpm', 'vorp', 'note', 'created_at'],
    fields: ['player_id', 'season_id', 'gp', 'minutes', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fg3m', 'fg_pct', 'fg3_pct', 'ft_pct', 'ts_pct',
      'per', 'ws', 'bpm', 'vorp'],
    dates: [],
  },
};
const EDIT_LABEL = { injuries: '傷病', discipline: '犯規', players: '球員', contracts: '合約', ratings: '能力數據' };
const POSITIONS = ['G', 'F', 'C', 'G-F', 'F-G', 'F-C', 'C-F'];
// 能力數據的合理範圍（[最小, 最大]）；超出就擋（2K 也有上限）
const RATING_RANGE = {
  gp: [0, 82], minutes: [0, 48], pts: [0, 60], reb: [0, 30], ast: [0, 25], stl: [0, 10], blk: [0, 10], tov: [0, 10], fg3m: [0, 15],
  fg_pct: [0, 1], fg3_pct: [0, 1], ft_pct: [0, 1], ts_pct: [0, 1.5], per: [-10, 60], ws: [-5, 30], bpm: [-20, 25], vorp: [-5, 15],
};
const MAX_SALARY = 80000000;
const INJURY_STATUS = ['out', 'doubtful', 'questionable', 'probable'];
const EVENT_POINTS = { technical: 0, flagrant1: 1, flagrant2: 2, ejection: 0 }; // 與 transform_extra.py classify 一致

/**
 * req = { scenario_id, table: 'injuries' | 'discipline', op: 'add' | 'update' | 'delete',
 *         base_id（改／刪真實紀錄）或 edit_id（改／刪情境裡新增的紀錄），fields: {...}, note }
 */
function saveEdit_(req) {
  const def = EDIT_TABLES[req && req.table];
  if (!def) throw err_('BAD_REQUEST', 'table 要是 ' + Object.keys(EDIT_TABLES).join('、'));
  ensureSheet_(def.sheet, def.header);
  const ctx = loadEditCtx_(Number(req.scenario_id), req.table);
  const res = checkEdit_(ctx, req);
  if (!res.passed) {
    const e = err_('EDIT_REJECTED', res.errors.map((x) => x.message).join('；'));
    e.detail = { errors: res.errors };
    throw e;
  }
  const plan = [];
  let editId;
  const row = (id) => [id, ctx.scenario_id, res.op, res.base_id === null ? '' : res.base_id]
    .concat(def.fields.map((f) => cellOf_(def, f, res.record[f])))
    .concat([String(req.note || '').slice(0, 200), { datetime: new Date() }]);
  const touched = [def.sheet];
  if (res.mode === 'remove') {
    editId = Number(res.existing.edit_id);
    plan.push({ type: 'delete', sheet: def.sheet, rowNums: [res.existing._row] });
    if (req.table === 'players') { // 刪掉情境新增的球員 -> 他的陣容、合約、能力數據一起清
      const pid = -editId, sid = ctx.scenario_id;
      const mine = (sheet, col) => readTable_(sheet, true).rows.filter((r) => Number(r.scenario_id) === sid && Number(r[col]) === pid).map((r) => r._row);
      [['scenario_rosters', 'player_id'], ['scenario_contracts', 'player_id'], ['scenario_ratings', 'player_id']].forEach((x) => {
        const rows = mine(x[0], x[1]);
        if (rows.length) { plan.push({ type: 'delete', sheet: x[0], rowNums: rows }); touched.push(x[0]); }
      });
    }
  } else if (res.mode === 'replace') {
    editId = Number(res.existing.edit_id);
    plan.push({ type: 'update', sheet: def.sheet, row: res.existing._row, col: 1, values: [row(editId)] });
  } else {
    editId = nextId_(ctx.allEdits, 'edit_id');
    plan.push({ type: 'append', sheet: def.sheet, rows: [row(editId)] });
  }
  touchMeta_(plan, touched);
  commit_(plan, req);
  const out = { edit_id: editId, op: res.op, mode: res.mode, base_id: res.base_id, warnings: res.warnings };
  if (req.table === 'players' && res.op === 'add' && res.mode !== 'remove') out.player_id = -editId; // 新增的球員 id
  return out;
}

/** 還原一筆修改（刪掉覆蓋列）-> 這筆紀錄回到真實資料；情境裡新增的紀錄則整筆消失 */
function revertEdit_(req) {
  const def = EDIT_TABLES[req && req.table];
  if (!def) throw err_('BAD_REQUEST', 'table 要是 ' + Object.keys(EDIT_TABLES).join('、'));
  const sid = Number(req.scenario_id);
  const hit = readTable_(def.sheet, true).rows.filter((r) => Number(r.scenario_id) === sid && Number(r.edit_id) === Number(req.edit_id))[0];
  if (!hit) throw err_('EDIT_NOT_FOUND', '情境 #' + sid + ' 沒有修改 #' + req.edit_id);
  const plan = [{ type: 'delete', sheet: def.sheet, rowNums: [hit._row] }];
  touchMeta_(plan, [def.sheet]);
  commit_(plan, req);
  return { edit_id: Number(req.edit_id), reverted: hit.op };
}

function cellOf_(def, f, v) {
  if (v === '' || v === null || v === undefined) return '';
  if (def.dates.indexOf(f) >= 0) return { date: ymd_(v) };
  return v;
}

/** 檢查修改需要的資料（一次讀完）：情境、球季、球員、比賽、真實紀錄、修改列 */
function loadEditCtx_(sid, table) {
  const def = EDIT_TABLES[table];
  const sc = readTable_('scenarios').rows.filter((r) => Number(r.scenario_id) === sid)[0];
  if (!sc) throw err_('SCENARIO_NOT_FOUND', '找不到 scenario_id=' + sid + '（先在模擬交易頁建立情境）');
  const ctx = { table: table, scenario_id: sid, season_id: seasonOf_(ymd_(sc.base_date)), players: {}, games: {}, teams: {}, base: {}, edits: [], allEdits: [], contracts: [] };
  // 球員 = 真實球員 + 這個情境新增的球員（id = -edit_id）
  effectiveRows_('players', sid).forEach((r) => { ctx.players[Number(r.player_id)] = (r.first_name + ' ' + r.last_name).trim(); });
  if (table === 'contracts') {
    readTable_('teams').rows.forEach((r) => { ctx.teams[Number(r.team_id)] = r.abbr; });
  }
  if (table === 'discipline') {
    readTable_('games').rows.forEach((r) => {
      ctx.games[Number(r.game_id)] = { game_date: ymd_(r.game_date), season_id: r.season_id, game_type: r.game_type };
    });
  }
  if (def.base) {
    readTable_(def.base, true).rows.forEach((r) => {
      const o = {};
      def.fields.concat([def.idCol]).forEach((f) => { o[f] = def.dates.indexOf(f) >= 0 ? ymd_(r[f]) : r[f]; });
      ctx.base[Number(r[def.idCol])] = o;
    });
  } else { // 能力數據：每個球員一列空白（id = player_id）
    Object.keys(ctx.players).forEach((pid) => {
      const o = {};
      def.fields.forEach((f) => { o[f] = ''; });
      o.player_id = Number(pid);
      o.season_id = ctx.season_id;
      ctx.base[Number(pid)] = o;
    });
  }
  ctx.allEdits = readTable_(def.sheet, true).rows;
  ctx.edits = ctx.allEdits.filter((r) => Number(r.scenario_id) === sid);
  if (table === 'contracts') ctx.contracts = effectiveRows_('contracts', sid);
  return ctx;
}

/**
 * 純函式：只看 ctx 與 req -> 可單元測試（runSelfTest），前端 web/js/edits.js 的 validate 是同一套規則
 * 回傳 { passed, errors, warnings, op, base_id, mode: append | replace | remove, existing, record }
 */
function checkEdit_(ctx, req) {
  const def = EDIT_TABLES[ctx.table];
  const errors = [], warnings = [];
  const E = (code, message) => errors.push({ code: code, message: message });
  const out = { passed: false, errors: errors, warnings: warnings, op: req.op, base_id: null, mode: 'append', existing: null, record: {} };
  if (['add', 'update', 'delete'].indexOf(req.op) < 0) { E('BAD_REQUEST', 'op 要是 add、update 或 delete'); return out; }
  const editId = num_(req.edit_id), baseId = num_(req.base_id);

  let start = null; // 修改前的內容
  if (editId !== '') {
    const ex = ctx.edits.filter((r) => Number(r.edit_id) === editId)[0];
    if (!ex) { E('EDIT_NOT_FOUND', '這個情境沒有修改 #' + editId); return out; }
    out.existing = ex;
    out.base_id = ex[def.baseCol] === '' ? null : Number(ex[def.baseCol]);
    start = {};
    def.fields.forEach((f) => { start[f] = def.dates.indexOf(f) >= 0 ? ymd_(ex[f]) : ex[f]; });
  } else if (baseId !== '') {
    if (req.op === 'add') { E('BAD_REQUEST', '新增不用帶 base_id'); return out; }
    if (!(baseId in ctx.base)) { E('BASE_NOT_FOUND', EDIT_LABEL[ctx.table] + '紀錄 #' + baseId + ' 不存在'); return out; }
    out.base_id = baseId;
    out.existing = ctx.edits.filter((r) => Number(r[def.baseCol]) === baseId)[0] || null;
    start = Object.assign({}, ctx.base[baseId]);
    if (out.existing && out.existing.op === 'update') { // 已經改過 -> 從改過的內容接著改
      def.fields.forEach((f) => { start[f] = def.dates.indexOf(f) >= 0 ? ymd_(out.existing[f]) : out.existing[f]; });
    }
    if (out.existing && out.existing.op === 'delete' && req.op === 'update') { E('ALREADY_DELETED', '這筆紀錄在這個情境已經刪除，先還原再修改'); return out; }
  } else if (req.op !== 'add') {
    E('BAD_REQUEST', '修改或刪除要帶 base_id（真實紀錄）或 edit_id（情境新增的紀錄）'); return out;
  }

  // 存什麼：情境新增的紀錄改了還是 add、刪了就整列移除；真實紀錄 update / delete
  const isAddRow = out.existing && out.existing.op === 'add';
  out.op = isAddRow ? (req.op === 'delete' ? 'delete' : 'add') : req.op;
  out.mode = isAddRow && req.op === 'delete' ? 'remove' : out.existing ? 'replace' : 'append';

  // 各表不允許的操作
  const isReal = out.base_id !== null && !isAddRow;
  if (ctx.table === 'players' && req.op === 'delete' && isReal) { E('CANNOT_DELETE_REAL', '真實球員不能刪除（會影響比賽紀錄）；可以改資料或把他釋出'); return out; }
  if (ctx.table === 'ratings' && req.op === 'add') { E('BAD_REQUEST', '能力數據用 update（base_id = 球員）'); return out; }
  if (ctx.table === 'ratings' && req.op === 'delete') { E('BAD_REQUEST', '能力數據要回到真實數字請用還原（revertEdit）'); return out; }

  const rec = Object.assign({}, start || {});
  if (req.op !== 'delete') {
    def.fields.forEach((f) => { if (req.fields && f in req.fields) rec[f] = req.fields[f]; });
  }
  def.dates.forEach((f) => { rec[f] = ymd_(rec[f]); });
  const hasPlayer = def.fields.indexOf('player_id') >= 0;
  if (hasPlayer) rec.player_id = num_(rec.player_id);
  out.record = rec;
  if (req.op === 'delete') { out.passed = true; return out; }

  if (hasPlayer && (rec.player_id === '' || !(rec.player_id in ctx.players))) E('PLAYER_NOT_FOUND', '球員不存在：' + (rec.player_id === '' ? '（沒選）' : rec.player_id));
  if (ctx.table === 'players') {
    checkPlayerFields_(rec, E);
  } else if (ctx.table === 'contracts') {
    rec.team_id = num_(rec.team_id);
    rec.season_id = ctx.season_id; // 合約跟著情境的球季
    if (!(rec.team_id in ctx.teams)) E('TEAM_NOT_FOUND', '球隊不存在：' + (rec.team_id === '' ? '（沒選）' : rec.team_id));
    const sal = Number(rec.salary);
    if (rec.salary === '' || !isFinite(sal) || sal < 0 || Math.round(sal) !== sal) E('BAD_SALARY', '薪資要是 0 以上的整數（美元）');
    else if (sal > MAX_SALARY) E('BAD_SALARY', '薪資最多 ' + money_(MAX_SALARY));
    else rec.salary = sal;
    // PK (player_id, season_id)：同一季一人一份合約（自己這筆除外）
    const self = out.base_id !== null ? out.base_id : out.existing ? -Number(out.existing.edit_id) : null;
    const dup = ctx.contracts.filter((c) => Number(c.player_id) === rec.player_id && c.season_id === rec.season_id && Number(c.contract_id) !== self)[0];
    if (dup) E('DUPLICATE_CONTRACT', ctx.players[rec.player_id] + ' 在 ' + rec.season_id + ' 已經有合約（#' + dup.contract_id + '），改那一份就好');
  } else if (ctx.table === 'ratings') {
    rec.player_id = out.base_id;
    rec.season_id = ctx.season_id;
    let any = false;
    Object.keys(RATING_RANGE).forEach((f) => {
      if (rec[f] === '' || rec[f] === null || rec[f] === undefined) { rec[f] = ''; return; }
      const v = Number(rec[f]);
      const lim = RATING_RANGE[f];
      if (!isFinite(v) || v < lim[0] || v > lim[1]) { E('BAD_RATING', f + ' 要在 ' + lim[0] + ' ~ ' + lim[1] + ' 之間'); return; }
      rec[f] = v;
      any = true;
    });
    if (!any && !errors.length) E('EMPTY_RATING', '至少改一項（全部留空 = 用真實數字，請用還原）');
  } else if (ctx.table === 'injuries') {
    if (!rec.reported_date) E('BAD_DATE', '回報日要是 yyyy-mm-dd');
    if (INJURY_STATUS.indexOf(String(rec.status)) < 0) E('BAD_STATUS', '狀態要是 ' + INJURY_STATUS.join('、'));
    rec.body_part = String(rec.body_part || '').trim();
    if (!rec.body_part) E('BAD_BODY_PART', '要填受傷部位');
    if (rec.body_part.length > 100) E('BAD_BODY_PART', '受傷部位最多 100 字');
    if (rec.reported_date && rec.resolved_date && rec.resolved_date <= rec.reported_date) E('BAD_DATE_ORDER', '回歸日要晚於回報日（' + rec.reported_date + '）');
    if (rec.reported_date && rec.expected_return && rec.expected_return < rec.reported_date) E('BAD_DATE_ORDER', '預計回歸日不能早於回報日（' + rec.reported_date + '）');
  } else {
    rec.game_id = num_(rec.game_id);
    const g = ctx.games[rec.game_id];
    if (!g) E('GAME_NOT_FOUND', '比賽不存在：' + (rec.game_id === '' ? '（沒選）' : rec.game_id));
    else if (g.season_id !== ctx.season_id) E('GAME_OTHER_SEASON', '比賽在 ' + g.season_id + '，這個情境是 ' + ctx.season_id);
    if (!(String(rec.event_type) in EVENT_POINTS)) E('BAD_EVENT_TYPE', '類型要是 technical、flagrant1、flagrant2 或 ejection');
    else rec.points = EVENT_POINTS[rec.event_type];
    rec.rescinded = isTrue_(rec.rescinded);
    if (g) { rec.event_date = g.game_date; rec.season_id = g.season_id; rec.game_type = g.game_type; } // 日期、賽別跟著比賽，不讓前端自己填
  }
  out.passed = errors.length === 0;
  return out;
}

/** 球員基本資料的檢查（新增、修改共用） */
function checkPlayerFields_(rec, E) {
  rec.first_name = String(rec.first_name || '').trim();
  rec.last_name = String(rec.last_name || '').trim();
  if (!rec.first_name && !rec.last_name) E('BAD_NAME', '要填名字');
  if ((rec.first_name + rec.last_name).length > 60) E('BAD_NAME', '名字最多 60 字');
  rec.position = String(rec.position || '').trim().toUpperCase();
  if (rec.position && POSITIONS.indexOf(rec.position) < 0) E('BAD_POSITION', '位置要是 ' + POSITIONS.join('、'));
  [['height_cm', 150, 240, '身高（公分）'], ['weight_kg', 60, 180, '體重（公斤）'], ['draft_year', 1980, 2035, '選秀年']].forEach((x) => {
    if (rec[x[0]] === '' || rec[x[0]] === null || rec[x[0]] === undefined) { rec[x[0]] = ''; return; }
    const v = Number(rec[x[0]]);
    if (!isFinite(v) || v < x[1] || v > x[2]) E('BAD_' + x[0].toUpperCase(), x[3] + '要在 ' + x[1] + ' ~ ' + x[2] + ' 之間');
    else rec[x[0]] = x[0] === 'draft_year' ? Math.round(v) : Math.round(v * 10) / 10;
  });
  if (rec.birth_date && (rec.birth_date < '1960-01-01' || rec.birth_date > '2012-12-31')) E('BAD_DATE', '生日要在 1960 ~ 2012 年之間');
  rec.country = String(rec.country || '').trim().slice(0, 40);
}

/**
 * 換隊（2K 式：不走交易規則）：直接改 scenario_rosters
 * req = { scenario_id, player_id, team_id }；team_id 空白 = 釋出（自由球員）
 * 情境裡新增的球員還沒有 scenario_rosters 列 -> 新增一列
 */
function setTeam_(req) {
  const sid = Number(req.scenario_id);
  const sc = readTable_('scenarios').rows.filter((r) => Number(r.scenario_id) === sid)[0];
  if (!sc) throw err_('SCENARIO_NOT_FOUND', '找不到 scenario_id=' + sid);
  const pid = num_(req.player_id), tid = num_(req.team_id);
  const names = {};
  effectiveRows_('players', sid).forEach((r) => { names[Number(r.player_id)] = (r.first_name + ' ' + r.last_name).trim(); });
  if (pid === '' || !(pid in names)) throw err_('PLAYER_NOT_FOUND', '球員不存在：' + req.player_id);
  const teams = {};
  readTable_('teams').rows.forEach((r) => { teams[Number(r.team_id)] = r.abbr; });
  if (tid !== '' && !(tid in teams)) throw err_('TEAM_NOT_FOUND', '球隊不存在：' + req.team_id);
  const rows = readTable_('scenario_rosters').rows.filter((r) => Number(r.scenario_id) === sid);
  const hit = rows.filter((r) => Number(r.player_id) === pid)[0];
  const from = hit && hit.team_id !== '' ? Number(hit.team_id) : '';
  const count = rows.filter((r) => r.team_id !== '' && Number(r.team_id) === tid && Number(r.player_id) !== pid).length + 1;
  const plan = [hit
    ? { type: 'update', sheet: 'scenario_rosters', row: hit._row, col: 3, values: [[tid]] }
    : { type: 'append', sheet: 'scenario_rosters', rows: [[sid, pid, tid]] }];
  touchMeta_(plan, ['scenario_rosters']);
  commit_(plan, req);
  const warnings = tid !== '' && count > 18 ? [{ code: 'ROSTER_SIZE', message: teams[tid] + ' 變成 ' + count + ' 人（正式 15 + 雙向 3 = 18）' }] : [];
  return { player_id: pid, name: names[pid], from_team_id: from, to_team_id: tid, team_count: tid === '' ? null : count, warnings: warnings };
}

/** 真實紀錄 + 情境修改 -> 情境裡看到的紀錄（新增的紀錄 id = -edit_id，跟真實 id 不會撞） */
function applyEdits_(baseRows, edits, def) {
  const byBase = {}, adds = [];
  edits.forEach((e) => { if (e.op === 'add') adds.push(e); else byBase[Number(e[def.baseCol])] = e; });
  const pick = (e, id) => { const o = {}; def.fields.forEach((f) => { o[f] = e[f]; }); o[def.idCol] = id; return o; };
  const out = [];
  baseRows.forEach((r) => {
    const e = byBase[Number(r[def.idCol])];
    if (!e) out.push(r);
    else if (e.op === 'update') out.push(pick(e, Number(r[def.idCol])));
  });
  adds.forEach((e) => out.push(pick(e, -Number(e.edit_id))));
  return out;
}

function effectiveRows_(table, sid) {
  const def = EDIT_TABLES[table];
  const base = def.base ? readTable_(def.base, true).rows : [];
  const edits = readTable_(def.sheet, true).rows.filter((r) => Number(r.scenario_id) === sid);
  return edits.length ? applyEdits_(base, edits, def) : base;
}

/* ========== 寫入：batchUpdate（原子）或 逐筆 + 補償 ========== */

/**
 * plan 是寫入步驟清單：
 *   { type:'append', sheet, rows:[[...]] }
 *   { type:'update', sheet, row, col, values:[[...]] }   // row、col 從 1 起算
 *   { type:'delete', sheet, rowNums:[...] }              // 同一 plan 內，被刪列的分頁不要再用 update
 * 儲存格值可以是 數字 / 字串 / 布林 / '' / {date:'yyyy-MM-dd'} / {datetime: Date}
 */
function commit_(plan, req) {
  plan = plan.filter((op) => (op.rows ? op.rows.length : op.rowNums ? op.rowNums.length : true));
  const fail = CONFIG.ALLOW_FAILURE_TEST && req && req.simulateFailure === true;
  if (useBatch_()) return commitBatch_(plan, fail);
  return commitSequential_(plan, fail);
}

function useBatch_() {
  return CONFIG.USE_BATCH_UPDATE && typeof Sheets !== 'undefined' && Sheets.Spreadsheets;
}

function commitBatch_(plan, fail) {
  const ss = ss_();
  const ids = {};
  ss.getSheets().forEach((s) => { ids[s.getName()] = s.getSheetId(); });
  const requests = [];
  // 刪除要由下往上，避免列號位移
  plan.filter((op) => op.type === 'delete').forEach((op) => {
    op.rowNums.slice().sort((a, b) => b - a).forEach((r) => requests.push({
      deleteDimension: { range: { sheetId: ids[op.sheet], dimension: 'ROWS', startIndex: r - 1, endIndex: r } },
    }));
  });
  plan.forEach((op) => {
    if (op.type === 'append') {
      requests.push({ appendCells: { sheetId: ids[op.sheet], rows: op.rows.map(rowData_), fields: 'userEnteredValue,userEnteredFormat.numberFormat' } });
    } else if (op.type === 'update') {
      requests.push({ updateCells: { start: { sheetId: ids[op.sheet], rowIndex: op.row - 1, columnIndex: op.col - 1 }, rows: op.values.map(rowData_), fields: 'userEnteredValue' } });
    }
  });
  if (fail) {
    // 故意放一個無效請求（不存在的分頁）-> 整批失敗，前面的請求也都不會套用
    requests.push({ updateCells: { start: { sheetId: 987654321, rowIndex: 0, columnIndex: 0 }, rows: [rowData_(['x'])], fields: 'userEnteredValue' } });
  }
  try {
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
  } catch (e) {
    throw err_('WRITE_FAILED_ATOMIC', 'batchUpdate 失敗，整批 ' + requests.length + ' 個請求都沒有套用：' + e.message);
  }
  return { requests: requests.length };
}

function commitSequential_(plan, fail) {
  const ss = ss_();
  const undo = [];
  try {
    plan.filter((op) => op.type === 'delete').forEach((op) => {
      const sh = ss.getSheetByName(op.sheet);
      const width = sh.getLastColumn();
      op.rowNums.slice().sort((a, b) => b - a).forEach((r) => {
        const old = sh.getRange(r, 1, 1, width).getValues();
        sh.deleteRow(r);
        undo.push(() => { sh.insertRowBefore(r); sh.getRange(r, 1, 1, width).setValues(old); });
      });
    });
    plan.forEach((op, i) => {
      if (fail && i === plan.length - 1) throw new Error('simulateFailure：故意在最後一步失敗');
      const sh = ss.getSheetByName(op.sheet);
      if (op.type === 'append') {
        const start = sh.getLastRow() + 1;
        sh.getRange(start, 1, op.rows.length, op.rows[0].length).setValues(op.rows.map((r) => r.map(plainValue_)));
        undo.push(() => sh.deleteRows(start, op.rows.length));
      } else if (op.type === 'update') {
        const rg = sh.getRange(op.row, op.col, op.values.length, op.values[0].length);
        const old = rg.getValues();
        rg.setValues(op.values.map((r) => r.map(plainValue_)));
        undo.push(() => rg.setValues(old));
      }
    });
    SpreadsheetApp.flush();
    return { requests: plan.length };
  } catch (e) {
    // 補償動作：反向執行已完成步驟的還原
    const failed = [];
    undo.reverse().forEach((u) => { try { u(); } catch (x) { failed.push(String(x)); } });
    SpreadsheetApp.flush();
    const er = err_('WRITE_FAILED_COMPENSATED', '寫入失敗，已用補償動作還原 ' + (undo.length - failed.length) + '/' + undo.length + ' 步：' + e.message);
    er.detail = failed.length ? { compensationErrors: failed } : undefined;
    throw er;
  }
}

function rowData_(row) {
  return { values: row.map(cellData_) };
}

function cellData_(v) {
  if (v === '' || v === null || v === undefined) return {};
  if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
  if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } };
  if (v && v.date) return { userEnteredValue: { numberValue: serial_(v.date) }, userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } };
  if (v && v.datetime) return { userEnteredValue: { numberValue: serialDateTime_(v.datetime) }, userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm:ss' } } };
  return { userEnteredValue: { stringValue: String(v) } };
}

function plainValue_(v) {
  if (v && v.date) { const p = v.date.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  if (v && v.datetime) return v.datetime;
  return v === null || v === undefined ? '' : v;
}

/* ========== metadata（前端用來判斷快取是否過期） ========== */

const META_HEADER = ['table_name', 'season_id', 'start_row', 'end_row', 'row_count', 'last_updated'];

function touchMeta_(plan, tables) {
  ensureSheet_('metadata', META_HEADER);
  const meta = readTable_('metadata');
  const now = nowIso_();
  tables.forEach((t) => {
    const hit = meta.rows.filter((r) => r.table_name === t && (r.season_id === '*' || r.season_id === ''))[0];
    if (hit) plan.push({ type: 'update', sheet: 'metadata', row: hit._row, col: 6, values: [[now]] });
    else plan.push({ type: 'append', sheet: 'metadata', rows: [[t, '*', '', '', '', now]] });
  });
}

/* ========== 共用工具 ========== */

function ss_() {
  return CONFIG.SPREADSHEET_ID ? SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

/** 讀整張表 -> { header, rows:[{欄位:值, _row:列號}] }，跳過第 1 欄空白的列 */
function readTable_(name, optional) {
  const sh = ss_().getSheetByName(name);
  if (!sh) {
    if (optional) return { header: [], rows: [] };
    throw err_('NO_SHEET', '找不到分頁：' + name);
  }
  const v = sh.getDataRange().getValues();
  const header = v[0] || [];
  const rows = [];
  for (let i = 1; i < v.length; i++) {
    if (v[i][0] === '' || v[i][0] === null) continue;
    const o = { _row: i + 1 };
    header.forEach((h, j) => { o[h] = v[i][j]; });
    rows.push(o);
  }
  return { header: header, rows: rows };
}

function ensureSheet_(name, header) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]);
  }
  return sh;
}

function nextId_(rows, col) {
  return rows.reduce((m, r) => Math.max(m, Number(r[col]) || 0), 0) + 1;
}

function seasonOf_(base) {
  const rows = readTable_('seasons').rows;
  const hit = rows.filter((r) => ymd_(r.start_date) && ymd_(r.start_date) <= base && (!ymd_(r.end_date) || ymd_(r.end_date) >= base))[0];
  if (hit) return hit.season_id;
  // seasons 的日期還沒填 -> 用 base_date 推（10 月以後算新球季）
  const y = Number(base.slice(0, 4)), m = Number(base.slice(5, 7));
  const start = m >= 9 ? y : y - 1;
  return start + '-' + String((start + 1) % 100).padStart(2, '0');
}

function ymd_(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}

function serial_(ymd) {
  const p = ymd.split('-').map(Number);
  return (Date.UTC(p[0], p[1] - 1, p[2]) - Date.UTC(1899, 11, 30)) / 86400000;
}

function serialDateTime_(d) {
  const s = Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  const t = s.slice(11).split(':').map(Number);
  return serial_(s.slice(0, 10)) + (t[0] * 3600 + t[1] * 60 + t[2]) / 86400;
}

function today_() { return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd'); }
function nowIso_() { return new Date().toISOString(); }
function num_(v) { return v === '' || v === null || v === undefined ? '' : Number(v); }
function isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function money_(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
function countBy_(rows, k) { const o = {}; rows.forEach((r) => { o[r[k]] = (o[r[k]] || 0) + 1; }); return o; }
function err_(code, message) { const e = new Error(message); e.code = code; return e; }
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

/* ========== 在編輯器手動執行 ========== */

/** 第一次部署前執行：建 metadata、_api_test 分頁 */
function setup() {
  ensureSheet_('metadata', META_HEADER);
  ensureSheet_('_api_test', ['id', 'created_at', 'message', 'client']);
  Object.keys(EDIT_TABLES).forEach((k) => ensureSheet_(EDIT_TABLES[k].sheet, EDIT_TABLES[k].header));
  Logger.log('setup 完成；寫入模式：' + (useBatch_() ? 'batchUpdate（原子）' : '逐筆 + 補償（建議到「服務」加入 Google Sheets API）'));
}

/** 交易規則單元測試：雙方、三方交易與稅線規則，不讀寫試算表 */
function runSelfTest() {
  const results = selfTestCases_().map((c) => {
    const r = checkTrade_(c.ctx, c.req);
    const codes = r.errors.map((e) => e.code);
    const ok = c.expect === 'PASS' ? r.passed : codes.indexOf(c.expect) >= 0;
    return (ok ? 'OK   ' : 'FAIL ') + c.name + ' -> ' + (r.passed ? '通過' : codes.join(',')) + (r.warnings.length ? '（提示：' + r.warnings.map((w) => w.code).join(',') + '）' : '');
  });
  selfTestEditCases_().forEach((c) => {
    const r = checkEdit_(c.ctx, c.req);
    const codes = r.errors.map((e) => e.code);
    let ok = c.expect === 'PASS' ? r.passed : codes.indexOf(c.expect) >= 0;
    if (ok && c.check) ok = c.check(r);
    results.push((ok ? 'OK   ' : 'FAIL ') + '[修改] ' + c.name + ' -> ' + (r.passed ? '通過（' + r.mode + ' ' + r.op + '）' : codes.join(',')));
  });
  Logger.log(results.join('\n'));
  return results;
}

/** 情境修改的規則測試（checkEdit_），不讀寫試算表 */
function selfTestEditCases_() {
  const inj = () => ({
    table: 'injuries', scenario_id: 1, season_id: '2025-26', players: { 1: 'A', 2: 'B' }, games: {},
    base: {
      10: { injury_id: 10, player_id: 1, reported_date: '2026-01-10', body_part: 'Ankle', status: 'out', expected_return: '', resolved_date: '2026-01-20' },
      11: { injury_id: 11, player_id: 2, reported_date: '2026-01-12', body_part: 'Knee', status: 'out', expected_return: '', resolved_date: '' },
    },
    edits: [
      { edit_id: 1, scenario_id: 1, op: 'add', base_injury_id: '', player_id: 1, reported_date: '2026-02-01', body_part: 'Hand', status: 'questionable', expected_return: '', resolved_date: '' },
      { edit_id: 2, scenario_id: 1, op: 'update', base_injury_id: 11, player_id: 2, reported_date: '2026-01-12', body_part: 'Knee', status: 'doubtful', expected_return: '', resolved_date: '' },
    ],
    allEdits: [],
  });
  const dis = () => ({
    table: 'discipline', scenario_id: 1, season_id: '2025-26', players: { 1: 'A' },
    games: { 500: { game_date: '2026-01-05', season_id: '2025-26', game_type: 'Regular' }, 400: { game_date: '2025-01-05', season_id: '2024-25', game_type: 'Regular' } },
    base: { 7: { event_id: 7, player_id: 1, game_id: 500, season_id: '2025-26', game_type: 'Regular', event_type: 'technical', points: 0, rescinded: false, event_date: '2026-01-05' } },
    edits: [], allEdits: [],
  });
  const f = (o) => o;
  return [
    { name: '新增傷病', expect: 'PASS', ctx: inj(), req: { op: 'add', fields: f({ player_id: 2, reported_date: '2026-03-01', body_part: 'Back', status: 'out' }) },
      check: (r) => r.mode === 'append' && r.op === 'add' && r.base_id === null },
    { name: '回歸日早於回報日', expect: 'BAD_DATE_ORDER', ctx: inj(), req: { op: 'add', fields: f({ player_id: 2, reported_date: '2026-03-01', body_part: 'Back', status: 'out', resolved_date: '2026-02-01' }) } },
    { name: '球員不存在', expect: 'PLAYER_NOT_FOUND', ctx: inj(), req: { op: 'add', fields: f({ player_id: 99, reported_date: '2026-03-01', body_part: 'Back', status: 'out' }) } },
    { name: '狀態不合法', expect: 'BAD_STATUS', ctx: inj(), req: { op: 'add', fields: f({ player_id: 1, reported_date: '2026-03-01', body_part: 'Back', status: 'healthy' }) } },
    { name: '改真實紀錄（第一次）-> 新增覆蓋列', expect: 'PASS', ctx: inj(), req: { op: 'update', base_id: 10, fields: { status: 'questionable' } },
      check: (r) => r.mode === 'append' && r.op === 'update' && r.record.body_part === 'Ankle' && r.record.status === 'questionable' },
    { name: '再改同一筆 -> 覆寫原本那列，保留上次改的狀態', expect: 'PASS', ctx: inj(), req: { op: 'update', base_id: 11, fields: { body_part: 'Left Knee' } },
      check: (r) => r.mode === 'replace' && r.record.status === 'doubtful' && r.record.body_part === 'Left Knee' },
    { name: '刪除情境新增的紀錄 -> 整列移除', expect: 'PASS', ctx: inj(), req: { op: 'delete', edit_id: 1 }, check: (r) => r.mode === 'remove' },
    { name: '修改情境新增的紀錄 -> 還是 add', expect: 'PASS', ctx: inj(), req: { op: 'update', edit_id: 1, fields: { status: 'out' } },
      check: (r) => r.mode === 'replace' && r.op === 'add' && r.record.body_part === 'Hand' },
    { name: '真實紀錄不存在', expect: 'BASE_NOT_FOUND', ctx: inj(), req: { op: 'update', base_id: 999, fields: { status: 'out' } } },
    { name: '刪除真實紀錄', expect: 'PASS', ctx: inj(), req: { op: 'delete', base_id: 10 }, check: (r) => r.mode === 'append' && r.op === 'delete' },
    { name: '新增惡意犯規二級 -> 2 點、日期跟著比賽', expect: 'PASS', ctx: dis(), req: { op: 'add', fields: { player_id: 1, game_id: 500, event_type: 'flagrant2', event_date: '1999-01-01' } },
      check: (r) => r.record.points === 2 && r.record.event_date === '2026-01-05' && r.record.game_type === 'Regular' && r.record.rescinded === false },
    { name: '比賽不在情境的球季', expect: 'GAME_OTHER_SEASON', ctx: dis(), req: { op: 'add', fields: { player_id: 1, game_id: 400, event_type: 'technical' } } },
    { name: '犯規類型不合法', expect: 'BAD_EVENT_TYPE', ctx: dis(), req: { op: 'add', fields: { player_id: 1, game_id: 500, event_type: 'personal' } } },
    { name: '撤銷一次技術犯規（rescinded）', expect: 'PASS', ctx: dis(), req: { op: 'update', base_id: 7, fields: { rescinded: true } },
      check: (r) => r.record.rescinded === true && r.record.event_type === 'technical' },
  ].concat(selfTestPlayerCases_());
}

/** F5 球員修改沙盒：基本資料、合約、能力數據 */
function selfTestPlayerCases_() {
  const ply = () => ({
    table: 'players', scenario_id: 1, season_id: '2025-26', players: { 1: 'A B' }, games: {}, teams: {},
    base: { 1: { player_id: 1, first_name: 'A', last_name: 'B', position: 'G', height_cm: 190, weight_kg: 90, birth_date: '1998-01-01', draft_year: 2019, country: 'USA' } },
    edits: [{ edit_id: 3, scenario_id: 1, op: 'add', base_player_id: '', first_name: 'New', last_name: 'Guy', position: 'C', height_cm: 213, weight_kg: 110, birth_date: '', draft_year: '', country: '' }],
    allEdits: [], contracts: [],
  });
  const con = () => ({
    table: 'contracts', scenario_id: 1, season_id: '2025-26', players: { 1: 'A B', 2: 'C D', '-3': 'New Guy' }, games: {}, teams: { 10: 'LAL', 20: 'BOS' },
    base: { 50: { contract_id: 50, player_id: 1, team_id: 10, season_id: '2025-26', salary: 30000000 } },
    edits: [], allEdits: [], contracts: [{ contract_id: 50, player_id: 1, team_id: 10, season_id: '2025-26', salary: 30000000 }],
  });
  const rat = () => {
    const base = {};
    [1, 2].forEach((p) => { base[p] = { player_id: p, season_id: '2025-26' }; });
    return { table: 'ratings', scenario_id: 1, season_id: '2025-26', players: { 1: 'A B', 2: 'C D' }, games: {}, teams: {}, base: base,
      edits: [{ edit_id: 1, scenario_id: 1, op: 'update', base_player_id: 2, player_id: 2, season_id: '2025-26', pts: 30, reb: '' }], allEdits: [], contracts: [] };
  };
  return [
    { name: '改真實球員身高、位置（小寫自動轉大寫）', expect: 'PASS', ctx: ply(), req: { op: 'update', base_id: 1, fields: { height_cm: 201, position: 'f' } },
      check: (r) => r.record.height_cm === 201 && r.record.position === 'F' && r.record.first_name === 'A' && r.mode === 'append' },
    { name: '真實球員不能刪除', expect: 'CANNOT_DELETE_REAL', ctx: ply(), req: { op: 'delete', base_id: 1 } },
    { name: '新增球員（自創）', expect: 'PASS', ctx: ply(), req: { op: 'add', fields: { first_name: 'Rookie', last_name: 'Lin', position: 'G', height_cm: 191 } },
      check: (r) => r.op === 'add' && r.mode === 'append' },
    { name: '新增球員沒名字', expect: 'BAD_NAME', ctx: ply(), req: { op: 'add', fields: { position: 'G' } } },
    { name: '身高超出範圍', expect: 'BAD_HEIGHT_CM', ctx: ply(), req: { op: 'update', base_id: 1, fields: { height_cm: 300 } } },
    { name: '位置不合法', expect: 'BAD_POSITION', ctx: ply(), req: { op: 'update', base_id: 1, fields: { position: 'PG' } } },
    { name: '刪除自創球員 -> 整列移除', expect: 'PASS', ctx: ply(), req: { op: 'delete', edit_id: 3 }, check: (r) => r.mode === 'remove' },
    { name: '改真實合約薪資', expect: 'PASS', ctx: con(), req: { op: 'update', base_id: 50, fields: { salary: 45000000 } },
      check: (r) => r.record.salary === 45000000 && r.record.team_id === 10 },
    { name: '同一季重複合約', expect: 'DUPLICATE_CONTRACT', ctx: con(), req: { op: 'add', fields: { player_id: 1, team_id: 20, salary: 1000000 } } },
    { name: '自創球員簽約（球季跟著情境）', expect: 'PASS', ctx: con(), req: { op: 'add', fields: { player_id: -3, team_id: 20, salary: 2000000, season_id: '1999-00' } },
      check: (r) => r.record.season_id === '2025-26' && r.record.player_id === -3 },
    { name: '薪資超過上限', expect: 'BAD_SALARY', ctx: con(), req: { op: 'add', fields: { player_id: 2, team_id: 20, salary: 99000000 } } },
    { name: '薪資不是整數', expect: 'BAD_SALARY', ctx: con(), req: { op: 'add', fields: { player_id: 2, team_id: 20, salary: 'abc' } } },
    { name: '合約球隊不存在', expect: 'TEAM_NOT_FOUND', ctx: con(), req: { op: 'add', fields: { player_id: 2, team_id: 99, salary: 1000000 } } },
    { name: '能力數據：第一次改得分、BPM', expect: 'PASS', ctx: rat(), req: { op: 'update', base_id: 1, fields: { pts: 35.5, bpm: 12 } },
      check: (r) => r.mode === 'append' && r.record.pts === 35.5 && r.record.reb === '' && r.record.player_id === 1 },
    { name: '能力數據：再改同一人 -> 保留上次的得分', expect: 'PASS', ctx: rat(), req: { op: 'update', base_id: 2, fields: { ast: 10 } },
      check: (r) => r.mode === 'replace' && r.record.pts === 30 && r.record.ast === 10 },
    { name: '能力數據超出範圍', expect: 'BAD_RATING', ctx: rat(), req: { op: 'update', base_id: 1, fields: { pts: 80 } } },
    { name: '能力數據全部留空', expect: 'EMPTY_RATING', ctx: rat(), req: { op: 'update', base_id: 1, fields: { pts: '' } } },
    { name: '能力數據不能用 add', expect: 'BAD_REQUEST', ctx: rat(), req: { op: 'add', fields: { player_id: 1, pts: 20 } } },
  ];
}

function selfTestCases_() {
  const A = 1610612747, B = 1610612738, C = 1610612743; // LAL、BOS、DEN
  // A、B 每隊 14 人：1 人高薪 + 13 x 10M -> 約 170M（超過上限、低於稅線）；C 14 x 15M = 210M（第二層稅線以上）
  const base = () => {
    const roster = {}, salary = {}, names = {};
    for (let i = 0; i < 14; i++) { roster[100 + i] = A; salary[100 + i] = 10e6; names[100 + i] = 'A' + i; }
    for (let i = 0; i < 14; i++) { roster[200 + i] = B; salary[200 + i] = 10e6; names[200 + i] = 'B' + i; }
    for (let i = 0; i < 14; i++) { roster[300 + i] = C; salary[300 + i] = 15e6; names[300 + i] = 'C' + i; }
    salary[100] = 40e6; salary[200] = 35e6;
    return {
      scenario_id: 1, season_id: '2025-26', base_date: '2026-02-10',
      teams: { [A]: 'LAL', [B]: 'BOS', [C]: 'DEN' }, roster: roster, rosterRow: {}, salary: salary, names: names,
      pickOwner: { 202601: A, 202602: B, 202603: C, 202530: B }, rules: { ROSTER_MIN: 13, ROSTER_MAX: 15, SALARY_MATCH_PCT: 125, TECH_SUSPENSION: 16, FLAGRANT_SUSPENSION: 6,
        SALARY_CAP: 154647000, TAX_LINE: 187895000, FIRST_APRON: 195945000, SECOND_APRON: 207824000, TRADE_MAX_TEAMS: 5 },
      injuries: { 200: { status: 'out', body_part: 'Ankle', expected_return: '2026-03-01' } },
      discipline: { 200: { tech: 15, flagrant: 0 } }, suspensions: {},
    };
  };
  const p = (pid, from, to) => ({ player_id: pid, from_team_id: from, to_team_id: to });
  return [
    { name: '合法：40M 換 35M + 選秀權', expect: 'PASS', ctx: base(),
      req: { assets: [p(100, A, B), p(200, B, A), { pick_id: 202602, from_team_id: B, to_team_id: A }] } },
    { name: '違規：薪資不配對（10M 換 35M）', expect: 'SALARY_MATCH', ctx: base(),
      req: { assets: [p(101, A, B), p(200, B, A)] } },
    { name: '違規：陣容低於 13 人（2 換 0）', expect: 'ROSTER_SIZE', ctx: base(),
      req: { assets: [p(101, A, B), p(102, A, B)] } },
    { name: '違規：球員不在換出球隊', expect: 'PLAYER_NOT_ON_TEAM', ctx: base(),
      req: { assets: [p(201, A, B), p(101, B, A)] } },
    { name: '違規：選秀權已不屬於該隊（重複交易）', expect: 'PICK_NOT_OWNED', ctx: base(),
      req: { assets: [p(101, A, B), p(201, B, A), { pick_id: 202602, from_team_id: A, to_team_id: B }] } },
    { name: '合法：三方交易 LAL->BOS->DEN->LAL 各 1 人', expect: 'PASS', ctx: (() => { const c = base(); c.salary[301] = 12e6; return c; })(),
      req: { assets: [p(101, A, B), p(201, B, C), p(301, C, A)] } },
    { name: '違規：第二層稅線不能合併薪資（DEN 2 x 15M 換 30M）', expect: 'SECOND_APRON_AGGREGATE', ctx: (() => { const c = base(); c.salary[102] = 30e6; c.salary[202] = 12e6; return c; })(),
      req: { assets: [p(102, A, C), p(301, C, A), p(302, C, B), p(202, B, A)] } },
    { name: '違規：第一層稅線以上只能 100%（DEN 15M 換 18M）', expect: 'SALARY_MATCH', ctx: (() => { const c = base(); c.salary[103] = 18e6; return c; })(),
      req: { assets: [p(103, A, C), p(303, C, A)] } },
    { name: '違規：6 隊交易超過上限', expect: 'TEAM_COUNT', ctx: (() => { const c = base(); [4, 5, 6].forEach((k) => { c.teams[k] = 'T' + k; }); return c; })(),
      req: { assets: [p(101, A, B), p(201, B, C), p(301, C, 4), { pick_id: 202601, from_team_id: A, to_team_id: 5 }, { pick_id: 202602, from_team_id: B, to_team_id: 6 }] } },
    { name: '違規：2025 年選秀權在 2025-26 已經選完', expect: 'PICK_USED', ctx: base(),
      req: { assets: [p(101, A, B), p(201, B, A), { pick_id: 202530, from_team_id: B, to_team_id: A }] } },
    { name: '合法：2023-24 過渡年，第一層稅線以上可換回 110%、第二層不禁合併（DEN 2 x 15M 換 30M + 3M）', expect: 'PASS',
      ctx: (() => { const c = base(); c.season_id = '2023-24'; c.salary[102] = 33e6; c.rules.APRON_MATCH_PCT = 110; c.rules.SECOND_APRON_AGGREGATE = 0; return c; })(),
      req: { assets: [p(102, A, C), p(301, C, A), p(302, C, A)] } },
  ];
}
