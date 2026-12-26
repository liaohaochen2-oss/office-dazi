// A plan contains column references, never example rows, formula strings or paths to open.
// Both the solver and replay use integer cents with rounding only for products and ratios.
import assert from 'node:assert/strict';
import {decimal} from './core.mjs';
import {dateField,isId,sorted} from './replay.mjs';

export const money=v=>decimal(v,'元');
export const idField=name=>isId(name)||/sku|^(?:id|code)$|代码|货号|单据号|订单$|编号|流水号|[_ ](?:code|key)$|[a-z]Id$/i.test(name)&&!/(?:paid|valid)$/i.test(name);
export const measure=name=>!idField(name)&&!dateField(name)&&!/(?:日期|时间|百分比|税率|费率|折扣率|[%％])/.test(name);
export const fieldList=tables=>tables.flatMap(({headers},table)=>headers.map((name,index)=>({name,table,index})));
export const amount=v=>String(v/100);
function safe(n){
  return Number.isSafeInteger(n)&&Math.abs(n)<1e15?n:null;
}
export function rounded(num,den){
  if(!den)return null;
  if(den<0n){num=-num;den=-den;}
  return safe(Number((num<0n?-1n:1n)*(((num<0n?-num:num)+den/2n)/den)));
}
export function product(a,b,op){
  if(a===null||b===null)return null;
  return op==='mul'?rounded(BigInt(a)*BigInt(b),100n):rounded(BigInt(a)*100n,BigInt(b));
}
export const refs=expr=>expr.flatMap(t=>t.length===2?[t[1]]:[t[1],t[3]]);
export function formula(expr,field){
  return expr.map(([sign,a,op,b],i)=>(sign===-1?' − ':i?' + ':'')+field(a)+(op?(op==='mul'?' × ':' ÷ ')+field(b):'')).join('');
}
export function metric(expr,row){
  let x=0;
  for(const [sign,a,op,b] of expr){
    const v=op?product(money(row[a]),money(row[b]),op):money(row[a]);
    if(v===null)return null;
    x+=sign*v;
  }
  return safe(x);
}
const label=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=500&&!/[\r\n\x00-\x1f]/.test(x);
const list=(a,max=100)=>Array.isArray(a)&&a.length<=max;
const distinct=a=>new Set(a).size===a.length;
function validTerms(expr,keys){
  // Q × P − Q × C may share Q. Never count a term twice, accept a
  // self-product, or use the exception to reuse a denominator or addend.
  const duplicate=keys.filter((k,i)=>keys.indexOf(k)!==i);
  if(!duplicate.length)return true;
  if(duplicate.length!==1)return false;
  const shared=duplicate[0];
  return expr.filter(([,a,op,b])=>op==='mul'&&a!==b&&(a===shared||b===shared)).length===2;
}
function shape(v,keys){
  const allowed=keys.split(' ');
  assert(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===allowed.length&&allowed.every(k=>Object.hasOwn(v,k)),'多表流程结构不完整或含额外字段，请使用原始流程.json');
}
export function checkMulti(plan){
  shape(plan,'kind version tables main filter joins group columns sort');
  const {tables,main,filter,joins,group,columns,sort}=plan;
  assert(plan.kind==='office-dazi-multi'&&plan.version===1&&list(tables,6)&&tables.length>=1&&Number.isInteger(main)&&tables[main],'需要受支持的多表流程和主表');
  for(const t of tables){
    shape(t,'name headers unique');
    assert(label(t.name)&&list(t.headers)&&t.headers.length&&t.headers.every(label)&&distinct(t.headers)&&list(t.unique),'表结构或字段无效');
  }
  const fields=fieldList(tables),belongs=(k,t)=>Number.isInteger(k)&&!!fields[k]&&fields[k].table===t;
  assert(distinct(tables.map(t=>t.name)),'多表流程来源名称重复');
  for(const [i,t] of tables.entries())assert(distinct(t.unique)&&t.unique.every(k=>belongs(k,i)),'查重字段无效');
  if(filter!==null){
    shape(filter,'field keep drop');
    const {field,keep,drop}=filter;
    assert(belongs(field,main)&&list(keep,10)&&list(drop,10)&&keep.length&&drop.length&&
      [...keep,...drop].every(label)&&distinct([...keep,...drop]),'多表分类条件冲突');
  }
  assert(list(joins)&&joins.length===tables.length-1,'关联数量不符');
  const used=new Set([main]),parents=new Set([main]),selectable=new Set(fields.map((_,k)=>k));
  for(const join of joins){
    shape(join,join?.via===undefined?'left right mode amounts':'left right mode amounts via');
    const {left,right,mode,amounts,via}=join,t=fields[right]?.table,parent=fields[left]?.table;
    assert(Number.isInteger(left)&&parents.has(parent)&&Number.isInteger(right)&&t!=null&&!used.has(t)&&['lookup','sum'].includes(mode),
      '多表匹配键或关联顺序无效，请先匹配上一级，不能循环匹配或使用分笔表继续关联');
    if(via!==undefined)assert(list(via,2)&&via.length===2&&via[0]!==left&&via[1]!==right&&
      belongs(via[0],parent)&&belongs(via[1],t),'联合匹配必须在同一对原表中各选两个不同的字段');
    assert(list(amounts)&&distinct(amounts)&&amounts.every(k=>belongs(k,t)&&k!==right&&k!==via?.[1]&&measure(fields[k].name))&&
      (mode==='sum'?amounts.length>0:!amounts.length),'分笔合计列无效');
    for(const [i,f] of fields.entries())if(f.table===t&&(i===right||i===via?.[1]||mode==='sum'&&!amounts.includes(i)))selectable.delete(i);
    used.add(t);
    if(mode==='lookup')parents.add(t);
  }
  const valid=k=>Number.isInteger(k)&&selectable.has(k);
  assert(group===null||valid(group),'分组字段无效');
  assert(list(columns)&&columns.length>=2&&distinct(columns.map(c=>c?.name)),'输出列重复或不足');
  for(const c of columns){
    assert(label(c?.name)&&['copy','key','count','sum','mean','value'].includes(c.op),'结果字段无效');
    const {op}=c;
    assert((group===null?['copy','value']:['key','count','sum','mean']).includes(op),'汇总与明细不能混用');
    if(op==='count')shape(c,'name op');
    else if(op==='copy'||op==='key'){
      shape(c,'name op field');
      assert(valid(c.field)&&(op!=='key'||c.field===group),'输出来源无效');
    }else{
      shape(c,'name op expr');
      assert(list(c.expr,3)&&c.expr.length&&c.expr[0]?.[0]===1&&c.expr.every(t=>list(t,4)&&[1,-1].includes(t[0])&&
        (t.length===2||t.length===4&&['mul','div'].includes(t[2]))),'数值计算规则无效');
      const keys=refs(c.expr);
      assert(validTerms(c.expr,keys)&&keys.every(k=>valid(k)&&measure(fields[k].name)),'计算字段无效');
    }
  }
  assert(columns.filter(c=>c.op==='key').length===(group===null?0:1),'需要唯一的分组列');
  if(sort!==null){
    shape(sort,'column direction as');
    assert(Number.isInteger(sort.column)&&columns[sort.column]&&['asc','desc'].includes(sort.direction)&&['text','number'].includes(sort.as),'排序设置无效');
  }
  return fields;
}

// Match by schema, not position or month. Names break ties only for identical schemas.
export function align(tables,sources){
  assert(tables.length===sources.length,'新批次原表数量有变化，请核对来源');
  const used=new Set();
  return tables.map(t=>{
    const matches=sources.filter(s=>s.headers.length===t.headers.length&&t.headers.every(k=>s.headers.includes(k)));
    assert(matches.length,'找不到与「'+t.name+'」列名一致的表，请核对增减或改名的字段');
    const s=matches.length===1?matches[0]:matches.find(s=>s.name===t.name);
    assert(s&&!used.has(s),'多张表的列完全相同，请保留「'+t.name+'」等原表名或工作表名以明确用途');
    used.add(s);
    const order=t.headers.map(k=>s.headers.indexOf(k));
    return {...s,headers:t.headers,rows:s.rows.map(r=>order.map(i=>r[i]))};
  });
}
export function bucket(rows,key){
  const map=new Map();
  for(const row of rows){
    const value=typeof key==='function'?key(row):row[key];
    if(!map.has(value))map.set(value,[]);
    map.get(value).push(row);
  }
  return map;
}
function uniqueField(s,field){
  const seen=new Set();
  for(const [i,r] of s.rows.entries()){
    const v=r[field.index];
    assert(v&&!seen.has(v),'「'+s.name+'」第 '+(s.lines?.[i]??i+2)+' 行「'+field.name+'」'+(v?'重复':'为空')+'，请核对后重跑');
    seen.add(v);
  }
}
function total(values){
  let n=0n;
  for(const value of values){
    if(value===null)return null;
    n+=BigInt(value);
  }
  return safe(Number(n));
}
// The pair is encoded with its boundaries. A separator in a shop code or
// order number must never turn two different keys into the same record.
export function keyAt(row,a,b){
  if(b===undefined)return row[a];
  return row[a]&&row[b]?JSON.stringify([row[a],row[b]]):'';
}
const location=(table,i)=>'「'+table.name+'」第 '+(table.lines?.[i]??i+2)+' 行';
function keyIndex(table,a,b,unique){
  const index=new Map();
  for(const [i,r] of table.rows.entries()){
    const key=keyAt(r,a.index,b?.index);
    if(!key||unique&&index.has(key)){
      const fields=b?'联合键「'+a.name+' + '+b.name+'」':'「'+a.name+'」';
      assert.fail(location(table,i)+fields+(key?'重复':'有空值')+'，请核对后重跑');
    }
    if(!index.has(key))index.set(key,[]);
    index.get(key).push(i);
  }
  return index;
}
// Read links in parent-before-child order. A many-to-one lookup may
// repeat an attribute. A split payment must contribute to only one row.
export function joinRows({main,filter,joins,tables},sources,fields){
  if(tables)for(const [i,t] of tables.entries())for(const k of t.unique)uniqueField(sources[i],fields[k]);
  const src=sources[main],indexes=[],audit=[];
  for(const j of joins){
    const right=fields[j.right],local=fields[j.left],via=fields[j.via?.[0]];
    const other=sources[right.table],parent=sources[local.table];
    const grouped=keyIndex(other,right,fields[j.via?.[1]],j.mode==='lookup');
    if(j.mode==='sum'){
      const parents=keyIndex(parent,local,via,true);
      for(const [key,positions] of grouped)if(!parents.has(key))
        assert.fail(location(other,positions[0])+'存在'+(parent===src?'主表':'上级表「'+parent.name+'」')+'以外的分笔记录，请核对期间和编号');
    }
    const cols=fields.flatMap((f,k)=>f.table===right.table?[k]:[]);
    indexes.push({j,parent,other,grouped,local,via,cols,touched:new Set()});
  }
  const rows=[],lines=[];
  const base=fields.findIndex(f=>f.table===main),positions=[];
  for(const [i,r] of src.rows.entries()){
    const line=src.lines?.[i]??i+2;
    if(filter){
      const f=fields[filter.field],v=r[f.index];
      if(filter.drop.includes(v))continue;
      assert(filter.keep.includes(v),'「'+src.name+'」第 '+line+' 行「'+f.name+'」出现未学习的类别，请核实应计入还是排除');
    }
    const row=Array(fields.length).fill('');
    positions[main]=i;
    for(const [k,v] of r.entries())row[base+k]=v;
    for(const {j,parent,other,grouped,local,via,cols,touched} of indexes){
      const key=keyAt(row,j.left,j.via?.[0]),matches=grouped.get(key);
      if(!key||!matches){
        const origin=parent===src?'':'（对应主表第 '+line+' 行）';
        assert.fail(location(parent,positions[local.table])+origin+'「'+local.name+(via?' + '+via.name:'')+'」'+
          (key?'':'有空值，')+'在「'+other.name+'」缺少匹配，不能当作零');
      }
      if(j.mode==='sum'&&touched.has(key))assert.fail(location(src,i)+'会重复计入「'+other.name+'」的分笔合计，请核对上级表关联是否唯一');
      touched.add(key);
      if(j.mode==='lookup'){
        positions[fields[j.right].table]=matches[0];
        const record=other.rows[matches[0]];
        for(const k of cols)row[k]=record[fields[k].index];
      }else for(const k of j.amounts){
        const sum=total(matches.map(i=>money(other.rows[i][fields[k].index])));
        assert(sum!==null,'「'+other.name+'」分笔列「'+fields[k].name+'」存在空值、精度或数值异常');
        row[k]=amount(sum);
      }
    }
    rows.push(row);
    lines.push(line);
  }
  assert(rows.length,'本批没有能计入的明细，请核对筛选条件');
  for(const {parent,other,grouped,touched,j} of indexes){
    let unused=0;
    for(const [k,items] of grouped)if(!touched.has(k))unused+=items.length;
    audit.push({表:other.name,上级表:parent.name,原始行数:other.rows.length,关联键数:grouped.size,匹配主表行数:rows.length,未使用行数:unused,处理:j.mode==='sum'?'按键先合计':'唯一匹配'});
  }
  return {rows,lines,audit};
}
export function replayMulti(plan,inputs){
  const fields=checkMulti(plan),sources=align(plan.tables,inputs);
  const joined=joinRows(plan,sources,fields),main=sources[plan.main];
  const {group,columns}=plan;
  const metrics=columns.filter(c=>c.expr);
  const data=joined.rows.map((r,i)=>({
    r,line:joined.lines[i],values:new Map(metrics.map(c=>{
      const n=metric(c.expr,r);
      assert(n!==null,'「'+main.name+'」第 '+joined.lines[i]+' 行计算「'+c.name+'」失败，请检查空值、精度或除数');
      return [c,n];
    }))
  }));
  const grouped=group!==null;
  if(grouped)assert(data.every(d=>d.r[group]),'分组列「'+fields[group].name+'」有空值，请先核实');
  const groups=grouped?[...bucket(data,d=>d.r[group]).values()]:data.map(d=>[d]);
  const result=groups.map(g=>columns.map(c=>{
    if(c.op==='count')return String(g.length);
    if(c.field!==undefined)return g[0].r[c.field];
    const sum=total(g.map(d=>d.values.get(c)));
    assert(sum!==null,'「'+c.name+'」合计超出支持精度');
    return amount(c.op==='mean'?rounded(BigInt(sum),BigInt(g.length)):sum);
  }));
  const key=plan.tables[plan.main].unique[0]??plan.joins.find(j=>j.mode==='sum')?.left;
  const trace=[...new Set([key,group,...plan.joins.flatMap(j=>j.via?[j.left,j.via[0]]:[j.left]),...metrics.flatMap(c=>refs(c.expr))])].filter(k=>k!=null);
  const calculated=new Set(metrics.flatMap(c=>refs(c.expr)));
  const available=new Set(['主表原行',...metrics.map(c=>c.name)]);
  const traceNames=trace.map(k=>{
    const base=fields[k].name+(plan.joins.some(j=>j.amounts.includes(k))?'合计':'');
    let name=base;
    for(let i=1;available.has(name);i++)name=base+'（原值'+i+'）';
    available.add(name);
    return name;
  });
  const detailHeaders=['主表原行',...traceNames,...metrics.map(c=>c.name)];
  const details=data.map(d=>[String(d.line),...trace.map(k=>calculated.has(k)?amount(money(d.r[k])):d.r[k]),...metrics.map(c=>amount(d.values.get(c)))]);
  return {headers:columns.map(c=>c.name),rows:sorted(result,plan.sort),details,detailHeaders,
    numericColumns:columns.flatMap((c,i)=>c.field===undefined?[i]:[]),
    detailNumeric:[...trace.flatMap((k,i)=>calculated.has(k)?[i+1]:[]),...metrics.map((_,i)=>trace.length+1+i)],
    audit:joined.audit,included:data.length,excluded:main.rows.length-data.length,
    names:sources.map(s=>s.name)};
}
