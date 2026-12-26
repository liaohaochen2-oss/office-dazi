// Align by trimmed column labels. A key is a uniqueness check, never a join.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {str} from './core.mjs';
import {inputs,safeName,writeCsv} from './io.mjs';
import {headerRow,physicalLine,withHeader} from './header.mjs';
import {lookupUnits,statusReader} from './row-status.mjs';
import {loadArtifact} from './platform.mjs';
import {calendarSummary,percentageSummary,readTableWorkbook,zeroPadded} from './workbook.mjs';
import {workbookCalendar} from './xlsx-calendar.mjs';

const usage='用法 combine 表1 [表2 ...] 新目录 [--by 部门] [--key 工号] [--sheet 表名] [--header N] [--dry-run]。全部输入表共用原表第 N 行作为表头';
const hasData=row=>row.some(v=>str(v)!=='');
const exists=f=>fs.lstat(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
const literal=v=>typeof v==='string'&&v.startsWith('=')?"'"+v:v;
const suffixes=['.csv','.tsv','.xlsx'];

function parse(args){
  const text={type:'string'};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{
      by:text,key:text,sheet:text,header:{type:'string',multiple:true},'dry-run':{type:'boolean'}
    }});
  }catch{throw Error('参数有误。'+usage);}
  const {values:o,positionals:p}=parsed;
  assert(!o.header||o.header.length===1,'--header 请只填写一次，所有输入表共用同一表头行号');
  const header=o.header?.[0];
  headerRow(header);
  for(const [k,label] of [['by','拆分列名'],['key','唯一键列名'],['sheet','工作表名']]){
    if(o[k]!==undefined)assert(str(o[k]),'请在 --'+k+' 后填写'+label);
  }
  assert(p.length>=2&&p.every(f=>str(f)),'请提供输入表格和一个新的结果目录。'+usage);
  const output=path.resolve(p.pop()),files=p.map(f=>path.resolve(f));
  assert(files.length<=100,'每次最多选择 100 份表格，请分批处理');
  assert(files.length>1||o.by,'合并至少需要两份表格。只选一份时，请用 --by 指定拆分列，例如 --by 部门');
  return {files,output,key:str(o.key),by:str(o.by),sheet:o.sheet,header,dryRun:!!o['dry-run']};
}

const readExcel=async bytes=>readTableWorkbook(bytes,(await loadArtifact()).SpreadsheetFile);
async function source(file,sheet,seen){
  const name=path.basename(file),ext=path.extname(file).toLowerCase();
  assert(suffixes.includes(ext),name+' 格式不支持，请另存为 .xlsx、.csv 或 .tsv');
  const stat=await fs.lstat(file,{bigint:true}).catch(e=>{
    if(e.code==='ENOENT')throw Error('找不到「'+name+'」，请确认文件是否已移走');
    throw e;
  });
  assert(stat.isFile(),name+' 需要是普通表格文件，请勿选择文件夹或链接');
  const identity=stat.ino?stat.dev+'-'+stat.ino:await fs.realpath(file);
  assert(!seen.has(identity),'重复选择了「'+name+'」，请移除多余的一份');
  seen.add(identity);
  const sheets=ext==='.xlsx'&&sheet?[sheet]:[];
  let parts;
  try{parts=await inputs([file],{sheets},{read:readExcel});}
  catch(e){
    if(/缺少指定工作表|请设置 DAZI_NODE_HOME|没有选中的非空表|编码|数据区域过大|CSV 引号|临时文件|无法确认 Excel 日期/.test(e.message))
      throw Error(e.message.includes(name)?e.message:name+'，'+e.message);
    throw Error('无法读取「'+name+'」，请检查文件是否损坏、加密或被占用，再另存为副本重试');
  }
  assert(parts.length===1,name+' 有多张非空工作表，请用 --sheet 指定其中一张。可选 '+parts.map(p=>p.name).join('、'));
  assert(!parts[0].dateIssue,name+'，'+parts[0].dateIssue);
  return parts[0];
}
export function columnsOf(tab,explicit=false){
  const first=explicit?0:tab.data.findIndex(hasData);
  let i=first;
  const title=tab.data[i].map(str).filter(Boolean);
  // A standalone report title can precede the header. Never skip a plausible
  // multi-column header to find a row that looks more like business data.
  if(!explicit&&title.length===1&&/(?:清单|花名册|明细表|登记表|统计表|汇总表|报表|日报|月报|名单)$/.test(title[0])){
    const next=tab.data.findIndex((r,n)=>n>first&&hasData(r));
    if(next>0&&tab.data[next].filter(v=>str(v)).length>1)i=next;
  }
  const fields=tab.data[i].map(str);
  while(fields.length&&!fields.at(-1))fields.pop();
  const seen=new Set();
  for(const [j,k] of fields.entries()){
    const where=tab.source+' 第 '+physicalLine(tab,i)+' 行';
    const column='第 '+((tab.offset??0)+j+1)+' 列';
    assert(k,where+column+'没有列名，请补齐表头');
    assert(!tab.fx?.[i]?.[j]&&!k.startsWith('='),where+'的表头含公式，请用固定列名');
    assert(!seen.has(k),where+(explicit?column+'的列名':'的「'+k+'」')+'重复，请将同名列改成不同名称');
    seen.add(k);
  }
  return {fields,start:i+1,hasTitle:i!==first};
}

// Only these clock/duration formats display the same value under both
// date systems. A standalone "mm" can mean a month, not minutes.
function clockFormat(fmt){
  if(typeof fmt!=='string')return false;
  const code=fmt.trim().toLowerCase().replace(/;@$/,'')
    .replace(/^\[\$-(?:[0-9a-f]{3,4}|[a-z]{2,3}-[a-z]{2})\]/,'')
    .replace(/"([时分秒：:])"|\\([时分秒：:])/g,'$1$2')
    .replace(/[时分：]/g,':').replace(/[秒:]$/,'');
  return /^(?:hh?|\[hh?\])(?::mm?(?::ss?(?:\.0{1,3})?)?)?(?:\s*(?:am\/pm|a\/p))?$/.test(code)||
    /^(?:(?:mm?|\[mm?\]):)?(?:ss?|\[ss?\])(?:\.0{1,3})?$/.test(code)||/^\[mm?\]$/.test(code);
}

function rowOf(tab,i,info,opts){
  const {fields,source}=info,cells=tab.data[i],line=physicalLine(tab,i);
  assert(!hasData(cells.slice(fields.length)),tab.source+' 第 '+line+' 行有数据超出表头，请补齐列名，避免遗漏');
  const errors=new Set(),values=new Map(),formats=new Map();
  let serials,rateFields,uncertainKey=false;
  const repeated=fields.length>1&&fields.every((k,j)=>str(cells[j])===k);
  const subtotal=/^(?:合计|小计|总计|汇总)[:：]?$/.test(str(cells.find(v=>str(v))));
  for(const [j,k] of fields.entries()){
    let v=cells[j]??'';
    // A CSV marker carries exactly the same unit risk as an Excel format,
    // although the underlying CSV field is a string. Complete native dates
    // have already been converted to comparable ISO text by the reader.
    const rate=tab.isPercentage?.(i,j);
    const temporal=tab.isPartialUnit?.(i,j)||typeof v==='number'&&tab.isTemporal?.(i,j);
    if((rate||temporal)&&(k===opts.key||k===opts.by)){
      const epoch=tab.dateSerialAt?.(i,j);
      const kind=rate?'百分比':epoch?'日期序号'+epoch:'时间、时长或不完整日期';
      errors.add('「'+k+'」为'+kind+'，请核实后转为统一文本再查重或拆分');
      if(k===opts.key)uncertainKey=true;
    }
    if(tab.fx?.[i]?.[j]||typeof v==='string'&&/^\s*=/.test(v)){
      errors.add('「'+k+'」含公式，请在副本粘贴为值');
    }else if(typeof v==='number'){
      let fmt=tab.formatAt?.(i,j);
      if(info.nativeRate?.(i,j)){
        assert(typeof fmt==='string'&&fmt.includes('%'),tab.source+' 第 '+line+' 行「'+k+'」的百分比格式无法读取，请核对原表');
        (rateFields??=new Set()).add(k);
      }else if(temporal&&tab.nativeDates?.calendar==='1904'&&!clockFormat(fmt)){
        fmt=undefined;
        info.clearedFormats++;
      }
      v=zeroPadded(v,fmt);
      if(typeof v==='number'&&fmt&&fmt!=='General')formats.set(k,fmt);
      if(Math.abs(cells[j])>=1e15&&Number.isInteger(cells[j])){
        errors.add('「'+k+'」为长数字，请核对原始文本和精度');
        if(!rate)v=String(cells[j]);
      }
    }else if(tab.nativeAt){
      // Keep the comparable text in values. Preserve the native Excel type
      // separately, keyed by field name because source column orders vary.
      const native=tab.nativeAt(i,j);
      if(native){
        (serials??=new Map()).set(k,native.serial);
        formats.set(k,native.format);
      }
    }
    values.set(k,v);
  }
  const key=str(values.get(opts.key)),group=str(values.get(opts.by));
  if(opts.key&&!key)errors.add('「'+opts.key+'」为空，无法检查重号');
  if(opts.by&&!group)errors.add('「'+opts.by+'」为空，无法拆分');
  const {excluded,held}=info.stateOf(cells);
  if(held)errors.add('来源状态为「'+held+'」');
  const skip=excluded?excluded:repeated?'重复表头':subtotal?'汇总行':'';
  return {values,formats,serials,rateFields,source,line,errors,skip,key:uncertainKey?'':key,group};
}

// Alignment may separate a lookup marker from its four trace columns, or
// place a generated marker under an unrelated business field of the same
// name. Move just those markers into collision-free signed columns.
function alignMarkers(columns,markers,rows,warnings){
  if(![...markers.values()].some(names=>names.size))return;
  const header=[...columns],probe={data:[]};
  lookupUnits(probe,header);
  const business=new Set(),moves=new Map();
  for(const [source,names] of markers)for(const k of source.fields)if(!names.has(k))business.add(k);
  let suffix=1;
  for(const names of markers.values())for(const k of names){
    if(moves.has(k))continue;
    const lookup=k.startsWith('补列_');
    if(!business.has(k)&&(!lookup||probe.unitMarkers.has(header.indexOf(k))))continue;
    let target;
    do{target='清洗_原单位'+(suffix===1?'':'_'+suffix);suffix++;}while(columns.has(target));
    columns.add(target);
    moves.set(k,{lookup,target});
    // Put a namesake business column behind the new signed column. If it
    // stayed immediately after the trace, its contents would be read as JSON.
    columns.delete(k);
    if(business.has(k))columns.add(k);
  }
  warnings.push((moves.size?'部分原单位列遇到重名或位置变化，已另列保存。':'')+
    '已保留原单位记录。比例、时长和日期序号可能显示为底层数值，继续处理时请保留单位列。');
  if(!moves.size)return;
  for(const r of rows)for(const k of markers.get(r.source)){
    const move=moves.get(k);
    if(!move)continue;
    const raw=r.values.get(k);
    // lookupUnits already checked each non-empty record, except repeated
    // headers, which are retained in the excluded file as labels.
    const signed=move.lookup&&str(raw)&&str(raw)!==k?
      JSON.stringify({办公搭子:'清洗/v1',...JSON.parse(str(raw))}):raw;
    r.values.delete(k);
    r.values.set(move.target,signed);
  }
}

async function collect(opts){
  const {files,key,by,sheet}=opts;
  const names=files.map(f=>path.basename(f));
  const numbered=new Set(names).size!==files.length;
  const rows=[],sources=[],columns=new Set(),seen=new Set(),warnings=[];
  const markers=new Map();
  for(const [n,file] of files.entries()){
    const tab=withHeader(await source(file,sheet,seen),opts.header);
    const {fields,start,hasTitle}=columnsOf(tab,opts.header!==undefined),stateOf=statusReader(fields);
    const label=numbered?(n+1)+'-'+names[n]:names[n];
    const nativeRate=tab.isPercentage;
    try{lookupUnits(tab,fields,start-1);}
    catch(e){throw Error(label+' '+e.message,{cause:e});}
    const sourceInfo={name:label,sheet:tab.name,header:physicalLine(tab,start-1),fields,count:0};
    const markerNames=new Set([...tab.unitMarkers].map(j=>fields[j]));
    markers.set(sourceInfo,markerNames);
    assert(!markerNames.has(key)&&!markerNames.has(by),label+' 的原单位记录不能用于查重或拆分，请选择业务列');
    if(tab.nativeDates)sourceInfo.nativeDates=tab.nativeDates;
    if(tab.percentages)sourceInfo.percentages=tab.percentages;
    if(hasTitle)warnings.push(label+' 跳过了标题，使用第 '+sourceInfo.header+' 行作为表头');
    sources.push(sourceInfo);
    for(const k of fields)columns.add(k);
    const info={fields,source:sourceInfo,stateOf,clearedFormats:0,nativeRate};
    for(let i=start;i<tab.data.length;i++){
      if(!hasData(tab.data[i]))continue;
      rows.push(rowOf(tab,i,info,opts));
      sourceInfo.count++;
    }
    if(info.clearedFormats)warnings.push(label+' 使用 1904 日期系统，有 '+info.clearedFormats+
      ' 格无法确认完整日期。为避免显示错误年月，输出保留底层数字并移除不确定的日期格式，请核对原表。');
    if(!sourceInfo.count)warnings.push(label+' 只有表头，没有明细');
  }
  const chosen=opts.header===undefined?'':'第 '+sources[0].header+' 行';
  assert(rows.length,(chosen?'选用'+chosen+'后，':'')+'所选表格只有表头或空行，请选择包含明细的表格');
  for(const k of [by,key].filter(Boolean)){
    // A manually selected data row may contain private values, not labels.
    if(!columns.has(k))throw Error('找不到「'+k+'」列。请核对'+(chosen?
      chosen+'是否为表头，各表应使用同一行号':'首行列名，可用 '+[...columns].slice(0,20).join('、')));
    const absent=sources.filter(s=>!s.fields.includes(k));
    if(absent.length)warnings.push(absent.map(s=>s.name).join('、')+' '+chosen+'缺少「'+k+'」列，相关明细已暂停计入');
  }
  if(sources.some(s=>s.fields.length!==columns.size))warnings.push('各表列名不同，已保留所有列，缺少的字段留空。请检查同义列和金额单位。');
  alignMarkers(columns,markers,rows,warnings);
  if(key){
    const first=new Map();
    for(const row of rows){
      if(row.skip||!row.key)continue;
      if(first.has(row.key)){
        const issue='「'+key+'」重复，请核对同一编号的全部记录';
        first.get(row.key).errors.add(issue);
        row.errors.add(issue);
      }else first.set(row.key,row);
    }
  }
  return {rows,sources,columns:[...columns],warnings};
}
function arrange(data,opts){
  const {rows,sources,columns,warnings}=data;
  const accepted=[],review=[],skipped=[],groups=new Map();
  for(const r of rows){
    if(r.skip){skipped.push(r);continue;}
    if(r.errors.size){review.push(r);continue;}
    accepted.push(r);
    if(opts.by){
      if(!groups.has(r.group))groups.set(r.group,[]);
      groups.get(r.group).push(r);
    }
  }
  const reserved=new Set(columns);
  function label(k){
    while(reserved.has(k))k+='_';
    reserved.add(k);
    return k;
  }
  const head=[...columns,...['来源文件','来源工作表','原行号'].map(label)];
  const reason=label('核对说明');
  const table=(list,issues=false,limit=list.length)=>[
    issues?[...head,reason]:head,
    ...list.slice(0,limit).map(r=>{
      const cells=[...columns.map(k=>r.values.get(k)??''),r.source.name,r.source.sheet,r.line];
      if(issues)cells.push(r.skip||[...r.errors].join('、'));
      return cells;
    })
  ];
  const format=opts.files.some(f=>/\.xlsx$/i.test(f))?'xlsx':'csv';
  if(format==='xlsx'){
    for(const [list,extra] of [[accepted,0],[review,1],[skipped,1]]){
      if(!list.length&&extra)continue;
      const height=list.length+1,width=head.length+extra;
      assert(height<=1048576&&width<=16384,'合并后超出 Excel 的行列上限，请分批处理');
      assert(height*width<5000000,'合并结果过大，请先减少每次输入的文件数或空白列');
    }
  }
  if(review.length){
    const counts=new Map();
    for(const r of review)for(const reason of r.errors)counts.set(reason,(counts.get(reason)??0)+1);
    warnings.push('以下记录未纳入合并及分表，请打开「待复核」核对。'+[...counts].slice(0,4).map(([reason,n])=>reason+'（'+n+' 行）').join('。'));
  }
  if(skipped.length)warnings.push('重复表头和汇总行不计入明细，正式处理时另存到「已排除」。');
  const summary=sources.length+' 份表共 '+rows.length+' 行，计入 '+accepted.length+' 行'+
    (opts.by?'，拆为 '+groups.size+' 组':'')+'，待复核 '+review.length+' 行，排除 '+skipped.length+' 行。';
  const result={output:opts.output,format,dryRun:opts.dryRun,by:opts.by,key:opts.key,files:sources.length,
    total:rows.length,accepted:accepted.length,review:review.length,skipped:skipped.length,groups:groups.size,
    summary,columns,warnings,preview:table(accepted,false,5),issues:table(review,true,5),
    ...calendarSummary({合并来源:sources}),...percentageSummary({合并来源:sources})};
  if(opts.header!==undefined)result.header=sources[0].header;
  return {accepted,review,skipped,groups,table,result};
}

async function workbook(name,cells,list,columns){
  const {Workbook,SpreadsheetFile}=await loadArtifact();
  const b=Workbook.create(),s=b.worksheets.add(name);
  const size=cells[0].length;
  const area=s.getRangeByIndexes(0,0,cells.length,size);
  const serialAt=(i,j)=>list[i-1]?.serials?.get(columns[j]);
  area.values=cells.map((row,i)=>row.map((v,j)=>serialAt(i,j)??literal(v)));
  const head=s.getRangeByIndexes(0,0,1,size);
  head.format.fill=name==='待复核'?'#FFE5BF':'#CBE9E1';
  head.format.font.bold=true;
  head.format.rowHeight=26;
  const index=new Map(columns.map((k,i)=>[k,i]));
  for(const [i,r] of list.entries())for(const [k,fmt] of r.formats){
    s.getCell(i+1,index.get(k)).setNumberFormat(fmt);
  }
  const sample=cells.slice(0,120);
  for(let j=0;j<size;j++){
    const width=sample.reduce((w,r)=>Math.max(w,str(r[j]).replace(/[^\x00-\x7F]/g,'xx').length+4),14);
    s.getCell(0,j).format.columnWidth=Math.min(52,width);
  }
  if(list.length)s.freezePanes.freezeRows(1);
  const blob=await SpreadsheetFile.exportXlsx(b);
  if(list.some(r=>r.serials))assert(workbookCalendar(blob.data)==='1900',name+' 导出的日期系统与预期不符，已停止输出');
  const saved=await SpreadsheetFile.importXlsx(blob.data);
  const checked=saved.worksheets.getItemAt(0).getRangeByIndexes(0,0,cells.length,size);
  const actual=checked.values;
  assert(!checked.formulas.some(row=>row.some(Boolean)),name+' 回读发现意外公式，已停止输出');
  for(const [i,row] of cells.entries())for(const [j,v] of row.entries()){
    const got=actual[i][j],serial=serialAt(i,j);
    if(list[i-1]?.rateFields?.has(columns[j])){
      assert(got===v&&checked.getCell(i,j).format.numberFormat===list[i-1].formats.get(columns[j]),
        name+' 第 '+(i+1)+' 行第 '+(j+1)+' 列导出后百分比原值或格式发生变化，请核对原表');
      continue;
    }
    if(serial!==undefined){
      assert(Number.isFinite(got)&&Math.abs(got-serial)*86400000<0.5&&
        checked.getCell(i,j).format.numberFormat===list[i-1].formats.get(columns[j]),
        name+' 第 '+(i+1)+' 行第 '+(j+1)+' 列导出后日期或时间格式发生变化，请核对原表');
      continue;
    }
    assert(v===got||literal(v)===got||v===''&&got==null,
      name+' 第 '+(i+1)+' 行第 '+(j+1)+' 列导出后内容有变化，请核对原始值');
  }
  return blob.data;
}

async function publish(opts,data,model){
  const {output}=opts;
  const {accepted,review,skipped,groups,table,result}=model;
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(parent,'.office-dazi-combine-'));
  const manifest=[];
  try{
    const put=(f,bytes)=>fs.writeFile(path.join(tmp,f),bytes,{mode:0o600,flag:'wx'});
    async function write(base,list,name,issues=false){
      const cells=table(list,issues),file=base+'.'+result.format;
      const content=result.format==='xlsx'?await workbook(name,cells,list,data.columns):writeCsv(cells);
      await put(file,content);
      return file;
    }
    await write('合并明细',accepted,'合并明细');
    if(review.length)await write('待复核',review,'待复核',true);
    if(skipped.length)await write('已排除',skipped,'已排除',true);
    if(groups.size)await fs.mkdir(path.join(tmp,'分表'),{mode:0o700});
    for(const [label,list] of groups){
      const base='分表/'+String(manifest.length+1).padStart(3,'0')+'-'+safeName(label);
      const file=await write(base,list,'分组明细');
      manifest.push({label,file,count:list.length});
    }
    const {output:_,preview,issues,...stats}=result;
    await put('核验.json',JSON.stringify({...stats,sources:data.sources,manifest},null,2)+'\n');
    // Reserve the destination exclusively. On a collision never rename over it,
    // even when the other process just created an empty directory.
    await fs.mkdir(output,{mode:0o700});
    const moved=[];
    try{
      for(const f of await fs.readdir(tmp)){
        await fs.rename(path.join(tmp,f),path.join(output,f));
        moved.push(f);
      }
    }catch(e){
      for(const f of moved)await fs.rename(path.join(output,f),path.join(tmp,f));
      await fs.rmdir(output);
      throw e;
    }
  }finally{await fs.rm(tmp,{recursive:true,force:true});}
}

export async function combine(args){
  const opts=parse(args);
  try{
    assert(!await exists(opts.output),'结果目录已存在，请换一个新目录，已有文件不会被覆盖');
    const data=await collect(opts);
    const model=arrange(data,opts);
    if(!opts.dryRun)await publish(opts,data,model);
    return model.result;
  }catch(e){
    if(e.code==='EEXIST')throw Error('结果目录已存在，请换一个新目录重试');
    if(['EACCES','EPERM','EBUSY'].includes(e.code))throw Error('无法读写所选位置，请先关闭占用文件的程序并检查访问权限');
    if(e.code==='ENOTDIR')throw Error('路径中包含普通文件，请在文件夹下指定新的结果目录');
    if(e.code==='ENOSPC')throw Error('磁盘空间不足，请选择有足够空间的结果目录');
    throw e;
  }
}
