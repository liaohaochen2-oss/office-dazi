import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {decimal,str} from './core.mjs';
import {inputs,writeCsv} from './io.mjs';
import {loadArtifact} from './platform.mjs';
import {calendarSummary,percentageSummary,readTableWorkbook,zeroPadded} from './workbook.mjs';
import {headerRow,physicalLine,withHeader} from './header.mjs';

import {statusReader,lookupUnits} from './row-status.mjs';
const subtotal=/^(?:合计|小计|总计|汇总)[:：]?$/;
const transactionKeys=['流水号','交易流水号','银行流水号','回款流水号'];
const excel=file=>/\.xlsx$/i.test(file);
const absolute=n=>n<0n?-n:n;

// Individual inputs follow the standard parser. Use integer fen even when a
// whole batch or a single order's installments exceed the JS safe range.
function yuan(n){
  if(n==null)return null;
  const value=absolute(n).toString().padStart(3,'0');
  return (n<0n?'-':'')+value.slice(0,-2)+'.'+value.slice(-2);
}
function moneyCell(n){
  // Negative numbers must remain numeric. User-provided strings are always
  // passed through writeCsv's formula protection.
  return n!=null&&n<0n&&n>-1000000000000000n?Number(n)/100:yuan(n);
}
function idIssue(raw){
  const id=str(raw);
  if(!id)return '缺少订单号';
  if(typeof raw==='number'&&(!Number.isSafeInteger(raw)||Math.abs(raw)>=1e15))
    return '数字编号精度不可靠，请从源系统按文本重新导出';
  if(typeof raw==='boolean'||/^[=+\-@]|[\u0000-\u001f\u007f]|^\d+(?:\.\d+)?e[+-]?\d+$/i.test(id))
    return '编号含公式前缀、控制字符或疑似科学计数法，请核实原编号';
  return '';
}
const readExcel=async bytes=>readTableWorkbook(bytes,(await loadArtifact()).SpreadsheetFile);
async function source(file,label,sheet,key,amount,right,chosenHeader){
  assert(key!==amount,label+'的订单号列和金额列不能相同');
  assert(!/(?:万元|千元|美元|港元|欧元|日元|美金|角|分)[)）\]】]?$|[%％]$/u.test(amount),
    label+'的「'+amount+'」单位不适用，请先统一换算成人民币元');
  try{
    const engine=excel(file)?{read:readExcel}:null;
    const tables=await inputs([file],{sheets:engine&&sheet?[sheet]:[]},engine);
    assert(tables.length===1,'有多张非空工作表，请用 '+(right?'--right-sheet':'--sheet')+' 指定表名');
    const original=tables[0];
    assert(!original.dateIssue,original.dateIssue);
    // Header selection does not narrow the workbook formula safety check.
    if(original.fx)for(const [i,row] of original.fx.entries()){
      const j=row.findIndex(Boolean);
      if(j!==-1)throw Error('工作表「'+original.name+'」第 '+physicalLine(original,i)+' 行第 '+((original.offset??0)+j+1)+' 列含公式，请核对后在副本中粘贴为值');
    }
    const tab=withHeader(original,chosenHeader);
    const {data,name,formatAt}=tab;
    const headerLine=physicalLine(tab,0);
    const header=Array.from(data[0],str);
    assert(header.length&&header.every(Boolean)&&new Set(header).size===header.length,'第 '+headerLine+' 行需要唯一、非空的表头');
    const missing=[key,amount].filter(k=>!header.includes(k));
    assert(!missing.length,'找不到「'+missing.join('、')+'」列。请核对第 '+headerLine+' 行表头和所选工作表');
    const transaction=right?transactionKeys.find(k=>k!==key&&k!==amount&&header.includes(k)):undefined;
    const keys=header.indexOf(key),values=header.indexOf(amount),stateOf=statusReader(header),serial=header.indexOf(transaction);
    lookupUnits(tab,header);
    const rows=[];
    let rateAmount=0,timeAmount=0;
    for(let i=1;i<data.length;i++){
      const cells=data[i],line=physicalLine(tab,i);
      if(!cells.some(str))continue;
      assert(!cells.slice(header.length).some(str),'第 '+line+' 行超出表头列数，请核对分隔符和引号');
      const identifier=j=>{
        const raw=cells[j];
        if(!formatAt||typeof raw!=='number'||idIssue(raw))return raw;
        return zeroPadded(raw,formatAt(i,j));
      };
      const rawId=identifier(keys),rawAmount=cells[values],id=str(rawId);
      const {excluded,held}=stateOf(cells);
      const skip=excluded?excluded:header.every((h,j)=>h===str(cells[j]))?'重复表头':
        subtotal.test(id)||subtotal.test(str(cells.find(str)))?'汇总行':'';
      // Times, durations and partial dates may still be numeric. A clock
      // displaying 12:00, for example, must never be booked as 0.50 yuan.
      const temporal=tab.isTemporal?.(i,values)||tab.isPartialUnit?.(i,values);
      const percentAmount=tab.isPercentage?.(i,values);
      if(!skip&&percentAmount)rateAmount++;
      if(!skip&&temporal)timeAmount++;
      const cents=temporal||percentAmount?null:decimal(rawAmount,'元'),issues=[];
      const invalid=tab.isPercentage?.(i,keys)?'编号使用了百分比格式，请从原系统按文本导出真实编号':
        tab.isPartialUnit?.(i,keys)||typeof rawId==='number'&&tab.isTemporal?.(i,keys)?
        '编号使用了不完整日期、时间或时长格式，请核实原编号':idIssue(rawId);
      if(invalid)issues.push(invalid);
      if(held)issues.push('来源状态为「'+held+'」');
      if(percentAmount)issues.push('金额列使用了百分比格式，请改选以元为单位的实际金额列');
      else if(temporal)issues.push('金额列使用了日期、时间或时长格式，请核对所选列和原单元格格式');
      else if(cents===null)issues.push(str(rawAmount)?'金额无效、超出分精度或数值过大':'金额为空');
      const ref=identifier(serial),tx=str(ref);
      const percentTx=tx&&tab.isPercentage?.(i,serial);
      if(percentTx)issues.push('流水号使用了百分比格式，请从银行按文本导出真实流水号');
      else if(tx&&(tab.isPartialUnit?.(i,serial)||typeof ref==='number'&&tab.isTemporal?.(i,serial)))issues.push('流水号使用了不完整日期、时间或时长格式，请核对');
      else if(tx&&idIssue(ref))issues.push('流水号格式或精度异常');
      rows.push({id,rawId,rawAmount,line,invalid,issues,skip,tx,percentTx,fen:cents===null?null:BigInt(cents)});
    }
    const meta={file:path.basename(file),sheet:name,header:headerLine,key,amount,transaction,rows:rows.length};
    if(tab.nativeDates)meta.nativeDates=tab.nativeDates;
    if(tab.percentages)meta.percentages=tab.percentages;
    if(rateAmount)meta.rateAmount=rateAmount;
    if(timeAmount)meta.timeAmount=timeAmount;
    return {meta,rows,nativeDates:tab.nativeDates,percentages:tab.percentages};
  }catch(e){
    const message=/[\u4e00-\u9fff]/.test(e.message)?e.message:'无法读取，请检查格式、文件权限和是否加密';
    throw Error(label+'「'+path.basename(file)+'」'+message,{cause:e});
  }
}

function groupRows(left,right){
  const byId=new Map(),items=[],tx=new Map();
  // A duplicate bank reference can affect several orders. Mark all of them.
  for(const row of right){
    // A 100% cell is not transaction number "1".
    if(row.skip||!row.tx||row.percentTx)continue;
    if(!tx.has(row.tx))tx.set(row.tx,[]);
    tx.get(row.tx).push(row);
  }
  for(const list of tx.values())if(list.length>1)for(const row of list)row.issues.push('流水号重复');
  let skipped=0;
  for(const [side,rows] of [['orders',left],['payments',right]]){
    for(const row of rows){
      if(row.skip){skipped++;continue;}
      let item=row.invalid?null:byId.get(row.id);
      if(!item){
        item={no:items.length+1,id:row.id,orders:[],payments:[]};
        items.push(item);
        if(!row.invalid)byId.set(row.id,item);
      }
      item[side].push(row);
      row.no=item.no;
    }
  }
  return {items,skipped};
}
function evaluate(item){
  const {orders,payments}=item;
  const invalid=orders[0]?.invalid||payments[0]?.invalid;
  const reasons=new Set();
  if(invalid)reasons.add(item.id?'编号异常':'缺少订单号');
  if(orders.length>1)reasons.add('订单号重复');
  if(!invalid&&!orders.length)reasons.add('缺少订单');
  if(!invalid&&!payments.length)reasons.add('缺少回款');
  for(const rows of [orders,payments]){
    for(const r of rows){
      if(r.fen===null)reasons.add('金额异常');
      for(const msg of r.issues)reasons.add(msg);
    }
  }
  const due=orders.length===1&&!orders[0].issues.length?orders[0].fen:null;
  let received=null,refund=null,net=null;
  if(payments.length&&!payments.some(r=>r.issues.length)){
    received=refund=0n;
    for(const r of payments){
      if(r.fen<0n)refund-=r.fen;
      else received+=r.fen;
    }
    net=received-refund;
  }
  const delta=due===null||net===null?null:due-net;
  const status=delta===null?[...reasons][0]:delta===0n?'一致':delta>0n?'少付':'多付';
  const note=delta===null?[...reasons].join('、'):delta===0n?'':delta>0n?'核对未到账分笔及退款':'核对重复入账或超额回款';
  return {...item,due,received,refund,net,delta,status,note};
}

const compact=['核对项','订单号','对账结果','订单金额（元）','净回款（元）','差额（元）','回款笔数'];
const detailHeader=[...compact,'收款合计（元）','退款合计（元）','订单行号','回款行号','核对提示'];
function positions(rows){
  const refs=rows.slice(0,5).map(r=>r.line).join('、');
  return rows.length>5?refs+' 等 '+rows.length+' 行，详见核对明细':refs;
}
function mainRow(x){
  return [x.no,x.id,x.status,moneyCell(x.due),moneyCell(x.net),moneyCell(x.delta),x.payments.length,
    moneyCell(x.received),moneyCell(x.refund),positions(x.orders),positions(x.payments),x.note];
}
function trace(sides,items){
  const rows=[['核对项','对账结果','来源','文件名','工作表','原行号','原订单号','原金额','解析金额（元）','流水号','本行说明']];
  for(const {label,table} of sides){
    for(const row of table.rows){
      const x=items[row.no-1];
      const note=row.skip||row.issues.join('、')||(x.status==='一致'?'':x.note);
      rows.push([row.no,row.skip?'已排除':x.status,label,table.meta.file,table.meta.sheet,row.line,
        row.rawId,row.rawAmount,moneyCell(row.fen),row.tx,note]);
    }
  }
  return rows;
}
function report(result){
  const {summary,amounts,orderRows,paymentRows,counts,sources}=result;
  const unitChecks=[];
  for(const [role,source] of [['订单表',sources.orders],['回款表',sources.payments]]){
    const issues=[];
    if(source.rateAmount)issues.push(source.rateAmount+' 格百分比');
    if(source.timeAmount)issues.push(source.timeAmount+' 格日期、时间或时长');
    if(issues.length)unitChecks.push(role+'金额列含 '+issues.join('和 ')+'，相关订单未计算差额。请核对原表或改选实际金额列。');
  }
  return ['# 回款核对','',summary,'',
    '订单表 '+orderRows+' 行，回款表 '+paymentRows+' 行。扣除已排除记录后，每个订单号核对一次，空号或不可靠编号逐行隔离。',
    result.accepted?'一致订单金额合计 '+amounts.matched+' 元。':'本次没有核对一致的订单。','',
    '## 先看差异清单','',
    ...unitChecks,
    ...Object.entries(counts).map(([k,n])=>'- '+k+' '+n+' 项'),
    '','差额为订单金额减净回款。负数回款按退款处理。收款与退款分别列正数，净回款等于收款减退款。',
    '缺单、缺回款、订单重复或金额无法核实时，差额留空。差异清单按可比差额的绝对值降序排列，再列不能直接比较的项目。',
    sources.payments.transaction?'回款表按「'+sources.payments.transaction+'」检查非空流水号。重号涉及的回款整组暂停核算。':
      '回款表未识别到独立流水号。每行均视作一笔，金额相同也会累计，请核查是否重复导入。',
    '','## 追溯原始记录','',
    '订单表的表头在第 '+sources.orders.header+' 行，回款表的表头在第 '+sources.payments.header+' 行。',
    ...(result.calendarNote?[result.calendarNote]:[]),
    ...(result.percentageNote?[result.percentageNote]:[]),
    '用核对项编号在「核对明细.csv」筛选原始行，另查已排除记录。结果列出的行号最多五个，完整位置见核对明细。',
    '核实订单范围、退款和币种后再引用金额。请以文本方式导入订单号和流水号。原件保持不变，明细含业务信息，仅供内部核查。',''].join('\n');
}

export async function reconcile(args){
  const text={type:'string',multiple:true};
  const usage='用法 reconcile 订单表 回款表 新目录 --key 订单号 --amount 金额 [--header 订单表头行] [--right-header 回款表头行]';
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{
      key:text,amount:text,'right-key':text,'right-amount':text,sheet:text,'right-sheet':text,
      header:text,'right-header':text,'dry-run':{type:'boolean'}
    }});
  }catch{throw Error('参数不完整或选项拼写有误。'+usage);}
  const {positionals:files,values:o}=parsed;
  assert(files.length===3&&files.every(str)&&o.key&&o.amount,usage);
  for(const [name,value] of Object.entries(o))if(Array.isArray(value)){
    assert(value.length===1&&str(value[0]),'--'+name+' 请只填写一次，且不要留空');
    if(name==='header'||name==='right-header')headerRow(value[0]);
    o[name]=str(value[0]);
  }
  const [left,right,dir]=files;
  const output=path.resolve(dir),rightSheet=o['right-sheet']??o.sheet;
  const exists=await fs.lstat(output).catch(e=>{if(e.code!=='ENOENT')throw e;});
  assert(!exists,'输出目录已存在，请换一个新目录，已有结果不会覆盖');
  const stats=[];
  for(const [i,file] of [left,right].entries()){
    const info=await fs.lstat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
    assert(info?.isFile(),(i?'回款表':'订单表')+'不存在或不是普通文件，请检查路径并使用原始文件');
    stats.push(info);
  }
  const same=stats[0].ino&&stats[1].ino?stats[0].dev===stats[1].dev&&stats[0].ino===stats[1].ino:
    await fs.realpath(left)===await fs.realpath(right);
  if(same)
    assert(excel(left)&&excel(right)&&o.sheet&&rightSheet&&o.sheet!==rightSheet,
      '订单表与回款表不能是同一张表。使用同一本工作簿时，请分别填写不同的 --sheet 和 --right-sheet');
  const orders=await source(left,'订单表',o.sheet,o.key,o.amount,false,o.header);
  const payments=await source(right,'回款表',rightSheet,o['right-key']??o.key,o['right-amount']??o.amount,true,o['right-header']);
  assert(orders.rows.length||payments.rows.length,'两张表都没有明细，请检查工作表和表头');
  const grouped=groupRows(orders.rows,payments.rows);
  const items=grouped.items.map(evaluate),pending=[],matched=[],counts={};
  let matchedAmount=0n,short=0n,over=0n;
  for(const item of items){
    counts[item.status]=(counts[item.status]??0)+1;
    if(item.status==='一致'){matched.push(item);matchedAmount+=item.due;}
    else{
      pending.push(item);
      if(item.delta>0n)short+=item.delta;
      if(item.delta<0n)over-=item.delta;
    }
  }
  const size=x=>x.delta===null?-1n:absolute(x.delta);
  pending.sort((a,b)=>size(a)===size(b)?a.no-b.no:size(a)>size(b)?-1:1);
  const ordered=[...pending,...matched],review=pending.length,accepted=matched.length,skipped=grouped.skipped;
  const amounts={matched:yuan(matchedAmount),short:yuan(short),over:yuan(over)};
  const comparable=accepted+(counts.少付??0)+(counts.多付??0);
  const summary='一致 '+accepted+' 项，待复核 '+review+' 项'+(skipped?'，另排除 '+skipped+' 行':'')+
    (comparable?'。可比项少付 '+amounts.short+' 元，多付 '+amounts.over+' 元。':'。没有金额可比的订单，请检查来源及异常记录。');
  const preview=[compact,...ordered.slice(0,5).map(x=>[x.no,x.id.length>80?x.id.slice(0,79)+'…':x.id,
    x.status,yuan(x.due),yuan(x.net),yuan(x.delta),x.payments.length])];
  const result={total:items.length+skipped,accepted,review,skipped,summary,comparable,counts,amounts,
    ...calendarSummary({订单表:orders,回款表:payments}),
    ...percentageSummary({订单表:orders,回款表:payments}),
    header:orders.meta.header,rightHeader:payments.meta.header,
    orderRows:orders.rows.length,paymentRows:payments.rows.length,sources:{orders:orders.meta,payments:payments.meta}};
  if(result.percentageNote)result.percentageNote+='百分比不能作为金额、编号或流水号。请选用实际金额（元），编号和流水号从源系统按文本导出后重新核对。';
  if(o['dry-run'])return {...result,preview,output,dryRun:true};
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    const save=(name,content)=>fs.writeFile(path.join(tmp,name),content,{flag:'wx',mode:0o600});
    await save('对账结果.csv',writeCsv([detailHeader,...ordered.map(mainRow)]));
    await save('差异清单.csv',writeCsv([detailHeader,...pending.map(mainRow)]));
    await save('核对明细.csv',writeCsv(trace([{label:'订单表',table:orders},{label:'回款表',table:payments}],items)));
    await save('对账报告.md',report(result));
    await save('核验.json',JSON.stringify(result,null,2)+'\n');
    await fs.mkdir(output,{mode:0o700});
    for(const name of await fs.readdir(tmp))await fs.rename(path.join(tmp,name),path.join(output,name));
  }finally{await fs.rm(tmp,{recursive:true,force:true});}
  return {...result,preview,output,dryRun:false};
}
