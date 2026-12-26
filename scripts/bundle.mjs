import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {isDeepStrictEqual} from 'node:util';
import {details,jobPath,part,safeFile} from './jobs.mjs';
import {maskSelection,verifyMaskArchive} from './masked-bundle.mjs';
import {writeZip} from './zip.mjs';

export {maskManifest} from './masked-bundle.mjs';

const prefix='产物/';
const changed='所选文件或任务已变化，请刷新任务详情后重新选择。';
const closed='下载连接已断开，请重新下载。';
const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
const excelType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function selection(q,excel,preview){
  const masked=q?.action==='maskBundle';
  if(!preview)assert(q?.confirm===true,excel?'请核对所选表格并确认下载 Excel 工作簿。':'请核对所选文件并确认打包下载。');
  assert(typeof q.id==='string','请选择有效的任务。');
  assert(Array.isArray(q.files)&&q.files.length,'请至少选择一个结果文件。');
  if(excel)assert(q.files.length<=50,'每本工作簿最多收集 50 份表格，请分批下载。');
  else assert(q.files.length<=1000,masked?'脱敏副本超过 1000 份，请分批重新脱敏后下载。':'每次最多打包 1000 个文件，请分批下载。');
  const seen=new Set();
  let total=0;
  return q.files.map(item=>{
    assert(item&&typeof item.name==='string'&&item.name.startsWith(prefix),'只能导出任务的产物文件。');
    const {name,size,mtimeMs}=item;
    for(const segment of name.slice(prefix.length).split('/'))part(segment);
    if(excel)assert(/\.(csv|tsv)$/i.test(name),'工作簿仅支持 CSV 和 TSV 表格，请取消选择其他文件。');
    const key=name.normalize('NFC').toLowerCase();
    assert(!seen.has(key),excel?'所选表格重复或路径同名，请重新选择。':'所选文件重复或解压后可能同名，请分开下载。');
    seen.add(key);
    assert(Number.isSafeInteger(size)&&size>=0&&Number.isFinite(mtimeMs),'文件大小或修改时间缺失，请刷新任务详情后重新选择。');
    total+=size;
    if(excel)assert(total<=16*1024*1024,'所选表格合计超过 16 MiB，请分批下载。');
    else assert(total<=256*1024*1024,masked?'脱敏副本合计超过 256 MiB，请分批重新脱敏后下载。':'所选文件合计超过 256 MiB，请分批下载。');
    return {name,size,mtimeMs,revision:item.revision};
  });
}

// Only expose verified relative source names and dimensions to the desk.
// A writer may also return a local output path, which must stay on the server.
function tableSummary(result,entries){
  const {count,cells,sheets}=result;
  const invalid='工作表清单与所选文件不符，请刷新结果后重试。';
  assert(count===entries.length&&Array.isArray(sheets)&&sheets.length===count,invalid);
  let total=0;
  const tables=sheets.map(({source,name,rows,columns},i)=>{
    assert(source===entries[i].name&&typeof name==='string'&&name&&!/[\\/]/.test(name),invalid);
    assert(Number.isSafeInteger(rows)&&rows>=0&&Number.isSafeInteger(columns)&&columns>=0,invalid);
    total+=rows*columns;
    return {source,name,rows,columns};
  });
  assert(total<=500000,'所选表格合计超过 50 万个单元格，请分批下载。');
  assert(total===cells,invalid);
  return {count,cells,sheets:tables};
}

// Recheck the server's own deliverable list, including its exclusions, before
// reading selected outputs and again before releasing bytes to the browser.
async function snapshot(ws,id,files,masked){
  assert((await fs.lstat(ws.results)).isDirectory(),'结果目录不能是链接。');
  const dir=await jobPath(ws,id);
  const entries=[],versions=[];
  const record=async file=>{
    const st=await fs.lstat(file,{bigint:true});
    assert(st.isFile(),'只支持普通结果文件，请检查所选文件。');
    if(masked)assert(st.nlink===1n,'脱敏任务文件不能是链接，请重新脱敏。');
    versions.push([st.dev,st.ino,st.ctimeNs]);
  };
  await record(await safeFile(dir,'任务.json'));
  const info=await details(ws,id);
  assert(['已完成','需核对'].includes(info.state),'只能导出已完成或需核对的任务结果。');
  const offered=new Map(info.files.map(f=>[f.name,f]));
  let hashes;
  if(masked){
    const selection=await maskSelection(path.join(dir,'产物'),info,files);
    files=selection.map(item=>item.file);
    hashes=selection.map(item=>item.sha256);
  }
  for(const {name,size,mtimeMs,revision} of files){
    const current=offered.get(name);
    assert(current&&current.size===size&&current.mtimeMs===mtimeMs&&current.revision===revision,changed);
    const file=await safeFile(dir,name);
    await record(file);
    entries.push({name:name.slice(prefix.length),file,size,mtimeMs});
  }
  return {entries,versions,hashes};
}

export async function bundle(ws,q,res){
  const preview=q?.action==='collectPreview',excel=preview||q?.action==='collect',masked=q?.action==='maskBundle';
  const files=selection(q,excel,preview),id=q.id;
  const suffix=excel?'.xlsx':'.zip';
  let stage;
  try{
    assert(!res.destroyed&&!res.writableEnded,closed);
    const before=await snapshot(ws,id,files,masked);
    assert(!res.destroyed&&!res.writableEnded,closed);
    if(!preview)stage=await fs.mkdtemp(path.join(os.tmpdir(),'dazi-bundle-'));
    const destination=preview?null:path.join(stage,'result'+suffix);
    const result=excel
      ?await (await import('./collect.mjs')).collectTables(destination,before.entries,{dryRun:preview})
      :await writeZip(destination,before.entries);
    const summary=excel?tableSummary(result,before.entries):null;
    const {size,count}=result;
    const stat=preview?null:await fs.lstat(destination,{bigint:true});
    if(!preview)assert(stat.isFile()&&stat.size===BigInt(size)&&size>0&&count===files.length,
      excel?'工作簿生成不完整，请重新下载。':'打包未完整结束，请重新下载。');
    assert(!res.destroyed&&!res.writableEnded,closed);
    const recheck=async()=>assert(isDeepStrictEqual(before,await snapshot(ws,id,files,masked)),changed);
    if(!masked)await recheck();
    assert(!res.destroyed&&!res.writableEnded,closed);
    if(preview){
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('Cache-Control','no-store');
      res.end(JSON.stringify(summary));
      return;
    }
    // Read from the verified handle, never reopen the path after headers.
    const output=await fs.open(destination,flags);
    try{
      const actual=await output.stat({bigint:true});
      assert(actual.isFile()&&['dev','ino','size','ctimeNs'].every(k=>actual[k]===stat[k]),
        excel?'临时工作簿已变化，请重新下载。':'临时压缩包已变化，请重新下载。');
      if(masked){
        await verifyMaskArchive(output,before.entries,before.hashes);
        await recheck();
        assert((await output.stat({bigint:true})).ctimeNs===stat.ctimeNs,'临时压缩包已变化，请重新下载。');
        assert(!res.destroyed&&!res.writableEnded,closed);
      }
      res.setHeader('Content-Type',excel?excelType:'application/zip');
      res.setHeader('Content-Disposition','attachment; filename="office-dazi-'+(masked?'masked':id)+suffix+'"');
      res.setHeader('Content-Length',size);
      res.setHeader('Cache-Control','no-store');
      await pipeline(output.createReadStream({start:0,end:size-1}),res);
    }finally{await output.close();}
  }catch(e){
    if(['ENOENT','ENOTDIR','ELOOP'].includes(e.code))throw Error(changed);
    if(['EACCES','EPERM','EBUSY'].includes(e.code))throw Error('无法读取结果或生成下载文件，请检查文件权限和占用情况。');
    if(['ENOSPC','EDQUOT'].includes(e.code))throw Error('临时磁盘空间不足，请清理空间或分批下载。');
    if(excel&&['EMFILE','ENFILE'].includes(e.code))throw Error('同时打开的文件过多，请关闭其他文件后重试。');
    if(excel&&(e.path||e.dest))throw Error('无法读写表格文件，请检查文件和临时目录后重试。');
    throw e;
  }finally{
    if(stage)await fs.rm(stage,{recursive:true,force:true,maxRetries:3}).catch(()=>{
      throw Error('下载临时文件未能清理，请检查本机临时目录权限。');
    });
  }
}
