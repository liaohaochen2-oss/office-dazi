import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {dateISO,str} from './core.mjs';
import {writeCsv} from './io.mjs';
import {readRows,cellUnit} from './platform.mjs';
import {taskConflicts,taskDay as day,taskKey,taskState} from './task-conflicts.mjs';

const line=s=>str(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu,' ');
const idFor=parts=>'DZ-'+createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const closed=new Set(['已完成','完成','已取消','取消','已关闭']);
const active=new Set(['待处理','未开始','进行中','待办','未完成','已确认']);
const columns=['任务编号','任务','负责人','截止日期','状态','时效','本次变化','来源','备注','冲突说明','复核说明'];

// Use the same aliases as the selected task values. Record only the fields
// requiring a correction, so editing one field cannot clear a different hold.
const unitLabels={percentage:'百分比',clock:'时间',partial:'时长、局部日期或日期序号',date:'日期'};
const persisted=value=>/^[=@+\-]/.test(value)?"'"+value:value;
const evidenceFor=units=>Object.keys(units).length?JSON.stringify({办公搭子:'台账/v1',字段:units}):'';
const unitFields={任务编号:'id',任务:'title',负责人:'who',截止日期:'due',状态:'status'};
function taskUnits(row,fields,values,number){
  const units={};
  const carry=str(row.单位核对);
  if(carry.includes('"办公搭子"')&&carry.includes('台账/')){
    try{
      const {办公搭子:format,字段:items}=JSON.parse(carry);
      assert(format==='台账/v1'&&items&&typeof items==='object'&&!Array.isArray(items)&&Object.keys(items).length);
      for(const [key,record] of Object.entries(items)){
        assert(Object.hasOwn(fields,key)&&Array.isArray(record)&&record.length===2&&
          Object.hasOwn(unitLabels,record[0])&&typeof record[1]==='string');
        if(record[1]===values[key])units[key]=record;
      }
    }catch{throw Error('第 '+number+' 行单位核对记录损坏，请用完整的任务台账并核对原始资料');}
  }
  for(const [key,names] of Object.entries(fields)){
    for(const name of names){
      if(!name)continue;
      const kind=cellUnit(row,name);
      if(!kind||key==='截止日期'&&kind==='date')continue;
      units[key]=[kind,persisted(values[key])];
      break;
    }
  }
  return units;
}
function task(r,file,old) {
  const get=(...names)=>names.map(k=>k&&Object.hasOwn(r,k)?str(r[k]):'').find(Boolean)||'';
  const report=Object.hasOwn(r,'建议动作'), extracted=Object.hasOwn(r,'待办原文');
  const field=(...names)=>names.find(k=>Object.hasOwn(r,k)&&str(r[k]));
  const main=field('任务','任务内容','事项','待办事项','待办原文','建议动作');
  const raw=get(main);
  const number=r[Symbol.for('office-dazi.row')];
  assert(raw,'第 '+number+' 行缺少任务内容，请填写「任务」或「事项」等列');
  const people=['负责人','经办人','责任人'].filter(k=>get(k));
  if(!people.length)people.push('负责人候选');
  const who=[...new Set(people.map(k=>get(k)))].join('、');
  const when=field('截止日期','截止时间','期限','期限原文');
  const deadline=get(when);
  const state=field('状态','进度','任务状态');
  const status=get(state)||(extracted||report?'待确认':'待处理');
  const group=[get('报告期'),get('期间'),get('分组'),get('原行号')?'第'+get('原行号')+'行':'',get('核对原因')].filter(Boolean).join('，');
  const title=report&&group?group+'，'+raw:raw;
  const dir=path.dirname(path.resolve(file));
  const labelled=!!get('报告期');
  // Two runs can both end in 05汇报/跟进清单.csv. With no explicit period,
  // use the full location for the ID, but display only date-like folder hints.
  const hint=report&&!labelled?dir.split(path.sep).reverse().find(n=>
    /^(?:\d{4}[-年])?\d{1,2}月$|^\d{4}-\d{2}(?:-\d{2})?$|^第\d+周$/.test(n)):null;
  const origin=extracted?[get('来源文件'),get('页码'),get('行号')].join(' / '):
    (hint?hint+'/':'')+path.basename(file)+' 第'+number+'行';
  const batch=get('报告批次');
  const batchKey=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(batch)?batch:null;
  const namespace=report?['report',labelled?path.basename(dir):batchKey||dir.normalize('NFC'),path.basename(file)]:
    extracted?['extract',get('来源文件')]:['manual'];
  const key=field('任务编号','编号'),explicit=get(key);
  const units=taskUnits(r,{任务编号:[key],任务:[main],负责人:people,截止日期:[when],状态:[state]},
    {任务编号:explicit,任务:title,负责人:who,截止日期:deadline,状态:status},number);
  const due=units.截止日期?deadline:day(deadline)||deadline;
  const evidence=evidenceFor(units);
  assert(!old||explicit,'上期台账缺少任务编号，第 '+number+' 行');
  return {id:explicit||idFor([...namespace,title,who,due]),title,who,due,status,old,units,evidence,
    source:get('来源')||origin,note:get('备注'),conflict:get('冲突说明')};
}
function unclearOwner(value){
  // CSV formula protection turns "-" into "'-". It must remain a missing
  // owner on every subsequent rollover, not become a new recipient.
  const owner=value.normalize('NFKC').replace(/^'(?=[=@+\-])/,'');
  const label=owner.replace(/\s+/g,'');
  if(!label||/^(待定|未知|不详|未分配|待分配|待确认|未指派|待指派|待指定|未指定|暂缺|暂无|无|全体|全员|所有人|TBD|N\/A|NULL|NONE|[-—_?*]+)$/i.test(label))return true;
  if(/^=|[,、;\/|&+\p{Cc}\p{Cf}\u2028\u2029]/u.test(owner))return true;
  return /\p{Script=Han}{2}(?:\s+|\s*[和及与]\s*)\p{Script=Han}{2}/u.test(owner);
}
function assess(t,asOf) {
  const reasons=Object.entries(t.units).map(([key,[kind]])=>key+'原单位为'+unitLabels[kind]+'，请核对原表后修改该字段');
  // The preview uses fixed categories only, never arbitrary source text or
  // the detailed conflict column. Count each category once per task.
  const categories=new Set();
  const issue=(label,detail)=>{categories.add(label);reasons.push(detail);};
  if(reasons.length)categories.add('原始单位需核对');
  if(t.conflict)issue('任务冲突或来源待核对','请核实冲突说明，确认无误后清空该列');
  if(closed.has(t.status)&&!reasons.length) return {timing:'已结束',reasons,categories};
  if(unclearOwner(t.who))issue('负责人不明确','请确认唯一负责人');
  if(!active.has(t.status)&&!closed.has(t.status))issue('任务状态需确认','请确认任务状态');
  const date=t.units.截止日期?null:day(t.due);
  if(!date&&!t.units.截止日期){
    // Day-based reminders cannot silently discard a supplied time of day.
    if(/[ T]\d{1,2}:/.test(t.due)&&dateISO(t.due))issue('截止日期含时刻','截止时间含时刻，请确认是否按天跟进，再填写 YYYY-MM-DD');
    else issue('截止日期缺失或无效',/^\d+(?:\.\d+)?$/.test(t.due)?
      '截止日期无效，请核对原单元格的年月日格式，或填写 YYYY-MM-DD':'请填写明确截止日期');
  }
  const timing=t.conflict?'待核实':!date?'未定':date<asOf?'已逾期':date===asOf?'今日到期':'未到期';
  return {timing,reasons,categories};
}
function drafts(owners,asOf) {
  const text=['截至 '+asOf+' 的提醒草稿。仅供逐人核对，尚未发送。'];
  for(const [who,list] of owners){
    text.push('',line(who)+'，您好！请核对以下任务进度。如已完成，请更新任务台账。');
    list.sort((a,b)=>a.due.localeCompare(b.due));
    for(const t of list) text.push('【'+t.timing+'】'+t.due+' '+line(t.title)+'（'+line(t.id)+'）');
  }
  if(!owners.size) text.push('暂无可以提醒的已确认任务。');
  return text.join('\n')+'\n';
}
function parse(args){
  const option={type:'string'};
  let parsed;
  try{
    parsed=parseArgs({args,tokens:true,allowPositionals:true,options:{previous:option,'as-of':option,'dry-run':{type:'boolean'}}});
  }catch{
    throw Error('请检查台账参数。--previous 需要上期台账，--as-of 需要 YYYY-MM-DD 日期，--dry-run 无需填值。');
  }
  const {values:o,positionals:files,tokens}=parsed,seen=new Set();
  for(const {kind,name} of tokens)if(kind==='option'){
    assert(!seen.has(name),'--'+name+' 重复，请只指定一次');
    seen.add(name);
  }
  assert(o.previous===undefined||str(o.previous),'--previous 需要上期台账文件');
  assert(files.every(str)&&(files.length>1||files.length===1&&o.previous),'tasks 需要至少一份输入表或 --previous 上期台账，以及一个新输出目录');
  const output=path.resolve(files.pop()),dryRun=!!o['dry-run'];
  const asOf=o['as-of']??new Intl.DateTimeFormat('sv-SE').format(new Date());
  assert(day(asOf)===asOf,'--as-of 请填写有效的 YYYY-MM-DD 日期');
  return {files,previous:o.previous,output,dryRun,asOf};
}
async function identity(file,label){
  assert(/\.(?:csv|tsv|xlsx)$/i.test(file),label+'需要 CSV、TSV 或 XLSX 表格');
  const stat=await fs.stat(file,{bigint:true}).catch(()=>null);
  assert(stat?.isFile(),label+'不存在或无法读取，请检查文件和访问权限');
  return stat.ino?stat.dev+':'+stat.ino:await fs.realpath(file);
}
async function records(file,label){
  try{return await readRows(file);}
  catch(e){
    if(/多张非空表/.test(e.message))throw Error(label+'有多个非空工作表，请另存为仅含目标工作表的副本。');
    const address=e.message.match(/」([A-Z]{1,3}\d+) 日期异常，/)?.[1];
    if(address)throw Error(label+'的 '+address+' 日期异常，请核对原表后在副本中修正。');
    if(/\.xlsx$/i.test(file)&&!/[\u4e00-\u9fff]/.test(e.message))
      throw Error(label+'无法读取，请确认文件可正常打开，并另存为未加密的 XLSX 工作簿。');
    if(e.code&&e.code!=='ERR_ASSERTION')throw Error(label+'无法读取，请检查文件格式和访问权限');
    throw Error(label+'读取失败，'+e.message.replaceAll(path.basename(file),'此表'));
  }
}
function conflict(t,detail){
  if(detail&&!t.conflict.includes(detail))t.conflict=[t.conflict,detail].filter(Boolean).join('；');
}
function mergeUnitChecks(prev,t){
  // An unnumbered reimport cannot replace a manual correction. A newly
  // discovered unit on a field whose value is unchanged still matters.
  for(const [key,record] of Object.entries(t.units)){
    if(!prev.units[key]&&persisted(prev[unitFields[key]])===record[1])prev.units[key]=record;
  }
  prev.evidence=evidenceFor(prev.units);
}
export async function tasks(args) {
  const {files,previous,output,dryRun,asOf}=parse(args);
  const all=new Map(),links=new Set();
  const result={dryRun,asOf,total:0,review:0,overdue:0,added:0,carried:0,closed:0,duplicates:0,
    skipped:0,dueToday:0,upcoming:0,owners:0,reminders:0,conflicts:0,reviewReasons:[]};
  const prior=previous?await identity(previous,'上期台账'):null;
  const label=i=>'第 '+(i+1)+' 份新增表';
  for(const [i,file] of files.entries()){
    assert(await identity(file,label(i))!==prior,'上期台账和新增表不能使用同一份文件，请移除重复选择');
  }
  async function add(file,old,source){
    for(const r of await records(file,source)){
      let state,t;
      try{
        state=taskConflicts(r);
        if(!state.excluded)t=task(r,file,old);
      }catch(e){throw Error(old?e.message:source+'，'+e.message);}
      if(state.excluded){result.skipped++;continue;}
      for(const key of state.links)links.add(key);
      const id=persisted(t.id),prev=all.get(id);
      if(state.held)conflict(t,'来源状态'+state.held+'，请先核实原表');
      conflict(t,state.conflict);
      if(!prev){all.set(id,t);continue;}
      assert(!old,'上期台账第 '+r[Symbol.for('office-dazi.row')]+' 行任务编号重复，请先核对');
      result.duplicates++;
      conflict(prev,t.conflict);
      // Re-importing an unchanged source should never undo a manual correction.
      if(prev.old&&!state.ids.length){
        if(active.has(prev.status)&&closed.has(t.status))
          conflict(prev,'新增记录已结束，与上期状态不一致，请核对任务状态');
        if(t.evidence)mergeUnitChecks(prev,t);
        continue;
      }
      if(taskState(prev.status)!==taskState(t.status)||['title','who','due','note','evidence'].some(k=>persisted(prev[k])!==persisted(t[k]))){
        const detail=[t.source,t.title,t.who,t.due,t.status,t.note,...(t.evidence?['含待核对原单位']:[])].join(' / ');
        conflict(prev,detail);
      }
    }
  }
  if(previous)await add(previous,true,'上期台账');
  for(const [i,f] of files.entries())await add(f,false,label(i));
  const holds=[...all.values()].some(t=>t.evidence);
  const header=holds?[...columns,'单位核对']:columns;
  const ledger=[header],review=[header],owners=new Map(),counts=new Map();
  result.total=all.size;
  for(const t of all.values()){
    if(links.size&&links.has(taskKey(t.id)))conflict(t,'其他行的任务编号与编号不一致，请核对关联任务');
    if(t.conflict)result.conflicts++;
    const {timing,reasons,categories}=assess(t,asOf);
    for(const reason of categories)counts.set(reason,(counts.get(reason)??0)+1);
    const done=timing==='已结束';
    if(done) result.closed++;
    else if(t.old) result.carried++;
    else result.added++;
    if(!dryRun){
      const row=[t.id,t.title,t.who,t.due,t.status,timing,done?'留档':t.old?'滚动':'新增',t.source,t.note,t.conflict,reasons.join('、')];
      if(holds)row.push(t.evidence);
      ledger.push(row);
      if(reasons.length)review.push(row);
    }
    if(reasons.length){result.review++;continue;}
    if(done) continue;
    if(timing==='已逾期') result.overdue++;
    else if(timing==='今日到期')result.dueToday++;
    else result.upcoming++;
    result.reminders++;
    if(!owners.has(t.who)) owners.set(t.who,[]);
    if(!dryRun)owners.get(t.who).push({...t,timing});
  }
  result.owners=owners.size;
  result.reviewReasons=Array.from(counts,([reason,count])=>({reason,count}));
  assert(result.total===result.review+result.closed+result.reminders&&
    result.total===result.added+result.carried+result.closed,'台账统计不一致，请核对输入表');
  if(dryRun)return result;
  result.output=output;
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    const save=(n,v)=>fs.writeFile(path.join(tmp,n),v,{flag:'wx',mode:0o600});
    await save('任务台账.csv',writeCsv(ledger));
    await save('待复核.csv',writeCsv(review));
    await save('提醒草稿.txt',drafts(owners,asOf));
    await save('任务报告.json',JSON.stringify({...result,output:'.'},null,2)+'\n');
    try{await fs.mkdir(output,{mode:0o700});}
    catch(e){if(e.code==='EEXIST')throw Error('输出目录已存在，请选择新目录，原件未改动（EEXIST）');throw e;}
    for(const f of await fs.readdir(tmp)) await fs.rename(path.join(tmp,f),path.join(output,f));
  }finally{await fs.rm(tmp,{force:true,recursive:true});}
  return result;
}
