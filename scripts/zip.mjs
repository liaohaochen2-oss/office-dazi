// A single-volume ZIP32 archive, method STORE. Only the central directory
// metadata and one payload block are held in memory. No shell or native tools.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';

const changed='打包期间文件已更改、移走或被替换，请刷新结果后重试。';
const invalid='压缩包内的路径无效，请检查文件名和子目录。';
const duplicate='压缩包内有重名或文件与目录冲突，请区分大小写和字符写法后重试。';
const tooLarge='文件数量或总大小超过普通 ZIP 的上限，请分批打包。';
const occupied='目标 ZIP 文件已存在，未覆盖原件。';
const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);

// IEEE CRC-32, available on Node 20 without zlib.crc32.
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function update(crc,block,n){
  for(let i=0;i<n;i++)crc=table[(crc^block[i])&255]^(crc>>>8);
  return crc;
}

function register(root,name){
  assert(typeof name==='string'&&name&&Buffer.byteLength(name)<=0xffff,invalid);
  const parts=name.split('/');
  let dir=root;
  for(const [i,s] of parts.entries()){
    // Use the same component limits as the workbench deliverable list.
    // OPC workbooks require this exact package relationship part.
    assert(s&&s.length<=220&&(name==='_rels/.rels'||!/^[.@$-]|^~\$/.test(s))&&s===s.trim()&&!s.endsWith('.'),invalid);
    assert(!/[\\:*?"<>|\p{Cc}\p{Cs}]/u.test(s),invalid);
    assert(!/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(s),invalid);
    const key=s.normalize('NFC').toUpperCase().toLowerCase();
    const found=dir.get(key);
    if(i===parts.length-1){
      assert(!found,duplicate);
      dir.set(key,{name:s});
    }else{
      if(found)assert(found.children&&found.name===s,duplicate);
      else dir.set(key,{name:s,children:new Map()});
      dir=dir.get(key).children;
    }
  }
}

function prepare(entries){
  assert(Array.isArray(entries)&&entries.length,'请先选择要打包的文件。');
  assert(entries.length<0xffff,tooLarge);
  const root=new Map(),records=[];
  let start=0,length=0;
  for(const item of entries){
    const {file,name,size,mtimeMs}=item??{};
    register(root,name);
    assert(typeof file==='string'&&path.isAbsolute(file)&&!file.includes('\0'),'需要有效的源文件绝对路径。');
    assert(Number.isSafeInteger(size)&&size>=0&&Number.isFinite(mtimeMs),'文件大小或时间无效，请刷新后重试。');
    const bytes=Buffer.from(name);
    records.push({file,bytes,size,mtimeMs,offset:start});
    start+=30+bytes.length+size;
    length+=46+bytes.length;
    // The all-ones fields signal ZIP64, which this writer does not emit.
    assert(start+length+22<0xffffffff,tooLarge);
  }
  return {records,start,length};
}

function header(item,central){
  const {bytes,size,offset,crc,mtimeMs}=item;
  const date=new Date(mtimeMs);
  assert(Number.isFinite(date.valueOf()),'文件时间无效，请刷新后重试。');
  if(date.getFullYear()<1980)date.setFullYear(1980,0,1);
  if(date.getFullYear()>2107)date.setFullYear(2107,11,31);
  const time=(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1);
  const day=((date.getFullYear()-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate();
  const base=central?46:30;
  const out=Buffer.alloc(base+bytes.length);
  out.writeUInt32LE(central?0x02014b50:0x04034b50,0);
  const p=central?6:4;
  out.writeUInt16LE(20,p); // ZIP 2.0
  out.writeUInt16LE(0x0800,p+2); // UTF-8. Zero compression method = STORE.
  out.writeUInt16LE(time,p+6);
  out.writeUInt16LE(day,p+8);
  out.writeUInt32LE(crc,p+10);
  out.writeUInt32LE(size,p+14);
  out.writeUInt32LE(size,p+18);
  out.writeUInt16LE(bytes.length,p+22);
  if(central){
    out.writeUInt16LE(0x0314,4);
    out.writeUInt32LE(0o100600*65536,38); // Regular file, no executable bits.
    out.writeUInt32LE(offset,42);
  }
  bytes.copy(out,base);
  return out;
}
function footer(count,start,length){
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(count,8);
  end.writeUInt16LE(count,10);
  end.writeUInt32LE(length,12);
  end.writeUInt32LE(start,16);
  return end;
}
async function writeAt(output,bytes,position,length=bytes.length){
  let done=0;
  while(done<length){
    const {bytesWritten}=await output.write(bytes,done,length-done,position+done);
    assert(bytesWritten,'无法写入 ZIP，请检查磁盘空间。');
    done+=bytesWritten;
  }
}
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&b.isFile();
function unchanged(a,b){
  assert(sameFile(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs,changed);
}
async function store(output,item,block){
  const source=await fs.open(item.file,flags);
  try{
    unchanged(item.snapshot,await source.stat());
    let crc=0xffffffff,read=0;
    const data=item.offset+30+item.bytes.length;
    while(read<item.size){
      const {bytesRead:n}=await source.read(block,0,Math.min(block.length,item.size-read),read);
      assert(n,changed);
      crc=update(crc,block,n);
      await writeAt(output,block,data+read,n);
      read+=n;
    }
    unchanged(item.snapshot,await source.stat());
    item.crc=(crc^0xffffffff)>>>0;
  }finally{await source.close();}
  // Positional writes let the header contain the final CRC without rereading
  // the file, buffering its contents, or relying on a data descriptor.
  await writeAt(output,header(item,false),item.offset);
}
function message(e){
  if(e.code==='EEXIST')return Error(occupied);
  if(['ENOENT','ENOTDIR','ELOOP','EISDIR'].includes(e.code))return Error(changed);
  if(['EPERM','EACCES','EROFS','EBUSY'].includes(e.code))return Error('文件被占用或无法读写，请检查权限并重试。');
  if(['ENOSPC','EDQUOT'].includes(e.code))return Error('磁盘空间不足，请释放空间后重新打包。');
  return e;
}

export async function writeZip(destination,entries){
  assert(typeof destination==='string'&&path.isAbsolute(destination)&&!destination.includes('\0'),'请指定 ZIP 文件的完整路径。');
  const {records,start,length}=prepare(entries);
  const size=start+length+22,count=records.length;
  let output,owned;
  try{
    output=await fs.open(destination,'wx',0o600);
    owned=await output.stat();
    for(const item of records){
      const snapshot=await fs.lstat(item.file);
      assert(snapshot.isFile(),'只能打包普通文件，不能包含目录、链接或特殊文件。');
      assert(!sameFile(owned,snapshot)&&snapshot.size===item.size&&snapshot.mtimeMs===item.mtimeMs,changed);
      item.snapshot=snapshot;
    }
    const block=Buffer.allocUnsafe(256*1024);
    for(const item of records)await store(output,item,block);
    let position=start;
    for(const item of records){
      const record=header(item,true);
      await writeAt(output,record,position);
      position+=record.length;
    }
    // Recheck earlier files too. A path may have been replaced while a later
    // source was being streamed through its own handle.
    for(const item of records)unchanged(item.snapshot,await fs.lstat(item.file));
    await writeAt(output,footer(count,start,length),position);
    await output.close();
    output=null;
    const final=await fs.lstat(destination);
    assert(sameFile(owned,final)&&final.size===size,'ZIP 文件已发生变化，请重新打包。');
    return {size,count};
  }catch(error){
    await output?.close().catch(()=>{});
    if(owned){
      try{
        const current=await fs.lstat(destination);
        if(sameFile(owned,current))await fs.unlink(destination);
      }catch(e){
        if(e.code!=='ENOENT')throw Error('打包失败，临时文件未能移除，请检查工作目录权限。');
      }
    }
    throw message(error);
  }
}
