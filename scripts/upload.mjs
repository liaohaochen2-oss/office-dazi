import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {part} from './jobs.mjs';

const folded=name=>name.normalize('NFC').toLowerCase();
const missing='收件箱原文件已移出或更名，请重新导入，或另存副本。';
const changed='收件箱原文件已变更或内容不同，不能直接复用。请重新检查或另存副本。';
const occupied='同名位置是目录、链接或特殊文件，请换一个文件名后导入。';
async function stat(file){
  try{return await fs.lstat(file,{bigint:true});}
  catch(e){if(e.code!=='ENOENT')throw e;return null;}
}

// Readdir supplies the spelling used by the desktop picker, including NFD
// names on some Apple volumes. Never choose between two ambiguous matches.
export async function existingName(dir,name){
  const key=folded(part(name));
  const matches=(await fs.readdir(dir)).filter(n=>folded(n)===key);
  assert(matches.length<=1,'同名文件仅有大小写或字符写法差异，请先区分文件名再试。');
  if(matches.length)return matches[0];
  return await stat(path.join(dir,name))?name:null;
}

async function publishedName(dir,name){
  // A normalizing volume can report a different spelling from the one
  // passed to link(). Return the entry the next inbox refresh will display.
  if(name.normalize('NFD')===name.normalize('NFC'))return name;
  const listed=await fs.readdir(dir).catch(()=>[]);
  return listed.includes(name)?name:listed.find(n=>n.normalize('NFC')===name.normalize('NFC'))??name;
}

export function copyName(name,index){
  part(name);
  assert(Number.isSafeInteger(index)&&index>=2,'副本序号无效');
  const ext=path.extname(name),suffix=' ('+index+')'+ext;
  let stem='';
  for(const ch of name.slice(0,name.length-ext.length)){
    const candidate=stem+ch+suffix;
    if(candidate.length>220||Buffer.byteLength(candidate)>255)break;
    stem+=ch;
  }
  assert(stem,'文件名过长，请缩短后再另存副本。');
  return part(stem+suffix);
}

async function nextCopy(dir,name,source){
  const taken=new Set((await fs.readdir(dir)).map(folded));
  for(let i=2;;i++){
    const candidate=copyName(name,i),target=path.join(dir,candidate);
    if(taken.has(folded(candidate)))continue;
    if(!source){
      if(!await stat(target))return candidate;
      continue;
    }
    // link is exclusive. Another process can claim a suggestion between
    // checking and publishing; advance to the next suffix in that case.
    try{await fs.link(source,target);}
    catch(e){if(e.code==='EEXIST')continue;throw e;}
    return publishedName(dir,candidate);
  }
}
export const availableCopyName=(dir,name)=>nextCopy(dir,name);
export const publishCopy=(source,dir,name)=>nextCopy(dir,name,source);

const sameVersion=(a,b)=>a&&b&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
async function readExactly(file,buffer,offset,length){
  let done=0;
  while(done<length){
    const {bytesRead}=await file.read(buffer,done,length-done,offset+done);
    assert(bytesRead,changed);
    done+=bytesRead;
  }
}
async function identical(file,before,incoming,size){
  if(before.size!==BigInt(size))return false;
  // Keep at most two blocks in memory. Check both the opened descriptor and
  // the directory entry so a replacement cannot inherit the comparison.
  const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
  const original=await fs.open(file,flags);
  try{
    assert(sameVersion(before,await original.stat({bigint:true})),changed);
    const left=Buffer.allocUnsafe(128*1024),right=Buffer.allocUnsafe(left.length);
    for(let offset=0;offset<size;offset+=left.length){
      const n=Math.min(left.length,size-offset);
      await Promise.all([readExactly(original,left,offset,n),readExactly(incoming,right,offset,n)]);
      if(!left.subarray(0,n).equals(right.subarray(0,n)))return false;
    }
    return true;
  }finally{await original.close();}
}

async function resolveUpload(dir,name,mode,temp,incoming,size){
  let current=await existingName(dir,name);
  if(!current&&mode==='reuse')throw Error(missing);
  if(!current&&mode!=='copy'){
    try{
      await fs.link(temp,path.join(dir,name));
      return mode?{status:'saved',name:await publishedName(dir,name)}:{name};
    }catch(e){
      if(e.code!=='EEXIST')throw e;
      current=await existingName(dir,name);
      assert(current,changed);
    }
  }
  if(!mode)throw Error(name+' 已存在，原件未覆盖。可先移出旧文件或改名后再导入。');
  const file=current&&path.join(dir,current),before=file&&await stat(file);
  if(before)assert(before.isFile(),occupied);
  if(mode==='copy')return {status:'saved',name:await publishCopy(temp,dir,name)};
  assert(before,missing);
  const same=await identical(file,before,incoming,size);
  const after=await stat(file);
  assert(after,missing);
  assert(sameVersion(before,after),changed);
  if(mode==='reuse'){
    assert(same,changed);
    return {status:'reused',name:current};
  }
  return {status:'conflict',name:current,same,suggestion:await availableCopyName(dir,name),size:Number(before.size)};
}

export async function upload(ws,name,req,mode=null){
  part(name);
  assert(!name.startsWith('~$'),'请关闭 Office 或 WPS，并选择原件，不要导入以 ~$ 开头的临时文件。');
  assert([null,'check','reuse','copy'].includes(mode),'请选择有效的导入方式');
  assert(/\.(csv|xlsx|xlsm|bas|tsv|docx|pdf|png|jpe?g|webp|bmp|heic|tiff?|txt|md|json|pptx)$/i.test(name),'请选择表格、文档、图片、JSON 方案或 BAS 宏文件');
  const size=Number(req.headers['content-length']);
  assert(Number.isSafeInteger(size)&&size>0&&size<=256*1024*1024,'单个文件需在 1 字节至 256 MB 之间，大文件请直接放入收件箱');
  const dir=ws.input,folder=await stat(dir);
  assert(folder?.isDirectory(),'请检查收件箱目录，不支持链接。');
  const temp=path.join(ws.root??dir,'.'+randomUUID()+'.upload');
  let incoming;
  try{
    incoming=await fs.open(temp,'wx+',0o600);
    let received=0;
    for await(const chunk of req){
      received+=Buffer.byteLength(chunk);
      assert(received<=size,'上传大小不符，请重新导入');
      await incoming.writeFile(chunk);
    }
    assert(received===size,'文件传输不完整，请重新导入');
    const current=await stat(dir);
    assert(current?.isDirectory()&&current.dev===folder.dev&&current.ino===folder.ino,
      '上传期间收件箱位置已变化，请检查工作目录再试。');
    return await resolveUpload(dir,name,mode,temp,incoming,size);
  }catch(e){
    if(e.code==='ENOENT'||e.code==='ELOOP')throw Error(changed);
    if(e.code==='ENAMETOOLONG')throw Error('文件名过长，请缩短后再次导入。');
    if(e.code==='ENOSPC')throw Error('工作区磁盘空间不足，请释放空间后重新导入。');
    if(['EXDEV','ENOTSUP','EOPNOTSUPP'].includes(e.code))throw Error('无法安全保存，请将工作区和收件箱放在同一块支持硬链接的本地磁盘上。');
    if(['EPERM','EACCES','EROFS','EBUSY'].includes(e.code))throw Error('文件或文件夹暂时无法访问，请关闭占用文件的应用并检查收件箱权限。');
    throw e;
  }finally{
    if(incoming){try{await incoming.close();}finally{await fs.rm(temp,{force:true});}}
  }
}
