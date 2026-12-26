// Desktop workspaces contain immutable inputs, separate results and a reversible history.
import {sealTaskSource,resolveTaskSource} from './task-source.mjs';
import {taskInputs} from './task-inputs.mjs';
import {maskOptions} from './mask-options.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {templates} from './catalog.mjs';
import {withTimerLock} from './timer-lock.mjs';
import {dateKey,clockTime,isDue,validTimer,describeTimer} from './timer-state.mjs';
export {isDue};
import {atomic,digest} from './checkpoint.mjs';
import {headerRow} from './header.mjs';
import {validateExcelDates} from './v3.mjs';

const script=fileURLToPath(new URL('./dazi.mjs',import.meta.url));
const idPattern=/^[0-9]{13}-[0-9a-f]{8}$/;
const uid=()=>Date.now()+'-'+randomUUID().slice(0,8);
const read=async f=>JSON.parse(await fs.readFile(f,'utf8'));
const save=(f,v)=>atomic(f,JSON.stringify(v,null,2)+'\n');
const exists=f=>fs.lstat(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
export const titles={clean:'表格清洗',lookup:'跨表补列',collect:'合成 Excel',combine:'合并与拆分',diff:'两期找变化',reconcile:'回款核对',inbox:'智能收件箱',check:'表格体检',mask:'数据脱敏',
  infer:'多表学习','apply-multi':'复用多表流程',
  catalog:'岗位模板',index:'建立资料库',workflow:'多步流程',organize:'文件归档',fill:'套用模板',convert:'Word 转 PDF',
  extract:'提取字段和待办',tasks:'更新台账',report:'经营看板与汇报',run:'应用所学规则', 'export-skill':'导出技能'};
export function part(name){
  assert(typeof name==='string'&&name&&name===name.trim()&&name.length<=220&&!/^[.@$-]|[. ]$|[\\/:*?"<>|\u0000-\u001f]|^(?:con|prn|aux|nul|lpt\d|com\d)(\.|$)/i.test(name),'文件名不合规，请改用普通文件名');
  return name;
}
export async function safeFile(dir,name){
  assert(typeof name==='string'&&name,'请先选择文件');
  let f=dir;
  for(const n of name.split('/')){
    f=path.join(f,part(n));
    const st=await fs.lstat(f).catch(e=>{if(e.code==='ENOENT')throw Error('找不到「'+n+'」，请检查文件名或放回原位置后再试。');throw e;});
    assert(st.isDirectory()||st.isFile(),'不支持链接和特殊文件');
  }
  return f;
}
// Detect a replacement that preserves the filename, length and mtime.
// Only result listings need this value. Do not read entire office files here.
export function outputRevision(st){
  return createHash('sha256').update(JSON.stringify([st.dev,st.ino,st.birthtimeMs,st.ctimeMs,st.mtimeMs,st.size])).digest('base64url');
}
export async function listFiles(base,prefix='',list=[],includeMtime=false){
  for(const item of await fs.readdir(path.join(base,prefix),{withFileTypes:true})){
    if(item.name.startsWith('~$'))continue;
    try{part(item.name);}catch{continue;}
    const name=prefix+item.name;
    if(item.isDirectory())await listFiles(base,name+'/',list,includeMtime);
    else if(item.isFile()){
      const st=await fs.lstat(path.join(base,name));
      if(!st.isFile())continue;
      const {size,mtimeMs}=st;
      list.push(includeMtime?{name,size,mtimeMs,revision:outputRevision(st)}:{name,size});
    }
  }
  return list.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
}
export async function workspace(dir){
  const root=path.resolve(dir);
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const paths={root};
  for(const [key,sub] of Object.entries({input:'收件箱',results:'结果',archive:'已撤销',rules:'规则库',timers:'计划',shelf:'移出收件箱'})){
    const f=paths[key]=path.join(root,sub);
    if(!await exists(f))await fs.mkdir(f,{mode:0o700});
    assert((await fs.lstat(f)).isDirectory(),'工作区子目录不允许使用链接');
  }
  return paths;
}
export async function jobPath(ws,id,archived=false){
  assert(idPattern.test(id),'任务编号无效');
  return safeFile(archived?ws.archive:ws.results,id);
}
async function getJob(ws,id,archived=false){
  const dir=await jobPath(ws,id,archived);
  const info=await read(await safeFile(dir,'任务.json'));
  assert(info.id===id&&info.kind==='office-dazi-job','任务记录无效');
  if(info.state==='运行中'&&(!Number.isInteger(info.owner)||info.owner<=0)){
    info.state='已中断';
    info.error='旧记录没有可核对的进程信息，请确认上次处理已结束后再重试。';
  }
  if(info.state==='运行中'){
    try{process.kill(info.owner,0);}catch(e){
      if(e.code==='ESRCH'){info.state='已中断';info.error='上次服务在完成前退出。可重试，已保存的步骤会先核验。';}
    }
  }
  return info;
}
export async function history(ws){
  const all=[];
  for(const archived of [false,true]){
    for(const id of await fs.readdir(archived?ws.archive:ws.results)){
      if(!idPattern.test(id))continue;
      try{
        const {title,cmd,state,created,error,finished,review,detail,parent,result,params,timer}=await getJob(ws,id,archived);
        const library=cmd==='index'?{demo:!!params?.demo,libraryVersion:result?.libraryVersion??3,documents:result?.files??0}:{};
        all.push({id,title,cmd,state,created,error,finished,review,detail,parent,archived,...(timer?{timer}:{}),...library});
      }catch{/* Incomplete or unrelated directories must never be treated as jobs. */}
    }
  }
  return all.sort((a,b)=>b.id.localeCompare(a.id));
}
export async function details(ws,id){
  const info=await getJob(ws,id),dir=await jobPath(ws,id);
  const files=(await listFiles(dir,'',[],true)).filter(x=>x.name.startsWith('产物/'));
  let progress=null;
  if(['workflow','report'].includes(info.cmd)){
    try{progress=await read(await safeFile(dir,'产物/执行记录.json'));}catch{}
  }
  return {...info,files,progress};
}
export async function moveJob(ws,id,restore=false){
  const item=await getJob(ws,id,restore);
  assert(item.state!=='运行中','请等待本次任务结束');
  const from=await jobPath(ws,id,restore),to=path.join(restore?ws.results:ws.archive,id);
  assert(!await exists(to),'目标已存在，不会覆盖');
  await fs.rename(from,to);
  return {id,archived:!restore};
}
export function cli(command,args){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[script,command,...args],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DAZI_PREVIEW:'',DAZI_DEBUG:'',DAZI_CHILD:'1'}});
    let out='',err='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{out+=chunk;if(out.length>32000000)child.kill();});
    child.stderr.on('data',chunk=>{err=(err+chunk).slice(-1400);});
    child.on('error',reject);
    child.on('close',code=>{
      if(code!==0&&code!==2)return reject(Error(err.split('办公搭子：').at(-1).trim()||'处理未完成，请检查文件大小与本机环境'));
      try{resolve(JSON.parse(out));}catch{reject(Error('无法读取结果摘要，请检查运行环境'));}
    });
  });
}
export function option(x){
  const v=String(x??'').trim();
  assert(v.length<=500&&!v.startsWith('--')&&!/[\u0000-\u001f]/.test(v),'选项格式无效');
  return v;
}
export function options(q,keys){
  const out=[];
  for(const k of keys)if(option(q[k]))out.push('--'+k,option(q[k]));
  return out;
}
function tableHeaders(q,paired=false){
  const args=[];
  const previousSheet=q['previous-sheet'];
  if(previousSheet!==undefined){
    assert(typeof previousSheet==='string','请填写正确的上期工作表名。');
    if(previousSheet.trim()){
      assert(q.cmd==='check'&&q.other,'请先在表格体检中选择上期表，或清空上期工作表名。');
      args.push('--previous-sheet',option(previousSheet));
    }
  }
  for(const key of ['header','right-header','previous-header']){
    const value=q[key];
    if(value===undefined||typeof value==='string'&&!value.trim())continue;
    if(key==='right-header')assert(paired,'此任务不支持指定右表行号，请清空右表行号。');
    if(key==='previous-header')assert(q.cmd==='check'&&q.other,'请先在表格体检中选择上期表，或清空上期表头行号。');
    // Validate the original value. Stringifying first would accept [2] as 2.
    try{args.push('--'+key,String(headerRow(value)));}
    catch(e){throw Error((key==='right-header'?'第二份表格的':key==='previous-header'?'上期':'')+e.message);}
  }
  return args;
}
export async function exportStamp(ws,q){
  const flow=await safeFile(ws.rules,part(q.rule)+'/流程.json');
  return createHash('sha256').update(JSON.stringify([q.rule,part(q.name),await digest(flow)])).digest('hex');
}
const isMulti=q=>q.cmd==='infer'||q.cmd==='apply-multi';
const guarded=q=>q.cmd==='run'||q.cmd==='tasks'||isMulti(q);
function multiSelection(q){
  const table=n=>typeof n==='string'&&/\.(csv|tsv|xlsx|xlsm)$/i.test(n);
  const allowed=['cmd','files','file','other','csv','demo','planId','target-sheet','choice','choiceStamp'];
  if(q.cmd==='infer')allowed.push('macro');
  assert(Object.keys(q).every(k=>allowed.includes(k)),'有不适用的多表参数，请重新选择原文件和流程。');
  const names=q.files;
  assert(Array.isArray(names)&&names.length>=1&&names.length<=6&&names.every(table),
    '请选择合计 1 至 6 张非空原表，支持 CSV、TSV、XLSX 和 XLSM。');
  assert(new Set(names).size===names.length,'同一原文件只能勾选一次。');
  assert([undefined,false,true,'1',1].includes(q.csv),'请重新选择导出格式。');
  if(q.cmd==='infer'){
    assert(!q.file&&!q.planId&&table(q.other),'请另外选择一份用于学习的成品。');
    if(q.macro!==undefined)assert(typeof q.macro==='string'&&/\.(bas|xlsm)$/i.test(q.macro),
      '参考宏仅支持 .bas 或 .xlsm 文件，请重新选择。');
    const sheet=q['target-sheet'];
    if(sheet!==undefined&&sheet!=='')assert(typeof sheet==='string'&&sheet.trim()&&sheet.length<=100&&
      !/[\u0000-\u001f]/.test(sheet)&&/\.xls[xm]$/i.test(q.other),'请在 Excel 成品中选择有效的工作表。');
    if(names.includes(q.other)){
      assert(/\.xls[xm]$/i.test(q.other),'成品不能同时用作原表，请取消勾选这份成品。');
      assert(sheet,'原表和成品在同一工作簿时，请明确选择成品工作表。');
    }
    assert(q.choice===undefined&&q.choiceStamp===undefined||typeof q.choice==='string'&&/^[a-f0-9]{16}(,[a-f0-9]{16})*$/.test(q.choice)&&
      typeof q.choiceStamp==='string'&&/^[a-f0-9]{64}$/.test(q.choiceStamp),'请选择上次预演给出的选项，或重新预演。');
    // A workbook may hold raw sheets, the finished sheet and the macro.
    // Include every distinct file in the preview and publication checks.
    return [...new Set([...names,q.other,...(q.macro?[q.macro]:[])])];
  }
  assert(!q.other&&!q.choice&&!q.choiceStamp&&!q['target-sheet'],'复用时只需选择已学流程和新原表，请移除成品或学习选项。');
  assert(q.file?!q.planId&&typeof q.file==='string'&&/\.json$/i.test(q.file):typeof q.planId==='string'&&idPattern.test(q.planId),
    '请选择一份已学流程，历史任务和收件箱的流程.json 只能选一个。');
  return q.file?[...names,q.file]:names;
}
// The browser supplies an id only. Neither the path nor the digest of a
// previous result is accepted from the caller.
async function linkedPlan(ws,id){
  assert(typeof id==='string'&&idPattern.test(id),'请选择有效的多表学习任务。');
  const job=await getJob(ws,id).catch(()=>null);
  assert(job,'找不到学习任务。若已撤销，请先恢复，或重新选择流程。');
  assert(job.cmd==='infer'&&job.params?.cmd==='infer'&&!job.params.demo&&job.state==='已完成'&&job.result?.通过===true,
    '只能使用已完成并核对通过的多表学习任务。');
  const plan=await safeFile(await jobPath(ws,id),'产物/流程.json');
  const st=await fs.lstat(plan);
  assert(st.isFile()&&st.nlink===1&&job.planDigest===await digest(plan),'学习任务的流程已变化，请检查原任务并重新学习。');
  return plan;
}
async function checkInboxPlan(ws,name,expected){
  const plan=await safeFile(ws.input,name);
  const st=await fs.lstat(plan);
  assert(st.isFile()&&st.nlink===1&&st.size<=2000000,'请选择多表学习保存的流程.json 原文件。');
  const current=await digest(plan);
  assert(!expected||expected===current,'收件箱中的多表流程已变化，请核对并重新预演后再保存。');
  return current;
}
function selection(q){
  if(isMulti(q))return multiSelection(q);
  if(q.cmd==='tasks')return taskInputs(q).all;
  if(!['combine','collect'].includes(q.cmd))return [q.file,q.other].filter(Boolean);
  const names=q.files;
  const max=q.cmd==='collect'?50:100;
  assert(Array.isArray(names)&&names.length&&names.length<=max,'请勾选 1 至 '+max+' 份表格');
  if(q.cmd==='collect')assert(names.every(n=>typeof n==='string'&&/\.(csv|tsv)$/i.test(n)),'合成 Excel 仅支持 CSV 和 TSV 表格');
  assert(new Set(names).size===names.length,'同一文件只能勾选一次');
  return names;
}
const demoCommands=new Set(['practice','admin','office-demo']);
function validateDemo(q){
  if(Object.hasOwn(q,'taskSource'))assert(q.cmd==='tasks'&&!q.demo,'只有个人任务台账可以使用关联来源。');
  assert(!demoCommands.has(q.cmd)&&(!Object.hasOwn(q,'demo')||q.demo===false),'旧版演示任务已停用，请选择自己的资料。');
}
async function assertRuleMode(ws,q){
  const demo=await (await import('./evolve.mjs')).isDemoRule(path.join(ws.rules,part(q.rule)));
  assert(!demo,'旧版演示库已停用，请选择个人规则库。');
}
async function runInputs(ws,q){
  await assertRuleMode(ws,q);
  assert(!Object.hasOwn(q,'files'),'应用规则请分别指定一份新原表和一份可选的核对成品。');
  const config=await safeFile(ws.rules,part(q.rule)+'/流程.json');
  assert((await fs.lstat(config)).isFile(),'请先选择已启用的规则。');
  const verify=[];
  const blank=v=>v===undefined||v===null||typeof v==='string'&&!v.trim();
  const sheet=q['target-sheet'],header=q['target-header'];
  if(!blank(sheet)||!blank(header)){
    assert(!q.demo&&!blank(q.other),'请先选择用于核对的成品，或清空成品工作表和表头行号。');
    if(!blank(sheet)){
      assert(typeof sheet==='string'||Number.isFinite(sheet),'请填写成品工作表名称。');
      const name=String(sheet).trim();
      assert(name.length<=500&&!/[\u0000-\u001f]/.test(name),'请核对成品工作表名称。');
      // A sheet name like "-2026-11" must not be parsed as another flag.
      verify.push('--target-sheet='+name);
    }
    if(!blank(header)){
      try{verify.push('--target-header',String(headerRow(header)));}
      catch(e){throw Error('成品'+e.message);}
    }
  }
  async function table(name,label){
    assert(typeof name==='string'&&name,'请选择'+label+'。');
    assert(/\.(csv|tsv|xlsx)$/i.test(name),'请为'+label+'选择 CSV、TSV 或 XLSX 文件。');
    const file=await safeFile(ws.input,name);
    const stat=await fs.lstat(file,{bigint:true});
    assert(stat.isFile(),label+'必须是普通表格文件，不能选择文件夹。');
    return {file,stat};
  }
  const source=await table(q.file,'新原表');
  const target=!blank(q.other)?await table(q.other,'核对成品'):null;
  if(target){
    const a=source.stat,b=target.stat;
    assert(a.dev!==b.dev||a.ino!==b.ino,'新原表和核对成品必须是两份不同的文件，请检查选择。');
  }
  return {config,source:source.file,target:target?.file,verify};
}

// Running the rule and verifying its output are separate CLI calls. Give
// both calls the same private copies, keeping basenames for source mappings.
async function buildRun(ws,q,base,dest){
  const input=await runInputs(ws,q);
  if(input.target){
    for(const key of ['config','source','target']){
      const dir=path.join(base,'.'+key);
      await fs.mkdir(dir,{mode:0o700});
      const copy=path.join(dir,path.basename(input[key]));
      await fs.copyFile(input[key],copy,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      input[key]=copy;
    }
  }
  return ['run',[input.config,dest,input.source,...(q.csv?['--csv']:[])],input];
}
async function build(ws,q,base,source){
  const cmd=q.cmd,dest=path.join(base,'产物');
  assert(cmd==='mask'||!Object.hasOwn(q,'sheet-fields'),'仅数据脱敏支持按工作表遮盖。');
  assert(cmd==='clean'||!Object.hasOwn(q,'excel-dates'),'仅表格清洗支持转换 Excel 原生日期。');
  const dir=ws.input;
  const file=k=>safeFile(dir,q[k]);
  const opt=(...keys)=>options(q,keys);
  const prior=async(k,f)=>q[k]?['--'+f,await file(k)]:[];
  const pathInput=async()=>q.file?await file('file'):dir;
  const call=(c,...args)=>[c,args];
  if(q.file&&q.other&&['check','report'].includes(cmd)){
    const [a,b]=await Promise.all(['file','other'].map(async k=>fs.stat(await file(k),{bigint:true})));
    if(cmd==='report'&&a.ino===b.ino&&a.dev===b.dev&&/\.xlsx$/i.test(q.file)&&/\.xlsx$/i.test(q.other)){
      const left=option(q.sheet),right=option(q['previous-sheet']);
      assert(left&&right&&left.toLowerCase()!==right.toLowerCase(),'同一工作簿请分别选择两张不同的工作表，本次未执行');
    }else assert(a.ino!==b.ino||a.dev!==b.dev,'请分别选择两份不同的文件，本次未执行');
  }
  const cached=['--checkpoint'];
  if(source){
    const p=path.join(await jobPath(ws,source),'产物');
    if(await exists(path.join(p,'执行记录.json')))cached.push('--resume',p);
  }
  switch(cmd){
    case 'infer':case 'apply-multi':{
      multiSelection(q);
      const files=await Promise.all(q.files.map(n=>safeFile(dir,n)));
      const flags=q.csv?['--csv']:[];
      if(cmd==='infer'){
        if(q['target-sheet'])flags.push('--target-sheet='+q['target-sheet']);
        if(q.macro)flags.push('--macro',await file('macro'));
        if(q.choice)flags.push('--choice',q.choice);
        return call(cmd,...files,'--target',await file('other'),'--out',dest,...flags);
      }
      const plan=q.planId?await linkedPlan(ws,q.planId):await file('file');
      return call(cmd,plan,dest,...files,...flags);
    }
    case 'workflow':return call(cmd,await file('file'),dir,dest,...cached);
    case 'collect':{
      const files=await Promise.all(selection(q).map(n=>safeFile(dir,n)));
      return call(cmd,path.join(dest,'表格合集.xlsx'),...files);
    }
    case 'combine':{
      const names=selection(q);
      assert(names.length>1||option(q.by),'仅勾选一份时，请指定拆分列，或再勾选要合并的表格');
      const files=await Promise.all(names.map(n=>safeFile(dir,n)));
      return call(cmd,...files,dest,...opt('sheet','by','key'),...tableHeaders(q));
    }
    case 'diff':case 'lookup':case 'reconcile':{
      const names=cmd==='diff'?['上期表','本期表']:cmd==='lookup'?['主表','参照表']:['订单表','回款表'];
      assert(q.file&&q.other,'请分别选择'+names.join('和'));
      assert(option(q.key),'请填写匹配列名，例如订单号');
      if(cmd==='reconcile')assert(option(q.amount),'请填写订单金额列名，例如应收金额');
      if(cmd==='lookup')assert(option(q.fields),'请从参照表选出要补入的列，例如部门、岗位');
      const right=cmd==='diff'?['fields']:cmd==='lookup'?['right-key','fields']:['amount','right-key','right-amount'];
      return call(cmd,await file('file'),await file('other'),dest,...opt('sheet','right-sheet','key',...right),...tableHeaders(q,true));
    }
    case 'clean':{
      assert(q.dedupe==null||[true,false,'1'].includes(q.dedupe),'请明确勾选是否移出完全重复行');
      const excelDates=q['excel-dates'];
      assert(excelDates===undefined||[true,false,'1'].includes(excelDates),'请明确勾选是否转换 Excel 原生日期。');
      if(excelDates)validateExcelDates(q.file,q.dates);
      assert(q.dedupe||option(q.trim)||option(q.dates),'请至少选择一项清洗操作。可以填写去空格列、日期列，或勾选移出完全重复行。');
      return call(cmd,await file('file'),dest,...opt('sheet','trim','dates'),...tableHeaders(q),
        ...(q.dedupe?['--dedupe']:[]),...(excelDates?['--excel-dates']:[]));
    }
    case 'check':return call(cmd,await file('file'),dest,...opt('sheet','required','key','threshold'),...tableHeaders(q),...await prior('other','previous'));
    case 'mask':{
      const scoped=Object.hasOwn(q,'sheet-fields')?['--sheet-fields',maskOptions(q['sheet-fields'])]:[];
      return call(cmd,await file('file'),dest,...opt('sheet','fields'),...tableHeaders(q),...scoped);
    }
    case 'extract':return call(cmd,await pathInput(),dest,...opt('fields'));
    case 'convert':return call(cmd,await pathInput(),dest);
    case 'fill':return call(cmd,await file('file'),await file('other'),dest,...opt('name','sheet'),...(q.pdf?['--pdf']:[]));
    case 'organize':return call(cmd,dir,dest,...opt('name','required','template'),...await prior('other','roster'));
    case 'tasks':{
      const {files}=taskInputs(q);
      const inputs=await Promise.all(files.map(n=>safeFile(dir,n)));
      let previous=await prior('other','previous');
      if(q.taskSource){
        const linked=await resolveTaskSource(ws,q.taskSource);
        if(q.taskSource.role==='previous')previous=['--previous',linked];
        else inputs.unshift(linked);
      }
      return call(cmd,...inputs,dest,...previous,...opt('as-of'));
    }
    case 'index':return call(cmd,dir,dest);
    case 'catalog':return call(cmd,option(q.template),await file('file'),dest,...opt('sheet','as-of'));
    case 'inbox':return call(cmd,dir,dest,'--history',ws.rules);
    case 'run':return buildRun(ws,q,base,dest);
    case 'export-skill':{
      assert(q.confirm===true,'请先预览并确认导出');
      assert(q.exportStamp===await exportStamp(ws,q),'规则或名称已变化，请重新预览再导出');
      await fs.mkdir(dest,{mode:0o700});
      return call(cmd,await safeFile(ws.rules,part(q.rule)),path.join(dest,part(q.name)),'--confirm');
    }
    case 'report':{
      assert(q.file&&q.other,'请分别选择本期表与上期表');
      const analysis={group:option(q.group),value:option(q.value),'html-only':!!q.lite};
      for(const k of ['goal','date','threshold','sheet','previous-sheet'])if(option(q[k]))analysis[k]=option(q[k]);
      const report={period:option(q.period)||'月报','text-only':!!q.lite,theme:option(q.theme)||'蓝'};
      if(option(q.label))report.label=option(q.label);
      const plan={version:2,title:'经营'+report.period,steps:[
        {id:'看板',command:'analyze',inputs:[q.file,q.other],options:analysis},
        {id:'汇报',command:'report',inputs:['@看板/分析结果.json'],options:report},
        {id:'跟进',command:'tasks',inputs:['@汇报/跟进清单.csv']}
      ]};
      const conf=path.join(base,'本次方案.json');await save(conf,plan);
      return call('workflow',conf,dir,dest,...cached);
    }
    default:throw Error('未支持的任务类型');
  }
}
async function compareRun(input,r,out){
  if(!input?.target)return;
  const cfg=out?path.join(out,'流程.json'):input.config;
  const args=[cfg,input.source,input.target,...input.verify];
  if(out)args.push('--issues',path.join(out,'核对定位.csv'));
  const report=r.compare=await cli('verify',args);
  assert(typeof report.通过==='boolean','未获得有效核对结论，请重新核对成品。');
  if(!out)return;
  await save(path.join(out,'成品核对.json'),report);
  if(!report.通过){
    const lines=['成品核对未通过','',
      '人工成品 '+report.期望行数+' 行，处理结果 '+report.结果行数+' 行。',
      '共核对 '+report.核对单元格+' 个单元格，差异 '+report.差异单元格+' 个，待复核 '+report.待复核+' 行。','',
      report.诊断?.摘要,report.诊断?.建议];
    await fs.writeFile(path.join(out,'成品核对.txt'),lines.join('\n')+'\n',{flag:'wx',mode:0o600});
  }
}
const wholeInbox=q=>['workflow','inbox','organize','index'].includes(q.cmd)||['extract','convert'].includes(q.cmd)&&!q.file;
async function previewStamp(ws,q){
  const all=wholeInbox(q);
  let sources;
  if(q.cmd==='run'){
    const {source,target,config}=await runInputs(ws,q);
    sources=[source,target,config].filter(Boolean);
  }else sources=all?[ws.input]:await Promise.all(selection(q).map(f=>safeFile(ws.input,f)));
  const linked=q.cmd==='tasks'&&q.taskSource?await resolveTaskSource(ws,q.taskSource):null;
  const inboxHashes=linked?new Map():null;
  if(linked)sources.push(linked);
  if(q.cmd==='apply-multi'&&q.planId)sources.push(await linkedPlan(ws,q.planId));
  if(q.cmd==='inbox')sources.push(ws.rules);
  const opts=Object.keys(q).sort().filter(k=>q.cmd!=='infer'||!['choice','choiceStamp'].includes(k)).map(k=>[k,q[k]]);
  const hash=createHash('sha256').update(JSON.stringify(opts));
  if(!q['as-of']&&['catalog','workflow','report','tasks'].includes(q.cmd))hash.update(dateKey(new Date()));
  for(const f of sources){
    if(guarded(q)){
      const st=await fs.lstat(f);
      if(q.cmd==='tasks')assert(st.isFile(),'请选择单个台账文件，不能使用文件夹。');
      if(isMulti(q))assert(st.isFile()&&st.nlink===1,'多表学习和复用只接受普通文件，请勿选择文件夹或链接。');
      hash.update(outputRevision(st));
    }
    const contents=await digest(f);
    // resolveTaskSource checks the original bytes. Compare the same file
    // digest format for all selected copies before combining the lists.
    if(linked&&f!==linked)inboxHashes.set(contents,path.relative(ws.input,f));
    if(linked&&f===linked&&inboxHashes.has(contents))
      throw Error('收件箱中的「'+inboxHashes.get(contents)+'」与关联清单内容相同。请取消重复选择，或移除关联后再预演。');
    hash.update(contents);
  }
  const stamp=hash.digest('hex');
  if(q.cmd!=='infer')return stamp;
  // Each option contains all earlier choices. Check it against the last
  // question on these exact files, then bind the answer to its own preview.
  if(q.choice){
    const prior=q.choice.split(',').slice(0,-1).join(',');
    assert(q.choiceStamp===fingerprint(['question',fingerprint([stamp,prior])]),
      '原表、成品或上次选择已变化，请从头重新预演。');
  }
  return fingerprint([stamp,q.choice||'']);
}
export async function preview(ws,q){
  assert(isMulti(q)||['clean','combine','collect','diff','lookup','reconcile','check','mask','catalog','inbox','workflow','report','run','organize','tasks'].includes(q.cmd),'此操作无需预演');
  validateDemo(q);
  const base=await fs.mkdtemp(path.join(ws.root,'.office-dazi-'));
  try{
    const original=guarded(q)?await previewStamp(ws,q):null;
    const [cmd,args,input]=await build(ws,q,base);
    const stamp=original??await previewStamp(ws,q);
    const params=args.filter(x=>x!=='--checkpoint');
    const r=await cli(cmd,[...params,cmd==='workflow'?'--preview':'--dry-run']);
    await compareRun(input,r);
    assert(stamp===await previewStamp(ws,q),'预演期间资料发生变化，请重新预演');
    r.previewStamp=isMulti(q)&&r.需确认?fingerprint(['question',stamp]):stamp;
    delete r.output;
    if(isMulti(q))delete r.输出;
    return r;
  }finally{await fs.rm(base,{recursive:true,force:true});}
}
export async function executeJob(ws,q,source,created,timer){
  assert(typeof q?.cmd==='string'&&Object.hasOwn(titles,q.cmd),'请选择有效任务');
  validateDemo(q);
  let expected,initialError;
  if(isMulti(q)&&!source&&!timer)assert(q.previewStamp,'请先预演，确认处理步骤后再保存。');
  if(Object.hasOwn(q,'previewStamp')){
    const {previewStamp:stamp,...params}=q;
    const current=await previewStamp(ws,params).catch(e=>{
      if(guarded(q))throw Error(e.message+' 请核对选择后重新预演。');
      throw e;
    });
    if(q.cmd==='infer')assert(stamp!==fingerprint(['question',current]),'请先回答预演中的问题，核对通过后再保存。');
    assert(stamp===current,'资料、参数或规则已变化，请重新预演');
    expected=stamp;
    q=params;
  }else if(guarded(q)){
    // Repeats, schedules and legacy callers use current files. Bind them
    // before announcing the new job, while preserving failed job records.
    try{expected=await previewStamp(ws,q);}catch(e){initialError=e;}
  }
  const id=timer?.job??uid();
  assert(idPattern.test(id),'任务编号无效');
  const base=path.join(ws.results,id);
  await fs.mkdir(base,{mode:0o700});
  let label=q.file;
  if(q.cmd==='infer')label=q.other+(q['target-sheet']?' ['+q['target-sheet']+']':'');
  else if(q.cmd==='apply-multi'&&Array.isArray(q.files))label=q.files[0]+(q.files.length>1?' 等 '+q.files.length+' 份文件':'');
  else if(q.cmd==='tasks'&&Array.isArray(q.files)){
    const count=q.files.length+(q.taskSource?.role==='new'?1:0);
    label=count?count+' 份新增清单'+(q.other||q.taskSource?.role==='previous'?'和上期台账':''):'仅滚动上期台账';
    if(q.taskSource)label+=' · 关联结果';
  }else if(q.cmd==='collect'&&Array.isArray(q.files))label=q.files.length+' 份表格';
  else if(q.cmd==='combine'&&Array.isArray(q.files)){
    label=q.files.length+' 份表格'+(typeof q.by==='string'&&q.by?' · 按'+q.by.slice(0,50)+'拆分':'');
  }else if(q.cmd==='catalog')label=templates.find(t=>t.id===q.template)?.title;
  else if(q.cmd==='run'||q.cmd==='export-skill')label=q.rule;
  const job={kind:'office-dazi-job',id,cmd:q.cmd,params:q,title:titles[q.cmd]+(label?' · '+label:''),created:new Date(),state:'运行中',owner:process.pid,parent:source};
  if(timer)job.timer=timer;
  const file=path.join(base,'任务.json');
  await save(file,job);
  created?.(id);
  let stage;
  try{
    if(q.cmd==='apply-multi'&&q.file){
      // Retain the approved plan even on missing-file failures. Subsequent
      // retries can use new tables, but must not silently switch plans.
      const previous=timer?.source||source;
      if(previous)job.planDigest=(await getJob(ws,previous)).planDigest;
      if(!initialError)job.planDigest=await checkInboxPlan(ws,q.file,job.planDigest);
    }
    if(initialError)throw initialError;
    // Keep unverified files (including checkpoint progress) outside the job.
    // The staging directory shares the results volume, so publication is a
    // rename, not a second copy of large input or output files.
    if(expected)stage=await fs.mkdtemp(path.join(ws.results,'.核验-'));
    const work=stage??base;
    let r,failure;
    try{
      const [cmd,args,input]=await build(ws,q,work,source);
      r=await cli(cmd,args);
      if(isMulti(q)){
        assert(!r.需确认,'有多种可行方案，请重新预演并选择处理方式后再保存。');
        assert(r.通过===true,'多表核对未通过，未保存流程。请核实资料后重新预演。');
        if(q.cmd==='infer')job.planDigest=await digest(await safeFile(work,'产物/流程.json'));
      }
      if(q.cmd==='mask')r.maskFiles=await (await import('./masked-bundle.mjs')).maskManifest(path.join(work,'产物'),r);
      if(!q.demo&&!r.paused&&['tasks','extract','report'].includes(q.cmd)){
        const linked=await sealTaskSource(work,id,q.cmd,r);
        if(linked)r.taskSource=linked;
      }
      if(!stage)job.result=r;
      await compareRun(input,r,path.join(work,'产物'));
    }catch(e){failure=e;}
    if(stage){
      const actual=await previewStamp(ws,q).catch(()=>null);
      assert(actual===expected,'执行期间资料或规则发生变化，或无法完成复核。本次结果未交付，请重新预演。');
      if(failure&&guarded(q))throw failure;
      // Unchanged inputs may still yield a resumable, partially completed
      // workflow. Preserve that checkpoint even if the worker reported an error.
      for(const name of ['本次方案.json','产物']){
        const from=path.join(stage,name),to=path.join(base,name);
        if(!await exists(from))continue;
        assert(!await exists(to),'任务目录已有同名文件，本次未覆盖');
        await fs.rename(from,to);
      }
      if(q.cmd==='collect'&&r?.output===path.join(stage,'产物','表格合集.xlsx'))r.output=path.join(base,'产物','表格合集.xlsx');
      for(const key of ['output','输出'])if(r?.[key]===path.join(stage,'产物'))r[key]=path.join(base,'产物');
    }
    if(failure)throw failure;
    if(stage)job.result=r;
    job.review=r.review??Math.max(0,...(r.completed??[]).map(c=>c.result.review||0));
    job.detail=r.paused||r.summary&&typeof r.summary==='string'&&r.summary||
      (r.completed?r.completed.length+' 步完成':r.rows!=null?'输出 '+r.rows+' 行':r.total!=null?'处理 '+r.total+' 项':'处理完成');
    if(q.cmd==='collect')job.detail=r.count+' 张工作表，共 '+r.cells+' 个单元格';
    if(isMulti(q))job.detail=r.来源表数+' 张原表，计入 '+r.计入行数+' 行，排除 '+r.排除行数+' 行，输出 '+r.结果行数+' 行';
    if(q.cmd==='run')job.detail='计入 '+r.accepted+' 行，排除 '+r.skipped+' 行，待复核 '+r.review+' 行'+
      (r.compare?.通过===false?'，成品核对未通过，请查看成品核对.txt':'');
    if(q.cmd==='check')job.detail='检查 '+r.total+' 行，发现 '+r.review+' 项';
    if(q.cmd==='mask')job.detail='已遮盖 '+r.masked+' 个单元格，分享前请复查';
    if(q.cmd==='tasks')job.detail='共 '+r.total+' 项，逾期 '+r.overdue+' 项，当日到期 '+r.dueToday+' 项，待复核 '+r.review+' 项'+(r.skipped?'，排除 '+r.skipped+' 行':'');
    if(q.cmd==='organize')job.detail='已归档 '+r.archived+' 份，缺件 '+r.missing+' 项，待复核 '+r.review+' 项';
    job.state=r.paused?'已暂停':r.compare?.通过===false||job.review||r.alerts||r.missing||r.pending||r.overdue||r.completed?.some(s=>s.result.alerts||s.result.missing||s.result.pending||s.result.overdue)?'需核对':'已完成';
  }catch(e){job.state='失败';job.error=e.message;}
  finally{
    if(stage)await fs.rm(stage,{recursive:true,force:true,maxRetries:2}).catch(()=>{
      job.error=(job.error||'')+'本次临时目录未能清理，请检查工作区的文件权限。';
    });
  }
  job.finished=new Date();
  await save(file,job);
  return job;
}
export async function repeat(ws,id,created){
  const job=await getJob(ws,id);
  assert(job.state!=='运行中','上一次任务仍在运行，请稍后再试');
  assert(job.cmd!=='export-skill','导出需要重新确认');
  assert(job.params?.cmd===job.cmd,'任务记录与原参数不一致，请重新选择任务');
  return executeJob(ws,job.params,id,created);
}

async function timers(ws){
  const a=[];
  for(const n of await fs.readdir(ws.timers)){
    if(!/^\d{13}-[0-9a-f]{8}\.json$/.test(n))continue;
    try{
      const item=await read(await safeFile(ws.timers,n));
      assert(validTimer(item,n),'计划内容异常');
      a.push(item);
    }catch{a.push({id:n.slice(0,-5),title:'计划文件异常，请检查「计划」目录',enabled:false,invalid:true});}
  }
  return a;
}

const fingerprint=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function validateTimerSource(ws,job,item){
  assert(job,'请先从「任务记录 → 已撤销」恢复原任务，或从新任务创建计划');
  assert(job.params?.cmd===job.cmd,'任务记录与原参数不一致，请重新选择任务');
  assert(!job?.params?.demo&&!demoCommands.has(job?.cmd)&&!demoCommands.has(job?.params?.cmd),
    '示例和演示任务不能设为定时计划，请使用自己的资料新建任务');
  assert(['已完成','需核对'].includes(job.state)&&job.cmd!=='export-skill','只能为成功执行的任务建立计划');
  assert(job.cmd!=='infer','多表学习需要人工确认。请先复用已学流程，再为复用任务设置定时。');
  if(job.cmd==='apply-multi'){
    if(job.params.planId)await linkedPlan(ws,job.params.planId);
    else await checkInboxPlan(ws,job.params.file,job.planDigest);
  }
  assert(job.result?.compare?.通过!==false,'成品核对未通过，请修正后再设为定时');
  assert(!item?.sourceStamp||item.sourceStamp===fingerprint(job.params),'原任务设置有变化，请从核对过的任务重新创建计划');
  // A rule folder can be replaced between scheduling and running the task.
  if(job?.params?.cmd==='run')await assertRuleMode(ws,job.params);
  if(job.cmd==='tasks'&&job.params.taskSource)await resolveTaskSource(ws,job.params.taskSource);
}

const timerFile=(ws,id)=>path.join(ws.timers,id+'.json');
async function currentTimer(ws,id){
  assert(typeof id==='string'&&idPattern.test(id),'计划编号无效');
  const item=await read(await safeFile(ws.timers,id+'.json')).catch(()=>null);
  assert(validTimer(item,id+'.json'),'计划已移除或记录异常，请刷新列表');
  return item;
}
async function unstartedReservation(ws,item,view){
  // No task folder was ever published. Treat archived and partially written
  // folders as evidence of work: never restart those as fresh jobs.
  return item.result==='运行中'&&view.result==='已中断'&&item.job&&item.started&&item.sourceStamp&&
    !await exists(path.join(ws.results,item.job))&&!await exists(path.join(ws.archive,item.job));
}
async function timerView(ws,item,now){
  const latest=item.job?await getJob(ws,item.job).catch(()=>null):null;
  const view=describeTimer(item,latest,now);
  if(isDue(item,now)&&await exists(path.join(ws.timers,item.id+'-'+dateKey(now)+'.lock'))){
    view.next='今日到期，等待核实旧版运行状态';
    view.problem='发现旧版的执行记录锁。请先确认其他工作台是否仍在运行，避免重复处理。';
  }
  if(!latest&&!isDue(item,now)&&await unstartedReservation(ws,item,view)){
    view.unstarted=true;view.retryable=true;
    view.problem='服务中断，未找到本次任务记录。请检查上次处理确已结束，再决定是否从头重试。';
  }
  if(view.retryable){
    const source=await getJob(ws,item.source).catch(()=>null);
    try{await validateTimerSource(ws,source,item);}
    catch(e){view.retryable=false;view.problem=e.message;}
  }
  return view;
}
async function retryDetails(ws,item,now){
  assert(!isDue(item,now),'今天的计划已到执行时间，请等待自动处理后刷新列表');
  const source=await getJob(ws,item.source).catch(()=>null);
  await validateTimerSource(ws,source,item);
  assert(item.last&&item.job,'未找到需要手动重试的最近任务');
  const previous=await getJob(ws,item.job).catch(()=>null);
  const view=describeTimer(item,previous,now);
  const unstarted=!!(!previous&&await unstartedReservation(ws,item,view));
  if(!unstarted){
    assert(previous,'请先到任务记录恢复最近任务，再手动重试');
    assert(view.retryable&&previous.state===view.result,'最近一次执行无需重试或状态已变化，请刷新计划');
    assert((!previous.timer||previous.timer.id===item.id&&previous.timer.day===item.last)&&
      previous.cmd===source.cmd&&fingerprint(previous.params)===fingerprint(source.params),
      '最近任务与计划不一致，请核对原任务');
  }
  const params=source.params;
  const all=wholeInbox(params);
  const stamp=await previewStamp(ws,params);
  const files=all?(await listFiles(ws.input)).map(x=>x.name):selection(params);
  const proof=fingerprint([item,previous?.id,previous?.finished,previous?.state,params,stamp,dateKey(now)]);
  const info={unstarted,id:item.id,job:item.job,last:item.last,cmd:source.cmd,title:item.title,result:view.result,
    next:view.next,files,wholeInbox:all,rule:params.cmd==='run'?params.rule:undefined,
    ...(params.cmd==='tasks'&&params.taskSource?{taskSource:params.taskSource}:{}),
    paused:!item.enabled,stamp:proof};
  return {info,params:{...params,previewStamp:stamp}};
}

// Reserve the new job id before any work starts. Never present yesterday's
// successful output as today's result after a service interruption.
async function runTimer(ws,item,params,now,manual,unstarted=false){
  const file=timerFile(ws,item.id);
  const job=uid(),last=manual?item.last:dateKey(now);
  const pending={...item,last,job,manual,owner:process.pid,started:now.toISOString(),result:'运行中'};
  delete pending.problem;
  await save(file,pending);
  const context={id:item.id,job,day:last,manual,source:item.source};
  let started=false,result;
  try{
    result=await executeJob(ws,params,manual&&!unstarted?item.job:undefined,()=>{started=true;},context);
  }catch(e){
    // A stale manual confirmation can be repeated after the user checks
    // the new inputs. Never discard the previous result in this case.
    if(manual&&!started){await save(file,item);throw e;}
    pending.result='已中断';
    pending.problem='未能确认本次执行是否完成，请核对任务记录和磁盘空间。';
  }
  if(result){
    pending.result=result.state;
    if(result.error)pending.problem=String(result.error).slice(0,500);
  }
  delete pending.owner;
  await save(file,pending);
  return {id:job,state:pending.result};
}

async function createTimer(ws,q,now){
  const {id,cycle,time}=q;
  const job=await getJob(ws,id);
  await validateTimerSource(ws,job);
  const day=cycle==='daily'?1:Number(q.day);
  assert(['daily','weekly','monthly'].includes(cycle)&&clockTime(time),'请选择周期和 24 小时制时间');
  if(cycle!=='daily'){
    const supplied=typeof q.day==='string'||typeof q.day==='number';
    assert(supplied&&/^[1-9]\d?$/.test(String(q.day))&&day<=(cycle==='weekly'?7:31),'日期不在有效范围，请选择星期或每月几号');
  }
  const item={id:uid(),source:id,sourceStamp:fingerprint(job.params),title:job.title,cycle,time,day,enabled:true,start:dateKey(now)};
  if(time<=now.toTimeString().slice(0,5))item.start=dateKey(new Date(now.getFullYear(),now.getMonth(),now.getDate()+1));
  const key='create-'+fingerprint([id,cycle,day,time]);
  const saved=await withTimerLock(ws.timers,key,async()=>{
    const all=await timers(ws);
    assert(!all.some(x=>x.source===id&&x.cycle===cycle&&x.time===time&&(cycle==='daily'||x.day===day)),'已有相同计划，请在定时计划中查看或启用');
    await save(timerFile(ws,item.id),item);
    return item;
  });
  assert(saved,'相同计划正在保存，请刷新列表');
  return saved;
}
export async function schedule(ws,q,now=new Date()){
  const {op,id}=q;
  if(op==='list'){
    const result=[];
    for(const item of await timers(ws))result.push(await timerView(ws,item,now));
    return result;
  }
  if(op==='create')return createTimer(ws,q,now);
  assert(['pause','enable','remove','prepare-retry','retry'].includes(op),'没有找到对应的计划操作');
  assert(typeof id==='string'&&idPattern.test(id),'计划编号无效');
  const result=await withTimerLock(ws.timers,id,async()=>{
    const item=await currentTimer(ws,id);
    if(op==='prepare-retry')return (await retryDetails(ws,item,now)).info;
    if(op==='retry'){
      assert(q.confirm===true&&typeof q.stamp==='string'&&q.stamp,'请先核对本次资料并确认手动重试');
      const {info,params}=await retryDetails(ws,item,now);
      assert(q.stamp===info.stamp,'计划、资料、规则或执行记录已变化，请重新确认手动重试');
      return runTimer(ws,item,params,now,true,info.unstarted);
    }
    const file=timerFile(ws,id);
    if(op==='enable')await validateTimerSource(ws,await getJob(ws,item.source).catch(()=>null),item);
    if(op==='remove')await fs.unlink(file);
    else{item.enabled=op==='enable';await save(file,item);}
    return {ok:true};
  });
  assert(result,'该计划正在执行或保存，请稍后刷新列表');
  return result;
}

export async function tick(ws,now=new Date()){
  const ran=[];
  for(const entry of await timers(ws)){
    if(!isDue(entry,now))continue;
    await withTimerLock(ws.timers,entry.id,async()=>{
      const item=await currentTimer(ws,entry.id).catch(()=>null);
      if(!item||item.source!==entry.source||!isDue(item,now))return false;
      // Respect locks held by earlier versions without removing unknown files.
      if(await exists(path.join(ws.timers,item.id+'-'+dateKey(now)+'.lock')))return false;
      if(item.result==='运行中'&&(await timerView(ws,item,now)).result==='运行中')return false;
      let source;
      try{
        source=await getJob(ws,item.source);
        await validateTimerSource(ws,source,item);
      }catch(e){
        item.last=dateKey(now);
        delete item.job;delete item.owner;delete item.started;
        item.manual=false;
        item.result=/示例|演示/.test(e.message)?'示例不能定时处理，已暂停':
          /成品核对/.test(e.message)?'原任务未通过成品核对，已暂停':'原任务不可用，已暂停';
        item.problem=source?e.message:'请检查原任务是否已撤销，恢复并核对后再启用计划。';
        item.enabled=false;
        await save(timerFile(ws,item.id),item);
        return false;
      }
      const result=await runTimer(ws,item,source.params,now,false);
      ran.push(result.id);
      return true;
    });
  }
  return {ran};
}
