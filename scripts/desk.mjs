import {suggest} from './assistant.mjs';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {upload} from './upload.mjs';
import {moveInput} from './shelf.mjs';
import {pipeline} from 'node:stream/promises';
import {digest} from './checkpoint.mjs';
import {headerRow} from './header.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {isDemoRule} from './evolve.mjs';
import {parseArgs} from 'node:util';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {outputRevision,exportStamp,workspace,preview,history,details,repeat,moveJob,executeJob,jobPath,part,safeFile,listFiles,cli,options,option,schedule,tick} from './jobs.mjs';
import {templates} from './catalog.mjs';
import {parseCsv,decodeTable} from './io.mjs';

export {moveInput};
const assets=new Map([
  ['/',['index.html','text/html']],['/desk.css',['desk.css','text/css']],['/timer-panel.css',['timer-panel.css','text/css']],['/task-panel.css',['task-panel.css','text/css']],
  ['/multi-panel.css',['multi-panel.css','text/css']],
  ...['desk.js','multi-panel.mjs','library-panel.mjs','business-panel.mjs','learning-panel.mjs','timer-panel.mjs','task-panel.mjs','task-source.mjs','verification-panel.mjs','header-picker.mjs','mask-panel.mjs','experience.mjs','imports.mjs','results.mjs','result-panel.mjs'].map(name=>['/'+name,[name,'text/javascript']])
]);
const json=(res,v)=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(v));};
const isFile=async f=>fs.lstat(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
function launch(target,web=false){
  const [cmd,...args]=process.platform==='win32'?(web?['rundll32.exe','url.dll,FileProtocolHandler',target]:['explorer.exe',target]):
    [process.platform==='darwin'?'open':'xdg-open',target];
  const p=spawn(cmd,args,{stdio:'ignore',detached:true,windowsHide:true});
  p.on('error',()=>console.error('请手动打开 '+target));p.unref();
}
async function body(req){
  const chunks=[];let size=0;
  // A selection may include many long UTF-8 relative paths. Keep the
  // original limit on other actions, including workflow parameters.
  const max=4*1024*1024;
  assert(!(Number(req.headers['content-length'])>max),'参数过多，请分批处理');
  for await(const b of req){size+=b.length;assert(size<=max,'参数过多，请分批处理');chunks.push(b);}
  const q=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const scoped=['preview','run'].includes(q?.action)&&q.params?.cmd==='mask'&&typeof q.params['sheet-fields']==='string';
  assert(size<=65536||(scoped&&size<=196608)||['bundle','maskBundle','collect','collectPreview'].includes(q?.action),'参数过多，请分批处理');
  return q;
}
export async function getOutput(ws,q,res){
  const dir=await jobPath(ws,q.id);
  assert(typeof q.name==='string'&&q.name.startsWith('产物/')&&!q.name.includes('/~$'),'只能查看产物目录中的普通文件');
  const file=await safeFile(dir,q.name);
  const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const st=await handle.stat(),revision=outputRevision(st);
    const changed='文件已变化，请刷新结果列表后重新核对';
    assert(st.isFile(),'请选择文件');
    if(q.size!=null||q.mtimeMs!=null||q.revision!=null)
      assert(q.size===st.size&&q.mtimeMs===st.mtimeMs&&q.revision===revision,changed);
    let verified;
    if(q.masked===true){
      assert(q.action==='view'&&q.revision&&st.size>0,'请从脱敏副本清单重新打开预览。');
      const job=await details(ws,q.id);
      assert(job.cmd==='mask'&&['已完成','需核对'].includes(job.state)&&st.nlink===1&&Array.isArray(job.result?.maskFiles),'未找到已完成的脱敏任务，请重新脱敏。');
      const names=new Set(job.result.maskFiles.map(f=>f.name));
      const {maskSelection}=await import('./masked-bundle.mjs');
      const scope=await maskSelection(path.join(dir,'产物'),job,job.files.filter(f=>names.has(f.name)));
      verified=scope.find(item=>item.file.name===q.name)?.sha256;
      assert(verified,'只能预览本次生成的脱敏表，请重新核对副本。');
    }
    if(q.action==='download'){
      res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(file)));
      res.setHeader('Content-Length',st.size);
      if(!st.size)return res.end();
      return await pipeline(handle.createReadStream({end:st.size-1}),res);
    }
    assert(st.size<4*1024*1024,'文件较大，请下载后打开');
    assert(/\.(csv|tsv|txt|json|md|html)$/i.test(file),'请下载此文件');
    if(!st.size)return json(res,{text:'',empty:true});
    const bytes=await handle.readFile();
    assert(bytes.length===st.size&&outputRevision(await handle.stat())===revision,changed);
    if(verified)assert(createHash('sha256').update(bytes).digest('hex')===verified,'副本内容与脱敏时不一致，已停止预览，请重新脱敏。');
    if(/\.(csv|tsv)$/i.test(file)){
      const sheet=parseCsv(decodeTable(bytes,path.basename(file)),/\.tsv$/i.test(file)?'\t':',');
      const head=sheet.data.slice(0,101);
      if(!head.length)return json(res,{text:'',empty:true});
      return json(res,{...(verified?{maskVerified:true}:{}),rows:head.map(row=>row.slice(0,100)),total:sheet.data.length-1,wide:head.some(row=>row.length>100)});
    }
    return json(res,{text:bytes.toString('utf8').replace(/^\uFEFF/,'')});
  }finally{await handle.close();}
}
export async function libraryScope(ws,id){
  const dir=await jobPath(ws,id);
  const file=await safeFile(dir,'产物/索引报告.json');
  const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const st=await handle.stat();
    assert(st.isFile()&&st.size<=8*1024*1024,'索引报告超过 8 MiB，请参照原报告手填来源');
    const manifest=JSON.parse(await handle.readFile('utf8'));
    assert(Array.isArray(manifest.sources),'未找到建库时的字段记录，请查看索引报告');
    const tables=[];
    for(const source of manifest.sources)for(const t of source.parts??[]){
      if(!t.fields?.length||!t.sheet)continue;
      if(tables.length>=200)return {tables,more:true};
      tables.push({file:source.file,sheet:t.sheet,rows:t.rows,fields:t.fields,units:t.units??[]});
    }
    return {tables,more:false};
  }finally{await handle.close();}
}
export function libraryQueryArgs(dir,q){
  const args=[dir,option(q.question)];
  if(!q.search){
    const key=option(q.whereField),val=option(q.whereValue);
    assert(!key===!val&&!key.includes('='),'请同时填写筛选字段和精确匹配值，或同时清空两项');
    if(key)args.push('--where',key+'='+val);
    if(q.from&&q.to)assert(option(q.from)<=option(q.to),'起始日期不能晚于截止日期');
  }
  return [...args,...options(q,q.search?['file','sheet']:['as-of','file','sheet','value','group','date','from','to'])];
}
export async function columns(ws,name,tool,header,showRows=false,sheet){
  const file=await safeFile(ws.input,name);
  assert(/\.(xlsx|csv|tsv)$/i.test(file)||tool==='infer'&&/\.xlsm$/i.test(file),
    tool==='infer'?'请选择 XLSX、XLSM、CSV 或 TSV 表格':'请选择 XLSX、CSV 或 TSV 表格');
  assert((await fs.stat(file)).size<=32*1024*1024,'表格超过 32 MB，请手动填写字段名');
  if(tool==='infer'){
    assert(!showRows&&header===undefined&&!sheet,'多表学习仅需从成品中选择工作表。');
    return cli('inspect',['--for','infer',file]);
  }
  if(['report','catalog'].includes(tool))assert(!showRows&&header===undefined,'此工具暂不支持指定表头行');
  if(['clean','lookup','diff','combine','reconcile','check','mask','run','verify','learn','report','catalog'].includes(tool)){
    const args=['--for',tool==='run'?'verify':tool,file];
    if(showRows===true){
      args.push('--preview-rows');
    }else if(header!==undefined&&header!==''){
      const {headerRow}=await import('./header.mjs');
      args.push('--header',String(headerRow(header)));
    }
    if(sheet&&/\.xlsx$/i.test(name))args.push('--sheet',option(sheet));
    return cli('inspect',args);
  }
  assert(!showRows&&header===undefined,'此工具暂不支持指定表头行');
  const sheets=await cli('inspect',[file]);
  return sheets.map(s=>({name:s.来源.slice(path.basename(name).length+3),row:s.表头行,columns:s.字段.map(f=>f.raw??f.name).filter(Boolean)}));
}
export async function listRules(ws){
  const rules=(await fs.readdir(ws.rules,{withFileTypes:true})).filter(e=>e.isDirectory()&&!e.name.startsWith('.')).map(e=>e.name);
  const enabledRules=[],demoRules=[];
  for(const name of rules){
    const dir=path.join(ws.rules,name);
    try{
      if(await isDemoRule(dir))demoRules.push(name);
      else if((await isFile(path.join(dir,'流程.json')))?.isFile())enabledRules.push(name);
    }catch{
      // A damaged history is still visible for diagnosis but cannot be
      // selected to process personal files or take down the whole desk.
    }
  }
  return {rules,enabledRules,demoRules};
}
async function learnFromDesk(ws,q,dir,stat){
  const trial=q.op==='trial';
  if(!trial)assert(q.confirm===true,'请确认在本机保留学习样例');
  assert(!await isDemoRule(dir),'旧版演示库已停用。请新建个人规则库学习自己的原表和成品。');
  if(q.mode==='new')assert(!stat,'已有同名规则库。请换个名称，或先打开已有规则再点「补充样例或纠错」。');
  if(q.mode==='append')assert(stat,'找不到之前的规则库，请返回规则学习重新选择。');
  const pairs=[[q.file,q.other]];
  if(q.more||q.finished){
    assert(q.more&&q.finished,'请同时选择第二组原表和对应的成品');
    assert(!option(q.replace),'纠错时请只选择要修正的一组样例，并清空第二组。');
    pairs.push([q.more,q.finished]);
  }
  const args=[dir],files=[];
  const settings=options(q,['key','filter','sort','group','replace']);
  for(const key of ['header','target-header']){
    const v=q[key];
    if(v===undefined||typeof v==='string'&&!v.trim())continue;
    try{settings.push('--'+key,String(headerRow(v)));}
    catch(e){throw Error((key==='header'?'原表':'成品')+e.message);}
  }
  const sheets=['source-sheet','target-sheet'].map(k=>option(q[k]));
  if(sheets[0])settings.push('--source-sheet='+sheets[0]);
  if(sheets[1])settings.push('--target-sheet='+sheets[1]);
  const seen=new Set();
  for(const [i,pair] of pairs.entries()){
    const ids=[];
    for(const name of pair){
      const file=await safeFile(ws.input,name);
      const info=await fs.stat(file);
      assert(info.isFile()&&/\.(xlsx|tsv|csv)$/i.test(file),'学习样例请选择 CSV、TSV 或 XLSX 文件。');
      ids.push(info.dev+'-'+info.ino);
      files.push(file);args.push(file);
    }
    assert(ids[0]!==ids[1]||/\.xlsx$/i.test(pair[0])&&sheets.every(Boolean)&&sheets[0]!==sheets[1],
      '第 '+(i+1)+' 组请选择不同的原表和成品。同一 Excel 文件请分别指定两个不同的工作表。');
    assert(!ids.some(id=>seen.has(id)),'第二组请使用另一批原表和成品，或清空第二组。');
    ids.forEach(id=>seen.add(id));
  }
  args.push(...settings);
  async function stamp(){
    const history=path.join(dir,'规则履历.json');
    const hashes=[];
    for(const file of files)hashes.push(await digest(file));
    if(await isFile(history))hashes.push(await digest(await safeFile(ws.rules,q.rule+'/规则履历.json')));
    return createHash('sha256').update(JSON.stringify([args,hashes])).digest('hex');
  }
  const message='样例、配置或规则库可能有变化，请重新点「先试学」并核对结果。';
  if(trial){
    const trialStamp=await stamp();
    const result=await cli('evolve',[...args,'--dry-run']);
    assert(trialStamp===await stamp(),message);
    return {...result,trialStamp};
  }
  if(q.trialStamp||settings.length||pairs.length===2||q.mode==='append')
    assert(q.trialStamp&&q.trialStamp===await stamp(),message);
  return cli('evolve',args);
}
export async function rule(ws,q){
  const name=part(q.rule),dir=path.join(ws.rules,name),stat=await isFile(dir);
  if(stat)assert(stat.isDirectory(),'请直接使用规则库目录');
  if(q.op==='versions')return cli('versions',[dir]);
  if(q.op==='preview'){
    const stamp=await exportStamp(ws,q);
    const result=await cli('export-skill',[dir,path.join(ws.root,part(q.name))]);
    assert(stamp===await exportStamp(ws,q),'当前规则已变化，请重新预览');
    return {...result,exportStamp:stamp};
  }
  if(q.op==='evolve'||q.op==='trial')return learnFromDesk(ws,q,dir,stat);
  assert(q.confirm===true&&['adopt','rollback'].includes(q.op),'请确认规则版本变更');
  return cli(q.op,[dir,option(q.version),'--confirm']);
}
export async function startDesk(dir,{port=0,open=false,watch=true}={}){
  const ws=await workspace(dir),token=randomBytes(24).toString('hex');
  const env=await cli('doctor',[]);
  let origin,busy=false,running=null;
  const keep=new Set();
  async function locked(fn){
    assert(!busy,'正在处理其他任务，请稍后再试');
    busy=true;
    try{return await fn();}finally{busy=false;running=null;}
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    try{
      if(!origin||'http://'+req.headers.host!==origin||req.headers.origin&&req.headers.origin!==origin){
        res.statusCode=403;return res.end();
      }
      const url=new URL(req.url,origin);
      if(req.method==='GET'&&assets.has(url.pathname)){
        const [file,mime]=assets.get(url.pathname);
        res.setHeader('Content-Type',mime+'; charset=utf-8');
        return res.end(await fs.readFile(new URL('../web/'+file,import.meta.url)));
      }
      if(req.method!=='POST'||req.headers['x-dazi']!==token){
        res.statusCode=403;return json(res,{error:'会话已失效。请使用启动窗口中的链接重新打开。'});
      }
      if(url.pathname==='/upload')return json(res,await locked(()=>upload(ws,url.searchParams.get('name'),req,url.searchParams.get('mode'))));
      assert(url.pathname==='/api','接口不存在');
      const q=await body(req);
      if(q.action==='suggest')return json(res,await suggest(q));
      if(q.action==='state'){
        return json(res,{root:ws.root,env,busy,running,inputs:await listFiles(ws.input),shelf:await listFiles(ws.shelf),
          jobs:await history(ws),...await listRules(ws),timers:await schedule(ws,{op:'list'})});
      }
      if(q.action==='columns')return json(res,await columns(ws,q.name,q.tool,q.header,q.showRows,q.sheet));
      if(q.action==='templates')return json(res,templates);
      if(q.action==='details')return json(res,await details(ws,q.id));
      if(q.action==='taskSource')return json(res,await locked(async()=>{
        const {resolveTaskSource}=await import('./task-source.mjs');
        const job=await details(ws,q.id),source=job.result?.taskSource;
        assert(source&&source.id===q.id,'这份结果没有可用的清单，请重新处理原件后再试。');
        await resolveTaskSource(ws,source);
        return source;
      }));
      if(['download','view'].includes(q.action))return await getOutput(ws,q,res);
      if(['bundle','maskBundle','collect','collectPreview'].includes(q.action)){
        const {bundle}=await import('./bundle.mjs');
        return await locked(()=>bundle(ws,q,res));
      }
      if(q.action==='libraryScope')return json(res,await libraryScope(ws,q.id));
      if(q.action==='query'){
        const f=await safeFile(await jobPath(ws,q.id),'产物');
        return json(res,await cli(q.search?'search':'ask',libraryQueryArgs(f,q)));
      }
      if(q.action==='folder'){
        let folder=q.id?await jobPath(ws,q.id):q.input?ws.input:ws.root;
        if(q.id&&await isFile(path.join(folder,'产物')))folder=await safeFile(folder,'产物');
        launch(folder);return json(res,{folder});
      }
      if(q.action==='preview')return json(res,await locked(()=>preview(ws,q.params)));
      if(q.action==='rule'){
        // Read-only snapshots should not block starting a job from the same page.
        const readOnly=['versions','preview'].includes(q.op);
        return json(res,await (readOnly?rule(ws,q):locked(()=>rule(ws,q))));
      }
      if(q.action==='timer')return json(res,await locked(()=>schedule(ws,q)));
      if(q.action==='move')return json(res,await locked(()=>moveJob(ws,q.id,!!q.restore)));
      if(q.action==='shelf')return json(res,await locked(()=>moveInput(ws,q)));
      if(q.action==='run'||q.action==='repeat'){
        const promise=new Promise((resolve,reject)=>{
          const created=id=>{running=id;resolve({id});};
          const task=locked(()=>q.action==='run'?executeJob(ws,q.params,null,created):repeat(ws,q.id,created));
          keep.add(task);
          task.catch(reject).finally(()=>keep.delete(task));
        });
        return json(res,await promise);
      }
      throw Error('无法识别此操作');
    }catch(e){
      if(res.destroyed||res.writableEnded)return;
      if(res.headersSent)return res.destroy();
      res.statusCode=400;json(res,{error:e.message});
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+server.address().port;
  const link=origin+'/#'+token;
  if(open)launch(link,true);
  const check=()=>{
    if(busy)return;
    const task=locked(()=>tick(ws));
    keep.add(task);
    task.catch(e=>console.error(e.message)).finally(()=>keep.delete(task));
  };
  const clock=watch?setInterval(check,30000):null;
  if(watch)check();
  server.on('close',()=>clearInterval(clock));
  return {server,link,close:async()=>{clearInterval(clock);server.close();await Promise.allSettled(keep);}};
}
export async function desk(cmd,args){
  const {positionals:p,values:o}=parseArgs({args,allowPositionals:true,options:{open:{type:'boolean'},port:{type:'string'},...(cmd==='schedule'?{stamp:{type:'string'},confirm:{type:'boolean'}}:{})}});
  const dir=p.shift()||'outputs/工作台';
  if(cmd==='desk'){
    assert(!p.length,'desk [工作目录] [--open] [--port 端口]');
    const {link}=await startDesk(dir,{port:Number(o.port??0),open:o.open});
    console.log('办公搭子已启动。请在本机浏览器打开以下私有链接，勿转发。\n'+link+'\n工作区 '+path.resolve(dir)+'\n保持本窗口开启可运行计划。按 Ctrl+C 退出。');
    return;
  }
  const ws=await workspace(dir);
  if(cmd==='history')return history(ws);
  if(cmd==='tick')return tick(ws);
  if(cmd==='schedule'){
    const [op='list',id,cycle,time,day]=p;
    if(op==='create')assert(p.length===4||p.length===5,'请提供原任务编号、周期、时间和可选日期');
    else assert(op==='list'?p.length<=1:p.length===2,'请检查计划操作和计划编号');
    if(op!=='retry')assert(o.stamp===undefined&&!o.confirm,'仅手动重试可使用确认参数');
    return schedule(ws,{op,id,cycle,time,day,confirm:o.confirm,stamp:o.stamp});
  }
  if(cmd==='repeat')return repeat(ws,p[0]);
  assert(p.length===1,'请指定工作目录及任务编号');
  return moveJob(ws,p[0],cmd==='restore');
}
