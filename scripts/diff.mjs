// Compare snapshots by a stable business key. Physical row numbers are evidence, never keys.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {str} from './core.mjs';
import {lookupUnits,statusReader} from './row-status.mjs';
import {inputs,writeCsv} from './io.mjs';
import {loadArtifact} from './platform.mjs';
import {calendarSummary,percentageSummary,readTableWorkbook,zeroPadded} from './workbook.mjs';
import {headerRow,physicalLine,withHeader} from './header.mjs';

const usage='用法 diff 上期表 本期表 新目录 --key 工号 [--fields 姓名,金额] [--sheet 上期表名] [--right-sheet 本期表名] [--header 上期表头行] [--right-header 本期表头行] [--dry-run]';
const text=v=>String(v??'');
const excel=file=>/\.xlsx$/i.test(file);
const summaryLabel=/^(?:小计|合计|总计|汇总)[:：]?$/;
const precisionError=(source,cell)=>new Error(source+' 的 '+cell+' 编号可能失真，请从原始系统重新导出文本编号后再比较');
function names(option,value){
  const list=text(value).split(/[,，、]/).map(str);
  assert(list.every(Boolean),'请用 --'+option+' 指定非空列名，多列用逗号分隔');
  assert(new Set(list).size===list.length,'--'+option+' 中有重复列名，请仅保留一次');
  return list;
}
function options(args){
  const value={type:'string',multiple:true};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{
      key:value,fields:value,sheet:value,'right-sheet':value,header:value,'right-header':value,'dry-run':{type:'boolean'}
    }});
  }catch{throw Error('参数不完整或含不支持的选项。'+usage);}
  const {positionals,values:o}=parsed;
  assert(positionals.length===3&&positionals.every(str),usage);
  for(const [k,v] of Object.entries(o))if(Array.isArray(v)){
    assert(v.length===1&&str(v[0]),'--'+k+' 请只填写一次，且不要留空');
    if(k==='header'||k==='right-header')headerRow(v[0]);
  }
  const keys=names('key',o.key?.[0]);
  const fields=o.fields?names('fields',o.fields[0]).filter(k=>!keys.includes(k)):null;
  assert(!fields||fields.length,'--fields 请至少指定一个关键列以外的字段');
  return {files:positionals.slice(0,2),output:path.resolve(positionals[2]),keys,fields,
    headers:[o.header?.[0],o['right-header']?.[0]],
    sheets:[o.sheet?.[0],o['right-sheet']?.[0]??o.sheet?.[0]],dryRun:!!o['dry-run']};
}
function letter(index){
  let name='';
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name;
  return name;
}
async function fileInfo(file,period){
  const info=await fs.lstat(file,{bigint:true}).catch(e=>{
    if(e.code==='ENOENT')throw Error(period+'文件不存在，请核对路径');
    throw e;
  });
  assert(info.isFile(),period+'请使用实际表格文件，不支持目录或符号链接');
  return info;
}
const readExcel=async bytes=>readTableWorkbook(bytes,(await loadArtifact()).SpreadsheetFile);
async function table(file,sheet,period,keys,fields,chosenHeader){
  const engine=excel(file)?{read:readExcel}:null;
  const parts=await inputs([file],{sheets:engine&&sheet?[sheet]:[]},engine);
  assert(parts.length===1,period+'有多张非空表，请用 '+(period==='上期'?'--sheet':'--right-sheet')+' 明确选表');
  const raw=parts[0];
  // Check only the selected page, before a custom header could hide an
  // unreadable date. Native dates and times are already calendar-aware text.
  assert(!raw.dateIssue,period+raw.dateIssue);
  const source=period+'「'+path.basename(file)+' / '+raw.name+'」';
  // Explicit header selection must not hide an existing formula warning.
  if(raw.fx)for(const [i,row] of raw.fx.entries()){
    const j=row.findIndex(Boolean);
    if(j!==-1)throw Error(source+' 的 '+letter(j+(raw.offset??0))+physicalLine(raw,i)+' 含公式，请在副本中粘贴为值再比较');
  }
  let tab;
  try{tab=withHeader(raw,chosenHeader);}
  catch(e){throw Error(period+' '+e.message,{cause:e});}
  const {data,offset=0,formatAt}=tab;
  const rowNo=i=>physicalLine(tab,i);
  const coord=(i,j)=>letter(j+offset)+rowNo(i);
  const header=Array.from(data[0],str);
  assert(header.length&&header.every(Boolean)&&new Set(header).size===header.length,
    source+' 第 '+rowNo(0)+' 行需要非空且不重复的表头');
  try{lookupUnits(tab,header);}
  catch(e){throw Error(source+' '+e.message,{cause:e});}
  const columns=new Map(header.map((k,i)=>[k,i]));
  assert(!keys.some(k=>tab.unitMarkers?.has(columns.get(k))),source+' 的原单位记录不能用作匹配键，请选择业务列');
  const partialAt=(i,j)=>{
    const calendar=tab.dateSerialAt?.(i,j);
    if(calendar)return '日期序号'+calendar;
    if(tab.isPartialUnit?.(i,j)||typeof data[i][j]==='number'&&tab.isTemporal?.(i,j))return '时间、时长或不完整日期';
  };
  const missing=[...keys,...(fields??[])].filter(k=>!columns.has(k));
  assert(!missing.length,source+' 缺少指定列「'+missing.join('、')+'」，请核对第 '+rowNo(0)+' 行表头和选表范围');
  const rows=[],skips=[],fractions=[],excludedKeys=new Map(),stateOf=statusReader(header);
  let numericKey=false;
  for(let i=1;i<data.length;i++){
    const cells=data[i];
    if(!cells.some(str))continue;
    const line=rowNo(i);
    const {excluded,held}=stateOf(cells);
    assert(!cells.slice(header.length).some(str),source+' 第 '+line+' 行超出表头列数，请检查是否错列');
    // Normalize only key fields. Preserve the same ID in row reports and cell evidence.
    let partial,percentKeys;
    const key=keys.map(k=>{
      const j=columns.get(k),v=cells[j];
      // Even 0% and 100% have integer storage values. Never treat those
      // numbers as identifiers or let them become a confirmed match.
      if(tab.isPercentage?.(i,j)){
        (percentKeys??=[]).push(k);
        return str(v);
      }
      // An Excel clock, duration or incomplete date has no safe key
      // representation. Keep the raw value solely to hold its counterpart.
      if(partialAt(i,j)){
        (partial??=[]).push(k);
        return str(v);
      }
      if(formatAt&&typeof v==='number'){
        cells[j]=zeroPadded(v,formatAt(i,j));
        if(typeof cells[j]==='number')numericKey=true;
      }
      return str(cells[j]);
    });
    if(excluded){
      skips.push([period,line,...key,'来源状态为「'+excluded+'」']);
      // An excluded copy never competes with an active one. Only use this
      // evidence to prevent a false addition/deletion if no active row exists.
      if(key.every(Boolean))excludedKeys.set(JSON.stringify(key),period+'第 '+line+' 行为「'+excluded+'」');
      continue;
    }
    const repeated=header.every((k,j)=>k===str(cells[j]));
    if(!held&&(repeated||summaryLabel.test(str(cells[0]))||key.some(k=>summaryLabel.test(k)))){
      skips.push([period,line,...key,repeated?'重复表头':'首列或关键列为汇总标签']);
      continue;
    }
    for(const k of keys){
      if(partial?.includes(k)||percentKeys?.includes(k))continue;
      const j=columns.get(k),v=cells[j];
      const invalid=typeof v==='number'&&(!Number.isSafeInteger(v)||Math.abs(v)>=1e15);
      const scientific=/^[+-]?\d+(?:\.\d+)?e[+-]\d+$/i.test(str(v));
      if(!invalid&&!scientific)continue;
      // A raw decimal that exactly coincides with a percent key on the
      // opposite side belongs in the same review group. Otherwise stop.
      if(scientific||!Number.isFinite(v)||Number.isInteger(v)||Math.abs(v)>=1e15||!key.every(Boolean))
        throw precisionError(source,coord(i,j));
      fractions.push({key,field:k,cell:coord(i,j)});
    }
    rows.push({period,line,cells,key,held,partial,percentKeys,index:i});
  }
  // Different marker suffixes and JSON order are not business changes.
  const visible=header.filter((k,j)=>!tab.unitMarkers?.has(j)||fields?.includes(k));
  return {header:visible,headerLine:rowNo(0),columns,rows,skips,fractions,excludedKeys,source,numericKey,
    partialAt,recordedPartial:tab.isPartialUnit,
    percentages:tab.percentages,isPercentage:tab.isPercentage,
    nativeDates:tab.nativeDates,col:k=>letter(columns.get(k)+offset)};
}
function structure(left,right,keys,fields){
  const a=left.header,b=right.header;
  const xNames=new Set(a),yNames=new Set(b);
  const common=a.filter(k=>yNames.has(k));
  const other=b.filter(k=>xNames.has(k));
  const added=b.filter(k=>!xNames.has(k)),removed=a.filter(k=>!yNames.has(k));
  const reordered=common.some((k,i)=>k!==other[i]);
  const compare=fields??common.filter(k=>!keys.includes(k));
  const warnings=[];
  if(added.length)warnings.push('本期新增列「'+added.join('、')+'」');
  if(removed.length)warnings.push('本期缺少列「'+removed.join('、')+'」');
  if(reordered)warnings.push('两期共有列顺序不同，已按列名对应');
  if(!compare.length)warnings.push('没有可比较的共有非关键列，仅核对关键值是否出现');
  if(left.numericKey||right.numericKey)warnings.push('部分数字关键值按原值匹配，仅纯零整数格式可保留前导零，请核对原始编号');
  const schema=[['字段','上期列','本期列','使用范围']];
  const selected=new Set(compare);
  for(const k of [...a,...added]){
    const x=xNames.has(k),y=yNames.has(k);
    schema.push([k,x?left.col(k):'',y?right.col(k):'',
      keys.includes(k)?'匹配键':!x?'仅本期':!y?'仅上期':selected.has(k)?'比较':'未选取']);
  }
  return {compare,schema,warnings,addedColumns:added,removedColumns:removed,reordered};
}
function compareRows(left,right,keys,compare,fields){
  const reserved=new Set(['变化','变动字段','上期行号','本期行号','期间','原行号','复核说明','跳过原因','字段','上期值','本期值','上期单元格','本期单元格']);
  const titles=keys.map(k=>{
    while(reserved.has(safe(k)))k='关键列·'+k;
    reserved.add(safe(k));
    return k;
  });
  const rows=[['变化',...titles,'变动字段','上期行号','本期行号']];
  const issues=[['期间','原行号',...titles,'复核说明']];
  const groups=new Map(),changes=[],units=new Map(),partialUnits=new Map();
  const checkPercent=left.percentages||right.percentages;
  const percentPeers=left.fractions.length||right.fractions.length?[new Set(),new Set()]:null;
  const stats={added:0,removed:0,modified:0,unchanged:0,changedCells:0};
  const hold=(row,reason)=>issues.push([row.period,row.line,...row.key,reason]);
  const dateIssue=row=>row.period+'第 '+row.line+' 行关键列「'+row.partial.join('、')+'」含日期序号、时间、时长或不完整日期，请确认匹配值';
  const percentIssue=row=>row.period+'第 '+row.line+' 行关键列「'+row.percentKeys.join('、')+'」为百分比格式，请改用稳定编号';
  for(const [side,part] of [left,right].entries())for(const row of part.rows){
    const missing=keys.filter((k,i)=>!row.key[i]);
    if(missing.length){
      hold(row,'关键列为空「'+missing.join('、')+'」'+(row.held?'，来源状态为「'+row.held+'」':'')+
        (row.partial?'，'+dateIssue(row):'')+(row.percentKeys?'，'+percentIssue(row):''));
      continue;
    }
    if(percentPeers&&row.percentKeys)for(const field of row.percentKeys)percentPeers[side].add(JSON.stringify([row.key,field]));
    const id=JSON.stringify(row.key);
    if(!groups.has(id))groups.set(id,[[],[]]);
    groups.get(id)[side].push(row);
  }
  if(percentPeers)for(const [side,part] of [left,right].entries()){
    for(const {key,field,cell} of part.fractions){
      if(!percentPeers[1-side].has(JSON.stringify([key,field])))throw precisionError(part.source,cell);
    }
  }
  const addedFields=fields?[...keys,...fields]:right.header;
  const removedFields=fields?[...keys,...fields]:left.header;
  const value=(part,row,k)=>row?text(row.cells[part.columns.get(k)]):'';
  for(const [id,[before,after]] of groups){
    const pending=before.find(row=>row.held)??after.find(row=>row.held);
    const partial=before.find(row=>row.partial)??after.find(row=>row.partial);
    const percent=before.find(row=>row.percentKeys)??after.find(row=>row.percentKeys);
    const excluded=!before.length?left.excludedKeys.get(id):!after.length?right.excludedKeys.get(id):null;
    const reasons=[];
    if(pending)reasons.push(pending.period+'第 '+pending.line+' 行为「'+pending.held+'」');
    if(partial)reasons.push(dateIssue(partial));
    if(percent)reasons.push(percentIssue(percent));
    if(excluded)reasons.push(excluded+'，该期没有可比的同键明细');
    if(before.length>1||after.length>1)reasons.push('关键值重复，上期 '+before.length+' 行，本期 '+after.length+' 行');
    if(reasons.length){
      const reason=reasons.join('，')+'，同键明细暂缓匹配';
      for(const row of [...before,...after])hold(row,row.held&&row!==pending?'本行来源为「'+row.held+'」，'+reason:reason);
      continue;
    }
    const a=before[0],b=after[0],key=(a??b).key;
    let action,changed;
    if(!a){action='新增';stats.added++;changed=addedFields;}
    else if(!b){action='删除';stats.removed++;changed=removedFields;}
    else{
      changed=compare.filter(k=>{
        // Only uniquely matched rows and requested fields are comparable.
        // A style change is important evidence, not a value change.
        if(checkPercent){
          const was=!!left.isPercentage?.(a.index,left.columns.get(k));
          const now=!!right.isPercentage?.(b.index,right.columns.get(k));
          if(was!==now){
            if(!units.has(k))units.set(k,{before:0,after:0,example:'上期 '+left.col(k)+a.line+'、本期 '+right.col(k)+b.line});
            units.get(k)[was?'before':'after']++;
          }
        }
        if(left.recordedPartial?.(a.index,left.columns.get(k))||right.recordedPartial?.(b.index,right.columns.get(k))){
          const was=left.partialAt(a.index,left.columns.get(k));
          const now=right.partialAt(b.index,right.columns.get(k));
          if(was!==now){
            if(!partialUnits.has(k))partialUnits.set(k,{count:0,example:
              '上期 '+left.col(k)+a.line+' '+(was??'无此标记')+'、本期 '+right.col(k)+b.line+' '+(now??'无此标记')});
            partialUnits.get(k).count++;
          }
        }
        return value(left,a,k)!==value(right,b,k);
      });
      if(!changed.length){stats.unchanged++;continue;}
      action='修改';stats.modified++;stats.changedCells+=changed.length;
    }
    rows.push([action,...key,a&&b?changed.join('、'):'整行',a?.line??'',b?.line??'']);
    changes.push({action,key,changed,a,b});
  }
  function* cells(){
    yield ['变化',...titles,'字段','上期值','本期值','上期单元格','本期单元格'];
    for(const {action,key,changed,a,b} of changes)for(const k of changed){
      yield [action,...key,k,value(left,a,k),value(right,b,k),a?left.col(k)+a.line:'',b?right.col(k)+b.line:''];
    }
  }
  const skipped=[['期间','原行号',...titles,'跳过原因'],...left.skips,...right.skips];
  return {rows,issues,cells,skipped,stats,units,partialUnits};
}
function unitWarning(units){
  const examples=[];
  let count=0;
  for(const [name,{before,after,example}] of units){
    count+=before+after;
    if(examples.length<5){
      const direction=[before&&'仅上期 '+before+' 格',after&&'仅本期 '+after+' 格'].filter(Boolean).join('、');
      examples.push('「'+name+'」'+direction+'（如'+example+'）');
    }
  }
  return '两期有 '+units.size+' 列共 '+count+' 格百分比格式不一致，'+examples.join('，')+
    (units.size>examples.length?'等':'')+'。仍按底层数值比较，请核实两期单位。';
}
// Quote dangerous text, including full-width operators hidden behind formatting marks.
function safe(v){
  if(typeof v!=='string')return v;
  const normal=v.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+/u,'');
  return /^[=+@-]/.test(normal)?"'"+v:v;
}
async function saveCsv(file,rows){
  const handle=await fs.open(file,'wx',0o600);
  try{
    let batch=[],first=true;
    async function flush(){
      const data=writeCsv(batch);
      await handle.writeFile(first?data:data.slice(1),'utf8');
      first=false;batch=[];
    }
    for(const row of rows){
      batch.push(row.map(safe));
      if(batch.length===500)await flush();
    }
    if(batch.length)await flush();
  }finally{await handle.close();}
}
async function publish(dir,files,note){
  const parent=path.dirname(dir);
  await fs.mkdir(parent,{recursive:true});
  const temp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    for(const [name,rows] of files)await saveCsv(path.join(temp,name),rows);
    await fs.writeFile(path.join(temp,'对比说明.txt'),note,{mode:0o600,flag:'wx'});
    await fs.mkdir(dir,{mode:0o700});
    for(const name of await fs.readdir(temp))await fs.copyFile(path.join(temp,name),path.join(dir,name),fs.constants.COPYFILE_EXCL);
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
export async function diff(args){
  const {files,output,sheets,headers,keys,fields,dryRun}=options(args);
  const [a,b]=await Promise.all([fileInfo(files[0],'上期'),fileInfo(files[1],'本期')]);
  const twoSheets=files.every(excel)&&sheets.every(Boolean)&&sheets[0]!==sheets[1];
  assert(a.ino!==b.ino||a.dev!==b.dev||twoSheets,'请分别选择上期和本期文件。同一工作簿请用 --sheet 和 --right-sheet 指定两张不同的工作表');
  const existing=await fs.lstat(output).catch(e=>{if(e.code!=='ENOENT')throw e;});
  assert(!existing,'输出目录已存在，请另选一个新目录');
  const left=await table(files[0],sheets[0],'上期',keys,fields,headers[0]);
  const right=await table(files[1],sheets[1],'本期',keys,fields,headers[1]);
  const {compare,schema,warnings,...shape}=structure(left,right,keys,fields);
  const {rows,issues,cells,skipped,stats,units,partialUnits}=compareRows(left,right,keys,compare,fields);
  if(units.size)warnings.push(unitWarning(units));
  if(partialUnits.size)warnings.push('两期有 '+partialUnits.size+' 列日期或时间单位不一致，'+
    [...partialUnits].slice(0,5).map(([k,x])=>'「'+k+'」'+x.count+' 格（如'+x.example+'）').join('，')+
    '。仍按底层数值比较，请核实日期系统和时间单位。');
  const review=issues.length-1,excluded=skipped.length-1;
  if(review)warnings.unshift('存在来源状态或匹配键异常，请先查看待复核记录，再判断新增和删除');
  const total=left.rows.length+right.rows.length+excluded;
  const summary='新增 '+stats.added+' 条，删除 '+stats.removed+' 条，修改 '+stats.modified+' 条（'+stats.changedCells+
    ' 格），未变 '+stats.unchanged+' 条。待复核 '+review+' 行，跳过 '+excluded+' 行。'+(warnings.length?'另有 '+warnings.length+' 项提示。':'');
  const result={total,accepted:total-review-excluded,review,skipped:excluded,summary,preview:rows.slice(0,6),
    header:left.headerLine,rightHeader:right.headerLine,
    ...calendarSummary({上期:left,本期:right}),
    ...percentageSummary({上期:left,本期:right}),
    issues:issues.slice(0,6),warnings,...stats,...shape,keys,fields:compare,output,dryRun};
  if(dryRun)return result;
  const note=[summary,'',left.source+'，表头在第 '+left.headerLine+' 行',right.source+'，表头在第 '+right.headerLine+' 行',
    ...(result.calendarNote?[result.calendarNote]:[]),
    ...(result.percentageNote?[result.percentageNote]:[]),
    '匹配键为 '+keys.join('、'),'核对字段为 '+(compare.join('、')||'仅核对关键值'),
    ...warnings,'','先检查待复核和跳过记录。来源待复核或重复键时整组暂缓，一期仅有已排除行时不推断增删。变化清单按关键值计数，复核与跳过按原始行数计数。',
    '新增和删除表示关键值仅在一期出现。改号会表现为一条删除和一条新增，请对照原件核查。',
    '单元格变化保留两期位置。修改只列有变化的格子，新增和删除列出整行或所选字段与关键列。',
    '关键值忽略首尾空白。XLSX 中非负整数关键值按 0000 等纯零格式补齐前导零。',
    '比较字段按文本逐格核对。普通数字按原值比较，颜色和批注不参与比较。',
    '请将编号作为文本导入 CSV，避免软件自动丢失前导零或长数字精度。疑似公式的文字已加单引号。',
    '结果包含原始数据，仅供授权人员核查。原件未修改。',''].join('\n');
  await publish(output,[['变化清单.csv',rows],['单元格变化.csv',cells()],['字段对照.csv',schema],
    ['待复核.csv',issues],['已跳过.csv',skipped]],note);
  return result;
}
