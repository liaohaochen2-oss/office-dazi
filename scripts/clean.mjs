// Row-atomic cleanup. Build the duplicate identity from source cells, never from
// normalized text, and commit a row's changes only after all its checks pass.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {str,dateISO} from './core.mjs';
import {inputs} from './io.mjs';
import {headerRow,physicalLine,withHeader} from './header.mjs';
import {statusReader,lookupUnits} from './row-status.mjs';
import {readExcelDates} from './native-dates.mjs';
import {loadArtifact} from './platform.mjs';
import {readCleaningWorkbook,zeroPadded} from './workbook.mjs';

const usage='用法 clean 表格 新目录 [--trim 列名或 *] [--dates 日期列 [--excel-dates]] [--dedupe] [--sheet 表名] [--header N] [--dry-run]。N 是原表中的表头行号';
const exists=file=>fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
const compareName=k=>str(k).normalize('NFKC').toLowerCase();
const space=/[\p{Zs}\t]/u;
function trim(value){
  let i=0,j=value.length;
  while(i<j&&space.test(value[i]))i++;
  while(j>i&&space.test(value[j-1]))j--;
  return value.slice(i,j);
}
function date(value){
  // Do not pass workbook numbers into dateISO: a serial is ambiguous here.
  if(typeof value!=='string')return null;
  const s=trim(value);
  if(!/^(?:\d{8}|\d{4}([./-])\d{1,2}\1\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日)$/.test(s))return null;
  return dateISO(s);
}
function formula(value){
  if(typeof value!=='string')return false;
  const s=value.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+/u,'');
  // A literal signed amount stays text, including its original decimal places.
  return /^[=+@-]/.test(s)&&!/^[-+](?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s.trimEnd());
}
export {formula as isCleanFormula};
function column(index){
  let name='';
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name;
  return name;
}
function options(args){
  const val={type:'string',multiple:true};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{
      trim:val,dates:val,'excel-dates':{type:'boolean',multiple:true},sheet:val,header:val,dedupe:{type:'boolean'},'dry-run':{type:'boolean'}
    }});
  }catch{throw Error('参数不完整或选项拼写有误。'+usage);}
  const {values:o,positionals:p}=parsed;
  assert(p.length===2&&p.every(str),usage);
  if(o['excel-dates']){
    assert(o['excel-dates'].length===1,'--excel-dates 请只填写一次');
    assert(/\.xlsx$/i.test(p[0]),'原生 Excel 日期只能用于 XLSX 文件。CSV、TSV 中的日期文本可直接使用 --dates');
    assert(o.dates,'使用 --excel-dates 时请同时用 --dates 指定日期列名');
    o['excel-dates']=true;
  }
  assert(o.trim||o.dates||o.dedupe,'请至少选择一项清洗操作。可用 --trim 姓名、--dates 日期 或 --dedupe');
  for(const [k,v] of Object.entries(o))if(Array.isArray(v)){
    assert(v.length===1&&str(v[0]),'--'+k+' 请只填写一次，且不要留空');
    o[k]=v[0];
  }
  headerRow(o.header);
  function fields(k){
    if(!o[k])return [];
    if(k==='trim'&&str(o[k])==='*')return '*';
    const list=o[k].split(/[,，、]/).map(str);
    assert(!list.includes('*'),'只有 --trim 可单独使用 *，日期列请逐列指定');
    assert(list.every(Boolean)&&new Set(list.map(compareName)).size===list.length,
      '--'+k+' 请用逗号分隔不同的列名，不要重复或留空');
    return list;
  }
  return {file:p[0],output:path.resolve(p[1]),sheet:o.sheet,header:o.header,trim:fields('trim'),dates:fields('dates'),
    excelDates:!!o['excel-dates'],dedupe:!!o.dedupe,dryRun:!!o['dry-run']};
}

async function load(opts){
  assert((await exists(opts.file))?.isFile(),'请直接选择原始表格，文件不存在或为目录、符号链接');
  assert(!await exists(opts.output),'输出目录已存在，请另选新目录，已有文件不会覆盖');
  let workbook;
  const engine=/\.xlsx$/i.test(opts.file)?{read:async bytes=>{
    if(opts.excelDates)workbook=bytes;
    return readCleaningWorkbook(bytes,(await loadArtifact()).SpreadsheetFile);
  }}:null;
  let tabs;
  try{tabs=await inputs([opts.file],{sheets:engine&&opts.sheet?[opts.sheet]:[]},engine);}
  catch(e){
    if(/[\u4e00-\u9fff]/.test(e.message))throw e;
    throw Error('表格无法读取，请核对文件格式、权限和加密状态',{cause:e});
  }
  assert(tabs.length===1,'有多张非空表，请用 --sheet 指定要清洗的工作表');
  const tab=withHeader(tabs[0],opts.header);
  const first=opts.header===undefined?tab.data.findIndex(row=>row.some(str)):0;
  const headerLine=physicalLine(tab,first);
  const where=opts.header===undefined?'首个非空行':'第 '+headerLine+' 行';
  const header=Array.from(tab.data[first],str);
  assert(header.every(Boolean)&&new Set(header.map(compareName)).size===header.length,
    where+'需要完整且不重复的列名，请核对表头');
  assert(!tab.fx?.[first]?.some(Boolean)&&!header.some(formula),where+'表头疑似含公式，请在副本中改为普通列名');
  const trims=new Set(opts.trim==='*'?header:opts.trim),dates=new Set(opts.dates);
  const names=new Set(header);
  const missing=[...new Set([...trims,...dates])].filter(k=>!names.has(k));
  assert(!missing.length,'表中缺少指定列「'+missing.join('、')+'」，请核对第 '+headerLine+' 行表头及工作表');
  lookupUnits(tab,header,first);
  for(const j of tab.unitMarkers??[])assert(!dates.has(header[j]),'请保留原单位记录，选择业务日期列进行转换');
  const native=opts.excelDates?readExcelDates(workbook,{
    sheet:tab.name,after:headerLine,columns:header.flatMap((k,j)=>dates.has(k)?[(tab.offset??0)+j+1]:[])
  }):null;
  return {tab,first,header,headerLine,trims,dates,native};
}

function processRows({tab,first,header,headerLine,trims,dates,native},dedupe){
  const dateCounts=new Map([...dates].map(k=>[k,{name:k,converted:0,review:0,deferred:0}]));
  const stateOf=statusReader(header),seen=new Map();
  const rows=[tab.data[first]],issues=[['原行号','原位置','复核说明']];
  const skipped=[['原行号','排除原因','保留原行号']];
  const changes=[['原行号','原位置','字段','处理方式','结果记录序号','原值','清洗值']];
  const preview=[['原行号','处理结果','修改格数','说明']];
  const sample=(...row)=>{if(preview.length<6)preview.push(row);};
  const letters=header.map((_,i)=>column((tab.offset??0)+i));
  // Only emit an additional column if a surviving row needs it. A previous
  // clean / lookup result already carries its own evidence in the raw row.
  const marks=new Map(),unitCounts=new Map();
  let total=0,review=0,changedRows=0,duplicates=0;
  for(let i=first+1;i<tab.data.length;i++){
    const raw=tab.data[i],line=physicalLine(tab,i);
    if(!raw.some(str))continue;
    total++;
    assert(!raw.slice(header.length).some(str),'第 '+line+' 行有值超出表头列数，请先核对是否错列');
    const {excluded,held}=stateOf(raw);
    if(excluded){
      skipped.push([line,'来源状态为「'+excluded+'」','']);
      sample(line,'已排除',0,'来源状态为「'+excluded+'」');
      continue;
    }
    const problems=[];
    const flag=(at,reason)=>problems.push([line,at,reason]);
    if(held)flag('整行','来源状态为「'+held+'」');
    if(header.length>1&&header.every((k,j)=>k===str(raw[j])))flag('整行','疑似重复表头');
    if(/^(合计|小计|总计|汇总)[:：]?$/.test(str(raw.find(str))))flag('整行','疑似汇总行，请核对统计范围');
    const result=[],pending=[],formats=[],converted=[],units=[],additions=new Map();
    for(const [j,k] of header.entries()){
      const v=raw[j]??'',at=letters[j]+line;
      if(tab.fx?.[i]?.[j]||formula(v)){flag(at,'疑似公式，请在副本中核实并粘贴为值');continue;}
      if(typeof v==='number'&&(!Number.isFinite(v)||Math.abs(v)>=1e15)){
        if(native&&dates.has(k))dateCounts.get(k).review++;
        flag(at,'数字精度不可靠，请从源系统重新导出文本');continue;
      }
      const inherited=tab.isPercentage?.(i,j)?'百分比':tab.dateSerialAt?.(i,j)?'日期序号'+tab.dateSerialAt(i,j):
        tab.isPartialUnit?.(i,j)?'时间或局部日期':null;
      const style=typeof v==='number'?tab.cleanStyle?.(line,(tab.offset??0)+j+1):null;
      const label=style?.kind==='percentage'?'百分比':style?.kind==='partial'?'时间或局部日期':
        style?.kind==='date'?'日期序号'+tab.cleanCalendar:null;
      if(label&&inherited&&label!==inherited){
        flag(at,'当前数字格式与原单位记录冲突，请回到原表核实');continue;
      }
      let next=v;
      if(typeof v==='number'){
        const fmt=tab.formatAt?.(i,j);
        if(dedupe)formats.push([j,fmt,style?.key]);
        next=zeroPadded(v,fmt);
      }
      const steps=[];
      if(trims.has(k)&&typeof v==='string'){
        next=trim(v);
        if(next!==v)steps.push('清理首尾空格');
      }
      if(dates.has(k)&&str(v)){
        if(inherited){
          if(native&&typeof v==='number')dateCounts.get(k).review++;
          flag(at,'原单位为'+inherited+'，请回到原始工作簿核对日期列后再转换');continue;
        }
        if(native&&typeof v==='number'){
          const found=native.resolve(line,(tab.offset??0)+j+1,v);
          if(!found.day){
            dateCounts.get(k).review++;
            flag(at,found.reason);continue;
          }
          next=found.day;
          converted.push(k);
          steps.push('转换 Excel 日期（'+native.calendar+' 日期系统）');
        }else{
          const day=date(v);
          if(!day){
            flag(at,typeof v==='number'&&tab.formatAt?'数字日期尚未转换。请核实格式，确认后勾选原生 Excel 日期，或在副本中改用日期文本':'日期无效或格式不明确，请核实年月日并改为 YYYY-MM-DD 文本');
            continue;
          }
          if(next!==day)steps.push('统一日期');
          next=day;
        }
      }
      if(str(v)&&!dates.has(k)&&(inherited||label)){
        const kind=inherited||label;
        units.push([j,kind]);
        if(!inherited){
          if(!additions.has(kind))additions.set(kind,[]);
          additions.get(kind).push(k);
        }
      }
      if(steps.length)pending.push([line,at,k,steps.join('、'),rows.length,v,next]);
      result.push(next);
    }
    if(problems.length){
      for(const k of converted)dateCounts.get(k).deferred++;
      review++;
      for(const issue of problems)issues.push(issue);
      sample(line,'待复核',0,problems[0][2]);
      continue;
    }
    if(dedupe){
      // Include original types, lengths and number formats. Never compare normalized rows.
      const id=JSON.stringify([raw,formats]);
      if(seen.has(id)){
        duplicates++;
        skipped.push([line,'重复副本',seen.get(id)]);
        sample(line,'已排除',0,'与原表第 '+seen.get(id)+' 行完全相同');
        continue;
      }
      seen.set(id,line);
    }
    for(const k of converted)dateCounts.get(k).converted++;
    if(pending.length)changedRows++;
    for(const change of pending)changes.push(change);
    for(const [j,kind] of units){
      if(!unitCounts.has(j))unitCounts.set(j,new Map());
      const perKind=unitCounts.get(j);
      perKind.set(kind,(perKind.get(kind)||0)+1);
    }
    if(additions.size)marks.set(rows.length,JSON.stringify({'办公搭子':'清洗/v1',...Object.fromEntries(additions)}));
    rows.push(result);
    sample(line,pending.length?'已清洗':'原样保留',pending.length,[...new Set(pending.map(x=>x[3]))].join('、'));
  }
  assert(total,'第 '+headerLine+' 行表头后没有可处理的明细，请检查是否只有表头');
  const counts={total,accepted:rows.length-1,review,skipped:skipped.length-1,changedRows,changedCells:changes.length-1,duplicates};
  if(unitCounts.size){
    const evidence={cells:0,columns:[]};
    for(const [j,types] of unitCounts)for(const [kind,count] of types){
      evidence.cells+=count;
      evidence.columns.push({column:letters[j],name:header[j],kind,count});
    }
    if(marks.size){
      let field='清洗_原单位';
      const used=new Set(header.map(compareName));
      for(let n=2;used.has(compareName(field));n++)field='清洗_原单位_'+n;
      evidence.marker=field;
      rows[0]=[...rows[0],field];
      for(let i=1;i<rows.length;i++)rows[i].push(marks.get(i)??'');
    }
    counts.preservedUnits=evidence;
  }
  if(native){
    const columns=[...dateCounts.values()];
    const excelDates={calendar:native.calendar,columns};
    for(const field of ['converted','review','deferred'])excelDates[field]=columns.reduce((n,c)=>n+c[field],0);
    counts.excelDates=excelDates;
  }
  assert(total===counts.accepted+review+counts.skipped,'清洗前后行数核验未通过，已停止输出');
  return {counts,rows,issues,skipped,changes,preview};
}

// Quoted UTF-8 fields preserve literal signs, decimals and leading/trailing
// spaces in the audit trail. Escape formula-like text as a final safeguard.
function quoted(value){
  const text=(formula(value)?"'":'')+String(value??'');
  return '"'+text.replaceAll('"','""')+'"';
}
async function saveCsv(file,rows){
  const writer=await fs.open(file,'wx',0o600);
  try{
    let text='\uFEFF';
    for(const row of rows){
      text+=row.map(quoted).join(',')+'\r\n';
      if(text.length>=262144){await writer.writeFile(text,'utf8');text='';}
    }
    if(text)await writer.writeFile(text,'utf8');
  }finally{await writer.close();}
}
async function publish(opts,tab,processed,verification){
  const parent=path.dirname(opts.output);
  await fs.mkdir(parent,{recursive:true});
  const temp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    for(const [title,key] of [['清洗结果','rows'],['待复核','issues'],['已排除','skipped'],['修改明细','changes']]){
      await saveCsv(path.join(temp,title+'.csv'),processed[key]);
    }
    const report={...verification,source:path.basename(opts.file),sheet:tab.name,trim:opts.trim,
      dates:opts.dates,dedupe:opts.dedupe,balanced:true};
    await fs.writeFile(path.join(temp,'核验.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
    await fs.mkdir(opts.output,{mode:0o700});
    for(const f of await fs.readdir(temp))await fs.copyFile(path.join(temp,f),path.join(opts.output,f),fs.constants.COPYFILE_EXCL);
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
export async function clean(args){
  const opts=options(args);
  const table=await load(opts);
  const processed=processRows(table,opts.dedupe);
  const {counts,preview,issues}=processed;
  const {total,accepted,review,skipped,changedRows,changedCells,duplicates}=counts;
  const warnings=[];
  if(review)warnings.push('待复核行暂不写入清洗结果。请按原位置核对后重新运行。');
  if(duplicates)warnings.push('只排除原始单元格完全相同的副本，清洗后才相同的行继续保留');
  if(counts.excelDates?.review)warnings.push('有 '+counts.excelDates.review+' 个数字日期无法确认，请在待复核中查看原位置和原因。');
  if(counts.excelDates?.deferred)warnings.push('另有 '+counts.excelDates.deferred+' 个日期已识别，但同行存在其他问题，暂未写入。');
  const units=counts.preservedUnits;
  if(units)warnings.push('有 '+units.cells+' 格保留底层数值。'+(units.marker?'结果末列「'+units.marker+'」记录原单位。':'已保留来源表的单位记录。')+'继续处理请保留单位列，避免把比例、时长或日期序号当作金额。');
  if(counts.excelDates)warnings.push('仅按所选列转换已核实的日期。其他列中的日期或百分比可能按底层值输出，编号请以文本方式导入。');
  else if(table.tab.formatAt)warnings.push('CSV 保留纯零补位编号，日期和百分比等可能按底层值输出。请以文本方式导入编号');
  const summary='原表 '+total+' 行，保留 '+accepted+' 行，其中修改 '+changedRows+' 行、'+changedCells+
    ' 格。待复核 '+review+' 行，排除 '+skipped+' 行'+(duplicates?'（含重复副本 '+duplicates+' 行）':'')+'。';
  const verification={...counts,header:table.headerLine,summary,warnings};
  if(!opts.dryRun)await publish(opts,table.tab,processed,verification);
  return {...verification,preview,issues:issues.slice(0,6),output:opts.output,dryRun:opts.dryRun};
}
