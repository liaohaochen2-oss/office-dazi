import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import {writeCsv} from './io.mjs';
import {readRows, pythonBin} from './platform.mjs';

const standard='姓名 部门 单位 联系人 电话 手机号 工号 日期 到期日 有效期 发票号码 合同编号 订单号 金额 合计 价税合计'.split(' ');
const columns=['来源文件','处理状态','复核说明'];
const describe=t=>t.replace(/\s+/gu,' ').trim();
const escaped=t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const schedule=/((?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|(?:本|下)?(?:周|星期)[一二三四五六日天]|今天|明天|后天|月底)(?:\s*(?:上午|中午|下午|晚上|凌晨))?(?:\s*\d{1,2}(?:点(?:半|\d{1,2}分?)?|[:：]\d{2}(?:[:：]\d{2})?))?/u;

// Only collect candidates with an explicit task signal. Keep the original due-date phrase.
function task(text){
  if(!/(待办|行动项|负责人|负责|跟进|需完成|请.{0,20}(提交|整理|发给|确认|提供|完成)|\bTODO\b|^- \[ \])/iu.test(text)) return;
  if(/已完成|已取消|无需|不必|不再|不用|取消待办/u.test(text)) return;
  const owner=text.match(/(?:负责人|指派给|执行人)\s*[:：]?\s*[@＠]?([\p{L}\d_]{1,16})(?=[，、,；。\s]|$)/u)
    ?? text.match(/[@＠]([\p{L}\d_]{2,16})(?=\s|[，,。]|$)/u)
    ?? text.match(/(?:由|请)\s*([\p{L}\d_]{2,8}?)\s*(?:负责|跟进)/u)
    ?? text.match(/(?:^|[：:，,\s])[@＠]?([\p{L}\d_]{2,8}?)\s*(?:负责|跟进|于(?:周|下周|本周|\d+月))/u);
  const message=text.replace(/^(?:\S+\s+)?(?:20\d\d[-/.年])?\d{1,2}[-/.月]\d{1,2}日?\s*\d{1,2}:\d{2}(?::\d{2})?\s*/u,'');
  const explicit=message.match(/(?:截止(?:日期|时间)?|最晚|限期|截至)\s*[:：]?\s*([^，,。；;]{2,64})/u)?.[1];
  const when=(explicit??message).match(schedule);
  const first=explicit?.split(' ')[0];
  const due=first&&(!when||when.index!==0||first.length>=when[0].length)?first:when?.[0];
  return [owner?.[1]??'',due??'',text];
}

export function fieldsAndTasks(pages,requested){
  const labels=[...new Set([...requested,...standard])].sort((a,b)=>b.length-a.length);
  const marker=new RegExp('(?:^|[\\s,，;；。|])('+labels.map(escaped).join('|')+'|[\\p{L}\\d_（）()]{1,18})\\s*[:：]','gu');
  const found=new Map(), tasks=[];
  for(const {page,text} of pages){
    const lines=text.split(/\r?\n/);
    for(const [idx,raw] of lines.entries()){
      const line=describe(raw), evidence={page,line:idx+1,source:line};
      const action=task(line);
      if(action) tasks.push([page,idx+1,...action]);
      // A clock such as 14:30 is part of the preceding value, not a new label.
      const hits=[...line.matchAll(marker)].filter(m=>!/^\d+$/u.test(m[1]));
      // Two-column tables often flatten to a label, a space and one value in a PDF.
      if(!hits.length){
        const key=labels.find(k=>line.startsWith(k+' '));
        if(key) hits.push(Object.assign([key+' ',key],{index:0}));
      }
      for(const [i,m] of hits.entries()){
        const field=m[1];
        if(!requested.length&&/^(待办|行动项|TODO)$/iu.test(field))continue;
        if(columns.includes(field)||requested.length&&!requested.includes(field)) continue;
        const value=line.slice(m.index+m[0].length,hits[i+1]?.index).trim().replace(/[，,；;。]$/u,'').trim();
        if(!value) continue;
        if(!found.has(field)) found.set(field,[]);
        found.get(field).push({...evidence,value});
      }
    }
  }
  const values=new Map(),issues=[];
  for(const field of requested.length?requested:found.keys()){
    const vs=new Set((found.get(field)||[]).map(t=>t.value));
    if(vs.size!==1) issues.push((vs.size?'多个候选值 ':'未提取 ')+field);
    else values.set(field,[...vs][0]);
  }
  return {values,evidence:Object.fromEntries(found),issues,tasks};
}

async function extraction(output,records,requested){
  const keys=new Set(requested), tasks=[['来源文件','页码','行号','负责人候选','期限原文','待办原文','状态']];
  const rows=[];
  for(const r of records){
    const {values,evidence,issues,tasks:actions}=fieldsAndTasks(r.pages,requested);
    for(const key of values.keys()) keys.add(key);
    if(!values.size&&!actions.length&&!issues.length&&!r.issues.length) issues.push('未识别到明确字段或待办');
    r.issues.push(...issues);
    r.evidence=evidence;
    for(const row of actions) tasks.push([r.file,...row,'待确认']);
    const status=r.issues.length?'待复核':'已提取';
    rows.push({metadata:[r.file,status,r.issues.join('、')],values});
    delete r.pages;
  }
  const labels=[...keys];
  assert(labels.length<=512,'识别出过多字段，请指定 --fields');
  await fs.writeFile(path.join(output,'字段提取.csv'),writeCsv([[...columns,...labels],...rows.map(r=>[...r.metadata,...labels.map(k=>r.values.get(k))])]));
  await fs.writeFile(path.join(output,'待办清单.csv'),writeCsv(tasks));
  await fs.writeFile(path.join(output,'提取记录.json'),JSON.stringify(records,null,2)+'\n');
  return {total:records.length,review:records.filter(r=>r.issues.length).length,tasks:tasks.length-1};
}

// Keep extracted text and generated documents private until the JS checks
// and manifests also succeed. A failed batch can retry the same output path.
async function stageDirectory(input,output){
  const exists=f=>fs.lstat(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
  assert(!await exists(output),'输出目录已存在，请使用新目录');
  let parent=path.dirname(output);
  while(!await exists(parent)) parent=path.dirname(parent);
  const base=await fs.realpath(parent);
  if((await fs.stat(input)).isDirectory()){
    const rel=path.relative(await fs.realpath(input),base);
    assert(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'请将输出目录放在输入目录之外');
  }
  return fs.mkdtemp(path.join(base,'.office-dazi-papers-'));
}

export async function papers(command,args){
  const value={type:'string'};
  const {positionals:files,values:options}=parseArgs({args,allowPositionals:true,options:command==='fill'?{name:value,sheet:value,pdf:{type:'boolean'}}:command==='extract'?{fields:value}:{}});
  assert(['fill','extract','convert'].includes(command)&&files.length===(command==='fill'?3:2),command+' 参数有误，请查看 --help');
  const input=path.resolve(files[0]),output=path.resolve(files.at(-1));
  const fields=options.fields===undefined?[]:options.fields.split(/[,，、]/u).map(f=>f.trim());
  assert(fields.length<=128&&fields.every(k=>k.length&&k.length<=60&&!columns.includes(k)&&!/[：:\r\n]/u.test(k))&&new Set(fields).size===fields.length,'字段名不能重复、留空或使用内置表头');
  let rows;
  if(command==='fill'){
    assert(/\.docx$/i.test(input),'模板请使用 DOCX');
    rows=await readRows(files[1],options.sheet);
    assert(rows.length,'名单为空');
    options.name??=Object.hasOwn(rows[0],'姓名')?'姓名':Object.keys(rows[0])[0];
    assert(Object.hasOwn(rows[0],options.name),'名单缺少命名字段 '+options.name);
    rows=rows.map((r,i)=>[r[Symbol.for('office-dazi.row')]??i+2,r]);
  }
  const stage=await stageDirectory(input,output);
  try{
    const work=path.join(stage,'产物');
    const result=await produce(command,input,work,rows,options,fields);
    await fs.mkdir(path.dirname(output),{recursive:true});
    await fs.mkdir(output,{mode:0o700});
    for(const file of await fs.readdir(work))
      await fs.rename(path.join(work,file),path.join(output,file));
    return {output,...result};
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}

async function produce(command,input,output,rows,options,fields){
  const py=spawnSync(pythonBin(),['-I','-B','-X','utf8',fileURLToPath(new URL('./papers.py',import.meta.url))],{
    input:JSON.stringify({command,input,output,rows,...options}),encoding:'utf8',maxBuffer:128*1024*1024
  });
  if(py.error) throw Error('无法调用 Python，请检查 DAZI_PYTHON 或拆分大批次。'+py.error.message);
  if(py.status!==0) throw Error(py.stderr.trim().split('\n').at(-1)||'文档处理异常退出');
  const records=JSON.parse(py.stdout);
  if(command==='extract') return extraction(output,records,fields);
  await fs.writeFile(path.join(output,'生成清单.csv'),writeCsv([['来源文件或行号','处理状态','Word 文件','PDF 文件','复核说明'],...records]));
  return {total:records.length,review:records.filter(r=>r[1]==='待复核').length};
}
