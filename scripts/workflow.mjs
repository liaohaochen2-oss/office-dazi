// A plan is a data file. No shell, dynamic module names, arbitrary output paths
// or profile mutations are available to steps.
import {taskInputs} from './task-inputs.mjs';
import {maskOptions} from './mask-options.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {profile,defaults} from './profile.mjs';
import {office} from './office.mjs';
import {checkedRun,hold} from './checkpoint.mjs';
import {templates} from './catalog.mjs';
import {indexPage} from './index-page.mjs';
import {headerRow} from './header.mjs';
import {validateExcelDates} from './v3.mjs';

const script=fileURLToPath(new URL('./dazi.mjs',import.meta.url));
const learned='source-sheet target-sheet header target-header';
const schema={
  clean:[1,1,'sheet header trim dates dedupe excel-dates'],
  combine:[1,100,'sheet header by key'],
  lookup:[2,2,'sheet right-sheet header right-header key right-key fields'],
  diff:[2,2,'sheet right-sheet header right-header key fields'],
  reconcile:[2,2,'sheet right-sheet header right-header key amount right-key right-amount'],
  check:[1,1,'sheet header required key previous previous-header previous-sheet threshold'],
  mask:[1,1,'sheet header fields sheet-fields'],
  catalog:[1,1,'id sheet as-of'],
  inbox:[1,1,'history'],
  index:[1,1,''],
  learn:[2,2,learned+' key filter sort group csv'],
  verify:[3,3,learned],
  run:[2,100,'csv template right'],
  batch:[2,2,'csv template'],
  extract:[1,1,'fields'],
  fill:[2,2,'name sheet pdf'],
  convert:[1,1,''],
  organize:[1,1,'roster required name sheet alias template fields as-of expiry'],
  analyze:[2,2,'group value date sheet previous-sheet year year-sheet threshold goal html-only'],
  report:[1,1,'title period label theme text-only formats'],
  tasks:[0,100,'previous as-of']
};
const toggles=['dedupe','excel-dates','pdf','html-only','text-only','csv'];
const txt=v=>typeof v==='string'&&v.trim()&&!/[\u0000-\u001f]/.test(v);
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const read=async f=>JSON.parse((await fs.readFile(f,'utf8')).replace(/^\uFEFF/,''));
const write=(file,v)=>fs.writeFile(file,JSON.stringify(v,null,2)+'\n',{flag:'wx',mode:0o600});
const checkKeys=(a,keys)=>assert(object(a)&&Object.keys(a).every(k=>keys.includes(k)),'不支持的方案字段，请核对方案格式');
const canonical=x=>x.normalize('NFKC').toLowerCase();

function parts(file){
  assert(txt(file)&&file.length<=1024&&!/[\\:*?"<>|]/.test(file),'请使用 / 分隔的相对路径');
  const names=file.split('/');
  assert(names.every(n=>n&&n===n.trim()&&!n.startsWith('.')&&!n.endsWith('.')),'路径不能含空段、隐藏项或上级目录 '+file);
  return names;
}
async function local(base,names){
  let f=base;
  for(const n of names){
    f=path.join(f,n);
    const st=await fs.lstat(f);
    assert(st.isDirectory()||st.isFile(),'不支持链接或特殊文件 '+n);
  }
  return f;
}
async function newPath(root,out,previous){
  let test=out;
  while(!await fs.lstat(test).catch(e=>{if(e.code!=='ENOENT')throw e;}))test=path.dirname(test);
  assert(test!==out,'输出已存在，请指定新目录');
  const actual=path.join(await fs.realpath(test),path.relative(test,out));
  if(previous){
    const prior=await fs.realpath(previous).catch(e=>{
      if(['ENOENT','ENOTDIR'].includes(e.code))throw Error('找不到上次的断点目录。请用 --resume 指定含执行记录.json 的结果目录');
      throw e;
    });
    const nested=path.relative(canonical(prior),canonical(actual));
    assert(nested==='..'||nested.startsWith('..'+path.sep)||path.isAbsolute(nested),'请将新结果放在上次断点目录之外');
  }
  const rel=path.relative(canonical(root),canonical(actual));
  assert(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'新目录需放在收件目录之外');
}
async function compile(plan,root,entries){
  checkKeys(plan,['version','title','steps']);
  assert(plan.version===2&&Array.isArray(plan.steps)&&plan.steps.length&&plan.steps.length<=32,'请选择 version 2 方案，支持 1 至 32 步');
  assert(plan.title===undefined||txt(plan.title)&&plan.title.length<=120,'方案标题应为简短文本');
  const ids=new Set(),stages=[];
  async function ref(key){
    assert(txt(key),'缺少输入路径');
    if(key.startsWith('$')){
      const entry=entries['path.'+key.slice(1)];
      assert(entry,'请配置记忆 path.'+key.slice(1));
      key=entry.value;
    }
    const names=parts(key);
    if(key.startsWith('@')){
      assert(ids.has(names[0].slice(1)),'找不到之前的步骤 '+names[0]);
    }else await local(root,names);
    return key;
  }
  for(const step of plan.steps){
    checkKeys(step,['id','command','inputs','options']);
    const {id,command,inputs}=step;
    assert(txt(id)&&/^[\p{L}\d_-]{1,36}$/u.test(id)&&!/^(?:con$|prn$|aux$|nul$|lpt\d$|com\d$|-)/.test(canonical(id))&&
      ![...ids].some(x=>canonical(x)===canonical(id)),'步骤名须唯一，使用文字、数字、横线或下划线。请勿以横线开头或使用系统保留名称');
    assert(typeof command==='string'&&Object.hasOwn(schema,command),'未允许的步骤 '+command);
    const [min,max,allowed]=schema[command];
    assert(Array.isArray(inputs)&&inputs.length>=min&&inputs.length<=max,id+' 输入数量不符');
    const files=await Promise.all(inputs.map(ref));
    const options={...defaults(command,entries),...step.options};
    checkKeys(step.options??{},allowed.split(' ').filter(Boolean));
    if(command==='clean'&&options['excel-dates']===true){
      validateExcelDates(files[0],options.dates,id);
      if(!files[0].startsWith('@'))assert((await fs.lstat(path.join(root,files[0]))).isFile(),id+' 请选择 XLSX 文件，不能选择目录。');
    }
    const paths=[];
    for(const [k,v] of Object.entries(options)){
      if(toggles.includes(k)){assert(typeof v==='boolean',id+' 选项 '+k+' 要求布尔值');continue;}
      if(command==='analyze'&&(k==='previous-sheet'||k==='year-sheet')){
        if(typeof v==='string'&&!v.trim()){delete options[k];continue;}
        assert(txt(v)&&!v.startsWith('--'),id+' 请填写工作表名');
        if(k==='year-sheet')assert(txt(options.year),id+' 选择去年工作表前，请用 year 指定去年同期表');
        continue;
      }
      if(k==='previous-sheet'){
        if(typeof v==='string'&&!v.trim()){delete options[k];continue;}
        assert(txt(options.previous)&&txt(v),id+' 请先用 previous 指定上期表，再用 previous-sheet 指定上期工作表名');
      }
      const lesson=command==='learn'||command==='verify';
      if((lesson||['clean','combine','lookup','diff','reconcile','check','mask'].includes(command))&&
          ['header','right-header','previous-header','target-header'].includes(k)){
        if(!lesson&&typeof v==='string'&&!v.trim()){delete options[k];continue;}
        if(k==='previous-header')assert(txt(options.previous),id+' 请先用 previous 指定上期表，再填写 previous-header 上期表头行号');
        try{options[k]=headerRow(v);}
        catch(e){throw Error(id+' 选项 '+k+' '+e.message);}
        continue;
      }
      if(k==='sheet-fields'){
        options[k]=maskOptions(Array.isArray(v)?JSON.stringify(v):v);continue;
      }
      if(k==='right'){
        assert(Array.isArray(v)&&v.length&&v.length<=100,'right 需要右表文件列表');
        options.right=await Promise.all(v.map(ref));continue;
      }
      assert((txt(v)&&!v.startsWith('--'))||Number.isFinite(v),id+' 未知选项值 '+k);
      if(['year','roster','previous','history'].includes(k)||command==='organize'&&k==='fields'||['run','batch'].includes(command)&&k==='template'){
        paths.push(k);options[k]=await ref(v);
      }
    }
    if(command==='catalog')assert(templates.some(t=>t.id===options.id),id+' 的岗位模板编号无效，请运行 catalog 查看可用模板');
    if(['diff','lookup','reconcile'].includes(command))assert(txt(options.key),id+' 需要填写用于匹配的列名 key');
    if(command==='lookup')assert(txt(options.fields),id+' 需要填写从参照表补入的列名 fields');
    if(command==='reconcile')assert(txt(options.amount),id+' 需要填写订单金额列名 amount');
    if(command==='clean'){
      for(const k of ['trim','dates','sheet'])if(Object.hasOwn(options,k))assert(txt(options[k]),id+' 请填写有效的 '+k+' 字段名');
      assert(options.dedupe||options.trim||options.dates,id+' 请至少选择一项清洗操作 trim、dates 或 dedupe');
    }
    if(command==='combine'){
      assert(files.length>1||txt(options.by),id+' 只选一张表时请填写拆分列 by');
      assert(new Set(files).size===files.length,id+' 请移除重复选择的表格');
    }
    if(command==='tasks'){
      try{taskInputs({files,other:options.previous,'as-of':options['as-of']});}
      catch(e){throw Error('步骤「'+id+'」'+e.message);}
    }
    if(command==='analyze')assert(options.group&&options.value,'分析需要 group 与 value');
    stages.push({id,command,inputs:files,options,paths});
    ids.add(id);
  }
  return stages;
}

// The original Excel CLI also runs independently. Keep its parsing and
// verification in one place, including verify's mismatch exit code.
async function excel(command,files,out,opts,preview){
  const argv=command==='run'||command==='batch'?[files[0],out,...files.slice(1)]:command==='learn'?[...files,out]:files;
  if(command==='verify'){
    await fs.mkdir(out,{mode:0o700});
    // Keep diagnostic files inside the managed result, never the input tree.
    if(!preview)opts.push('--issues',path.join(out,'核对定位.csv'));
  }
  const r=spawnSync(process.execPath,[script,command,...argv,...opts],{
    encoding:'utf8',maxBuffer:32*1024*1024,env:{...process.env,DAZI_CHILD:'1',DAZI_PREVIEW:''}
  });
  if(r.error)throw r.error;
  if(r.status!==0&&!(command==='verify'&&r.status===2))throw Error(r.stderr.trim().slice(-1000)||'表格处理失败');
  if(command==='verify'){
    const check=JSON.parse(r.stdout);
    assert(check.通过===(r.status===0),'验证报告与退出状态不一致，请重新独立验证');
    await write(path.join(out,'独立验证.json'),check);
    const result={passed:check.通过,cells:check.核对单元格,differences:check.差异单元格,review:check.待复核};
    // Keep the full evidence in the dedicated report only. The workflow log,
    // preview and offline page must not inherit raw difference examples.
    if(!result.passed&&check.诊断){
      const {摘要:summary,建议:advice}=check.诊断;
      if(typeof summary==='string'&&typeof advice==='string')result.diagnosis={summary,advice};
    }
    return result;
  }
  const x=await read(path.join(out,'核验.json'));
  return {accepted:x.accepted,skipped:x.skipped,review:x.review,pending:x.对账?.待处理项,check:x.回放};
}
async function perform(step,root,base,preview=false){
  const {id,command,options,paths}=step,out=path.join(base,id);
  const resolve=f=>f.startsWith('@')?local(base,parts(f.slice(1))):local(root,parts(f));
  const args=await Promise.all(step.inputs.map(resolve)),opts=[];
  if(command==='catalog'){
    assert(/^[a-zA-Z0-9_-]+$/.test(options.id??''),'catalog 需要模板 id');
    args.unshift(options.id);
  }
  for(const [k,v] of Object.entries(options)){
    if(k==='right'||k==='id')continue;
    if(toggles.includes(k)){if(v)opts.push('--'+k);continue;}
    opts.push('--'+k,paths.includes(k)?await resolve(v):String(v));
  }
  if(options.right)opts.push('--right',...await Promise.all(options.right.map(resolve)));
  if(command==='batch'&&(await fs.stat(args[0])).isDirectory()){
    for(const name of ['流程.json','核验.json'])await local(args[0],[name]);
  }
  const result=['run','learn','verify','batch'].includes(command)?
    await excel(command,args,out,opts,preview):await office(command,[...args,out,...opts]);
  delete result.output;
  if(command==='inbox')delete result.files;
  if(command==='check')delete result.issues;
  if(['clean','diff','combine','lookup','reconcile'].includes(command)){
    delete result.issues;
    delete result.preview;
  }
  const files=await fs.readdir(out);
  return {id,command,result,files};
}
export async function workflow(cmd,args){
  const {positionals:p,values:o}=parseArgs({args,allowPositionals:true,options:{
    'dry-run':{type:'boolean'},preview:{type:'boolean'},checkpoint:{type:'boolean'},resume:{type:'string',multiple:true},profile:{type:'string'}}});
  if(o.resume){
    assert(o.resume.length===1&&o.resume[0].trim(),'请只用一次 --resume 并指定上次的结果目录');
    o.resume=o.resume[0];
  }
  assert(p.length===3,'workflow 方案.json 收件目录 新目录');
  assert(!o.preview||!(o['dry-run']||o.resume||o.checkpoint),'预演不能与断点或预检同时使用');
  assert(!o['dry-run']||!(o.resume||o.checkpoint),'预检不会保存进度。请选择 --dry-run 或使用断点执行。');
  const entries=await profile(o.profile);
  const root=await fs.realpath(p[1]),output=path.resolve(p.at(-1));
  assert((await fs.stat(root)).isDirectory(),'请指定收件目录');
  await newPath(root,output,o.resume);
  let spec=p[0];
  if(spec==='老规矩'){
    assert(entries.workflow,'请用 --profile 指定记忆文件并先保存 workflow');
    spec=await local(root,parts(entries.workflow.value));
  }
  const plan=await read(spec);
  const steps=await compile(plan,root,entries);
  const effective={version:2,title:plan.title,steps:steps.map(({id,command,inputs,options})=>({id,command,inputs,options}))};
  if(o['dry-run'])return {dryRun:true,output,plan:effective};
  const parent=path.dirname(output);
  if(!o.preview)await fs.mkdir(parent,{recursive:true});
  if(o.checkpoint||o.resume)return checkedRun({steps,effective,output,root,previous:o.resume,perform});
  let staging=parent;
  if(o.preview)while(!await fs.stat(staging).catch(()=>null))staging=path.dirname(staging);
  const base=await fs.mkdtemp(path.join(staging,'.office-dazi-'));
  const record={title:plan.title,completed:[],paused:null};
  try{
    for(const step of steps){
      let done;
      try{done=await perform(step,root,base,!!o.preview);}catch(e){throw Error('步骤「'+step.id+'」失败。'+e.message,{cause:e});}
      record.completed.push(done);
      record.paused=hold(done);
      if(record.paused)break;
    }
    if(o.preview)return {preview:true,...record};
    await fs.writeFile(path.join(base,'打开结果.html'),indexPage(record,steps.length),{flag:'wx',mode:0o600});
    await write(path.join(base,'执行记录.json'),record);
    await write(path.join(base,'执行方案.json'),effective);
    await fs.mkdir(output,{mode:0o700});
    for(const name of await fs.readdir(base))await fs.rename(path.join(base,name),path.join(output,name));
    return {output,...record};
  }finally{await fs.rm(base,{force:true,recursive:true});}
}
