// Preserve the order and cardinality of the primary table. Never choose one of
// several candidates, even if their requested fields happen to agree.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {str} from './core.mjs';
import {inputs,writeCsv} from './io.mjs';
import {statusReader,lookupUnits} from './row-status.mjs';
import {loadArtifact} from './platform.mjs';
import {calendarSummary,percentageSummary,readTableWorkbook,zeroPadded} from './workbook.mjs';
import {headerRow,physicalLine,withHeader} from './header.mjs';

const usage='用法 lookup 主表 参照表 新目录 --key 工号 [--right-key 编号] --fields 部门,岗位 [--sheet 主表名] [--right-sheet 参照表名] [--header 主表表头行] [--right-header 参照表表头行] [--dry-run]';
const excel=file=>/\.xlsx$/i.test(file);
const exists=file=>fs.lstat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
const norm=s=>str(s).normalize('NFKC').toLowerCase();
const clean=s=>str(s).normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+/u,'');
export const isLookupFormula=value=>/^[=+@-]/.test(clean(value));
const protect=v=>typeof v==='string'&&/^[=+@-]/.test(clean(v))?"'"+v:v;
const aggregate=/^(?:小计|合计|总计|汇总)[:：]?$/;
const errorValue=/^(?:#(?:REF!|N\/A|VALUE!|DIV\/0!|NUM!|NAME\?|NULL!|CALC!|SPILL!)|N\/A|NULL|NaN|[-—]+)$/i;
const auditColumns=['补列状态','核对说明','主表行号','参照行号'];
const partialNote='补列值含不完整日期、时间或时长，或未转换的日期序号，保留底层数值。请核对原表格式，勿直接用作日期或金额。';

function options(args){
  const value={type:'string',multiple:true};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{
      key:value,'right-key':value,fields:value,sheet:value,'right-sheet':value,
      header:value,'right-header':value,'dry-run':{type:'boolean'}
    }});
  }catch{throw Error('参数不完整或选项拼写有误。'+usage);}
  const {positionals:p,values:o}=parsed;
  assert(p.length===3&&p.every(str)&&o.key&&o.fields,usage);
  for(const [k,v] of Object.entries(o))if(Array.isArray(v)){
    assert(v.length===1&&str(v[0]),'--'+k+' 请只填写一次，且不要留空');
    if(k==='header'||k==='right-header')headerRow(v[0]);
    o[k]=v[0];
  }
  const list=k=>{
    const names=o[k].split(/[,，、]/).map(str);
    assert(names.every(Boolean)&&new Set(names.map(norm)).size===names.length,
      '--'+k+' 请用逗号分隔不同的列名，不要重复或留空');
    return names;
  };
  const keys=list('key'),rightKeys=o['right-key']?list('right-key'):keys;
  assert(keys.length===rightKeys.length,'主表和参照表的匹配列数不同，请按相同顺序填写 --key 和 --right-key');
  return {left:p[0],right:p[1],output:path.resolve(p[2]),keys,rightKeys,fields:list('fields'),
    sheet:o.sheet,rightSheet:o['right-sheet']??o.sheet,header:o.header,rightHeader:o['right-header'],dryRun:!!o['dry-run']};
}

async function validate({left,right,sheet,rightSheet,output}){
  const [a,b,target]=await Promise.all([left,right,output].map(exists));
  assert(a?.isFile(),'主表不存在或不是普通文件，请直接选择原始表格');
  assert(b?.isFile(),'参照表不存在或不是普通文件，请直接选择原始表格');
  assert(!target,'输出目录已存在，请选择新目录，已有结果不会覆盖');
  const same=a.ino&&b.ino?a.ino===b.ino&&a.dev===b.dev:await fs.realpath(left)===await fs.realpath(right);
  if(same)assert(excel(left)&&excel(right)&&sheet&&rightSheet&&sheet!==rightSheet,
    '两侧不能选择同一张表。同一工作簿请用 --sheet 和 --right-sheet 指定不同工作表');
}

function valueProblem(raw,formula,isKey){
  const value=clean(raw);
  if(formula||/^[=@]/.test(value)||(/^[+-]/.test(value)&&!/^[-+]\d+(\.\d+)?$/.test(value)))return '含疑似公式';
  if(!value)return '为空';
  if(errorValue.test(value))return '含错误或占位值';
  if(typeof raw==='number'&&(!Number.isFinite(raw)||Math.abs(raw)>=1e15))return '数字精度不可靠';
  if(isKey&&(typeof raw==='boolean'||typeof raw==='number'&&!Number.isSafeInteger(raw)||
    /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(value)||/[\p{Cc}\p{Cf}]/u.test(String(raw))))return '编号有歧义';
  return '';
}
function rowOf(tab,header,index,keys,fields,i,label,stateOf){
  const raw=tab.data[i],line=physicalLine(tab,i);
  const right=label==='参照表';
  assert(!raw.slice(header.length).some(str),label+' 第 '+line+' 行有数据超出表头列数，请先核实是否错列');
  const errors=new Set();
  let partial,rateColumns,timeColumns,rateKey=false;
  const read=(k,required,output=false)=>{
    const j=index.get(k),v=raw[j]??'',fx=tab.fx?.[i]?.[j];
    const isKey=keys.includes(k),rate=tab.isPercentage?.(i,j);
    if(required){
      const reason=valueProblem(v,fx,isKey&&!rate);
      if(reason)errors.add('「'+k+'」'+reason);
    }else if(fx||clean(v).startsWith('='))errors.add('主表含公式，请先核对并粘贴为值');
    else if(typeof v==='number'&&Math.abs(v)>=1e15)errors.add('「'+k+'」数字精度不可靠');
    if(rate){
      if(isKey){
        rateKey=true;
        errors.add('「'+k+'」使用了百分比格式，请改选匹配列或从源系统按文本导出真实编号');
      }
      if(output)(rateColumns??=[]).push(k);
      return v;
    }
    if(tab.isPartialUnit?.(i,j)||typeof v==='number'&&tab.isTemporal?.(i,j)){
      if(output)(timeColumns??=[]).push(k);
      // Full dates are already text. These numeric remnants have no
      // unambiguous calendar representation and cannot serve as identifiers.
      if(isKey)errors.add('「'+k+'」使用了不完整日期、时间或时长格式，或保留了日期序号，请核实匹配值');
      else if(right)(partial??=[]).push(k);
      return v;
    }
    if(typeof v!=='number')return v;
    const fmt=tab.formatAt?.(i,j);
    const displayed=zeroPadded(v,fmt);
    if(isKey&&typeof displayed==='number'&&fmt&&!/^(?:general|0|@)$/i.test(fmt)){
      errors.add('「'+k+'」编号格式不明确，请改用文本');
    }
    return displayed;
  };
  const key=keys.map(k=>str(read(k,true)));
  const {excluded,held}=stateOf(raw);
  const repeated=header.length>1&&header.every((k,j)=>str(raw[j])===k);
  const looksTotal=aggregate.test(str(raw.find(str)));
  const isTotal=key.some(v=>aggregate.test(v))||(looksTotal&&key.every(v=>!v));
  const skip=excluded||(repeated?'重复表头':isTotal?'汇总行':'');
  if(looksTotal&&!skip)errors.add('首列疑似汇总标签但存在匹配值，请核对该行');
  if(held)errors.add('来源状态为「'+held+'」');
  // Collect only the explicitly requested reference values. A row with a missing
  // value still participates in duplicate detection for its complete key.
  const values=(right?fields:header).map(k=>read(k,right||keys.includes(k),true));
  // A percentage is not an alternative spelling of a text or numeric key.
  const id=!rateKey&&key.every(Boolean)?JSON.stringify(key):null;
  return {id,line,skip,errors,values,partial,rateColumns,timeColumns,rateKey,used:0};
}

async function source(file,sheet,label,chosenHeader,keys,fields=[]){
  const engine=excel(file)?{read:async bytes=>readTableWorkbook(bytes,(await loadArtifact()).SpreadsheetFile)}:null;
  let tables;
  try{tables=await inputs([file],{sheets:engine&&sheet?[sheet]:[]},engine);}
  catch(e){
    const msg=/[\u4e00-\u9fff]/.test(e.message)?e.message:'无法读取，请检查文件是否完整、加密或被占用';
    throw Error(label+'「'+path.basename(file)+'」'+msg,{cause:e});
  }
  assert(tables.length===1,label+'有多张非空工作表，请用 '+(fields.length?'--right-sheet':'--sheet')+' 指定一张工作表');
  assert(!tables[0].dateIssue,label+' '+tables[0].dateIssue);
  let tab;
  try{tab=withHeader(tables[0],chosenHeader);}
  catch(e){throw Error(label+' '+e.message,{cause:e});}
  const first=tab.data.findIndex(row=>row.some(str)),headerLine=physicalLine(tab,first);
  const header=Array.from(tab.data[first],str);
  assert(header.every(Boolean)&&new Set(header.map(norm)).size===header.length,label+'第 '+headerLine+' 行需要非空且唯一的单行表头，重复列名请先改名');
  assert(!tab.fx?.[first]?.some(Boolean)&&!header.some(isLookupFormula),label+'第 '+headerLine+' 行表头疑似含公式，请先改为固定列名');
  const index=new Map(header.map((k,i)=>[k,i]));
  const missing=[...new Set([...keys,...fields])].filter(k=>!index.has(k));
  assert(!missing.length,label+'缺少指定列「'+missing.join('、')+'」，请核对第 '+headerLine+' 行表头及工作表');
  lookupUnits(tab,header,first);
  const rows=[],stateOf=statusReader(header);
  for(let i=first+1;i<tab.data.length;i++){
    if(tab.data[i].some(str))rows.push(rowOf(tab,header,index,keys,fields,i,label,stateOf));
  }
  return {header,headerLine,rows,name:path.basename(file)+' / '+tab.name,nativeDates:tab.nativeDates,percentages:tab.percentages};
}

function labels(header,fields,warnings){
  const used=new Set(header.map(norm));
  const unique=(name,prefix)=>{
    if(!used.has(norm(name))){used.add(norm(name));return name;}
    const base=prefix+'_'+name;
    let candidate=base,n=2;
    while(used.has(norm(candidate)))candidate=base+'_'+n++;
    used.add(norm(candidate));
    warnings.push('「'+name+'」已存在，新增列命名为「'+candidate+'」，原列不变');
    return candidate;
  };
  const appendedFields=fields.map(k=>unique(k,'参照'));
  const trace=auditColumns.map(k=>unique(k,'补列'));
  let unit='补列_原单位',n=2;
  while(used.has(norm(unit)))unit='补列_原单位_'+n++;
  return {appendedFields,trace,unit};
}

function match(primary,reference,outputNames){
  const index=new Map();
  for(const row of reference){
    if(row.skip||!row.id)continue;
    if(!index.has(row.id))index.set(row.id,{records:[]});
    index.get(row.id).records.push(row);
  }
  for(const group of index.values()){
    const rows=group.records,n=rows.length;
    group.lines=n===1?rows[0].line:rows.slice(0,5).map(x=>x.line).join('、')+(n>5?'等 '+n+' 行':'');
    if(n>1){
      group.error='参照表匹配值重复，共 '+n+' 行，请核实或增加匹配列';
      for(const row of rows)row.errors.add(group.error);
    }
  }
  for(const row of primary){
    if(row.skip||row.errors.size)continue;
    const group=index.get(row.id);
    if(!group){row.errors.add('参照表未找到相同的匹配值');continue;}
    row.link=group.lines;
    const target=group.records[0];
    if(group.error)row.errors.add(group.error);
    else if(target.errors.size)row.errors.add('参照表'+[...target.errors].join('、'));
    else{
      row.added=target.values;row.partial=target.partial;target.used++;
      if(target.timeColumns)for(const field of target.timeColumns)(row.timeColumns??=[]).push(outputNames.get(field));
      if(target.rateColumns)for(const field of target.rateColumns)(row.rateColumns??=[]).push(outputNames.get(field));
    }
  }
}

function reason(row,primary=false){
  const issue=row.skip||[...row.errors].join('、');
  if(!primary&&!row.used)return issue;
  // Even unmatched primary rows are exported. Point out which particular
  // cells are percentages when a column mixes them with ordinary numbers.
  const partial=row.added||row.used?row.partial:null;
  const rates=row.rateColumns?'「'+row.rateColumns.join('、')+'」为百分比，保留底层小数。':'';
  return issue+(issue&&rates?'。':'')+(partial?'参照列「'+partial.join('、')+'」的'+partialNote:'')+rates;
}
const mainTrace=row=>[row.skip?'已跳过':row.added?'已补齐':'待复核',reason(row,true),row.line,row.link??''];
const refTrace=row=>[row.line,row.skip?'已跳过':row.errors.size?'待复核':row.used?'已使用':'未引用',row.used,reason(row)];
const issueHeader=['来源','原行号','核对说明','对应参照行号'];
const referenceHeader=['参照行号','使用情况','成功补列行数','核对说明'];
function* issues(left,right){
  yield issueHeader;
  for(const [role,rows] of [['主表',left],['参照表',right]])for(const row of rows){
    if(!row.skip&&row.errors.size)yield [role,row.line,reason(row),row.link??''];
  }
}
function* outputRows(left,appendedFields,trace){
  yield [...left.header,...appendedFields,...trace];
  const empty=appendedFields.map(()=>'');
  for(const row of left.rows){
    const values=[...row.values,...(row.added??empty),...mainTrace(row)];
    if(trace.length>auditColumns.length)values.push(row.rateColumns||row.timeColumns?
      JSON.stringify({百分比:row.rateColumns,时间或局部日期:row.timeColumns}):'');
    yield values;
  }
}
function* references(right){
  yield referenceHeader;
  for(const row of right)yield refTrace(row);
}
async function csv(file,rows){
  const handle=await fs.open(file,'wx',0o600);
  try{
    let batch=[],first=true;
    async function flush(){
      const data=writeCsv(batch);
      await handle.writeFile(first?data:data.slice(1),'utf8');
      batch=[];first=false;
    }
    for(const row of rows){
      batch.push(row.map(protect));
      if(batch.length===500)await flush();
    }
    if(batch.length)await flush();
  }finally{await handle.close();}
}
async function publish(result,left,right,trace){
  const {output,keys,rightKeys,fields,appendedFields,summary,warnings}=result;
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const temp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    await csv(path.join(temp,'补列结果.csv'),outputRows(left,appendedFields,trace));
    await csv(path.join(temp,'待复核.csv'),issues(left.rows,right.rows));
    await csv(path.join(temp,'参照核对.csv'),references(right.rows));
    const note=[summary,'','主表来自 '+left.name+'，表头在第 '+left.headerLine+' 行',
      '参照表来自 '+right.name+'，表头在第 '+right.headerLine+' 行',
      ...(result.calendarNote?[result.calendarNote]:[]),
      ...(result.percentageNote?[result.percentageNote]:[]),
      '按顺序匹配 '+keys.map((k,i)=>k+' → '+rightKeys[i]).join('、'),
      '参照列与新增列 '+fields.map((k,i)=>k+' → '+appendedFields[i]).join('、'),
      '末尾核对列依次为 '+trace.join('、'),...warnings,'',
      '主表按原顺序保留全部非空明细，只有唯一匹配且所需字段完整时才补列。已跳过行不参与匹配。',
      '先看待复核表，再按原行号查证。参照核对表中的未引用表示该行可用，本次没有主表行成功使用它。',
      'CSV 导入时请把编号设为文本。XLSX 的纯零补位格式保留前导零，其他字段通常按底层值输出。',
      '疑似公式文本已加单引号。结果含主表全部原列，请只交给授权人员。',''].join('\n');
    await fs.writeFile(path.join(temp,'补列说明.txt'),note,{flag:'wx',mode:0o600});
    await fs.mkdir(output,{mode:0o700});
    for(const name of await fs.readdir(temp))await fs.copyFile(path.join(temp,name),path.join(output,name),fs.constants.COPYFILE_EXCL);
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
export async function lookup(args){
  const opts=options(args);
  await validate(opts);
  const {keys,rightKeys,fields,output,dryRun}=opts;
  const left=await source(opts.left,opts.sheet,'主表',opts.header,keys);
  assert(left.rows.length,'主表没有可补列的明细，请检查表头和工作表');
  const right=await source(opts.right,opts.rightSheet,'参照表',opts.rightHeader,rightKeys,fields);
  const warnings=[];
  const {appendedFields,trace,unit}=labels(left.header,fields,warnings);
  match(left.rows,right.rows,new Map(fields.map((k,j)=>[k,appendedFields[j]])));
  const total=left.rows.length,referenceRows=right.rows.length;
  const accepted=left.rows.filter(r=>r.added).length,skipped=left.rows.filter(r=>r.skip).length;
  const review=total-accepted-skipped;
  const referenceUsed=right.rows.filter(r=>r.used).length;
  const referenceSkipped=right.rows.filter(r=>r.skip).length;
  const referenceReview=right.rows.filter(r=>!r.skip&&r.errors.size).length;
  const referenceUnused=referenceRows-referenceUsed-referenceSkipped-referenceReview;
  assert(right.rows.reduce((n,r)=>n+r.used,0)===accepted,'补列行数与参照使用次数不一致，已停止输出');
  if(!referenceRows)warnings.push('参照表只有表头，请核对工作表和数据范围');
  if(review||referenceReview)warnings.push('待复核行未填入任何新值。请按来源行号修正后重新预演');
  if(left.rows.some(r=>r.added&&r.partial))warnings.push(partialNote);
  const blocked=[];
  for(const [name,table] of [['主表',left],['参照表',right]])if(table.percentages){
    const n=table.rows.filter(r=>!r.skip&&r.rateKey).length;
    if(n)blocked.push(name+' '+n+' 行');
  }
  if(blocked.length)warnings.push(blocked.join('、')+'的匹配列含百分比，未参与匹配。请改选匹配列或按文本重新导出真实编号。');
  const rates=new Set();
  if(left.percentages||right.percentages)for(const row of left.rows)if(row.rateColumns)for(const k of row.rateColumns)rates.add(k);
  if(rates.size||left.rows.some(r=>r.timeColumns)){
    trace.push(unit);
    warnings.push('请保留末列「'+unit+'」及前面的核对列。再次补列或核对回款时，用它区分比例、时长与金额。');
  }
  if(rates.size)warnings.push('结果列「'+[...rates].join('、')+'」含百分比，CSV 按底层小数输出。请根据原表逐格确认后再设置百分比格式。');
  const summary='主表 '+total+' 行，已补齐 '+accepted+' 行，待复核 '+review+' 行，跳过 '+skipped+
    ' 行。参照表 '+referenceRows+' 行，已使用 '+referenceUsed+' 行，未引用 '+referenceUnused+' 行，待复核 '+referenceReview+' 行，跳过 '+referenceSkipped+' 行。';
  // Job history and previews only need row numbers and outcomes, never customer data.
  const preview=[auditColumns,...left.rows.slice(0,5).map(mainTrace)];
  const sample=[];
  for(const row of issues(left.rows,right.rows)){sample.push(row);if(sample.length===6)break;}
  const result={summary,preview,issues:sample,warnings,total,accepted,review,skipped,referenceRows,referenceUsed,
    ...calendarSummary({主表:left,参照表:right}),
    ...percentageSummary({主表:left,参照表:right}),
    header:left.headerLine,rightHeader:right.headerLine,
    referenceUnused,referenceReview,referenceSkipped,alerts:referenceReview,keys,rightKeys,fields,appendedFields,output,dryRun};
  if(!dryRun)await publish(result,left,right,trace);
  return result;
}
