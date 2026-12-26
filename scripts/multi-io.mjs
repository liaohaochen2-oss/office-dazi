// The learner and the replay path must see the same rectangular text tables.
// Keep physical positions separately: an embedded CSV newline is not a row.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {decimal,str} from './core.mjs';
import {decodeTable,parseCsv,writeCsv} from './io.mjs';
import {sourceTable,targetTable} from './learn.mjs';
import {physicalLine,withHeader} from './header.mjs';
import {loadArtifact} from './platform.mjs';
import {readTableWorkbook,zeroPadded} from './workbook.mjs';
import {addNative,readNative,verifyNative} from './multi-native.mjs';
import {matrixHeadings} from './multi-headings.mjs';

const maxRows=100000,maxColumns=100;
const sizeLimit='每张表最多 10 万行明细、100 列，请在副本中删去多余内容或分批处理';
const sourceLimit='请提供 1 到 6 张非空原表，成品不计入原表数量';
const workbook=ext=>ext==='.xlsx'||ext==='.xlsm';
const targetHint='同一工作簿含原表和成品时，请用 --target-sheet 明确指定成品工作表';
const fold=s=>s.trim().normalize('NFKC').toUpperCase().toLowerCase();
const label=s=>s.trim()===s&&s.length>0&&s.length<=500&&!/[\x00-\x1f]/.test(s);
const illegal=/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\p{Cs}]/u;
const exists=file=>fs.lstat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
const sameFile=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino;
const unchanged=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs;

async function describe(file){
  assert(typeof file==='string'&&file.trim()&&!file.includes('\0'),'请提供有效的表格文件路径');
  const location=path.resolve(file),name=path.basename(location),ext=path.extname(name).toLowerCase();
  assert(workbook(ext)||['.csv','.tsv'].includes(ext),'请选用 CSV、TSV 或 XLSX 格式的表格，也可选择 XLSM');
  assert(!name.startsWith('~$'),'请关闭 Excel 并选择原件，不能读取临时文件');
  const stat=await exists(location);
  assert(stat?.isFile(),name+' 不存在或不是普通文件，请直接选择原表文件');
  return {location,name,ext,stat};
}

// Open once. Refuse links, substitutions and in-place changes between the
// original selection and the last read. The caller never writes these files.
async function bytesOf({location,name,stat}){
  const changed=name+' 已发生变化，请重新选择并预演';
  const handle=await fs.open(location,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    assert(unchanged(stat,await handle.stat({bigint:true})),changed);
    const bytes=await handle.readFile();
    assert(bytes.length===Number(stat.size)&&unchanged(stat,await handle.stat({bigint:true})),changed);
    return bytes;
  }finally{await handle.close();}
}

// Reject oversized records before building a potentially very large matrix.
// Inside quoted cells doubled quotes toggle the state twice.
function textTable(bytes,name,ext){
  const text=decodeTable(bytes,name),sep=ext==='.tsv'?'\t':',';
  let quoted=false,width=1,rows=0;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"')quoted=!quoted;
    else if(!quoted&&c===sep)assert(++width<=maxColumns,sizeLimit);
    else if(!quoted&&(c==='\r'||c==='\n')){
      if(c==='\r'&&text[i+1]==='\n')i++;
      assert(++rows<=maxRows+30,sizeLimit);
      width=1;
    }
  }
  return {...parseCsv(text,sep),name:'文本'};
}

async function load(item){
  const {name,ext}=item,bytes=await bytesOf(item);
  let tabs;
  if(workbook(ext)){
    const {SpreadsheetFile}=await loadArtifact();
    try{tabs=await readTableWorkbook(bytes,SpreadsheetFile,{pivots:true});}
    catch(e){
      if(e.code==='ERR_ASSERTION')throw e;
      throw Error('无法完整读取 Excel，请检查格式、加密与文件完整性后另存为 XLSX',{cause:e});
    }
  }else tabs=[textTable(bytes,name,ext)];
  const taken=new Set();
  for(const tab of tabs){
    const key=fold(tab.name);
    assert(key&&!taken.has(key),'工作表名为空或重复，请给每张表设置不同的名称');
    taken.add(key);
    tab.source=name+' / '+tab.name;
  }
  const filled=tabs.filter(t=>t.data.some(row=>row.some(str)));
  assert(filled.length,'找不到非空工作表，请核对原文件');
  return filled;
}

export async function multiSheets(file){
  return (await load(await describe(file))).map(({name})=>({name}));
}

function readTable(tab,name,finished){
  assert(label(name),'表名过长或含首尾空格、换行或制表符，请先整理文件名和工作表名称');
  assert(!tab.dateIssue,tab.dateIssue);
  assert(tab.data.length<=maxRows+30,sizeLimit);
  if(finished&&tab.matrixSheet){
    const result=readNative(tab.matrixSheet);
    assert(result.rows.length<=maxRows&&result.headers.length<=maxColumns,sizeLimit);
    return {name,...result};
  }
  const p=finished&&tab.nativePivot;
  if(p)assert(p.count===1&&p.keys>=1&&p.keys<=3&&p.axes.length===1&&['Sum','Count','Average'].includes(p.op),
    '成品页请仅保留一张表格形式的透视表，使用 1 至 3 个行字段、1 个列字段和 1 个求和、计数或平均值指标');
  // Apply only unambiguous integer masks. Date/percentage evidence stays
  // attached to physical cells until the existing sample checks have run.
  for(const [i,row] of tab.data.entries()){
    assert(row.length<=maxColumns,sizeLimit);
    for(const [j,cell] of row.entries()){
      const at='第 '+physicalLine(tab,i)+' 行第 '+((tab.offset??0)+j+1)+' 列';
      if(typeof cell==='number'){
        assert(Number.isFinite(cell)&&Math.abs(cell)<1e15,at+'数字精度不可靠，请将长编号从原系统按文本导出');
        // Remove only binary addition noise in a pivot cache, not real
        // sub-cent amounts or identifiers in row labels.
        if(p&&i>0&&j>=p.keys&&Math.abs(cell*100-Math.round(cell*100))<1e-7)row[j]=Math.round(cell*100)/100;
        if(tab.formatAt&&Number.isSafeInteger(cell)&&cell>=0)
          row[j]=zeroPadded(cell,tab.formatAt(i,j));
      }else if(typeof cell==='string'){
        assert(!illegal.test(cell),at+'含非法控制字符，请核对原表或文本编码');
        assert(!/^#(?:DIV\/0!|REF!|N\/A|VALUE!|NAME\?|NUM!|NULL!|CALC!|SPILL!)$/i.test(cell.trim()),
          at+'含 Excel 错误值，请先修正后再试');
      }
    }
  }
  // Excel's standard pivot may have a value-caption row above the actual
  // column items. Only strip a recognizable caption, not arbitrary data.
  if(finished&&workbook(path.extname((tab.source??'').split(' / ')[0]).toLowerCase())&&tab.data.length>2){
    const lead=tab.data[0].map(str).filter(Boolean);
    if(lead.length<=2&&lead.some(x=>/^(列标签|Column Labels|Values)$/i.test(x)||p&&x===p.axes[0])&&
       !tab.fx?.[0]?.some(Boolean)&&tab.data[1].filter(str).length>=2)tab=withHeader(tab,physicalLine(tab,1));
  }
  // The legacy reader intentionally discards summary lines. The pivot's
  // bottom total is itself a verification constraint, so keep it in scope.
  if(finished&&!p)tab=matrixHeadings(tab);
  const last=tab.data.findLastIndex(r=>r.some(str));
  const grand=finished&&last>0&&/^(总计|合计|Grand Total)$/i.test(str(tab.data[last][0]))?str(tab.data[last][0]):null;
  if(grand){
    assert(!tab.fx?.[last]?.[0],'成品总计标签不能为公式');
    tab.data[last][0]='__DAZI_BOTTOM_TOTAL__';
  }
  let t;
  try{t=finished?targetTable([tab]):sourceTable([tab]);}
  catch(e){
    // The single-table tools support manual header selection. Multi-table
    // inference does not, so don't suggest switches that the CLI rejects.
    const message=e.message.replace(/请用 --(?:target-)?header 指定[^。]*/,'请将列名整理到副本首行')
      .replace('原表存在公式或异常字段，请在副本中粘贴为值再学习','原表存在异常字段或待复核记录，请先核对来源处理状态');
    throw Error(message,{cause:e});
  }
  const {names:headers,header,lines,ignored}=t;
  assert(headers.every(label),'表头列名超过 500 字或含换行、制表符，请在副本中整理为单行文字');
  assert(lines.length+ignored<=maxRows,sizeLimit);
  // Repeated headers, totals and exclusions must be disclosed. Do not drop
  // identical business records: they may be legitimate split payments.
  const kept=new Set(lines),ignoredLines=[];
  for(const [i,row] of tab.data.entries()){
    const line=physicalLine(tab,i);
    if(line>header&&!kept.has(line)&&row.some(str))ignoredLines.push(line);
  }
  assert(ignoredLines.length===ignored,'跳过行数与原表不一致，请核对表头及说明行');
  const rows=finished?t.body.map(row=>row.map(str)):t.rows.map(row=>headers.map(k=>str(row[k])));
  if(grand){
    assert(rows.at(-1)?.[0]==='__DAZI_BOTTOM_TOTAL__'&&lines.at(-1)===physicalLine(tab,last),'成品总计未能完整读取');
    rows.at(-1)[0]=grand;
  }
  return {name,headers,rows,lines,header,ignored,ignoredLines,...(tab.headerLevels?{headerLevels:tab.headerLevels}:{}),
    ...(p?{native:{keys:p.keys,op:{Sum:'sum',Count:'count',Average:'mean'}[p.op]}}:{})};
}

export async function readMulti(inputs,target,targetSheet){
  assert(Array.isArray(inputs)&&inputs.length>0&&inputs.length<=6,sourceLimit);
  if(targetSheet!==undefined){
    assert(typeof targetSheet==='string'&&targetSheet.trim(),'--target-sheet 不能为空');
    if(target===undefined){
      const books=inputs.filter(file=>/\.xls[xm]$/i.test(file));
      assert(books.length===1,'请明确指定成品文件，再用 --target-sheet 选择成品工作表');
      [target]=books;
    }
  }
  const items=[];
  for(const file of inputs){
    const item=await describe(file);
    assert(!items.some(x=>sameFile(x.stat,item.stat)||fold(x.name)===fold(item.name)),
      '原表重复或文件同名，请只选一次，并区分各文件名');
    items.push(item);
  }
  if(target!==undefined){
    const dest=await describe(target);
    const original=items.find(x=>sameFile(x.stat,dest.stat));
    if(original){
      assert(workbook(original.ext)&&workbook(dest.ext)&&original.ext===dest.ext,'原表与成品不能是同一份文本文件，请分别选择文件');
      assert(targetSheet,targetHint);
      original.target=true;
    }else items.push({...dest,target:true,onlyTarget:true});
    assert(targetSheet===undefined||workbook(dest.ext),'--target-sheet 只能用于 XLSX 或 XLSM 成品');
  }
  const result={sources:[]};
  for(const item of items){
    let tabs;
    try{tabs=await load(item);}
    catch(e){throw Error(item.name+' '+e.message,{cause:e});}
    let selected;
    if(item.target){
      if(!targetSheet)assert(tabs.length===1,'成品有多张工作表，请用 --target-sheet 指定其中一张');
      selected=targetSheet?tabs.find(t=>t.name===targetSheet):tabs[0];
      assert(selected,item.name+' 未找到指定的非空成品工作表，请核对 --target-sheet');
    }
    for(const tab of tabs){
      const isTarget=tab===selected;
      if(item.onlyTarget&&!isTarget)continue;
      if(!isTarget)assert(result.sources.length<6,sourceLimit);
      const name=workbook(item.ext)?tab.source:item.name;
      try{
        const table=readTable(tab,name,isTarget);
        if(isTarget)result.target=table;
        else result.sources.push(table);
      }catch(e){throw Error(name+' '+e.message,{cause:e});}
    }
  }
  assert(result.sources.length>=1,sourceLimit);
  for(const item of items)assert(unchanged(item.stat,await exists(item.location)),item.name+' 读取期间已变化，请重新选择');
  return result;
}

const create={flag:'wx',mode:0o600};
const unsafePrefix=/^[\s\p{Cc}\p{Cf}]*[=+@-]/u;
const escapedCsv=v=>typeof v==='string'&&unsafePrefix.test(v.normalize('NFKC'))?"'"+v:v;

// Only the inferred numeric columns may become numbers. Never guess from
// appearance; "001", long IDs and product codes must remain exact text.
function outputTable(name,headers,rows,numeric=[]){
  assert(Array.isArray(headers)&&headers.length&&headers.every(k=>typeof k==='string'&&str(k))&&
    Array.isArray(rows),name+' 缺少表头或明细');
  assert(Array.isArray(numeric)&&numeric.every(i=>Number.isInteger(i)&&i>=0&&i<headers.length),
    name+' 的数值列位置无效');
  const numbers=new Set(numeric);
  function cell(v,i,j){
    if(v===null||v==='')return '';
    const at=name+' 第 '+(i+2)+' 行第 '+(j+1)+' 列';
    assert(typeof v==='string'||typeof v==='number'&&Number.isFinite(v),at+'不是可保存的文本或数字');
    if(!numbers.has(j))return String(v);
    const n=decimal(v);
    const digits=str(v).replace(/^[¥￥]/,'').replace(/[.,+-]/g,'').replace(/^0+|0+$/g,'');
    assert(n!==null&&digits.length<=15,at+'不是可靠的数值，请核实原始数据和精度');
    return n;
  }
  return {name,numbers,headers,rows:rows.map((row,i)=>{
    assert(Array.isArray(row)&&row.length===headers.length,name+' 第 '+(i+2)+' 行列数与表头不符');
    return Array.from(row,(v,j)=>cell(v,i,j));
  })};
}

async function saveCsv(stage,{name,headers,rows}){
  const handle=await fs.open(path.join(stage,name+'.csv'),'wx',0o600);
  try{
    await handle.writeFile(writeCsv([headers.map(escapedCsv)]));
    for(let i=0;i<rows.length;i+=500){
      const batch=rows.slice(i,i+500).map(row=>row.map(escapedCsv));
      await handle.writeFile(writeCsv(batch).slice(1));
    }
  }finally{await handle.close();}
}

function addPivot(book,layout){
  const output=book.worksheets.add('可刷新透视'),source=book.worksheets.add('透视源数据');
  const {dimensions,metric,op,rows}=layout,last=dimensions.length;
  assert([...dimensions,metric,...rows.flatMap(row=>row.slice(0,last))].every(x=>typeof x==='string'&&!x.startsWith('=')&&x.length<=32767&&!illegal.test(x)),
    '透视来源含不适合 Excel 的标签，请核对或改用 CSV');
  const input=source.getRangeByIndexes(0,0,rows.length+1,last+1);
  input.values=[[...dimensions,metric],...rows];
  input.format.rowHeight=20;
  input.format.columnWidth=20;
  const head=source.getRangeByIndexes(0,0,1,last+1);
  head.format.fill='#CCEBE3';
  head.format.font.bold=true;
  source.getRangeByIndexes(1,last,rows.length,1).setNumberFormat(op==='count'?'0':'#,##0.00;[Red](#,##0.00);0.00');
  source.freezePanes.freezeRows(1);
  const pivot=output.pivotTables.add('DaziAnalysis',input,output.getRange('A1'));
  for(const dim of dimensions.slice(0,-1))pivot.rowHierarchies.add(pivot.hierarchies.getItem(dim));
  pivot.columnHierarchies.add(pivot.hierarchies.getItem(dimensions.at(-1)));
  const data=pivot.dataHierarchies.add(pivot.hierarchies.getItem(metric));
  data.summarizeBy={count:'Count',mean:'Average',sum:'Sum'}[op];
  data.name={count:'计数',mean:'平均值',sum:'求和'}[op]+' · '+metric;
  data.numberFormat=op==='count'?'#,##0':'#,##0.00;[Red](#,##0.00);0.00';
  pivot.layout.layoutType='Tabular';
  pivot.layout.subtotalLocation='Off';
  pivot.layout.repeatAllItemLabels(true);
  pivot.layout.showRowGrandTotals=layout.totalColumn;
  pivot.layout.showColumnGrandTotals=layout.totalRow;
  pivot.styleName='PivotStyleMedium9';
  pivot.refresh();
  const used=output.getUsedRange();
  if(used){
    used.format.columnWidth=19;
    used.format.rowHeight=22;
    output.getCell(0,0).format.columnWidth=26;
  }
  output.freezePanes.freezeRows(2);
}

// Excel may reorder the items. Match both axes by label, including every
// margin, so a transposed cache cannot pass just by having a correct total.
function verifyPivot(book,layout,headers,rows){
  const page=book.worksheets.getItem('可刷新透视'),src=book.worksheets.getItem('透视源数据').getUsedRange();
  const n=layout.dimensions.length-1,end=headers.length-Number(layout.totalColumn);
  assert(page.pivotTables.items.length===1,'Excel 透视表回读失败，请核实输出');
  assert(src.rowCount===layout.rows.length+1&&!src.formulas.some(r=>r.some(Boolean)),'透视源数据回读失败');
  const data=src.values;
  for(const [i,row] of layout.rows.entries())assert(row.every((v,j)=>data[i+1][j]===v),'透视源数据第 '+(i+2)+' 行回读不一致');
  const [heading,...matrix]=page.getRangeByIndexes(1,0,rows.length+1,headers.length).values;
  const order=headers.slice(n,end).map(v=>heading.indexOf(v,n));
  assert(order.every(i=>i>=n&&i<end)&&new Set(order).size===end-n,'透视列标签回读不一致');
  if(layout.totalColumn)order.push(end);
  const index=new Map(matrix.map((r,i)=>[JSON.stringify(r.slice(0,n)),i]));
  let previous=[];
  for(const [i,r] of rows.entries()){
    const tuple=r.slice(0,n).map((v,k)=>v||previous[k]);
    previous=tuple;
    const j=layout.totalRow&&i===rows.length-1?i:index.get(JSON.stringify(tuple));
    assert(j!==undefined,'透视行标签回读不一致，请核对标签大小写或改用 CSV');
    for(const [k,column] of order.entries()){
      const got=matrix[j][column],expected=r[k+n];
      const valid=got==null||got===''?expected===''||expected===0:
        expected!==''&&typeof got==='number'&&Math.abs(got-expected)<(layout.op==='mean'?0.005000001:1e-7);
      assert(valid,'可刷新透视页第 '+(j+3)+' 行第 '+(column+1)+' 列回读不一致，请核对或改用 CSV');
    }
  }
}

async function saveXlsx(stage,{name,headers,rows,numbers},native){
  const {Workbook,SpreadsheetFile}=await loadArtifact();
  const book=Workbook.create({defaultFont:'Helvetica Neue'}),sheet=book.worksheets.add(name);
  const data=[headers,...rows],cols=headers.length;
  assert(data.length<=1048576&&cols<=16384,name+' 超出 Excel 行列上限，请改用 CSV');
  const area=sheet.getRangeByIndexes(0,0,data.length,cols);
  const literal=v=>{
    if(typeof v!=='string')return v;
    assert(v.length<=32767&&!illegal.test(v),name+' 有单元格内容不适合 Excel，请改用 CSV');
    // The XLSX writer executes a leading '=' when assigning values.
    return v.startsWith('=')?"'"+v:v;
  };
  area.values=data.map(row=>row.map(literal));
  if(rows.length&&new Set(headers.map(fold)).size===cols){
    const table=sheet.tables.add(area,true,'DaziResult');
    table.style='TableStyleLight1';
    table.showFilterButton=true;
  }
  area.format.font={name:'Helvetica Neue',size:10,color:'#19364B'};
  area.format.verticalAlignment='center';
  area.format.rowHeight=20;
  const head=sheet.getRangeByIndexes(0,0,1,cols);
  head.format.fill='#D8EFEB';
  head.format.font.bold=true;
  head.format.horizontalAlignment='center';
  head.format.rowHeight=26;
  for(const [j,k] of headers.entries()){
    let width=15;
    for(const row of data.slice(0,300)){
      let size=row===headers?6:3;
      for(const c of String(row[j]))size+=c.charCodeAt(0)>127?2:1;
      width=Math.max(width,size);
    }
    sheet.getCell(0,j).format.columnWidth=Math.min(width,58);
    if(!rows.length)continue;
    const body=sheet.getRangeByIndexes(1,j,rows.length,1);
    if(!numbers.has(j))body.setNumberFormat('@');
    else if(rows.every(row=>row[j]===''||Number.isInteger(row[j]))&&/数$|数量|行号/.test(k))body.setNumberFormat('#,##0');
    else body.setNumberFormat('#,##0.00########');
  }
  sheet.freezePanes.freezeRows(1);
  if(native){
    if(native.totalRow){
      const foot=sheet.getRangeByIndexes(rows.length,0,1,cols);
      foot.format.fill='#D8EFEB';
      foot.format.font.bold=true;
    }
    if(native.metrics){
      const keys=native.dimensions.length-native.axes;
      sheet.freezePanes.freezeColumns(keys);
      for(let i=keys;i<cols;i++){
        const totals=/^(总计|合计|Grand Total)([|｜/_]| )/i.test(headers[i]);
        const c=sheet.getCell(0,i);
        c.format.fill=totals?'#123E39':Math.floor((i-keys)/native.metrics.length)%2?'#27605A':'#176559';
        c.format.font.color='#FFFFFF';
      }
      addNative(book,native);
    }else addPivot(book,native);
  }
  const file=path.join(stage,name+'.xlsx');
  const blob=await SpreadsheetFile.exportXlsx(book);
  await fs.writeFile(file,blob.data,create);
  const saved=await SpreadsheetFile.importXlsx(await fs.readFile(file));
  if(native?.metrics)verifyNative(saved,native);
  else if(native)verifyPivot(saved,native,headers,rows);
  const check=saved.worksheets.getItemAt(0).getRangeByIndexes(0,0,data.length,cols);
  assert(!check.formulas.some(row=>row.some(Boolean)),name+' 检测到意外公式，已停止导出');
  const values=check.values;
  for(const [i,row] of data.entries())for(const [j,v] of row.entries()){
    const got=values[i]?.[j]??'';
    const expected=typeof v==='string'?v.replace(/\r\n?/g,'\n'):v;
    assert(expected===got,name+' 第 '+(i+1)+' 行第 '+(j+1)+' 列回读不一致，请改用 CSV');
  }
}

async function publish(stage,output){
  // mkdir is the exclusion gate. A plain directory rename can overwrite an
  // existing empty directory. On failure only remove our own published files.
  const names=await fs.readdir(stage),moved=[];
  try{await fs.mkdir(output,{mode:0o700});}
  catch(e){
    if(e.code==='EEXIST')throw Error('输出目录已存在，请换一个新目录，已有结果不会覆盖');
    throw e;
  }
  try{
    for(const name of names){
      const from=path.join(stage,name),to=path.join(output,name);
      // Never replace a file, even if another program writes into the new
      // directory while the individual outputs are being published.
      try{await fs.link(from,to);}
      catch(e){
        if(!['EPERM','EOPNOTSUPP','ENOSYS','EXDEV'].includes(e.code))throw e;
        await fs.copyFile(from,to,constants.COPYFILE_EXCL);
      }
      moved.push({to,stat:await exists(to)});
    }
  }catch(e){
    for(const {to,stat} of moved)if(sameFile(stat,await exists(to)))await fs.unlink(to);
    await fs.rmdir(output).catch(()=>{});
    throw e;
  }
}

export async function saveMulti({out,plan,headers,rows,details,detailHeaders,summary,report,csv,numericColumns,detailNumeric,native}){
  assert(typeof out==='string'&&out.trim()&&!out.includes('\0'),'请指定一个新的输出目录');
  const output=path.resolve(out),parent=path.dirname(output);
  assert(!await exists(output),'输出目录已存在，请换一个新目录，已有结果不会覆盖');
  assert(plan&&typeof plan==='object'&&summary&&typeof summary==='object','缺少流程或核验信息');
  const text=Array.isArray(report)?report.join('\n'):report;
  assert(typeof text==='string'&&text.trim(),'缺少学习报告');
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    const write=(name,value)=>fs.writeFile(path.join(stage,name),value,create);
    const save=csv?saveCsv:saveXlsx;
    await save(stage,outputTable('处理结果',headers,rows,numericColumns),native);
    await save(stage,outputTable('明细',detailHeaders,details,detailNumeric));
    await write('流程.json',JSON.stringify(plan,null,2)+'\n');
    await write('核验.json',JSON.stringify(summary,null,2)+'\n');
    await write('学习报告.md',text.endsWith('\n')?text:text+'\n');
    await publish(stage,output);
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}
