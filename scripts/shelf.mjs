import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {part,safeFile} from './jobs.mjs';
import {existingName,publishCopy} from './upload.mjs';

const moving=new Set();
const inspect=file=>fs.lstat(file,{bigint:true});
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const collision='同名文件已存在，未覆盖。';

async function destination(base,folders){
  let parent=base;
  for(const name of folders){
    parent=path.join(parent,part(name));
    try{await fs.mkdir(parent,{mode:0o700});}
    catch(e){if(e.code!=='EEXIST')throw e;}
    assert((await fs.lstat(parent)).isDirectory(),'原位置不再是普通文件夹，请先核对');
  }
  return parent;
}

// An exclusive hard link publishes the whole file without replacing a
// concurrent import. Keep the source until both paths refer to that file.
async function finish(from,target,original){
  const [before,after]=await Promise.all([inspect(from),inspect(target)]);
  assert(same(original,before)&&same(original,after),'移动期间文件发生变化，已停止移除原件。请刷新后核对两处文件。');
  try{await fs.unlink(from);}
  catch(e){
    // A locked original can prevent removal. Undo our own link only if
    // both names still exist and have not been replaced.
    try{
      if(!same(original,await inspect(from))||!same(original,await inspect(target)))throw e;
      await fs.unlink(target);
    }catch{
      throw Error('移动未完成，两处文件可能仍相连。请刷新并核对原件后再继续。');
    }
    throw Error('原件暂时无法移除，已撤销本次移动。请关闭占用文件的应用并检查文件夹权限。');
  }
}

export async function moveInput(ws,q){
  const {name,restore=false,asCopy=false}=q;
  assert(typeof restore==='boolean'&&typeof asCopy==='boolean'&&(!asCopy||restore),'只有放回文件时才能选择另存副本');
  const [source,base]=restore?[ws.shelf,ws.input]:[ws.input,ws.shelf];
  for(const dir of [source,base])assert((await fs.lstat(dir)).isDirectory(),'收件箱和移出目录不能使用链接');
  const from=await safeFile(source,name);
  assert(!moving.has(from),'该文件正在移动，请稍后刷新查看');
  moving.add(from);
  try{
    const original=await inspect(from);
    assert(original.isFile(),'只能移动文件');
    const folders=name.split('/'),filename=part(folders.pop());
    const dir=await destination(base,folders);
    let actual=filename;
    if(asCopy)actual=await publishCopy(from,dir,filename);
    else{
      assert(!await existingName(dir,filename),collision);
      await fs.link(from,path.join(dir,filename));
    }
    await finish(from,path.join(dir,actual),original);
    return asCopy?{ok:true,name:[...folders,actual].join('/'),renamed:true}:{ok:true};
  }catch(e){
    if(e.code==='EEXIST')throw Error(collision);
    if(e.code==='ENOENT')throw Error('找不到原文件，可能已移动。请刷新后再试。');
    if(['EXDEV','ENOTSUP','EOPNOTSUPP'].includes(e.code))throw Error('无法安全移动。请将两个文件夹放在同一块支持硬链接的本地磁盘上。');
    if(['EACCES','EPERM','EROFS','EBUSY'].includes(e.code))throw Error('无法移动文件。请关闭占用文件的应用并检查文件夹权限。');
    throw e;
  }finally{moving.delete(from);}
}
