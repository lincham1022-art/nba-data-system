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
 *   getMeta         讀  - metadata 分頁內容（前端判斷快取是否過期）
 *   testWrite       寫  - 在 _api_test 新增一列（第 1 週打通寫入用）
 *   createScenario  寫  - 建情境，從 roster_stints 複製 base_date 當天的真實陣容到 scenario_rosters
 *   resetScenario   寫  - 一鍵重置：刪掉情境內的模擬交易，陣容重新從真實資料複製
 *   validateTrade   讀  - 只檢查不寫入（前端預檢、報告展示用）
 *   submitTrade     寫  - 檢查 -> 通過就寫入 4 張分頁；不通過寫 rejected 與原因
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
  ping: () => ({ message: 'pong', time: nowIso_(), mode: useBatch_() ? 'batchUpdate' : 'sequential+compensation' }),
  getMeta: () => ({ metadata: readTable_('metadata', true).rows }),
  testWrite: testWrite_,
  createScenario: createScenario_,
  resetScenario: resetScenario_,
  validateTrade: (req) => tradeCheck_(req).result,
  submitTrade: submitTrade_,
};
const WRITE_ACTIONS = ['testWrite', 'createScenario', 'resetScenario', 'submitTrade'];

function handle_(req) {
  const started = Date.now();
  const fn = ACTIONS[req && req.action];
  if (!fn) return json_({ ok: false, error: 'UNKNOWN_ACTION', message: '可用 action：' + Object.keys(ACTIONS).join(', ') });
  const needLock = WRITE_ACTIONS.indexOf(req.action) >= 0;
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
  const plan = [
    { type: 'delete', sheet: 'scenario_rosters', rowNums: readTable_('scenario_rosters').rows.filter((r) => Number(r.scenario_id) === sid).map((r) => r._row) },
    { type: 'delete', sheet: 'trade_log', rowNums: readTable_('trade_log').rows.filter(inTrades).map((r) => r._row) },
    { type: 'delete', sheet: 'trade_assets', rowNums: readTable_('trade_assets').rows.filter(inTrades).map((r) => r._row) },
    { type: 'delete', sheet: 'trades', rowNums: trades.map((r) => r._row) },
    { type: 'append', sheet: 'scenario_rosters', rows: roster.map((r) => [sid, r.player_id, r.team_id]) },
  ];
  touchMeta_(plan, ['scenario_rosters', 'trades', 'trade_assets', 'trade_log']);
  commit_(plan, req);
  return { scenario_id: sid, removed_trades: tradeIds.length, players: roster.length };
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
  readTable_('players').rows.forEach((r) => { ctx.names[Number(r.player_id)] = (r.first_name + ' ' + r.last_name).trim(); });
  readTable_('scenario_rosters').rows.filter((r) => Number(r.scenario_id) === sid).forEach((r) => {
    ctx.roster[Number(r.player_id)] = Number(r.team_id);
    ctx.rosterRow[Number(r.player_id)] = r._row;
  });
  readTable_('contracts').rows.filter((r) => r.season_id === season).forEach((r) => {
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
  readTable_('injuries').rows.filter((r) => !ymd_(r.resolved_date) && ymd_(r.reported_date) <= base).forEach((r) => {
    ctx.injuries[Number(r.player_id)] = { status: r.status, body_part: r.body_part, expected_return: ymd_(r.expected_return) };
  });
  readTable_('discipline_events').rows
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

  // 1 只做雙邊交易
  const teamSet = {};
  assets.forEach((a) => { teamSet[num_(a.from_team_id)] = 1; teamSet[num_(a.to_team_id)] = 1; });
  const teams = Object.keys(teamSet).map(Number);
  if (assets.length && teams.length !== 2) E('NOT_TWO_TEAMS', '只支援 2 隊交易（目前涉及 ' + teams.length + ' 隊）');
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
      else if (ctx.pickOwner[pk] !== from) E('PICK_NOT_OWNED', '選秀權 ' + pk + ' 目前屬於 ' + abbr(ctx.pickOwner[pk]) + '，' + abbr(from) + ' 不能交易（不可重複交易）');
    }
  });

  // 3 交易前後陣容與薪資（球員薪資用當季 contracts；選秀權薪資 = 0）
  const sal = (pid) => ctx.salary[pid] || 0;
  const noContract = {};
  const side = {};
  teams.forEach((t) => {
    const before = Object.keys(ctx.roster).map(Number).filter((p) => ctx.roster[p] === t);
    side[t] = { team_id: t, abbr: abbr(t), before: before, out: [], in: [], outSalary: 0, inSalary: 0 };
  });
  assets.forEach((a) => {
    const pid = num_(a.player_id);
    if (pid === '' || !side[num_(a.from_team_id)] || !side[num_(a.to_team_id)]) return;
    side[num_(a.from_team_id)].out.push(pid); side[num_(a.from_team_id)].outSalary += sal(pid);
    side[num_(a.to_team_id)].in.push(pid); side[num_(a.to_team_id)].inSalary += sal(pid);
    if (!(pid in ctx.salary)) noContract[pid] = 1;
  });
  Object.keys(noContract).forEach((pid) => warnings.push({ code: 'NO_CONTRACT', message: name(Number(pid)) + ' 沒有 ' + ctx.season_id + ' 合約資料，薪資以 0 計算' }));

  const teamsOut = teams.map((t) => {
    const s = side[t];
    const after = s.before.filter((p) => s.out.indexOf(p) < 0).concat(s.in);
    const payroll = (list) => list.reduce((x, p) => x + sal(p), 0);
    const row = {
      team_id: t, abbr: s.abbr,
      count_before: s.before.length, count_after: after.length,
      payroll_before: payroll(s.before), payroll_after: payroll(after),
      out_salary: s.outSalary, in_salary: s.inSalary,
      players_in: s.in.map((p) => ({ player_id: p, name: name(p), salary: sal(p) })),
      players_out: s.out.map((p) => ({ player_id: p, name: name(p), salary: sal(p) })),
    };
    // 4 陣容人數上下限
    if ('ROSTER_MIN' in ctx.rules && after.length < ctx.rules.ROSTER_MIN) E('ROSTER_SIZE', s.abbr + ' 交易後剩 ' + after.length + ' 人，低於下限 ' + ctx.rules.ROSTER_MIN);
    if ('ROSTER_MAX' in ctx.rules && after.length > ctx.rules.ROSTER_MAX) E('ROSTER_SIZE', s.abbr + ' 交易後有 ' + after.length + ' 人，超過上限 ' + ctx.rules.ROSTER_MAX);
    // 5 薪資配對：換入 <= 換出 x 比例
    if ('SALARY_MATCH_PCT' in ctx.rules && s.inSalary > 0) {
      const cap = s.outSalary * ctx.rules.SALARY_MATCH_PCT / 100;
      if (s.inSalary > cap) E('SALARY_MATCH', s.abbr + ' 換入薪資 ' + money_(s.inSalary) + ' 超過換出 ' + money_(s.outSalary) + ' x ' + ctx.rules.SALARY_MATCH_PCT + '% = ' + money_(cap));
    }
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
  Logger.log('setup 完成；寫入模式：' + (useBatch_() ? 'batchUpdate（原子）' : '逐筆 + 補償（建議到「服務」加入 Google Sheets API）'));
}

/** 交易規則單元測試：1 筆合法 + 4 種違規，不讀寫試算表 */
function runSelfTest() {
  const results = selfTestCases_().map((c) => {
    const r = checkTrade_(c.ctx, c.req);
    const codes = r.errors.map((e) => e.code);
    const ok = c.expect === 'PASS' ? r.passed : codes.indexOf(c.expect) >= 0;
    return (ok ? 'OK   ' : 'FAIL ') + c.name + ' -> ' + (r.passed ? '通過' : codes.join(',')) + (r.warnings.length ? '（提示：' + r.warnings.map((w) => w.code).join(',') + '）' : '');
  });
  Logger.log(results.join('\n'));
  return results;
}

function selfTestCases_() {
  const A = 1610612747, B = 1610612738; // LAL、BOS
  const base = () => {
    const roster = {}, salary = {}, names = {};
    for (let i = 0; i < 14; i++) { roster[100 + i] = A; salary[100 + i] = 10e6; names[100 + i] = 'A' + i; }
    for (let i = 0; i < 14; i++) { roster[200 + i] = B; salary[200 + i] = 10e6; names[200 + i] = 'B' + i; }
    salary[100] = 40e6; salary[200] = 35e6;
    return {
      scenario_id: 1, season_id: '2025-26', base_date: '2026-02-10',
      teams: { [A]: 'LAL', [B]: 'BOS' }, roster: roster, rosterRow: {}, salary: salary, names: names,
      pickOwner: { 1: A, 2: B }, rules: { ROSTER_MIN: 13, ROSTER_MAX: 15, SALARY_MATCH_PCT: 125, TECH_SUSPENSION: 16, FLAGRANT_SUSPENSION: 6 },
      injuries: { 200: { status: 'out', body_part: 'Ankle', expected_return: '2026-03-01' } },
      discipline: { 200: { tech: 15, flagrant: 0 } }, suspensions: {},
    };
  };
  const p = (pid, from, to) => ({ player_id: pid, from_team_id: from, to_team_id: to });
  return [
    { name: '合法：40M 換 35M + 選秀權', expect: 'PASS', ctx: base(),
      req: { assets: [p(100, A, B), p(200, B, A), { pick_id: 2, from_team_id: B, to_team_id: A }] } },
    { name: '違規：薪資不配對（10M 換 35M）', expect: 'SALARY_MATCH', ctx: base(),
      req: { assets: [p(101, A, B), p(200, B, A)] } },
    { name: '違規：陣容低於 13 人（2 換 0）', expect: 'ROSTER_SIZE', ctx: base(),
      req: { assets: [p(101, A, B), p(102, A, B)] } },
    { name: '違規：球員不在換出球隊', expect: 'PLAYER_NOT_ON_TEAM', ctx: base(),
      req: { assets: [p(201, A, B), p(101, B, A)] } },
    { name: '違規：選秀權已不屬於該隊（重複交易）', expect: 'PICK_NOT_OWNED', ctx: base(),
      req: { assets: [p(101, A, B), p(201, B, A), { pick_id: 2, from_team_id: A, to_team_id: B }] } },
  ];
}
