const fs = require('fs'), vm = require('vm');
const headers = JSON.parse(fs.readFileSync(process.argv[3]));
class Sheet {
  constructor(name, id, header){ this.name=name; this.id=id; this.data=[header.slice()]; }
  getName(){return this.name} getSheetId(){return this.id}
  getLastRow(){ for(let i=this.data.length-1;i>=0;i--) if(this.data[i].some(v=>v!==''&&v!==null&&v!==undefined)) return i+1; return 0; }
  getLastColumn(){ return Math.max(...this.data.map(r=>r.length)); }
  pad(r,c){ while(this.data.length<r) this.data.push([]); const row=this.data[r-1]; while(row.length<c) row.push(''); }
  getDataRange(){ const n=this.getLastRow(), w=this.getLastColumn(); return this.getRange(1,1,n,w); }
  getRange(r,c,nr,nc){ const s=this; return {
    getValues(){ const out=[]; for(let i=0;i<nr;i++){ s.pad(r+i,c+nc-1); out.push(s.data[r+i-1].slice(c-1,c-1+nc)); } return out; },
    setValues(v){ for(let i=0;i<nr;i++){ s.pad(r+i,c+nc-1); for(let j=0;j<nc;j++) s.data[r+i-1][c-1+j]=v[i][j]; } return this; } }; }
  deleteRow(r){ this.data.splice(r-1,1); } deleteRows(r,n){ this.data.splice(r-1,n); } insertRowBefore(r){ this.data.splice(r-1,0,[]); }
}
let nextId=1; const ss={ sheets:[], getId(){return 'SSID'},
  getSheetByName(n){return this.sheets.find(s=>s.name===n)||null}, getSheets(){return this.sheets},
  insertSheet(n){ const s=new Sheet(n,nextId++,[]); s.data=[]; this.sheets.push(s); return s; } };
for (const [n,h] of Object.entries(headers)) ss.sheets.push(new Sheet(n,nextId++,h));
const fromCell=(c)=>{ if(!c.userEnteredValue) return ''; const u=c.userEnteredValue;
  if('numberValue' in u){ if(c.userEnteredFormat){ const d=new Date(Date.UTC(1899,11,30)+u.numberValue*86400000); return new Date(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()); } return u.numberValue; }
  if('boolValue' in u) return u.boolValue; return u.stringValue; };
const pad2=n=>String(n).padStart(2,'0');
const ctx = {
  console, Logger:{log:(s)=>console.log(s)},
  SpreadsheetApp:{ getActiveSpreadsheet:()=>ss, openById:()=>ss, flush(){} },
  LockService:{ getScriptLock:()=>({tryLock:()=>true, releaseLock(){}}) },
  ContentService:{ MimeType:{JSON:'json'}, createTextOutput:(s)=>({s, setMimeType(){return this}}) },
  Utilities:{ formatDate:(d,tz,f)=>{ const s=`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; return f.includes('HH')? s+` ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`:s; } },
  Sheets:{ Spreadsheets:{ batchUpdate(body){
    const byId=id=>ss.sheets.find(s=>s.id===id);
    for(const r of body.requests){ const k=Object.keys(r)[0]; const sid=r[k].sheetId ?? r[k].range?.sheetId ?? r[k].start?.sheetId; if(!byId(sid)) throw new Error('Invalid requests['+body.requests.indexOf(r)+']: No grid with id: '+sid); }
    for(const r of body.requests){
      if(r.deleteDimension){ byId(r.deleteDimension.range.sheetId).data.splice(r.deleteDimension.range.startIndex,1); }
      if(r.appendCells){ const s=byId(r.appendCells.sheetId); let at=s.getLastRow(); r.appendCells.rows.forEach(row=>{ at++; s.pad(at,1); s.data[at-1]=row.values.map(fromCell); }); }
      if(r.updateCells){ const st=r.updateCells.start, s=byId(st.sheetId); r.updateCells.rows.forEach((row,i)=>row.values.forEach((c,j)=>{ s.pad(st.rowIndex+i+1,st.columnIndex+j+1); s.data[st.rowIndex+i][st.columnIndex+j]=fromCell(c); })); }
    }
    return {};
  } } },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(process.argv[2],'utf8') + '\n;this.__api={doPost,doGet,runSelfTest,CONFIG};', ctx);
module.exports = { api: ctx.__api, ss, ctx };
