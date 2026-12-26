// A private, local history. The exported workflow contains operations, never
// examples, filenames, or source code derived from a spreadsheet.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {str,decimal} from './core.mjs';
import {inputs} from './io.mjs';
import {learn,sourceTable,targetTable,verify} from './learn.mjs';
import {parseLessonArgs} from './lesson.mjs';
import {execute,isId,ensurePlan,dateRule,bareDateNumber} from './replay.mjs';
import {loadArtifact} from './platform.mjs';
import {readBusinessWorkbook} from './workbook.mjs';
import {conjunction} from './conditions.mjs';

const meta='规则履历.json',flow='流程.json',kind='office-dazi/rules/1';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sheet=(data,start=1)=>[{source:'样例',name:'样例',start,data}];
const stat=file=>fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
const index=(n,label)=>{assert(/^[1-9]\d*$/.test(n)&&Number.isSafeInteger(+n),label+'应为正整数');return +n;};
const engine={read:async bytes=>readBusinessWorkbook(bytes,(await loadArtifact()).SpreadsheetFile)};

// Older desktop versions had no origin marker. Require the old generated
// name AND the actual normalized raw/finished pair from that release. A
// manually created library takes precedence, regardless of its name.
const legacyPair='c2491e4aa379b355b6ee08ba26dca3b0c2e9aa4fbb9928cc998f72fbfc983773';
function demoOrigin(dir,store){
  if(typeof store.demo==='boolean')return store.demo;
  if(!/^示例销售月报(?: (?:[2-9]|[1-9]\d+))?$/.test(path.basename(dir)))return false;
  const first=store.versions?.[0],pair=store.samples?.[legacyPair];
  return !!pair&&first?.keys?.length===1&&first.keys[0]===legacyPair&&
    !Object.keys(first.hints??{}).length&&digest(pair)===legacyPair;
}

export async function isDemoRule(dir){
  if(!(await stat(dir))?.isDirectory())return false;
  const file=path.join(dir,meta),info=await stat(file);
  if(!info)return false; // Plain learned workflows have no version history.
  assert(info.isFile()&&info.size<=96*1024*1024,'请检查规则库的履历文件');
  const handle=await fs.open(file,'r');
  try{
    // The desktop polls its state often. Read only the origin prefix for
    // marked stores instead of repeatedly loading private business samples.
    const prefix=Buffer.alloc(96);
    const {bytesRead}=await handle.read(prefix,0,prefix.length,0);
    const text=prefix.toString('utf8',0,bytesRead);
    for(const demo of [false,true]){
      if(text.startsWith(JSON.stringify({kind,demo}).slice(0,-1)+','))return demo;
    }
    const store=JSON.parse(await handle.readFile('utf8'));
    return store.kind===kind&&demoOrigin(dir,store);
  }finally{await handle.close();}
}

async function normalize(source,target,opts,onCalendar){
  const read=async (file,tab)=>inputs([file],{sheets:tab?[tab]:[]},engine);
  const originals=await read(source,opts.sourceSheet);
  const src=sourceTable(originals,opts.header);
  const body=src.rows.map(r=>src.names.map(k=>r[k]));
  const results=await read(target,opts.targetSheet);
  const t=targetTable(results,opts.targetHeader);
  // Workbook provenance describes this submission only. Keep it outside
  // the normalized pair, whose hash identifies a historical example.
  const a=originals[0].nativeDates,b=results[0].nativeDates;
  if(a||b)onCalendar({...(a?{source:a}:{}),...(b?{target:b}:{})});
  return {input:[src.names,...body],output:[t.names,...t.body]};
}
function replay(config,pairs){
  // Normalized history begins with the fields, with no title or blank rows.
  // Anchor that first record at the selected physical line during playback.
  return pairs.map(({input,output},i)=>{
    const {report:r}=verify(config,sheet(input,config.header),{names:output[0],body:output.slice(1)},{diagnose:false});
    return {sample:i+1,rows:r.结果行数,cells:r.核对单元格,differences:r.差异单元格,review:r.待复核,passed:r.通过};
  });
}

// Make identical order numbers in different periods distinct for alignment only.
// Restore original values for every replay. Sorting is inferred per period rather
// than treating the last record in one month and first in the next as neighbours.
function joint(pairs,hints){
  const fields=pairs[0].input[0],names=pairs[0].output[0];
  const tables=pairs.map(({input,output})=>{
    const order=fields.map(k=>input[0].indexOf(k));
    assert(fields.length===input[0].length&&!order.includes(-1),'原表字段发生变化，需另建规则库');
    assert(isDeepStrictEqual(names,output[0]),'成品列或列顺序改变，请统一后再学');
    return {a:input.slice(1).map(r=>order.map(i=>r[i])),b:output.slice(1)};
  });
  const [from,to=from]=hints.key?.split('=')??[];
  const eligible=[];
  for(const [j,f] of fields.entries()){
    if(hints.group?f!==hints.group:from?f!==from:!isId(f))continue;
    for(const [k,g] of names.entries()){
      if(to&&g!==to)continue;
      if(!tables.every(({a,b})=>{
        const keys=new Set(a.map(r=>str(r[j]))),ids=new Set(b.map(r=>str(r[k])));
        return !keys.has('')&&ids.size===b.length&&[...ids].every(id=>keys.has(id));
      }))continue;
      eligible.push({j,k,score:(f===g?10:0)+(isId(g)?2:0)});
    }
  }
  eligible.sort((a,b)=>b.score-a.score);
  const opts={...hints};
  delete opts.sort;
  delete opts.header;
  delete opts.targetHeader;
  if(!eligible.length){
    return learn(sheet([fields,...tables.flatMap(t=>t.a)]),sheet([names,...tables.flatMap(t=>t.b)]),opts).c;
  }
  assert(eligible.length===1||eligible[0].score>eligible[1].score,'有多个可用标识列，请用 --key 原列=结果列 指定');
  const {j,k}=eligible[0];
  const raw=[fields],target=[names];
  for(const [n,{a,b}] of tables.entries()){
    const position=new Map();
    for(const r of a){
      const id=n+'#'+str(r[j]);
      if(!position.has(id))position.set(id,position.size);
      raw.push(r.with(j,id));
    }
    const rows=b.map(r=>r.with(k,n+'#'+str(r[k])));
    rows.sort((x,y)=>position.get(x[k])-position.get(y[k]));
    for(const row of rows)target.push(row);
  }
  if(!hints.group)opts.key=fields[j]+'='+names[k];
  if(opts.group||opts.filter&&!/[,，]/.test(opts.filter))return learn(sheet(raw),sheet(target),opts).c;
  if(opts.filter)return conjunction(raw,target,j,k,opts);
  try{return learn(sheet(raw),sheet(target),opts).c;}
  catch(error){
    if(error.message.includes('多个字段')||error.message.includes('多种解释'))throw error;
    try{return conjunction(raw,target,j,k,opts);}
    catch(other){
      if(other.message.includes('多种解释'))throw other;
      throw error;
    }
  }
}

function infer(pairs,opts){
  const errors=[],valid=new Map(),seen=new Set();
  function attempt(fn){
    try{
      const c=fn();
      if(opts.header)c.header=opts.header;
      if(opts.sourceSheet)c.sheets=[opts.sourceSheet];
      const p=c.learned;
      delete p.sort;
      const id=digest(c);
      if(seen.has(id))return;
      seen.add(id);
      const check=sort=>{
        const trial=sort?{...c,learned:{...p,sort}}:c;
        const results=replay(trial,pairs);
        if(results.some(x=>!x.passed))return false;
        valid.set(digest(trial),{config:trial,checks:results});
        return true;
      };
      if(!opts.sort&&check(null))return;
      // A sort cannot repair missing rows, an unrecognised category, or
      // incorrect values. Reject these candidates before trying permutations.
      for(const {input,output} of pairs){
        const m=execute(c,sheet(input,c.header));
        if(m.stats.review||m.transformed.length!==output.length)return;
      }
      for(const [column,{name}] of p.columns.entries()){
        const numeric=!isId(name)&&pairs.every(t=>t.output.slice(1).every(r=>decimal(r[column])!==null));
        for(const direction of ['asc','desc']){
          if(opts.sort&&opts.sort!==name+':'+direction)continue;
          check({column,direction,as:numeric?'number':'text'});
        }
      }
    }catch(e){errors.push(e.message);}
  }
  if(pairs.length>1||opts.filter&&/[,，]/.test(opts.filter))attempt(()=>joint(pairs,opts));
  if(!valid.size)for(const {input,output} of pairs){
    attempt(()=>learn(sheet(input,opts.header),sheet(output,opts.targetHeader),opts).c);
  }
  if(!valid.size&&pairs.length===1&&!opts.filter)attempt(()=>joint(pairs,opts));
  const reason=errors.find(msg=>msg.includes('联合筛选存在多种解释'))??errors[0]??'';
  assert(valid.size,'无法找到同时通过全部样例的规则。请核对历史口径、补充样例或明确 --key、--filter、--sort。'+reason);
  assert(valid.size===1,'存在多种可行规则，请用 --key、--filter 或 --sort 提供明确依据');
  return valid.values().next().value;
}

function changes(old,c){
  const lines=[],p=c.learned,prior=old?.learned;
  if(c.header!==old?.header)lines.push('读取第 '+c.header+' 行表头');
  if(!isDeepStrictEqual(c.sheets,old?.sheets))lines.push('读取工作表「'+c.sheets.join('、')+'」');
  if(!prior||p.mode!==prior.mode)lines.push(p.mode==='detail'?'按明细处理':'按组汇总');
  if(c.duplicates!==old?.duplicates)lines.push(c.duplicates==='exact'?'删除完全重复的行':'保留重复行');
  if(p.key!==prior?.key)lines.push(p.key?'按「'+p.key+'」检查重号':'不再指定明细键');
  const f=p.filter;
  if(!isDeepStrictEqual(f,prior?.filter)){
    if(!f)lines.push('取消筛选');
    else if(f.kind==='all'){
      lines.push('联合筛选，以下条件需同时满足，未知类别待复核');
      for(const x of f.conditions)lines.push(x.field+' 保留「'+x.keep.join('、')+'」，排除「'+x.drop.join('、')+'」');
    }
    else if(f.kind==='range')lines.push(f.field+' 保留'+(f.keepSide==='low'?'不大于 '+f.low:'不小于 '+f.high)+' 的数值，'+f.low+' 与 '+f.high+' 之间待复核');
    else lines.push(f.field+' 保留「'+f.keep.join('、')+'」，排除「'+f.drop.join('、')+'」，新类别待复核');
  }
  const ops={copy:'保留',date:'统一日期格式',month:'提取月份',number:'转为数值',yuan:'按元处理',wan:'万元转元',fen:'分转元',upper:'转大写',lower:'转小写',key:'按此分组',count:'统计行数',sum:'合计',mean:'求平均值'};
  const symbols={add:' + ',sub:' − ',mul:' × ',div:' ÷ '};
  for(const [i,col] of p.columns.entries()){
    if(isDeepStrictEqual(col,prior?.columns[i]))continue;
    const expr=symbols[col.op]?col.fields.map(k=>'「'+k+'」').join(symbols[col.op]):ops[col.op]+(col.fields.length?'（'+col.fields[0]+'）':'');
    lines.push('第 '+(i+1)+' 列「'+col.name+'」 = '+expr);
  }
  for(const col of prior?.columns??[])if(!p.columns.some(k=>k.name===col.name))lines.push('取消输出「'+col.name+'」');
  if(!isDeepStrictEqual(p.sort,prior?.sort))lines.push(p.sort?'按「'+p.columns[p.sort.column].name+'」'+(p.sort.direction==='asc'?'升序':'降序'):'恢复原顺序');
  if(!lines.length)lines.push('规则不变，更新已验证的样例范围');
  return lines;
}

async function load(dir,create){
  const st=await stat(dir);
  const empty={kind,active:null,candidate:null,versions:[],samples:{}};
  if(!st&&create)return empty;
  assert(st?.isDirectory(),'请指定已有规则库，不能是符号链接');
  const file=path.join(dir,meta),live=path.join(dir,flow);
  const ms=await stat(file),ls=await stat(live);
  if(create&&!ms&&!(await fs.readdir(dir)).length)return empty;
  assert(ms?.isFile()&&ms.size<=96*1024*1024,'请指定办公搭子规则库或空目录');
  const store=JSON.parse(await fs.readFile(file,'utf8'));
  assert(store.kind===kind&&Array.isArray(store.versions)&&store.versions.every((v,i)=>v.id===i+1),'规则库版本或结构异常');
  const active=store.versions[store.active-1];
  if(store.active!=null){
    assert(ls?.isFile()&&active?.approved,'启用文件缺失或损坏，请恢复规则库备份');
    const current=JSON.parse(await fs.readFile(live,'utf8'));
    assert(isDeepStrictEqual(current,active.config),'流程.json 已被手动修改，请先核对并恢复规则库备份');
  }else assert(!ls,'已有同名的流程文件，不能覆盖');
  return store;
}
function samplesOf(store,v){
  const dateColumns=v?.config?.learned?.columns.filter(dateRule).map(c=>c.fields[0])??[];
  return (v?.keys??[]).map((key,n)=>{
    const pair=store.samples[key];
    assert(pair&&digest(pair)===key,'规则库样例内容已变更，请恢复备份');
    // Old histories saved the serial but neither the workbook calendar nor
    // the cell format. Never reinterpret those numbers as 1900 dates. A
    // filtered-out row still has no bearing on replay.
    const positions=dateColumns.map(field=>pair.input[0].indexOf(field));
    if(positions.length&&pair.input.some((row,i)=>i&&positions.some(j=>bareDateNumber(row[j])))){
      const model=execute(v.config,sheet(pair.input,v.config.header));
      assert(!model.review.some(r=>dateColumns.some(field=>bareDateNumber(r.values[field]))),
        '历史第 '+(n+1)+' 组样例只保留了日期数字，无法确认原工作簿的日期系统。请用原表和成品在新规则库重新学习。');
    }
    return pair;
  });
}
// Old histories discarded Excel styles before storing their matrices. A
// number might have been a rate or a duration; its magnitude cannot tell us.
// Plain CSV cells were kept as strings. Track the old unchecked positions on
// each version, outside the sample hash, until both originals are resubmitted.
function uncheckedSamples(store,v){
  if(!v)return [];
  if(Array.isArray(v.unitUnchecked)&&v.unitUnchecked.every((n,i)=>Number.isInteger(n)&&
      n>0&&n<=v.keys.length&&(!i||n>v.unitUnchecked[i-1])))return v.unitUnchecked;
  const positions=[];
  const hasNumbers=matrix=>Array.isArray(matrix)&&matrix.some((row,i)=>i&&Array.isArray(row)&&row.some(value=>typeof value==='number'));
  for(const [i,key] of v.keys.entries()){
    const pair=store.samples?.[key];
    if(hasNumbers(pair?.input)||hasNumbers(pair?.output))positions.push(i+1);
  }
  return positions;
}
function unitWarnings(store,v){
  const old=uncheckedSamples(store,v);
  if(!old.length)return [];
  const groups=old.length<=5?'第 '+old.join('、')+' 组':old.length+' 组';
  return [groups+'历史样例未保留 Excel 数字格式。回放一致也可能把百分比或时长当金额。请用原始工作簿和成品重新学习并核对。'];
}
function status(output,s){
  const shown=s.versions[(s.candidate??s.active)-1];
  const warnings=unitWarnings(s,shown);
  const changes=[...warnings,...(shown?.changes??[])];
  // A pending candidate must not change the defaults for the next sample.
  const positions={},hints=s.versions[s.active-1]?.hints;
  for(const key of ['sourceSheet','targetSheet','header','targetHeader']){
    if(hints?.[key]&&str(hints[key]))positions[key.replace(/[A-Z]/,x=>'-'+x.toLowerCase())]=hints[key];
  }
  return {output,demo:s.demo,active:s.active,candidate:s.candidate,positions,samples:shown?.keys.length??0,
    ...(warnings.length?{warnings}:{}),changes,checks:shown?.checks??[],
    versions:s.versions.map(v=>({id:v.id,base:v.base,active:v.id===s.active,approved:v.approved,samples:v.keys.length,created:v.created,changes:v===shown?changes:v.changes}))};
}
async function save(dir,s,old,swap){
  const bytes=JSON.stringify({kind,demo:s.demo,...s})+'\n';
  assert(Buffer.byteLength(bytes)<=96*1024*1024,'样例库超过 96 MiB，请选取较小且有代表性的样例');
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const lock=path.join(dir,'.office-dazi-rules.lock');
  const fd=await fs.open(lock,'wx',0o600);
  const tmp=await fs.mkdtemp(path.join(dir,'.staging-'));
  const active=path.join(dir,flow),state=path.join(dir,meta);
  const put=(name,data)=>fs.writeFile(path.join(tmp,name),data,{flag:'wx',mode:0o600});
  try{
    const exists=await stat(state);
    assert((exists?digest(await load(dir,false)):null)===old,'规则库已变更，请重新查看版本');
    if(!exists)assert(!(await stat(active)),'已有同名流程文件，不能覆盖');
    await put(meta,bytes);
    if(swap){
      await put(flow,JSON.stringify(s.versions[s.active-1].config,null,2)+'\n');
      if(await stat(active))await fs.copyFile(active,path.join(tmp,'prior'));
      await fs.rename(path.join(tmp,flow),active);
    }
    try{await fs.rename(path.join(tmp,meta),state);}
    catch(e){
      if(swap){
        if(await stat(path.join(tmp,'prior')))await fs.rename(path.join(tmp,'prior'),active);
        else await fs.unlink(active);
      }
      throw e;
    }
  }finally{
    await fd.close();
    await fs.unlink(lock);
    await fs.rm(tmp,{recursive:true,force:true});
  }
}

export async function evolve(cmd,args){
  const text={type:'string'},confirm={type:'boolean'};
  const specs={evolve:{key:text,filter:text,sort:text,group:text,replace:text,'dry-run':confirm,header:text,'target-header':text,'source-sheet':text,'target-sheet':text},
    versions:{},adopt:{confirm},rollback:{confirm},'export-skill':{confirm}};
  assert(Object.hasOwn(specs,cmd),'未知的规则版本命令');
  const {positionals:[folder,...files],values:o}=cmd==='evolve'?parseLessonArgs(args,specs[cmd]):
    parseArgs({args,allowPositionals:true,options:specs[cmd]});
  assert(folder,'请提供规则库目录');
  const output=path.resolve(folder),s=await load(output,cmd==='evolve');
  const base=s.versions[s.active-1],old=s.versions.length?digest(s):null;
  s.demo=demoOrigin(output,s);
  if(cmd==='versions'){
    assert(!files.length,'versions 仅需规则库目录');
    return status(output,s);
  }
  if(cmd==='export-skill'){
    assert(base&&files.length===1,'请指定已启用的规则库及新的技能目录');
    const {exportSkill}=await import('./export-skill.mjs');
    const warnings=unitWarnings(s,base);
    const exported=await exportSkill(base.config,files[0],o.confirm);
    return {...exported,warnings:[...exported.warnings,...warnings],demo:s.demo};
  }
  if(cmd==='evolve'){
    assert(!s.demo,'旧版演示库已停用。请新建个人规则库学习自己的原表和成品。');
    assert(files.length>0&&files.length%2===0,'evolve 需要配对的原表和成品，可连续提供多组');
    const pairs=samplesOf(s,base),opts={...base?.hints},calendars=[];
    const unchecked=new Set(uncheckedSamples(s,base));
    for(const k of ['key','filter','group','sort','header','targetHeader','sourceSheet','targetSheet']){
      const a=k.replace(/[A-Z]/,x=>'-'+x.toLowerCase());
      if(o[a]!==undefined)opts[k]=o[a];
    }
    const replace=o.replace===undefined?null:index(o.replace,'样例序号');
    if(replace)assert(replace<=pairs.length&&files.length===2,'--replace N 需要现有样例编号和一组修正后的原表及成品');
    for(let i=0;i<files.length;i+=2){
      let pair;
      const sample=i/2+1;
      try{pair=await normalize(files[i],files[i+1],opts,stats=>calendars.push({sample,...stats}));}
      catch(e){
        if(files.length===2)throw e;
        throw Error('本次第 '+sample+' 组样例：'+e.message,{cause:e});
      }
      const same=pairs.findIndex(x=>isDeepStrictEqual(x.input,pair.input));
      if(replace){
        assert(same===replace-1,'修正必须提供原来那组相同的原表');
        pairs[same]=pair;
      }else if(same<0)pairs.push(pair);
      else assert(isDeepStrictEqual(pairs[same].output,pair.output),'第 '+(same+1)+' 组原表已有不同成品，确认要修订这组后可用 --replace '+(same+1));
      if(same>=0)unchecked.delete(same+1);
    }
    // An explicit correction can restore all previously excluded rows.
    // Don't pin the next candidate to an old filter without any evidence.
    // A filter supplied on this request still has to be honored.
    if(replace&&opts.filter&&!o.filter&&pairs.every(t=>t.input.length===t.output.length))delete opts.filter;
    const {config,checks}=infer(pairs,opts);
    const keys=pairs.map(pair=>{const id=digest(pair);s.samples[id]=pair;return id;});
    const v={id:s.versions.length+1,base:s.active,approved:false,created:new Date().toISOString(),keys,
      unitUnchecked:[...unchecked],hints:opts,config,checks,changes:changes(base?.config,config)};
    if(replace)v.changes.unshift('已用人工修订的成品替换第 '+replace+' 组，历史版本保留旧成品');
    s.candidate=v.id;
    s.versions.push(v);
    if(!o['dry-run'])await save(output,s,old,false);
    return {...status(output,s),dryRun:!!o['dry-run'],...(calendars.length?{calendars}:{})};
  }
  assert(files.length===1&&o.confirm,'请先核对版本和变更，再指定版本号及 --confirm');
  const id=index(files[0],'版本号'),v=s.versions[id-1];
  assert(v&&v.keys?.length,'没有此版本');
  if(cmd==='adopt')assert(s.candidate===id&&v.base===s.active,'候选版本已过期，请重新查看或学习');
  else assert(v.approved,'只能回退至曾经启用的版本');
  ensurePlan(v.config.learned);
  const checks=replay(v.config,samplesOf(s,v));
  assert(checks.every(r=>r.passed)&&isDeepStrictEqual(checks,v.checks),'历史回放不一致，未更新启用规则');
  v.approved=true;
  s.active=id;
  s.candidate=null;
  await save(output,s,old,true);
  return status(output,s);
}
