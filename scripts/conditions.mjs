import assert from 'node:assert/strict';
import {str,decimal,dateISO} from './core.mjs';
import {isId} from './replay.mjs';
import {learn} from './learn.mjs';

// Infer AND, never OR. A category cannot be declared excluded solely because
// another field would have excluded all of its examples anyway. Every exclusion
// needs a witness for which the other conditions all pass.
export function conjunction(raw,target,j,k,hints){
  const rows=new Map(),included=new Set(target.slice(1).map(r=>str(r[k])));
  for(const r of raw.slice(1)){
    const id=str(r[j]);
    assert(!rows.has(id)||JSON.stringify(rows.get(id))===JSON.stringify(r),'同一批次内的明细键重复，请提供唯一键');
    rows.set(id,r);
  }
  const keep=[],drop=[];
  for(const [id,r] of rows)(included.has(id)?keep:drop).push(r);
  assert(drop.length>=2,'联合筛选需要不同字段各自排除记录的样例');
  const fields=hints.filter?.split(/[,，]/u).map(str);
  if(fields)assert([2,3].includes(fields.length)&&new Set(fields).size===fields.length,'请指定两个或三个不同的分类字段');
  const options=[];
  for(const [i,field] of raw[0].entries()){
    if(i===j||isId(field)||fields&&!fields.includes(field))continue;
    const values=new Set(keep.map(r=>str(r[i])));
    const missing=new Set(drop.map(r=>str(r[i])).filter(v=>!values.has(v)));
    const all=[...values,...missing];
    if(!missing.size||all.length>32||all.length>=rows.size||all.some(v=>!v||v.length>60))continue;
    if(!fields&&(all.length>Math.max(2,Math.ceil(rows.size/2))||all.some(v=>decimal(v)!==null||dateISO(v))))continue;
    options.push({i,field,values,missing});
  }
  assert(options.length<=24,'候选分类列过多，请用 --filter 指定联合字段');
  const matches=[];
  function choose(selected,start,n){
    if(matches.length>=5)return;
    if(selected.length<n){
      for(let i=start;i<=options.length-(n-selected.length);i++)choose([...selected,options[i]],i+1,n);
      return;
    }
    const seen=selected.map(()=>new Set());
    for(const row of drop){
      const fails=selected.map((o,i)=>o.missing.has(str(row[o.i]))?i:-1).filter(i=>i>=0);
      if(!fails.length)return;
      if(fails.length===1)seen[fails[0]].add(str(row[selected[fails[0]].i]));
    }
    if(selected.every((o,i)=>o.missing.size===seen[i].size))matches.push(selected);
  }
  for(const n of fields?[fields.length]:[2,3])choose([],0,n);
  assert(matches.length,'联合筛选缺少能单独证明每个排除类别的记录，或还存在手工改值');
  assert(matches.length===1,'联合筛选存在多种解释，请用 --filter 指明字段，例如 '+matches.map(a=>a.map(o=>o.field).join(',')).join(' 或 '));
  const sheet=data=>[{source:'样例',data,start:1}];
  const {c}=learn(sheet([raw[0],...keep]),sheet(target),{...hints,filter:undefined});
  if(rows.size!==raw.length-1)c.duplicates='exact';
  c.learned.filter={kind:'all',conditions:matches[0].map(o=>({field:o.field,keep:[...o.values],drop:[...o.missing]}))};
  return c;
}
