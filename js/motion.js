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
  function createDrive(canvas, arena) {
    // 繪圖程式直接搬自 previews/basketball-motion.html（12/15 版：球館背景照、LED 看板、24 秒計時器、新球紋）
    // 差別只有：畫布大小（全螢幕時裝置像素比最多 1.5）、結尾標題卡改用 HTML
    const ctx = canvas.getContext('2d');
    function path(points,stroke,width,fill){
      ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
      if(fill){ctx.closePath();ctx.fillStyle=fill;ctx.fill()}
      if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()}
    }
    function ellipse(x,y,rx,ry,fill){ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill()}
    function curve(d,stroke,w,fill){const p=new Path2D(d);if(fill){ctx.fillStyle=fill;ctx.fill(p)}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=w;ctx.stroke(p)}}
    // Bake fine textures once so the grain follows the material throughout the drive.
    function texture(width,height,paint){
      const tile=document.createElement('canvas');tile.width=width;tile.height=height;
      let seed=8271;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
      paint(tile.getContext('2d'),rand);return tile;
    }
    const maple=texture(1536,1536,(g,rand)=>{
      g.fillStyle='#bb926b';g.fillRect(0,0,1536,1536);
      for(let x=0;x<1536;x+=11){
        for(let y=-150*rand();y<1536;){
          const h=80+rand()*140,v=rand()*13;
          g.fillStyle='hsl('+(34+rand()*4)+' 46% '+(62+v)+'%)';g.fillRect(x+.4,y+.65,10.6,h-.5);
          for(let n=0;n<8;n++){
            const gx=x+1+rand()*9,gy=y+h*rand(),len=(y+h-gy)*rand();
            g.beginPath();g.moveTo(gx,gy);g.quadraticCurveTo(gx+.8,gy+len*.6,gx-.2,gy+len);
            g.strokeStyle=n%3?'rgba(118,72,32,.16)':'rgba(255,246,214,.38)';g.lineWidth=.35+rand()*.55;g.stroke();
          }
          y+=h;
        }
      }
    });
    const leather=texture(240,240,(g,rand)=>{
      g.fillStyle='#cd672b';g.fillRect(0,0,240,240);
      for(let row=-1;row<94;row++)for(let col=-1;col<94;col++){
        const x=(col+(row&1)*.5)*2.65+rand()*.65,y=row*2.65+rand()*.75;
        g.fillStyle='rgba(88,40,18,'+(.18+rand()*.27)+')';g.beginPath();g.ellipse(x,y,1.03,.82,rand(),0,Math.PI*2);g.fill();
        g.fillStyle='rgba(255,188,108,.55)';g.fillRect(x-.7,y-.65,.95,.52);
      }
    });
    // Integrate a velocity change to keep the moving camera continuous through the plant.
    function ramp(t,a,b){const u=clamp((t-a)/(b-a));return (b-a)*u*u/2+Math.max(0,t-b)}
    function camera(t){
      const plant=phase(t,.125,.206)-phase(t,.21,.31);
      const run=1-phase(t,.82,.91);
      // Start mid-stride heading diagonally right. Brake only the lateral component
      // as the right shoe loads, then cross left while still gaining ground.
      const rightTravel=12*(t-ramp(t,.153,.216));
      const eyeX=-1.72+rightTravel-1.334*phase(t,.198,.366)+.38*phase(t,.52,.84);
      const approach=Math.max(0,1-t/.43);
      const eyeZ=-5.19+12.7*(t-ramp(t,.78,.89))-1.7*approach*approach;
      const bob=Math.sin((t-.13)*Math.PI*10)*run;
      const eyeY=1.53-.32*(phase(t,.145,.233)-phase(t,.32,.46))+.048*bob-.12*(phase(t,.54,.65)-phase(t,.73,.83))+.11*phase(t,.76,.88);
      const horizon=187+12*plant-7*bob;
      const aim=-64*(1-phase(t,.18,.28))+32*(phase(t,.20,.31)-phase(t,.35,.50))-22*phase(t,.47,.72);
      const project=(x,y,z)=>{const k=500/Math.max(.16,z-eyeZ);return [400+aim+(x-eyeX)*k,horizon+(eyeY-y)*k]};
      const roll=.022*(1-phase(t,.18,.24))-.039*(phase(t,.20,.30)-phase(t,.35,.49))+.009*(phase(t,.59,.71)-phase(t,.77,.87));
      return {eyeZ,project,roll,eyeX,eyeY,horizon};
    }
    function drawCourt({eyeZ,project,eyeX,eyeY,horizon},t){
      const line=(arr,color,w)=>path(arr.map(([x,z])=>project(x,0,z)),color,w);
      const backFloor=project(0,0,14.6)[1];
      const width=990+190*(eyeZ+7)/13;
      const center=project(0,0,30)[0];
      ctx.fillStyle='#10212e';ctx.fillRect(-40,-40,880,340);
      if(arena&&arena.complete&&arena.naturalWidth){ // 照片可能播到一半才到：到了之後 350ms 淡入
        const a=arena.__readyAt?Math.min(1,(performance.now()-arena.__readyAt)/350):1;
        ctx.globalAlpha=a;ctx.drawImage(arena,center-width/2,backFloor-width/3,width,width/3);ctx.globalAlpha=1;
      }
      const ledHeight=500*.74/(14.6-eyeZ);
      ctx.fillStyle='#08172b';ctx.fillRect(-40,backFloor-ledHeight,880,ledHeight);
      ctx.font='italic 800 '+ledHeight*.48+'px Arial';ctx.textAlign='center';
      for(let i=-6;i<=6;i++){
        const x=project(i*4.8,0,14.6)[0];
        ctx.fillStyle=i%2?'#e2eaf1':'#f1a05a';
        ctx.fillText(i%2?'CITY  ATHLETICS':'BASKETBALL',x,backFloor-ledHeight*.32);
      }
      // Project the varnished boards in horizontal strips; board joints stay in court space.
      ctx.fillStyle='#cda982';ctx.fillRect(-45,backFloor,890,550);
      for(let y=backFloor;y<546;y+=2){
        const z=eyeZ+500*eyeY/(y+.5-horizon),zNext=eyeZ+500*eyeY/(y+2.5-horizon);
        const sampleY=(20-z)*1536/27,sampleH=(z-zNext)*1536/27;
        const left=project(-16,0,z)[0],right=project(16,0,z)[0];
        ctx.drawImage(maple,0,Math.max(0,sampleY),1536,Math.max(.12,sampleH),left,y,right-left,2.1);
      }
      const polish=ctx.createLinearGradient(0,backFloor,0,495);
      polish.addColorStop(0,'rgba(26,52,61,.36)');polish.addColorStop(.17,'rgba(255,239,203,.23)');polish.addColorStop(.6,'rgba(255,236,203,.06)');polish.addColorStop(1,'rgba(89,57,36,.12)');
      ctx.fillStyle=polish;ctx.fillRect(-45,backFloor,890,550);
      const markings='#fff8ea';
      const paint=(corners,color)=>path(corners.map(([x,z])=>project(x,0,z)),null,0,color);
      paint([[-21,12],[-21,14.6],[21,14.6],[21,12]],'#112c45');
      for(const side of [-1,1]){
        paint([[side*7.5,eyeZ+.7],[side*7.5,12],[side*20,12],[side*20,eyeZ+.7]],'#142d44');
        line([[side*7.32,eyeZ+.7],[side*7.32,12]],'#f7aa56',1.8);
      }
      paint([[-2.45,6],[-2.45,12],[2.45,12],[2.45,6]],'rgba(9,43,70,.88)');
      line([[-2.55,12],[-2.55,5.9],[2.55,5.9],[2.55,12]],'#e68b3f',2.2);
      for(const x of [-5,-3.3,2.9,4.6]){
        const [cx,cy]=project(x,0,9);
        ctx.save();ctx.translate(cx,cy);ctx.scale(1,3.8);
        const gleam=ctx.createRadialGradient(0,0,0,0,0,46);
        gleam.addColorStop(0,'rgba(255,249,212,.22)');gleam.addColorStop(1,'rgba(255,250,238,0)');
        ellipse(0,0,46,46,gleam);ctx.restore();
      }
      line([[-7.5,eyeZ+.8],[-7.5,12],[7.5,12],[7.5,eyeZ+.8]],markings,2.5);
      line([[-2.45,12],[-2.45,6],[2.45,6],[2.45,12]],markings,2.6);
      const arc=(cx,cz,r,a,b)=>Array.from({length:65},(_,i)=>{let ang=mix(a,b,i/64);return [cx+r*Math.cos(ang),cz+r*Math.sin(ang)]});
      // A fixed midcourt circle makes the running start and diagonal travel readable.
      const halfCourt=12-14.33;
      if(eyeZ<halfCourt+1.84){
        const circle=arc(0,halfCourt,1.83,0,2*Math.PI);
        path(circle.map(([x,z])=>project(x,0,z)),null,0,'rgba(48,83,83,.19)');
        line(circle,markings,2.6);
        line(arc(0,halfCourt,1.73,0,2*Math.PI),'rgba(46,72,73,.55)',1.5);
        line([[-7.5,halfCourt],[7.5,halfCourt]],markings,2.8);
      }
      line(arc(0,6,1.8,Math.PI,2*Math.PI),markings,2);
      line(arc(0,10.55,1.25,Math.PI,2*Math.PI),markings,1.6);
      for(const side of [-1,1])for(const z of [7.2,8.1,9,10.1])line([[side*2.45,z],[side*2.62,z]],markings,1.4);
      const corner=Math.acos(6.7/7.24);
      const cornerZ=10.5-7.24*Math.sin(corner);
      line(arc(0,10.5,7.24,Math.PI+corner,2*Math.PI-corner),markings,2.4);
      for(const side of [-1,1])line([[side*6.7,cornerZ],[side*6.7,12]],markings,2.4);
      let [bx,by]=project(0,3.75,11), s=500/(11-eyeZ);ctx.save();ctx.translate(bx,by);ctx.scale(s,s);
      const base=project(0,0,13.4),mastTop=project(0,3.55,13.4);
      path([[0,.58],[(mastTop[0]-bx)/s,(mastTop[1]-by)/s],[(base[0]-bx)/s,(base[1]-by)/s]],'#354c54',.14);
      ctx.fillStyle='#2b4249';ctx.fillRect((base[0]-bx)/s-.26,(base[1]-by)/s-.88,.52,.88);
      ctx.fillStyle='#111820';ctx.fillRect(-.31,-.59,.62,.50);
      ctx.fillStyle='#ff613d';ctx.textAlign='center';ctx.font='bold .34px Consolas';
      ctx.save();ctx.scale(.01,.01);ctx.font='bold 34px Consolas';ctx.fillText(String(21-Math.floor(t*3)),0,-21);ctx.restore();
      path([[-.915,-.21],[.915,-.21],[.915,.855],[-.915,.855]],'#d9e6e3',.038,'rgba(142,185,188,.26)');
      path([[-.915,.855],[.915,.855]],'#172939',.073);
      path([[-.83,.58],[-.43,.04],[-.28,.04],[-.70,.58]],null,0,'rgba(225,245,245,.16)');
      path([[-.28,.27],[.28,.27],[.28,.70],[-.28,.70],[-.28,.27]],'#f4eee2',.045);
      for(let i=0;i<6;i++){const x=-.23+i*.092;path([[x,.7],[x*.80+.035,.91],[x*.59,1.15]],'#ede7d0',.014);path([[x,.7],[x*.80-.035,.91],[x*.59,1.15]],'#d2dace',.014)}
      ctx.beginPath();ctx.ellipse(0,.7,.238,.039,0,0,Math.PI*2);ctx.strokeStyle='#ff7523';ctx.lineWidth=.035;ctx.stroke();ctx.restore();
    }
    // Tapered sections allow the shoulder, elbow and wrist to turn independently.
    function limb(a,b,r1,r2,color){
      const dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy)||1,nx=-dy/l,ny=dx/l;
      const length=Math.max(r1,r2),sign=nx*.6+ny<0?1:-1;
      ctx.save();ctx.translate(...a);ctx.transform(dx/l,dy/l,nx,ny,0,0);
      ctx.beginPath();ctx.moveTo(0,-r1);
      ctx.bezierCurveTo(l*.27,-r1*1.13,l*.69,-r2*1.22,l,-r2);
      ctx.arc(l,0,r2,-Math.PI/2,Math.PI/2);
      ctx.bezierCurveTo(l*.58,r2*1.16,l*.31,r1*1.09,0,r1);
      ctx.arc(0,0,r1,Math.PI/2,Math.PI*1.5);ctx.closePath();ctx.fillStyle=color;ctx.fill();
      if(length>2){
        const shade=ctx.createLinearGradient(0,sign*length,0,-sign*length);
        shade.addColorStop(0,'rgba(255,223,185,.16)');shade.addColorStop(.27,'rgba(255,219,176,.25)');shade.addColorStop(.57,'rgba(109,74,57,.04)');shade.addColorStop(1,'rgba(37,29,32,.41)');
        ctx.fillStyle=shade;ctx.fill();
      }
      ctx.restore();
    }
    function defender(t,{project,eyeZ},help){
      const recover=phase(t,.32,.43);
      // Move one foot at a time in court space. The hips follow the midpoint
      // so the planted shoe stays put as the other leg opens or closes the stance.
      const lead=phase(t,.176,.258),trail=phase(t,.224,.303);
      const leadTravel=.97*lead,trailTravel=.97*trail;
      const centerTravel=(leadTravel+trailTravel)/2;
      const slide=phase(t,.425,.735),contest=phase(t,.55,.755);
      // The low defender tracks back toward the rim while closing from the side.
      const x=help?mix(-3.75,-1.46,slide):-.31+centerTravel-.32*recover;
      const z=help?5.12+.72*slide:-.26+.20*phase(t,.02,.19)+.25*recover;
      const depth=z-eyeZ;
      if(depth<.23)return;
      const [px,py]=project(x,0,z),s=5/depth;
      if(px+135*s<0||px-135*s>800)return;
      const bite=phase(t,.148,.213)-phase(t,.265,.34);
      const load=help?Math.sin(slide*Math.PI):bite+.55*Math.sin(recover*Math.PI);
      const turn=help?contest:recover;
      const shift=help?7*load:7*bite-15*recover;
      const skin=help?'#79523f':'#ad7859',shade=help?'#52392f':'#78503d',lit=help?'#9e7352':'#ca936f';
      ctx.save();ctx.translate(px,py);ctx.scale(s*(help?.72+.12*slide:.93),s);
      ctx.save();ctx.scale(1,.15);
      const shadow=ctx.createRadialGradient(3,0,5,5,0,68);shadow.addColorStop(0,'rgba(47,37,34,.35)');shadow.addColorStop(1,'rgba(47,37,34,0)');ellipse(5,0,68,61,shadow);ctx.restore();
      const shuffle=slide*2;
      const hips=[shift,-86+load*5];
      for(const side of [-1,1]){
        const stepping=side>0?lead:trail;
        const stepStart=side>0?0:.32;
        const stepPhase=clamp((shuffle%1-stepStart)/.68);
        const lift=help?Math.sin(stepPhase*Math.PI):Math.sin(stepping*Math.PI);
        const footTravel=Math.floor(shuffle)+ease(stepPhase);
        const offset=help?(footTravel-shuffle)*66+shift*.3:((side>0?leadTravel:trailTravel)-centerTravel)*100/.93;
        const stance=help?42:mix(32,39,trail);
        const foot=[side*stance+offset,-4-(help?7:4)*lift],knee=[side*36+shift*.9+offset*.45,-46+load*7];
        limb([hips[0]+side*13,hips[1]+1],knee,11,7.9,skin);
        const sleeve=help?side<0:side>0;
        limb(knee,[foot[0]-side*2,foot[1]-9],7.6,3.9,sleeve?'#172836':skin);
        if(sleeve)limb([hips[0]+side*13,hips[1]+1],knee,10.2,7.9,'#1a2b39');
        limb([foot[0]-side*4,foot[1]-18],[foot[0],foot[1]-3],5.1,4.6,'#eae7db');
        ctx.save();ctx.translate(...foot);ctx.scale(side,1);
        curve('M-6 -5 Q0 -9 5 -6 L9 -3 Q17 -3 20 1 Q22 5 16 5 L-6 5 Q-8 2 -6 -5Z',null,0,'#263a46');
        path([[-5,4],[17,4],[20,3]],'#eeece0',1.7);
        curve('M-5 -4 Q-1 -5 2 -1 L9 1 L15 1 M1 -3 L6 -5 M3 -2 L8 -4 M5 -1 L10 -3','#abc0bc',.8);
        path([[-6,2],[-1,2],[2,3]],'#d28d4e',1.4);ctx.restore();
      }
      ctx.translate(shift,load*5);
      const shorts=ctx.createLinearGradient(-25,-96,25,-77);
      shorts.addColorStop(0,'#17314b');shorts.addColorStop(.28,'#34516d');shorts.addColorStop(.56,'#13283b');shorts.addColorStop(1,'#284963');
      curve('M-22 -102 Q0 -98 22 -102 L27 -77 L6 -73 L0 -83 L-5 -74 L-27 -77Z',null,0,shorts);
      curve('M-17 -92 Q-5 -86 -1 -86 M5 -91 Q12 -86 20 -88 M-1 -82 L-7 -78','#142a3d',1);
      path([[-23,-98],[-26,-80],[-8,-77]],'#e8dfc8',1.6);path([[23,-96],[25,-80],[8,-77]],'#d4894c',1.8);
      ctx.translate(0,-93);ctx.rotate(help?.08+.19*turn:-.04+.17*bite-.16*turn);ctx.translate(0,93);
      const shoulders=[[-20,-146],[20,-146]];
      for(const side of [-1,1]){
        const handUp=help&&side>0?contest:0;
        const reach=!help&&side<0?recover:0;
        const farArm=help&&side<0?.63:1;
        const elbow=[side*(38+8*reach+12*handUp)*farArm,-127-12*handUp+7*load];
        const wrist=[side*(63+17*reach+27*handUp)*farArm,-133-22*handUp+9*load+8*reach];
        const sh=shoulders[side<0?0:1];
        const armSleeve=help&&side>0;
        limb(sh,elbow,8.3,5.9,skin);
        if(armSleeve)limb([mix(sh[0],elbow[0],.42),mix(sh[1],elbow[1],.42)],elbow,7,6.2,'#172b3f');
        limb(elbow,wrist,6.2,3.5,armSleeve?'#172b3f':skin);
        const palm=[wrist[0]+side*5,wrist[1]-2-5*handUp];
        limb(wrist,palm,3.6,4.1,skin);
        for(let i=0;i<4;i++){
          const base=[palm[0]+side*(1-i*.25),palm[1]-2+i*1.3];
          limb(base,[base[0]+side*(5.4+i*.6)*(1-.55*handUp),base[1]-2.5+i*.95-7*handUp],1,.55,lit);
        }
      }
      // Cream road jersey, shadow folds and double piping remain legible at the shoulder pass.
      const fabric=ctx.createLinearGradient(-28,-130,25,-121);
      fabric.addColorStop(0,'#a3b0aa');fabric.addColorStop(.32,'#dfdfcd');fabric.addColorStop(.65,'#f4ecd6');fabric.addColorStop(1,'#b8beb1');
      curve('M-8 -157 L-17 -156 Q-18 -142 -27 -138 Q-23 -121 -22 -100 Q-3 -96 23 -100 Q20 -119 26 -139 Q17 -144 17 -156 L8 -158 Q2 -150 -8 -157Z',null,0,fabric);
      curve('M-16 -155 Q-17 -144 -25 -138 M17 -155 Q18 -143 25 -139 M-9 -157 Q0 -144 10 -157','#25444a',2.3);
      curve('M-22 -132 Q-18 -120 -19 -102 M-14 -104 Q-5 -108 4 -107 M11 -115 L19 -119','#acb1a2',1.3);
      curve('M-20 -139 Q-14 -134 -14 -125 L-18 -109 L-21 -103 Q-18 -125 -22 -132Z',null,0,'rgba(78,95,87,.20)');
      curve('M14 -137 Q11 -127 15 -122 L9 -114 Q18 -119 19 -125Z',null,0,'rgba(92,102,92,.17)');
      curve('M-16 -153 Q-19 -141 -24 -137 M15 -153 Q19 -143 22 -139','#eeac6f',.85);
      for(let row=0;row<12;row++)for(let col=0;col<3;col++)ellipse(-19+col*1.35+(row%2)*.55,-132+row*2.1,.34,.46,'rgba(61,80,74,.38)');
      path([[12,-143],[16,-143],[16,-138],[14,-136],[12,-138]],null,0,'#b67448');
      path([[-21,-99],[-1,-98],[19,-100]],'#bf804c',1.5);
      ctx.textAlign='center';ctx.fillStyle='#102d46';ctx.font='bold 5.4px Arial';ctx.fillText('ATHLETICS',0,-136);
      ctx.font='bold 19px Impact,Arial';ctx.strokeStyle='#ce8742';ctx.lineWidth=1.3;
      ctx.strokeText(help?'32':'24',0,-116);ctx.fillText(help?'32':'24',0,-116);
      ctx.translate(help?4+3*turn:-4*turn,0);
      limb([0,-162],[1,-155],5.6,5,shade);
      const face=ctx.createLinearGradient(-10,-182,12,-166);face.addColorStop(0,lit);face.addColorStop(.48,skin);face.addColorStop(1,shade);
      curve('M-10 -176 Q-10 -188 0 -188 Q12 -189 12 -177 L10 -165 L6 -160 L0 -159 L-7 -164Z',null,0,face);
      curve('M-9 -175 Q-12 -180 -9 -186 Q-3 -194 7 -189 Q15 -187 13 -178 L10 -175 L8 -183 Q2 -179 -6 -182 L-8 -173Z',null,0,'#292927');
      ellipse(-10,-172,2.7,3.6,skin);ellipse(11,-172,2.2,3.3,shade);
      curve('M-11 -173 Q-9 -176 -9 -171 M-7 -171 L-4 -169 L-7 -166 M4 -170 Q7 -173 10 -172',shade,.65);
      curve('M-6 -175 Q-4 -176 -2 -175 M3 -175 Q5 -176 7 -175','#c6b69d',.85);
      ellipse(-3.7,-175,.67,.75,'#302b28');ellipse(5.1,-175,.68,.76,'#302b28');
      curve('M-4 -182 Q.5 -184 5 -183 M-6 -169 L-4 -168 M-.9 -171 L-.3 -174',lit,.55);
      for(let i=0;i<8;i++){const x=-8+i*2.3;curve('M'+x+' -185 q1.3 -2.2 3.1 -1.9','#413d34',.7)}
      if(!help)curve('M-10 -181 Q0 -183 11 -181','#f2efe4',2.9);
      path([[-7,-176],[-3,-177]],'#49382e',1.3);path([[3,-177],[8,-177]],'#49382e',1.3);
      path([[1,-175],[0,-170],[2,-169]],shade,.85);path([[-3,-165],[4,-165.3]],shade,.9);
      if(help)curve('M-8 -168 Q0 -159 10 -168 L7 -162 L2 -159 L-5 -162Z',null,0,'#473c33');
      ctx.restore();
    }
    // Draw the channels on a rotating sphere. Only the camera-facing arcs are visible.
    function foregroundBall(x,y,r,rot,tilt=.5){
      ctx.save();ctx.translate(x,y);ctx.scale(r/45,r/45);
      ctx.beginPath();ctx.arc(0,0,45,0,Math.PI*2);ctx.clip();
      ctx.save();ctx.rotate(rot);ctx.drawImage(leather,-46,-46,92,92);ctx.restore();
      const seams=new Path2D();
      const a=Math.sin(rot*.63),b=Math.cos(rot*.63);
      for(let panel=0;panel<4;panel++){
        let visible=false;
        for(let k=0;k<=144;k++){
          const v=k*Math.PI/72,c=Math.cos(v),s=Math.sin(v);
          let px=c,py=s,pz=0;
          if(panel===1){px=0;py=c;pz=s}
          if(panel>=2){
            px=(panel===2?1:-1)*(.34+.45*s*s);
            const scale=Math.sqrt(1-px*px);
            py=s*scale;pz=c*scale;
          }
          const side=px*b+pz*a,depth=pz*b-px*a;
          const up=py*Math.cos(tilt)-depth*Math.sin(tilt);
          const facing=depth*Math.cos(tilt)+py*Math.sin(tilt);
          if(facing>=-.025){
            if(visible)seams.lineTo(45*side,45*up);
            else seams.moveTo(45*side,45*up);
          }
          visible=facing>=-.025;
        }
      }
      ctx.save();ctx.rotate(rot);
      ctx.lineWidth=2.9;ctx.strokeStyle='#eaa065';ctx.stroke(seams);
      ctx.lineWidth=1.95;ctx.strokeStyle='#271e1c';ctx.stroke(seams);ctx.restore();
      const light=ctx.createRadialGradient(-16,-25,1,0,0,46);
      light.addColorStop(0,'rgba(255,225,178,.61)');light.addColorStop(.32,'rgba(255,173,77,.22)');
      light.addColorStop(.65,'rgba(124,40,9,.12)');light.addColorStop(.935,'rgba(25,16,17,.58)');light.addColorStop(1,'rgba(255,176,95,.25)');
      ellipse(0,0,46,46,light);
      curve('M-36 -23 Q-25 -42 0 -44 M19 -40 Q31 -35 36 -25','rgba(255,237,193,.52)',1.35);
      ctx.restore();
    }
    return function draw(t) {
      const rect = canvas.getBoundingClientRect(), scale = Math.min(1.5, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(rect.width * scale)), h = Math.max(1, Math.round(rect.height * scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.setTransform(w / 800, 0, 0, h / 500, 0, 0); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        const cam=camera(t);
        ctx.save();ctx.translate(400,250);ctx.rotate(cam.roll);ctx.translate(-400,-250);
        drawCourt(cam,t);defender(t,cam,true);defender(t,cam,false);ctx.restore();
        const cross=phase(t,.202,.326),sweep=phase(t,.595,.754),secure=phase(t,.67,.765);
        const bx=574+53*(phase(t,0,.15)-phase(t,.201,.30))-353*cross+333*sweep;
        // The ball leaves the hand on the downward stroke and rebounds into the opposite hand.
        const bounce=(a,impact,b)=>t<a||t>b?0:t<impact?Math.pow((t-a)/(impact-a),1.9):Math.pow(1-(t-impact)/(b-impact),1.9);
        const low=bounce(-.105,.025,.149)+bounce(.162,.259,.333)+bounce(.388,.545,.62);
        const dip=phase(t,.53,.617)-phase(t,.718,.808);
        const by=356+113*low+53*dip+18*Math.sin(Math.PI*sweep)-10*secure+6*Math.sin(t*19)*(1-secure);
        const radius=47-21*low+5*secure;
        const right=1-phase(t,.181,.242),left=phase(t,.256,.329);
        const protect=phase(t,.54,.65)-phase(t,.77,.86);
        function hand(side,active){
          const sprintSwing=side<0?(1-phase(t,.13,.24))*Math.sin(t*Math.PI*10+.6):0;
          const home=side===1?764:36+22*sprintSwing;
          const hx=mix(home,bx+side*radius*mix(.78,.90,secure),active)-side*12*protect*(1-active);
          const contactY=by+radius*mix(-.36,side>0?.34:-.17,secure)-77*low;
          const hy=mix(511-45*protect-30*sprintSwing,contactY,active);
          ctx.save();ctx.translate(hx,hy);ctx.scale(side,1);
          const wrist=[26,27],elbow=[Math.max(58,(side===1?840-hx:hx+40)*.66),Math.max(85,(542-hy)*.68)];
          const base=[side===1?852-hx:hx+52,550-hy];
          limb(elbow,base,23,32,'#263d47');limb(wrist,elbow,12,21,'#a57050');
          const band=[mix(wrist[0],elbow[0],.13),mix(wrist[1],elbow[1],.13)];
          const angle=Math.atan2(elbow[1]-wrist[1],elbow[0]-wrist[0]);
          ctx.save();ctx.translate(...band);ctx.rotate(angle);
          const weave=ctx.createLinearGradient(0,-12,0,12);weave.addColorStop(0,'#e9dec8');weave.addColorStop(.4,'#fff0d3');weave.addColorStop(1,'#ae9f89');
          path([[-4,-12.5],[5,-13.5],[5,13.5],[-4,12.5]],null,0,weave);
          for(let i=-2;i<5;i+=2)path([[i,-12],[i,12]],'rgba(131,122,102,.36)',.65);ctx.restore();
          curve('M32 28 Q23 17 16 7 Q11 0 1 -3 L-9 -3 Q-15 -3 -16 0 Q-15 3 -9 4 L-3 5 L-13 12 Q-14 15 -10 16 L1 12 Q4 18 13 22 L22 34Z',null,0,'#bd8862');
          for(let j=0;j<4;j++)curve('M'+(1+j*1.7)+' '+(-3+j*3.3)+' Q-5 '+(-8+j*3.8)+' '+(-13-j*1.5)+' '+(-8+j*4.3)+' l-4 2',j===0?'#d29c73':'#be8966',2.8);
          curve('M23 23 Q15 15 9 13 M17 18 Q13 11 8 9 M-2 7 l-3 2','rgba(107,65,49,.45)',.9);
          curve('M20 15 Q16 6 9 3 M4 -1 l-4 -2','rgba(248,189,141,.7)',1.2);
          ctx.restore();
        }
        foregroundBall(bx,by,radius,.2+Math.min(t,.754)*7-cross*4);
        hand(1,right*(1-.6*low)+secure);
        hand(-1,left*(1-.64*low));
        const vignette=ctx.createRadialGradient(391,231,181,399,230,494);
        vignette.addColorStop(0,'rgba(14,27,33,0)');vignette.addColorStop(1,'rgba(14,27,33,.23)');
        ctx.fillStyle=vignette;ctx.fillRect(0,0,800,500);
        const fade=phase(t,.868,.963);
        if(fade>0){ctx.globalAlpha=fade;ctx.fillStyle=paper;ctx.fillRect(0,0,800,500);ctx.globalAlpha=1}
    };
  }

  /* ---------- 開場 ---------- */
  const INTRO_SECONDS = 3.0;
  // 球館背景照（web/img/arena.jpg）：路徑跟著 motion.js 走，哪一頁載入都找得到
  const ARENA_SRC = (() => {
    const me = document.currentScript;
    return me && me.src ? me.src.replace(/js\/motion\.js(\?.*)?$/, 'img/arena.jpg') : 'img/arena.jpg';
  })();
  /** 背景照：馬上回傳 <img>，不用等；解碼完成時記下 __readyAt，畫面從那一刻開始淡入。載不到就一直沒有照片（深色背景） */
  function arenaImage() {
    const img = new Image();
    img.src = ARENA_SRC;
    const mark = () => { if (img.naturalWidth && !img.__readyAt) img.__readyAt = performance.now(); };
    if (img.decode) img.decode().then(mark, () => {}); else img.onload = mark;
    return img;
  }
  /** 舊介面：最多等 ms 毫秒再回傳（開場已經不用；保留給外部呼叫） */
  function loadArena(ms) {
    const img = arenaImage();
    const ready = img.decode ? img.decode().catch(() => {}) : new Promise((r) => { img.onload = img.onerror = r; });
    return Promise.race([ready, new Promise((r) => setTimeout(r, ms))]).then(() => img);
  }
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
    // dialog 而不是 img：role=img 裡的按鈕對螢幕閱讀器來說不存在，「跳過」會找不到
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', '開場動畫：第一視角快攻切入，換手過人後低掃合球（按 Esc 或「跳過」略過）');
    box.innerHTML = `<canvas class="intro-cv" width="800" height="500" aria-hidden="true"></canvas>
      <div class="intro-title"><span class="intro-eb">${esc(o.eyebrow)}</span><b>${esc(o.title)}</b><small>NBA 資料整理系統</small></div>
      <button type="button" class="intro-skip">跳過 ›</button>`;
    document.body.appendChild(box);
    document.documentElement.classList.add('intro-on');
    // 開場期間底下的頁面不能被 Tab 到、也不會被螢幕閱讀器念到；結束時還原（原本就 inert 的不動）
    const prevFocus = document.activeElement;
    const inerted = [];
    const makeInert = (el) => { if (el !== box && el.nodeType === 1 && !el.inert && !/^(SCRIPT|STYLE|LINK)$/.test(el.tagName)) { el.inert = true; inerted.push(el); } };
    [...document.body.children].forEach(makeInert);
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(makeInert))) : null;
    if (mo) mo.observe(document.body, { childList: true }); // 開場期間才加進 body 的東西也一起
    const skip = box.querySelector('.intro-skip');
    try { skip.focus({ preventScroll: true }); } catch (e) { /* 舊瀏覽器 */ }
    let restored = false;
    const restore = () => {
      if (restored) return; restored = true;
      if (mo) mo.disconnect();
      inerted.forEach((el) => { el.inert = false; });
      document.documentElement.classList.remove('intro-on');
      // 焦點還給開場前的元素（還在頁面上的話）；不然交給 body，不要留在快消失的「跳過」上
      if (prevFocus && prevFocus !== document.body && prevFocus.isConnected && typeof prevFocus.focus === 'function') { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
      else if (document.activeElement === skip) skip.blur();
    };
    const canvas = box.querySelector('canvas');
    let draw;
    // 不等照片：馬上開始播，照片到了在下一格自然淡入（網路慢也不會先看到一片空白）
    try { draw = createDrive(canvas, arenaImage()); } catch (e) { restore(); box.remove(); return Promise.resolve(); }
    return play();
    function play() { return new Promise((resolve) => {
      let frame = 0, start = 0, done = false, holdTimer = 0;
      function finish() {
        if (done) return; done = true;
        cancelAnimationFrame(frame); clearTimeout(holdTimer);
        document.removeEventListener('keydown', onKey);
        box.classList.add('out');
        restore(); // 淡出時底下就可以操作了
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
    }); }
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

  NBA.motion = { intro, shouldIntro, introOff, setIntroOff, loader, createDrive, createSwish, loadArena };
})();
