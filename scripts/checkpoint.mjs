import path from 'node:path';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {indexPage} from './index-page.mjs';

const version=JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url),'utf8')).version;
export async function digest(file){
  const h=createHash('sha256');
  async function visit(f){
    const stat=await fs.lstat(f);
    assert(stat.isDirectory()||stat.isFile(),'断点模式不跟随链接或特殊文件');
    if(stat.isDirectory()){
      const names=(await fs.readdir(f)).sort();
      h.update(JSON.stringify(names));
      for(const n of names)await visit(path.join(f,n));
    }else{
      h.update('file:'+stat.size+':');
      for await (const chunk of createReadStream(f))h.update(chunk);
    }
  }
  await visit(file);
  return h.digest('hex');
}
async function fingerprint(step,root,base,verified){
  const inputs=[...step.inputs,...step.paths.map(k=>step.options[k]),...(step.options.right??[])];
  const hashes=[];
  for(const f of inputs)hashes.push(await digest(f.startsWith('@')?path.join(base,f.slice(1)):path.join(root,f)));
  const day=['tasks','catalog'].includes(step.command)&&!step.options['as-of']?new Date().toDateString():null;
  const snapshot=[version,step,hashes,day];
  // Recompute lookups and their consumers made before CSV unit tracking.
  if(['analyze','catalog','report'].includes(step.command))snapshot.push('business-units-1');
  if(['lookup','reconcile','combine','diff'].includes(step.command))snapshot.push('table-units-1');
  // Earlier task drafts could include ambiguous or excluded source rows.
  if(step.command==='tasks')snapshot.push('task-conflicts-1');
  if(step.command==='mask')snapshot.push('mask-coverage-2');
  // A passing verify is a prerequisite even when the next step does not read
  // its JSON. Bind later cache entries to that exact validation batch.
  if(verified)snapshot.push(verified);
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
const resultStamp=step=>createHash('sha256').update(JSON.stringify([step.key,step.hash,step.result])).digest('hex');
const json=v=>JSON.stringify(v,null,2)+'\n';
export async function atomic(file,text){
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,text,{mode:0o600,flag:'wx'});
  try{await fs.rename(tmp,file);}finally{await fs.rm(tmp,{force:true});}
}
export function hold({id,command,result:r}){
  if(command==='verify'&&(r.passed!==true||r.differences!==0||r.review!==0)){
    const label=id?'步骤「'+id+'」':'';
    return label+'独立验证未通过，流程已暂停。差异 '+r.differences+' 格，待复核 '+r.review+' 行。';
  }
  if(command==='reconcile'&&r.review){
    const affected=[['orders','订单'],['payments','回款']].flatMap(([side,label])=>{
      const s=r.sources?.[side];
      if(!s?.rateAmount&&!s?.timeAmount)return [];
      const kinds=[s.rateAmount?'百分比':'',s.timeAmount?'日期或时间':''].filter(Boolean).join('和');
      return [label+'表金额列「'+s.amount+'」含'+kinds];
    });
    if(affected.length)return '步骤「'+id+'」已暂停。'+affected.join('，')+'，请改选以元为单位的金额列，再重新预演。';
  }
  if(['batch','run','clean','combine','diff','lookup','reconcile'].includes(command)&&(r.review||r.pending))return '表格有待复核行或对账差异，已暂停后续处理';
  return null;
}
async function resumeSteps(previous){
  const p=path.resolve(previous);
  const file=path.join(p,'执行记录.json');
  let info;
  try{
    assert((await fs.lstat(p)).isDirectory(),'请用 --resume 指定上次启用断点的结果目录');
    assert((await fs.lstat(file)).isFile(),'断点目录中的执行记录.json 必须是普通文件');
    info=JSON.parse(await fs.readFile(file,'utf8'));
  }catch(e){
    if(e.code==='ENOENT')throw Error('未找到执行记录.json，请用 --resume 指定上次启用断点的结果目录');
    if(e instanceof SyntaxError)throw Error('执行记录.json 已损坏。请保留旧目录并用 --checkpoint 在新目录重新执行');
    throw e;
  }
  assert(info?.checkpoint===1&&Array.isArray(info.completed),'旧结果未启用断点。请指定新目录并使用 --checkpoint 重新执行');
  return info.completed;
}
export async function checkedRun({steps,effective,output,root,previous,perform}){
  const cache=previous?await resumeSteps(previous):[];
  let verified;
  const record={checkpoint:1,title:effective.title,completed:[],paused:null,finished:false};
  await fs.mkdir(output,{mode:0o700});
  await atomic(path.join(output,'执行方案.json'),json(effective));
  async function update(){
    await atomic(path.join(output,'执行记录.json'),json(record));
    await atomic(path.join(output,'打开结果.html'),indexPage(record,steps.length));
  }
  await update();
  for(const step of steps){
    try{
      const key=await fingerprint(step,root,output,verified),dest=path.join(output,step.id);
      const old=cache.find(c=>c?.id===step.id&&c.command===step.command&&c.key===key&&c.result&&c.stamp===resultStamp(c)&&!hold(c));
      let done;
      if(old){
        const src=path.resolve(previous,step.id);
        if(await digest(src).catch(()=>null)===old.hash){
          await fs.cp(src,dest,{recursive:true,force:false,errorOnExist:true});
          assert(await digest(dest)===old.hash,'已完成的产物在复制中发生变化');
          done={...old,reused:true,files:await fs.readdir(dest)};
        }
      }
      done??={...await perform(step,root,output),reused:false};
      assert(key===await fingerprint(step,root,output,verified),'处理时输入内容改变，请核对后重跑');
      done.key=key;
      done.hash=await digest(dest);
      done.stamp=resultStamp(done);
      record.completed.push(done);
      record.paused=hold(done);
      if(record.paused)break;
      if(step.command==='verify')verified=key;
      await update();
    }catch(e){
      record.paused='步骤「'+step.id+'」失败。'+e.message;
      await update();
      throw Error(record.paused+'。已完成步骤已保留，可用 --resume 续跑。');
    }
  }
  record.finished=!record.paused;
  await update();
  return {output,...record};
}
