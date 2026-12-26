// Independent of the spreadsheet engine. All money arithmetic uses integer fen.
import assert from 'node:assert/strict';
import {lookupUnits,statusReader} from './row-status.mjs';
export const str = x => String(x ?? '').trim();
const norm = x => str(x).normalize('NFKC').replace(/\s/g,'').toLowerCase();
export const unique = a => [...new Set(a)];
const populated = a => a.some(v=>str(v)!=='');
const validHeader = n => Number.isInteger(n)&&n>=1&&n<=1048576;
const lineAt = (s,i) => s.lines?.[i]??(s.start??1)+i;
export const ok = r => !r.skip && !r.errors.length;
export const status = r => r.skip || (ok(r) ? '已计入' : '待复核');
const codes = {分:0,元:2,万元:6};
function check(obj,keys,where) {
  assert(obj && typeof obj==='object' && !Array.isArray(obj),where+' 应为对象');
  for(const k of Object.keys(obj)) assert(keys.includes(k),where+' 不支持 '+k);
}
function strings(a) {
  assert(Array.isArray(a) && a.every(x=>typeof x==='string'&&str(x)),'需要非空字段名数组');
  return a;
}
export function config(c) {
  check(c,'version title aliases money required ids dates numbers header depth sheets key duplicates filters limits group metric date period split join rename template sources learned'.split(' '),'流程');
  for(const [file,opts] of Object.entries(c.sources??{})) {
    check(opts,['header','depth','sheets'],'sources');
    if('header' in opts) assert(validHeader(opts.header),file+' 的表头行 header 须为 1 至 1048576 的整数');
    if('depth' in opts) assert([1,2,3].includes(opts.depth),'表头层数错误');
    strings(opts.sheets??[]);
  }
  for(const [field,bounds] of Object.entries(c.limits??{})) {
    check(bounds,['min','max'],'limits');
    assert((c.numbers?.includes(field)||Object.hasOwn(c.money??{},field))&&Object.keys(bounds).length&&Object.values(bounds).every(Number.isFinite)
      &&!(bounds.min>bounds.max),'阈值或字段类型无效 '+field);
  }
  assert(c.version===1,'需要 version 1');
  for (const k of ['required','ids','dates','numbers','key','sheets']) strings(c[k]??[]);
  for (const k of ['group','date','metric','split','title','rename']) if(k in c) assert(typeof c[k]==='string'&&str(c[k]),'请检查 '+k);
  assert(c.header===undefined || validHeader(c.header),'表头行 header 须为 1 至 1048576 的整数');
  assert([1,2,3].includes(c.depth??1),'表头支持 1 到 3 行');
  assert(['none','hold','exact'].includes(c.duplicates??'none'),'duplicates 未知');
  if(c.duplicates==='hold') assert(c.key?.length,'查重需指定 key');
  if(c.period || c.date) assert(c.date && ['day','week','month'].includes(c.period),'日期与周期须同时指定');
  if(c.period || c.group) assert(c.metric,'分组或周期统计需要 metric');
  if(c.metric) assert(Object.hasOwn(c.money??{},c.metric)||c.numbers?.includes(c.metric),'指标须声明为 money 或 numbers');
  if(c.join) {
    check(c.join,['key','mode','left','right','fields','tolerance','transactionKey'],'join');
    if(c.join.transactionKey) assert(strings(c.join.transactionKey).length,'需要右表去重键');
    assert(strings(c.join.key).length,'缺少匹配键');
    assert(['lookup','compare','sum'].includes(c.join.mode),'关联模式未知');
    if(c.join.mode==='lookup') {
      assert(strings(c.join.fields).length,'未指定返回列');
      assert(!c.join.left&&!c.join.right,'补列模式不支持对账列');
    }
    else {
      assert(!c.join.fields,'对账模式不支持补列');
      for (const k of ['left','right']) assert(Object.hasOwn(c.money??{},c.join[k]),'对账金额需声明在 money');
      assert(Number.isSafeInteger(c.join.tolerance??0)&&(c.join.tolerance??0)>=0,'容差使用非负整数分');
    }
  }
  if(c.template) {
    check(c.template,['sheet','cells'],'template');
    assert(str(c.template.sheet)&&Object.keys(c.template.cells).length,'模板缺少工作表或单元格');
    for(const [k,v] of Object.entries(c.template.cells)) {
      assert(/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(k)&&['title','accepted','review','skipped','total'].includes(v),'模板字段无效');
      if(v==='total') assert(c.metric,'模板合计需指定指标');
    }
  }
  for(const f of c.filters??[]) {
    check(f,['field','op','value'],'filters');
    assert(str(f.field)&&['eq','ne','gte','lte','in','notIn'].includes(f.op)&&f.value!=null,'筛选条件不完整');
    assert(Array.isArray(f.value)===['in','notIn'].includes(f.op),'筛选值类型不符');
    if(f.op==='gte'||f.op==='lte') {
      assert(!c.ids?.includes(f.field),'编号不能按大小筛选 '+f.field);
      if(c.dates?.includes(f.field)) assert(dateISO(str(f.value)),'筛选日期无效 '+f.field+'，请填写 YYYY-MM-DD');
      else assert(decimal(f.value)!=null,'筛选阈值必须是数字，日期列请先在 dates 中声明 '+f.field);
    } else compileMatch(f,c);
  }
  const types=[...(c.ids??[]),...(c.dates??[]),...(c.numbers??[]),...Object.keys(c.money??{})];
  assert(unique(types).length===types.length,'字段类型冲突');
  if(c.date) assert(c.dates?.includes(c.date),'日期列须在 dates 中声明');
  const map=new Map();
  const put=(name,to,unit)=>{
    assert(str(name)&&str(to),'字段名为空');
    const info={name:to,unit};
    const old=map.get(norm(name));
    assert(!old || old.name===to&&old.unit===unit,'列映射冲突 '+name);
    map.set(norm(name),info);
  };
  for(const [to,a] of Object.entries(c.aliases??{})) {
    assert(!Object.hasOwn(c.money??{},to),'金额别名请在 money 指定单位');
    for(const k of [to,...strings(a)]) put(k,to);
  }
  for(const [to,units] of Object.entries(c.money??{})){
    check(units,Object.keys(codes),'金额单位');
    for(const [u,a] of Object.entries(units)) for(const k of strings(a)) put(k,to,u);
  }
  for(const k of [...types,...(c.required??[]),...(c.key??[]),c.group,c.split,...(c.join?.key??[]),...(c.join?.fields??[]),...(c.join?.transactionKey??[])].filter(Boolean))
    if(!Object.hasOwn(c.money??{},k)) put(k,k);
  return map;
}

export function decimal(v,unit) {
  const s=str(v).replace(/^[¥￥]/,'');
  if(!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) return null;
  if(unit==null) {
    const n=Number(s.replaceAll(',',''));
    return Number.isFinite(n)&&Math.abs(n)<1e15?n:null;
  }
  const [whole,frac='']=s.replace(/[,+-]/g,'').split('.');
  const p=codes[unit];
  if (p===undefined||/[1-9]/.test(frac.slice(p))) return null;
  const n=Number(whole+frac.padEnd(p,'0').slice(0,p));
  return n<1e15?(s.startsWith('-')?-n:n):null;
}
export function dateISO(value) {
  if (typeof value==='number'&&value>=61&&value<2958466)
    return new Date((Math.floor(value)-25569)*86400000).toISOString().slice(0,10);
  const t=str(value);
  if(!/^\d{8}$/.test(t)&&!/^\d{4}[-/.年]\d{1,2}[-/.月]/.test(t)) return null;
  const m=t.match(/^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})日?(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)?$/);
  // Date.UTC remaps 0–99 into 1900–1999. Never change the supplied century.
  if(!m||+m[1]<100) return null;
  const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
  return d.getUTCMonth()===+m[2]-1 && d.getUTCDate()===+m[3] ? d.toISOString().slice(0,10):null;
}
export function period(date,p) {
  if(p==='month') return date.slice(0,7);
  if(p==='day') return date;
  const d=new Date(date+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  return d.toISOString().slice(0,10);
}

// A stored header can land on a later copy of the same headings when a
// monthly report loses its title rows. Never discard the earlier data.
export function checkReplayPrefix(s,h,inputs,source=s.source||s.name||'原表') {
  const field=v=>norm(v).replace(/[\p{Cf}\p{Cc}]/gu,'');
  const known=new Set(inputs.map(field));
  const note=v=>/^[^\d:]{1,20}:/.test(v);
  for(let i=0;i<h;i++){
    const cells=s.data[i].map(field).filter(Boolean);
    if(!cells.length)continue;
    // One labelled note at the end must not hide an entire business row.
    const metadata=cells.every(note)||(cells.length>1&&
      /(?:清单|汇总|月报|明细|报表|标题|名册|登记表)$/.test(cells[0])&&cells.slice(1).every(note));
    const heading=cells.some(v=>known.has(v));
    const detail=cells.length>1||/^(?:[+-]?\d+(?:\.\d+)?|[a-z]+[-_]?\d+|\S+@\S+\.\S+)$/.test(cells[0]);
    assert(!heading&&(!detail||metadata),source+' 第 '+lineAt(s,i)+' 行疑似已有表头或明细，'+
      '不能从第 '+lineAt(s,h)+' 行开始回放，请核对原表表头位置，避免跳过数据');
  }
}

// The header supplied by a person is a physical line; first and depth are
// record indices/counts. Quoted line breaks change only the former.
export function layout(s,c,map,side='left') {
  assert(!s.dateIssue,s.dateIssue);
  c={...c,...s.options};
  const {data,start=1,lines,source=s.name||'原表'}=s;
  const depth=c.depth??1;
  assert([1,2,3].includes(depth),source+' 表头支持 1 到 3 层');
  const learned=side==='left'&&Array.isArray(c.learned?.inputs)?c.learned.inputs:null;
  const wanted=side==='left' ? [...(c.required??[]),...(c.key??[]),c.metric,c.date,c.group,c.split,...(c.filters??[]).map(f=>f.field),...(c.join?.key??[]),c.join?.left].filter(Boolean)
    : [...c.join.key,...(c.join.transactionKey??[]),...(c.join.fields??[]),c.join.right].filter(Boolean);
  if(side==='left') wanted.push(...Object.keys(c.limits??{}));
  const namesAt=h=>{
    const parts=data.slice(h,h+depth).map((r,j)=>{
      let last='';
      return r.map(v=>str(v)?last=str(v):j===depth-1?'':last);
    });
    return Array.from({length:Math.max(...parts.map(p=>p.length))},(_,i)=>
      unique(parts.map(r=>r[i]).filter(Boolean)).join('/'));
  };
  let h=-1;
  if(c.header!==undefined){
    assert(validHeader(c.header),source+' 表头行 header 须为 1 至 1048576 的整数');
    const at=source+' 第 '+c.header+' 行';
    h=lines?.length?lines.indexOf(c.header):c.header-start;
    assert(h>=0&&h<data.length,at+(lines?.length?'不存在或位于跨行单元格内，请填写表头所在记录的起始行号':'不存在，请核对表头行号'));
    assert(populated(data[h]),at+'是空行，请选择有列名的表头行');
    assert(h+depth<=data.length,at+'开始不足 '+depth+' 层，请核对表头起始行和 depth');
  }else{
    // Stop at the first plausible complete header. A data cell matching
    // one more alias must never outrank a previously valid header.
    const expected=learned??wanted;
    let first=-1,structured=-1;
    for(let i=0;i<Math.min(30,data.length-depth+1);i++){
      if(!populated(data[i]))continue;
      const row=namesAt(i).filter(Boolean);
      if(!row.length) continue;
      if(first<0) first=i;
      if(structured<0 && row.length>=2) structured=i;
      const names=new Set(row.map(v=>map.get(norm(v))?.name??v));
      if(expected.length ? expected.every(k=>names.has(k)) : row.length>=2) {
        if(structured>=0&&structured!==i)throw Error(source+' 第 '+lineAt(s,structured)+' 行与第 '+lineAt(s,i)+
          ' 行均为疑似表头，请指定 header，避免跳过数据');
        h=i; break;
      }
    }
    if(h<0) h=structured>=0?structured:first;
  }
  assert(h>=0&&h+depth<=data.length,source+' 找不到表头');
  if(learned&&h>0)checkReplayPrefix(s,h,learned,source);
  const header=lineAt(s,h),at=source+' 第 '+header+' 行表头';
  const parts=namesAt(h);
  const columns=[],seen=new Set();
  const width=data.reduce((n,r)=>Math.max(n,r.length),0);
  for(let i=0;i<width;i++) {
    const raw=parts[i]??'';
    if(!raw && !data.slice(h+depth).some(r=>str(r[i]))) continue;
    const info=map.get(norm(raw))??{name:raw||'未命名列'+(i+1)};
    assert(!seen.has(info.name),at+' 列映射重复'+(learned?'，请核对列名':' '+info.name));
    if(Object.hasOwn(c.money??{},info.name)&&!info.unit) throw Error(at+' 缺少金额单位 '+info.name);
    seen.add(info.name);
    columns.push({...info,raw,i});
  }
  for(const k of wanted) assert(seen.has(k),at+' 缺少列 '+k+'，请检查表头、单位或别名');
  return {columns,first:h+depth,header};
}

// Cells are already normalized by parse. Normalize filter literals once with
// the same types, preserving text identifiers such as 001 and treating money as yuan.
const filterDay=value=>dateISO(str(value));
function compileMatch(f,c) {
  if(!['gte','lte'].includes(f.op)){
    const normalize=c.dates?.includes(f.field)?filterDay:
      Object.hasOwn(c.money??{},f.field)?v=>decimal(v,'元'):
      c.numbers?.includes(f.field)?v=>decimal(v):str;
    const choices=new Set([].concat(f.value).map(v=>normalize(v)));
    assert(!choices.has(null),'筛选值格式错误 '+f.field);
    const positive=f.op==='eq'||f.op==='in';
    return v=>choices.has(normalize(v))===positive;
  }
  const convert=c.dates?.includes(f.field)?filterDay:decimal;
  const bound=convert(f.value);
  return v=>{
    const value=convert(v);
    if(value==null||bound==null) return null;
    return f.op==='gte'?value>=bound:value<=bound;
  };
}
function sourceStatus(columns){
  // Use physical positions and original headers. A renamed audit field still
  // carries provenance, while an ordinary field named 状态 is business data.
  const names=[];
  const detail=columns[0]?.raw==='处理状态'&&columns[1]?.raw==='核对说明'&&
    /^来源表_*$/.test(columns.at(-2)?.raw)&&/^原行号_*$/.test(columns.at(-1)?.raw);
  for(const {raw,i} of columns){
    // Older detail exports reserved the first status column and suffixed
    // earlier statuses with underscores on each subsequent pass.
    names[i]=detail&&/^处理状态_+$/.test(raw)?'处理状态':raw;
  }
  return statusReader(names);
}
export const unitLabels=Object.freeze({percentage:'百分比',clock:'时刻',partial:'时间、时长或不完整日期',
  date:'日期或日期时间',date1900:'日期序号（1900 日期系统）',date1904:'日期序号（1904 日期系统）'});

function signedColumn(tab,header,j,first){
  // lookupUnits validated signed records, but a column may also contain
  // ordinary business text. Such a column must not bypass schema checks.
  for(let i=first;i<tab.data.length;i++){
    const row=tab.data[i],raw=str(row[j]);
    if(!raw||raw===header[j]&&header.every((k,c)=>k===str(row[c])))continue;
    try{if(JSON.parse(raw)?.办公搭子!=='清洗/v1')return false;}
    catch{return false;}
  }
  return true;
}

// Resolve evidence by physical column, before aliases or value conversion.
// Never attach marker readers to the caller's tab: repeated training and
// verification can read the same workbook under different headers.
function unitCheck(s,columns,first,c,side,required,checkAllUnits){
  const tab={...s};
  const header=Array(columns.length?columns.at(-1).i+1:0).fill('');
  for(const {raw,i} of columns)header[i]=raw;
  try{lookupUnits(tab,header,first-1);}
  catch(e){throw Error((s.source||s.name||'原表')+' '+e.message,{cause:e});}
  const hasUnits=tab.isPercentage||tab.isTemporal||tab.isPartialUnit||tab.dateSerialAt;
  if(!hasUnits&&!tab.unitMarkers.size)return;
  const numeric=new Set([...Object.keys(c.money??{}),...(c.numbers??[])]);
  const used=new Set([...required,...numeric,...(c.ids??[]),...(c.dates??[])]);
  if(side==='left'){
    for(const f of c.filters??[])if(['gte','lte'].includes(f.op)&&!c.dates?.includes(f.field))numeric.add(f.field);
    const plan=c.learned;
    if(plan?.key)used.add(plan.key);
    const filters=plan?.filter?.kind==='all'?plan.filter.conditions:plan?.filter?[plan.filter]:[];
    for(const f of filters){
      used.add(f.field);
      if(f.kind==='range')numeric.add(f.field);
    }
    for(const [n,col] of (plan?.columns??[]).entries())for(const field of col.fields){
      used.add(field);
      if(!['copy','key','date','month','upper','lower'].includes(col.op)||
         plan.sort?.as==='number'&&plan.sort.column===n)numeric.add(field);
    }
  }
  for(const col of columns)if(tab.unitMarkers.has(col.i)){
    col.unitTrace=true;
    if(/^清洗_原单位(?:_\d+)?$/.test(col.raw)&&signedColumn(tab,header,col.i,first))col.isUnitMarker=true;
    assert(!used.has(col.name),(s.source||s.name||'原表')+' 的「'+col.name+'」是原单位记录，请改用业务列');
  }
  if(!hasUnits)return;
  // Exact deduplication reads every field, including otherwise unused ones.
  const all=checkAllUnits||side==='left'&&c.duplicates==='exact';
  const originalUnit=(i,j)=>{
    if(tab.isPercentage?.(i,j))return 'percentage';
    const calendar=tab.dateSerialAt?.(i,j);
    if(calendar)return 'date'+calendar;
    if(tab.isPartialUnit?.(i,j))return 'partial';
    if(tab.isTemporal?.(i,j)){
      // A complete day has already been converted to ISO text by the
      // calendar-aware reader. It remains usable as a date or text key.
      if(tab.nativeAt?.(i,j))return 'date';
      return tab.isClock?.(i,j)?'clock':'partial';
    }
  };
  return (r,i,j,k)=>{
    const unit=originalUnit(i,j);
    if(!unit||unit==='date'&&!numeric.has(k))return;
    const evidence={field:k,unit,column:(s.offset??0)+j+1};
    if(unit==='date')return evidence;
    // Even a column unused by this rule may later be used as an amount.
    // Preserve the units independently of whether the current row is held.
    (r.inputUnits??=[]).push(evidence);
    if(all||used.has(k))return evidence;
  };
}
function parse(s,c,map,side,checkAllUnits) {
  const {columns,first,header}=layout(s,c,map,side);
  const stateOf=sourceStatus(columns);
  const conditions=side==='left'?(c.filters??[]).map(f=>compileMatch(f,c)):[];
  const required=new Set(side==='left'?[...(c.required??[]),...(c.key??[]),c.metric,c.date,c.group,c.split,...(c.join?.key??[]),c.join?.left,...(c.filters??[]).map(f=>f.field)].filter(Boolean):[...c.join.key,c.join.right,...(c.join.fields??[])].filter(Boolean));
  const rows=[];
  if(side==='right') for(const k of c.join.transactionKey??[]) required.add(k);
  else for(const k of Object.keys(c.limits??{})) required.add(k);
  const issueAt=unitCheck(s,columns,first,c,side,required,checkAllUnits);
  for(let i=first;i<s.data.length;i++) {
    const raw=s.data[i];
    if(!populated(raw)) continue;
    const r={values:Object.create(null),source:s.source,line:lineAt(s,i),errors:[],skip:'',raw:[]};
    const firstValue=raw.find(x=>str(x));
    if(/^(总计|合计|小计|汇总)[:：]?$/.test(str(firstValue))) r.skip='汇总行';
    if(columns.length>1&&columns.every(x=>str(raw[x.i])===x.raw)) r.skip='重复表头';
    if(!r.skip){
      const {excluded,held}=stateOf(raw);
      if(excluded)r.skip=excluded;
      else if(held)r.errors.push('来源状态为「'+held+'」');
    }
    for(const {name:k,i:j,unit} of columns) {
      const v=raw[j], t=str(v);
      const issue=t&&issueAt?.(r,i,j,k);
      let value=typeof v==='string'?t:v??'';
      if(!t) {
        value='';
        if(required.has(k)) r.errors.push(k+'缺失');
      } else if(s.fx?.[i]?.[j]) {
        value=s.fx[i][j]; r.errors.push(k+'含公式');
      } else if(issue){
        value=t;
        if(!r.skip){
          (r.unitIssues??=[]).push(issue);
          r.errors.push('「'+k+'」原单位为'+unitLabels[issue.unit]+'，请核对原表和字段用途');
        }
      } else if(c.ids?.includes(k)) {
        value=t;
        if(typeof v!=='string') r.errors.push(k+'非文本，核对前导零');
      } else if(unit || c.numbers?.includes(k)) {
        const n=decimal(v,unit);
        if(n==null) {value=t;r.errors.push(k+'数值或精度异常');}
        else value=unit?n/100:n;
      } else if(c.dates?.includes(k)) {
        const day=dateISO(t);
        if(!day){r.errors.push(k+'日期无效'+(typeof v==='number'?'，请提供含年月日的格式或 YYYY-MM-DD 文本':''));value=t;} else value=day;
      }
      if(unit){
        const original=issue?k+' '+t+'（'+unitLabels[issue.unit]+'）':k+' '+(t||'空')+unit;
        r.raw.push(original);
        if(side==='right'&&c.join.fields?.includes(k)){
          r.lookupAmounts??=Object.create(null);
          r.lookupAmounts[k]=original;
        }
      }
      r.values[k]=value;
    }
    if(r.skip) r.errors=[];
    if(!r.skip && side==='left') {
      if(!r.errors.length && c.filters?.length) {
        const decisions=conditions.map((test,i)=>test(r.values[c.filters[i].field]));
        decisions.forEach((v,n)=>{if(v===null) r.errors.push(c.filters[n].field+'无法比较');});
        if(!r.errors.length&&decisions.includes(false)) r.skip='已筛除';
      }
      if(!r.skip&&!r.unitIssues) for(const [k,b] of Object.entries(c.limits??{})){
        const v=r.values[k];
        if(typeof v==='number'&&(v<b.min||v>b.max)) r.errors.push(k+'超出范围');
      }
    }
    rows.push(r);
  }
  assert(rows.length,s.source+' 无数据');
  return {rows,columns,header,source:s.source,nativeDates:s.nativeDates};
}
function index(rows,keys,duplicates=false) {
  const by=new Map();
  for(const r of rows) {
    if(r.skip || duplicates&&r.unitIssues || keys.some(k=>!str(r.values[k]))) continue;
    const key=JSON.stringify(keys.map(k=>str(r.values[k])));
    if(!by.has(key)) by.set(key,[]);
    by.get(key).push(r);
  }
  return by;
}
function sumFen(rows,field) {
  if(!rows.length||rows.some(r=>!ok(r))) return null;
  let total=0,absolute=0;
  for(const r of rows) {
    const n=Math.round(r.values[field]*100);
    absolute+=Math.abs(n);
    assert(absolute<1e15,'分笔金额超出精度范围');
    total+=n;
  }
  return total;
}
function compare(left,right,j) {
  if(j.transactionKey) for(const list of index(right,j.transactionKey,true).values())
    if(list.length>1) for(const r of list) r.errors.push('右表流水键重复');
  const a=index(left,j.key), b=index(right,j.key);
  const result=[];
  for(const key of unique([...a.keys(),...b.keys()])) {
    const l=a.get(key)??[],r=b.get(key)??[];
    const multiple=j.mode!=='lookup'&&l.length>1||j.mode!=='sum'&&r.length>1;
    const lookup=j.mode==='lookup';
    // Keep the affected key in the reconciliation so a partial payment
    // cannot pass. A unit problem itself is not evidence of a duplicate.
    let match=!l.length?'仅右表':!r.length?'仅左表':r.some(x=>x.unitIssues)?'右表异常':
      !lookup&&l.some(x=>x.unitIssues)?'左表异常':multiple?'键重复':
      r.some(x=>!ok(x))?'右表异常':'已匹配';
    const due=lookup||l.length!==1?null:sumFen(l,j.left);
    const paid=lookup||j.mode==='compare'&&r.length>1?null:sumFen(r,j.right);
    let diff=null;
    if(match==='已匹配'&&!lookup) {
      if(!ok(l[0])) match='左表异常';
      else {
        assert(due!==null&&paid!==null,'金额缺失，无法计算差额');
        const delta=due-paid;
        assert(Math.abs(delta)<1e15,'对账金额超过精度范围');
        diff=delta/100;
        match=Math.abs(delta)>(j.tolerance??0)?'金额不符':'一致';
      }
    }
    if(lookup&&match==='已匹配'&&l.every(item=>!ok(item)))match='左表异常';
    for(const item of l) {
      const outcome=lookup&&match==='已匹配'&&!ok(item)?'左表异常':match;
      if(lookup&&outcome==='已匹配') for(const k of j.fields){
        item.values['匹配_'+k]=r[0].values[k];
        if(r[0].lookupAmounts?.[k])item.raw.push('匹配_'+r[0].lookupAmounts[k]);
      }
      if(!['已匹配','一致'].includes(outcome)) item.errors.push(outcome);
      item.match=outcome;
      item.delta=diff;
    }
    for(const item of r) item.match=match;
    result.push({key:JSON.parse(key),left:l.length,right:r.length,match,diff,
      leftAmount:due===null?null:due/100,rightAmount:paid===null?null:paid/100,
      primary:l,reference:r});
  }
  for(const x of [...left,...right]) if(!x.match) x.match=x.skip||'缺匹配键';
  return result;
}
// One issue per key, plus one issue per orphan row with no usable key.
// A missing side must not turn into a zero payment.
function reconcile(matches,rows,refs,j) {
  const pending=[];
  let short=0,over=0;
  for(const x of matches) {
    if(x.match==='一致'||x.match==='已匹配'&&x.primary.every(ok)) continue;
    const reason=x.match==='已匹配'?'左表异常':x.match;
    if(reason==='金额不符') {
      const n=Math.round(x.diff*100);
      if(n>0) short+=n; else over-=n;
      assert(short<1e15&&over<1e15,'合计差额超出精度范围');
    }
    pending.push({...x,match:reason});
  }
  for(const [side,list] of [['primary',rows],['reference',refs]]) {
    for(const r of list) if(r.match==='缺匹配键') {
      pending.push({key:j.key.map(k=>str(r.values[k])),match:r.match,
        primary:[],reference:[],[side]:[r],diff:null,leftAmount:null,rightAmount:null});
    }
  }
  pending.sort((a,b)=>Math.abs(b.diff??0)-Math.abs(a.diff??0));
  const counts={};
  for(const x of pending) counts[x.match]=(counts[x.match]??0)+1;
  const audit={待处理项:pending.length,分类:counts};
  if(j.mode!=='lookup') Object.assign(audit,{主表较多元:short/100,右表较多元:over/100});
  return {pending,audit};
}
export function run(c,sheets,other=[],{checkAllUnits=false}={}) {
  const map=config(c);
  assert(sheets.length,'没有明细表');
  assert(!!c.join===!!other.length,'join 配置与右表文件不匹配');
  const left=sheets.map(s=>parse(s,c,map,'left',checkAllUnits)),right=other.map(s=>parse(s,c,map,'right',checkAllUnits));
  const rows=left.flatMap(x=>x.rows),refs=right.flatMap(x=>x.rows);
  const names=unique(left.flatMap(x=>x.columns.map(y=>y.name)));
  if(c.duplicates==='exact') {
    const seen=new Set();
    for(const r of rows.filter(ok)) {
      const id=JSON.stringify(names.map(k=>r.values[k]??''));
      if(seen.has(id)) r.skip='重复副本';
      seen.add(id);
    }
  }
  if(c.duplicates==='hold') for(const list of index(rows,c.key,true).values())
    if(list.length>1) for(const r of list) r.errors.push('键重复');
  const matches=c.join?compare(rows,refs,c.join):[];
  const {pending,audit}=c.join?reconcile(matches,rows,refs,c.join):{pending:[]};
  for(const f of c.join?.fields??[]) {
    assert(!names.includes('匹配_'+f),'匹配列与原列重名');
    names.push('匹配_'+f);
  }
  const accepted=rows.filter(ok), review=rows.filter(r=>!r.skip&&!ok(r));
  const stats={accepted:accepted.length,review:review.length,skipped:rows.filter(r=>r.skip).length};
  if(c.join) {
    stats.rightMissing=refs.filter(r=>r.match==='缺匹配键').length;
    stats.rightDuplicates=refs.filter(r=>r.errors.includes('右表流水键重复')).length;
    stats.rightInvalid=refs.filter(r=>!r.skip&&r.errors.length).length;
  }
  assert.equal(stats.accepted+stats.review+stats.skipped,rows.length);
  const money=Object.hasOwn(c.money??{},c.metric);
  const factor=money?100:1;
  const total=list=>{
    if(!c.metric||!list.length) return null;
    const nums=list.map(r=>money?Math.round(r.values[c.metric]*100):r.values[c.metric]);
    assert(nums.reduce((n,x)=>n+Math.abs(x),0)<1e15,'汇总超出精度范围');
    return nums.reduce((n,x)=>n+x,0)/factor;
  };
  stats.total=total(accepted);
  const collect=key=>{
    const groups=new Map();
    for(const r of accepted) {
      const k=key(r);
      if(!groups.has(k)) groups.set(k,[]);
      groups.get(k).push(r);
    }
    return [...groups].map(([key,list])=>({key,count:list.length,total:total(list),list}));
  };
  const groups=c.group?collect(r=>str(r.values[c.group])).sort((a,b)=>b.total-a.total):[];
  const periods=c.date?collect(r=>period(r.values[c.date],c.period)).sort((a,b)=>a.key.localeCompare(b.key)):[];
  const splits=c.split?collect(r=>str(r.values[c.split])):[];
  return {c,rows,refs,names,review,groups,periods,splits,stats,matches,pending,audit,
    refNames:unique(right.flatMap(x=>x.columns.map(y=>y.name))),
    sources:[...left,...right].map(({header,columns,source,rows,nativeDates},i)=>({source,side:i<left.length?'主表':'右表',header,columns,count:rows.length,...(nativeDates?{nativeDates}:{})}))};
}
