// Match verified numeric dates to the original physical coordinates. The
// workbook engine and the XML reader must agree on the serial before use.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {pythonBin} from './platform.mjs';

const bad='无法核对工作簿的日期系统或原始日期，请检查文件格式并在副本中另存为 XLSX 后重试';
const maximum='原生日期核验结果过大，请减少所选日期列或按行分批清洗';
const address=(row,col)=>(row-1)*16384+col;
const tool=fileURLToPath(new URL('./excel_dates.py',import.meta.url));

export function indexSerials({calendar,cells},columns,after){
  assert(['1900','1904'].includes(calendar)&&Array.isArray(cells),bad);
  const entries=new Map(),wanted=new Set(columns);
  for(const entry of cells){
    assert(Array.isArray(entry)&&entry.length===5,bad);
    const [row,col,source,day,reason]=entry;
    assert(Number.isSafeInteger(row)&&row>after&&row<=1048576&&wanted.has(col)&&
      typeof source==='string'&&source.trim()&&typeof reason==='string',bad);
    const key=address(row,col);
    assert(!entries.has(key),bad);
    if(day!==null){
      const serial=Number(source);
      assert(typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isSafeInteger(serial),bad);
      const old=calendar==='1900';
      assert(old?serial>0&&serial!==60&&serial<=2958465:serial>=0&&serial<=2957003,bad);
      const origin=old?Date.UTC(1899,11,serial<60?31:30):Date.UTC(1904,0,1);
      assert(new Date(origin+serial*86400000).toISOString().slice(0,10)===day,bad);
    }
    entries.set(key,entry);
  }
  return {calendar,resolve(row,col,value){
    const entry=entries.get(address(row,col));
    if(!entry||Number(entry[2])!==value)
      return {reason:'原始数字与读取结果不一致或缺少格式依据，请核对原单元格'};
    return entry[3]?{day:entry[3]}:{reason:entry[4]||'数字缺少明确的年月日格式，请核对原单元格'};
  }};
}

export function readExcelDates(bytes,{sheet,columns,after}){
  const params=Buffer.from(JSON.stringify({sheet,columns,after})+'\n');
  // Reuse the exact byte snapshot that produced the rows, even if someone
  // saves a different workbook at the same path while the task runs.
  const r=spawnSync(pythonBin(),['-I','-B','-X','utf8',tool],{
    input:Buffer.concat([params,bytes]),encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024
  });
  if(r.error?.code==='ENOBUFS')throw Error(maximum);
  if(r.error)throw Error('核对原生 Excel 日期需要 Python 3.10 或更高版本。请检查运行环境或取消勾选，数字日期将留待复核。');
  if(r.status!==0){
    const error=r.stderr?.trim().split('\n').at(-1);
    throw Error(/[\u4e00-\u9fff]/u.test(error||'')?error:bad);
  }
  let parsed;
  try{parsed=JSON.parse(r.stdout);}catch{throw Error(bad);}
  assert(parsed&&typeof parsed==='object',bad);
  return indexSerials(parsed,columns,after);
}
