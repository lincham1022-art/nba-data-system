/*
 * 查詢引擎（query.html 用）：把表單上的查詢（spec）在瀏覽器裡執行，並翻成等價的 SQL 顯示
 *
 * spec = {
 *   from: 'player_game_stats',
 *   joins: ['player_id', 'game_id'],            // 依外鍵帶入參照表（LEFT JOIN，一層）
 *   select: ['pts', 'player_id.last_name'],      // 欄位：主表 'col'、關聯表 '外鍵欄.參照表欄'；空 = 主表全部
 *   where: [{ col, op, val }], logic: 'and' | 'or',
 *   group: ['team_id'], aggs: [{ fn: 'avg', col: 'pts' }],   // 有 group 或 aggs 就分組；輸出 = group 欄 + 聚合
 *   having: [{ col, op, val }],                  // 篩選分組後的輸出欄（聚合欄名例：avg(pts)）
 *   order: [{ col, dir: 'asc' | 'desc' }], limit: 100,
 * }
 * 依賴 schema.js（欄位型別、外鍵、中文說明）
 */
(function (root) {
  const NBA = root.NBA || (root.NBA = {});
  const S = NBA.schema || (typeof require !== 'undefined' ? require('./schema.js') : null);
  const T = S.TABLES;
  const blank = (v) => v === '' || v === null || v === undefined;
  const NUMERIC = ['int', 'num'];

  const OPS = [['=', '='], ['!=', '≠'], ['>', '>'], ['>=', '≥'], ['<', '<'], ['<=', '≤'],
    ['contains', '包含'], ['starts', '開頭是'], ['empty', '是空白'], ['notempty', '不是空白']];
  const FNS = [['count', 'COUNT 筆數'], ['countd', 'COUNT DISTINCT 不重複數'], ['sum', 'SUM 加總'], ['avg', 'AVG 平均'], ['min', 'MIN 最小'], ['max', 'MAX 最大']];

  /** 外鍵別名：home_team_id -> home_team、player_id -> player（SQL 顯示用） */
  const alias = (fkCol) => fkCol.replace(/_id$/, '') || fkCol;

  /** 某張表能選的欄位（含已 JOIN 的關聯表） */
  function columnsOf(from, joins = []) {
    const t = T[from];
    if (!t) return [];
    const out = t.cols.map(([c, type, label]) => ({ key: c, label, type, table: from }));
    for (const [col, ref] of t.fk) {
      if (!joins.includes(col) || !T[ref]) continue;
      const fkLabel = (t.cols.find((x) => x[0] === col) || [])[2] || col;
      for (const [c, type, label] of T[ref].cols) out.push({ key: `${col}.${c}`, label: `${fkLabel}．${label}`, type, table: ref, via: col });
    }
    return out;
  }

  /** 輸出欄名（聚合）：avg(pts)、count(*) */
  const aggKey = (a) => `${a.fn}(${a.fn === 'count' && !a.col ? '*' : a.col})`;

  function cmp(a, b) { // 空白排最後；數字比大小；其他字串比
    if (blank(a) && blank(b)) return 0;
    if (blank(a)) return 1;
    if (blank(b)) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'boolean' || typeof b === 'boolean') return Number(a) - Number(b);
    return String(a).localeCompare(String(b), 'zh-Hant');
  }

  /** 條件判斷；值依欄位型別轉換（數字欄比數值、是非欄吃 是/否/true/false） */
  function test(v, op, raw, type) {
    if (op === 'empty') return blank(v);
    if (op === 'notempty') return !blank(v);
    if (blank(v)) return false;
    let x = raw;
    if (NUMERIC.includes(type)) { // 空白不能當 0（Number('') === 0 會讓「得分 ≥ 空白」變成全部符合）
      if (blank(raw) || String(raw).trim() === '') return false;
      x = Number(raw); v = Number(v); if (Number.isNaN(x)) return false;
    }
    else if (type === 'bool') { x = /^(1|true|是|y|yes|t)$/i.test(String(raw).trim()); v = v === true || v === 'TRUE'; }
    else { x = String(raw); v = String(v); }
    switch (op) {
      case '=': return typeof x === 'string' ? v.toLowerCase() === x.toLowerCase() : v === x;
      case '!=': return typeof x === 'string' ? v.toLowerCase() !== x.toLowerCase() : v !== x;
      case '>': return v > x;
      case '>=': return v >= x;
      case '<': return v < x;
      case '<=': return v <= x;
      case 'contains': return String(v).toLowerCase().includes(String(raw).toLowerCase());
      case 'starts': return String(v).toLowerCase().startsWith(String(raw).toLowerCase());
      default: return false;
    }
  }

  function aggregateRows(rows, a) {
    const vals = a.col ? rows.map((r) => r[a.col]).filter((v) => !blank(v)) : rows;
    const nums = vals.map(Number).filter((n) => !Number.isNaN(n));
    switch (a.fn) {
      case 'count': return vals.length;
      case 'countd': return new Set(vals.map(String)).size;
      case 'sum': return nums.reduce((s, n) => s + n, 0);
      case 'avg': return nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : null;
      case 'min': return vals.length ? vals.slice().sort(cmp)[0] : null;
      case 'max': return vals.length ? vals.slice().sort(cmp)[vals.length - 1] : null;
      default: return null;
    }
  }

  /**
   * 執行：getRows(table) 回傳該表的列（沒讀到回 []）
   * 回傳 { columns: [{ key, label, type }], rows, total（LIMIT 前）, scanned（主表列數） }
   */
  function run(spec, getRows) {
    const t = T[spec.from];
    if (!t) throw new Error('沒有這張表：' + spec.from);
    const joins = (spec.joins || []).filter((c) => t.fk.some((f) => f[0] === c));
    const cols = columnsOf(spec.from, joins);
    const colMap = new Map(cols.map((c) => [c.key, c]));
    // JOIN：參照表依參照欄建索引
    const idx = {};
    for (const col of joins) {
      const [, ref, refCol] = t.fk.find((f) => f[0] === col);
      const m = new Map();
      for (const r of getRows(ref) || []) m.set(String(r[refCol]), r);
      idx[col] = m;
    }
    const base = getRows(spec.from) || [];
    let rows = base.map((r) => {
      const o = Object.assign({}, r);
      for (const col of joins) {
        const hit = blank(r[col]) ? null : idx[col].get(String(r[col]));
        for (const [c] of T[t.fk.find((f) => f[0] === col)[1]].cols) o[`${col}.${c}`] = hit ? hit[c] : '';
      }
      return o;
    });
    // WHERE
    const where = (spec.where || []).filter((w) => colMap.has(w.col));
    if (where.length) {
      const ok = (r, w) => test(r[w.col], w.op, w.val, colMap.get(w.col).type);
      rows = rows.filter((r) => (spec.logic === 'or' ? where.some((w) => ok(r, w)) : where.every((w) => ok(r, w))));
    }
    let columns;
    const group = (spec.group || []).filter((g) => colMap.has(g));
    const aggs = (spec.aggs || []).filter((a) => a.fn === 'count' && !a.col || colMap.has(a.col));
    if (group.length || aggs.length) {
      // GROUP BY
      const buckets = new Map();
      for (const r of rows) {
        const k = JSON.stringify(group.map((g) => r[g]));
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(r);
      }
      if (!group.length && !buckets.size) buckets.set('[]', []);
      columns = group.map((g) => colMap.get(g)).concat(aggs.map((a) => ({
        key: aggKey(a), type: ['count', 'countd'].includes(a.fn) ? 'int' : a.fn === 'avg' ? 'num' : a.col ? colMap.get(a.col).type : 'int',
        label: `${FNS.find((f) => f[0] === a.fn)[1].split(' ').pop()}（${a.col ? colMap.get(a.col).label : '全部'}）`,
      })));
      rows = [...buckets.values()].map((list) => {
        const o = {};
        group.forEach((g) => { o[g] = list[0] ? list[0][g] : ''; });
        aggs.forEach((a) => { o[aggKey(a)] = aggregateRows(list, a); });
        return o;
      });
      // HAVING
      const outMap = new Map(columns.map((c) => [c.key, c]));
      const having = (spec.having || []).filter((h) => outMap.has(h.col));
      if (having.length) rows = rows.filter((r) => having.every((h) => test(r[h.col], h.op, h.val, outMap.get(h.col).type)));
    } else {
      const sel = (spec.select && spec.select.length ? spec.select : t.colNames).filter((c) => colMap.has(c));
      columns = sel.map((c) => colMap.get(c));
      rows = rows.map((r) => { const o = {}; sel.forEach((c) => { o[c] = r[c]; }); return o; });
    }
    // ORDER BY
    const outKeys = new Set(columns.map((c) => c.key));
    const order = (spec.order || []).filter((o) => outKeys.has(o.col));
    if (order.length) {
      rows.sort((a, b) => {
        for (const o of order) {
          const d = cmp(a[o.col], b[o.col]);
          if (d) return o.dir === 'desc' && !blank(a[o.col]) && !blank(b[o.col]) ? -d : d;
        }
        return 0;
      });
    }
    const total = rows.length;
    const limit = Number(spec.limit) > 0 ? Number(spec.limit) : null;
    if (limit) rows = rows.slice(0, limit);
    return { columns, rows, total, scanned: base.length };
  }

  /** 等價 SQL（顯示用） */
  function toSQL(spec, season) {
    const t = T[spec.from];
    if (!t) return '';
    const joins = (spec.joins || []).filter((c) => t.fk.some((f) => f[0] === c));
    const ref = (k) => (k.includes('.') ? `${alias(k.split('.')[0])}.${k.split('.')[1]}` : `t.${k}`);
    const lit = (v, type) => {
      if (NUMERIC.includes(type)) { // 數字欄的值不是數字（或空白）：網頁不會執行，SQL 也不要假裝成字串比較
        const s = String(v === null || v === undefined ? '' : v).trim();
        const n = Number(s);
        if (s !== '' && Number.isFinite(n)) return String(n);
        return `? /* ${s ? `「${s.replace(/\*\//g, '* /')}」不是數字` : '值空白'}，不會執行 */`;
      }
      return type === 'bool' ? (/^(1|true|是|y|yes|t)$/i.test(String(v).trim()) ? 'TRUE' : 'FALSE') : `'${String(v).replace(/'/g, "''")}'`;
    };
    const cols = columnsOf(spec.from, joins);
    const typeOf = (k) => (/^\w+\(/.test(k) ? 'num' : (cols.find((c) => c.key === k) || {}).type); // 聚合欄一律當數字
    const cond = (w, name) => {
      const x = name || ref(w.col);
      switch (w.op) {
        case 'empty': return `${x} IS NULL`;
        case 'notempty': return `${x} IS NOT NULL`;
        case 'contains': return `${x} LIKE '%${String(w.val).replace(/'/g, "''")}%'`;
        case 'starts': return `${x} LIKE '${String(w.val).replace(/'/g, "''")}%'`;
        default: return `${x} ${w.op === '!=' ? '<>' : w.op} ${lit(w.val, typeOf(w.col))}`;
      }
    };
    const group = spec.group || [], aggs = spec.aggs || [];
    const aggSQL = (a) => (a.fn === 'countd' ? `COUNT(DISTINCT ${ref(a.col)})` : `${a.fn.toUpperCase()}(${a.col ? ref(a.col) : '*'})`);
    const grouped = group.length || aggs.length;
    const sel = grouped ? group.map(ref).concat(aggs.map((a) => `${aggSQL(a)} AS "${aggKey(a)}"`))
      : (spec.select && spec.select.length ? spec.select : t.colNames).map(ref);
    const lines = [`SELECT ${sel.join(', ') || '*'}`, `FROM ${spec.from} AS t`];
    for (const col of joins) {
      const [, r, rc] = t.fk.find((f) => f[0] === col);
      lines.push(`LEFT JOIN ${r} AS ${alias(col)} ON t.${col} = ${alias(col)}.${rc}`);
    }
    // 依球季分段的表：網頁只讀所選球季，SQL 補上這個條件
    const user = (spec.where || []).map((w) => cond(w));
    const parts = season && t.season ? [`t.season_id = '${season}'`] : [];
    if (user.length) parts.push(user.length > 1 && spec.logic === 'or' ? `(${user.join(' OR ')})` : user.join(' AND '));
    if (parts.length) lines.push(`WHERE ${parts.join(' AND ')}`);
    if (group.length) lines.push(`GROUP BY ${group.map(ref).join(', ')}`);
    if (grouped && (spec.having || []).length) {
      lines.push(`HAVING ${spec.having.map((h) => {
        const a = aggs.find((x) => aggKey(x) === h.col);
        return cond(h, a ? aggSQL(a) : ref(h.col));
      }).join(' AND ')}`);
    }
    if ((spec.order || []).length) {
      lines.push(`ORDER BY ${spec.order.map((o) => {
        const a = aggs.find((x) => aggKey(x) === o.col);
        return `${a ? `"${aggKey(a)}"` : ref(o.col)} ${o.dir === 'desc' ? 'DESC' : 'ASC'}`;
      }).join(', ')}`);
    }
    if (Number(spec.limit) > 0) lines.push(`LIMIT ${Number(spec.limit)}`);
    return lines.join('\n') + ';';
  }

  /** CSV（UTF-8 BOM：Excel 直接開中文不會亂碼） */
  function toCSV(columns, rows, { header = 'label' } = {}) {
    const q = (v) => {
      if (blank(v)) return '';
      const s = typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [columns.map((c) => q(header === 'key' ? c.key : c.label)).join(',')];
    for (const r of rows) lines.push(columns.map((c) => q(r[c.key])).join(','));
    return '﻿' + lines.join('\r\n');
  }

  /** 範例查詢（一鍵套用） */
  const EXAMPLES = [
    { name: '單場 40 分以上', spec: { from: 'player_game_stats', joins: ['player_id', 'game_id', 'team_id'],
      select: ['game_id.game_date', 'player_id.first_name', 'player_id.last_name', 'team_id.abbr', 'pts', 'reb', 'ast', 'minutes'],
      where: [{ col: 'pts', op: '>=', val: '40' }], order: [{ col: 'pts', dir: 'desc' }], limit: 100 } },
    { name: '各隊出賽場數與總得分（GROUP BY）', spec: { from: 'player_game_stats', joins: ['team_id'],
      group: ['team_id.abbr'], aggs: [{ fn: 'countd', col: 'game_id' }, { fn: 'sum', col: 'pts' }],
      order: [{ col: 'sum(pts)', dir: 'desc' }], limit: 30 } },
    { name: '場均 25 分以上的球員（HAVING）', spec: { from: 'player_game_stats', joins: ['player_id'],
      where: [{ col: 'minutes', op: '>', val: '0' }],
      group: ['player_id', 'player_id.first_name', 'player_id.last_name'], aggs: [{ fn: 'count', col: 'game_id' }, { fn: 'avg', col: 'pts' }],
      having: [{ col: 'count(game_id)', op: '>=', val: '20' }, { col: 'avg(pts)', op: '>=', val: '25' }],
      order: [{ col: 'avg(pts)', dir: 'desc' }], limit: 50 } },
    { name: '技術犯規次數排行', spec: { from: 'discipline_events', joins: ['player_id'],
      where: [{ col: 'event_type', op: '=', val: 'technical' }, { col: 'rescinded', op: '=', val: 'false' }],
      group: ['player_id.first_name', 'player_id.last_name'], aggs: [{ fn: 'count' }],
      order: [{ col: 'count(*)', dir: 'desc' }], limit: 20 } },
    { name: '各隊薪資總和', spec: { from: 'contracts', joins: ['team_id'],
      group: ['team_id.abbr'], aggs: [{ fn: 'count', col: 'player_id' }, { fn: 'sum', col: 'salary' }, { fn: 'max', col: 'salary' }],
      order: [{ col: 'sum(salary)', dir: 'desc' }], limit: 30 } },
    { name: '目前缺陣的傷兵（回歸日空白）', spec: { from: 'injuries', joins: ['player_id'],
      select: ['player_id.first_name', 'player_id.last_name', 'reported_date', 'body_part', 'status'],
      where: [{ col: 'resolved_date', op: 'empty', val: '' }, { col: 'status', op: '=', val: 'out' }],
      order: [{ col: 'reported_date', dir: 'desc' }], limit: 100 } },
    { name: '延長賽的比賽', spec: { from: 'games', joins: ['home_team_id', 'away_team_id'],
      select: ['game_date', 'away_team_id.abbr', 'away_score', 'home_team_id.abbr', 'home_score', 'home_ot', 'game_type'],
      where: [{ col: 'home_ot', op: '>', val: '0' }], order: [{ col: 'game_date', dir: 'desc' }], limit: 100 } },
  ];

  /* ---------- 輸入檢查 ---------- */
  const OP_KEYS = OPS.map(([k]) => k);
  const FN_KEYS = FNS.map(([k]) => k);
  const NO_VALUE_OPS = ['empty', 'notempty'];

  /** LIMIT 欄位：空白或 0 = 全部；其他要是 0 以上的整數 -> { ok, value, message } */
  function parseLimit(raw) {
    const s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (s === '') return { ok: true, value: 0 };
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0) return { ok: false, value: null, message: `LIMIT 要是 0 以上的整數（0 或空白 = 全部），「${s}」不行` };
    return { ok: true, value: n };
  }

  /**
   * 條件的值合不合欄位型別（執行前檢查，不合就不執行）
   * 數字欄（含聚合欄）：要填數字、不能空白；文字欄空白 = 比對空字串，照舊允許
   * @returns {{ kind: 'where'|'having', i: number, message: string }[]}
   */
  function problems(spec) {
    const cols = columnsOf(spec.from, spec.joins || []);
    const label = (k) => (cols.find((c) => c.key === k) || {}).label || k;
    const typeOf = (k) => (/^\w+\(/.test(k) ? 'num' : (cols.find((c) => c.key === k) || {}).type);
    const out = [];
    [['where', 'WHERE'], ['having', 'HAVING']].forEach(([kind, name]) => (spec[kind] || []).forEach((w, i) => {
      if (NO_VALUE_OPS.includes(w.op) || !NUMERIC.includes(typeOf(w.col))) return;
      const s = String(w.val === null || w.val === undefined ? '' : w.val).trim();
      if (s === '') out.push({ kind, i, message: `${name} 第 ${i + 1} 個條件：「${label(w.col)}」是數字欄，值不能空白` });
      else if (Number.isNaN(Number(s)) || !Number.isFinite(Number(s))) out.push({ kind, i, message: `${name} 第 ${i + 1} 個條件：「${label(w.col)}」是數字欄，「${s}」不是數字` });
    }));
    return out;
  }

  /**
   * 網址 ?q= 解回來的查詢：可能是舊版格式、手改過、被截斷 -> 補齊欄位、拿掉不存在的東西
   * @returns {{ spec: object, dropped: string[] } | null}  from 不存在或根本不是物件 -> null（呼叫端改用範例）
   */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const t = T[raw.from];
    if (typeof raw.from !== 'string' || !t || !Object.prototype.hasOwnProperty.call(T, raw.from)) return null;
    const dropped = [];
    const arr = (v, name) => { if (v === undefined) return []; if (Array.isArray(v)) return v; dropped.push(name); return []; };
    const keep = (list, ok, name) => list.filter((x) => { const y = ok(x); if (!y) dropped.push(`${name}：${typeof x === 'object' ? JSON.stringify(x) : x}`); return y; });
    const str = (v) => (v === null || v === undefined ? '' : String(v));
    const fkCols = t.fk.map((f) => f[0]);
    const joins = [...new Set(keep(arr(raw.joins, 'JOIN'), (j) => typeof j === 'string' && fkCols.includes(j), 'JOIN'))];
    const keys = columnsOf(raw.from, joins).map((c) => c.key);
    const isCol = (k) => typeof k === 'string' && keys.includes(k);
    const obj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    const select = keep(arr(raw.select, 'SELECT'), isCol, 'SELECT');
    const where = keep(arr(raw.where, 'WHERE'), (w) => obj(w) && isCol(w.col) && OP_KEYS.includes(w.op), 'WHERE')
      .map((w) => ({ col: w.col, op: w.op, val: str(w.val) }));
    const group = keep(arr(raw.group, 'GROUP BY'), isCol, 'GROUP BY');
    const aggs = keep(arr(raw.aggs, '聚合'), (a) => obj(a) && FN_KEYS.includes(a.fn) && (a.fn === 'count' && (a.col === undefined || a.col === '') ? true : isCol(a.col)), '聚合')
      .map((a) => (a.fn === 'count' && !a.col ? { fn: 'count' } : { fn: a.fn, col: a.col }));
    const outKeys = group.concat(aggs.map(aggKey));
    const having = keep(arr(raw.having, 'HAVING'), (h) => obj(h) && outKeys.includes(h.col) && OP_KEYS.includes(h.op), 'HAVING')
      .map((h) => ({ col: h.col, op: h.op, val: str(h.val) }));
    const grouped = group.length || aggs.length;
    const order = keep(arr(raw.order, 'ORDER BY'), (o) => obj(o) && (grouped ? outKeys.includes(o.col) : isCol(o.col)), 'ORDER BY')
      .map((o) => ({ col: o.col, dir: o.dir === 'desc' ? 'desc' : 'asc' }));
    let limit = 100;
    if (raw.limit !== undefined) {
      const l = parseLimit(raw.limit);
      if (l.ok) limit = l.value; else dropped.push(`LIMIT：${raw.limit}`);
    }
    return { spec: { from: raw.from, joins, select, where, logic: raw.logic === 'or' ? 'or' : 'and', group, aggs, having, order, limit }, dropped };
  }

  NBA.query = { OPS, FNS, columnsOf, run, toSQL, toCSV, aggKey, EXAMPLES, alias, parseLimit, problems, normalize };
  if (typeof module !== 'undefined' && module.exports) module.exports = NBA.query;
})(typeof window !== 'undefined' ? window : globalThis);
