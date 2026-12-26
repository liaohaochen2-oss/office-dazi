import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

// Only non-executable settings can be applied automatically. All input locations
// in reusable plans are relative to the user-selected input folder.
const settings={
  analyze:['value','group','date','threshold','sheet','goal'],
  report:['period','theme','title'],
  organize:['template','name','alias','required','expiry','sheet'],
  fill:['name','sheet'],extract:['fields']
};
const keys=new Set(Object.entries(settings).flatMap(([cmd,list])=>list.map(k=>cmd+'.'+k)));
const kind='office-dazi/profile/1';
const validText=v=>typeof v==='string'&&v.trim()&&v.length<=500&&!/[\u0000-\u001f]/.test(v);
function validate(k,v){
  assert(keys.has(k)||k==='workflow'||/^(?:note|path)\.[\p{L}\d_-]{1,40}$/u.test(k),'不支持的记忆键 '+k);
  assert(validText(v)&&!v.startsWith('--'),'记忆值请使用单行短文本');
  if(k==='report.theme')assert(['绿','蓝'].includes(v),'主题可用蓝或绿');
  if(k==='report.period')assert(['日报','周报','月报'].includes(v),'仅支持日报、周报、月报');
  if(['analyze.threshold','analyze.goal'].includes(k))assert(Number(v)>0&&Number.isFinite(Number(v)),'需要正数');
  if(k.startsWith('path.')||k==='workflow')assert(!/[:\\]/.test(v)&&!v.startsWith('@')&&v.split('/').every(x=>x&&!x.startsWith('.')),'记忆路径需相对收件目录，不能含隐藏路径');
}
export async function profile(file){
  if(!file)return {};
  const st=await fs.lstat(file);
  assert(st.isFile()&&st.size<=1024*1024,'请指定有效的本地记忆文件，不支持软链接');
  const m=JSON.parse(await fs.readFile(file,'utf8'));
  assert(m?.kind===kind&&m.values&&typeof m.values==='object'&&!Array.isArray(m.values),'不是办公搭子记忆文件');
  for(const [key,entry] of Object.entries(m.values)){
    validate(key,entry.value);
    assert(Array.isArray(entry.corrections)&&entry.corrections.every(x=>validText(x.reason)&&validText(x.at)),'纠错记录有误');
  }
  return m.values;
}
export const defaults=(cmd,entries)=>Object.fromEntries((settings[cmd]??[]).filter(k=>entries[cmd+'.'+k]).map(k=>[k,entries[cmd+'.'+k].value]));
export async function memory(args){
  const [name,op,key,value,reason]=args;
  assert(name&&/\.json$/i.test(name)&&({show:2,set:4,correct:5,forget:3})[op]===args.length,
    'memory 文件.json show | set 键 值 | correct 键 值 原因 | forget 键');
  const file=path.resolve(name);
  if(op==='show')return profile(file);
  if(op!=='forget')validate(key,value);
  const lock=file+'.lock',temp=file+'.'+randomUUID()+'.tmp';
  const fd=await fs.open(lock,'wx',0o600);
  try{
    let isNew=false;
    const values=await profile(file).catch(e=>{
      if(e.code!=='ENOENT'||op!=='set')throw e;
      isNew=true;return {};
    });
    if(op!=='set')assert(Object.hasOwn(values,key),'找不到这条记忆');
    if(op==='forget')delete values[key];
    else{
      const at=new Date().toISOString(),corrections=values[key]?.corrections??[];
      if(op==='correct'){
        assert(validText(reason),'请说明纠正原因');
        corrections.push({at,reason});
      }
      values[key]={value,at,corrections:corrections.slice(-10)};
    }
    const json=JSON.stringify({kind,values},null,2)+'\n';
    assert(Buffer.byteLength(json)<=1024*1024,'记忆文件过大，请分项目保存');
    await fs.writeFile(temp,json,{flag:'wx',mode:0o600});
    if(isNew)await fs.link(temp,file);
    else await fs.rename(temp,file);
    return {file,op,key};
  }finally{
    await fs.rm(temp,{force:true});
    await fd.close();
    await fs.unlink(lock);
  }
}
