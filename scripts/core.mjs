// Independent of the spreadsheet engine. All money arithmetic uses integer fen.
import assert from 'node:assert/strict';
export const str = x => String(x ?? '').trim();
const norm = x => str(x).normalize('NFKC').replace(/\s/g,'').toLowerCase();
export const unique = a => [...new Set(a)];
const populated = a => a.some(v=>str(v)!=='');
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
  check(c,'version title aliases money required ids dates numbers header depth sheets key duplicates filters limits group metric date period split join rename template sources'.split(' '),'流程');
  for(const opts of Object.values(c.sources??{})) {
    check(opts,['header','depth','sheets'],'sources');
    if('header' in opts) assert(Number.isInteger(opts.header)&&opts.header>=1,'表头行错误');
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
  assert(c.header===undefined || Number.isInteger(c.header)&&c.header>0,'header 从 1 开始');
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
  const m=t.match(/^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})日?(?:[ T]\d\d?:\d\d(?::\d\d)?)?$/);
  if(!m) return null;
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

// 只以表头和明确的业务字段定位数据区，避免根据金额大小猜计量单位。
export function layout(s,c,map,side='left') {
  c={...c,...s.options};
  const {data,start,source}=s;
  const depth=c.depth??1;
  const wanted=side==='left' ? [...(c.required??[]),...(c.key??[]),c.metric,c.date,c.group,c.split,...(c.filters??[]).map(f=>f.field),...(c.join?.key??[]),c.join?.left].filter(Boolean)
    : [...c.join.key,...(c.join.transactionKey??[]),...(c.join.fields??[]),c.join.right].filter(Boolean);
  if(side==='left') wanted.push(...Object.keys(c.limits??{}));
  let h=c.header?c.header-start:-1;
  if(!c.header) {
    let best=-Infinity;
    for(let i=0;i<Math.min(30,data.length-depth+1);i++){
      const row=data[i+depth-1].filter(x=>str(x));
      if(!row.length) continue;
      const score=row.reduce((n,v)=>n+(map.has(norm(v))?30:0),0)
        +(row.length>=2?10:0)-i*0.4;
      if(score>best){h=i;best=score;}
    }
  }
  assert(h>=0&&h+depth<=data.length,source+' 找不到表头');
  const parts=data.slice(h,h+depth).map((r,j)=>{
    let last='';
    return r.map(v=>str(v)?last=str(v):j===depth-1?'':last);
  });
  const columns=[],seen=new Set();
  const width=data.reduce((n,r)=>Math.max(n,r.length),0);
  for(let i=0;i<width;i++) {
    const raw=unique(parts.map(r=>r[i]).filter(Boolean)).join('/');
    if(!raw && !data.slice(h+depth).some(r=>str(r[i]))) continue;
    const info=map.get(norm(raw))??{name:raw||'未命名列'+(i+1)};
    assert(!seen.has(info.name),source+' 列映射重复 '+info.name);
    if(Object.hasOwn(c.money??{},info.name)&&!info.unit) throw Error(source+' 缺少金额单位 '+info.name);
    seen.add(info.name);
    columns.push({...info,raw,i});
  }
  for(const k of wanted) assert(seen.has(k),source+' 缺少列 '+k+'，请检查表头、单位或别名');
  return {columns,first:h+depth,header:h+start};
}

function included(f,v) {
  const x=f.value;
  if(f.op==='in'||f.op==='notIn') return x.map(str).includes(str(v))===(f.op==='in');
  if(f.op==='eq'||f.op==='ne') return (str(v)===str(x))===(f.op==='eq');
  return f.op==='gte'?v>=x:v<=x;
}
function parse(s,c,map,side) {
  const {columns,first,header}=layout(s,c,map,side);
  const required=new Set(side==='left'?[...(c.required??[]),...(c.key??[]),c.metric,c.date,c.group,c.split,...(c.join?.key??[]),c.join?.left,...(c.filters??[]).map(f=>f.field)].filter(Boolean):[...c.join.key,c.join.right,...(c.join.fields??[])].filter(Boolean));
  const rows=[];
  if(side==='right') for(const k of c.join.transactionKey??[]) required.add(k);
  else for(const k of Object.keys(c.limits??{})) required.add(k);
  for(let i=first;i<s.data.length;i++) {
    const raw=s.data[i];
    if(!populated(raw)) continue;
    const r={values:Object.create(null),source:s.source,line:s.lines?.[i]??s.start+i,errors:[],skip:'',raw:[]};
    const firstValue=raw.find(x=>str(x));
    if(/^(总计|合计|小计|汇总)[:：]?$/.test(str(firstValue))) r.skip='汇总行';
    if(columns.length>1&&columns.every(x=>str(raw[x.i])===x.raw)) r.skip='重复表头';
    for(const {name:k,i:j,unit} of columns) {
      const v=raw[j], t=str(v);
      let value=typeof v==='string'?t:v??'';
      if(!t) {
        value='';
        if(required.has(k)) r.errors.push(k+'缺失');
      } else if(s.fx?.[i]?.[j]) {
        value=s.fx[i][j]; r.errors.push(k+'含公式');
      } else if(c.ids?.includes(k)) {
        value=t;
        if(typeof v!=='string') r.errors.push(k+'非文本，核对前导零');
      } else if(unit || c.numbers?.includes(k)) {
        const n=decimal(v,unit);
        if(n==null) {value=t;r.errors.push(k+'数值或精度异常');}
        else value=unit?n/100:n;
      } else if(c.dates?.includes(k)) {
        const day=dateISO(v);
        if(!day){r.errors.push(k+'日期无效');value=t;} else value=day;
      }
      if(unit) r.raw.push(k+' '+(t||'空')+unit);
      r.values[k]=value;
    }
    if(r.skip) r.errors=[];
    if(!r.skip && side==='left') {
      if(!r.errors.length && c.filters?.some(f=>!included(f,r.values[f.field]))) r.skip='已筛除';
      if(!r.skip) for(const [k,b] of Object.entries(c.limits??{})){
        const v=r.values[k];
        if(typeof v==='number'&&(v<b.min||v>b.max)) r.errors.push(k+'超出范围');
      }
    }
    rows.push(r);
  }
  assert(rows.length,s.source+' 无数据');
  return {rows,columns,header,source:s.source};
}
function index(rows,keys) {
  const by=new Map();
  for(const r of rows) {
    if(r.skip || keys.some(k=>!str(r.values[k]))) continue;
    const key=JSON.stringify(keys.map(k=>str(r.values[k])));
    if(!by.has(key)) by.set(key,[]);
    by.get(key).push(r);
  }
  return by;
}
function compare(left,right,j) {
  if(j.transactionKey) for(const list of index(right,j.transactionKey).values())
    if(list.length>1) for(const r of list) r.errors.push('右表流水键重复');
  const a=index(left,j.key), b=index(right,j.key);
  const result=[];
  for(const key of unique([...a.keys(),...b.keys()])) {
    const l=a.get(key)??[],r=b.get(key)??[];
    const multiple=j.mode!=='lookup'&&l.length>1||j.mode!=='sum'&&r.length>1;
    const lookup=j.mode==='lookup';
    let match=!l.length?'仅右表':!r.length?'仅左表':multiple?'键重复':
      r.some(x=>!ok(x))?'右表异常':'已匹配';
    let diff=null;
    if(match==='已匹配'&&!lookup) {
      if(!ok(l[0])) match='左表异常';
      else {
        const payments=r.map(x=>Math.round(x.values[j.right]*100));
        assert(payments.reduce((n,v)=>n+Math.abs(v),0)<1e15,'分笔回款超出精度范围');
        const balance=payments.reduce((n,v)=>n+v,0);
        const delta=Math.round(l[0].values[j.left]*100)-balance;
        assert(Math.abs(balance)<1e15&&Math.abs(delta)<1e15,'对账金额超过精度范围');
        diff=delta/100;
        match=Math.abs(delta)>(j.tolerance??0)?'金额不符':'一致';
      }
    }
    for(const item of l) {
      if(lookup&&match==='已匹配') for(const k of j.fields) item.values['匹配_'+k]=r[0].values[k];
      if(!['已匹配','一致'].includes(match)) item.errors.push(match);
      item.match=match;
      item.delta=diff;
    }
    for(const item of r) item.match=match;
    result.push({key:JSON.parse(key),left:l.length,right:r.length,match,diff});
  }
  for(const x of [...left,...right]) if(!x.match) x.match=x.skip||'缺匹配键';
  return result;
}
export function run(c,sheets,other=[]) {
  const map=config(c);
  assert(sheets.length,'没有明细表');
  assert(!!c.join===!!other.length,'join 配置与右表文件不匹配');
  const left=sheets.map(s=>parse(s,c,map,'left')),right=other.map(s=>parse(s,c,map,'right'));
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
  if(c.duplicates==='hold') for(const list of index(rows,c.key).values())
    if(list.length>1) for(const r of list) r.errors.push('键重复');
  const matches=c.join?compare(rows,refs,c.join):[];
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
  return {c,rows,refs,names,review,groups,periods,splits,stats,matches,
    refNames:unique(right.flatMap(x=>x.columns.map(y=>y.name))),
    sources:[...left,...right].map(({header,columns,source,rows})=>({source,header,columns,count:rows.length}))};
}
