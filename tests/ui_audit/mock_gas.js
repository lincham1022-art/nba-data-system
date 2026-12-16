/*
 * 假 Apps Script：真的 gas/Code.gs 跑在 tests/harness.js 的假 SpreadsheetApp 上，
 * 資料用 tests/datastore.test.js 的 makeSheets()（原封不動抽出來），再補交易頁需要的表。
 * 另外補上 harness 沒有的 Sheets.Spreadsheets.Values.batchGet，讓網頁的「代讀」也走這裡。
 * 不連網路、不碰真的試算表。用法：const gas = require('./mock_gas')({ variant: 'normal' | 'broken' }); gas.post(bodyText)
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');

function extractMakeSheets() {
  const src = fs.readFileSync(path.join(ROOT, 'tests', 'datastore.test.js'), 'utf8');
  const start = src.indexOf('const LAL = 1610612747');
  const end = src.indexOf('/** 假 fetch');
  return new Function(src.slice(start, end) + '\nreturn makeSheets;')();
}

module.exports = function makeGas({ variant = 'normal' } = {}) {
  // harness 讀 process.argv[2]（Code.gs）、[3]（headers.json），而且是 module 單例 -> 每次清掉 require 快取
  const saved = process.argv.slice();
  process.argv[2] = path.join(ROOT, 'gas', 'Code.gs');
  process.argv[3] = path.join(ROOT, 'tests', 'headers.json');
  const hp = require.resolve(path.join(ROOT, 'tests', 'harness.js'));
  delete require.cache[hp];
  const origLog = console.log; console.log = () => {}; // Code.gs 載入時的 log 不要洗版
  const { api, ss, ctx } = require(hp);
  console.log = origLog;
  process.argv = saved;

  const data = extractMakeSheets()();
  const LAL = 1610612747, BOS = 1610612738, GSW = 1610612744;
  // teams 改成 Code.gs / headers.json 的欄名（makeSheets 的是 team_name/abbreviation，前端 normTeam 兩種都認，但 Code.gs 用 r.abbr）
  data.teams = [['team_id', 'name', 'abbr', 'city', 'conference', 'division'],
    [LAL, 'Lakers', 'LAL', 'Los Angeles', 'West', 'Pacific'], [BOS, 'Celtics', 'BOS', 'Boston', 'East', 'Atlantic'],
    [GSW, 'Warriors', 'GSW', 'Golden State', 'West', 'Pacific']];
  data.seasons = [['season_id', 'start_date', 'end_date', 'salary_cap'], ['2024-25', '2024-10-22', '2025-04-13', 140588000],
    ['2025-26', '2025-10-21', '2026-04-12', 154647000], ['2026-27', '2026-10-20', '2027-04-11', 165000000]];
  data.league_rules = [['season_id', 'rule_code', 'phase', 'threshold', 'description']];
  [['ROSTER_MIN', 1], ['ROSTER_MAX', 15], ['SALARY_MATCH_PCT', 125], ['TECH_SUSPENSION', 16], ['FLAGRANT_SUSPENSION', 6], ['AWARD_MIN_GAMES', 1]]
    .forEach(([k, v]) => data.league_rules.push(['2025-26', k, 'Regular', v, '']));
  data.draft_picks = [['pick_id', 'year', 'round', 'original_team_id', 'current_team_id', 'note'],
    [202601, 2026, 1, LAL, LAL, ''], [202602, 2026, 1, BOS, BOS, ''], [202603, 2026, 2, GSW, GSW, '']];
  data.scenarios = [['scenario_id', 'name', 'base_date', 'created_at'], [5, '測試情境 <b>粗體</b>', '2025-10-25', '2026-11-01 10:00:00'],
    [6, '別的情境', '2025-10-25', '2026-11-01 10:00:00']];
  data.scenario_rosters = [['scenario_id', 'player_id', 'team_id']];
  [[2544, LAL], [1, LAL], [1628369, BOS], [201939, GSW]].forEach(([p, t]) => { data.scenario_rosters.push([5, p, t]); data.scenario_rosters.push([6, p, t]); });
  data.advanced_metrics = [['metric_id', 'code', 'name', 'source', 'higher_is_better', 'description'],
    [1, 'PER', 'Player Efficiency Rating', 'bbref', true, ''], [5, 'BPM', 'Box Plus/Minus', 'bbref', true, '']];
  // roster_stints：補庫里（不然 GSW 沒人在名單上）
  data.roster_stints.push([4, 201939, GSW, '2025-10-21', '', 'OTHER', ''], [5, 1, LAL, '2025-10-21', '', 'OTHER', '']);
  data.contracts.push([2, 1628369, BOS, '2025-26', 34848340], [3, 201939, GSW, '2025-26', 59606817], [4, 1, LAL, '2025-26', 2000000]);

  if (variant === 'broken') {
    // 資料缺欄位：players 少了 last_name、games 少了 away_score、pgs 少了 pts 與 minutes、teams 少了 abbr
    const drop = (t, col) => { const i = data[t][0].indexOf(col); if (i >= 0) data[t] = data[t].map((r) => r.filter((_, j) => j !== i)); };
    drop('players', 'last_name'); drop('games', 'away_score'); drop('player_game_stats', 'pts'); drop('player_game_stats', 'minutes'); drop('teams', 'abbr');
    data.players.push([123456, '', '', '', '', '', '', '']); // 全空白名字的球員
    data.player_game_stats.push([22500003, 424242, '2025-26', 999, true, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]); // 不存在的球員、球隊
  }

  // 寫進假試算表（覆蓋 headers.json 的空表；沒有的表就新增）
  for (const [name, rows] of Object.entries(data)) {
    let sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); }
    sh.data = rows.map((r) => r.slice());
  }
  // metadata 的列範圍要跟著真的表（makeSheets 的 players 有 8 列 = 7 + 標題）
  const meta = ss.getSheetByName('metadata');

  const pad2 = (n) => String(n).padStart(2, '0');
  const cell = (v) => (v instanceof Date ? `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}${v.getHours() || v.getMinutes() ? ` ${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}` : ''}` : v);
  ctx.Sheets.Spreadsheets.Values = {
    batchGet(id, { ranges }) {
      return { valueRanges: ranges.map((r) => {
        const m = r.match(/^'?(.+?)'?(?:!(\d+):(\d+))?$/);
        const name = m[1].replace(/''/g, "'");
        const sh = ss.getSheetByName(name);
        if (!sh) throw new Error('Unable to parse range: ' + r);
        let rows = m[2] ? sh.data.slice(Number(m[2]) - 1, Number(m[3])) : sh.data.slice(0, sh.getLastRow());
        // Sheets API 會砍掉每列尾端空白、整列空白回 []
        rows = rows.map((row) => { const o = row.map(cell); while (o.length && (o[o.length - 1] === '' || o[o.length - 1] == null)) o.pop(); return o; });
        return { range: r, values: rows };
      }) };
    },
  };

  const log = [];
  return {
    ss, api, log, meta,
    post(body) {
      let action = '?'; try { action = JSON.parse(body).action; } catch (e) { /* bad json */ }
      const out = api.doPost({ postData: { contents: body } }).s;
      log.push({ action, ok: (() => { try { return JSON.parse(out).ok; } catch (e) { return false; } })(), body: body.slice(0, 300), out: out.slice(0, 300) });
      return out;
    },
    get(params) { return api.doGet({ parameter: params }).s; },
  };
};
