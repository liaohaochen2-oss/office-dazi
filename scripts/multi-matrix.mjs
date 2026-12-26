// A matrix is a set of intersections shared by all measures. Learn each
// expression independently with the SAME row selection and join tree.
// Include margins in the evidence, since they can distinguish mean from sum.
import assert from 'node:assert/strict';
import {align,amount,checkMulti,joinRows,measure,metric,money,refs,rounded} from './multi-model.mjs';
import {discover,expressions} from './multi-infer.mjs';
import {metricKey,opNames,sharedProduct} from './multi-pivot.mjs';

const key=JSON.stringify,unique=a=>[...new Set(a)],eq=(a,b)=>key(a)===key(b);
const total=s=>typeof s==='string'&&/^(合计|总计|Grand Total)$/i.test(s);
const label=s=>typeof s==='string'&&s.length>0&&s.length<=500&&s.trim()===s&&!/[\x00-\x1f]/.test(s);
const separators=['|','｜',' / ','/',' · ','_',' - ','-'];
const list=(a,n)=>Array.isArray(a)&&a.length>=1&&a.length<=n;
const modes=['source','grouped','asc','desc','code'];
const layouts=['last','first','unlabelled'];
const validLabel=(v,sep)=>label(v)&&!v.includes(sep)&&!total(v)&&!/^[=+@-]/.test(v.normalize('NFKC'));
const fieldSet=(p)=>[...p.keys,...p.axes];
const shape='axes axisOrder headers keys labels layout missing repeat rowOrder separator totalColumn totalRow';

export function checkMatrix(base,p){
  const f=checkMulti(base),metrics=base.columns.slice(1);
  assert(p&&Object.keys(p).sort().join(' ')===shape&&list(p.keys,3)&&list(p.axes,3),'多指标透视规则结构异常');
  const ks=fieldSet(p);
  assert(ks.every(k=>Number.isInteger(k)&&f[k]&&!base.joins.some(j=>j.right===k||j.via?.[1]===k||
    j.mode==='sum'&&f[j.right].table===f[k].table))&&unique(ks).length===ks.length,'透视字段无效、重复或来自分笔金额');
  assert(list(p.headers,3)&&p.headers.length===p.keys.length&&p.headers.every(label)&&unique(p.headers).length===p.keys.length&&
    base.group===p.keys[0]&&!base.sort&&base.columns[0].op==='key'&&base.columns[0].name===p.headers[0],'透视行字段定义无效');
  assert(list(metrics,6)&&metrics.every(c=>Object.hasOwn(opNames,c.op)&&validLabel(c.name,p.separator))&&
    layouts.includes(p.layout)&&(p.layout!=='unlabelled'||metrics.length===1)&&separators.includes(p.separator),'透视指标或列布局无效');
  assert(modes.includes(p.rowOrder)&&[...modes,'given'].includes(p.axisOrder)&&Array.isArray(p.labels)&&
    p.labels.length<=100&&(p.axisOrder==='given'?p.labels.length>=2:!p.labels.length)&&unique(p.labels.map(key)).length===p.labels.length&&
    p.labels.every(r=>list(r,3)&&r.length===p.axes.length&&r.every(v=>validLabel(v,p.separator))),'透视项目顺序无效');
  assert([p.totalColumn,p.totalRow].every(v=>v===null||total(v))&&typeof p.repeat==='boolean'&&
    list(p.missing,6)&&p.missing.length===metrics.length&&p.missing.every(m=>['blank','zero'].includes(m)),'透视总计或缺失值口径无效');
  return f;
}

function entries(items,metrics,p){
  const result=[];
  const part=(tuple,i)=>{
    const col=tuple.length?tuple:[p.totalColumn],name=metrics[i];
    const parts=p.layout==='first'?[name,...col]:p.layout==='last'?[...col,name]:col;
    result.push({tuple,i,heading:parts.join(p.separator)});
  };
  const all=p.totalColumn?[...items,[]]:items;
  if(p.layout==='first')metrics.forEach((_,i)=>all.forEach(t=>part(t,i)));
  else all.forEach(t=>metrics.forEach((_,i)=>part(t,i)));
  return result;
}
function* choices(parts,i=0,used=[]){
  if(i===parts.length){yield used;return;}
  for(const v of parts[i])if(!used.includes(v))yield* choices(parts,i+1,[...used,v]);
}
function* possibilities(target){
  const {headers,rows,native}=target;
  const totalRow=total(rows.at(-1)?.[0])?rows.at(-1)[0]:null;
  const body=totalRow?rows.slice(0,-1):rows;
  if(body.length<2)return;
  for(const separator of separators){
    const n=headers.findIndex(h=>h.includes(separator));
    if(n<1||n>3||native&&native.keys!==n)continue;
    if(totalRow&&rows.at(-1).slice(1,n).some(Boolean))continue;
    const headings=headers.slice(n),parts=headings.map(h=>h.split(separator));
    if(parts.some(r=>r.length>4||!r.every(label)))continue;
    const keys=[],seen=new Set();
    let repeat=true;
    for(const row of body){
      const tuple=row.slice(0,n);
      for(let i=0;i<n-1;i++)if(!tuple[i]){
        repeat=false;
        tuple[i]=keys.at(-1)?.[i];
      }
      if(!tuple.every(label)||total(tuple[0])||seen.has(key(tuple)))break;
      keys.push(tuple);seen.add(key(tuple));
    }
    if(keys.length!==body.length)continue;
    if(!repeat&&keys.some((t,i)=>t.some((v,j)=>j<n-1&&i&&body[i][j]&&eq(t.slice(0,j+1),keys[i-1].slice(0,j+1)))))continue;
    for(const layout of native?['last']:layouts){
      const metrics=[],items=new Map();
      let totalColumn=null,ok=true;
      for(const r of parts){
        const tuple=r.slice(),name=layout==='first'?tuple.shift():layout==='last'?tuple.pop():'透视值';
        if(!validLabel(name,separator)||!list(tuple,3)){ok=false;break;}
        if(!metrics.includes(name))metrics.push(name);
        if(tuple.length===1&&total(tuple[0]))totalColumn=tuple[0];
        else items.set(key(tuple),tuple);
      }
      if(!ok||!list(metrics,6)||items.size<2||metrics.some(x=>x===headers[0]))continue;
      const labels=[...items.values()],width=labels[0].length;
      if(width+metrics.length<3&&layout!=='last'||native&&(width!==native.axes||!eq(metrics,native.metrics.map(m=>m.name))))continue;
      if(!labels.every(t=>t.length===width&&t.every(v=>validLabel(v,separator))))continue;
      const p={headers:headers.slice(0,n),layout,separator,repeat,totalColumn,totalRow};
      const coords=entries(labels,metrics,p);
      if(!eq(coords.map(c=>c.heading),headings))continue;
      yield {p,keys,labels,metrics,coords};
    }
  }
}

function sortTuples(items,mode,labels=[]){
  if(mode==='source')return items;
  if(mode==='given'){
    const prior=new Set(labels.map(key)),seen=new Set(items.map(key));
    return [...labels.filter(t=>seen.has(key(t))),...items.filter(t=>!prior.has(key(t)))];
  }
  const order=new Map();
  if(mode==='grouped')for(const t of items)for(let i=1;i<=t.length;i++){
    const id=key(t.slice(0,i));
    if(!order.has(id))order.set(id,order.size);
  }
  return [...items].sort((a,b)=>{
    for(let i=0;i<a.length;i++){
      if(a[i]===b[i])continue;
      if(mode==='grouped')return order.get(key(a.slice(0,i+1)))-order.get(key(b.slice(0,i+1)));
      if(mode==='code')return a[i]<b[i]?-1:1;
      const v=a[i].localeCompare(b[i],'zh-Hans-CN',{numeric:true});
      if(v)return mode==='desc'?-v:v;
    }
    return 0;
  });
}
function order(items,sample,native){
  return (native?['code',...modes]:modes).find(mode=>eq(sortTuples(items,mode),sample));
}
function buckets(rows,keys,axes){
  const groups=new Map(),columns=new Map(),cells=new Map(),all=[];
  for(const [i,r] of rows.entries()){
    const tuple=keys.map(k=>r[k]),col=axes.map(k=>r[k]);
    assert(tuple.every(label)&&col.every(label),'透视行列标签有空值或无效文字，请核对来源');
    const a=key(tuple),b=key(col);
    if(!groups.has(a))groups.set(a,{tuple,ids:[]});
    if(!columns.has(b))columns.set(b,{tuple:col,ids:[]});
    if(!cells.has(a))cells.set(a,new Map());
    const m=cells.get(a);
    if(!m.has(b))m.set(b,[]);
    m.get(b).push(i);groups.get(a).ids.push(i);columns.get(b).ids.push(i);all.push(i);
  }
  const at=(a,b)=>a.length?b.length?cells.get(key(a))?.get(key(b)):groups.get(key(a))?.ids:b.length?columns.get(key(b))?.ids:all;
  return {at,groups:[...groups.values()].map(x=>x.tuple),columns:[...columns.values()].map(x=>x.tuple)};
}
function aggregate(ids,values,op){
  if(op==='count')return {cents:ids.length*100};
  let sum=0n;
  for(const i of ids)sum+=BigInt(values[i]);
  const cents=rounded(sum,BigInt(op==='mean'?ids.length:1));
  assert(cents!==null,'透视计算超出金额精度');
  return {cents,raw:op==='mean'?Number(sum)/(100*ids.length):undefined};
}
function toCents(v,nativeMean){
  if(nativeMean){
    const n=Number(v);
    return v!==''&&Number.isFinite(n)?Math.sign(n)*Math.floor(Math.abs(n)*100+.500000001):null;
  }
  return /^0\d/.test(v)?null:money(v);
}
function evidence(sample,target,b){
  const tests=sample.metrics.map(()=>({positions:[],expected:[],raw:[],missing:new Set()}));
  const coords=sample.coords;
  const tuples=sample.p.totalRow?[...sample.keys,[]]:sample.keys;
  for(const [i,t] of tuples.entries())for(const [j,c] of coords.entries()){
    const ids=b.at(t,c.tuple),test=tests[c.i],v=target.rows[i][sample.p.headers.length+j];
    if(!ids){
      if(v==='')test.missing.add('blank');
      else if(money(v)===0)test.missing.add('zero');
      else return;
      if(test.missing.size>1)return;
    }else{
      const cents=toCents(v,target.native?.metrics[c.i].op==='mean');
      if(cents===null)return;
      test.positions.push(ids);test.expected.push(cents);test.raw.push(v);
    }
  }
  return tests;
}
function inferred(sample,target,ctx,computed){
  const {rows,fields,usable,spend,finalize}=ctx,n=sample.p.headers.length,out=[];
  if(rows.length<Math.max(sample.keys.length,sample.labels.length))return out;
  const columns=(items,known)=>items[0].map((_,i)=>{
    const vals=new Set(items.map(t=>t[i]));
    let candidates=usable.filter(c=>{
      if(!vals.has(rows[0][c.k])||vals.size>c.set.size)return false;
      spend(rows.length);
      const got=new Set(rows.map(r=>r[c.k]));
      return got.size===vals.size&&[...got].every(v=>vals.has(v));
    });
    const exact=candidates.filter(c=>c.name===known?.[i]);
    if(exact.length)candidates=exact;
    return candidates.map(c=>c.k);
  });
  const sets=[...columns(sample.keys,target.native?.fieldNames),...columns(sample.labels,target.native?.axisNames)];
  if(sets.some(x=>!x.length))return out;
  for(const indexes of choices(sets)){
    spend(rows.length*indexes.length+sample.keys.length*sample.coords.length);
    const keys=indexes.slice(0,n),axes=indexes.slice(n),b=buckets(rows,keys,axes);
    if(b.groups.length!==sample.keys.length||b.columns.length!==sample.labels.length)continue;
    const labels=new Set(b.columns.map(key));
    if(!sample.labels.every(t=>labels.has(key(t))))continue;
    const rowOrder=order(b.groups,sample.keys,target.native);
    if(!rowOrder)continue;
    const axisOrder=order(b.columns,sample.labels,target.native)??'given';
    const tests=evidence(sample,target,b);
    if(!tests)continue;
    const numeric=usable.filter(c=>!indexes.includes(c.k)&&measure(c.name)&&!c.key&&money(rows[0][c.k])!==null&&
      rows.every(r=>!/^0\d/.test(r[c.k])&&money(r[c.k])!==null));
    // The position vector is identical for every measure even in sparse data.
    const positions=tests[0].positions;
    const find=expressions(numeric,rows,positions,spend);
    const options=[];
    for(const [i,name] of sample.metrics.entries()){
      const {expected,raw}=tests[i],nativeOp=target.native?.metrics[i].op;
      const found=nativeOp==='count'?[]:find(name,expected,true);
      if(positions.every((ids,j)=>ids.length*100===expected[j]))found.push({op:'count'});
      if(!nativeOp||nativeOp==='sum')found.push(...sharedProduct(numeric,rows,positions,expected,spend));
      const choices=new Map();
      for(const c of found){
        if(nativeOp&&nativeOp!==c.op)continue;
        if(nativeOp==='mean'){
          const values=rows.map(r=>metric(c.expr,r));
          if(values.includes(null)||positions.some((ids,j)=>Math.abs(aggregate(ids,values,'mean').raw-Number(raw[j]))>=1e-8))continue;
        }
        const id=metricKey(c,computed);
        if(!choices.has(id))choices.set(id,{...c,name});
      }
      if(!choices.size)break;
      options.push([...choices.values()]);
    }
    if(options.length!==sample.metrics.length)continue;
    const pivot={...sample.p,keys,axes,rowOrder,axisOrder,labels:axisOrder==='given'?sample.labels:[],
      missing:tests.map(t=>[...t.missing][0]??'blank')};
    for(const cols of choices(options)){
      spend(10000);
      const base=finalize(keys[0],[{name:pivot.headers[0],op:'key',field:keys[0]},...cols],null,indexes.slice(1));
      if(base)out.push({base,pivot});
      assert(out.length<=256,'可行指标组合过多，请增加有区分度的样例行');
    }
  }
  return out;
}
export function discoverMatrices(sources,target,computed){
  if(target.native&&!target.native.metrics)return [];
  const samples=[...possibilities(target)];
  if(!samples.length)return [];
  return discover(sources,target,{pivotSearch:ctx=>samples.flatMap(s=>inferred(s,target,ctx,computed))});
}
export function matrixMatches(p,result,target){
  const n=p.keys.length;
  return eq(result.headers,target.headers)&&target.rows.length===result.rows.length&&
    result.rows.every((r,i)=>r.every((v,j)=>{
      const ref=target.rows[i][j];
      if(j<n||v===''||ref==='')return v===ref;
      const avg=result.means?.[i]?.[j-n];
      return target.native&&avg!=null?Math.abs(Number(ref)-avg)<1e-8:money(v)===toCents(ref,false);
    }));
}

export function replayMatrix(base,p,sources){
  const fields=checkMatrix(base,p),aligned=align(base.tables,sources);
  const joined=joinRows(base,aligned,fields),measures=base.columns.slice(1);
  const b=buckets(joined.rows,p.keys,p.axes);
  const items=sortTuples(b.columns,p.axisOrder,p.labels);
  const groups=sortTuples(b.groups,p.rowOrder);
  const n=p.keys.length,width=n+(items.length+Number(!!p.totalColumn))*measures.length;
  assert(width<=100&&width*(groups.length+2)<=5000000,'多指标透视超过 100 列或 500 万格，请缩小类别或分批');
  assert(groups.every(t=>!total(t[0]))&&items.every(t=>t.every(v=>validLabel(v,p.separator))),
    '透视标签含分隔符、合计文字或不适用的开头，无法无歧义地展开');
  const coords=entries(items,measures.map(c=>c.name),p);
  const headers=[...p.headers,...coords.map(c=>c.heading)];
  assert(headers.every(label)&&unique(headers.map(s=>s.normalize('NFKC').toLowerCase())).length===width,'透视列标题重复或过长');
  const series=measures.map(c=>joined.rows.map((r,i)=>{
    const v=c.op==='count'?100:metric(c.expr,r);
    assert(v!==null,'主表第 '+joined.lines[i]+' 行「'+c.name+'」无法计算，请核对数值和精度');
    return v;
  }));
  const rows=[],means=[];
  if(p.totalRow)groups.push([]);
  let prev=[];
  for(const tuple of groups){
    const r=tuple.length?tuple.map((v,j)=>!p.repeat&&j<n-1&&eq(tuple.slice(0,j+1),prev.slice(0,j+1))?'':v):
      [p.totalRow,...Array(n-1).fill('')];
    const raw=[];
    for(const c of coords){
      const ids=b.at(tuple,c.tuple);
      if(!ids){r.push(p.missing[c.i]==='blank'?'':'0');raw.push(null);continue;}
      const value=aggregate(ids,series[c.i],measures[c.i].op);
      r.push(amount(value.cents));raw.push(value.raw);
    }
    prev=tuple;rows.push(r);means.push(raw);
  }
  const dims=fieldSet(p),calc=unique(measures.flatMap(c=>c.expr?refs(c.expr):[]));
  const trace=unique([...base.tables[base.main].unique,...dims,...base.joins.flatMap(j=>[j.left,...(j.via?[j.via[0]]:[])]),...calc]);
  const taken=new Set(['主表原行',...measures.map(c=>c.name)].map(s=>s.toLowerCase()));
  const labels=trace.map(k=>{
    const seed=fields[k].name+(base.joins.some(j=>j.amounts.includes(k))?'合计':'');
    let s=seed;
    for(let i=1;taken.has(s.toLowerCase());i++)s=seed+'（来源'+i+'）';
    taken.add(s.toLowerCase());
    return s;
  });
  const measuresAt=i=>series.map(v=>amount(v[i]));
  const detailHeaders=['主表原行',...labels,...measures.map(m=>m.name)];
  const details=joined.rows.map((r,i)=>[String(joined.lines[i]),...trace.map(k=>calc.includes(k)?amount(money(r[k])):r[k]),...measuresAt(i)]);
  const metrics=measures.map(({name,op})=>({name,op}));
  const native={dimensions:dims.map(k=>labels[trace.indexOf(k)]),axes:p.axes.length,metrics,
    rows:joined.rows.map((r,i)=>[...dims.map(k=>r[k]),...measuresAt(i).map(Number)]),
    totalRow:!!p.totalRow,totalColumn:!!p.totalColumn};
  const pivotInfo={行字段:p.keys.map(k=>fields[k].name),列字段:p.axes.map(k=>fields[k].name),
    指标:metrics.map(c=>({名称:c.name,汇总:opNames[c.op]})),汇总:metrics.length>1?'多指标':opNames[metrics[0].op],
    列项目:items,列布局:coords.map(c=>({项目:c.tuple,指标:metrics[c.i].name,总计:!c.tuple.length}))};
  return {headers,rows,means,native,details,detailHeaders,pivotInfo,
    numericColumns:coords.map((_,i)=>n+i),detailNumeric:[...trace.flatMap((k,i)=>calc.includes(k)?[1+i]:[]),...metrics.map((_,i)=>trace.length+1+i)],
    audit:joined.audit,included:joined.rows.length,excluded:aligned[base.main].rows.length-joined.rows.length,names:aligned.map(s=>s.name)};
}
