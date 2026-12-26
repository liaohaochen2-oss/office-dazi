// Task handoffs reference a fixed product of a finished job, never a user path.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const validId=id=>typeof id==='string'&&/^\d{13}-[0-9a-f]{8}$/.test(id);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const changed='来源清单或任务记录已变化，请重新运行来源任务，再选择清单预演。如需使用手工修订版，请另存后导入收件箱。';
const invalid='来源任务不符合条件，请从已完成或需核对的正式任务重新选择清单。';
const unavailable='找不到来源清单，原任务可能已撤销。请先恢复原任务，或重新选择来源。';
function requireSource(ok,message=changed){
  if(!ok)throw Error(message);
}
function target(cmd,r){
  if(!r||r.paused||r.dryRun||r.demo||r.finished===false)return;
  if(cmd==='extract'&&positive(r.tasks))return {role:'new',name:'产物/待办清单.csv'};
  if(cmd==='tasks'&&positive(r.total))return {role:'previous',name:'产物/任务台账.csv'};
  if(cmd==='report'&&Array.isArray(r.completed)){
    const report=r.completed.find(s=>s?.id==='汇报'&&s.command==='report');
    const tasks=r.completed.find(s=>s?.id==='跟进'&&s.command==='tasks');
    const summary=report?.result;
    if(summary&&!summary.dryRun&&!tasks?.result?.dryRun&&positive(tasks?.result?.total)&&
      (summary.review===undefined||positive(summary.review))&&
      (summary.files===undefined||Array.isArray(summary.files)&&summary.files.includes('跟进清单.csv')))
      return {role:'new',name:'产物/汇报/跟进清单.csv'};
  }
}
const stat=f=>fs.lstat(f,{bigint:true});
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.ctimeNs===b.ctimeNs&&a.size===b.size;
async function directory(f){
  const s=await stat(f);
  requireSource(s.isDirectory(),'来源目录不支持链接，请恢复原任务目录后再试。');
  return s;
}
// Check every directory component and the open file, including replacement
// during hashing. Never read the caller-supplied source.name as a path.
async function checked(base,name,read){
  const pieces=name.split('/'),leaf=pieces.pop(),dirs=[];
  let dir=path.resolve(base);
  dirs.push([dir,await directory(dir)]);
  for(const part of pieces){
    dir=path.join(dir,part);
    dirs.push([dir,await directory(dir)]);
  }
  const file=path.join(dir,leaf),s=await stat(file);
  requireSource(s.isFile()&&s.nlink===1n,'来源文件不支持链接或特殊文件，请恢复原件后再试。');
  const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    requireSource(same(s,await handle.stat({bigint:true})));
    const result=await read(handle,Number(s.size),s);
    requireSource(same(s,await handle.stat({bigint:true}))&&same(s,await stat(file)));
    for(const [d,before] of dirs)requireSource(same(before,await directory(d)));
    return result;
  }finally{await handle.close();}
}
async function readSource(base,id,spec,expectedSize){
  return checked(base,spec.name,async(handle,size)=>{
    requireSource(Number.isSafeInteger(size)&&(expectedSize===undefined||size===expectedSize));
    const hash=createHash('sha256'),buf=Buffer.alloc(128*1024);
    // All three writers emit a fixed one-line header, including for empty
    // results. Detect a missing data section even if the result says otherwise.
    let pastHeader=false,data=false;
    for(let offset=0;offset<size;){
      const {bytesRead:n}=await handle.read(buf,0,Math.min(size-offset,buf.length),offset);
      requireSource(n>0);
      const chunk=buf.subarray(0,n);
      hash.update(chunk);
      if(!data)for(const c of chunk){
        if(c===10||c===13)pastHeader=true;
        else if(pastHeader&&c!==32&&c!==9){data=true;break;}
      }
      offset+=n;
    }
    if(data)return {id,...spec,size,sha256:hash.digest('hex')};
  });
}
export async function sealTaskSource(base,id,cmd,r){
  const spec=target(cmd,r);
  if(!spec)return;
  requireSource(validId(id),invalid);
  try{
    return await readSource(base,id,spec);
  }catch(e){
    if(e.code==='ENOENT'||e.code==='ENOTDIR')return;
    if(e.code)throw Error('无法读取来源清单，请检查目录权限并重新运行来源任务。');
    throw e;
  }
}
export async function resolveTaskSource(ws,source){
  const id=source?.id;
  requireSource(validId(id)&&positive(source.size)&&typeof source.sha256==='string'&&
    /^[a-f0-9]{64}$/.test(source.sha256),invalid);
  const results=path.resolve(ws.results),base=path.join(results,id),file=path.join(base,'任务.json');
  try{
    const root=await directory(results);
    const {job,before}=await checked(base,'任务.json',async(handle,size,before)=>{
      requireSource(size<=64*1024*1024,invalid);
      return {job:JSON.parse(await handle.readFile('utf8')),before};
    });
    requireSource(job?.kind==='office-dazi-job'&&job.id===id&&job.cmd===job.params?.cmd&&
      ['已完成','需核对'].includes(job.state)&&!job.params?.demo&&!job.demo&&!job.sample&&
      !job.removed&&!job.archived,invalid);
    const spec=target(job.cmd,job.result);
    requireSource(spec&&job.result.taskSource,invalid);
    const expected={id,...spec,size:source.size,sha256:source.sha256};
    requireSource(isDeepStrictEqual(source,expected)&&isDeepStrictEqual(expected,job.result.taskSource));
    const now=await readSource(base,id,spec,expected.size);
    requireSource(now,unavailable);
    requireSource(now.sha256===expected.sha256&&same(before,await stat(file)));
    const current=await directory(results);
    requireSource(root.dev===current.dev&&root.ino===current.ino);
    return path.join(base,spec.name);
  }catch(e){
    if(e.code==='ENOENT'||e.code==='ENOTDIR')throw Error(unavailable);
    if(e.code||e instanceof SyntaxError)throw Error('无法核对来源任务，请检查权限或重新运行来源任务。');
    throw e;
  }
}
