// Only names derived from audit.py's page positions may enter the dedicated
// download. Worksheet titles and source filenames stay out of the manifest.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
const changed='脱敏副本已变化、缺失或存在额外脱敏表。请从原件重新脱敏并逐表核对。';
const incomplete='脱敏任务清单与核验记录不一致，请重新脱敏后再下载。';
const prefix='产物/';
const count=n=>Number.isSafeInteger(n)&&n>=0;
const same=(a,b)=>b.isFile()&&b.nlink===1n&&['dev','ino','size','ctimeNs'].every(k=>a[k]===b[k]);

// audit.py numbers pages before it reads their headers. A blank Excel page
// has a sheet entry but no maskBySheet entry and produces no CSV.
async function namesAt(dir,result){
  const {sheets,maskBySheet:pages,masked}=result??{};
  assert(result?.dryRun===false&&Array.isArray(sheets)&&Array.isArray(pages)&&pages.length&&
    count(masked),incomplete);
  const names=[];
  let hits=0,rows=0;
  for(const [i,sheet] of sheets.entries()){
    assert(typeof sheet?.name==='string',incomplete);
    const page=pages[names.length];
    if(!page||page.name!==sheet.name){
      assert(sheet.rows===0,incomplete);
      continue;
    }
    assert(count(page.rows)&&page.rows===sheet.rows&&Array.isArray(page.columns)&&page.columns.length,incomplete);
    rows+=page.rows;
    for(const column of page.columns){
      assert(count(column?.masked)&&count(column.nonempty)&&column.nonempty<=page.rows&&column.masked<=column.nonempty,incomplete);
      hits+=column.masked;
    }
    names.push('脱敏表-'+String(i+1).padStart(2,'0')+'.csv');
  }
  assert(names.length===pages.length&&hits===masked&&rows===result.total,incomplete);
  assert((await fs.lstat(dir)).isDirectory(),changed);
  const expected=new Set(names);
  for(const item of await fs.readdir(dir,{withFileTypes:true})){
    if(/^脱敏表[^/]*\.csv$/iu.test(item.name))assert(item.isFile()&&expected.delete(item.name),changed);
  }
  assert(!expected.size,changed);
  return names;
}

async function digest(handle,start,size,buffer){
  const hash=createHash('sha256');
  for(let pos=0;pos<size;){
    const {bytesRead:n}=await handle.read(buffer,0,Math.min(buffer.length,size-pos),start+pos);
    assert(n,changed);
    hash.update(buffer.subarray(0,n));
    pos+=n;
  }
  return hash.digest('hex');
}

export async function maskManifest(dir,result){
  const names=await namesAt(dir,result),manifest=[],buffer=Buffer.allocUnsafe(256*1024);
  for(const name of names){
    const file=path.join(dir,name),stat=await fs.lstat(file,{bigint:true});
    assert(stat.isFile()&&stat.nlink===1n&&stat.size>0n&&stat.size<=BigInt(Number.MAX_SAFE_INTEGER),changed);
    const source=await fs.open(file,flags);
    try{
      assert(same(stat,await source.stat({bigint:true})),changed);
      const size=Number(stat.size),sha256=await digest(source,0,size,buffer);
      assert(same(stat,await source.stat({bigint:true}))&&same(stat,await fs.lstat(file,{bigint:true})),changed);
      manifest.push({name:prefix+name,size,sha256});
    }finally{await source.close();}
  }
  return manifest;
}

// Accept stamps, never digests, from the client. The trusted record is the
// job's original manifest, not a new scan of the current directory contents.
export async function maskSelection(dir,job,files){
  assert(job.cmd==='mask'&&(!job.params||job.params.cmd==='mask'),'只有数据脱敏任务可以下载脱敏副本。');
  const result=job.result;
  assert(Array.isArray(result?.maskFiles)&&result.maskFiles.length,
    '这次任务没有脱敏副本清单，请重新脱敏。也可以逐表核对后使用普通下载。');
  assert(result.masked>0,'本次没有遮盖任何单元格，不能打包脱敏副本。请核对敏感字段并重新脱敏。');
  const names=await namesAt(dir,result);
  assert(names.length===result.maskFiles.length,incomplete);
  const selected=new Map(files.map(f=>[f.name,f]));
  const required='请只选择本次任务生成的全部脱敏表，不能夹带其他文件或遗漏表格。';
  assert(names.length===files.length,required);
  return names.map((name,i)=>{
    const item=result.maskFiles[i];
    assert(item?.name===prefix+name&&Number.isSafeInteger(item.size)&&item.size>0&&
      typeof item.sha256==='string'&&/^[a-f0-9]{64}$/.test(item.sha256),incomplete);
    const file=selected.get(item.name);
    assert(file,required);
    assert(file.size===item.size,changed);
    return {file,sha256:item.sha256};
  });
}

// Verify the exact bytes to be sent, even if a source path was substituted
// during ZIP creation and restored before the second snapshot. zip.mjs uses
// ZIP32 STORE, fixed local headers, UTF-8 names and no extra fields.
export async function verifyMaskArchive(handle,entries,hashes){
  const buffer=Buffer.allocUnsafe(256*1024);
  let start=0;
  const offsets=[];
  for(const [i,{name,size}] of entries.entries()){
    offsets.push(start);
    const bytes=Buffer.from(name),length=30+bytes.length;
    const {bytesRead}=await handle.read(buffer,0,length,start);
    assert(bytesRead===length&&buffer.readUInt32LE(0)===0x04034b50&&buffer.readUInt16LE(8)===0&&
      buffer.readUInt32LE(18)===size&&buffer.readUInt32LE(22)===size&&buffer.readUInt16LE(26)===bytes.length&&
      buffer.readUInt16LE(28)===0&&bytes.equals(buffer.subarray(30,length)),changed);
    start+=length;
    assert(await digest(handle,start,size,buffer)===hashes[i],changed);
    start+=size;
  }
  // Readers display the central-directory name, not necessarily the local
  // one. Check both, and ensure there are no extra members or comments.
  const central=start;
  for(const [i,{name,size}] of entries.entries()){
    const bytes=Buffer.from(name),length=46+bytes.length;
    const {bytesRead}=await handle.read(buffer,0,length,start);
    assert(bytesRead===length&&buffer.readUInt32LE(0)===0x02014b50&&buffer.readUInt16LE(10)===0&&
      buffer.readUInt32LE(20)===size&&buffer.readUInt32LE(24)===size&&buffer.readUInt16LE(28)===bytes.length&&
      buffer.readUInt32LE(30)===0&&buffer.readUInt32LE(42)===offsets[i]&&bytes.equals(buffer.subarray(46,length)),changed);
    start+=length;
  }
  const {bytesRead}=await handle.read(buffer,0,23,start);
  assert(bytesRead===22&&buffer.readUInt32LE(0)===0x06054b50&&buffer.readUInt32LE(4)===0&&
    buffer.readUInt16LE(8)===entries.length&&buffer.readUInt16LE(10)===entries.length&&
    buffer.readUInt32LE(12)===start-central&&buffer.readUInt32LE(16)===central&&buffer.readUInt16LE(20)===0,changed);
}
