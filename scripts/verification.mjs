// Positional verification alone decides pass/fail. This separate explanation
// never realigns a result for acceptance, and never returns cell contents.
import fs from 'node:fs/promises';
import path from 'node:path';
import {writeCsv} from './io.mjs';
import {decimal,str,unitLabels} from './core.mjs';

export const same=(a,b,op)=>{
  if(a==null) return false;
  if(str(a)===str(b)) return true;
  if(['copy','key','upper','lower','date','month'].includes(op)) return false;
  if(/^0\d/.test(str(b)))return false;
  // Monetary operations produce whole fen. Converting the expected value to
  // a float first can erase an extra decimal place on a large invoice.
  if(op!=='number'&&op!=='count'){
    const cents=decimal(b,'元');
    return cents!==null&&decimal(a,'元')===cents;
  }
  return decimal(b)!==null&&Number(a)===decimal(b);
};


const limit=8;
// Keep values out of previews and downloadable issue locations.
export function unitReview(model){
  let rows=0,cells=0,peers=0;
  const examples=[];
  for(const list of [model.rows,model.refs])for(const row of list??[]){
    if(row.skip)continue;
    const issues=row.unitIssues;
    if(!issues?.length){
      if(row.errors?.includes('组内有异常，整组暂缓汇总'))peers++;
      continue;
    }
    rows++;
    cells+=issues.length;
    for(const {column,unit} of issues){
      if(examples.length>=limit)break;
      examples.push({source:row.source,line:row.line,column,kind:unitLabels[unit]});
    }
  }
  if(!rows)return;
  const note=rows+' 行共 '+cells+' 格原单位与规则不符，相关记录暂缓处理。'+
    (peers?'另有 '+peers+' 行随异常分组暂缓。':'')+'请先核实原表的列与单位，在副本中统一口径后重新预演。';
  return {rows,cells,peers,examples,note};
}
function reviewReason(row){
  if(row.unitIssues?.length){
    const reasons=row.unitIssues.slice(0,3).map(x=>'第 '+x.column+' 列为'+unitLabels[x.unit]);
    return reasons.join('、')+(row.unitIssues.length>3?'等 '+row.unitIssues.length+' 格':'')+'，请核对原单位';
  }
  const messages=row.errors;
  if(messages.includes('明细键为空'))return '明细键为空';
  if(messages.includes('明细键重复'))return '明细键重复';
  if(messages.some(m=>m.endsWith('出现未知类别')))return '筛选列出现新类别';
  if(messages.some(m=>m.endsWith('无法确定筛选边界')))return '筛选边界未确定';
  if(messages.some(m=>m.endsWith('无法转换或计算')))return '字段转换或计算失败';
  if(messages.some(m=>m.endsWith('含公式')))return '原表有公式';
  if(messages.includes('组内有异常，整组暂缓汇总'))return '整组暂缓汇总';
  if(messages.some(m=>m.startsWith('来源状态为')))return '来源标记待复核';
  return '原表数据需要复核';
}

// A column that was merely unique in the example is insufficient evidence.
// Never fall back to row numbers or a converted key (including numeric casts).
function anchor(plan){
  const candidates=plan.columns.flatMap((c,i)=>{
    const explicit=plan.mode==='group'?c.op==='key':
      !!plan.key&&c.op==='copy'&&c.fields[0]===plan.key;
    return explicit?[i]:[];
  });
  return candidates.length===1?candidates[0]:-1;
}

function index(rows,column,start){
  const keys=new Map();
  let blanks=0,duplicates=0,first;
  for(let i=start;i<rows.length;i++){
    const value=str(rows[i][column]);
    if(!value)blanks++;
    else if(keys.has(value))duplicates++;
    else {keys.set(value,i);continue;}
    first??=i;
  }
  return {keys,blanks,duplicates,first};
}

function positions(values,members){
  const result=[];
  for(let i=0;i<values.length&&result.length<limit;i++)
    if(!members.has(str(values[i])))result.push(i+1);
  return result;
}

function explain(plan,actual,target){
  const names=actual[0],expected=target.names;
  const at=i=>target.lines?.[i]??null;
  if(names.length!==expected.length||names.some((name,j)=>str(name)!==str(expected[j]))){
    const left=new Set(names.map(str)),right=new Set(expected.map(str));
    const extra=positions(names,right),missing=positions(expected,left);
    const moved=!extra.length&&!missing.length&&names.length===expected.length;
    const first=names.findIndex((v,i)=>str(v)!==str(expected[i]));
    return {类型:'表头',摘要:moved?'两份表的列名相同，但列顺序不同。':
      '回放结果有 '+names.length+' 列，人工成品有 '+expected.length+' 列，表头未对齐。',
      建议:'先检查成品工作表和表头行，再按已学规则核对列名与顺序。列错位可能引起整列差异。',
      首个不同列:first<0?names.length+1:first+1,仅回放列号:extra,仅成品列号:missing};
  }
  const col=anchor(plan);
  if(col<0)return {类型:'逐格',摘要:'没有可用于逐行匹配的唯一列，本次仅按位置核对。',
    建议:'先核对行数和顺序。若业务允许，学习时保留唯一编号列并指定对应关系。'};
  const field=names[col].slice(0,100);
  const a=index(actual,col,1),e=index(target.body,col,0);
  if(a.blanks||a.duplicates||e.blanks||e.duplicates){
    return {类型:'标识异常',匹配列:field,摘要:'匹配列存在空值或重号，无法可靠地逐行对应。',
      建议:'先核对匹配列的空值、重号和前导零，再比较其他列。不要直接删除重号行。',
      成品空值:e.blanks,成品重号副本:e.duplicates,回放空值:a.blanks,回放重号副本:a.duplicates,
      示例:[...(e.first!=null?[{问题:'成品标识异常',成品行:e.first+2,成品原行:at(e.first)}]:[]),
        ...(a.first!=null?[{问题:'回放标识异常',回放行:a.first+1}]:[])]};
  }
  const sample=[],amounts=new Map();
  let matched=0,changed=0,cells=0,last=0,reordered=false;
  let displaced;
  const add=item=>{if(sample.length<limit)sample.push(item);};
  for(const [id,i] of e.keys){
    const j=a.keys.get(id);
    if(j===undefined){
      add({问题:'仅人工成品有',成品行:i+2,成品原行:at(i)});
      continue;
    }
    matched++;
    if(j<last)reordered=true;
    if(j!==i+1)displaced??={问题:'顺序不同',回放行:j+1,成品行:i+2,成品原行:at(i)};
    last=j;
    const cols=[];
    for(let k=0;k<names.length;k++){
      if(same(actual[j][k],target.body[i][k],plan.columns[k].op))continue;
      amounts.set(k,(amounts.get(k)||0)+1);cells++;cols.push(k+1);
    }
    if(cols.length){
      changed++;
      add({问题:'内容不同',成品行:i+2,成品原行:at(i),回放行:j+1,列号:cols.slice(0,limit),差异格:cols.length});
    }
  }
  for(const [id,j] of a.keys)if(!e.keys.has(id))add({问题:'仅回放有',回放行:j+1});
  if(reordered&&displaced)add(displaced);
  const missing=e.keys.size-matched,extra=a.keys.size-matched;
  const stats={匹配列:field,匹配行:matched,仅成品:missing,仅回放:extra,内容不同:changed,
    对齐后差异格:cells,顺序不同:reordered,示例:sample,
    差异列:[...amounts].sort((a,b)=>b[1]-a[1]).slice(0,limit)
      .map(([k,n])=>({列号:k+1,列名:names[k].slice(0,100),差异格:n}))};
  const sort=plan.sort;
  const sorting=sort?'已学规则按第 '+(sort.column+1)+' 列'+(sort.direction==='desc'?'降序':'升序')+'排列。请检查排序和并列时的先后顺序。':
    '已学规则沿用原表中的出现顺序。请检查人工成品是否另行排序。';
  if(!missing&&!extra&&!changed){
    return reordered?{...stats,类型:'仅顺序',摘要:'按标识对应后，'+matched+' 行内容都一致，仅行顺序不同。',建议:sorting}:
      {...stats,类型:'已对齐',摘要:'回放结果与成品逐格一致。',建议:'请检查原表待复核项。'};
  }
  const parts=['匹配 '+matched+' 行'];
  if(missing)parts.push('仅人工成品有 '+missing+' 行');
  if(extra)parts.push('仅回放有 '+extra+' 行');
  if(changed)parts.push('匹配后 '+changed+' 行共 '+cells+' 格内容不同');
  if(reordered)parts.push('共有记录的相对顺序不同');
  const layout=missing||extra;
  const advice=layout?'先核对两份表是否来自同一批，检查编号、筛选和去重条件。':
    plan.mode==='group'?'检查分组范围、计入的明细和汇总口径。':'按差异列核对原始字段、计算方式和金额单位。';
  return {...stats,类型:layout?'记录范围':'内容',摘要:parts.join('，')+'。',建议:advice+(reordered?sorting:'')};
}

export function diagnoseVerification(plan,model,target,errors){
  const result=errors?explain(plan,model.transformed,target):
    {类型:'已对齐',摘要:'回放结果与成品逐格一致。'};
  if(model.stats.review){
    result.待复核示例=model.review.slice(0,limit).map(r=>({
      原表行:model.sources.length===1?r.line:null,原因:reviewReason(r)
    }));
    result.摘要='原表有 '+model.stats.review+' 行待复核。'+result.摘要;
    result.建议='请先处理原表异常并重新预演。'+(result.类型==='已对齐'?'即使成品一致，仍需消除待复核项。':result.建议);
    if(result.类型==='已对齐')result.类型='待复核';
    const info=unitReview(model);
    if(info){
      result.单位核对=info;
      result.建议=info.note+' 先处理单位问题，再判断行数和顺序差异。';
    }
  }
  return result;
}

// The interactive report is intentionally bounded. The optional file contains
// locations for every affected row, without identifiers, labels or cell values.
export function* issueRows(plan,model,t,report){
  yield ['问题','原表行号','人工成品原行号','回放行号','列号','说明'];
  for(const row of model.review){
    const line=model.sources.length===1?row.line:'';
    if(row.unitIssues?.length){
      for(const {column,unit} of row.unitIssues)
        yield ['原表单位待核',line,'','',column,unitLabels[unit]+'，请核实字段用途和原始单位'];
    }else yield ['原表待复核',line,'','','',reviewReason(row)];
  }
  if(!report.差异单元格)return;
  const rows=model.transformed,d=report.诊断,head=rows[0];
  if(d.类型==='表头'){
    for(let j=0;j<Math.max(t.names.length,head.length);j++){
      if(str(t.names[j])!==str(head[j]))yield ['表头不同','',t.header??'',1,j+1,'请先核对列名与列顺序'];
    }
    return;
  }
  const diff=(a,b)=>head.flatMap((_,k)=>same(a[k],b[k],plan.columns[k].op)?[]:[k+1]).join('、');
  const col=anchor(plan);
  if(col<0||d.类型==='标识异常'){
    for(let i=0;i<Math.max(t.body.length,rows.length-1);i++){
      const j=i+1,expected=t.body[i],actual=rows[j];
      const fields=actual&&expected?diff(actual,expected):'';
      if(fields||!actual||!expected)
        yield ['位置差异','',t.lines?.[i]??'',actual?j+1:'',fields,'无法可靠匹配，仅按原顺序比较'];
    }
    if(d.类型==='标识异常'){
      const seen=new Set();
      for(const [i,row] of t.body.entries()){
        const k=str(row[col]);
        if(!k||seen.has(k))yield ['成品标识异常','',t.lines?.[i]??'','',col+1,k?'重号副本':'空值'];
        seen.add(k);
      }
    }
    return;
  }
  const a=index(rows,col,1).keys,e=index(t.body,col,0).keys;
  const ranks=new Map();
  for(const [k,j] of a){
    if(!e.has(k))yield ['仅回放有','','',j+1,col+1,'请核对编号和筛选条件'];
    else ranks.set(k,ranks.size);
  }
  let rank=0;
  for(const [k,i] of e){
    const line=t.lines?.[i]??'',j=a.get(k);
    if(!j){yield ['仅人工成品有','',line,'',col+1,'请核对编号和筛选条件'];continue;}
    if(ranks.get(k)!==rank++)yield ['顺序不同','',line,j+1,col+1,'共有记录的相对位置发生变化'];
    const fields=diff(rows[j],t.body[i]);
    if(fields)yield ['内容不同','',line,j+1,fields,'按匹配列对应后核对'];
  }
}

export async function saveVerificationIssues(file,plan,model,t,report){
  if(report.通过)return;
  const dir=await fs.mkdtemp(path.join(path.dirname(file),'.核对-')).catch(error=>{
    throw Error('无法创建核对定位文件，请选择已存在且可写的目录',{cause:error});
  });
  const tmp=path.join(dir,'定位.csv');
  try{
    const out=await fs.open(tmp,'wx',0o600);
    try{
      const batch=[];
      let first=true;
      async function flush(){
        const csv=writeCsv(batch);
        await out.writeFile(first?csv:csv.slice(1),'utf8');
        batch.length=0;first=false;
      }
      for(const row of issueRows(plan,model,t,report)){
        batch.push(row);
        if(batch.length===1024)await flush();
      }
      if(batch.length)await flush();
    }finally{await out.close();}
    await fs.copyFile(tmp,file,fs.constants.COPYFILE_EXCL);
  }catch(error){
    if(error.code==='EEXIST')throw Error('核对定位文件已存在，请更换新文件名');
    throw Error('无法写入核对定位文件，请检查目录权限和磁盘空间',{cause:error});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
