import assert from 'node:assert/strict';

// Pass a single JSON argument. Commas, quotes and spaces in names are data.
export function maskOptions(raw){
  const hint='按表遮盖需要工作表名和列名，请重新预演后逐表点选。';
  assert(typeof raw==='string',hint);
  assert(Buffer.byteLength(raw)<=65536,'按表遮盖的设置超过 64 KiB，请分表处理。');
  let pairs;
  try{pairs=JSON.parse(raw);}catch{throw Error(hint);}
  assert(Array.isArray(pairs)&&pairs.length&&pairs.length<=1000,'请指定 1 至 1000 组工作表名和列名。');
  const seen=new Set();
  for(const pair of pairs){
    assert(Array.isArray(pair)&&pair.length===2&&pair.every(x=>typeof x==='string'&&x.trim()&&!x.includes('\0')),hint);
    const key=JSON.stringify(pair);
    assert(!seen.has(key),'同一工作表的列名重复，请移除重复选择。');
    seen.add(key);
  }
  return JSON.stringify(pairs);
}
