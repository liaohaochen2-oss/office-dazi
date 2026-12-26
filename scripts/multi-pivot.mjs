// Infer the axes from category values, not from file names, and require the
// same expression to explain every populated intersection and every margin.
import assert from 'node:assert/strict';
import {discover,expressions} from './multi-infer.mjs';
import {align,amount,checkMulti,joinRows,measure,metric,money,refs,rounded} from './multi-model.mjs';
import {same} from './verification.mjs';

const label=s=>typeof s==='string'&&s.length>0&&s.length<=500&&s.trim()===s&&!/[\x00-\x1f]/.test(s);
const total=s=>/^(总计|合计|Grand Total)$/i.test(s);
const eq=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
const set=a=>[...new Set(a)];
const key=JSON.stringify;
const compare=(a,b)=>a.localeCompare(b,'zh-Hans-CN',{numeric:true});
const codeOrder=(a,b)=>a===b?0:a<b?-1:1;
const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&eq(Object.keys(o).sort(),keys.split(' ').sort());
export const opNames={sum:'求和',count:'计数',mean:'平均值'};
function fieldNames(base,pivot){
  const names=base.tables.flatMap(t=>t.headers);
  return {row:pivot.keys.map(k=>names[k]),axis:names[pivot.axis],measure:base.columns[1].name};
}
function byAxis(items,pivot){
  if(pivot.axisOrder==='source')return items;
  if(pivot.axisOrder==='code')return [...items].sort(codeOrder);
  if(pivot.axisOrder==='given'){
    const present=new Set(items),prior=new Set(pivot.labels);
    return [...pivot.labels.filter(x=>present.has(x)),...items.filter(x=>!prior.has(x))];
  }
  return [...items].sort((a,b)=>compare(a,b)*(pivot.axisOrder==='asc'?1:-1));
}
function validPivot(base,p){
  const fields=checkMulti(base);
  assert(shape(p,'keys headers axis axisOrder labels rowOrder totalColumn totalRow missing repeat'),'透视参数不完整或含额外字段');
  const {keys,headers,axis,axisOrder,labels,rowOrder,totalColumn,totalRow,missing,repeat}=p;
  const available=k=>Number.isInteger(k)&&fields[k]&&!base.joins.some(j=>j.right===k||j.via?.[1]===k||
    j.mode==='sum'&&fields[j.right].table===fields[k].table);
  assert(Array.isArray(keys)&&keys.length>=1&&keys.length<=3&&keys.every(available)&&available(axis)&&
    new Set([...keys,axis]).size===keys.length+1,'透视行列字段无效或重复');
  assert(Array.isArray(headers)&&headers.length===keys.length&&headers.every(label)&&set(headers).length===headers.length,'透视表行标题异常');
  assert(['source','given','asc','desc','code'].includes(axisOrder)&&Array.isArray(labels)&&labels.length<=100&&
    labels.every(label)&&set(labels).length===labels.length&&(axisOrder==='given'?labels.length>=2:!labels.length),'透视列项目设置无效');
  assert(['source','asc','desc','low','high','code'].includes(rowOrder)&&
    (totalColumn===null||total(totalColumn))&&(totalRow===null||total(totalRow))&&
    ['blank','zero'].includes(missing)&&typeof repeat==='boolean','透视合计、排序或空值选项无效');
  assert(base.group===keys[0]&&base.sort===null&&base.columns.length===2&&base.columns[0].op==='key'&&
    Object.hasOwn(opNames,base.columns[1].op),'透视汇总规则无效');
  return fields;
}
export function checkPivot(base,p){validPivot(base,p);}
function reduce(items,op){
  if(op==='count')return items.length*100;
  const n=items.reduce((s,item)=>s+BigInt(item.v),0n);
  return rounded(n,BigInt(op==='mean'?items.length:1));
}
function rowsFor(keys,axis,records){
  const groups=new Map(),byColumn=new Map();
  for(const item of records){
    const tuple=keys.map(k=>item.row[k]),id=key(tuple),col=item.row[axis];
    assert(tuple.every(label)&&label(col),'透视的行字段或列字段有空值或无效文字，请先核对');
    if(!groups.has(id))groups.set(id,{tuple,items:[],cells:new Map()});
    const g=groups.get(id);
    if(!g.cells.has(col))g.cells.set(col,[]);
    if(!byColumn.has(col))byColumn.set(col,[]);
    g.items.push(item);
    g.cells.get(col).push(item);
    byColumn.get(col).push(item);
  }
  return {groups:[...groups.values()],byColumn};
}
function ordered(groups,mode,op){
  if(mode==='source')return groups;
  if(mode==='low'||mode==='high'){
    const totals=new Map(groups.map(g=>[g,reduce(g.items,op)]));
    assert(![...totals.values()].includes(null),'透视排序汇总超出精度');
    return [...groups].sort((a,b)=>(totals.get(a)-totals.get(b))*(mode==='low'?1:-1));
  }
  return [...groups].sort((a,b)=>{
    for(let i=0;i<a.tuple.length;i++){
      if(mode==='code'){
        const d=codeOrder(a.tuple[i],b.tuple[i]);
        if(d)return d;
        continue;
      }
      const delta=compare(a.tuple[i],b.tuple[i]);
      if(delta)return mode==='asc'?delta:-delta;
    }
    return 0;
  });
}
function project(p,records,op,checkMeans=false){
  const {groups,byColumn}=rowsFor(p.keys,p.axis,records);
  const items=byAxis([...byColumn.keys()],p);
  const headers=[...p.headers,...items,...(p.totalColumn?[p.totalColumn]:[])];
  assert(items.length&&headers.length<=100&&headers.length*(groups.length+2)<=5000000,'透视结果超过 100 列或 500 万格，请缩小类别或批次');
  assert(set(headers.map(s=>s.normalize('NFKC').trim().toLowerCase())).length===headers.length&&
    !items.some(x=>total(x)||/^[=+@-]/.test(x)),'透视列标签与已有标题重名或不适用于表头，请调整原表标签');
  const means=[];
  const val=data=>{
    if(checkMeans)means.push(data?.length?Number(data.reduce((s,r)=>s+BigInt(r.v),0n))/(100*data.length):null);
    if(!data?.length)return p.missing==='zero'?'0':'';
    const x=reduce(data,op);
    assert(x!==null,'透视合计超出可用金额精度');
    return amount(x);
  };
  let previous=[];
  const rows=ordered(groups,p.rowOrder,op).map(g=>{
    assert(!total(g.tuple[0]),'首个行字段不能与总计同名');
    const labels=g.tuple.map((x,i)=>!p.repeat&&i<p.keys.length-1&&eq(previous.slice(0,i+1),g.tuple.slice(0,i+1))?'':x);
    previous=g.tuple;
    return [...labels,...items.map(k=>val(g.cells.get(k))),...(p.totalColumn?[val(g.items)]:[])];
  });
  if(p.totalRow)rows.push([p.totalRow,...p.keys.slice(1).map(()=>''),...items.map(k=>val(byColumn.get(k))),...(p.totalColumn?[val(records)]:[])]);
  return {headers,rows,items,means};
}
export function pivotMatches(p,result,target){
  let cell=0;
  return eq(result.headers,target.headers)&&result.rows.length===target.rows.length&&
    result.rows.every((row,i)=>row.every((v,j)=>{
      const ref=target.rows[i][j];
      if(j<p.keys.length)return v===ref;
      if(target.native?.op==='mean'){
        const mean=result.means[cell++];
        if(mean!==null)return ref!==''&&Math.abs(mean-Number(ref))<1e-8;
      }
      return v===''?v===ref:same(v,ref,'sum');
    }));
}
export function replayPivot(base,p,sources){
  const fields=validPivot(base,p),aligned=align(base.tables,sources);
  const joined=joinRows(base,aligned,fields),measureCol=base.columns[1],op=measureCol.op;
  const records=joined.rows.map((row,i)=>{
    const v=op==='count'?100:metric(measureCol.expr,row);
    assert(v!==null,'主表第 '+joined.lines[i]+' 行无法计算透视值，请核对数量、金额或除数');
    return {row,v,line:joined.lines[i]};
  });
  const grid=project(p,records,op,op==='mean'),names=fieldNames(base,p);
  const calc=measureCol.expr?refs(measureCol.expr):[];
  const trace=set([...base.tables[base.main].unique,...p.keys,p.axis,
    ...base.joins.flatMap(j=>j.via?[j.left,j.via[0]]:[j.left]),...calc]);
  const taken=new Set(['主表原行',measureCol.name]);
  const headers=trace.map(k=>{
    const seed=fields[k].name+(base.joins.some(j=>j.amounts.includes(k))?'合计':'');
    let name=seed;
    for(let i=1;taken.has(name);i++)name=seed+'（来源'+i+'）';
    taken.add(name);
    return name;
  });
  const details=records.map(({row,v,line})=>[String(line),...trace.map(k=>calc.includes(k)?amount(money(row[k])):row[k]),amount(v)]);
  const n=p.keys.length;
  const native={dimensions:[...p.keys,p.axis].map(k=>headers[trace.indexOf(k)]),op,
    metric:measureCol.name,rows:records.map(({row,v})=>[...p.keys.map(k=>row[k]),row[p.axis],Number(amount(v))]),
    totalRow:!!p.totalRow,totalColumn:!!p.totalColumn};
  return {...grid,details,detailHeaders:['主表原行',...headers,measureCol.name],
    detailNumeric:[...trace.flatMap((k,i)=>calc.includes(k)?[i+1]:[]),trace.length+1],
    numericColumns:grid.headers.flatMap((_,i)=>i>=n?[i]:[]),audit:joined.audit,included:records.length,
    excluded:aligned[base.main].rows.length-records.length,names:aligned.map(t=>t.name),native,
    pivotInfo:{行字段:names.row,列字段:names.axis,汇总:opNames[op],指标:names.measure,列项目:grid.items}};
}

function* choose(sets,used=[]){
  if(used.length===sets.length){yield used;return;}
  for(const value of sets[used.length])if(!used.includes(value))yield* choose(sets,[...used,value]);
}
// A shared quantity appears in both gross receipts and cost. Evaluate both
// products separately to preserve row-level rounding, then deduct allowances.
export function sharedProduct(candidates,rows,positions,expected,spend){
  const solutions=[];
  if(candidates.length<3)return solutions;
  for(const {k:q} of candidates)for(const {k:a} of candidates)for(const {k:b} of candidates){
    if(q===a||q===b||a===b)continue;
    spend(10);
    for(const c of [null,...candidates.filter(x=>![q,a,b].includes(x.k))]){
      const expr=[[1,q,'mul',a],[-1,q,'mul',b],...(c?[[-1,c.k]]:[])];
      const match=positions.every((ids,i)=>{
        spend(ids.length*4);
        let sum=0;
        for(const j of ids){
          const n=metric(expr,rows[j]);
          if(n===null)return false;
          sum+=n;
          if(!Number.isSafeInteger(sum))return false;
        }
        return sum===expected[i];
      });
      if(match)solutions.push({op:'sum',expr});
    }
  }
  return solutions;
}
const identicalSet=(a,b)=>a.size===b.size&&[...a].every(x=>b.has(x));
function* sampleLayouts(target){
  const {rows,headers}=target,end=total(headers.at(-1))?headers.at(-1):null;
  const grand=total(rows.at(-1)?.[0])?rows.at(-1)[0]:null;
  const body=grand?rows.slice(0,-1):rows;
  if(body.length<2)return;
  for(let n=1;n<=3&&n<=headers.length-2-Number(!!end);n++){
    if(target.native&&n!==target.native.keys)continue;
    const items=headers.slice(n,headers.length-Number(!!end));
    if(items.some(v=>total(v)))continue;
    const keys=[],seen=new Set();
    let repeat=true;
    for(const row of body){
      const tuple=row.slice(0,n);
      if(tuple.at(-1)==='')break;
      for(let j=0;j<n-1;j++)if(!tuple[j]){
        repeat=false;
        tuple[j]=keys.at(-1)?.[j];
      }
      if(!tuple.every(label)||seen.has(key(tuple)))break;
      keys.push(tuple);seen.add(key(tuple));
    }
    if(keys.length===body.length)yield {n,items,body,headers:headers.slice(0,n),keys,repeat,grand,end};
  }
}
export function metricKey(m,computed){
  return key([m.op,m.expr?.map(([sign,a,op,b])=>{
    const pair=op==='mul'?[a,b]:!op&&computed.get(a);
    return pair?[sign,Math.min(...pair),'mul',Math.max(...pair)]:[sign,a,op,b];
  }).sort((a,b)=>a[1]-b[1]||b[0]-a[0])]);
}
function pivotPlans(layout,ctx,target,computed){
  const {usable,rows,fields,spend,finalize}=ctx;
  const {n,items,headers,body,keys,repeat,grand,end}=layout;
  if(rows.length<keys.length||rows.length<items.length)return [];
  const allowed=new Set(items);
  const axisCandidates=usable.filter(f=>allowed.has(rows[0][f.k])&&identicalSet(new Set(rows.map(r=>r[f.k])),allowed));
  if(!axisCandidates.length)return [];
  const levels=headers.map((_,i)=>{
    const set=new Set(keys.map(row=>row[i]));
    return usable.filter(f=>set.has(rows[0][f.k])&&identicalSet(new Set(rows.map(r=>r[f.k])),set)).map(f=>f.k);
  });
  if(levels.some(x=>!x.length))return [];
  const out=[];
  for(const [...axes] of choose([...levels,axisCandidates.map(c=>c.k)])){
    const axis=axes.pop();
    spend(rows.length*4);
    const grouped=rowsFor(axes,axis,rows.map((row,i)=>({row,i})));
    const sample=new Map(grouped.groups.map(g=>[key(g.tuple),g]));
    if(sample.size!==keys.length||!keys.every(t=>sample.has(key(t))))continue;
    const positions=[],expected=[],missing=new Set();
    let valid=true;
    for(const [i,tuple] of keys.entries()){
      const cells=sample.get(key(tuple)).cells;
      for(const [j,item] of items.entries()){
        const value=body[i][n+j],records=cells.get(item);
        if(!records){
          if(value==='')missing.add('blank');
          else if(money(value)===0)missing.add('zero');
          else valid=false;
        }else{
          const raw=Number(value);
          const cents=target.native?.op==='mean'&&value!==''&&Number.isFinite(raw)?
            Math.sign(raw)*Math.floor(Math.abs(raw)*100+0.5+1e-9):money(value);
          if(cents===null)valid=false;
          positions.push(records.map(r=>r.i));expected.push(cents);
        }
      }
    }
    if(!valid||missing.size>1||positions.length<2)continue;
    const numeric=usable.filter(c=>!axes.includes(c.k)&&c.k!==axis&&measure(c.name)&&!c.key&&
      money(rows[0][c.k])!==null&&rows.every(r=>!/^0\d/.test(r[c.k])&&money(r[c.k])!==null));
    const metrics=expressions(numeric,rows,positions,spend)('透视值',expected,true);
    if(positions.every((v,i)=>expected[i]===100*v.length))metrics.push({op:'count'});
    // A pre-filled profit column may agree by chance. Only merge expressions
    // that are provably the same given a parsed macro assignment.
    if(!target.native||target.native.op==='sum')metrics.push(...sharedProduct(numeric,rows,positions,expected,spend));
    const tried=new Set();
    const source=[...grouped.byColumn.keys()];
    const axisOrder=target.native&&eq(items,[...source].sort(codeOrder))?'code':eq(items,source)?'source':eq(items,[...source].sort(compare))?'asc':
      eq(items,[...source].sort((a,b)=>compare(b,a)))?'desc':'given';
    const p={keys:axes,headers,axis,axisOrder,labels:axisOrder==='given'?items:[],rowOrder:'source',
      totalColumn:end,totalRow:grand,missing:[...missing][0]??'blank',repeat};
    for(const m of metrics){
      if(target.native&&m.op!==target.native.op)continue;
      const id=metricKey(m,computed);
      if(tried.has(id))continue;
      tried.add(id);
      const name=m.op==='count'?'笔数':m.expr.length===1&&m.expr[0].length===2?fields[m.expr[0][1]].name:'逐笔计算值';
      const columns=[{name:headers[0],op:'key',field:axes[0]},{...m,name:name===headers[0]?'透视值':name}];
      const base=finalize(axes[0],columns,null,[...axes.slice(1),axis]);
      if(!base)continue;
      spend(rows.length);
      const records=rows.map(row=>({row,v:m.op==='count'?100:metric(m.expr,row)}));
      if(records.some(r=>r.v===null))continue;
      for(const rowOrder of [...(target.native?['code']:[]),'source','asc','desc','high','low']){
        const pivot={...p,rowOrder};
        spend(rows.length+target.rows.length*target.headers.length);
        const view=project(pivot,records,m.op,target.native?.op==='mean');
        if(!pivotMatches(pivot,view,target))continue;
        out.push({base,pivot});
        if(rowOrder==='source'||rowOrder==='code')break;
      }
    }
  }
  return out;
}
export function discoverPivots(sources,target,computed=new Map()){
  const layouts=[...sampleLayouts(target)];
  if(!layouts.length)return [];
  // There must be a source column containing the target column labels.
  const possible=layouts.filter(({items})=>sources.some(t=>t.headers.some((_,i)=>{
    const s=new Set(t.rows.map(row=>row[i]));
    return items.every(x=>s.has(x));
  })));
  if(!possible.length)return [];
  return discover(sources,target,{pivotSearch:ctx=>possible.flatMap(layout=>pivotPlans(layout,ctx,target,computed))});
}
