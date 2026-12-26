import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// 只处理指定的两层目录。拒绝链接、未识别的文件和嵌套目录，避免静默漏表。
async function entries(dir) {
  const stat=await fs.lstat(dir);
  assert(stat.isDirectory(),dir+' 必须是普通目录');
  return (await fs.readdir(dir,{withFileTypes:true})).filter(e=>
    !e.name.startsWith('.')&&!e.name.startsWith('~$'));
}
export async function batchFiles(dir,c) {
  const folders=['主表',...(c.join?['右表']:[])];
  for(const entry of await entries(dir)) {
    assert(entry.isDirectory()&&folders.includes(entry.name),
      '收件目录只允许 '+folders.join('、')+' 子目录，请移出 '+entry.name);
  }
  const files=[];
  for(const folder of folders) {
    const source=path.join(dir,folder);
    const list=await entries(source);
    assert(list.length,folder+' 目录没有输入文件');
    if(folder==='右表') files.push('--right');
    for(const e of list.sort((a,b)=>a.name.localeCompare(b.name,'zh-Hans-CN',{numeric:true}))){
      assert(e.isFile()&&/\.(xlsx|csv|tsv)$/i.test(e.name),'请核查不支持的文件或目录 '+e.name);
      files.push(path.resolve(source,e.name));
    }
  }
  const names=new Set(files.filter(f=>f!=='--right').map(f=>path.basename(f)));
  for(const name of Object.keys(c.sources??{}))
    assert(names.has(name),'来源配置未命中 '+name+'，请核对文件名并更新流程');
  return files;
}
export function drift(previous,current) {
  const changes=[];
  const role=previous.every(x=>x.side);
  const key=x=>JSON.stringify([role?x.side:'',x.columns.map(c=>[c.name,c.unit??'']).sort()]);
  function counts(list) {
    const index=new Map();
    for(const sheet of list) {
      const k=key(sheet);
      if(!index.has(k)) index.set(k,{count:0,sheet});
      index.get(k).count++;
    }
    return index;
  }
  const before=counts(previous),after=counts(current);
  for(const k of new Set([...before.keys(),...after.keys()])) {
    const was=before.get(k)?.count??0,now=after.get(k)?.count??0;
    if(was===now) continue;
    const sample=(after.get(k)??before.get(k)).sheet;
    changes.push({角色:role?sample.side:'未区分',示例来源:sample.source,上次表数:was,本次表数:now,
      列:sample.columns.map(c=>c.unit?c.name+'('+c.unit+')':c.name)});
  }
  return changes;
}

// Compare every non-summary row, including excluded and disputed orders.
// A store with no accepted orders still submitted its file.
export function coverage(m,previous) {
  const field=m.c.group??m.c.split;
  if(!field) return {};
  const names=new Set();
  for(const r of m.rows) {
    if(['汇总行','重复表头'].includes(r.skip)) continue;
    const key=String(r.values[field]??'').trim();
    if(key) names.add(key);
  }
  const current={字段:field,数量:names.size};
  const result={分组覆盖:current};
  const fingerprint=value=>createHash('sha256').update(value).digest('base64url');
  if(names.size<=500) current.名称=[...names].sort();
  else current.名称摘要=Array.from(names,fingerprint).sort();
  const old=previous?.分组覆盖;
  if(old?.字段===field&&(old.名称||old.名称摘要)){
    // Crossing the display limit must not silently disable missing-group checks.
    const masked=!old.名称||!current.名称;
    const members=s=>masked?s.名称摘要??s.名称.map(fingerprint):s.名称;
    const before=new Set(members(old)),after=new Set(members(current));
    const difference=(left,right)=>[...left].filter(k=>!right.has(k)).map(k=>masked?'分组摘要 '+k.slice(0,12):k);
    result.分组变化={未再出现:difference(before,after),本次新增:difference(after,before)};
  }
  return result;
}
