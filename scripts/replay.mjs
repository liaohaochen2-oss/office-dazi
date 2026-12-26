// A learned workflow is data, never executable code. Only the operators listed
// here can run, whether the JSON came from learning or was edited by a user.
import assert from 'node:assert/strict';
import {decimal,dateISO,run,ok,str,unique} from './core.mjs';

export const unary=['copy','date','month','number','yuan','wan','fen','upper','lower'];
export const binary=['add','sub','mul','div'];
export const aggregates=['sum','count','mean'];
const identifier= /单号|订单号|编号|工号|条码|手机号|证件|身份证|编码|电话|邮编|账号|流水号|(^|_)id$/i;
export const isId=x=>identifier.test(x);
// The workbook reader resolves a native day while the calendar and cell format are
// available. A remaining number in a learned rule has no calendar evidence.
// Keep explicit YYYYMMDD values, including those stored as integers.
export const dateField=k=>!isId(k)&&!/(?:金额|单价|数量|时长|小时|分钟|时间戳|天数|次数|id$)/i.test(k)&&
  (/日期|时间|年月日|(?:下单|交易|付款|开票|入职|离职|到期|出生|登记|发货|结算)日$|(?:^|[^a-z])(?:date|datetime)(?:$|[^a-z])/i.test(k)||/Date$/.test(k));
export const bareDateNumber=v=>/^[+-]?\d{1,7}(?:\.\d+)?$/.test(str(v));
export const dateRule=rule=>rule.op==='date'||rule.op==='month'||
  (rule.op==='copy'||rule.op==='key')&&(dateField(rule.name)||dateField(rule.fields[0]));
const day=v=>dateISO(str(v));
const plain=v=>str(v).replace(/^[¥￥]/,'').replaceAll(',','');
function numeric(v) {
  if (decimal(v)===null) return null;
  const [a,b='']=plain(v).split('.');
  if (b.length>12||a.length>17) return null;
  return [BigInt(a+b),10n**BigInt(b.length)];
}
function ratio(n,d,places=2) {
  if(!d) return null;
  if(d<0n) {n=-n;d=-d;}
  const scale=10n**BigInt(places);
  const rounded=((n<0n?-n:n)*scale+d/2n)/d;
  if(rounded>=10n**15n) return null;
  return Number(n<0n?-rounded:rounded)/Number(scale);
}
export function arithmetic(op,a,b) {
  const x=numeric(a),y=numeric(b);
  if(!x||!y) return null;
  const [s,t]=x,[u,v]=y;
  switch(op){
    case 'add': return ratio(s*v+u*t,t*v);
    case 'sub': return ratio(s*v-u*t,t*v);
    case 'mul': return ratio(s*u,t*v);
    case 'div': return ratio(s*v,t*u);
    default: return null;
  }
}
export function value(rule,row) {
  const [a,b]=rule.fields;
  const v=row[a];
  if(rule.op==='copy') return bareDateNumber(v)&&dateRule(rule)?null:v;
  if(binary.includes(rule.op)) return arithmetic(rule.op,v,row[b]);
  if(!str(v)) return null;
  switch(rule.op){
    case 'date': return day(v);
    case 'month': return day(v)?.slice(0,7)??null;
    case 'upper': return str(v).toUpperCase();
    case 'lower': return str(v).toLowerCase();
    case 'number': return decimal(v);
    case 'yuan': case 'wan': case 'fen': {
      const n=decimal(v,{yuan:'元',wan:'万元',fen:'分'}[rule.op]);
      return n===null?null:n/100;
    }
    default: return null;
  }
}
export function aggregate(rule,items) {
  if(rule.op==='count') return items.length;
  let total=0n;
  for(const item of items) {
    const n=decimal(item[rule.fields[0]],'元');
    if(n===null) return null;
    total+=BigInt(n);
  }
  return ratio(total,100n*(rule.op==='mean'?BigInt(items.length):1n));
}
export function compareValues(a,b,as) {
  if(as==='number') return decimal(a)-decimal(b);
  return str(a).localeCompare(str(b),'zh-Hans-CN',{numeric:false});
}
export function sorted(rows,sort) {
  if(!sort) return rows;
  const {column,direction,as}=sort;
  if(as==='number') assert(rows.every(r=>decimal(r[column])!==null),'排序列有非数字，请核实原表');
  return [...rows].sort((a,b)=>compareValues(a[column],b[column],as)*(direction==='desc'?-1:1));
}
export function ensurePlan(p) {
  assert(p?.schema===1&&['detail','group'].includes(p.mode),'未知学习流程版本或模式');
  assert(Array.isArray(p.inputs)&&p.inputs.length&&p.inputs.every(k=>typeof k==='string'&&str(k)),'需要输入列名');
  assert(unique(p.inputs).length===p.inputs.length,'输入字段重复');
  assert(Array.isArray(p.columns)&&p.columns.length,'没有输出列');
  const names=p.columns.map(r=>r.name);
  assert(names.every(k=>typeof k==='string'&&str(k))&&unique(names).length===names.length,'结果列名冲突');
  for(const r of p.columns){
    const allowed=p.mode==='group'?['key',...aggregates]:[...unary,...binary];
    assert(allowed.includes(r.op),'不支持的操作 '+r.op);
    const arity=r.op==='count'?0:binary.includes(r.op)?2:1;
    assert(Array.isArray(r.fields)&&r.fields.length===arity&&r.fields.every(k=>p.inputs.includes(k)),'无效的来源列 '+r.name);
  }
  if(p.mode==='group') assert(p.columns.filter(r=>r.op==='key').length===1,'需要一个分组键');
  if(p.key) assert(p.inputs.includes(p.key)&&p.mode==='detail','无效明细键');
  const filters=p.filter?.kind==='all'?p.filter.conditions:p.filter?[p.filter]:[];
  if(p.filter?.kind==='all')
    assert(p.mode==='detail'&&Array.isArray(filters)&&[2,3].includes(filters.length)&&unique(filters.map(f=>f?.field)).length===filters.length,'联合筛选须含两至三个不同字段');
  for(const f of filters){
    if(f?.kind==='range') {
      const {field,low,high,keepSide}=f;
      assert(p.inputs.includes(field)&&Number.isFinite(low)&&Number.isFinite(high)&&low<high&&
        ['low','high'].includes(keepSide),'数值筛选边界无效');
    }else{
      const {field,keep,drop}=f??{};
      assert(f?.kind==null&&p.inputs.includes(field)&&Array.isArray(keep)&&Array.isArray(drop)&&keep.length&&drop.length
        &&[...keep,...drop].every(x=>typeof x==='string'&&x)&&!keep.some(x=>drop.includes(x)),'分类筛选规则冲突');
    }
  }
  if(p.sort) assert(Number.isInteger(p.sort.column)&&p.sort.column>=0&&p.sort.column<names.length&&
    ['asc','desc'].includes(p.sort.direction)&&['number','text'].includes(p.sort.as),'排序无效');
  return filters;
}
export function execute(c,sheets,refs=[]) {
  if(!c.learned) return run(c,sheets,refs);
  const p=c.learned;
  const filters=ensurePlan(p);
  assert(!Object.keys(c).some(k=>!['version','title','learned','duplicates','header','sheets'].includes(k))
    &&['none','exact'].includes(c.duplicates??'none'),'学习流程只支持独立回放，不能混用其他业务规则');
  const m=run(c,sheets,refs);
  for(const s of m.sources) {
    const mapped=new Set(s.columns.map(x=>x.name));
    const missing=p.inputs.filter(k=>!mapped.has(k));
    assert(!missing.length,s.source+' 缺少学习时的字段 '+missing.join('、'));
    // A signed clean export can add a trace field to otherwise identical
    // inputs. Every unrelated or mixed business column remains mandatory.
    const extra=s.columns.filter(col=>!p.inputs.includes(col.name)&&!col.isUnitMarker).map(col=>col.name);
    assert(!extra.length,s.source+' 出现未学习的字段 '+extra.join('、')+'，请检查表结构');
  }
  // Match training's unique-key check after exact deduplication but before
  // business filters. A cancellation can conflict with an included order.
  if(p.key){
    const keys=new Map();
    for(const r of m.rows){
      if(r.skip||r.unitIssues?.length)continue;
      const k=str(r.values[p.key]);
      if(!k) r.errors.push('明细键为空');
      else if(keys.has(k)){
        const first=keys.get(k);
        if(!first.errors.includes('明细键重复')) first.errors.push('明细键重复');
        r.errors.push('明细键重复');
      }else keys.set(k,r);
    }
  }
  for(const r of m.rows) {
    if(r.skip||r.unitIssues?.length) continue;
    let excluded=false;
    for(const f of filters){
      if(f.kind==='range'){
        const {field,low,high,keepSide}=f;
        const n=decimal(r.values[field]);
        if(n===null||n>low&&n<high) r.errors.push(field+'无法确定筛选边界');
        else if((n>=high?'high':'low')!==keepSide)excluded=true;
      }else{
        const v=str(r.values[f.field]);
        if(f.drop.includes(v))excluded=true;
        else if(!f.keep.includes(v))r.errors.push(f.field+'出现未知类别');
      }
    }
    if(excluded&&!r.errors.length)r.skip='已筛除';
  }
  const output=[];
  if(p.mode==='detail') {
    for(const r of m.rows) if(ok(r)) {
      const row=p.columns.map(col=>{
        const v=value(col,r.values);
        if(v==null)r.errors.push(dateRule(col)&&bareDateNumber(r.values[col.fields[0]])?
          col.name+'是缺少日期格式的数字，请在原表副本中确认年月日':col.name+'无法转换或计算');
        return v;
      });
      if(p.sort?.as==='number'&&decimal(row[p.sort.column])===null) r.errors.push('排序列非数字');
      if(ok(r)) output.push(row);
    }
  } else {
    const key=p.columns.find(x=>x.op==='key'),k=key.fields[0],groups=new Map();
    const calendar=dateRule(key);
    for(const r of m.rows) if(!r.skip){
      // A rate displayed as 100% cannot identify a different group's key 1.
      // Other errors still hold the entire known group.
      if(r.unitIssues?.some(x=>x.field===k))continue;
      const id=str(r.values[k]);
      if(!id) {r.errors.push(k+'为空');continue;}
      if(calendar&&bareDateNumber(id)){r.errors.push(k+'是缺少日期格式的数字，请确认年月日后再分组');continue;}
      if(!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(r);
    }
    for(const [id,group] of groups) {
      const values=group.every(ok)?group.map(r=>r.values):null;
      const row=values&&p.columns.map(col=>col.op==='key'?id:aggregate(col,values));
      if(!row||row.includes(null)) {
        for(const r of group) r.errors.push('组内有异常，整组暂缓汇总');
      } else output.push(row);
    }
  }
  m.transformed=[p.columns.map(col=>col.name),...sorted(output,p.sort)];
  m.review=m.rows.filter(r=>!r.skip&&!ok(r));
  m.stats={accepted:m.rows.filter(ok).length,review:m.review.length,skipped:m.rows.filter(r=>r.skip).length,
    total:null,outputRows:output.length};
  assert.equal(m.stats.accepted+m.stats.skipped+m.stats.review,m.rows.length);
  return m;
}
