// Read-only triage. An inbox never runs suggested jobs or renames a source.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {str,config} from './core.mjs';
import {ensurePlan} from './replay.mjs';
import {parseCsv,writeCsv} from './io.mjs';
import {pythonBin,readRows} from './platform.mjs';
import {matchTemplates,templates} from './catalog.mjs';
import {isDemoRule} from './evolve.mjs';

const byId=new Map(templates.map(t=>[t.id,t.title]));
const key=v=>str(v).normalize('NFKC').toLowerCase();
const ext=f=>path.extname(f).toLowerCase();
const sheet=/\.(xlsx|csv|tsv)$/i;
const pile=(map,k,item)=>{
  if(!map.has(k))map.set(k,[]);
  map.get(k).push(item);
};
const local=async p=>fs.lstat(p).catch(e=>{if(e.code!=='ENOENT')throw e;});
async function walk(dir,skip){
  const result=[];
  async function visit(folder){
    const names=(await fs.readdir(folder)).sort();
    for(const n of names){
      const file=path.join(folder,n),relative=path.relative(dir,file).split(path.sep).join('/');
      if(n.startsWith('.')||n.startsWith('~$')){skip.push(relative);continue;}
      const stat=await fs.lstat(file);
      if(stat.isDirectory())await visit(file);
      else if(stat.isFile())result.push({absolute:file,file:relative,size:stat.size});
      else skip.push(relative);
    }
  }
  await visit(dir);
  return result;
}
async function newPath(root,out){
  let cur=out;
  while(!await local(cur))cur=path.dirname(cur);
  assert(out!==cur,'输出目录已存在，请选择一个新目录');
  const actual=path.join(await fs.realpath(cur),path.relative(cur,out));
  const rel=path.relative(key(root),key(actual));
  assert(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'输出目录请放在收件目录之外');
}

async function readHistory(dir){
  const plans=[],ignored=[];
  if(!dir)return {plans,ignored};
  const stat=await fs.lstat(dir);
  assert(stat.isFile()||stat.isDirectory(),'请选择已保存的流程或规则库目录');
  const files=stat.isFile()?[{absolute:dir,file:path.basename(dir),size:stat.size}]:
    (await walk(await fs.realpath(dir),[])).filter(f=>/\.json$/i.test(f.file)&&path.basename(f.file)!=='规则履历.json');
  const origin=new Map();
  for(const {file,absolute,size} of files){
    if(size>1024*1024){ignored.push(file);continue;}
    try{
      const folder=path.dirname(absolute);
      if(!origin.has(folder))origin.set(folder,await isDemoRule(folder));
      if(origin.get(folder))continue;
      const rules=JSON.parse((await fs.readFile(absolute,'utf8')).replace(/^\uFEFF/,''));
      if(rules.version===1){
        const labels=config(rules);
        if(rules.learned){
          ensurePlan(rules.learned);
          const input=rules.learned.inputs;
          plans.push({file,matches:fields=>input.length===fields.length&&input.every(x=>fields.includes(x))});
        }else{
          const required=new Set([...(rules.key??[]),...(rules.required??[]),...(rules.join?.key??[]),
            rules.group,rules.metric,rules.date,...(rules.filters??[]).map(f=>f.field)].filter(Boolean));
          if(required.size)plans.push({file,matches:fields=>{
            const names=fields.map(h=>labels.get(key(h).replace(/\s/g,''))?.name??h);
            return [...required].every(k=>names.filter(n=>n===k).length===1);
          }});
        }
      }else if(rules.version===2&&Array.isArray(rules.steps)){
        const names=rules.steps.flatMap(s=>s.inputs??[]).filter(f=>typeof f==='string'&&!/^[@$]/.test(f));
        if(names.length)plans.push({file,byPath:true,matches:(_,name)=>names.some(f=>name===f||name.startsWith(f+'/'))});
      }
    }catch{ignored.push(file);}
  }
  return {plans,ignored};
}

async function signature(file){
  const handle=await fs.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try{
    const hash=createHash('sha256'),prefix=Buffer.alloc(65536);
    let offset=0;
    for await(const chunk of handle.createReadStream({autoClose:false})){
      hash.update(chunk);
      if(offset<prefix.length)offset+=chunk.copy(prefix,offset);
    }
    return {hash:hash.digest('hex'),prefix:prefix.subarray(0,offset)};
  }finally{await handle.close();}
}
function decode(bytes,partial=false){
  const mark=bytes.subarray(0,3).toString('hex');
  const declared=mark.startsWith('fffe')?'utf-16le':mark.startsWith('feff')?'utf-16be':mark==='efbbbf'?'utf-8':null;
  for(const charset of declared?[declared]:['utf-8','gb18030']){
    try{return new TextDecoder(charset,{fatal:true}).decode(bytes,{stream:partial});}
    catch(e){if(e.code!=='ERR_ENCODING_INVALID_ENCODED_DATA')throw e;}
  }
  throw Error('编码异常，请检查文件完整性并尝试另存为 UTF-8');
}
async function tableFields(f,bytes){
  if(ext(f.absolute)==='.xlsx'){
    assert(f.size<=32*1024*1024,'较大的工作簿请先分批核对');
    const rows=await readRows(f.absolute);
    assert(rows.length,'缺少明细');
    return Object.keys(rows[0]);
  }
  const text=decode(bytes,bytes.length<f.size);
  assert(!text.includes('\0'),'表格编码待确认');
  // A 64 KiB prefix may end midway through a record. Do not count that tail as a row.
  const end=bytes.length<f.size?Math.max(text.lastIndexOf('\n'),text.lastIndexOf('\r'))+1:text.length;
  assert(end>0,'缺少明细或首行过长');
  const [header,...rows]=parseCsv(text.slice(0,end),ext(f.file)==='.tsv'?'\t':',').data;
  const fields=header?.map(str);
  assert(fields?.length&&fields.every(Boolean)&&new Set(fields).size===fields.length,'需要有效的第一行表头');
  const details=rows.filter(row=>row.some(v=>str(v)!==''));
  assert(details.length,'前 64 KiB 未找到完整的非空明细');
  assert(details.every(row=>row.length===fields.length),'抽查明细列数与表头不符，请核对分隔符和空列');
  return fields;
}
function versionKey(f){
  let stem=key(path.parse(f.file).name);
  for(let n=0;n<4;n++){
    const next=stem.replace(/[\s_.-]*(?:\(\d+\)|\(?副本\)?|拷贝\d*|(?:v|版本)\s*\d+(?:\.\d+)*|\(?最终版\)?|修订版|修改版|最新版|定稿|copy\s*\d*)$/iu,'');
    if(next===stem)break;
    stem=next;
  }
  return stem.length>1?stem+ext(f.file):null;
}
function purpose(title,text,kind){
  const labels=[
    [/发票号码|价税合计|增值税发票|电子发票|发票/,'发票','提取发票号码、日期和金额，核对票据'],
    [/合同编号|采购合同|协议书|租赁合同|合同/,'合同','提取对方单位与到期日，核对续签时间'],
    [/会议记录|会议纪要|行动项|待办|跟进事项/,'会议记录','提取负责人、期限及待办原文'],
    [/营业执照|资质证书|许可证/,'资质材料','核对归属及资质有效期'],
    [/考勤|出勤天数/,'考勤','核对考勤期间、人员和出勤明细'],
    [/简历|入职登记|身份证|学历证/,'人员材料','核对归属、缺件及分享范围'],
    [/销售额|订单号|销售明细/,'订单明细','检查订单号、金额与重复行']
  ];
  const hit=labels.find(([rx])=>rx.test(text))??labels.find(([rx])=>rx.test(title));
  if(hit)return {type:hit[1],action:hit[2],reason:hit[0].test(text)?'内容出现业务关键词':'文件名提示，请核对内容'};
  if(kind==='文本')return {type:'文本材料',action:'提取字段或待办后核对',reason:'未识别到明确业务类型'};
  if(kind==='表格')return {type:'数据表',action:'检查表头与单位，选择处理方式',reason:'未匹配现有规则'};
  return {type:kind,action:'先确认文件用途',reason:'仅识别到文件格式'};
}
function documentHints(files){
  const items=files.filter(f=>/\.(pdf|docx)$/i.test(f.file)&&f.size&&f.size<=32*1024*1024);
  const text=new Map();
  for(let i=0;i<items.length;i+=24){
    const batch=items.slice(i,i+24);
    const r=spawnSync(pythonBin(),['-I','-B','-X','utf8',fileURLToPath(new URL('./inbox_text.py',import.meta.url))],
      {input:JSON.stringify(batch.map(f=>f.absolute)),encoding:'utf8',timeout:18000,maxBuffer:2*1024*1024});
    if(r.status!==0)continue;
    try{JSON.parse(r.stdout).forEach((v,j)=>text.set(batch[j].file,v));}catch{}
  }
  return text;
}
function applyMatch(item){
  if(item.workflows.length+item.templates.length===0)return;
  const names=item.templates.map(id=>byId.get(id));
  item.action=item.workflows.length?'预览历史流程，核对输入及业务口径':'核对模板「'+names.slice(0,3).join('、')+'」';
  item.reason=[item.workflows.length?'历史字段或相对路径相符':'',names.length?'模板表头匹配':''].filter(Boolean).join('，');
  item.status=item.workflows.length+names.length>1?'待复核':'待确认';
}
async function describe(f,history,hints){
  const item={file:f.file,type:'未分类',action:'人工核对',reason:'格式不支持',templates:[],workflows:[],status:'待复核'};
  if(!f.size)return {...item,reason:'空文件'};
  let prefix;
  try{
    ({hash:f.hash,prefix}=await signature(f.absolute));
    const suffix=ext(f.file);
    const title=path.basename(f.file);
    item.workflows=history.filter(p=>p.byPath&&p.matches([],f.file)).map(p=>p.file);
    if(sheet.test(f.file)){
      item.type='数据表';
      const fields=await tableFields(f,prefix);
      item.templates=matchTemplates(fields);
      item.workflows=history.filter(p=>p.matches(fields,f.file)).map(p=>p.file);
      Object.assign(item,purpose(title,fields.join(' '),'表格'));
      applyMatch(item);
    }else if(['.pdf','.docx','.txt','.md'].includes(suffix)){
      const body=/^\.(txt|md)$/.test(suffix)?decode(prefix,prefix.length<f.size):hints.get(f.file)??'';
      Object.assign(item,purpose(title,body,'文本'));
      if(!body.trim()){
        item.type=suffix==='.pdf'?'PDF':'Word 文档';
        item.reason='未读取到文本，可能需要 OCR、补充环境或核实文件';
        item.action='先提取并复核原文';
      }else if(!item.reason.includes('未识别'))item.status='待确认';
    }else if(/^\.(jpg|jpeg|png|tiff?|bmp|webp|heic)$/.test(suffix)){
      item.type='图片';item.action='本地 OCR 提取后人工确认';item.reason='未读取图片正文';
    }else if(/^\.(xls|et|wps|xlsm)$/.test(suffix)){
      item.type='其他办公格式';item.action='用原应用将副本另存为 XLSX 或 DOCX 后检查';item.reason='需要转换格式';
    }
    if(!sheet.test(f.file)&&item.workflows.length){
      item.action='预览历史方案。'+item.action;
      item.reason='方案中的收件路径相符。'+item.reason;
      if(item.workflows.length>1)item.status='待复核';
    }
  }catch(e){item.reason=e.message||'读取失败';}
  return item;
}

export async function inbox(args){
  const {values:o,positionals}=parseArgs({args,allowPositionals:true,options:{history:{type:'string'},'dry-run':{type:'boolean'}}});
  assert(positionals.length===2,'用法 inbox 收件目录 新目录 [--history 历史规则目录] [--dry-run]');
  const [src,dest]=positionals;
  assert((await fs.lstat(src)).isDirectory(),'请指定实际收件目录，不接受链接');
  const root=await fs.realpath(src),output=path.resolve(dest);
  await newPath(root,output);
  const {plans,ignored:skippedRules}=o.history?await readHistory(o.history):{plans:[],ignored:[]};
  const ignored=[],sources=await walk(root,ignored);
  const hints=documentHints(sources),files=[],hashes=new Map(),related=new Map();
  for(const f of sources){
    const item=await describe(f,plans,hints);
    files.push(item);
    if(f.hash)pile(hashes,f.hash,item);
    const stem=versionKey(f);
    if(stem)pile(related,stem,{hash:f.hash,item});
  }
  let duplicates=0,versions=0;
  for(const same of hashes.values()){
    if(same.length<2)continue;
    duplicates+=same.length-1;
    for(const item of same){
      item.sameAs=same[0].file;item.reason='内容相同，共 '+same.length+' 份，首份为 '+same[0].file+'。'+item.reason;
      item.action='核对来源后只处理一份';item.status='待复核';
    }
  }
  for(const list of related.values()){
    if(new Set(list.map(x=>x.hash).filter(Boolean)).size<2)continue;
    versions+=list.length;
    for(const {item} of list){
      item.versionOf=list[0].item.file;item.reason='同名或近似版本，内容有差异。'+item.reason;
      item.action='比较版本，确认采用哪份';item.status='待复核';
    }
  }
  const total=files.length,review=files.filter(f=>f.status==='待复核').length;
  const summary='共 '+total+' 个文件，待复核 '+review+' 个，另有 '+(total-review)+' 个建议等待确认。发现相同内容副本 '+duplicates+' 份，涉及近似版本 '+versions+' 个文件。';
  const result={output,total,review,duplicates,versions,ignored,skippedRules,files,dryRun:!!o['dry-run'],summary};
  if(result.dryRun)return result;
  const table=[['文件','类型','状态','建议处理','判断依据','候选模板','历史流程','同内容组','近版本组'],
    ...files.map(f=>[f.file,f.type,f.status,f.action,f.reason,f.templates.join('、'),f.workflows.join('、'),f.sameAs,f.versionOf])];
  const note=['# 收件箱处理计划','',summary,'','先在「收件计划.csv」中筛选待复核项。先确定版本和重复副本，再逐项批准建议。程序没有更改文件或执行任何推荐动作。',
    '','## 核对要点','','- 业务类型依据文件名、表头或部分正文推测。图片和扫描件请单独提取确认。',
    '- 历史规则仅匹配字段或相对路径。执行前需核对工作表、单位、期间及来源。',
    '- 已跳过 '+ignored.length+' 个隐藏、临时或链接条目。未采用 '+skippedRules.length+' 个异常或过大的规则文件。详见收件计划 JSON。',
    '- 计划含文件名和路径，需按内部材料保管。'];
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    const save=(n,v)=>fs.writeFile(path.join(tmp,n),v,{flag:'wx',mode:0o600});
    await save('收件计划.csv',writeCsv(table));
    await save('收件计划.json',JSON.stringify({...result,output:'.'},null,2)+'\n');
    await save('处理说明.md',note.join('\n')+'\n');
    await fs.mkdir(output,{mode:0o700});
    for(const file of await fs.readdir(tmp))await fs.rename(path.join(tmp,file),path.join(output,file));
  }finally{await fs.rm(tmp,{recursive:true,force:true});}
  return result;
}
