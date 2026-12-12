/*
 * NBA 資料整理系統 - 籃球動態（從 previews/basketball-motion.html 搬過來）
 *   NBA.motion.intro()  - 第一視角切入：進站開場（每個分頁工作階段只播一次，可跳過）
 *   NBA.motion.loader() - 弧線空心入網：等表載入時放在內容區
 * 不用外部套件；使用者系統設定「減少動態」時：不播開場、載入動畫停在一張靜態畫面
 * ui.js 會自動載入這個檔案，各頁不用另外加 <script>
 */
(function () {
  'use strict';
  const NBA = window.NBA = window.NBA || {};

  const ink = '#162c3a', orange = '#ea8241', paper = '#f5f3ee';
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (t) => Math.max(0, Math.min(1, t));
  const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
  const phase = (t, a, b) => ease((t - a) / (b - a));
  const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const store = {
    get: (s, k) => { try { return s.getItem(k) || ''; } catch (e) { return ''; } },
    set: (s, k, v) => { try { s.setItem(k, v); } catch (e) { /* 無痕模式 */ } },
  };

  /* =====================================================================
   * 第一視角切入（canvas，座標固定 800×500，依畫布大小縮放）
   * ===================================================================== */
  function createDrive(canvas) {
    const ctx = canvas.getContext('2d');
    function path(points, stroke, width, fill) {
      ctx.beginPath(); points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (fill) { ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    }
    function ellipse(x, y, rx, ry, fill) { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); }
    function curve(d, stroke, w, fill) { const p = new Path2D(d); if (fill) { ctx.fillStyle = fill; ctx.fill(p); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = w; ctx.stroke(p); } }
    // 細紋理先烤成圖，整段切入都跟著材質走
    function texture(width, height, paint) {
      const tile = document.createElement('canvas'); tile.width = width; tile.height = height;
      let seed = 8271; const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      paint(tile.getContext('2d'), rand); return tile;
    }
    const maple = texture(1536, 1536, (g, rand) => {
      g.fillStyle = '#bb926b'; g.fillRect(0, 0, 1536, 1536);
      for (let x = 0; x < 1536; x += 11) {
        for (let y = -150 * rand(); y < 1536;) {
          const h = 80 + rand() * 140, v = rand() * 13;
          g.fillStyle = 'hsl(' + (34 + rand() * 4) + ' 46% ' + (62 + v) + '%)'; g.fillRect(x + 0.4, y + 0.65, 10.6, h - 0.5);
          for (let n = 0; n < 8; n++) {
            const gx = x + 1 + rand() * 9, gy = y + h * rand(), len = (y + h - gy) * rand();
            g.beginPath(); g.moveTo(gx, gy); g.quadraticCurveTo(gx + 0.8, gy + len * 0.6, gx - 0.2, gy + len);
            g.strokeStyle = n % 3 ? 'rgba(118,72,32,.16)' : 'rgba(255,246,214,.38)'; g.lineWidth = 0.35 + rand() * 0.55; g.stroke();
          }
          y += h;
        }
      }
    });
    const leather = texture(240, 240, (g, rand) => {
      g.fillStyle = '#cd672b'; g.fillRect(0, 0, 240, 240);
      for (let row = -1; row < 94; row++) for (let col = -1; col < 94; col++) {
        const x = (col + (row & 1) * 0.5) * 2.65 + rand() * 0.65, y = row * 2.65 + rand() * 0.75;
        g.fillStyle = 'rgba(88,40,18,' + (0.18 + rand() * 0.27) + ')'; g.beginPath(); g.ellipse(x, y, 1.03, 0.82, rand(), 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,188,108,.55)'; g.fillRect(x - 0.7, y - 0.65, 0.95, 0.52);
      }
    });
    // 速度變化做積分，鏡頭在踩煞車時保持連續
    function ramp(t, a, b) { const u = clamp((t - a) / (b - a)); return (b - a) * u * u / 2 + Math.max(0, t - b); }
    function camera(t) {
      const plant = phase(t, 0.125, 0.206) - phase(t, 0.21, 0.31);
      const run = 1 - phase(t, 0.82, 0.91);
      // 起步就是斜向右的跑動中；右腳踩住時只煞住橫向，接著往左換手仍在前進
      const rightTravel = 12 * (t - ramp(t, 0.153, 0.216));
      const eyeX = -1.72 + rightTravel - 1.334 * phase(t, 0.198, 0.366) + 0.38 * phase(t, 0.52, 0.84);
      const approach = Math.max(0, 1 - t / 0.43);
      const eyeZ = -5.19 + 12.7 * (t - ramp(t, 0.78, 0.89)) - 1.7 * approach * approach;
      const bob = Math.sin((t - 0.13) * Math.PI * 10) * run;
      const eyeY = 1.53 - 0.32 * (phase(t, 0.145, 0.233) - phase(t, 0.32, 0.46)) + 0.048 * bob - 0.12 * (phase(t, 0.54, 0.65) - phase(t, 0.73, 0.83)) + 0.11 * phase(t, 0.76, 0.88);
      const horizon = 187 + 12 * plant - 7 * bob;
      const aim = -64 * (1 - phase(t, 0.18, 0.28)) + 32 * (phase(t, 0.20, 0.31) - phase(t, 0.35, 0.50)) - 22 * phase(t, 0.47, 0.72);
      const project = (x, y, z) => { const k = 500 / Math.max(0.16, z - eyeZ); return [400 + aim + (x - eyeX) * k, horizon + (eyeY - y) * k]; };
      const roll = 0.022 * (1 - phase(t, 0.18, 0.24)) - 0.039 * (phase(t, 0.20, 0.30) - phase(t, 0.35, 0.49)) + 0.009 * (phase(t, 0.59, 0.71) - phase(t, 0.77, 0.87));
      return { eyeZ, project, roll, eyeX, eyeY, horizon };
    }
    function drawCourt({ eyeZ, project, eyeX, eyeY, horizon }) {
      const line = (arr, color, w) => path(arr.map(([x, z]) => project(x, 0, z)), color, w);
      const wall = ctx.createLinearGradient(0, 0, 0, 225); wall.addColorStop(0, '#081722'); wall.addColorStop(0.44, '#223542'); wall.addColorStop(1, '#435965');
      ctx.fillStyle = wall; ctx.fillRect(-45, -45, 890, 590);
      const backFloor = project(0, 0, 20)[1];
      // 後方看台與一排場館燈
      const crowd = ['#526773', '#334c5a', '#786959', '#84918c', '#445b64', '#bb9b77', '#425a64'];
      for (let row = 0; row < 6; row++) {
        const y = backFloor - 18 - row * 13; path([[-40, y + 5], [840, y + 5]], '#243943', 4);
        for (let seat = -3; seat < 62; seat++) {
          const hash = Math.abs(seat * 73 + row * 137 + seat * row * 11), x = seat * 15 + (row % 2) * 6 - eyeX * 8;
          if (hash % 9 === 0 || ((seat + 3) % 19 < 2)) continue;
          const jitter = Math.sin(hash) * 2.3, head = y - 4 + (hash % 4) * 0.6;
          ellipse(x + jitter, head, 1.8, 2.3, crowd[hash % crowd.length]); ellipse(x + jitter, y + 1.2, 3.5, 2.7, crowd[(hash + 2) % crowd.length]);
        }
      }
      ctx.fillStyle = '#142b36'; ctx.fillRect(-44, backFloor - 13, 890, 13);
      for (let i = -1; i < 9; i++) {
        const x = 44 + i * 116 - eyeX * 6;
        path([[x - 58, 15], [x, 37], [x + 58, 15], [x + 116, 37]], '#354650', 2);
        path([[x - 58, 15], [x + 116, 15]], '#394b55', 1);
        const glow = ctx.createRadialGradient(x + 15, 39, 1, x + 15, 39, 58); glow.addColorStop(0, 'rgba(244,239,204,.24)'); glow.addColorStop(1, 'rgba(210,232,240,0)');
        ctx.fillStyle = glow; ctx.fillRect(x - 44, -19, 118, 116);
        for (let lamp = 0; lamp < 4; lamp++) path([[x + lamp * 8, 39], [x + lamp * 8 + 5, 39]], '#fff4d4', 2.7);
        path([[x - 12, backFloor - 10], [x + 68, backFloor - 10]], i % 3 ? '#437074' : '#b28156', 2);
      }
      // 地板一條條橫向投影，木板接縫留在球場座標
      ctx.fillStyle = '#cda982'; ctx.fillRect(-45, backFloor, 890, 550);
      for (let y = backFloor; y < 546; y += 2) {
        const z = eyeZ + 500 * eyeY / (y + 0.5 - horizon), zNext = eyeZ + 500 * eyeY / (y + 2.5 - horizon);
        const sampleY = (20 - z) * 1536 / 27, sampleH = (z - zNext) * 1536 / 27;
        const left = project(-16, 0, z)[0], right = project(16, 0, z)[0];
        ctx.drawImage(maple, 0, Math.max(0, sampleY), 1536, Math.max(0.12, sampleH), left, y, right - left, 2.1);
      }
      const polish = ctx.createLinearGradient(0, backFloor, 0, 495);
      polish.addColorStop(0, 'rgba(26,52,61,.36)'); polish.addColorStop(0.17, 'rgba(255,239,203,.23)'); polish.addColorStop(0.6, 'rgba(255,236,203,.06)'); polish.addColorStop(1, 'rgba(89,57,36,.12)');
      ctx.fillStyle = polish; ctx.fillRect(-45, backFloor, 890, 550);
      const markings = '#f7eddb';
      path([[-2.45, 6], [-2.45, 12], [2.45, 12], [2.45, 6]].map(([x, z]) => project(x, 0, z)), null, 0, 'rgba(49,77,79,.76)');
      line([[-7.5, eyeZ + 0.8], [-7.5, 12], [7.5, 12], [7.5, eyeZ + 0.8]], markings, 2.5);
      line([[-2.45, 12], [-2.45, 6], [2.45, 6], [2.45, 12]], markings, 2.6);
      const arc = (cx, cz, r, a, b) => Array.from({ length: 65 }, (_, i) => { const ang = mix(a, b, i / 64); return [cx + r * Math.cos(ang), cz + r * Math.sin(ang)]; });
      // 固定的中圈讓起跑與斜向移動看得出來
      const halfCourt = 12 - 14.33;
      if (eyeZ < halfCourt + 1.84) {
        const circle = arc(0, halfCourt, 1.83, 0, 2 * Math.PI);
        path(circle.map(([x, z]) => project(x, 0, z)), null, 0, 'rgba(48,83,83,.19)');
        line(circle, markings, 2.6);
        line(arc(0, halfCourt, 1.73, 0, 2 * Math.PI), 'rgba(46,72,73,.55)', 1.5);
        line([[-7.5, halfCourt], [7.5, halfCourt]], markings, 2.8);
      }
      if (eyeZ < -0.6) {
        line([[-7.5, -2.33], [7.5, -2.33]], markings, 2.3);
        line(arc(0, -2.33, 1.83, 0, Math.PI * 2), markings, 2.1);
      }
      line(arc(0, 6, 1.8, Math.PI, 2 * Math.PI), markings, 2);
      line(arc(0, 10.55, 1.25, Math.PI, 2 * Math.PI), markings, 1.6);
      for (const side of [-1, 1]) for (const z of [7.2, 8.1, 9, 10.1]) line([[side * 2.45, z], [side * 2.62, z]], markings, 1.4);
      line(arc(0, 10.5, 6.7, Math.PI, 2 * Math.PI), markings, 2.4);
      const [bx, by] = project(0, 3.75, 11), s = 500 / (11 - eyeZ); ctx.save(); ctx.translate(bx, by); ctx.scale(s, s);
      const base = project(0, 0, 13.4), mastTop = project(0, 3.55, 13.4);
      path([[0, 0.58], [(mastTop[0] - bx) / s, (mastTop[1] - by) / s], [(base[0] - bx) / s, (base[1] - by) / s]], '#354c54', 0.14);
      ctx.fillStyle = '#2b4249'; ctx.fillRect((base[0] - bx) / s - 0.26, (base[1] - by) / s - 0.88, 0.52, 0.88);
      path([[-0.96, -0.08], [0.96, -0.08], [0.96, 1.02], [-0.96, 1.02]], '#d9e6e3', 0.053, 'rgba(142,185,188,.36)');
      path([[-0.83, 0.58], [-0.43, 0.04], [-0.28, 0.04], [-0.70, 0.58]], null, 0, 'rgba(225,245,245,.16)');
      path([[-0.28, 0.46], [0.28, 0.46], [0.28, 0.82], [-0.28, 0.82], [-0.28, 0.46]], '#f4eee2', 0.045);
      path([[-0.28, 0.86], [-0.15, 1.18], [0.15, 1.18], [0.28, 0.86]], '#e9efe6', 0.032);
      for (let i = 0; i < 6; i++) { const x = -0.26 + i * 0.104; path([[x, 0.86], [x * 0.80 + 0.035, 1.02], [x * 0.59, 1.20]], '#ede7d0', 0.018); path([[x, 0.86], [x * 0.80 - 0.035, 1.02], [x * 0.59, 1.20]], '#d2dace', 0.014); }
      ctx.beginPath(); ctx.ellipse(0, 0.84, 0.30, 0.046, 0, 0, Math.PI * 2); ctx.strokeStyle = '#ef8240'; ctx.lineWidth = 0.053; ctx.stroke(); ctx.restore();
    }
    // 分段的漸細肢體，肩、肘、腕可以各自轉
    function limb(a, b, r1, r2, color) {
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
      const length = Math.max(r1, r2), sign = nx * 0.6 + ny < 0 ? 1 : -1;
      ctx.save(); ctx.translate(...a); ctx.transform(dx / l, dy / l, nx, ny, 0, 0);
      ctx.beginPath(); ctx.moveTo(0, -r1);
      ctx.bezierCurveTo(l * 0.27, -r1 * 1.13, l * 0.69, -r2 * 1.22, l, -r2);
      ctx.arc(l, 0, r2, -Math.PI / 2, Math.PI / 2);
      ctx.bezierCurveTo(l * 0.58, r2 * 1.16, l * 0.31, r1 * 1.09, 0, r1);
      ctx.arc(0, 0, r1, Math.PI / 2, Math.PI * 1.5); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
      if (length > 2) {
        const shade = ctx.createLinearGradient(0, sign * length, 0, -sign * length);
        shade.addColorStop(0, 'rgba(255,223,185,.16)'); shade.addColorStop(0.27, 'rgba(255,219,176,.25)'); shade.addColorStop(0.57, 'rgba(109,74,57,.04)'); shade.addColorStop(1, 'rgba(37,29,32,.41)');
        ctx.fillStyle = shade; ctx.fill();
      }
      ctx.restore();
    }
    function defender(t, { project, eyeZ }, help) {
      const recover = phase(t, 0.32, 0.43);
      // 一次動一隻腳；髖部跟著兩腳中點，踩住的那隻鞋不會滑
      const lead = phase(t, 0.176, 0.258), trail = phase(t, 0.224, 0.303);
      const leadTravel = 0.97 * lead, trailTravel = 0.97 * trail;
      const centerTravel = (leadTravel + trailTravel) / 2;
      const slide = phase(t, 0.425, 0.735), contest = phase(t, 0.55, 0.755);
      // 低位協防者一邊往籃下退、一邊從側面靠過來
      const x = help ? mix(-3.75, -1.46, slide) : -0.31 + centerTravel - 0.32 * recover;
      const z = help ? 5.12 + 0.72 * slide : -0.06 + 0.25 * recover;
      const depth = z - eyeZ;
      if (depth < 0.23) return;
      const [px, py] = project(x, 0, z), s = 5 / depth;
      if (px + 135 * s < 0 || px - 135 * s > 800) return;
      const bite = phase(t, 0.148, 0.213) - phase(t, 0.265, 0.34);
      const load = help ? Math.sin(slide * Math.PI) : bite + 0.55 * Math.sin(recover * Math.PI);
      const turn = help ? contest : recover;
      const shift = help ? 7 * load : 7 * bite - 15 * recover;
      const skin = help ? '#79523f' : '#ad7859', shade = help ? '#52392f' : '#78503d', lit = help ? '#9e7352' : '#ca936f';
      ctx.save(); ctx.translate(px, py); ctx.scale(s * (help ? 0.72 + 0.12 * slide : 0.93), s);
      ctx.save(); ctx.scale(1, 0.15);
      const shadow = ctx.createRadialGradient(3, 0, 5, 5, 0, 68); shadow.addColorStop(0, 'rgba(47,37,34,.35)'); shadow.addColorStop(1, 'rgba(47,37,34,0)'); ellipse(5, 0, 68, 61, shadow); ctx.restore();
      const hips = [shift, -86 + load * 5];
      for (const side of [-1, 1]) {
        const stepping = side > 0 ? lead : trail;
        const lift = help ? Math.sin((side < 0 ? turn : slide) * Math.PI) : Math.sin(stepping * Math.PI);
        const offset = help ? side * 6 * lift + shift * 0.3 : ((side > 0 ? leadTravel : trailTravel) - centerTravel) * 100 / 0.93;
        const stance = help ? 42 : mix(32, 39, trail);
        const foot = [side * stance + offset, -4 - (help ? 7 : 4) * lift], knee = [side * 36 + shift * 0.9 + offset * 0.45, -46 + load * 7];
        limb([hips[0] + side * 13, hips[1] + 1], knee, 11, 7.9, skin);
        limb(knee, [foot[0] - side * 2, foot[1] - 9], 7.6, 3.9, side < 0 ? shade : skin);
        limb([foot[0] - side * 4, foot[1] - 18], [foot[0], foot[1] - 3], 5.1, 4.6, '#eae7db');
        ctx.save(); ctx.translate(...foot); ctx.scale(side, 1);
        curve('M-6 -5 Q0 -9 5 -6 L9 -3 Q17 -3 20 1 Q22 5 16 5 L-6 5 Q-8 2 -6 -5Z', null, 0, '#263a46');
        path([[-5, 4], [17, 4], [20, 3]], '#eeece0', 1.7);
        curve('M-5 -4 Q-1 -5 2 -1 L9 1 L15 1 M1 -3 L6 -5 M3 -2 L8 -4 M5 -1 L10 -3', '#abc0bc', 0.8);
        path([[-6, 2], [-1, 2], [2, 3]], '#d28d4e', 1.4); ctx.restore();
      }
      ctx.translate(shift, load * 5);
      curve('M-22 -102 Q0 -98 22 -102 L27 -77 L6 -73 L0 -83 L-5 -74 L-27 -77Z', null, 0, '#263d47');
      path([[-23, -98], [-26, -80], [-8, -77]], '#e8dfc8', 1.6); path([[23, -96], [25, -80], [8, -77]], '#d4894c', 1.8);
      ctx.translate(0, -93); ctx.rotate(help ? 0.08 + 0.19 * turn : -0.04 + 0.17 * bite - 0.16 * turn); ctx.translate(0, 93);
      const shoulders = [[-20, -146], [20, -146]];
      for (const side of [-1, 1]) {
        const handUp = help && side > 0 ? contest : 0;
        const reach = !help && side < 0 ? recover : 0;
        const farArm = help && side < 0 ? 0.63 : 1;
        const elbow = [side * (38 + 8 * reach + 12 * handUp) * farArm, -127 - 12 * handUp + 7 * load];
        const wrist = [side * (63 + 17 * reach + 27 * handUp) * farArm, -133 - 22 * handUp + 9 * load + 8 * reach];
        const sh = shoulders[side < 0 ? 0 : 1];
        limb(sh, elbow, 8.3, 5.9, skin); limb(elbow, wrist, 6.2, 3.5, side < 0 ? shade : skin);
        const palm = [wrist[0] + side * 5, wrist[1] - 2 - 5 * handUp];
        limb(wrist, palm, 3.6, 4.1, skin);
        for (let i = 0; i < 4; i++) {
          const base = [palm[0] + side * (1 - i * 0.25), palm[1] - 2 + i * 1.3];
          limb(base, [base[0] + side * (5.4 + i * 0.6) * (1 - 0.55 * handUp), base[1] - 2.5 + i * 0.95 - 7 * handUp], 1, 0.55, lit);
        }
      }
      // 客場米白球衣：陰影皺褶與雙滾邊在擦肩而過時仍看得清楚
      const fabric = ctx.createLinearGradient(-28, -130, 25, -121);
      fabric.addColorStop(0, '#a3b0aa'); fabric.addColorStop(0.32, '#dfdfcd'); fabric.addColorStop(0.65, '#f4ecd6'); fabric.addColorStop(1, '#b8beb1');
      curve('M-8 -157 L-17 -156 Q-18 -142 -27 -138 Q-23 -121 -22 -100 Q-3 -96 23 -100 Q20 -119 26 -139 Q17 -144 17 -156 L8 -158 Q2 -150 -8 -157Z', null, 0, fabric);
      curve('M-16 -155 Q-17 -144 -25 -138 M17 -155 Q18 -143 25 -139 M-9 -157 Q0 -144 10 -157', '#25444a', 2.3);
      curve('M-22 -132 Q-18 -120 -19 -102 M-14 -104 Q-5 -108 4 -107 M11 -115 L19 -119', '#acb1a2', 1.3);
      curve('M-20 -139 Q-14 -134 -14 -125 L-18 -109 L-21 -103 Q-18 -125 -22 -132Z', null, 0, 'rgba(78,95,87,.20)');
      curve('M14 -137 Q11 -127 15 -122 L9 -114 Q18 -119 19 -125Z', null, 0, 'rgba(92,102,92,.17)');
      curve('M-16 -153 Q-19 -141 -24 -137 M15 -153 Q19 -143 22 -139', '#eeac6f', 0.85);
      for (let row = 0; row < 12; row++) for (let col = 0; col < 3; col++) ellipse(-19 + col * 1.35 + (row % 2) * 0.55, -132 + row * 2.1, 0.34, 0.46, 'rgba(61,80,74,.38)');
      path([[12, -143], [16, -143], [16, -138], [14, -136], [12, -138]], null, 0, '#b67448');
      path([[-21, -99], [-1, -98], [19, -100]], '#bf804c', 1.5);
      ctx.textAlign = 'center'; ctx.fillStyle = '#283e43'; ctx.font = 'bold 5px Arial'; ctx.fillText('ATHLETICS', 0, -136);
      ctx.font = 'bold 17px Impact,Arial'; ctx.fillText(help ? '32' : '24', 0, -117);
      ctx.translate(help ? 4 + 3 * turn : -4 * turn, 0);
      limb([0, -162], [1, -155], 5.6, 5, shade);
      const face = ctx.createLinearGradient(-10, -182, 12, -166); face.addColorStop(0, lit); face.addColorStop(0.48, skin); face.addColorStop(1, shade);
      curve('M-10 -176 Q-10 -188 0 -188 Q12 -189 12 -177 L10 -165 L6 -160 L0 -159 L-7 -164Z', null, 0, face);
      curve('M-9 -175 Q-12 -180 -9 -186 Q-3 -194 7 -189 Q15 -187 13 -178 L10 -175 L8 -183 Q2 -179 -6 -182 L-8 -173Z', null, 0, '#292927');
      ellipse(-10, -172, 2.7, 3.6, skin); ellipse(11, -172, 2.2, 3.3, shade);
      curve('M-11 -173 Q-9 -176 -9 -171 M-7 -171 L-4 -169 L-7 -166 M4 -170 Q7 -173 10 -172', shade, 0.65);
      curve('M-6 -175 Q-4 -176 -2 -175 M3 -175 Q5 -176 7 -175', '#c6b69d', 0.85);
      ellipse(-3.7, -175, 0.67, 0.75, '#302b28'); ellipse(5.1, -175, 0.68, 0.76, '#302b28');
      curve('M-4 -182 Q.5 -184 5 -183 M-6 -169 L-4 -168 M-.9 -171 L-.3 -174', lit, 0.55);
      for (let i = 0; i < 8; i++) { const x = -8 + i * 2.3; curve('M' + x + ' -185 q1.3 -2.2 3.1 -1.9', '#413d34', 0.7); }
      path([[-7, -176], [-3, -177]], '#49382e', 1.3); path([[3, -177], [8, -177]], '#49382e', 1.3);
      path([[1, -175], [0, -170], [2, -169]], shade, 0.85); path([[-3, -165], [4, -165.3]], shade, 0.9);
      if (help) curve('M-8 -168 Q0 -159 10 -168 L7 -162 L2 -159 L-5 -162Z', null, 0, '#473c33');
      ctx.restore();
    }
    function foregroundBall(x, y, r, rot) {
      ctx.save(); ctx.translate(x, y); ctx.scale(r / 45, r / 45); ctx.beginPath(); ctx.arc(0, 0, 45, 0, Math.PI * 2); ctx.clip();
      ctx.save(); ctx.rotate(rot); ctx.drawImage(leather, -46, -46, 92, 92);
      const grooves = 'M-47 -4 Q-6 8 47 0 M-7 -48 Q9 -2 1 47 M-35 -33 Q6 -7 -34 34 M31 -36 Q-5 -3 36 31';
      curve(grooves, '#e18c48', 3.7); curve(grooves, '#4a3228', 2.3); curve(grooves, '#302925', 0.85); ctx.restore();
      const light = ctx.createRadialGradient(-18, -22, 2, 0, 1, 48);
      light.addColorStop(0, 'rgba(255,220,161,.57)'); light.addColorStop(0.44, 'rgba(255,173,94,.15)'); light.addColorStop(0.76, 'rgba(65,39,32,.14)'); light.addColorStop(1, 'rgba(32,24,28,.60)');
      ellipse(0, 0, 46, 46, light); ctx.restore();
    }
    return function draw(t) {
      // 全螢幕時畫素很多：裝置像素比最多 1.5，維持流暢
      const rect = canvas.getBoundingClientRect(), scale = Math.min(1.5, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(rect.width * scale)), h = Math.max(1, Math.round(rect.height * scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.setTransform(w / 800, 0, 0, h / 500, 0, 0); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const cam = camera(t);
      ctx.save(); ctx.translate(400, 250); ctx.rotate(cam.roll); ctx.translate(-400, -250);
      drawCourt(cam); defender(t, cam, true); defender(t, cam, false); ctx.restore();
      const cross = phase(t, 0.202, 0.326), sweep = phase(t, 0.595, 0.754), secure = phase(t, 0.67, 0.765);
      const bx = 574 + 53 * (phase(t, 0, 0.15) - phase(t, 0.201, 0.30)) - 353 * cross + 333 * sweep;
      // 球在往下推的時候離手，反彈進另一隻手
      const bounce = (a, impact, b) => (t < a || t > b ? 0 : t < impact ? Math.pow((t - a) / (impact - a), 1.9) : Math.pow(1 - (t - impact) / (b - impact), 1.9));
      const low = bounce(-0.105, 0.025, 0.149) + bounce(0.162, 0.259, 0.333) + bounce(0.388, 0.545, 0.62);
      const dip = phase(t, 0.53, 0.617) - phase(t, 0.718, 0.808);
      const by = 356 + 113 * low + 53 * dip + 18 * Math.sin(Math.PI * sweep) - 10 * secure + 6 * Math.sin(t * 19) * (1 - secure);
      const radius = 47 - 21 * low + 5 * secure;
      const right = 1 - phase(t, 0.181, 0.242), left = phase(t, 0.256, 0.329);
      const protect = phase(t, 0.54, 0.65) - phase(t, 0.77, 0.86);
      function hand(side, active) {
        const sprintSwing = side < 0 ? (1 - phase(t, 0.13, 0.24)) * Math.sin(t * Math.PI * 10 + 0.6) : 0;
        const home = side === 1 ? 764 : 36 + 22 * sprintSwing;
        const hx = mix(home, bx + side * radius * mix(0.78, 0.90, secure), active) - side * 12 * protect * (1 - active);
        const contactY = by + radius * mix(-0.36, side > 0 ? 0.34 : -0.17, secure) - 77 * low;
        const hy = mix(511 - 45 * protect - 30 * sprintSwing, contactY, active);
        ctx.save(); ctx.translate(hx, hy); ctx.scale(side, 1);
        const wrist = [26, 27], elbow = [Math.max(58, (side === 1 ? 840 - hx : hx + 40) * 0.66), Math.max(85, (542 - hy) * 0.68)];
        const base = [side === 1 ? 852 - hx : hx + 52, 550 - hy];
        limb(elbow, base, 23, 32, '#263d47'); limb(wrist, elbow, 12, 21, '#a57050');
        const band = [mix(wrist[0], elbow[0], 0.13), mix(wrist[1], elbow[1], 0.13)];
        const angle = Math.atan2(elbow[1] - wrist[1], elbow[0] - wrist[0]);
        ctx.save(); ctx.translate(...band); ctx.rotate(angle);
        const weave = ctx.createLinearGradient(0, -12, 0, 12); weave.addColorStop(0, '#e9dec8'); weave.addColorStop(0.4, '#fff0d3'); weave.addColorStop(1, '#ae9f89');
        path([[-4, -12.5], [5, -13.5], [5, 13.5], [-4, 12.5]], null, 0, weave);
        for (let i = -2; i < 5; i += 2) path([[i, -12], [i, 12]], 'rgba(131,122,102,.36)', 0.65); ctx.restore();
        curve('M32 28 Q23 17 16 7 Q11 0 1 -3 L-9 -3 Q-15 -3 -16 0 Q-15 3 -9 4 L-3 5 L-13 12 Q-14 15 -10 16 L1 12 Q4 18 13 22 L22 34Z', null, 0, '#bd8862');
        for (let j = 0; j < 4; j++) curve('M' + (1 + j * 1.7) + ' ' + (-3 + j * 3.3) + ' Q-5 ' + (-8 + j * 3.8) + ' ' + (-13 - j * 1.5) + ' ' + (-8 + j * 4.3) + ' l-4 2', j === 0 ? '#d29c73' : '#be8966', 2.8);
        curve('M23 23 Q15 15 9 13 M17 18 Q13 11 8 9 M-2 7 l-3 2', 'rgba(107,65,49,.45)', 0.9);
        curve('M20 15 Q16 6 9 3 M4 -1 l-4 -2', 'rgba(248,189,141,.7)', 1.2);
        ctx.restore();
      }
      foregroundBall(bx, by, radius, 0.2 + Math.min(t, 0.754) * 7 - cross * 4);
      hand(1, right * (1 - 0.6 * low) + secure);
      hand(-1, left * (1 - 0.64 * low));
      const vignette = ctx.createRadialGradient(391, 231, 181, 399, 230, 494);
      vignette.addColorStop(0, 'rgba(14,27,33,0)'); vignette.addColorStop(1, 'rgba(14,27,33,.23)');
      ctx.fillStyle = vignette; ctx.fillRect(0, 0, 800, 500);
      // 結尾淡到紙白（跟網頁底色一樣），標題卡改用 HTML 疊在上面，窄螢幕也不會被裁掉
      const fade = phase(t, 0.868, 0.963);
      if (fade > 0) { ctx.globalAlpha = fade; ctx.fillStyle = paper; ctx.fillRect(0, 0, 800, 500); ctx.globalAlpha = 1; }
    };
  }

  /* ---------- 開場 ---------- */
  const INTRO_SECONDS = 3.0;
  const introOff = () => store.get(localStorage, 'nba.noIntro') === '1';
  /** 這次要不要播：沒關掉、沒設定減少動態、這個分頁還沒播過 */
  const shouldIntro = () => !introOff() && !reduced() && store.get(sessionStorage, 'nba.introSeen') !== '1';
  function setIntroOff(off) { store.set(localStorage, 'nba.noIntro', off ? '1' : ''); }

  /**
   * 第一視角切入，播完淡出露出底下的頁面
   * @param {{title?:string, eyebrow?:string, force?:boolean}} o
   * @returns {Promise<void>} 播完或被跳過時 resolve
   */
  function intro(o = {}) {
    if (!o.force && !shouldIntro()) return Promise.resolve();
    store.set(sessionStorage, 'nba.introSeen', '1');
    const esc = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const box = document.createElement('div');
    box.className = 'intro';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', '開場動畫：第一視角快攻切入，換手過人後低掃合球');
    box.innerHTML = `<canvas class="intro-cv" width="800" height="500"></canvas>
      <div class="intro-title"><span class="intro-eb">${esc(o.eyebrow)}</span><b>${esc(o.title)}</b><small>NBA 資料整理系統</small></div>
      <button type="button" class="intro-skip">跳過 ›</button>`;
    document.body.appendChild(box);
    document.documentElement.classList.add('intro-on');
    const canvas = box.querySelector('canvas');
    let draw;
    try { draw = createDrive(canvas); } catch (e) { box.remove(); document.documentElement.classList.remove('intro-on'); return Promise.resolve(); }
    return new Promise((resolve) => {
      let frame = 0, start = 0, done = false, holdTimer = 0;
      function finish() {
        if (done) return; done = true;
        cancelAnimationFrame(frame); clearTimeout(holdTimer);
        document.removeEventListener('keydown', onKey);
        box.classList.add('out');
        document.documentElement.classList.remove('intro-on');
        setTimeout(() => { box.remove(); resolve(); }, 420);
      }
      function onKey(e) { if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); finish(); } }
      document.addEventListener('keydown', onKey);
      box.addEventListener('click', finish);
      function tick(now) {
        if (!start) start = now;
        const t = clamp((now - start) / 1000 / INTRO_SECONDS);
        draw(t);
        if (t > 0.86) box.classList.add('fading'); // 背景跟畫面一起轉成紙白
        if (t > 0.9) box.classList.add('titled');
        if (t >= 1) { holdTimer = setTimeout(finish, 650); return; } // 標題停一下再淡出
        frame = requestAnimationFrame(tick);
      }
      draw(0);
      frame = requestAnimationFrame(tick);
      // 分頁在背景時 requestAnimationFrame 會暫停；直接收掉，回來時不用再看
      document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); }, { once: true });
    });
  }

  /* =====================================================================
   * 弧線空心入網（SVG，球與球網每格重算）
   * ===================================================================== */
  let uid = 0;
  function swishSvg(id) {
    return `<svg viewBox="0 0 340 194" role="img" aria-label="載入中：球從斜前方飛進籃框，球網拉長後回彈">
      <defs>
        <radialGradient id="${id}-leather" cx="32%" cy="25%" r="80%">
          <stop stop-color="#ffb567"/><stop offset=".48" stop-color="#e98239"/><stop offset=".81" stop-color="#c15a29"/><stop offset="1" stop-color="#873d25"/>
        </radialGradient>
        <pattern id="${id}-grain" width="1.7" height="1.7" patternUnits="userSpaceOnUse"><circle cx=".5" cy=".7" r=".25" fill="#60351f" opacity=".46"/></pattern>
        <linearGradient id="${id}-glass" x1="0" y1="0" x2="1" y2="1">
          <stop stop-color="#d8e6e5" stop-opacity=".72"/><stop offset=".36" stop-color="#b4cbd0" stop-opacity=".56"/>
          <stop offset=".74" stop-color="#e2edeb" stop-opacity=".82"/><stop offset="1" stop-color="#a2bbc0" stop-opacity=".7"/>
        </linearGradient>
        <linearGradient id="${id}-pad" x2="0" y2="1"><stop stop-color="#516371"/><stop offset=".30" stop-color="#32444e"/><stop offset="1" stop-color="#1e303b"/></linearGradient>
        <linearGradient id="${id}-rim" x1="0" y1="0" x2="0" y2="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(0 110) scale(1 8)">
          <stop stop-color="#a44b20"/><stop offset=".55" stop-color="#f39242"/><stop offset="1" stop-color="#bd5423"/>
        </linearGradient>
        <clipPath id="${id}-clip"><circle r="11"/></clipPath>
      </defs>
      <g stroke-linejoin="round" stroke-linecap="round">
        <path d="m260 96 48-23 24 4 -1 6 -23-3 -46 24z" fill="#71878d"/>
        <path d="m292 83 11 9 24-13m-24 13 -40 15" fill="none" stroke="#82969b" stroke-width="3.4"/>
        <g transform="matrix(1.94 .212 0 2.15 257.5 106)">
          <path d="M-36 -36l1.3 -1.1h72l-1.3 1.1zM36 -36l1.3 -1.1v42l-1.3 1.1z" fill="#70858b"/>
          <rect x="-36" y="-36" width="72" height="42" fill="url(#${id}-glass)" stroke="#73888e" stroke-width=".7"/>
          <path d="M-35 -34h13l-13 16zM-14 -34h3l-23 27h-1v-2zM18 -34h9L-4 5h-10z" fill="white" opacity=".17"/>
          <rect x="-34.7" y="-34.7" width="69.4" height="39.4" fill="none" stroke="#f4f6f3" stroke-width=".6"/>
          <rect x="-11" y="-17" width="22" height="16" fill="none" stroke="#fffefa" stroke-width="2"/>
          <path d="M-36 3h72v3h-72zM-36 -1h1.3v5H-36zM34.7 -1H36v5h-1.3z" fill="url(#${id}-pad)"/>
          <path d="M-35 3.6h69" stroke="#98acaf" stroke-width=".34"/>
          <rect x="-3.4" y="-1.6" width="6.8" height="5.1" rx=".4" fill="#647780" stroke="#45565c" stroke-width=".4"/>
          <circle cx="-2.3" cy="-.5" r=".48" fill="#ccd2cf"/><circle cx="2.3" cy="-.5" r=".48" fill="#ccd2cf"/>
        </g>
        <path d="m252 105.4 9.5 .9 -7 3.7 -8-1z" fill="#db7634" stroke="#995026" stroke-width=".6"/>
        <path d="m246.5 109 8 .9 6-2.6 -2 4 -5 1.5z" fill="#93512c"/>
      </g>
      <path d="M221.6 112a20.4 4.2 0 0 1 40.8 0" stroke="#a14c22" stroke-width="1.95" fill="none"/>
      <path data-m="back" fill="none" stroke="#adbdbc" stroke-width="1.1"/>
      <g data-m="ball"><circle r="11" fill="url(#${id}-leather)" stroke="#774329" stroke-width=".7"/>
        <g clip-path="url(#${id}-clip)"><g data-m="spin">
          <circle r="11" fill="url(#${id}-grain)"/>
          <path d="M-12 -1Q-1 2 12 0M-2 -12Q2 0 0 12M-8 -9Q2 -2 -8 9M8 -9Q-1 -2 9 9" fill="none" stroke="#573823" stroke-width=".9"/>
        </g></g>
      </g>
      <g stroke="#859897" stroke-width="1.5"><path id="${id}-front" data-m="front" fill="none" stroke-linejoin="round" stroke-linecap="round"/></g>
      <use href="#${id}-front" stroke="#f3f0de" stroke-width=".72" transform="translate(-.18 -.28)"/>
      <path d="M221.6 112a20.4 4.2 0 0 0 40.8 0" stroke="url(#${id}-rim)" stroke-width="2.25" fill="none"/>
      <path d="M222 112c.8 4.9 39.4 5.3 40 0" stroke="#fbb17a" stroke-width=".55" fill="none"/>
    </svg>`;
  }
  function createSwish(svg) {
    const q = (k) => svg.querySelector(`[data-m=${k}]`);
    const ball = q('ball'), spin = q('spin'), front = q('front'), back = q('back');
    const flight = (u) => [47 + 195 * u, 138 - 330 * u + 304 * u * u];
    return function draw(t) {
      const entry = 0.62, u = Math.min(t / entry, 1), dt = Math.max(0, t - entry);
      let [x, y] = flight(u);
      // 進框時速度連續；橫向動量被球網吃掉
      x += (195 / entry / 29) * (1 - Math.exp(-29 * dt));
      y += 235 * dt + ((278 / entry - 235) / 25) * (1 - Math.exp(-25 * dt)) + 115 * dt * dt;
      ball.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(.946)');
      spin.setAttribute('transform', 'rotate(' + (-24 + 340 * t) + ')');
      ball.style.opacity = phase(t, 0, 0.055) * (1 - phase(t, 0.86, 0.93));
      const pull = 14 * phase(t, 0.642, 0.775) * (1 - phase(t, 0.776, 0.85))
        - 4.6 * (phase(t, 0.79, 0.85) - phase(t, 0.85, 0.91))
        + 1.4 * (phase(t, 0.86, 0.918) - phase(t, 0.918, 0.986));
      // 最上面一圈固定在籃框上，下面幾圈在球經過時撐開
      const rings = [], count = 12;
      for (let row = 0; row <= 4; row++) {
        const h = row / 4, cy = 112 + 38.7 * h + pull * h * h;
        const nearBall = Math.exp(-Math.pow((cy - y) / 11, 2)) * phase(t, 0.60, 0.69);
        const radius = 20.4 - 11 * h + 5 * h * nearBall;
        const drift = h * h * (8 * (phase(t, 0.633, 0.77) - phase(t, 0.77, 0.88)) + pull * 0.18);
        const ring = [];
        for (let i = 0; i < count; i++) {
          const angle = 2 * Math.PI * (i + (row % 2) * 0.5) / count;
          ring.push([242 + drift + radius * Math.cos(angle), cy + radius * 0.206 * Math.sin(angle), Math.sin(angle)]);
        }
        rings.push(ring);
      }
      const paths = [[], []];
      const cord = (a, b) => paths[a[2] + b[2] > 0 ? 1 : 0].push('M' + a[0].toFixed(2) + ' ' + a[1].toFixed(2) + 'L' + b[0].toFixed(2) + ' ' + b[1].toFixed(2));
      for (let row = 0; row < 4; row++) for (let i = 0; i < count; i++) {
        cord(rings[row][i], rings[row + 1][i]);
        cord(rings[row][i], rings[row + 1][(i + (row % 2 ? 1 : -1) + count) % count]);
      }
      for (let i = 0; i < count; i++) cord(rings[4][i], rings[4][(i + 1) % count]);
      back.setAttribute('d', paths[0].join('')); front.setAttribute('d', paths[1].join(''));
    };
  }

  /**
   * 載入面板：放進 container 最前面，循環投籃直到 stop()
   * @param {Element} container
   * @param {{title?:string, text?:string, rows?:number}} o
   * @returns {{ el: Element, text(msg:string): void, stop(): void }}
   */
  function loader(container, o = {}) {
    const id = 'sw' + (++uid);
    const el = document.createElement('div');
    el.className = 'swish-loader';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    const rows = Array.from({ length: o.rows || 3 }, () => '<div class="ghost-row"><i></i><i></i><i></i></div>').join('');
    el.innerHTML = `<div class="sl-head"><strong>${o.title ? String(o.title).replace(/[&<>]/g, '') : '讀取資料'}</strong><span>LOADING</span></div>
      <div class="sl-art">${swishSvg(id)}<p class="sl-text"></p></div><div class="sl-ghost" aria-hidden="true">${rows}</div>`;
    const textEl = el.querySelector('.sl-text');
    textEl.textContent = o.text || '讀取資料…';
    container.prepend(el);
    const draw = createSwish(el.querySelector('svg'));
    const SECONDS = 1.65, GAP = 0.32;
    let frame = 0, start = 0, alive = true;
    if (reduced()) draw(0.4); // 減少動態：停在球快進框的那一格
    else {
      const tick = (now) => {
        if (!alive) return;
        if (!start) start = now;
        const e = ((now - start) / 1000) % (SECONDS + GAP);
        draw(clamp(e / SECONDS));
        frame = requestAnimationFrame(tick);
      };
      draw(0); frame = requestAnimationFrame(tick);
    }
    return {
      el,
      text(msg) { textEl.textContent = msg; },
      stop() { alive = false; cancelAnimationFrame(frame); el.remove(); },
    };
  }

  NBA.motion = { intro, shouldIntro, introOff, setIntroOff, loader, createDrive, createSwish };
})();
