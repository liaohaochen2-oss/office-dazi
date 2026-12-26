// Local filesystems only. Every published lock is a NONEMPTY directory with
// exactly one empty child named for this host, key, process and acquisition.
// Never unlink a shared pathname after testing a PID: a different process may
// already own it. Instead, compete to rename the dead owner's unique child.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const active=new Set();
const validKey=/^(?:\d{13}-[a-f0-9]{8}|create-[a-f0-9]{64})$/;
const ownerPattern=/^v1-([a-f0-9]{16})-([1-9]\d{0,9})-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
const same=(a,b)=>a&&b?.isDirectory()&&a.ino===b.ino&&a.dev===b.dev;
const missing=e=>e.code==='ENOENT'||e.code==='ENOTDIR';
async function stat(file){
  try{return await fs.lstat(file,{bigint:true});}
  catch(e){if(!missing(e))throw e;}
}
async function inspect(folder,scope){
  try{
    const root=await stat(folder);
    if(!root?.isDirectory())return;
    const names=await fs.readdir(folder);
    if(names.length!==1)return;
    const name=names[0],parts=ownerPattern.exec(name);
    if(!parts||parts[1]!==scope)return;
    const owner=path.join(folder,name),marker=await stat(owner);
    if(!marker?.isDirectory()||(await fs.readdir(owner)).length)return;
    if(same(root,await stat(folder))&&same(marker,await stat(owner)))
      return {root,marker,name,pid:Number(parts[2])};
  }catch(e){if(!missing(e)&&e.code!=='EPERM'&&e.code!=='EACCES')throw e;}
}
function gone(pid){
  // EPERM, PID reuse and unknown errors are never evidence of termination.
  if(pid===process.pid||pid>2147483647)return false;
  try{process.kill(pid,0);return false;}
  catch(e){return e.code==='ESRCH';}
}

async function acquire(folder,temp,scope,name){
  if(await stat(folder)){
    const old=await inspect(folder,scope);
    if(!old||!gone(old.pid))return;
    // Only one contender can move this exact marker. Even after another
    // acquisition and release, a delayed contender cannot move a new marker.
    try{await fs.rename(path.join(folder,old.name),path.join(folder,name));}
    catch(e){if(missing(e)||e.code==='EEXIST')return;throw e;}
    return {...old,name};
  }
  // Publish a complete lock in one same-filesystem rename, without a window
  // in which a crash could leave an empty or partially written lock.
  await fs.mkdir(temp,{mode:0o700});
  const marker=path.join(temp,name);
  let made=false,published=false;
  try{
    await fs.mkdir(marker,{mode:0o700});
    made=true;
    const owner=await inspect(temp,scope);
    if(!owner||owner.name!==name||await stat(folder))return;
    try{await fs.rename(temp,folder);}
    catch(e){
      if(['EEXIST','ENOTEMPTY'].includes(e.code))return;
      if(['EPERM','EACCES','ENOTDIR','EISDIR'].includes(e.code)&&await stat(folder))return;
      throw e;
    }
    published=true;
    return owner;
  }finally{
    if(!published){
      if(made)await fs.rmdir(marker);
      await fs.rmdir(temp);
    }
  }
}
async function owns(folder,scope,owner){
  const current=await inspect(folder,scope);
  return current?.name===owner.name&&same(owner.root,current.root)&&same(owner.marker,current.marker);
}
async function release(folder,temp,scope,owner){
  if(await stat(temp)||!await owns(folder,scope,owner))return;
  // Our PID is still live. Unpublish first, then remove only our own empty
  // directories. A successor can safely start while cleanup is in progress.
  await fs.rename(folder,temp);
  await fs.rmdir(path.join(temp,owner.name));
  await fs.rmdir(temp);
}

// Nonblocking. Re-read the plan inside fn, and return a non-undefined value
// to distinguish success from contention. No timeout can evict a live owner.
export async function withTimerLock(dir,key,fn){
  assert(typeof key==='string'&&validKey.test(key),'计划锁编号无效');
  const base=path.resolve(dir),folder=path.join(base,'.timer-'+key+'.lock');
  if(active.has(folder))return;
  active.add(folder);
  try{
    assert((await stat(base))?.isDirectory(),'请使用本地计划目录，不能使用链接');
    const scope=createHash('sha256').update(os.hostname()+'\0'+key).digest('hex').slice(0,16);
    const nonce=randomUUID(),name='v1-'+scope+'-'+process.pid+'-'+nonce;
    const temp=path.join(base,'.timer-'+nonce+'.tmp');
    const owner=await acquire(folder,temp,scope,name);
    if(!owner||!await owns(folder,scope,owner))return;
    let result;
    try{result=await fn();}
    catch(e){
      // Preserve the operation's original error, even on a cleanup failure.
      await release(folder,temp,scope,owner).catch(()=>{});
      throw e;
    }
    await release(folder,temp,scope,owner);
    return result;
  }finally{active.delete(folder);}
}
