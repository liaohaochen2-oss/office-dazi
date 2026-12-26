// Collect text tables without interpreting even a single cell as an Excel value.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {decodeTable,parseCsv} from './io.mjs';
import {writeTextXlsx} from './text-xlsx.mjs';

const usage='用法：collect 输出.xlsx 输入1.csv [输入2.tsv ...] [--dry-run]';
const maxCells=500000,maxBytes=16*1024**2,chunkLength=128*1024;
const tooMany='表格总计不能超过 50 万格（含首行和空格子），请分批导出';
const changed='来源文件已更改或移走，请刷新后重新选择';
const illegalXml=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\p{Cs}]/u;

function checkCount(entries){
  assert(Array.isArray(entries)&&entries.length,'请至少选择一份 CSV 或 TSV 表格。'+usage);
  assert(entries.length<=50,'每次最多导出 50 张表，请分批选择');
}

function tabName(source,taken){
  const stem=path.posix.parse(source).name.normalize('NFC')
    .replace(/[\\/:*?[\]\p{Cc}\p{Cs}\ufffe\uffff]/gu,'_')
    .replace(/_(?=x[0-9a-f]{4}_)/ig,'-')
    .replace(/^[\s']+|[\s']+$/gu,'')||'表格';
  for(let i=1;;i++){
    const suffix=i===1?'':' ('+i+')';
    // Excel counts UTF-16 code units. Don't split a surrogate pair or
    // leave a single quotation mark at the new boundary.
    const name=stem.slice(0,31-suffix.length).replace(/[\ud800-\udbff]$/,'').replace(/[\s']+$/gu,'')+suffix;
    const key=name.normalize('NFKC').toUpperCase().toLowerCase();
    if(!taken.has(key)){taken.add(key);return name;}
  }
}

// parseCsv allocates each row, field and decoded string. Bound those allocations
// first, including in an input composed of millions of separators. In valid
// CSV doubled quotes toggle twice, leaving the same quote state.
function preflight(text,sep,remaining){
  let quoted=false,cells=0,width=0,start=0,row=1;
  const spans=[];
  let offset=0,first=1,line=1;
  function cut(end,partial){
    spans.push({offset,end,first,partial});
    offset=end;
    first=line;
  }
  function field(end){
    if(++width>16384)throw Error('第 '+row+' 条记录超过 Excel 的 16384 列上限');
    if(++cells>remaining)throw Error(tooMany);
    // A 32767-unit cell may contain 32767 escaped quotes plus outer quotes.
    if(end-start>65536)throw Error('第 '+row+' 条记录第 '+width+' 列超过 32767 字符');
    start=end+1;
  }
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"')quoted=!quoted;
    else if(!quoted&&c===sep){
      field(i);
      if(i-offset>=chunkLength&&i+1<text.length)cut(i+1,true);
    }else if(!quoted&&(c==='\r'||c==='\n')){
      field(i);
      if(c==='\r'&&text[i+1]==='\n'){i++;start++;}
      row++;width=0;line++;
      if(i-offset>=chunkLength)cut(i+1,false);
    }else if(c==='\n'||c==='\r'&&text[i+1]!=='\n')line++;
  }
  if(width||start<text.length)field(text.length);
  if(offset<text.length)cut(text.length,false);
  return spans;
}

function table(bytes,source,remaining){
  const text=decodeTable(bytes,source);
  const sep=/\.tsv$/i.test(source)?'\t':',';
  try{
    const spans=preflight(text,sep,remaining);
    const rows=[];
    let partial=null,hasContent=false;
    // Decode in bounded segments to avoid retaining millions of per-character
    // string fragments simultaneously. Only split at genuine CSV boundaries.
    for(const {offset,end,first,partial:continues} of spans){
      let parsed;
      try{parsed=parseCsv(text.slice(offset,end),sep);}
      catch(e){throw Error(e.message.replace(/行 (\d+)/,(_,n)=>'行 '+(first+Number(n)-1)));}
      const {data,lines}=parsed;
      // The delimiter ending a partial record created one synthetic empty field.
      if(continues)data.at(-1).pop();
      for(let i=0;i<data.length;i++){
        const line=partial?.line??first+lines[i]-1;
        const row=partial?.row??data[i];
        const base=partial?row.length:0;
        if(partial)row.push(...data[i]);
        for(let j=base;j<row.length;j++){
          const value=row[j];
          if(value.length>32767||illegalXml.test(value)||value.includes('\n')&&value.split('\n').length>254){
            const why=value.length>32767?'超过 32767 字符':illegalXml.test(value)?'含有 Excel 不支持的控制字符':'换行超过 253 个';
            throw Error('第 '+line+' 行第 '+(j+1)+' 列'+why+'，请先修正原表的副本');
          }
          if(!hasContent&&/\S/u.test(value))hasContent=true;
        }
        partial=continues&&i===data.length-1?{line,row}:null;
        if(!partial){
          if(rows.length&&row.length!==rows[0].length)
            throw Error('第 '+line+' 行有 '+row.length+' 列，与首行的 '+rows[0].length+' 列不一致，请核对分隔符和空行');
          rows.push(row);
        }
      }
    }
    assert(hasContent,'空表没有可导出的内容');
    assert(!partial&&rows[0].length*rows.length<=remaining,tooMany);
    return rows;
  }catch(e){
    throw Error('「'+source+'」'+e.message);
  }
}

async function inspect(file,name){
  const stat=await fs.lstat(file).catch(e=>{
    if(['ENOENT','ENOTDIR'].includes(e.code))throw Error('找不到「'+name+'」，请确认文件是否已移走');
    throw e;
  });
  assert(stat.isFile(),'「'+name+'」必须是普通文件，请勿选择文件夹或链接');
  return stat;
}

function checkVersion(before,after){
  assert(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>before[k]===after[k]),changed);
}

async function readBounded(entry){
  const handle=await fs.open(entry.file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    checkVersion(entry.stat,await handle.stat());
    const bytes=Buffer.alloc(entry.size);
    for(let pos=0;pos<bytes.length;){
      const {bytesRead}=await handle.read(bytes,pos,bytes.length-pos,pos);
      assert(bytesRead,changed);
      pos+=bytesRead;
    }
    checkVersion(entry.stat,await handle.stat());
    return bytes;
  }finally{await handle.close();}
}

async function checkTarget(destination,dryRun){
  if(destination===null&&dryRun)return;
  assert(typeof destination==='string'&&path.isAbsolute(destination)&&!destination.includes('\0')&&path.extname(destination).toLowerCase()==='.xlsx',
    '请指定新的 .xlsx 输出文件。'+usage);
  const existing=await fs.lstat(destination).catch(e=>{if(e.code!=='ENOENT')throw e;});
  assert(!existing,'输出文件已存在，未覆盖。请换一个新的 .xlsx 文件名');
}

export async function collectTables(destination,entries,{dryRun=false}={}){
  assert(typeof dryRun==='boolean','请明确是否预演');
  checkCount(entries);
  try{
    await checkTarget(destination,dryRun);
    const checked=[],identities=new Set();
    let total=0;
    for(const item of entries){
      const {file,name,size,mtimeMs}=item??{};
      assert(typeof file==='string'&&path.isAbsolute(file)&&!file.includes('\0')&&typeof name==='string'&&name&&
        !path.win32.isAbsolute(name)&&!name.split(/[\\/]/).some(s=>!s||s==='.'||s==='..'||s.includes('\0')),
        '请提供有效的来源相对名称及文件路径');
      assert(/\.(?:csv|tsv)$/i.test(name),'「'+name+'」格式不支持，仅可选择 CSV 或 TSV 文件');
      assert(Number.isSafeInteger(size)&&size>=0&&Number.isFinite(mtimeMs),'文件大小或修改时间无效，请刷新后重试');
      const stat=await inspect(file,name);
      assert(size===stat.size&&mtimeMs===stat.mtimeMs,changed);
      const id=stat.ino?stat.dev+'-'+stat.ino:await fs.realpath(file);
      assert(!identities.has(id),'重复选择了同一来源「'+name+'」，请移除多余的一份');
      identities.add(id);
      total+=size;
      assert(total<=maxBytes,'原始文件合计超过 16 MiB，请分批导出');
      checked.push({file,name,size,stat});
    }
    const taken=new Set(['history','历史记录']),sheets=[],content=[];
    let cells=0;
    for(const input of checked){
      const source=input.name,name=tabName(source,taken);
      const rows=table(await readBounded(input),source,maxCells-cells);
      const columns=rows[0].length;
      cells+=rows.length*columns;
      sheets.push({source,name,rows:rows.length,columns});
      content.push({name,rows});
    }
    for(const input of checked)checkVersion(input.stat,await inspect(input.file,input.name));
    let size=0;
    if(!dryRun){
      await fs.mkdir(path.dirname(destination),{recursive:true,mode:0o700});
      size=(await writeTextXlsx(destination,content)).size;
    }
    return {output:destination,dryRun,size,count:sheets.length,cells,sheets};
  }catch(e){
    if(['EACCES','EPERM','EBUSY'].includes(e.code))throw Error('请检查来源文件和输出目录权限，或关闭占用文件的应用');
    if(['ENOENT','ELOOP'].includes(e.code))throw Error(changed);
    if(e.code==='ENOTDIR')throw Error('输出路径包含非目录文件，请换一个目录');
    if(e.code==='EEXIST')throw Error('输出文件已存在，未覆盖。请另选新文件名');
    if(e.code==='ENOSPC')throw Error('磁盘空间不足，请清理后重试');
    if(e.syscall)throw Error('文件读取或写入失败，请检查表格和输出目录后重试');
    throw e;
  }
}

export async function collect(args){
  let parsed;
  try{parsed=parseArgs({args,allowPositionals:true,options:{'dry-run':{type:'boolean'}}});}
  catch{throw Error('参数有误。'+usage);}
  const [out,...inputs]=parsed.positionals;
  assert(out?.trim()&&inputs.every(f=>f.trim()),usage);
  checkCount(inputs);
  const files=inputs.map(f=>path.resolve(f));
  // Show the shortest distinguishing relative suffix, never an absolute
  // directory, when two selected folders contain the same filename.
  const paths=files.map(f=>f.slice(path.parse(f).root.length).split(path.sep));
  const entries=[];
  for(const [i,file] of files.entries()){
    let depth=1,name=path.basename(file);
    while(depth<paths[i].length&&paths.some((p,j)=>files[j]!==file&&p.slice(-depth).join('/')===name)){
      name=paths[i].slice(-(++depth)).join('/');
    }
    const {size,mtimeMs}=await inspect(file,name);
    entries.push({file,name,size,mtimeMs});
  }
  return collectTables(path.resolve(out),entries,{dryRun:!!parsed.values['dry-run']});
}
