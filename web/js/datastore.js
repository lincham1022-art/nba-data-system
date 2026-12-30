/*
 * NBA 資料整理系統 - 共用 Data Store
 *
 * 讀取流程
 *   metadata 分頁（每張表每季在第幾列、last_updated）
 *   -> 版本跟 IndexedDB 快取一樣就用快取，不一樣才用 Sheets API 分批讀（每批 chunk 列，單次回應 < 2 MB）
 *   -> 記憶體 Map 索引（球員、球隊、比賽、逐場數據）
 *   -> VIEW 在 JS 計算（場均、命中率、Game Score、box score、目前所屬球隊 ...）
 *
 * 用法
 *   瀏覽器：<script src="js/datastore.js"></script> -> new NBA.DataStore({ gasUrl, season })
 *     讀取兩種方式：gasUrl -> 由 Apps Script 代讀（網頁不需要 API 金鑰，公開網站用這個）
 *                   sheetId + apiKey -> 直接呼叫 Sheets API（比較快，本機開發可用；兩個都填時優先）
 *   Node 測試：const { DataStore, memoryCache } = require('../web/js/datastore.js')
 *
 * 快取跟 api_test.html 共用（IndexedDB nba-cache / tables，key = 表名|球季）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NBA = Object.assign(root.NBA || {}, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SEASON = '2026-27';
  const SEASONS = ['2026-27', '2025-26', '2024-25', '2023-24']; // 新到舊；加賽季也要改 importer/league_config.py
  const METRIC_NAMES = { 1: 'PER', 2: 'WS', 3: 'WS/48', 4: 'BPM', 5: 'VORP' }; // 與 transform_extra.py 一致
  const NO_VERSION_TTL_MS = 6 * 3600 * 1000; // metadata 沒記錄的表（例如手動維護的 teams）：快取 6 小時
  // 模擬交易的情境表：GAS 寫入後 metadata 只更新 last_updated、沒有列範圍 -> 不靠版本判斷，每次都重讀、不存快取
  const VOLATILE = ['scenarios', 'scenario_rosters', 'trades', 'trade_assets', 'trade_log', 'scenario_injuries', 'scenario_discipline',
    'scenario_players', 'scenario_contracts', 'scenario_ratings'];
  // 情境修改的覆蓋表（與 gas/Code.gs 的 EDIT_TABLES 一致）
  const EDIT_DEFS = {
    injuries: { sheet: 'scenario_injuries', base: 'injuries', idCol: 'injury_id', baseCol: 'base_injury_id',
      fields: ['player_id', 'reported_date', 'body_part', 'status', 'expected_return', 'resolved_date'] },
    discipline: { sheet: 'scenario_discipline', base: 'discipline_events', idCol: 'event_id', baseCol: 'base_event_id',
      fields: ['player_id', 'game_id', 'season_id', 'game_type', 'event_type', 'points', 'rescinded', 'event_date'] },
    // F5 球員修改沙盒
    players: { sheet: 'scenario_players', base: 'players', idCol: 'player_id', baseCol: 'base_player_id',
      fields: ['first_name', 'last_name', 'position', 'height_cm', 'weight_kg', 'birth_date', 'draft_year', 'country'] },
    contracts: { sheet: 'scenario_contracts', base: 'contracts', idCol: 'contract_id', baseCol: 'base_contract_id',
      fields: ['player_id', 'team_id', 'season_id', 'salary'] },
    ratings: { sheet: 'scenario_ratings', base: null, idCol: 'player_id', baseCol: 'base_player_id',
      fields: ['player_id', 'season_id', 'gp', 'minutes', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fg3m', 'fg_pct', 'fg3_pct', 'ft_pct', 'ts_pct',
        'per', 'ws', 'bpm', 'vorp'] },
  };
  const OVERLAY = ['injuries', 'discipline_events', 'suspensions', 'players', 'contracts'];
  const EDIT_SHEETS = Object.values(EDIT_DEFS).map((d) => d.sheet);
  // 能力數據覆蓋：場均欄、命中率欄、進階數據欄（metric_id）
  const RATE_PER = ['minutes', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fg3m'];
  const RATE_PCT = ['fg_pct', 'fg3_pct', 'ft_pct', 'ts_pct'];
  const RATE_ADV = { per: 1, ws: 2, bpm: 4, vorp: 5 };
  const TECH_FIRST = { Regular: 16, Playoffs: 7 };   // 技術犯規第一次禁賽門檻
  const FLAGRANT_PTS = { Regular: 6, Playoffs: 4 }; // 惡意犯規點數門檻
  const SUM_KEYS = ['minutes', 'pts', 'oreb', 'dreb', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf',
    'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'plus_minus'];

  /* ---------- 小工具 ---------- */
  const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
  const ratio = (a, b) => (b > 0 ? a / b : null);
  const DATE_COL = /(_date$|^expected_return$)/;

  /** Google 試算表日期序號 -> 'yyyy-mm-dd'（日期欄沒套格式時會拿到數字） */
  function serialToISO(n) {
    return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
  }

  function normalizeValue(col, v) {
    if (v === '' || v === undefined || v === null) return '';
    if (typeof v === 'number' && DATE_COL.test(col)) return serialToISO(v);
    if (v === 'TRUE') return true;
    if (v === 'FALSE') return false;
    return v;
  }

  /** 第 1 列欄名 + 資料列 -> 物件陣列（略過第一欄空白的列） */
  function toObjects(header, values) {
    const out = [];
    for (const r of values) {
      if (!r || !r.length || r[0] === '' || r[0] === undefined || r[0] === null) continue;
      const o = {};
      for (let i = 0; i < header.length; i++) if (header[i]) o[header[i]] = normalizeValue(header[i], r[i]);
      out.push(o);
    }
    return out;
  }

  /** teams 表欄名還沒定死 -> 常見名稱都接受，找不到就照 transform_extra.py 的欄位順序（id、隊名、縮寫、城市） */
  function normTeam(r) {
    const v = Object.values(r);
    const pick = (...ks) => { for (const k of ks) if (r[k] !== undefined && r[k] !== '') return r[k]; return undefined; };
    const id = pick('team_id', 'id');
    return {
      id: Number(id !== undefined ? id : v[0]),
      name: String(pick('team_name', 'name', 'nickname') ?? v[1] ?? ''),
      abbr: String(pick('abbreviation', 'abbr', 'team_abbr', 'tricode') ?? v[2] ?? ''),
      city: String(pick('city', 'team_city') ?? v[3] ?? ''),
      raw: r,
    };
  }

  /** 'yyyy-mm-dd' 加減天數（用 UTC 算，不受時區、日光節約影響） */
  function addDays(ymd, n) {
    const t = Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + n * 864e5;
    return new Date(t).toISOString().slice(0, 10);
  }
  /** 那一週的週一 */
  function mondayOf(ymd) {
    const dow = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10))).getUTCDay(); // 0 = 週日
    return addDays(ymd, -((dow + 6) % 7));
  }

  /** John Hollinger Game Score */
  function gameScore(r) {
    return num(r.pts) + 0.4 * num(r.fgm) - 0.7 * num(r.fga) - 0.4 * (num(r.fta) - num(r.ftm))
      + 0.7 * num(r.oreb) + 0.3 * num(r.dreb) + num(r.stl) + 0.7 * num(r.ast) + 0.7 * num(r.blk)
      - 0.4 * num(r.pf) - num(r.tov);
  }

  /** 多場逐場數據 -> 總和、場均、命中率 */
  function aggregate(rows) {
    const t = { gp: rows.length, gs: null };
    SUM_KEYS.forEach((k) => { t[k] = 0; });
    for (const r of rows) {
      if (r.starter === true) t.gs = (t.gs || 0) + 1;
      else if (r.starter === false && t.gs === null) t.gs = 0;
      for (const k of SUM_KEYS) t[k] += num(r[k]);
    }
    t.per = {};
    SUM_KEYS.forEach((k) => { t.per[k] = t.gp ? t[k] / t.gp : null; });
    t.fg_pct = ratio(t.fgm, t.fga);
    t.fg3_pct = ratio(t.fg3m, t.fg3a);
    t.ft_pct = ratio(t.ftm, t.fta);
    t.efg_pct = ratio(t.fgm + 0.5 * t.fg3m, t.fga);
    t.ts_pct = ratio(t.pts, 2 * (t.fga + 0.44 * t.fta));
    t.gmsc = t.gp ? rows.reduce((s, r) => s + gameScore(r), 0) / t.gp : null;
    return t;
  }

  /**
   * 真實紀錄 + 情境修改 -> 情境裡看到的紀錄（與 gas/Code.gs 的 applyEdits_ 同一套規則）
   * update 取代、delete 拿掉、add 加在最後（id = -edit_id）；改過或新增的列帶 _edit
   */
  function applyEdits(baseRows, edits, def) {
    const byBase = new Map(), adds = [];
    for (const e of edits) { if (e.op === 'add') adds.push(e); else byBase.set(Number(e[def.baseCol]), e); }
    const pick = (e, id) => { const o = {}; def.fields.forEach((f) => { o[f] = e[f]; }); o[def.idCol] = id; o._edit = e; return o; };
    const out = [];
    for (const r of baseRows) {
      const e = byBase.get(Number(r[def.idCol]));
      if (!e) out.push(r);
      else if (e.op === 'update') out.push(pick(e, Number(r[def.idCol])));
    }
    for (const e of adds) out.push(pick(e, -Number(e.edit_id)));
    return out;
  }

  /** 搜尋用：去重音、小寫 */
  const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

  /* ---------- 快取 ---------- */
  function idbCache(dbName) {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName || 'nba-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('tables', { keyPath: 'key' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
    const run = (mode, fn) => open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction('tables', mode);
      const req = fn(tx.objectStore('tables'));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    }));
    return {
      get: (key) => run('readonly', (s) => s.get(key)).then((r) => r || null),
      put: (obj) => run('readwrite', (s) => s.put(obj)),
      clear: () => run('readwrite', (s) => s.clear()),
    };
  }

  function memoryCache() {
    const m = new Map();
    return {
      get: async (k) => m.get(k) || null,
      put: async (o) => { m.set(o.key, JSON.parse(JSON.stringify(o))); },
      clear: async () => m.clear(),
      _map: m,
    };
  }

  /* ---------- Sheets API ---------- */
  class SheetsError extends Error {
    constructor(status, body, ranges) {
      let msg = `Sheets API ${status}`;
      if (status === 403) msg += '：API 金鑰沒權限，或試算表沒開「知道連結的任何人可檢視」';
      else if (status === 400 && /Unable to parse range/i.test(body)) msg += `：找不到分頁（${ranges.join('、')}）`;
      else if (status === 429) msg += '：讀取太頻繁（每分鐘額度用完），等一分鐘再試';
      else msg += '：' + String(body).slice(0, 200);
      super(msg);
      this.status = status;
      this.body = String(body || ''); // API 原文（例：哪個分頁不存在）
      this.missingSheet = status === 400 && /Unable to parse range/i.test(body);
    }
  }

  const quote = (name) => `'${String(name).replace(/'/g, "''")}'`;

  class SheetsClient {
    constructor({ sheetId, apiKey, gasUrl, fetchImpl, onSlow } = {}) {
      this.sheetId = sheetId;
      this.apiKey = apiKey;
      this.gasUrl = gasUrl;
      this.fetch = fetchImpl || ((...a) => fetch(...a));
      this.requests = 0;
      this.bytes = 0;
      // 讀取逾時（只有讀取會自動重試；寫入在 trade.js 的 gasPost，逾時不重試）
      this.timeoutMs = 20000;      // 第一次：20 秒沒回應就中止，馬上重試
      this.retryTimeoutMs = 40000; // 重試：給久一點（Apps Script 冷啟動、Google 忙）
      this.slowMs = 8000;          // 任一請求等超過這麼久 -> onSlow 通知畫面「還在等伺服器回應…」
      this.onSlow = onSlow || null; // ({ waiting, retrying }) => void
      this._slow = 0;
      this.maxParallel = 4; // 同時最多幾個請求（Apps Script 每人同時執行上限 30，留餘裕）
      this._active = 0;
      this._queue = [];
    }

    /** 一次請求讀多個範圍 -> 每個範圍的 values 二維陣列（超過同時上限就排隊） */
    async batchGet(ranges) {
      if (this._active >= this.maxParallel) await new Promise((r) => this._queue.push(r));
      this._active++;
      try { return await this._batchGet(ranges); } finally {
        this._active--;
        const next = this._queue.shift();
        if (next) next();
      }
    }

    async _batchGet(ranges) {
      // 沒填金鑰，或金鑰已經被 Google 拒絕過 -> 走 Apps Script
      if ((!(this.sheetId && this.apiKey) || this.keyRejected) && this.gasUrl) return this._gasBatchGet(ranges);
      if (!this.sheetId || !this.apiKey) throw new Error('還沒設定 Apps Script 網址（或試算表 ID + API 金鑰）');
      const q = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING', key: this.apiKey });
      ranges.forEach((r) => q.append('ranges', r));
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.sheetId)}/values:batchGet?${q}`;
      const res = await this.fetch(url);
      const text = await res.text();
      this.requests++;
      this.bytes += text.length;
      if (!res.ok) {
        // 金鑰無效、被刪、限制了網域 -> 有 Apps Script 網址就自動改走代讀（不讓整站壞掉），之後的請求也不再試金鑰
        if ([400, 401, 403].includes(res.status) && this.gasUrl && /API[ _]?key|API_KEY|PERMISSION_DENIED|referer/i.test(text)) {
          this.keyRejected = res.status;
          if (typeof console !== 'undefined') console.warn('[DataStore] Sheets API 拒絕這把金鑰，改用 Apps Script 讀取：', text.slice(0, 200));
          return this._gasBatchGet(ranges);
        }
        throw new SheetsError(res.status, text, ranges);
      }
      return (JSON.parse(text).valueRanges || []).map((v) => v.values || []);
    }

    /** 經 Apps Script 代讀：POST text/plain（簡單請求，不會有 CORS 預檢），回傳格式同 Sheets API */
    /** 還在等的慢請求數變了 -> 通知畫面（0 -> 1 顯示提示、1 -> 0 收掉） */
    _slowChange(delta, retrying) {
      const before = this._slow;
      this._slow = Math.max(0, this._slow + delta);
      if (!this.onSlow) return;
      try {
        if (this._slow > 0 && (before === 0 || retrying)) this.onSlow({ waiting: true, retrying: !!retrying });
        else if (this._slow === 0 && before > 0) this.onSlow({ waiting: false, retrying: false });
      } catch (e) { /* 畫面的事，不影響讀取 */ }
    }

    /** 一次 POST；超過 ms 沒回應就中止（Apps Script 偶爾會卡住不回）；等超過 slowMs 先通知畫面 */
    async _gasPost(ranges, ms = this.timeoutMs, attempt = 1) {
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), ms) : null;
      let slow = false;
      // 重試本身就代表已經等很久了：一開始就算慢請求
      const markSlow = () => { slow = true; this._slowChange(1, attempt > 1); };
      const slowTimer = attempt > 1 ? (markSlow(), null) : setTimeout(markSlow, this.slowMs);
      try {
        const res = await this.fetch(this.gasUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'batchGet', ranges }), redirect: 'follow', signal: ac ? ac.signal : undefined });
        return { res, text: await res.text() };
      } finally {
        if (timer) clearTimeout(timer);
        if (slowTimer) clearTimeout(slowTimer);
        if (slow) this._slowChange(-1);
      }
    }

    async _gasBatchGet(ranges) {
      let res, text;
      for (let attempt = 1; ; attempt++) {
        try {
          ({ res, text } = await this._gasPost(ranges, attempt === 1 ? this.timeoutMs : this.retryTimeoutMs, attempt));
          break;
        } catch (e) {
          const timeout = e && e.name === 'AbortError';
          // 這是讀取（batchGet），重送不會改到任何資料，所以可以自動重試一次
          if (attempt < 2) { console.warn('[DataStore] Apps Script ' + (timeout ? '逾時' : '連線失敗') + '，重試一次', ranges, e); continue; }
          const sec = (x) => Math.round(x / 1000);
          throw new Error(timeout
            ? `伺服器（Apps Script）沒有回應：等了 ${sec(this.timeoutMs)} 秒、重試又等 ${sec(this.retryTimeoutMs)} 秒都沒有回音。可能是 Google 那邊暫時忙碌或網路不穩，請過一下再按右上角「重新抓資料」；一直這樣就到「設定」確認 Apps Script 網址。`
            : '連不到伺服器（Apps Script），重試後還是失敗：請確認網路、Apps Script 網址是否正確、部署的存取權是否選「所有人」。（' + e.message + '）');
        }
      }
      this.requests++;
      this.bytes += text.length;
      let d;
      try { d = JSON.parse(text); } catch (e) {
        throw new Error('Apps Script 回傳的不是 JSON（可能要重新部署新版本）：' + text.slice(0, 120));
      }
      if (!d.ok) {
        if (d.error === 'NO_SHEET') throw new SheetsError(400, /parse range/i.test(d.message || '') ? d.message : 'Unable to parse range: ' + ranges.join(', '), ranges);
        if (d.error === 'UNKNOWN_ACTION') throw new Error('Apps Script 還是舊版（沒有 batchGet）：部署 > 管理部署作業 > 編輯 > 新版本');
        throw new Error(`Apps Script 讀取失敗（${d.error}）：${d.message || ''}`);
      }
      return (d.valueRanges || []).map((v) => v.values || []);
    }
  }

  /* ---------- Data Store ---------- */
  class DataStore {
    /**
     * @param {object} o
     *   gasUrl            Apps Script /exec 網址（代讀）；或 sheetId + apiKey 直接讀
     *   season            預設 2025-26（有 season_id 的表只留這一季）
     *   chunk             每批列數，預設 8000
     *   cache             預設 IndexedDB（Node 測試傳 memoryCache()）
     *   fetchImpl         測試用
     *   onProgress({table, done, total})、log(msg)
     *   onSlow({ waiting, retrying })  讀取等超過 8 秒（或正在重試）/ 全部等完
     */
    constructor(o = {}) {
      this.season = o.season || DEFAULT_SEASON;
      this.chunk = Math.max(500, Number(o.chunk) || 8000);
      this.client = new SheetsClient(o);
      this.cache = o.cache || (typeof indexedDB !== 'undefined' ? idbCache() : memoryCache());
      this.onProgress = o.onProgress || (() => {});
      this.onTable = o.onTable || null; // 每讀完一張表（含快取）呼叫一次，畫面顯示進度用
      this.log = o.log || (() => {});
      this.now = o.now || (() => Date.now());
      this.volatile = new Set(o.volatile || VOLATILE);
      // metadata 快取（換頁不用每次都等 Apps Script）：metaTtl 內直接用；swr = 過期也先用，畫完再到背景檢查（ui.boot 會呼叫 revalidate）
      this.metaTtl = Number(o.metaTtl) || 0;
      this.swr = !!o.swr;
      this.metaStale = false;
      this._pre = {}; // load() 一次請求先抓好的整表（表名 -> values）
      this.meta = null;
      this.tables = {};
      this.sources = {}; // 表名 -> cache / network / stale-cache / missing
      this._idx = {};
      this.sid = 0;      // 目前套用的情境（0 = 真實資料）
      this._base = {};   // 套用情境前的真實 injuries / discipline_events / suspensions
      this.edits = { injuries: [], discipline: [] };
    }

    /* ----- 讀取 ----- */

    /**
     * @param force  不用快取，一定問網路
     * @param bundle 順便一起讀的整表（例如沙盒表，每次都要重讀）-> 跟 metadata 合成一個請求，省一次來回
     */
    async loadMeta(force, bundle = []) {
      if (this.meta && !force) return this.meta;
      if (!force && this.metaTtl) {
        const hit = await this.cache.get('__meta').catch(() => null);
        if (hit && Array.isArray(hit.rows)) {
          const age = this.now() - Date.parse(hit.savedAt);
          if (age < this.metaTtl || this.swr) {
            this.meta = hit.rows;
            this.metaStale = !(age < this.metaTtl);
            this.log(`metadata 用快取（${Math.round(age / 1000)} 秒前）${this.metaStale ? '，畫完到背景檢查' : ''}`);
            return this.meta;
          }
        }
      }
      let v, rest = [];
      try {
        if (bundle.length) {
          // 有分頁不存在時整批會失敗 -> 從錯誤訊息找出是哪一張，記成不存在、拿掉再送（最多 4 次，找不到名字就退回分開讀）
          let list = bundle.slice();
          for (let tries = 0; ; tries++) {
            try {
              [v, ...rest] = await this.client.batchGet(['metadata', ...list.map(quote)]);
              list.forEach((n, i) => { this._pre[n] = rest[i]; });
              break;
            } catch (e) {
              if (!e.missingSheet) throw e;
              const m = /parse range:?\s*'?((?:[^'!,\s]|'')+)'?/i.exec(e.body || '');
              const miss = m && m[1].replace(/''/g, "'");
              if (miss === 'metadata' || !list.includes(miss) || tries >= 4) { list = []; [v] = await this.client.batchGet(['metadata']); break; }
              this._pre[miss] = null; // null = 確定沒有這張分頁
              list = list.filter((n) => n !== miss);
              if (!list.length) { [v] = await this.client.batchGet(['metadata']); break; }
            }
          }
        } else {
          [v] = await this.client.batchGet(['metadata']);
        }
        const [header, ...rows] = v;
        this.meta = header ? toObjects(header, rows) : [];
      } catch (e) {
        if (!e.missingSheet) throw e;
        this.log('沒有 metadata 分頁 -> 每張表整表讀');
        this.meta = [];
      }
      this.metaStale = false;
      if (this.metaTtl) await this.cache.put({ key: '__meta', rows: this.meta, savedAt: new Date(this.now()).toISOString() }).catch(() => {});
      return this.meta;
    }

    /**
     * 背景檢查（swr）：重讀 metadata，版本變了的表重抓
     * @returns 有更新的表名陣列（空 = 畫面不用重畫）
     */
    async revalidate() {
      const names = Object.keys(this.tables).filter((n) => !this.volatile.has(n));
      const before = {};
      names.forEach((n) => { before[n] = this._plan(n).version; });
      await this.loadMeta(true);
      const changed = names.filter((n) => this._plan(n).version !== before[n]);
      for (const n of changed) { delete this.tables[n]; await this.table(n, { optional: true }); }
      return changed;
    }

    /** 決定一張表要讀哪幾段、快取 key、版本 */
    _plan(name) {
      const rows = this.meta.filter((m) => m.table_name === name && m.start_row !== '');
      const mine = rows.filter((m) => m.season_id === this.season);
      const star = rows.filter((m) => m.season_id === '*');
      const parts = mine.length ? mine : star;
      const scope = mine.length ? this.season : '*';
      const version = (parts.length ? parts : rows).map((m) => String(m.last_updated || '')).sort().pop() || '';
      return { parts, scope, version, key: scope === '*' ? `${name}|*all` : `${name}|${scope}` }; // *all：整表（舊版存的是篩過的，換 key 讓它失效）
    }

    async _fetch(name, plan) {
      let header, values = [];
      if (!plan.parts.length && this._pre[name] === null) {
        delete this._pre[name];
        throw new SheetsError(400, 'Unable to parse range: ' + quote(name), [quote(name)]);
      }
      if (!plan.parts.length && this._pre[name]) { // load() 已經跟 metadata 一起抓了
        const v = this._pre[name];
        delete this._pre[name];
        [header, ...values] = v.length ? v : [[]];
      } else if (!plan.parts.length) {
        this.onProgress({ table: name, done: 0, total: 1 });
        const [v] = await this.client.batchGet([quote(name)]);
        [header, ...values] = v.length ? v : [[]];
        this.onProgress({ table: name, done: 1, total: 1 });
      } else {
        const ranges = [];
        for (const p of plan.parts) {
          const end = Number(p.end_row);
          for (let s = Number(p.start_row); s <= end; s += this.chunk) {
            ranges.push(`${quote(name)}!${s}:${Math.min(s + this.chunk - 1, end)}`);
          }
        }
        // 各批同時送出（client 會限制同時請求數），回來後依原本順序接起來
        let done = 0;
        this.onProgress({ table: name, done, total: ranges.length });
        const parts = await Promise.all(ranges.map(async (r, i) => {
          const res = i === 0 ? await this.client.batchGet([`${quote(name)}!1:1`, r]) : await this.client.batchGet([r]);
          this.onProgress({ table: name, done: ++done, total: ranges.length });
          if (i === 0) { header = res[0][0] || []; return res[1]; }
          return res[0];
        }));
        parts.forEach((v) => { values = values.concat(v); });
      }
      return toObjects(header || [], values);
    }

    /**
     * 整表讀進來（scope = '*'）時，有 season_id 的表只留目前球季
     * 快取存的是「整表」，篩選在讀出後才做 -> 不同球季的 DataStore 共用同一份快取也不會拿到別季的資料
     */
    _scoped(plan, rows) {
      if (plan.scope === '*' && rows.length && 'season_id' in rows[0]) return rows.filter((r) => r.season_id === this.season);
      return rows;
    }

    /** 讀一張表（先看快取）。optional：分頁不存在時回傳空陣列 */
    async table(name, { fresh = false, optional = false } = {}) {
      if (this.tables[name] && !fresh) return this.tables[name];
      await this.loadMeta();
      const vol = this.volatile.has(name);
      const plan = vol ? { parts: [], scope: '*', version: '', key: `${name}|*` } : this._plan(name); // vol：永遠整表重讀
      const hit = vol ? null : await this.cache.get(plan.key).catch(() => null);
      if (!fresh && hit) {
        const valid = plan.version
          ? hit.version === plan.version
          : !hit.version && this.now() - Date.parse(hit.savedAt) < NO_VERSION_TTL_MS;
        // metadata 是舊快取（swr）-> 先用手上的表，revalidate 會再對一次版本
        if (!valid && this.metaStale && hit.version) { const rows = this._scoped(plan, hit.rows); this._set(name, rows, hit.missing ? 'missing' : 'cache'); return rows; }
        if (valid) { const rows = this._scoped(plan, hit.rows); this._set(name, rows, hit.missing ? 'missing' : 'cache'); return rows; }
        this.log(`${name} 快取版本 ${hit.version || '（無）'} ≠ ${plan.version || '（無）'} -> 重抓`);
      }
      let rows;
      try {
        rows = await this._fetch(name, plan);
      } catch (e) {
        if (optional && e.missingSheet) {
          this.log(`沒有 ${name} 分頁，略過`);
          // 也記進快取，下次不用再問一次（版本規則同上；沒版本就 6 小時）
          if (!vol) await this.cache.put({ key: plan.key, version: plan.version, rows: [], missing: true, savedAt: new Date(this.now()).toISOString() }).catch(() => {});
          this._set(name, [], 'missing');
          return [];
        }
        if (hit && !e.missingSheet) { // 網路斷了 / 額度用完 -> 先用舊快取（demo 保命）
          this.log(`${name} 讀取失敗（${e.message}），改用舊快取 ${hit.savedAt}`);
          const rows = this._scoped(plan, hit.rows);
          this._set(name, rows, 'stale-cache');
          return rows;
        }
        throw e;
      }
      if (!vol) {
        await this.cache.put({ key: plan.key, version: plan.version, rows, savedAt: new Date(this.now()).toISOString() })
          .catch((e) => this.log('寫入快取失敗：' + e.message));
      }
      rows = this._scoped(plan, rows);
      this._set(name, rows, 'network');
      return rows;
    }

    /** 依序讀多張表 */
    /** 讀多張表：沙盒表跟 metadata 合成一個請求，其他表同時讀 */
    async load(names, { optional = [], fresh = false } = {}) {
      if (fresh) this.meta = null;
      const all = names.concat(optional);
      const bundle = all.filter((n) => this.volatile.has(n) && !this.tables[n]);
      await this.loadMeta(fresh, bundle);
      await Promise.all(names.map((n) => this.table(n, { fresh })).concat(optional.map((n) => this.table(n, { fresh, optional: true }))));
      return this;
    }

    /** 重讀指定的表（模擬交易寫入後用）；分頁不存在就當空表 */
    async reload(names) {
      await Promise.all(names.map((n) => this.table(n, { fresh: true, optional: true })));
    }

    async clearCache() { await this.cache.clear(); this.tables = {}; this._idx = {}; this.meta = null; }

    _set(name, rows, source) {
      this.tables[name] = rows; this.sources[name] = source; this._idx = {};
      if (this.onTable) this.onTable(name, source);
      if (OVERLAY.includes(name)) delete this._base[name]; // 重讀了真實資料 -> 之後以新的為準
      if (this.sid && (OVERLAY.includes(name) || EDIT_SHEETS.includes(name) || name === 'scenario_rosters')) this.useScenario(this.sid);
    }

    /* ----- 情境（沙盒）：真實資料 + 這個情境的修改 ----- */

    /**
     * 套用情境 sid 的傷病、犯規修改（sid = 0 回到真實資料）
     * 之後 activeInjuries、disciplineWatch、activeSuspensions、playerInjuries ... 看到的都是情境裡的資料
     * 犯規有修改時，自動禁賽依情境裡的犯規重新推算（規則同 transform_extra.py），手動補的個案禁賽保留
     */
    useScenario(sid) {
      sid = Number(sid) || 0;
      for (const n of OVERLAY) if (!(n in this._base)) this._base[n] = this.tables[n] || [];
      const mine = (t) => this.rows(t).filter((r) => Number(r.scenario_id) === sid);
      this.sid = sid;
      this.edits = {};
      for (const [k, def] of Object.entries(EDIT_DEFS)) this.edits[k] = sid ? mine(def.sheet) : [];
      const { injuries: ie, discipline: de } = this.edits;
      this.tables.injuries = ie.length ? applyEdits(this._base.injuries, ie, EDIT_DEFS.injuries) : this._base.injuries;
      this.tables.discipline_events = de.length ? applyEdits(this._base.discipline_events, de, EDIT_DEFS.discipline) : this._base.discipline_events;
      // F5：球員基本資料（含自創球員 id = -edit_id）、合約、能力數據、情境陣容
      const pe = this.edits.players, ce = this.edits.contracts;
      this.tables.players = pe.length ? applyEdits(this._base.players, pe, EDIT_DEFS.players) : this._base.players;
      this.tables.contracts = ce.length ? applyEdits(this._base.contracts, ce, EDIT_DEFS.contracts) : this._base.contracts;
      this.ratings = new Map(this.edits.ratings.filter((r) => !r.season_id || r.season_id === this.season).map((r) => [Number(r.player_id), r]));
      this.scenRoster = null;
      if (sid && this.has('scenario_rosters')) {
        const m = new Map();
        for (const r of mine('scenario_rosters')) m.set(Number(r.player_id), r.team_id === '' || r.team_id === null ? null : Number(r.team_id));
        if (m.size) this.scenRoster = m;
      }
      this._idx = {};
      this.tables.suspensions = de.length
        ? this._base.suspensions.filter((s) => s.trigger_event_id === '' || s.trigger_event_id === undefined)
          .concat(this.deriveSuspensions(this.tables.discipline_events))
        : this._base.suspensions;
      this._idx = {};
      return this;
    }

    /** 真實資料裡的某筆紀錄（情境修改前），編輯畫面顯示「原本是什麼」用 */
    baseRow(table, id) {
      const def = EDIT_DEFS[table];
      const rows = this._base[def.base] || this.rows(def.base);
      return rows.find((r) => Number(r[def.idCol]) === Number(id)) || null;
    }

    /**
     * 由犯規事件推算自動禁賽（與 transform_extra.py build_suspensions 相同）
     *   技術犯規 例行賽第 16 次起每 2 次禁 1 場、季後賽第 7 次；惡意犯規點數 例行賽 6、季後賽 4（跨過門檻那次）
     *   開始日 = 該隊在事件日之後的下一場同賽別比賽；還沒有下一場 = 待執行
     *   被撤銷（rescinded）的不算
     */
    deriveSuspensions(events) {
      const teamGames = this._memo('teamGames', () => {
        const m = new Map();
        for (const g of this.rows('games')) {
          for (const t of [g.home_team_id, g.away_team_id]) {
            const k = `${Number(t)}|${g.game_type}`;
            if (!m.has(k)) m.set(k, []);
            m.get(k).push(g.game_date);
          }
        }
        for (const v of m.values()) v.sort();
        return m;
      });
      const teamOf = (e) => {
        const r = (this.statsByGame.get(Number(e.game_id)) || []).find((x) => Number(x.player_id) === Number(e.player_id));
        if (r) return Number(r.team_id);
        const t = this.currentTeam(e.player_id, e.event_date);
        return t ? t.id : null;
      };
      const order = (id) => (Number(id) < 0 ? 1e12 - Number(id) : Number(id)); // 情境新增的（負 id）排在同一場的真實事件後面
      const out = [];
      for (const gt of ['Regular', 'Playoffs']) {
        const tech = new Map(), flag = new Map();
        const list = events.filter((e) => e.game_type === gt && e.rescinded !== true)
          .slice().sort((a, b) => (a.event_date < b.event_date ? -1 : a.event_date > b.event_date ? 1 : 0)
            || Number(a.game_id) - Number(b.game_id) || order(a.event_id) - order(b.event_id));
        for (const e of list) {
          const pid = Number(e.player_id);
          let reason = null;
          if (e.event_type === 'technical') {
            const n = (tech.get(pid) || 0) + 1, first = TECH_FIRST[gt];
            tech.set(pid, n);
            if (n === first || (gt === 'Regular' && n > first && (n - first) % 2 === 0)) reason = `第 ${n} 次技術犯規（${gt === 'Regular' ? '例行賽' : '季後賽'}累積）`;
          } else if (e.event_type === 'flagrant1' || e.event_type === 'flagrant2') {
            const before = flag.get(pid) || 0, now = before + num(e.points);
            flag.set(pid, now);
            if (before < FLAGRANT_PTS[gt] && FLAGRANT_PTS[gt] <= now) reason = `惡意犯規累積 ${now} 點（${gt === 'Regular' ? '例行賽' : '季後賽'}門檻 ${FLAGRANT_PTS[gt]} 點）`;
          }
          if (!reason) continue;
          const later = (teamGames.get(`${teamOf(e)}|${gt}`) || []).filter((d) => d > e.event_date);
          out.push({ suspension_id: '', player_id: pid, reason, games_total: 1, games_served: later.length ? 1 : 0,
            start_date: later[0] || '', trigger_event_id: e.event_id, _derived: true });
        }
      }
      return out;
    }
    rows(name) { return this.tables[name] || []; }
    has(name) { return (this.tables[name] || []).length > 0; }

    /* ----- 索引 ----- */

    _memo(k, fn) { return this._idx[k] || (this._idx[k] = fn()); }

    _groupBy(name, key) {
      return this._memo(`g:${name}:${key}`, () => {
        const m = new Map();
        for (const r of this.rows(name)) {
          const k = typeof r[key] === 'string' && r[key] !== '' && !isNaN(r[key]) ? Number(r[key]) : r[key];
          if (!m.has(k)) m.set(k, []);
          m.get(k).push(r);
        }
        return m;
      });
    }

    get teamsById() {
      return this._memo('teams', () => new Map(this.rows('teams').map(normTeam).filter((t) => t.id).map((t) => [t.id, t])));
    }
    team(id) {
      return this.teamsById.get(Number(id)) || { id: Number(id), abbr: String(id), name: String(id), city: '' };
    }
    teams() { return [...this.teamsById.values()].sort((a, b) => a.abbr.localeCompare(b.abbr)); }

    get playersById() {
      return this._memo('players', () => new Map(this.rows('players').map((p) => [Number(p.player_id),
        Object.assign({}, p, { player_id: Number(p.player_id), name: `${p.first_name || ''} ${p.last_name || ''}`.trim() })])));
    }
    player(id) {
      return this.playersById.get(Number(id)) || { player_id: Number(id), name: `#${id}`, first_name: '', last_name: '' };
    }

    get gamesById() { return this._memo('games', () => new Map(this.rows('games').map((g) => [Number(g.game_id), g]))); }
    game(id) { return this.gamesById.get(Number(id)) || null; }
    get gamesByDate() { return this._groupBy('games', 'game_date'); }
    gamesOn(date) { return (this.gamesByDate.get(date) || []).slice().sort((a, b) => Number(a.game_id) - Number(b.game_id)); }
    gameDates() { return this._memo('dates', () => [...this.gamesByDate.keys()].filter(Boolean).sort()); }
    latestDate() { const d = this.gameDates(); return d[d.length - 1] || ''; }

    /** 有比賽的日期中，<= date 的最後一天（沒有就第一天） */
    nearestDate(date) {
      const d = this.gameDates();
      if (!d.length) return '';
      if (!date) return d[d.length - 1];
      let best = d[0];
      for (const x of d) if (x <= date) best = x;
      return best;
    }
    /** 前一個 / 後一個有比賽的日期 */
    stepDate(date, step) {
      const d = this.gameDates();
      const i = d.indexOf(date);
      if (i < 0) return this.nearestDate(date);
      return d[Math.min(d.length - 1, Math.max(0, i + step))];
    }

    get statsByGame() { return this._groupBy('player_game_stats', 'game_id'); }
    get statsByPlayer() { return this._groupBy('player_game_stats', 'player_id'); }

    /** 逐場數據列 + 比賽、對手、勝負、Game Score */
    enrich(r) {
      const g = this.game(r.game_id);
      const tid = Number(r.team_id);
      const home = g ? Number(g.home_team_id) === tid : null;
      const teamScore = g ? num(home ? g.home_score : g.away_score) : null;
      const oppScore = g ? num(home ? g.away_score : g.home_score) : null;
      return Object.assign({}, r, {
        game: g,
        date: g ? g.game_date : '',
        game_type: g ? g.game_type : '',
        home,
        opp_id: g ? Number(home ? g.away_team_id : g.home_team_id) : null,
        teamScore, oppScore,
        result: g ? (teamScore > oppScore ? 'W' : 'L') : '',
        gmsc: gameScore(r),
      });
    }

    /* ----- VIEW：單場 ----- */

    box(gid) {
      const g = this.game(gid);
      if (!g) return null;
      const rows = (this.statsByGame.get(Number(gid)) || []).map((r) => this.enrich(r));
      const side = (s) => {
        const tid = Number(g[`${s}_team_id`]);
        const players = rows.filter((r) => Number(r.team_id) === tid)
          .sort((a, b) => (b.starter === true) - (a.starter === true) || num(b.minutes) - num(a.minutes));
        return {
          team: this.team(tid),
          score: num(g[`${s}_score`]),
          quarters: [1, 2, 3, 4].map((i) => g[`${s}_q${i}`]),
          ot: g[`${s}_ot`],
          players,
          totals: aggregate(players),
        };
      };
      return { game: g, away: side('away'), home: side('home') };
    }

    /* ----- VIEW：每日最佳 ----- */

    dayPerformances(date) {
      const out = [];
      for (const g of this.gamesOn(date)) {
        for (const r of this.statsByGame.get(Number(g.game_id)) || []) out.push(this.enrich(r));
      }
      return out;
    }

    dailyBest(date, n = 20) {
      return this.dayPerformances(date).sort((a, b) => b.gmsc - a.gmsc).slice(0, n);
    }

    /* ----- VIEW：每週最佳（官方 Player of the Week：週一到週日、東西區各一位）----- */

    /** 有比賽的週（週一開始），新到舊；每週 { start, end, dates, n（本季第幾週）} */
    weeks(type = 'Regular') {
      return this._memo('weeks|' + type, () => {
        const m = new Map();
        for (const d of this.gameDates()) {
          if (!this.gamesOn(d).some((g) => g.game_type === type)) continue;
          const s = mondayOf(d);
          if (!m.has(s)) m.set(s, []);
          m.get(s).push(d);
        }
        return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
          .map(([start, dates], i) => ({ start, end: addDays(start, 6), dates, n: i + 1 })).reverse();
      });
    }

    /**
     * 某週（start = 週一）各球員：出賽、場均、Game Score 平均、這週球隊戰績、最佳一場
     * 分區用該週最後一場所屬球隊；minGames 以下的不列（官方也看整週表現）
     * 回傳 { east: [...], west: [...]（Game Score 平均高到低，同分看球隊勝場）, all }
     */
    weekBest(start, { type = 'Regular', minGames = 2 } = {}) {
      const end = addDays(start, 6);
      const byPlayer = new Map();
      for (const d of this.gameDates()) {
        if (d < start || d > end) continue;
        for (const r of this.dayPerformances(d)) {
          if (r.game_type !== type || !(num(r.minutes) > 0)) continue;
          const k = Number(r.player_id);
          if (!byPlayer.has(k)) byPlayer.set(k, []);
          byPlayer.get(k).push(r);
        }
      }
      const all = [];
      for (const [pid, rows] of byPlayer) {
        if (rows.length < minGames) continue;
        rows.sort((a, b) => (a.date < b.date ? -1 : 1));
        const t = aggregate(rows), team = this.team(rows[rows.length - 1].team_id);
        all.push({
          player_id: pid, player: this.player(pid), team, conference: String(team.raw.conference || ''),
          gp: t.gp, gmsc: t.gmsc, per: t.per, fg_pct: t.fg_pct, fg3_pct: t.fg3_pct, ts_pct: t.ts_pct,
          wins: rows.filter((r) => r.result === 'W').length, losses: rows.filter((r) => r.result === 'L').length,
          best: rows.slice().sort((a, b) => b.gmsc - a.gmsc)[0], games: rows,
        });
      }
      all.sort((a, b) => b.gmsc - a.gmsc || b.wins - a.wins);
      return { start, end, all, east: all.filter((r) => r.conference === 'East'), west: all.filter((r) => r.conference === 'West') };
    }

    /** 每一週的東西區第一名（新到舊） */
    weeklyWinners(opts = {}) {
      return this.weeks(opts.type).map((w) => {
        const b = this.weekBest(w.start, opts);
        return Object.assign({}, w, { east: b.east[0] || null, west: b.west[0] || null });
      });
    }

    /** 各項單場最高（同分用 Game Score 高的） */
    dailyLeaders(date, keys = ['pts', 'reb', 'ast', 'stl', 'blk', 'fg3m']) {
      const rows = this.dayPerformances(date);
      const out = {};
      for (const k of keys) {
        out[k] = rows.slice().sort((a, b) => num(b[k]) - num(a[k]) || b.gmsc - a.gmsc)[0] || null;
      }
      return out;
    }

    /* ----- VIEW：球員 ----- */

    /** 該球員逐場數據（日期新到舊） */
    playerGames(pid, gameType) {
      return (this.statsByPlayer.get(Number(pid)) || []).map((r) => this.enrich(r))
        .filter((r) => !gameType || r.game_type === gameType)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    }

    playerSeason(pid, gameType = 'Regular') { return this._rate(pid, aggregate(this.playerGames(pid, gameType)), gameType); }

    /**
     * 能力數據覆蓋（情境）：把 scenario_ratings 填了的欄位蓋到賽季平均上（只影響例行賽）
     * 總數 = 場均 x 出賽，讓用總數的地方也一致；_rated = 有被改過
     */
    _rate(pid, t, gameType = 'Regular') {
      const o = this.ratings && gameType === 'Regular' ? this.ratings.get(Number(pid)) : null;
      if (!o) return t;
      const has = (k) => o[k] !== '' && o[k] !== null && o[k] !== undefined;
      if (has('gp')) t.gp = num(o.gp);
      for (const k of RATE_PER) if (has(k)) t.per[k] = num(o[k]);
      if (t.gp) for (const k of SUM_KEYS) if (t.per[k] !== null && t.per[k] !== undefined) t[k] = t.per[k] * t.gp;
      for (const k of RATE_PCT) if (has(k)) t[k] = num(o[k]);
      t._rated = true;
      return t;
    }

    /** 情境改過能力數據、但沒有比賽紀錄的球員（自創球員）-> 總覽、MVP 也要列 */
    _ratedOnly() {
      return this.ratings ? [...this.ratings.keys()].filter((pid) => !this.statsByPlayer.has(pid) && this.playersById.has(pid)) : [];
    }

    /** 所有球員該季平均（球員總覽） */
    allPlayerSeasons(gameType = 'Regular') {
      return this._memo(`season:${gameType}`, () => {
        const out = [];
        for (const pid of this.statsByPlayer.keys()) {
          const games = this.playerGames(pid, gameType);
          if (!games.length) continue;
          out.push(Object.assign(this._rate(pid, aggregate(games), gameType), {
            player_id: Number(pid), player: this.player(pid), team: this.currentTeam(pid), last_team: this.team(games[0].team_id),
          }));
        }
        if (gameType === 'Regular') {
          for (const pid of this._ratedOnly()) {
            const t = this.playerSeason(pid);
            if (t.gp) out.push(Object.assign(t, { player_id: pid, player: this.player(pid), team: this.currentTeam(pid), last_team: this.currentTeam(pid) }));
          }
        }
        return out;
      });
    }

    /**
     * 某天所屬球隊：roster_stints 優先，沒有就用 <= 那天最後一場出賽的球隊
     * 沒給日期 = 這一季資料的最後一天（roster_stints 是全部球季放一起；不限日期的話，看舊球季會顯示成現在的球隊）
     */
    currentTeam(pid, date) {
      if (this.scenRoster && this.scenRoster.has(Number(pid))) { const t = this.scenRoster.get(Number(pid)); return t ? this.team(t) : null; }
      const d = date || this.latestDate() || '9999-12-31';
      const stints = (this._groupBy('roster_stints', 'player_id').get(Number(pid)) || [])
        .slice().sort((a, b) => (a.start_date < b.start_date ? 1 : -1));
      const s = stints.find((x) => x.start_date <= d && (!x.end_date || x.end_date >= d));
      if (s) return this.team(s.team_id);
      const last = this.playerGames(pid).find((r) => r.date <= d);
      if (last) return this.team(last.team_id);
      const past = stints.find((x) => x.start_date <= d) || stints[0]; // 這季沒出賽：那天之前最近待過的球隊
      return past ? this.team(past.team_id) : null;
    }

    playerStints(pid) {
      return (this._groupBy('roster_stints', 'player_id').get(Number(pid)) || [])
        .slice().sort((a, b) => (a.start_date < b.start_date ? -1 : 1)).map((s) => Object.assign({}, s, { team: this.team(s.team_id) }));
    }

    metricNames() {
      return this._memo('metrics', () => {
        const m = Object.assign({}, METRIC_NAMES);
        for (const r of this.rows('advanced_metrics')) {
          const v = Object.values(r);
          const id = Number(r.metric_id ?? v[0]);
          const name = r.metric_name || r.code || r.abbreviation || r.name || v[1];
          if (id && name) m[id] = String(name);
        }
        return m;
      });
    }

    /** 進階數據：每個指標取最新 as_of_date */
    playerAdvanced(pid) {
      const names = this.metricNames();
      const latest = new Map();
      for (const r of this._groupBy('player_advanced_stats', 'player_id').get(Number(pid)) || []) {
        if (r.season_id && r.season_id !== this.season) continue;
        const k = Number(r.metric_id);
        const cur = latest.get(k);
        if (!cur || String(r.as_of_date) > String(cur.as_of_date)) latest.set(k, r);
      }
      const out = new Map([...latest.values()].map((r) => [Number(r.metric_id), { metric_id: Number(r.metric_id), name: names[r.metric_id] || `#${r.metric_id}`, value: num(r.value), as_of_date: r.as_of_date }]));
      const o = this.ratings ? this.ratings.get(Number(pid)) : null; // 情境改過的進階數據
      if (o) {
        for (const [k, id] of Object.entries(RATE_ADV)) {
          if (o[k] === '' || o[k] === null || o[k] === undefined) continue;
          out.set(id, { metric_id: id, name: names[id] || k.toUpperCase(), value: num(o[k]), as_of_date: '', rated: true });
        }
      }
      return [...out.values()].sort((a, b) => a.metric_id - b.metric_id);
    }

    playerContract(pid) {
      const c = (this._groupBy('contracts', 'player_id').get(Number(pid)) || []).find((r) => !r.season_id || r.season_id === this.season);
      return c ? { salary: num(c.salary), team: this.team(c.team_id) } : null;
    }

    playerInjuries(pid) {
      return (this._groupBy('injuries', 'player_id').get(Number(pid)) || []).slice()
        .sort((a, b) => (a.reported_date < b.reported_date ? 1 : -1));
    }

    /** 某天還沒好的傷病（reported_date <= date 且 未痊癒 或 痊癒日 > date） */
    activeInjury(pid, date) {
      const d = date || this.latestDate();
      return this.playerInjuries(pid).find((x) => x.reported_date <= d && (!x.resolved_date || x.resolved_date > d)) || null;
    }

    playerSuspensions(pid) {
      return (this._groupBy('suspensions', 'player_id').get(Number(pid)) || []).slice()
        .sort((a, b) => (String(a.start_date) < String(b.start_date) ? 1 : -1));
    }

    /** 技術犯規、惡意犯規、驅逐次數（不含被撤銷的） */
    playerDiscipline(pid, gameType) {
      const c = { technical: 0, flagrant1: 0, flagrant2: 0, ejection: 0, flagrant_points: 0, rescinded: 0 };
      for (const e of this._groupBy('discipline_events', 'player_id').get(Number(pid)) || []) {
        if (gameType && e.game_type !== gameType) continue;
        if (e.rescinded === true) { c.rescinded++; continue; }
        if (e.event_type in c) c[e.event_type]++;
        c.flagrant_points += e.event_type === 'flagrant1' || e.event_type === 'flagrant2' ? num(e.points) : 0;
      }
      return c;
    }

    /* ----- VIEW：球員狀態看板 ----- */

    /** 某天還沒好的傷病（每人一筆，取回報日最新的），附球員、球隊、天數 */
    activeInjuries(date) {
      const d = date || this.latestDate();
      const out = [];
      for (const [pid, list] of this._groupBy('injuries', 'player_id')) {
        const x = list.filter((i) => i.reported_date <= d && (!i.resolved_date || i.resolved_date > d))
          .sort((a, b) => (a.reported_date < b.reported_date ? 1 : -1))[0];
        if (!x) continue;
        out.push(Object.assign({}, x, {
          player_id: Number(pid), player: this.player(pid), team: this.currentTeam(pid, d),
          days: Math.max(0, Math.round((Date.parse(d) - Date.parse(x.reported_date)) / 86400000)),
        }));
      }
      return out;
    }

    /**
     * 某天禁賽中或待執行的禁賽
     * 開始 = 觸發事件日（手動補的沒有觸發事件就用 start_date）
     * 結束 = start_date 起算球隊第 games_total 場比賽的日期；start_date 空白 = 還沒比賽可執行 -> 待執行
     */
    activeSuspensions(date) {
      const d = date || this.latestDate();
      const evDate = this._memo('evdate', () => new Map(this.rows('discipline_events').map((e) => [Number(e.event_id), e.event_date])));
      const out = [];
      for (const s of this.rows('suspensions')) {
        const start = s.start_date || '';
        const trig = s.trigger_event_id ? evDate.get(Number(s.trigger_event_id)) || '' : '';
        const begin = trig || start;
        if (!begin || begin > d) continue;
        const pid = Number(s.player_id), total = num(s.games_total) || 1;
        let end = '9999-12-31';
        if (start) {
          const t = this.currentTeam(pid, start);
          const gs = t ? this.rows('games').filter((g) => g.game_date >= start && (Number(g.home_team_id) === t.id || Number(g.away_team_id) === t.id))
            .map((g) => g.game_date).sort() : [];
          if (gs.length >= total) end = gs[total - 1];
        }
        if (d > end) continue;
        out.push(Object.assign({}, s, {
          player_id: pid, player: this.player(pid), team: this.currentTeam(pid, d), games_total: total,
          serving: !!start && d >= start, end_date: end === '9999-12-31' ? '' : end,
        }));
      }
      return out;
    }

    /**
     * 犯規累積：距離下一次自動禁賽門檻還差幾次（門檻與 transform_extra.py / league_rules 一致）
     * 技術犯規 例行賽第 16 次起每 2 次 1 場、季後賽第 7 次；惡意犯規點數 例行賽 6、季後賽 4
     */
    disciplineWatch(date, gameType = 'Regular') {
      const d = date || this.latestDate();
      const first = TECH_FIRST[gameType], flagCap = FLAGRANT_PTS[gameType];
      const out = [];
      for (const [pid, list] of this._groupBy('discipline_events', 'player_id')) {
        const c = { technical: 0, flagrant_points: 0, ejection: 0, flagrant1: 0, flagrant2: 0 };
        for (const e of list) {
          if (e.game_type !== gameType || e.event_date > d || e.rescinded === true) continue;
          if (e.event_type === 'technical') c.technical++;
          else if (e.event_type === 'ejection') c.ejection++;
          else if (e.event_type in c) { c[e.event_type]++; c.flagrant_points += num(e.points); }
        }
        if (!c.technical && !c.flagrant_points && !c.ejection) continue;
        let techNext = null;
        if (c.technical < first) techNext = first;
        else if (gameType === 'Regular') techNext = c.technical + 2 - ((c.technical - first) % 2);
        out.push(Object.assign(c, {
          player_id: Number(pid), player: this.player(pid), team: this.currentTeam(pid, d),
          techNext, techLeft: techNext === null ? null : techNext - c.technical,
          flagLeft: c.flagrant_points >= flagCap ? 0 : flagCap - c.flagrant_points, flagCap, techFirst: first,
        }));
      }
      return out;
    }

    /** 某天某隊的陣容（roster_stints 優先；沒有這張表就用「那天以前最後一場出賽的球隊」推） */
    rosterOn(teamId, date) {
      const d = date || this.latestDate(), tid = Number(teamId);
      const ids = new Set();
      if (this.scenRoster) { // 情境：陣容 = scenario_rosters（模擬交易、換隊之後的樣子；不看日期）
        for (const [pid, t] of this.scenRoster) if (t === tid) ids.add(pid);
      } else if (this.has('roster_stints')) {
        for (const s of this.rows('roster_stints')) {
          if (Number(s.team_id) === tid && s.start_date <= d && (!s.end_date || s.end_date >= d)) ids.add(Number(s.player_id));
        }
      } else {
        for (const pid of this.statsByPlayer.keys()) {
          const t = this.currentTeam(pid, d);
          if (t && t.id === tid) ids.add(Number(pid));
        }
      }
      return [...ids].map((pid) => this.player(pid));
    }

    /** 陣容 + 薪資（contracts）+ 當天傷病，薪資高到低 */
    rosterBoard(teamId, date) {
      const d = date || this.latestDate();
      const rows = this.rosterOn(teamId, d).map((p) => {
        const c = this.playerContract(p.player_id);
        return { player: p, player_id: p.player_id, salary: c ? c.salary : null, injury: this.activeInjury(p.player_id, d), gp: this.playerSeason(p.player_id, 'Regular').gp };
      });
      rows.sort((a, b) => (b.salary || 0) - (a.salary || 0) || b.gp - a.gp);
      return { rows, count: rows.length, payroll: rows.reduce((s, r) => s + (r.salary || 0), 0), noSalary: rows.filter((r) => r.salary === null).length };
    }

    /* ----- VIEW：球隊頁 ----- */

    /** 某隊本季全部比賽（含還沒打的），日期舊到新；每場 { game_id, date, game_type, opp, home, played, mine, theirs, win } */
    teamGames(teamId) {
      const tid = Number(teamId);
      return this.rows('games').filter((g) => Number(g.home_team_id) === tid || Number(g.away_team_id) === tid)
        .map((g) => {
          const home = Number(g.home_team_id) === tid;
          const played = g.home_score !== '' && g.away_score !== '' && num(g.home_score) + num(g.away_score) > 0;
          const mine = played ? num(home ? g.home_score : g.away_score) : null, theirs = played ? num(home ? g.away_score : g.home_score) : null;
          return { game_id: Number(g.game_id), date: g.game_date, game_type: g.game_type, opp: Number(home ? g.away_team_id : g.home_team_id), home, played, mine, theirs, win: played ? mine > theirs : null };
        })
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.game_id - b.game_id));
    }

    /**
     * 陣容內的數據領先者（場均；出賽至少 minGames 場）
     * 回傳 { players: 陣容每人的賽季平均, leaders: { pts: [前 3], reb, ast, stl, blk, fg3m } }
     */
    teamLeaders(teamId, date, { minGames = 5, keys = ['pts', 'reb', 'ast', 'stl', 'blk', 'fg3m'] } = {}) {
      const players = this.rosterOn(teamId, date || this.latestDate()).map((p) => Object.assign(this.playerSeason(p.player_id, 'Regular'), { player_id: Number(p.player_id), player: p }))
        .filter((r) => r.gp > 0);
      const pool = players.filter((r) => r.gp >= minGames);
      const leaders = {};
      for (const k of keys) leaders[k] = pool.slice().sort((a, b) => (b.per[k] || 0) - (a.per[k] || 0)).slice(0, 3);
      return { players, leaders };
    }

    /* ----- VIEW：戰績（全部由 games 算，不另存表）----- */

    /** 已打完的比賽（有比分），type 空白 = 全部賽別；date = 只算到這天（含） */
    _played(type, date) {
      return this.rows('games').filter((g) => (!type || g.game_type === type) && (!date || g.game_date <= date)
        && g.home_score !== '' && g.away_score !== '' && num(g.home_score) + num(g.away_score) > 0)
        .slice().sort((a, b) => (a.game_date < b.game_date ? -1 : a.game_date > b.game_date ? 1 : Number(a.game_id) - Number(b.game_id)));
    }

    /**
     * 戰績排名（到 date 為止，預設例行賽）
     * 每隊：勝敗、勝率、勝差（同分區第一名）、主客場、同分區／同組、近 10 場、連勝連敗、場均得失分
     * 排名：勝率 -> 勝場 -> 淨勝分（官方 tiebreaker 有對戰成績等多層，這裡簡化）
     * seed：1~6 季後賽、7~10 附加賽、其餘淘汰（各分區）
     */
    standings({ date = '', type = 'Regular' } = {}) {
      const teams = this.teams();
      const conf = (t) => String((t && t.raw.conference) || '');
      const div = (t) => String((t && t.raw.division) || '');
      const rec = new Map(teams.map((t) => [t.id, {
        team: t, conference: conf(t), division: div(t), wins: 0, losses: 0, home: [0, 0], away: [0, 0], conf: [0, 0], div: [0, 0],
        pf: 0, pa: 0, results: [],
      }]));
      for (const g of this._played(type, date)) {
        const h = Number(g.home_team_id), a = Number(g.away_team_id), hs = num(g.home_score), as = num(g.away_score);
        for (const [me, opp, mine, theirs, isHome] of [[h, a, hs, as, true], [a, h, as, hs, false]]) {
          const r = rec.get(me);
          if (!r) continue;
          const win = mine > theirs, i = win ? 0 : 1, o = this.team(opp);
          r[win ? 'wins' : 'losses']++;
          r[isHome ? 'home' : 'away'][i]++;
          if (conf(o) && conf(o) === r.conference) r.conf[i]++;
          if (div(o) && div(o) === r.division) r.div[i]++;
          r.pf += mine; r.pa += theirs;
          r.results.push(win ? 'W' : 'L');
        }
      }
      const rows = [...rec.values()].map((r) => {
        const gp = r.wins + r.losses, last = r.results.slice(-10);
        let k = r.results.length - 1, n = 0;
        while (k >= 0 && r.results[k] === r.results[r.results.length - 1]) { n++; k--; }
        return Object.assign(r, {
          gp, pct: ratio(r.wins, gp), ppg: ratio(r.pf, gp), oppg: ratio(r.pa, gp), diff: gp ? (r.pf - r.pa) / gp : null,
          last10: [last.filter((x) => x === 'W').length, last.filter((x) => x === 'L').length],
          streak: n ? `${r.results[r.results.length - 1]}${n}` : '',
        });
      });
      const better = (a, b) => (b.pct || 0) - (a.pct || 0) || b.wins - a.wins || (b.diff || 0) - (a.diff || 0) || a.team.abbr.localeCompare(b.team.abbr);
      for (const c of [...new Set(rows.map((r) => r.conference))]) {
        const list = rows.filter((r) => r.conference === c).sort(better);
        const lead = list[0];
        list.forEach((r, i) => {
          r.rank = i + 1;
          r.gb = lead ? ((lead.wins - r.wins) + (r.losses - lead.losses)) / 2 : 0;
          r.seed = !r.gp ? '' : i < 6 ? 'playoff' : i < 10 ? 'playin' : 'out';
        });
      }
      return rows.sort((a, b) => a.conference.localeCompare(b.conference) || a.rank - b.rank);
    }

    /**
     * 兩隊對戰：本季兩隊交手的每一場（全部賽別），含各隊得分王；summary 各自勝場與場均得分
     */
    headToHead(teamA, teamB) {
      const A = Number(teamA), B = Number(teamB);
      const games = this._played('', '').filter((g) => {
        const h = Number(g.home_team_id), a = Number(g.away_team_id);
        return (h === A && a === B) || (h === B && a === A);
      }).map((g) => {
        const aHome = Number(g.home_team_id) === A;
        const aPts = num(aHome ? g.home_score : g.away_score), bPts = num(aHome ? g.away_score : g.home_score);
        const top = (tid) => {
          const r = (this.statsByGame.get(Number(g.game_id)) || []).filter((x) => Number(x.team_id) === tid)
            .sort((x, y) => num(y.pts) - num(x.pts))[0];
          return r ? { player_id: Number(r.player_id), player: this.player(r.player_id), pts: num(r.pts) } : null;
        };
        return { game_id: Number(g.game_id), date: g.game_date, game_type: g.game_type, aHome, aPts, bPts, winner: aPts > bPts ? A : B, topA: top(A), topB: top(B) };
      });
      const n = games.length;
      return {
        a: this.team(A), b: this.team(B), games,
        aWins: games.filter((g) => g.winner === A).length, bWins: games.filter((g) => g.winner === B).length,
        aPpg: ratio(games.reduce((s, g) => s + g.aPts, 0), n), bPpg: ratio(games.reduce((s, g) => s + g.bPts, 0), n),
      };
    }

    /**
     * 背靠背（連續兩天出賽）：每隊幾組、第二場戰績、第一場戰績、全部場次
     * 第二場對手如果前一天沒比賽 = 對手以逸待勞（restedOpp）
     */
    backToBacks({ type = 'Regular' } = {}) {
      const played = this._played(type, '');
      const day = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
      const dates = new Map(); // team -> Set(打過比賽的日期)
      const byTeam = new Map(this.teams().map((t) => [t.id, []]));
      for (const g of played) {
        for (const [me, opp, mine, theirs, home] of [[Number(g.home_team_id), Number(g.away_team_id), num(g.home_score), num(g.away_score), true],
          [Number(g.away_team_id), Number(g.home_team_id), num(g.away_score), num(g.home_score), false]]) {
          if (!byTeam.has(me)) continue;
          byTeam.get(me).push({ game_id: Number(g.game_id), date: g.game_date, opp, home, win: mine > theirs, mine, theirs });
          if (!dates.has(me)) dates.set(me, new Set());
          dates.get(me).add(g.game_date);
        }
      }
      return this.teams().map((t) => {
        const list = byTeam.get(t.id), sets = [];
        for (let i = 1; i < list.length; i++) {
          if (day(list[i].date) - day(list[i - 1].date) !== 1) continue;
          const prevDay = new Date((day(list[i].date) - 1) * 864e5).toISOString().slice(0, 10);
          sets.push({ first: list[i - 1], second: list[i], restedOpp: !(dates.get(list[i].opp) || new Set()).has(prevDay) });
        }
        const w = (arr) => arr.filter((x) => x.win).length;
        const seconds = sets.map((s) => s.second), firsts = sets.map((s) => s.first);
        const others = list.filter((g) => !seconds.includes(g));
        return {
          team: t, games: list.length, sets,
          count: sets.length, secondW: w(seconds), secondL: seconds.length - w(seconds), firstW: w(firsts), firstL: firsts.length - w(firsts),
          secondPct: ratio(w(seconds), seconds.length), otherPct: ratio(w(others), others.length),
          restedOpp: sets.filter((s) => s.restedOpp).length,
        };
      });
    }

    /* ----- VIEW：MVP 排行 ----- */

    /**
     * MVP 分數 = z(BPM) + z(球隊勝率) + z(場均得分)，三項等權
     *   用 2023-24 ~ 2025-26 真實投票校準：三季 MVP 都對、前 5 名 15 人中 13 人相同（報告要註明只用 3 季，可能過度擬合）
     *   z 分數的母體 = 本季出賽達球隊場數一半以上、有進階數據的球員
     * 資格（2023 CBA 65 場規則）：上場 20 分鐘以上的場次 + 最多 2 場 15~19 分鐘，要達 AWARD_MIN_GAMES（league_rules，預設 65）
     *   eligible 已達標、possible 剩下的比賽全打還來得及、out 已經不可能、appeal 沒達標但有得票（官方認定有資格，例：申訴成功）、ineligible 季末沒達標
     * 打完的賽季附上真實投票（award_votes）
     */
    mvpRace() {
      const rule = this.rows('league_rules').find((r) => r.rule_code === 'AWARD_MIN_GAMES' && (!r.season_id || r.season_id === this.season) && (!r.phase || r.phase === 'Regular'));
      const need = rule ? num(rule.threshold) : 65;
      const st = new Map(this.standings().map((r) => [r.team.id, r]));
      const SEASON_GAMES = 82;
      const done = [...st.values()].length > 0 && [...st.values()].every((r) => r.gp >= SEASON_GAMES);
      const votes = new Map(this.rows('award_votes').filter((r) => r.award === 'MVP' && (!r.season_id || r.season_id === this.season))
        .map((r) => [Number(r.player_id), { rank: num(r.rank), share: num(r.share), first: num(r.first_place) }]));
      const adv = this._memo('advLatest', () => {
        const m = new Map(), when = new Map();
        for (const r of this.rows('player_advanced_stats')) {
          if (r.season_id && r.season_id !== this.season) continue;
          const pid = Number(r.player_id), k = `${pid}|${r.metric_id}`;
          if (when.has(k) && String(when.get(k)) >= String(r.as_of_date)) continue;
          when.set(k, r.as_of_date);
          if (!m.has(pid)) m.set(pid, {});
          m.get(pid)[{ 1: 'per', 2: 'ws', 3: 'ws48', 4: 'bpm', 5: 'vorp' }[Number(r.metric_id)]] = num(r.value);
        }
        return m;
      });
      const games = new Map(this._played('Regular', '').map((g) => [Number(g.game_id), g]));
      const out = [];
      for (const [pid, rows] of this.statsByPlayer) {
        const played = rows.filter((r) => games.has(Number(r.game_id)) && num(r.minutes) > 0);
        if (!played.length) continue;
        const byTeam = new Map();
        let el20 = 0, el15 = 0;
        for (const r of played) {
          byTeam.set(Number(r.team_id), (byTeam.get(Number(r.team_id)) || 0) + 1);
          if (num(r.minutes) >= 20) el20++; else if (num(r.minutes) >= 15) el15++;
        }
        const tid = [...byTeam.entries()].sort((a, b) => b[1] - a[1])[0][0]; // 出賽最多的球隊
        const s = st.get(tid);
        const t = this._rate(pid, aggregate(played));
        const a = this._rateAdv(pid, adv.get(Number(pid)) || {});
        const elig = this.ratings && this.ratings.has(Number(pid)) && t.gp !== played.length ? t.gp : el20 + Math.min(2, el15); // 改了出賽數 -> 假設都達標
        const left = s ? Math.max(0, SEASON_GAMES - s.gp) : 0;
        const v = votes.get(Number(pid)) || null;
        const status = elig >= need ? 'eligible' : v ? 'appeal' : done ? 'ineligible' : elig + left >= need ? 'possible' : 'out';
        out.push({
          player_id: Number(pid), player: this.player(pid), team: this.team(tid), teamRecord: s ? [s.wins, s.losses] : [0, 0],
          gp: t.gp, per: t.per, ts_pct: t.ts_pct, win: s ? s.pct : null, ppg: t.per.pts,
          bpm: a.bpm === undefined ? null : a.bpm, ws: a.ws === undefined ? null : a.ws, vorp: a.vorp === undefined ? null : a.vorp,
          elig, need, left, status, vote: v, inPool: !!s && a.bpm !== undefined && t.gp >= Math.max(10, s.gp / 2),
        });
      }
      for (const pid of this._ratedOnly()) { // 自創球員（沒有比賽紀錄）
        const t = this.playerSeason(pid);
        const team = this.currentTeam(pid);
        const s = team ? st.get(team.id) : null;
        if (!t.gp || !s) continue;
        const a = this._rateAdv(pid, {});
        const left = Math.max(0, SEASON_GAMES - s.gp);
        out.push({
          player_id: pid, player: this.player(pid), team, teamRecord: [s.wins, s.losses], gp: t.gp, per: t.per, ts_pct: t.ts_pct, win: s.pct, ppg: t.per.pts,
          bpm: a.bpm === undefined ? null : a.bpm, ws: a.ws === undefined ? null : a.ws, vorp: a.vorp === undefined ? null : a.vorp,
          elig: t.gp, need, left, status: t.gp >= need ? 'eligible' : t.gp + left >= need ? 'possible' : 'out', vote: null,
          inPool: a.bpm !== undefined && t.per.pts !== null && t.gp >= Math.max(10, s.gp / 2),
        });
      }
      const pool = out.filter((r) => r.inPool);
      const z = (k) => {
        const xs = pool.map((r) => r[k]), m = xs.reduce((x, y) => x + y, 0) / (xs.length || 1);
        const sd = Math.sqrt(xs.reduce((x, y) => x + (y - m) ** 2, 0) / (xs.length || 1)) || 1;
        return (r) => (r[k] - m) / sd;
      };
      const zb = z('bpm'), zw = z('win'), zp = z('ppg');
      for (const r of out) {
        r.parts = r.inPool ? { bpm: zb(r), win: zw(r), ppg: zp(r) } : null;
        r.score = r.inPool ? r.parts.bpm + r.parts.win + r.parts.ppg : null;
      }
      const ranked = out.filter((r) => r.inPool).sort((a, b) => b.score - a.score);
      let n = 0;
      for (const r of ranked) r.rank = r.status === 'ineligible' || r.status === 'out' ? null : ++n;
      // 打完的賽季：公式前 5 vs 真實前 5
      let check = null;
      if (votes.size) {
        const mine = ranked.filter((r) => r.rank).slice(0, 5).map((r) => r.player_id);
        const real = [...votes.entries()].sort((a, b) => a[1].rank - b[1].rank || b[1].share - a[1].share).slice(0, 5).map(([pid]) => pid);
        check = { winnerHit: mine[0] === real[0], top5Hit: mine.filter((p) => real.includes(p)).length, real, mine };
      }
      return { rows: ranked, need, done, check };
    }

    /** 進階數據覆蓋（mvpRace 用的 { per, ws, bpm, vorp } 形式） */
    _rateAdv(pid, a) {
      const o = this.ratings ? this.ratings.get(Number(pid)) : null;
      if (!o) return a;
      const out = Object.assign({}, a);
      for (const k of Object.keys(RATE_ADV)) if (o[k] !== '' && o[k] !== null && o[k] !== undefined) out[k] = num(o[k]);
      return out;
    }

    /* ----- VIEW：教練團（coaches 表，importer 合併官方名單與 bbref 總教練）----- */

    /**
     * 某隊這一季的教練團（依 sort_order）
     * heads 總教練（季中換帥照執教先後，附戰績、勝率）、assistants 助教、support 防護體能
     * official = 官方有沒有給助教名單（舊賽季少數隊伍官方沒給、只給防護員，或給錯賽季被 importer 排除）
     */
    coachStaff(teamId) {
      const rows = (this._groupBy('coaches', 'team_id').get(Number(teamId)) || [])
        .filter((r) => !r.season_id || r.season_id === this.season)
        .slice().sort((a, b) => num(a.sort_order) - num(b.sort_order));
      const heads = rows.filter((r) => r.category === 'head').map((r) => {
        const w = num(r.wins), l = num(r.losses);
        const pw = r.playoff_wins === '' ? null : num(r.playoff_wins), pl = r.playoff_losses === '' ? null : num(r.playoff_losses);
        return Object.assign({}, r, { wins: w, losses: l, games: w + l, pct: ratio(w, w + l), playoff_wins: pw, playoff_losses: pl });
      });
      const assistants = rows.filter((r) => r.category === 'assistant');
      const support = rows.filter((r) => r.category === 'support');
      return { team: this.team(teamId), heads, assistants, support, official: assistants.length > 0, changed: heads.length > 1 };
    }

    /** 全聯盟每隊一列：總教練（換帥依先後）、球隊合計戰績、季後賽、助教人數 */
    coachLeague() {
      return this.teams().map((t) => {
        const s = this.coachStaff(t.id);
        const w = s.heads.reduce((a, h) => a + h.wins, 0), l = s.heads.reduce((a, h) => a + h.losses, 0);
        const po = s.heads.filter((h) => h.playoff_wins !== null);
        return {
          team: t, conference: String(t.raw.conference || ''), heads: s.heads, changed: s.changed,
          current: s.heads[s.heads.length - 1] || null,
          wins: w, losses: l, pct: ratio(w, w + l),
          playoff_wins: po.length ? po.reduce((a, h) => a + h.playoff_wins, 0) : null,
          playoff_losses: po.length ? po.reduce((a, h) => a + h.playoff_losses, 0) : null,
          assistants: s.assistants.length, official: s.official,
        };
      });
    }

    /** 搜尋球員（去重音、名或姓開頭優先，再依出賽分鐘） */
    searchPlayers(q, limit = 10) {
      const s = fold(q).trim();
      if (!s) return [];
      const mins = this._memo('mins', () => {
        const m = new Map();
        for (const [pid, rows] of this.statsByPlayer) m.set(Number(pid), rows.reduce((t, r) => t + num(r.minutes), 0));
        return m;
      });
      const hits = [];
      for (const p of this.playersById.values()) {
        const name = fold(p.name);
        if (!name.includes(s)) continue;
        const starts = name.startsWith(s) || fold(p.last_name).startsWith(s) ? 1 : 0;
        hits.push({ p, starts, mins: mins.get(p.player_id) || 0 });
      }
      return hits.sort((a, b) => b.starts - a.starts || b.mins - a.mins).slice(0, limit).map((h) => h.p);
    }
  }

  return {
    DataStore, SheetsClient, SheetsError, memoryCache, idbCache, applyEdits, EDIT_DEFS,
    toObjects, normalizeValue, serialToISO, normTeam, aggregate, gameScore, fold, addDays, mondayOf,
    DEFAULT_SEASON, SEASONS, METRIC_NAMES, TECH_FIRST, FLAGRANT_PTS, VOLATILE,
  };
});
