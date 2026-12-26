// Bounded synthesis of a join tree, categorical filter and row / group expressions.
// Only the final result is an example. Search never consumes intermediate tables.
import assert from 'node:assert/strict';
import {idField,measure,fieldList,money,joinRows,product,rounded,refs,bucket} from './multi-model.mjs';
import {joinTrees} from './multi-links.mjs';
import {dateField,sorted} from './replay.mjs';

function* combinations(groups,index=0,chosen=[]){
  if(index===groups.length){yield chosen;return;}
  for(const item of groups[index])yield* combinations(groups,index+1,[...chosen,item]);
}
const unique=a=>new Set(a).size===a.length;
const keyName=s=>idField(s)||/号$|键$|编码|编号|条码|订单$|流水号|单据号|代码|货号|^[a-z]+[_ ]?id$/i.test(s);
const sensitive=s=>/姓名|名称|客户|地址|证件|员工|手机号|邮箱|电话|联系人|经理|负责人|经办|人名|姓名|备注|^name$|email/i.test(s);
const category=s=>/状态|标记|是否|有效|类型|类别|分类|渠道|status|state|type|flag|active/i.test(s);
const noMath=s=>!measure(s)||keyName(s)||/^(序号|行号|行数|排名|index|row|no)$/i.test(s);
const simplify=x=>x===null?'':JSON.stringify(x);
function profile(sources,fields){
  return fields.map((field,k)=>{
    const {name,table,index}=field,col=sources[table].rows.map(r=>r[index]);
    const set=new Set(col);
    return {...field,k,set,unique:!set.has('')&&set.size===col.length,
      numeric:!noMath(name)&&col.every(v=>money(v)!==null),key:keyName(name),
      category:category(name),sensitive:sensitive(name),text:col.some(v=>v&&money(v)===null)};
  });
}
function* filters(cols){
  yield null;
  for(const c of cols){
    if(c.key||sensitive(c.name)||dateField(c.name)||!(c.category||c.text)||c.unique||c.set.has('')||
      c.set.size<2||c.set.size>6||[...c.set].some(s=>s.length>40||/[\x00-\x1f]/.test(s)))continue;
    const values=[...c.set].sort();
    for(let mask=1;mask<(1<<values.length)-1;mask++){
      const keep=[],drop=[];
      for(const [j,x] of values.entries())(mask&(1<<j)?keep:drop).push(x);
      yield {field:c.k,keep,drop};
    }
  }
}
function* alignments(rows,usable,target,spend){
  const n=target.rows.length;
  if(n===rows.length){
    // An unchanged order is itself a hypothesis; sorted detail needs an anchor.
    const direct=rows.map((_,i)=>i);
    const signatures=new Set([direct.join(',')]);
    yield {positions:direct.map(i=>[i]),group:null};
    for(const c of usable){
      spend(rows.length);
      const pos=new Map(rows.map((r,i)=>[r[c.k],i]));
      if(pos.size!==n||pos.has(''))continue;
      for(let j=0;j<target.headers.length;j++){
        if(!pos.has(target.rows[0][j]))continue;
        spend(n);
        const order=target.rows.map(r=>pos.get(r[j]));
        if(order.includes(undefined)||!unique(order)||signatures.has(order.join(',')))continue;
        signatures.add(order.join(','));
        yield {positions:order.map(i=>[i]),group:null};
      }
    }
    return;
  }
  if(n>rows.length)return;
  for(const c of usable){
    spend(rows.length);
    const values=bucket(rows,c.k);
    if(values.size!==n||values.has(''))continue;
    for(let j=0;j<target.headers.length;j++){
      if(!values.has(target.rows[0][j]))continue;
      spend(n+rows.length);
      const lookup=new Map(target.rows.map((r,i)=>[r[j],i]));
      if(lookup.size!==n||![...values.keys()].every(k=>lookup.has(k)))continue;
      const positions=target.rows.map(()=>[]);
      rows.forEach((r,i)=>positions[lookup.get(r[c.k])].push(i));
      yield {positions,group:c.k,keyIndex:j};
    }
  }
}
const equalVec=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
const vectorKey=v=>v.join(',');
function projection(v,positions){
  const out=[];
  for(const ids of positions){
    let n=0;
    for(const i of ids){
      if(v[i]===null)return null;
      n+=v[i];
      if(!Number.isSafeInteger(n))return null;
    }
    out.push(n);
  }
  return out;
}
// Signed sums of independent terms. Find the last term by its entire group
// vector, avoiding a scan of every four-operand tree for every example row.
export function expressions(numeric,rows,positions,spend){
  const atoms=[],terms=[],index=new Map(),n=positions.length;
  function add(keys,v,op){
    const sums=projection(v,positions);
    if(!sums)return;
    const term={keys,sums,body:op?[keys[0],op,keys[1]]:keys};
    terms.push(term);
    const key=vectorKey(sums);
    if(!index.has(key))index.set(key,[]);
    index.get(key).push(term);
  }
  for(const c of numeric){
    spend(rows.length);
    const v=rows.map(r=>money(r[c.k]));
    if(v.includes(null))continue;
    atoms.push({k:c.k,v});
    add([c.k],v);
  }
  for(const a of atoms)for(const b of atoms)if(a!==b){
    for(const op of a.k<b.k?['mul','div']:['div']){
      spend(rows.length*3);
      if(op==='div'&&equalVec(a.v,b.v))continue;
      add([a.k,b.k],a.v.map((x,i)=>product(x,b.v[i],op)),op);
    }
  }
  return function find(name,expected,grouped){
    const results=new Map(),op=grouped?'sum':'value';
    function offer(parts,kind=op){
      spend(1);
      const keys=parts.flatMap(([,t])=>t.keys);
      if(!unique(keys)||keys.length>4)return;
      // Adding and subtracting the same sample signal only disguises an
      // existing candidate. Do not turn neutral identities into questions.
      if(parts.length>2&&parts.some(([s,a])=>parts.some(([t,b])=>s!==t&&equalVec(a.sums,b.sums))))return;
      const expr=parts.sort(([a,x],[b,y])=>b-a||x.body[0]-y.body[0]).map(([sign,t])=>[sign,...t.body]);
      if(expr[0][0]!==1)return;
      results.set(kind+simplify(expr),{name,op:kind,expr});
      assert(results.size<=128,'等价计算过多，请增加数值不同的样例行再试');
    }
    for(const t of index.get(vectorKey(expected))??[])offer([[1,t]]);
    if(grouped)for(const t of terms){
      spend(n);
      if(t.sums.every((v,i)=>rounded(BigInt(v),BigInt(positions[i].length))===expected[i]))offer([[1,t]],'mean');
    }
    // A precomputed amount and a calculation over other columns can both fit.
    // Preserve both, even when one is syntactically simpler.
    for(const a of terms)for(const sign of [1,-1]){
      spend(n);
      const missing=expected.map((v,i)=>sign*(v-a.sums[i]));
      for(const b of index.get(vectorKey(missing))??[])offer([[1,a],[sign,b]]);
    }
    // Three terms cover e.g. receipts less refunds and quantity times unit cost.
    const singles=terms.filter(t=>t.keys.length===1);
    for(const a of singles)for(const b of singles){
      if(a.body[0]>=b.body[0])continue;
      for(const x of [1,-1])for(const y of [1,-1])for(const z of [1,-1]){
        if(x===-1&&y===-1&&z===-1)continue;
        spend(n);
        const missing=expected.map((v,i)=>z*(v-x*a.sums[i]-y*b.sums[i]));
        for(const c of index.get(vectorKey(missing))??[])offer([[x,a],[y,b],[z,c]]);
      }
    }
    return [...results.values()];
  };
}
function choices(rows,target,usable,{positions,group,keyIndex},spend){
  const options=[],grouped=group!==null;
  let calc;
  for(const [j,name] of target.headers.entries()){
    if(j===keyIndex){options.push([{name,op:'key',field:group}]);continue;}
    const values=target.rows.map(r=>r[j]),expected=values.map(money);
    const candidates=[];
    if(!grouped)for(const c of usable){
      spend(positions.length);
      if(positions.every(([i],k)=>rows[i][c.k]===values[k]))candidates.push({name,op:'copy',field:c.k});
    }
    if(!noMath(name)&&!expected.includes(null)&&!values.some(s=>/^0\d/.test(s))){
      if(grouped&&equalVec(positions.map(g=>g.length*100),expected))candidates.push({name,op:'count'});
      calc??=expressions(usable.filter(c=>!noMath(c.name)&&c.k!==group&&
        !rows.some(r=>/^0\d/.test(r[c.k]))&&money(rows[0][c.k])!==null),rows,positions,spend);
      for(const c of calc(name,expected,grouped)){
        const keys=refs(c.expr);
        if(keys.length===1&&candidates.some(x=>x.op==='copy'&&keys[0]===x.field))continue;
        candidates.push(c);
      }
    }
    if(!candidates.length)return null;
    options.push(candidates);
  }
  return options;
}
function orderOptions(target,positions,columns,fields,spend){
  const original=positions.map((p,i)=>i).sort((a,b)=>positions[a][0]-positions[b][0]).map(i=>target.rows[i]);
  const matches=rows=>rows.every((r,i)=>r===target.rows[i]);
  if(matches(original))return [null];
  const result=[];
  for(const [column,c] of columns.entries()){
    const as=c.field===undefined||!noMath(fields[c.field].name)&&!noMath(c.name)&&
      original.every(r=>money(r[column])!==null&&!/^0\d/.test(r[column]))?'number':'text';
    for(const direction of ['asc','desc']){
      spend(original.length*4);
      const sort={column,direction,as};
      if(matches(sorted(original,sort)))result.push(sort);
    }
  }
  return result;
}
function finalize(tables,main,filter,joins,group,columns,sort,fields,extraFields){
  const used=new Set([...extraFields,...columns.flatMap(c=>c.expr?refs(c.expr):c.field===undefined?[]:[c.field])]);
  // A lookup may supply only the next key. Each leaf must still contribute
  // an output value, a grouping field or a pivot dimension.
  const participating=new Set([...used,...joins.map(j=>j.left)].map(k=>fields[k].table));
  if(!joins.every(j=>participating.has(fields[j.right].table)))return;
  const relevant=joins.map(j=>({...j,amounts:j.amounts.filter(k=>used.has(k))}));
  const saved=tables.map((t,i)=>{
    // Only defend identifiers evidenced as unique, never lookup attributes
    // (a product or employee may appear on several main records next month).
    const ledger=joins.some(j=>j.mode==='sum'&&fields[j.right].table===i);
    const check=fields.filter(c=>c.table===i&&c.unique&&c.key&&
      (ledger||i===main&&!joins.some(j=>(j.left===c.k||j.via?.[0]===c.k)&&j.mode==='lookup'))&&!/sku|商品|货号|客户|员工|门店|部门|人员|供应商|工号/i.test(c.name));
    const serial=check.filter(c=>/流水|结算|交易|单号|单据|凭证|订单|记录|明细|^id$|payment|transaction|order/i.test(c.name));
    return {...t,unique:(serial.length?serial:check.length===1?check:[]).map(c=>c.k)};
  });
  return {kind:'office-dazi-multi',version:1,tables:saved,main,filter,joins:relevant,group,columns,sort};
}
export function discover(sources,target,{pivotSearch}={}){
  if(!pivotSearch)assert(target.rows.length>=2&&target.headers.length>=2,'至少提供两行成品和两列不同的字段，便于验证关联与计算');
  assert(sources.length>=1&&sources.length<=6,'请提供 1 至 6 张原表');
  const tables=sources.map(({name,headers})=>({name,headers}));
  const fields=profile(sources,fieldList(tables)),byTable=tables.map((_,i)=>fields.filter(f=>f.table===i));
  const plans=new Map();
  function offer(p){
    if(!p)return;
    plans.set(simplify(p),p);
    assert(plans.size<=256,'有超过 256 种解释，请补充有区分度的样例，系统未擅自选取规则');
  }
  let budget=40000000;
  function spend(work){
    budget-=work+1;
    assert(budget>0,'当前样本的可选组合过多，请只保留相关原表或提供更小但有代表性的同批原表和成品');
  }
  const trees=joinTrees(sources,byTable,fields,spend);
  const cells=sources.reduce((sum,t)=>sum+t.rows.length*t.headers.length,0);
  const reason=[];
  for(const [main,local] of byTable.entries()){
    if(!pivotSearch&&sources[main].rows.length<target.rows.length)continue;
    for(const joins of trees(main)){
      const left=(j,c)=>j.left===c.k||j.via?.[0]===c.k;
      const usable=fields.filter(c=>!joins.some(j=>j.right===c.k||j.via?.[1]===c.k||
        j.mode==='sum'&&(fields[j.right].table===c.table&&!j.amounts.includes(c.k)||left(j,c)&&c.numeric&&!c.key)));
      const candidates=!pivotSearch&&sources[main].rows.length===target.rows.length?[null]:
        filters(local.filter(c=>!joins.some(j=>left(j,c))));
      for(const filter of candidates){
        spend(100+cells);
        let rows;
        try{({rows}=joinRows({main,filter,joins},sources,fields));}
        catch(e){if(e.code!=='ERR_ASSERTION')throw e;if(reason.length<2)reason.push(e.message);continue;}
        const finish=(group,columns,sort,extraFields=[])=>finalize(tables,main,filter,joins,group,columns,sort,fields,extraFields);
        if(pivotSearch){
          const result=pivotSearch({tables,main,filter,joins,fields,usable,rows,spend,finalize:finish});
          for(const p of result)offer(p);
          continue;
        }
        for(const match of alignments(rows,usable,target,spend)){
          const options=choices(rows,target,usable,match,spend);
          if(!options)continue;
          for(const columns of combinations(options)){
            spend(10000);
            for(const sort of orderOptions(target,match.positions,columns,fields,spend)){
              offer(finish(match.group,columns,sort));
            }
          }
        }
      }
    }
  }
  if(!pivotSearch)assert(plans.size,'没有找到能完整重现成品的多表规则。请核对关联列、缺失记录、筛选范围、金额精度及成品顺序。'+
    (reason.length?'部分关联尝试未通过，例如'+reason[0]:'请确保每张原表都参与了结果，且成品中保留一个分组列或明细列。'));
  return [...plans.values()];
}
