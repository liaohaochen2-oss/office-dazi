import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {decimal,dateISO,str} from './core.mjs';
import {writeCsv} from './io.mjs';
import {cellUnit,readRows} from './platform.mjs';
import {rowStatus} from './row-status.mjs';
import {dashboard,spreadsheet} from './charts.mjs';

const names={current:'本期', previous:'上期', year:'去年同期'};
const unitNames={percentage:'百分比',date:'日期',clock:'时刻',partial:'时长或不完整日期、未转换日期序号'};
const rate=(num,base)=>num===null||!(base>0)?null:num*100/base;
const subtotal=s=>/(?:合计|总计|小计|^汇总|^全部)[:：]?$/.test(str(s).replace(/\s+/gu,''));
const amount=n=>n===null?null:n/100;
function checked(n){
  assert(Number.isSafeInteger(n)&&Math.abs(n)<1e15,'金额超出安全精度，请改用更大计量单位');
  return n;
}
function compare(current,previous,year){
  const delta=current===null||previous===null?null:checked(current-previous);
  return {current:amount(current),previous:amount(previous),year:amount(year),delta:amount(delta),
    mom:rate(delta,previous),yoy:rate(current===null||year===null?null:current-year,year)};
}

// Treat a group with incomplete figures as a unit. Counting only its good rows
// could turn a bad import into an apparent collapse in sales.
function periodTotals(period,rows,{group,value,date},issues,audit){
  const label=names[period], table=new Map(),days=new Map(),bad=new Set();
  const dateColumn=period==='current'?date:null;
  const conflicts=new Map(),unitFields=new Set();
  let unitReview=0,firstConflict;
  assert(rows.length,label+'没有明细');
  for(const key of [group,value,dateColumn].filter(Boolean))
    assert(Object.hasOwn(rows[0],key),label+'缺少列 '+key);
  const records=rows.map((raw,i)=>{
    const row=raw[Symbol.for('office-dazi.row')]??i+2;
    const metricUnit=cellUnit(raw,value);
    const dateUnit=dateColumn?cellUnit(raw,dateColumn):undefined;
    const wrongDate=dateUnit&&dateUnit!=='date';
    // A numeric storage value alone does not establish a monetary amount.
    // Blank the audit amount even for excluded rows with incompatible units.
    const key=str(raw[group]), cents=metricUnit?null:decimal(raw[value],'元');
    // The workbook reader resolves formatted dates using the file's calendar.
    // A number still present here has no confirmed date format or epoch.
    const day=dateColumn&&!wrongDate?dateISO(str(raw[dateColumn])):null;
    const errors=[];
    const {excluded,held}=rowStatus(raw);
    // A reference row is evidence, not incomplete sales for the same group.
    if(excluded||held==='参考行')return {row,key,cents,day,excluded:excluded||held};
    const groupUnit=cellUnit(raw,group);
    const wrongGroup=groupUnit&&groupUnit!=='date';
    const unitError=metricUnit||wrongDate||wrongGroup;
    if(unitError){
      // A row can have several wrong fields. Count it once, separately
      // from the other members of its suspended group.
      unitReview++;
      if(metricUnit)unitFields.add('value');
      if(wrongGroup)unitFields.add('group');
      if(wrongDate)unitFields.add('date');
      const flag=(field,unit,hint)=>{
        const reason=field+'为'+unitNames[unit]+'，'+hint;
        firstConflict??={row,reason};
        errors.push(reason);
        if(!conflicts.has(field))conflicts.set(field,new Set());
        conflicts.get(field).add(unitNames[unit]);
      };
      if(metricUnit)flag('指标列「'+value+'」',metricUnit,'不能按金额计入，请改选实际金额列');
      if(wrongDate)flag('日期列「'+dateColumn+'」',dateUnit,'请改选含完整年月日的列');
      if(wrongGroup)flag('分组列「'+group+'」',groupUnit,'请改选分组名称或编号列');
    }
    if(!key) errors.push('分组为空');
    if(held)errors.push('明细未通过来源审核（'+held+'）');
    const aggregate=subtotal(key)||subtotal(Object.values(raw).find(str))||key===group&&str(raw[value])===value;
    if(aggregate)errors.push('疑似汇总或重复表头');
    if(!metricUnit&&cents===null)errors.push('指标为空、非数值或超出两位小数');
    if(dateColumn&&!wrongDate&&!day)errors.push(typeof raw[dateColumn]==='number'?
      '日期无效，请核对原单元格的年月日格式，或填写 YYYY-MM-DD':'日期无效');
    if(errors.length&&key&&(!aggregate||unitError))bad.add(key);
    return {row,key,cents,day,errors};
  });
  let total=0,valid=0,excludedRows=0;
  for(const {row,key,cents,day,errors,excluded} of records){
    if(excluded){
      audit.push({period:label,row,group:key,day,value:amount(cents),reason:'来源已排除（'+excluded+'）'});
      excludedRows++;
      continue;
    }
    if(!errors.length&&bad.has(key)) errors.push('同组含无效明细，整组待复核');
    const reason=errors.join('，');
    if(reason) issues.push({period:label,row,group:key,reason});
    else {
      table.set(key,checked((table.get(key)??0)+cents));
      if(day) days.set(day,checked((days.get(day)??0)+cents));
      total=checked(total+cents); valid++;
    }
    audit.push({period:label,row,group:key,day,value:amount(cents),reason});
  }
  if(!valid){
    if(firstConflict)throw Error(label+'无完整可汇总的分组。原表第 '+firstConflict.row+' 行'+firstConflict.reason+'。');
    const invalidDay=dateColumn&&records.find(r=>!r.excluded&&!r.day);
    const hint=invalidDay?'。请先核对原表第 '+invalidDay.row+' 行的日期，确认包含完整年月日':'';
    throw Error(label+'无完整可汇总的分组，请复核字段、数字与日期'+hint);
  }
  const unitNote=unitReview?label+[...conflicts].map(([field,units])=>field+'含'+[...units].join('、')).join('，'):'';
  return {table,days,total,valid,invalid:records.length-valid-excludedRows,excludedRows,bad,unitReview,unitNote,unitFields};
}

export function summarize(data,options){
  const {group,value,date=null,goal=null,threshold=20,sheet=null}=options;
  assert(str(group)&&str(value),'请指定 --group 分组列和 --value 指标列');
  const keys=[group,value,date].filter(Boolean);
  assert(new Set(keys).size===keys.length,'分组、指标和日期请指定不同的列');
  const target=goal===null?null:decimal(goal,'元');
  assert(goal===null||target>0,'--goal 应为正数，最多两位小数');
  assert(Number.isFinite(threshold)&&threshold>0,'--threshold 应为正的百分数');
  const issues=[],audit=[],parts={};
  for(const key of Object.keys(names)){
    if(key==='year'&&!data.year) continue;
    parts[key]=periodTotals(key,data[key],{group,value,date},issues,audit);
  }
  const {current:c,previous:p,year:y}=parts;
  const summary={...compare(c.total,p.total,y?.total??null),attainment:rate(c.total,target),
    validRows:c.valid,invalidRows:c.invalid,missingGroups:0,newGroups:0,missingYearGroups:0};
  const conflicts=Object.values(parts).filter(part=>part.unitReview);
  if(conflicts.length){
    summary.unitReview=conflicts.reduce((n,part)=>n+part.unitReview,0);
    summary.unitFields=[...new Set(conflicts.flatMap(part=>[...part.unitFields]))];
    summary.unitNote=conflicts.map(part=>part.unitNote).join('。')+'。共 '+summary.unitReview+
      ' 行单位不符，相关分组已暂缓。请核对原表或改选对应列。';
  }
  const keysSeen=new Set([...c.table.keys(),...p.table.keys(),...c.bad,...p.bad,...(y?.table.keys()??[]),...(y?.bad??[])]);
  const groups=Array.from(keysSeen,name=>{
    const a=c.table.get(name)??null,b=p.table.get(name)??null,z=y?.table.get(name)??null;
    const metrics=compare(a,b,z);
    let status='正常';
    if(c.bad.has(name)) status='本期待复核';
    else if(a===null&&b===null&&z===null) status=p.bad.has(name)?'上期待复核':'去年同期待复核';
    else if(a===null){status='本期未报'; summary.missingGroups++;}
    else if(p.bad.has(name)) status='上期待复核';
    else if(b===null){status='上期未报'; summary.newGroups++;}
    else if(b<=0) status='上期基数非正';
    else if(Math.abs(metrics.mom)>=threshold) status=metrics.mom<0?'环比降幅较大':'环比增幅较大';
    if(status!=='正常'&&!status.endsWith('待复核'))
      issues.push({period:status.startsWith('上期')?'上期':'本期',row:null,group:name,reason:status});
    if(y&&a!==null&&!y.bad.has(name)&&!(z>0)){
      const reason=z===null?'去年同期未报':'去年同期基数非正';
      if(z===null) summary.missingYearGroups++;
      issues.push({period:'去年同期',row:null,group:name,reason});
      if(status==='正常') status=reason;
    }
    if(y?.bad.has(name)&&status==='正常') status='去年同期待复核';
    return {name,rank:null,...metrics,status};
  }).sort((a,b)=>((b.current??-Infinity)-(a.current??-Infinity))||a.name.localeCompare(b.name,'zh-CN'));
  groups.forEach((g,i)=>{
    if(g.current!==null) g.rank=g.current===groups[i-1]?.current?groups[i-1].rank:i+1;
  });
  const trend=Array.from(c.days,([date,n])=>({date,value:amount(n)})).sort((a,b)=>a.date.localeCompare(b.date));
  summary.provisional=!!(summary.missingGroups||summary.newGroups||summary.missingYearGroups||c.invalid||p.invalid||y?.invalid);
  const coverage=Object.fromEntries(Object.entries(parts).map(([key,x])=>[key,{validRows:x.valid,invalidRows:x.invalid,excludedRows:x.excludedRows}]));
  return {result:{version:1,group,value,date,goal:amount(target),threshold,sheet,summary,groups,trend,issues,coverage},audit};
}

export async function analyze(args){
  const selectors={current:'sheet',previous:'previous-sheet',year:'year-sheet'};
  const options=Object.fromEntries(['group','value','date','goal','threshold','year',...Object.values(selectors)].map(k=>[k,{type:'string'}]));
  options['html-only']={type:'boolean'};
  const {values:o,positionals:files,tokens}=parseArgs({args,allowPositionals:true,options,tokens:true});
  assert(files.length===3,'用法 analyze 本期表 上期表 新目录 --group 分组列 --value 指标列');
  for(const key of ['year',...Object.values(selectors)]){
    if(o[key]===undefined)continue;
    assert(str(o[key]),'--'+key+' 不能为空');
    assert(tokens.filter(t=>t.kind==='option'&&t.name===key).length===1,'--'+key+' 只能指定一次');
  }
  assert(!o['year-sheet']||o.year,'指定去年同期工作表 --year-sheet 时，请同时提供 --year 去年同期文件');
  const [current,previous,dir]=files;
  const inputs={current,previous,year:o.year??null},sources={},data={};
  const selected=[];
  for(const [k,f] of Object.entries(inputs)){
    sources[k]=f?path.basename(f):null;
    if(!f)continue;
    const excel=/\.xlsx$/i.test(f),option=selectors[k];
    assert(excel||k==='current'||!o[option],names[k]+'为文本表格，请去掉 --'+option+' 或改用 XLSX');
    const sheet=excel?o[option]??o.sheet:undefined;
    const stat=await fs.stat(f,{bigint:true}).catch(e=>{
      if(e.code==='ENOENT')throw Error('找不到'+names[k]+'文件「'+sources[k]+'」，请重新指定'+names[k]+'文件');
      throw Error(names[k]+'文件无法读取。'+e.message);
    });
    assert(stat.isFile(),names[k]+'应选择表格文件');
    // readRows accepts an unspecified sheet only for a single nonempty
    // table. Reusing that file cannot then identify a distinct period.
    for(const prior of selected){
      const same=prior.path===path.resolve(f)||stat.ino!==0n&&stat.dev===prior.stat.dev&&stat.ino===prior.stat.ino;
      if(same&&(!prior.sheet||!sheet||prior.sheet.toLowerCase()===sheet.toLowerCase())){
        throw Error(names[k]+'与'+names[prior.key]+'不能使用同一文件的同一张表，请更换'+names[k]+'文件'+
          (excel?'，或用 --'+option+' 选择不同工作表':''));
      }
    }
    try{
      data[k]=await readRows(f,sheet);
    }catch(e){
      throw Error(names[k]+'读取失败。'+e.message.replace(/请指定 --sheet$/,'请指定 --'+option)+
        (excel&&/缺少指定工作表|没有选中的非空表/.test(e.message)?'，请用 --'+option+' 选择有效工作表':''));
    }
    selected.push({key:k,path:path.resolve(f),stat,sheet});
  }
  const {result,audit}=summarize(data,{...o,threshold:Number(o.threshold??20)});
  if(o['previous-sheet'])result.previousSheet=o['previous-sheet'];
  if(o['year-sheet'])result.yearSheet=o['year-sheet'];
  result.sources=sources;
  const problems=[['期间','原行号','分组','核查原因'],...result.issues.map(x=>[x.period,x.row,x.group,x.reason])];
  const origin=Object.fromEntries(selected.map(({key,sheet})=>[names[key],sources[key]+(sheet?' / '+sheet:'')]));
  const auditRows=[['期间','原行号','分组','本期日期','指标值','处理说明','来源文件'],
    ...audit.map(x=>[x.period,x.row,x.group,x.day,x.value,x.reason||'已计入',origin[x.period]])];
  const base=path.resolve(dir);
  await fs.mkdir(path.dirname(base),{recursive:true});
  await fs.mkdir(base,{mode:0o700}).catch(e=>{if(e.code==='EEXIST')throw Error('输出目录已存在，请改用新目录'); throw e;});
  const save=(name,content)=>fs.writeFile(path.join(base,name),content,{flag:'wx',mode:0o600});
  try{
    if(!o['html-only']) await spreadsheet(base,result,auditRows,problems);
    await save('经营看板.html',dashboard(result));
    await save('异常清单.csv',writeCsv(problems));
    await save('核对明细.csv',writeCsv(auditRows));
    await save('分析结果.json',JSON.stringify(result,null,2)+'\n');
  }catch(e){
    // Only remove known generated files in the new output directory.
    for(const file of ['经营看板.xlsx','经营看板.html','分析结果.json','核对明细.csv','异常清单.csv'])
      await fs.unlink(path.join(base,file)).catch(()=>{});
    await fs.rmdir(base).catch(()=>{});
    throw e;
  }
  return result;
}
