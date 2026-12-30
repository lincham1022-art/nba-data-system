/*
 * 資料庫綱要（schema）：每張表的用途、欄位、主鍵、外鍵、CHECK 約束
 * 資料字典頁（db.html）、查詢頁用這份定義；integrity() 在瀏覽器裡檢查 PK / FK / CHECK
 * 與試算表「檢核」分頁同一套約束，另外補上試算表公式跑不動的大表（player_game_stats）
 *
 * 欄位 [名稱, 型別, 說明]，型別：int 整數、num 數值、text 文字、date 日期、datetime 時間、bool 是非
 * pk：主鍵欄位（複合主鍵給多個）；fk：[欄位, 參照表, 參照欄位]；checks：[說明, 每列回傳 true = 合法]
 */
(function (root) {
  const NBA = root.NBA || (root.NBA = {});
  const blank = (v) => v === '' || v === null || v === undefined;
  const SELF_MADE = 'self-made'; // 外鍵第 4 欄：負數 id = 情境自創球員
  const opt = (fn) => (r, k) => blank(r[k]) || fn(r[k], r); // 空值不檢查

  const GROUPS = [
    ['core', '基本資料', '球隊、球員、球季：其他表都參照這三張'],
    ['game', '比賽與數據', '每日匯入（NBA 官方 API）'],
    ['money', '合約與規則', '薪資、選秀權、聯盟規則門檻'],
    ['status', '傷病與紀律', '傷病報告、犯規、禁賽'],
    ['award', '教練與獎項', '教練團、獎項投票'],
    ['sandbox', '情境（沙盒）', '模擬交易與情境修改；網頁經 Apps Script 寫入，真實資料不動'],
    ['system', '系統', '快取版本與列範圍'],
  ];
  const SOURCE = { import: '匯入（update.bat）', manual: '手動維護', gas: '網頁寫入（Apps Script）', config: 'league_config.py 產生' };

  const T = {
    teams: { group: 'core', source: 'manual', desc: '30 支球隊（team_id 為 NBA 官方 ID）',
      cols: [['team_id', 'int', '球隊 ID'], ['name', 'text', '隊名'], ['abbr', 'text', '縮寫（唯一）'], ['city', 'text', '城市'],
        ['conference', 'text', '分區 East / West'], ['division', 'text', '組別']],
      pk: ['team_id'], unique: [['abbr']],
      checks: [['分區只能是 East 或 West', (r) => ['East', 'West'].includes(r.conference)]] },
    players: { group: 'core', source: 'import', desc: '球員基本資料（player_id 為 NBA 官方 ID）',
      cols: [['player_id', 'int', '球員 ID'], ['first_name', 'text', '名'], ['last_name', 'text', '姓'], ['position', 'text', '位置'],
        ['height_cm', 'num', '身高（公分）'], ['weight_kg', 'num', '體重（公斤）'], ['birth_date', 'date', '生日'],
        ['draft_year', 'int', '選秀年'], ['country', 'text', '國籍']],
      pk: ['player_id'],
      checks: [['身高 150~240 公分', opt((v) => v >= 150 && v <= 240), 'height_cm'], ['體重 60~180 公斤', opt((v) => v >= 60 && v <= 180), 'weight_kg']] },
    seasons: { group: 'core', source: 'config', desc: '球季：起訖日與薪資上限',
      cols: [['season_id', 'text', '球季，例 2025-26'], ['start_date', 'date', '開季日'], ['end_date', 'date', '季末'], ['salary_cap', 'num', '薪資上限']],
      pk: ['season_id'], checks: [['季末晚於開季（進行中的球季可空白）', opt((v, r) => v > r.start_date), 'end_date']] },

    games: { group: 'game', source: 'import', desc: '每場比賽與各節比分', season: true,
      cols: [['game_id', 'int', '比賽 ID'], ['season_id', 'text', '球季'], ['game_date', 'date', '日期'], ['home_team_id', 'int', '主隊'],
        ['away_team_id', 'int', '客隊'], ['home_score', 'int', '主隊得分'], ['away_score', 'int', '客隊得分'],
        ...['q1', 'q2', 'q3', 'q4', 'ot'].flatMap((q) => [[`home_${q}`, 'int', `主隊${q === 'ot' ? '延長賽' : '第 ' + q[1] + ' 節'}`]]),
        ...['q1', 'q2', 'q3', 'q4', 'ot'].flatMap((q) => [[`away_${q}`, 'int', `客隊${q === 'ot' ? '延長賽' : '第 ' + q[1] + ' 節'}`]]),
        ['game_type', 'text', 'Regular / Playoffs']],
      pk: ['game_id'], fk: [['season_id', 'seasons', 'season_id'], ['home_team_id', 'teams', 'team_id'], ['away_team_id', 'teams', 'team_id']],
      checks: [['主隊不等於客隊', (r) => Number(r.home_team_id) !== Number(r.away_team_id)],
        ['賽別只能是 Regular / Playoffs', (r) => ['Regular', 'Playoffs'].includes(r.game_type)],
        ['各節加總 = 總分（主隊）', (r) => blank(r.home_q1) || ['q1', 'q2', 'q3', 'q4', 'ot'].reduce((s, q) => s + Number(r['home_' + q] || 0), 0) === Number(r.home_score)],
        ['各節加總 = 總分（客隊）', (r) => blank(r.away_q1) || ['q1', 'q2', 'q3', 'q4', 'ot'].reduce((s, q) => s + Number(r['away_' + q] || 0), 0) === Number(r.away_score)]] },
    player_game_stats: { group: 'game', source: 'import', desc: '球員單場數據（每季約 2.8 萬列；複合主鍵）', season: true,
      cols: [['game_id', 'int', '比賽'], ['player_id', 'int', '球員'], ['season_id', 'text', '球季（冗餘，方便篩選）'], ['team_id', 'int', '當場所屬球隊'],
        ['starter', 'bool', '先發'], ['minutes', 'num', '上場分鐘'], ['pts', 'int', '得分'], ['oreb', 'int', '進攻籃板'], ['dreb', 'int', '防守籃板'],
        ['reb', 'int', '籃板'], ['ast', 'int', '助攻'], ['stl', 'int', '抄截'], ['blk', 'int', '阻攻'], ['tov', 'int', '失誤'], ['pf', 'int', '犯規'],
        ['fgm', 'int', '投籃命中'], ['fga', 'int', '投籃出手'], ['fg3m', 'int', '三分命中'], ['fg3a', 'int', '三分出手'],
        ['ftm', 'int', '罰球命中'], ['fta', 'int', '罰球出手'], ['plus_minus', 'int', '正負值']],
      pk: ['game_id', 'player_id'], fk: [['game_id', 'games', 'game_id'], ['player_id', 'players', 'player_id'], ['team_id', 'teams', 'team_id']],
      checks: [['fgm ≤ fga', (r) => Number(r.fgm) <= Number(r.fga)], ['fg3m ≤ fg3a', (r) => Number(r.fg3m) <= Number(r.fg3a)],
        ['ftm ≤ fta', (r) => Number(r.ftm) <= Number(r.fta)], ['fg3m ≤ fgm', (r) => Number(r.fg3m) <= Number(r.fgm)],
        ['oreb + dreb = reb', (r) => Number(r.oreb) + Number(r.dreb) === Number(r.reb)],
        ['上場時間 0~70 分鐘', (r) => Number(r.minutes) >= 0 && Number(r.minutes) <= 70]] },
    roster_stints: { group: 'game', source: 'import', desc: '球員在某隊的期間（由出賽紀錄推導；陣容查詢用）',
      cols: [['stint_id', 'int', 'ID'], ['player_id', 'int', '球員'], ['team_id', 'int', '球隊'], ['start_date', 'date', '開始'], ['end_date', 'date', '結束（空白 = 至今）'],
        ['start_reason', 'text', '開始原因'], ['end_reason', 'text', '結束原因']],
      pk: ['stint_id'], fk: [['player_id', 'players', 'player_id'], ['team_id', 'teams', 'team_id']],
      checks: [['結束不早於開始', opt((v, r) => v >= r.start_date), 'end_date']] },
    advanced_metrics: { group: 'game', source: 'manual', desc: '進階指標定義（PER、WS、WS/48、BPM、VORP）',
      cols: [['metric_id', 'int', '指標 ID'], ['code', 'text', '代碼'], ['name', 'text', '名稱'], ['source', 'text', '來源'],
        ['higher_is_better', 'bool', '越高越好'], ['description', 'text', '說明']],
      pk: ['metric_id'] },
    player_advanced_stats: { group: 'game', source: 'import', desc: '球員進階數據（一個指標一列；Basketball-Reference）', season: true,
      cols: [['player_id', 'int', '球員'], ['season_id', 'text', '球季'], ['metric_id', 'int', '指標'], ['as_of_date', 'date', '資料日期'], ['value', 'num', '數值']],
      pk: ['player_id', 'season_id', 'metric_id', 'as_of_date'],
      fk: [['player_id', 'players', 'player_id'], ['season_id', 'seasons', 'season_id'], ['metric_id', 'advanced_metrics', 'metric_id']] },

    contracts: { group: 'money', source: 'import', desc: '球員每季合約薪資', season: true,
      cols: [['contract_id', 'int', '合約 ID'], ['player_id', 'int', '球員'], ['team_id', 'int', '球隊'], ['season_id', 'text', '球季'], ['salary', 'num', '薪資（美元）']],
      pk: ['contract_id'], unique: [['player_id', 'season_id']],
      fk: [['player_id', 'players', 'player_id'], ['team_id', 'teams', 'team_id'], ['season_id', 'seasons', 'season_id']],
      checks: [['薪資大於 0', (r) => Number(r.salary) > 0]] },
    draft_picks: { group: 'money', source: 'import', desc: '選秀權（pick_id = 年份 × 100 + 順位；還沒辦的未來 7 屆選秀是年份 × 100 + 序號，持有者來自 RealGM）',
      cols: [['pick_id', 'int', '選秀權 ID'], ['year', 'int', '選秀年'], ['round', 'int', '輪次'], ['original_team_id', 'int', '原屬球隊'], ['current_team_id', 'int', '目前擁有'], ['note', 'text', '條件與保護（RealGM 原文）']],
      pk: ['pick_id'], fk: [['original_team_id', 'teams', 'team_id'], ['current_team_id', 'teams', 'team_id']],
      checks: [['輪次 1 或 2', (r) => [1, 2].includes(Number(r.round))]] },
    league_rules: { group: 'money', source: 'config', desc: '聯盟規則門檻（薪資線、技術犯規、65 場……）',
      cols: [['season_id', 'text', '球季'], ['rule_code', 'text', '規則代碼'], ['phase', 'text', '賽別'], ['threshold', 'num', '門檻'], ['description', 'text', '說明']],
      pk: ['season_id', 'rule_code', 'phase'], fk: [['season_id', 'seasons', 'season_id']],
      checks: [['門檻必填', (r) => !blank(r.threshold)]] },

    injuries: { group: 'status', source: 'import', desc: '傷病（NBA 官方傷病報告，同部位連續出現算一段）',
      cols: [['injury_id', 'int', '傷病 ID'], ['player_id', 'int', '球員'], ['reported_date', 'date', '回報日'], ['body_part', 'text', '部位'],
        ['status', 'text', 'out / doubtful / questionable / probable'], ['expected_return', 'date', '預計回歸'], ['resolved_date', 'date', '回歸日']],
      pk: ['injury_id'], fk: [['player_id', 'players', 'player_id']],
      checks: [['狀態只能是 out、doubtful、questionable、probable', (r) => ['out', 'doubtful', 'questionable', 'probable'].includes(r.status)],
        ['回歸日晚於回報日', opt((v, r) => v > r.reported_date), 'resolved_date']] },
    discipline_events: { group: 'status', source: 'import', desc: '技術犯規、惡意犯規、驅逐（由逐回合紀錄擷取）', season: true,
      cols: [['event_id', 'int', '事件 ID'], ['player_id', 'int', '球員'], ['game_id', 'int', '比賽'], ['season_id', 'text', '球季'], ['game_type', 'text', '賽別'],
        ['event_type', 'text', 'technical / flagrant1 / flagrant2 / ejection'], ['points', 'int', '惡意犯規點數'], ['rescinded', 'bool', '已被撤銷'], ['event_date', 'date', '日期']],
      pk: ['event_id'], fk: [['player_id', 'players', 'player_id'], ['game_id', 'games', 'game_id'], ['season_id', 'seasons', 'season_id']],
      checks: [['類型合法', (r) => ['technical', 'flagrant1', 'flagrant2', 'ejection'].includes(r.event_type)],
        ['點數跟類型一致（一級 1、二級 2、其他 0）', (r) => Number(r.points) === ({ flagrant1: 1, flagrant2: 2 }[r.event_type] || 0)]] },
    suspensions: { group: 'status', source: 'import', desc: '禁賽（由犯規累積推算；個案禁賽手動補）',
      cols: [['suspension_id', 'int', '禁賽 ID'], ['player_id', 'int', '球員'], ['reason', 'text', '原因'], ['games_total', 'int', '場數'],
        ['games_served', 'int', '已執行'], ['start_date', 'date', '開始（空白 = 待執行）'], ['trigger_event_id', 'int', '觸發的犯規事件（個案禁賽空白）']],
      pk: ['suspension_id'], fk: [['player_id', 'players', 'player_id'], ['trigger_event_id', 'discipline_events', 'event_id']],
      checks: [['已執行 ≤ 場數', (r) => Number(r.games_served) <= Number(r.games_total)]] },

    coaches: { group: 'award', source: 'import', desc: '教練團（官方名單 + bbref 總教練與季中換帥）', season: true,
      cols: [['staff_id', 'int', 'ID'], ['season_id', 'text', '球季'], ['team_id', 'int', '球隊'], ['coach_id', 'int', 'NBA 教練 ID'], ['name', 'text', '姓名'],
        ['role', 'text', '官方職稱'], ['category', 'text', 'head / assistant / support'], ['sort_order', 'int', '排序'],
        ['wins', 'int', '例行賽勝（總教練）'], ['losses', 'int', '例行賽敗'], ['playoff_wins', 'int', '季後賽勝'], ['playoff_losses', 'int', '季後賽敗'],
        ['first_game_date', 'date', '執教第一場'], ['last_game_date', 'date', '最後一場'], ['source', 'text', 'nba / bbref']],
      pk: ['staff_id'], fk: [['season_id', 'seasons', 'season_id'], ['team_id', 'teams', 'team_id']],
      checks: [['分類只能是 head、assistant、support', (r) => ['head', 'assistant', 'support'].includes(r.category)]] },
    award_votes: { group: 'award', source: 'manual', desc: '獎項投票結果（manual_award_votes.csv；Basketball-Reference）',
      cols: [['vote_id', 'int', 'ID'], ['season_id', 'text', '球季'], ['award', 'text', '獎項（MVP）'], ['player_id', 'int', '球員'], ['rank', 'int', '名次'],
        ['first_place', 'int', '第一名票數'], ['points_won', 'num', '得分'], ['points_max', 'num', '滿分'], ['share', 'num', '得票率']],
      pk: ['vote_id'], fk: [['season_id', 'seasons', 'season_id'], ['player_id', 'players', 'player_id']],
      checks: [['得票率 0~1', (r) => Number(r.share) >= 0 && Number(r.share) <= 1], ['得分 ≤ 滿分', (r) => Number(r.points_won) <= Number(r.points_max)]] },

    scenarios: { group: 'sandbox', source: 'gas', desc: '情境：從某天的真實陣容複製出來的沙盒',
      cols: [['scenario_id', 'int', '情境 ID'], ['name', 'text', '名稱'], ['base_date', 'date', '複製陣容的日期'], ['created_at', 'datetime', '建立時間']],
      pk: ['scenario_id'] },
    scenario_rosters: { group: 'sandbox', source: 'gas', desc: '情境裡的陣容（模擬交易、球員修改的換隊都改這張；球隊空白 = 自由球員）',
      cols: [['scenario_id', 'int', '情境'], ['player_id', 'int', '球員（負數 = 情境自創）'], ['team_id', 'int', '球隊（空白 = 自由球員）']],
      pk: ['scenario_id', 'player_id'], fk: [['scenario_id', 'scenarios', 'scenario_id'], ['player_id', 'players', 'player_id', SELF_MADE], ['team_id', 'teams', 'team_id']] },
    trades: { group: 'sandbox', source: 'gas', desc: '交易（模擬的都屬於某個情境）',
      cols: [['trade_id', 'int', '交易 ID'], ['trade_date', 'date', '日期'], ['status', 'text', 'approved / rejected'], ['is_simulated', 'bool', '模擬'], ['scenario_id', 'int', '情境']],
      pk: ['trade_id'], fk: [['scenario_id', 'scenarios', 'scenario_id']],
      checks: [['狀態只能是 approved、rejected', (r) => ['approved', 'rejected'].includes(r.status)]] },
    trade_assets: { group: 'sandbox', source: 'gas', desc: '交易內容：每列一位球員或一個選秀權',
      cols: [['asset_id', 'int', 'ID'], ['trade_id', 'int', '交易'], ['from_team_id', 'int', '送出球隊'], ['to_team_id', 'int', '收到球隊'],
        ['player_id', 'int', '球員（與 pick_id 擇一）'], ['pick_id', 'int', '選秀權（與 player_id 擇一）']],
      pk: ['asset_id'], fk: [['trade_id', 'trades', 'trade_id'], ['from_team_id', 'teams', 'team_id'], ['to_team_id', 'teams', 'team_id'],
        ['player_id', 'players', 'player_id'], ['pick_id', 'draft_picks', 'pick_id']],
      checks: [['送出 ≠ 收到', (r) => Number(r.from_team_id) !== Number(r.to_team_id)],
        ['球員、選秀權恰一個有值', (r) => blank(r.player_id) !== blank(r.pick_id)]] },
    trade_log: { group: 'sandbox', source: 'gas', desc: '交易檢查與寫入紀錄（含被擋下的原因）',
      cols: [['log_id', 'int', 'ID'], ['trade_id', 'int', '交易'], ['action', 'text', '動作'], ['message', 'text', '內容'], ['created_at', 'datetime', '時間']],
      pk: ['log_id'], fk: [['trade_id', 'trades', 'trade_id']] },
    scenario_injuries: { group: 'sandbox', source: 'gas', desc: '情境對傷病的修改（覆蓋層：真實 injuries 不動）',
      cols: [['edit_id', 'int', 'ID'], ['scenario_id', 'int', '情境'], ['op', 'text', 'add / update / delete'], ['base_injury_id', 'int', '改哪筆真實紀錄（新增空白）'],
        ['player_id', 'int', '球員'], ['reported_date', 'date', '回報日'], ['body_part', 'text', '部位'], ['status', 'text', '狀態'],
        ['expected_return', 'date', '預計回歸'], ['resolved_date', 'date', '回歸日'], ['note', 'text', '備註'], ['created_at', 'datetime', '時間']],
      pk: ['edit_id'], unique: [['scenario_id', 'base_injury_id']],
      fk: [['scenario_id', 'scenarios', 'scenario_id'], ['base_injury_id', 'injuries', 'injury_id'], ['player_id', 'players', 'player_id']],
      checks: [['op 只能是 add、update、delete', (r) => ['add', 'update', 'delete'].includes(r.op)], ['add 不帶 base、其他要帶', (r) => (r.op === 'add') === blank(r.base_injury_id)]] },
    scenario_discipline: { group: 'sandbox', source: 'gas', desc: '情境對犯規紀錄的修改（覆蓋層）',
      cols: [['edit_id', 'int', 'ID'], ['scenario_id', 'int', '情境'], ['op', 'text', 'add / update / delete'], ['base_event_id', 'int', '改哪筆真實紀錄（新增空白）'],
        ['player_id', 'int', '球員'], ['game_id', 'int', '比賽'], ['season_id', 'text', '球季'], ['game_type', 'text', '賽別'], ['event_type', 'text', '類型'],
        ['points', 'int', '點數'], ['rescinded', 'bool', '撤銷'], ['event_date', 'date', '日期'], ['note', 'text', '備註'], ['created_at', 'datetime', '時間']],
      pk: ['edit_id'], unique: [['scenario_id', 'base_event_id']],
      fk: [['scenario_id', 'scenarios', 'scenario_id'], ['base_event_id', 'discipline_events', 'event_id'], ['player_id', 'players', 'player_id'], ['game_id', 'games', 'game_id']],
      checks: [['op 只能是 add、update、delete', (r) => ['add', 'update', 'delete'].includes(r.op)], ['add 不帶 base、其他要帶', (r) => (r.op === 'add') === blank(r.base_event_id)]] },
    scenario_players: { group: 'sandbox', source: 'gas', desc: '情境對球員基本資料的修改；add = 自創球員（id = -edit_id）',
      cols: [['edit_id', 'int', 'ID'], ['scenario_id', 'int', '情境'], ['op', 'text', 'add / update / delete'], ['base_player_id', 'int', '改哪位真實球員（自創空白）'],
        ['first_name', 'text', '名'], ['last_name', 'text', '姓'], ['position', 'text', '位置'], ['height_cm', 'float', '身高'], ['weight_kg', 'float', '體重'],
        ['birth_date', 'date', '生日'], ['draft_year', 'int', '選秀年'], ['country', 'text', '國籍'], ['note', 'text', '備註'], ['created_at', 'datetime', '時間']],
      pk: ['edit_id'], unique: [['scenario_id', 'base_player_id']],
      fk: [['scenario_id', 'scenarios', 'scenario_id'], ['base_player_id', 'players', 'player_id']],
      checks: [['op 只能是 add、update（真實球員不能刪）', (r) => r.op === 'add' || r.op === 'update'], ['add 不帶 base、其他要帶', (r) => (r.op === 'add') === blank(r.base_player_id)],
        ['身高 150~240', (r) => blank(r.height_cm) || (r.height_cm >= 150 && r.height_cm <= 240)]] },
    scenario_contracts: { group: 'sandbox', source: 'gas', desc: '情境對合約的修改（薪資頁、交易規則用情境裡的薪資）',
      cols: [['edit_id', 'int', 'ID'], ['scenario_id', 'int', '情境'], ['op', 'text', 'add / update / delete'], ['base_contract_id', 'int', '改哪份真實合約（新增空白）'],
        ['player_id', 'int', '球員（負數 = 情境自創）'], ['team_id', 'int', '球隊'], ['season_id', 'text', '球季'], ['salary', 'int', '薪資'], ['note', 'text', '備註'], ['created_at', 'datetime', '時間']],
      pk: ['edit_id'], unique: [['scenario_id', 'base_contract_id']],
      fk: [['scenario_id', 'scenarios', 'scenario_id'], ['base_contract_id', 'contracts', 'contract_id'], ['player_id', 'players', 'player_id', SELF_MADE], ['team_id', 'teams', 'team_id'], ['season_id', 'seasons', 'season_id']],
      checks: [['op 只能是 add、update、delete', (r) => ['add', 'update', 'delete'].includes(r.op)], ['add 不帶 base、其他要帶', (r) => (r.op === 'add') === blank(r.base_contract_id)],
        ['薪資 0~8000 萬', (r) => r.op === 'delete' || (r.salary >= 0 && r.salary <= 80000000)]] },
    scenario_ratings: { group: 'sandbox', source: 'gas', desc: '情境對能力數據的覆蓋（該季平均與進階數據；空白 = 用真實數字）',
      cols: [['edit_id', 'int', 'ID'], ['scenario_id', 'int', '情境'], ['op', 'text', '固定 update'], ['base_player_id', 'int', '球員'],
        ['player_id', 'int', '球員（負數 = 情境自創）'], ['season_id', 'text', '球季'], ['gp', 'int', '出賽'], ['minutes', 'float', '分鐘'], ['pts', 'float', '得分'], ['reb', 'float', '籃板'],
        ['ast', 'float', '助攻'], ['stl', 'float', '抄截'], ['blk', 'float', '阻攻'], ['tov', 'float', '失誤'], ['fg3m', 'float', '三分命中'], ['fg_pct', 'float', '命中率'],
        ['fg3_pct', 'float', '三分命中率'], ['ft_pct', 'float', '罰球命中率'], ['ts_pct', 'float', 'TS%'], ['per', 'float', 'PER'], ['ws', 'float', 'WS'], ['bpm', 'float', 'BPM'],
        ['vorp', 'float', 'VORP'], ['note', 'text', '備註'], ['created_at', 'datetime', '時間']],
      pk: ['edit_id'], unique: [['scenario_id', 'player_id']],
      fk: [['scenario_id', 'scenarios', 'scenario_id'], ['player_id', 'players', 'player_id', SELF_MADE], ['season_id', 'seasons', 'season_id']],
      checks: [['op 固定 update', (r) => r.op === 'update'], ['得分 0~60', (r) => blank(r.pts) || (r.pts >= 0 && r.pts <= 60)],
        ['命中率 0~1', (r) => ['fg_pct', 'fg3_pct', 'ft_pct'].every((k) => blank(r[k]) || (r[k] >= 0 && r[k] <= 1))]] },

    metadata: { group: 'system', source: 'import', desc: '每張表每季在第幾列、最後更新時間（網頁快取用：版本沒變就不重抓）',
      cols: [['table_name', 'text', '表名'], ['season_id', 'text', '球季（* = 整表）'], ['start_row', 'int', '起始列'], ['end_row', 'int', '結束列'],
        ['row_count', 'int', '筆數'], ['last_updated', 'datetime', '最後更新']],
      pk: ['table_name', 'season_id'] },
  };
  for (const [name, t] of Object.entries(T)) {
    t.name = name;
    t.fk = t.fk || []; t.checks = t.checks || []; t.unique = t.unique || [];
    t.colNames = t.cols.map((c) => c[0]);
  }

  /** 唯一鍵檢查：回傳重複的列數（空值不算） */
  function dupCount(rows, keys) {
    const seen = new Map(); let bad = 0;
    for (const r of rows) {
      if (keys.some((k) => blank(r[k]))) continue;
      const k = keys.map((x) => String(r[x])).join('|');
      seen.set(k, (seen.get(k) || 0) + 1);
    }
    for (const n of seen.values()) if (n > 1) bad += n;
    return bad;
  }

  /**
   * 完整性檢查（瀏覽器端）：get(name) 回傳該表的列（沒讀到回 null），scope(name) 回傳 '*'（整表）或球季
   * 回傳 [{ table, kind: PK|UNIQUE|FK|CHECK, label, bad, total, skipped, samples }]
   * 子表整表讀、父表只讀本季的外鍵 -> 跨賽季無法判斷，標 skipped
   */
  function integrity(get, scope) {
    const out = [];
    for (const t of Object.values(T)) {
      const rows = get(t.name);
      if (!rows) continue;
      const add = (kind, label, bad, extra = {}) => out.push(Object.assign({ table: t.name, kind, label, bad, total: rows.length }, extra));
      if (t.pk.length) add('PK', `主鍵 (${t.pk.join(', ')}) 不重複、不空白`, dupCount(rows, t.pk) + rows.filter((r) => t.pk.some((k) => blank(r[k]))).length);
      for (const u of t.unique) add('UNIQUE', `(${u.join(', ')}) 不重複`, dupCount(rows, u));
      for (const [col, ref, refCol] of t.fk) {
        const parent = get(ref);
        if (!parent) { add('FK', `${col} → ${ref}.${refCol}`, 0, { skipped: `沒有讀 ${ref}` }); continue; }
        if (scope(t.name) === '*' && scope(ref) !== '*') { add('FK', `${col} → ${ref}.${refCol}`, 0, { skipped: `${ref} 只讀了本季，跨賽季無法判斷` }); continue; }
        const keys = new Set(parent.map((r) => String(r[refCol])));
        const self = t.fk.find((f) => f[0] === col && f[1] === ref)[3] === SELF_MADE; // 負數 = 情境自創球員，不在真實表
        const badRows = rows.filter((r) => !blank(r[col]) && !keys.has(String(r[col])) && !(self && Number(r[col]) < 0));
        add('FK', `${col} → ${ref}.${refCol}${self ? '（自創球員除外）' : ''}`, badRows.length, { samples: badRows.slice(0, 3).map((r) => r[col]) });
      }
      for (const [label, fn, col] of t.checks) {
        const badRows = rows.filter((r) => { try { return !fn(r, col); } catch (e) { return true; } });
        add('CHECK', label, badRows.length, { samples: badRows.slice(0, 3).map((r) => r[t.pk[0]]) });
      }
    }
    return out;
  }

  NBA.schema = { TABLES: T, GROUPS, SOURCE, integrity, dupCount };
  if (typeof module !== 'undefined' && module.exports) module.exports = NBA.schema;
})(typeof window !== 'undefined' ? window : globalThis);
