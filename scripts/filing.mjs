import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {str,dateISO} from './core.mjs';
import {safeName,writeCsv} from './io.mjs';
import {readRows} from './platform.mjs';

const key = s => str(s).normalize('NFKC').toLowerCase();
const split = s => str(s).split(/[,，、;；|]/).map(str).filter(Boolean);
const value = (o,k) => o && Object.hasOwn(o,k) ? str(o[k]) : '';
const heldStates=new Set(['待复核','待确认','待核对','已排除','已筛除','重复副本','汇总行','重复表头','参考行']);
const groups = {
  文档:'doc docx odt wps pdf txt md rtf pages',
  表格:'csv tsv xls xlsx et ods numbers',
  演示:'ppt pptx odp dps key',
  图片:'jpeg jpg png heic tiff tif webp bmp gif',
  压缩包:'zip 7z rar gz tar bz2',
  音频:'mp3 wav aac flac m4a',
  视频:'mp4 mov avi mkv webm'
};
const kinds = new Map(Object.entries(groups).flatMap(([g,exts])=>exts.split(' ').map(e=>[e,g])));
const options = Object.fromEntries(['roster','required','name','sheet','alias','template','fields','expiry','as-of'].map(k=>[k,{type:'string'}]));
options['dry-run']={type:'boolean'};

// Resolve every existing ancestor before creating directories, including symlinked parents.
async function location(src,out) {
  assert((await fs.lstat(src)).isDirectory(),'输入必须是实际目录，不能是符号链接');
  const root=await fs.realpath(src), output=path.resolve(out);
  let cur=output;
  while(!await fs.lstat(cur).catch(e=>{if(e.code!=='ENOENT') throw e;})) cur=path.dirname(cur);
  assert(cur!==output,'输出路径已存在，请选新目录');
  const projected=path.resolve(await fs.realpath(cur),path.relative(cur,output));
  const rel=path.relative(key(root),key(projected));
  assert(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'输出目录请放在输入目录之外');
  return {root,output};
}
async function collect(root,controls) {
  const files=[],ignored=[];
  async function walk(dir) {
    for(const name of (await fs.readdir(dir)).sort()) {
      const file=path.join(dir,name), source=path.relative(root,file).split(path.sep).join('/');
      const st=await fs.lstat(file);
      if(name.startsWith('.')||name.startsWith('~$')||controls.has(file)||(!st.isFile()&&!st.isDirectory())) {
        ignored.push(source);
      } else if(st.isDirectory()) await walk(file);
      else files.push({source,file,size:st.size});
    }
  }
  await walk(root);
  return {files,ignored};
}
async function digest(file) {
  const hasher=createHash('sha256');
  const input=await fs.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try {
    assert((await input.stat()).isFile(),'输入文件已变更，请重新预览');
    for await(const chunk of input.createReadStream({autoClose:false})) hasher.update(chunk);
    return hasher.digest('hex');
  } finally {await input.close();}
}
function entry(name,aliases,row) {
  assert(name&&!/[\r\n]/.test(name),'名册姓名或材料名不能为空或跨行');
  return {name,keys:[name,...aliases].map(key),row};
}
function keywords(list) {
  return str(list).split(/[,，、;；]/).filter(str).map(spec=>{
    const [main,...aliases]=spec.split('=');
    return entry(str(main),split(aliases.join('|')));
  });
}
function validate(entries,where) {
  const names=new Set();
  for(const {name} of entries) {
    const label=key(safeName(name));
    assert(!names.has(label),where+'存在同名或归档名称冲突「'+name+'」，请改用唯一标识');
    names.add(label);
  }
}
// Do not match employee number A1 inside A12, or CV inside a longer word.
function contains(text,word) {
  for(let i=text.indexOf(word);i>=0;i=text.indexOf(word,i+1)) {
    const left=/[a-z0-9]/.test(text[i-1]??'')&&/^[a-z0-9]/.test(word);
    const right=/[a-z0-9]/.test(text[i+word.length]??'')&&/[a-z0-9]$/.test(word);
    if(!left&&!right) return true;
  }
  return false;
}
function identify(text,entries,extracted,label,issues) {
  if(!entries.length) return [];
  const hits=entries.filter(e=>e.keys.some(s=>contains(text,s)));
  if(extracted) {
    const exact=entries.filter(e=>e.keys.includes(key(extracted)));
    if(!exact.length) issues.add('提取的'+label+'不在清单中');
    for(const candidate of exact) if(!hits.includes(candidate)) hits.push(candidate);
  }
  if(hits.length!==1) issues.add(hits.length?label+'有多个候选':label+'未识别');
  return hits;
}
function templateParts(template,columns) {
  const parts=template.split('/');
  assert(!/[\\:*?"<>|\u0000-\u001f]/.test(template)&&parts.every(p=>p.trim()&&!/^\.+$/.test(p.trim())),
    '归档模板只能使用相对路径，以 / 分隔，不能包含 . 或 .. 路径段');
  for(const part of parts) {
    const rest=part.replace(/\{([^{}]+)\}/g,(_,name)=>{
      assert(columns.has(name),'未知模板字段「'+name+'」');
      return '';
    });
    assert(!/[{}]/.test(rest),'模板花括号未配对');
  }
  return parts;
}
function render(parts,context,issues) {
  return parts.map(p=>safeName(p.replace(/\{([^{}]+)\}/g,(_,name)=>{
    const s=value(context,name);
    if(!s) issues.add('模板字段为空「'+name+'」');
    return s;
  }))).join('/');
}
function group(map,k,v) {
  if(!map.has(k)) map.set(k,[]);
  map.get(k).push(v);
}
function audit(people,materials,slots) {
  const rows=[['归属',...materials.map(m=>m.name),'缺件','需复核','结论']],drafts=[];
  let missing=0,pending=0;
  for(const p of people) {
    const absent=[],check=[];
    const statuses=materials.map(m=>{
      const items=slots.get(p)?.get(m)??[];
      if(p.held){check.push(m.name);return '名册待复核';}
      if(!items.length){absent.push(m.name);return '未找到';}
      if(items.some(f=>f.issues.size)){check.push(m.name);return '待复核';}
      return '已收';
    });
    missing+=absent.length;
    pending+=check.length;
    rows.push([p.name,...statuses,absent.join('、'),check.join('、'),check.length?'待复核':absent.length?'缺件':'齐全']);
    if(absent.length) drafts.push(p.name+'，您好！目前还未核对到您的'+absent.join('、')+'。如已提交，烦请告知文件名，方便我们查找。如尚未提交，请按原通知要求补交，谢谢！');
  }
  return {rows,missing,pending,drafts};
}

export async function organize(args) {
  const {values:o,positionals}=parseArgs({args,options,allowPositionals:true});
  assert(positionals.length===2,'organize 需要输入目录和新的输出目录');
  for(const [k,v] of Object.entries(o)) assert(str(v),'--'+k+' 不能为空');
  assert(o.roster||!(o.alias||o.name||o.sheet),'--name、--alias、--sheet 需要 --roster');
  const asOf=dateISO(o['as-of']),expiry=o.expiry||'到期日';
  assert(!o['as-of']||o.fields&&asOf===o['as-of'],'检查到期日需提供 --fields 和有效的 --as-of YYYY-MM-DD');
  assert(!o.expiry||asOf,'指定 --expiry 时需同时指定 --as-of');
  const {root,output}=await location(...positionals);
  const name=o.name||'姓名',alias=o.alias||'别名';
  const roster=o.roster?await readRows(o.roster,o.sheet):[];
  assert(!o.roster||roster.length&&Object.hasOwn(roster[0],name),'名册为空或缺少「'+name+'」列');
  assert(!o.alias||Object.hasOwn(roster[0],alias),'名册缺少别名列「'+alias+'」');
  const people=roster.map(row=>({
    ...entry(value(row,name),split(value(row,alias)),row),
    held:heldStates.has(value(row,'处理状态'))
  }));
  const materials=keywords(o.required);
  assert(!o.required||materials.length,'请列出需要核查的材料');
  validate(people,'名册');
  validate(materials,'材料清单');
  const checklist=people.length>0&&materials.length>0;
  const standard=checklist?'{归属}/{归属}-{材料}':people.length?'{归属}/{原名}':materials.length?'{材料}/{原名}':'{类型}/{原名}';
  const parts=templateParts(o.template||standard,new Set(['原名','类型','序号','上级目录',
    ...Object.keys(roster[0]??{}),...(people.length?['归属']:[]),...(materials.length?['材料']:[])]));
  const controls=new Set(await Promise.all([o.roster,o.fields].filter(Boolean).map(f=>fs.realpath(f))));
  const {files,ignored}=await collect(root,controls);
  const extracted=new Map(),sources=new Set(files.map(f=>f.source.normalize('NFC')));
  if(o.fields) {
    assert(people.length||materials.length||asOf,'使用 --fields 时请同时提供名册、材料清单或 --as-of');
    for(const row of await readRows(o.fields)){
      let source=value(row,'来源文件').normalize('NFC');
      if(!sources.has(source)&&/^'[=@+\-]/.test(source)) source=source.slice(1);
      assert(sources.has(source)&&!extracted.has(source),'提取表来源重复或不在输入目录「'+source+'」');
      extracted.set(source,row);
    }
  }
  const byHash=new Map(),slots=new Map(people.map(p=>[p,new Map()]));
  for(const [i,f] of files.entries()) {
    const issues=f.issues=new Set(), info=path.posix.parse(f.source);
    const text=key([info.dir,info.name].join('/'));
    const side=extracted.get(f.source.normalize('NFC'));
    if(side&&Object.hasOwn(side,'处理状态')&&value(side,'处理状态')!=='已提取') issues.add('提取结果待复核');
    if(asOf){
      const expiryText=value(side,expiry);
      f.expiry=dateISO(expiryText);
      if(!f.expiry) issues.add(/^\d+(?:\.\d+)?$/.test(expiryText)?
        '到期日格式不明，请核对原单元格的年月日格式，或填写 YYYY-MM-DD':'到期日缺失或格式不明');
      else if(f.expiry<asOf) issues.add('已过期（'+f.expiry+'）');
    }
    f.people=identify(text,people,value(side,name),'归属',issues);
    if(f.people.some(p=>p.held)) issues.add('名册来源待复核或已排除');
    f.materials=identify(text,materials,value(side,'材料'),'材料',issues);
    for(const p of f.people) for(const m of f.materials) group(slots.get(p),m,f);
    const person=f.people[0], material=f.materials[0];
    const type=kinds.get(key(info.ext.slice(1)));
    if(!type) issues.add('未支持的文件类型');
    if(!f.size) issues.add('空文件');
    f.hash=await digest(f.file);
    if(f.size) group(byHash,f.hash,f);
    f.label=render(parts,{...person?.row,归属:person?.name,材料:material?.name,类型:type||'其他',原名:info.name,
      序号:String(i+1).padStart(4,'0'),上级目录:path.basename(info.dir||root)},issues);
    f.ext=type&&/^\.[a-z0-9]{1,12}$/i.test(info.ext)?info.ext:'.bin';
  }
  // Hold all versions together. Filename order is not evidence of which version is current.
  for(const list of byHash.values()) if(list.length>1) for(const f of list) f.issues.add('内容重复');
  for(const map of slots.values()) for(const list of map.values()) {
    if(list.length>1) for(const f of list) f.issues.add('同一归属和材料有多份候选');
  }
  const used=new Set(),manifest=[['来源文件','处理状态','归属候选','材料候选','复核说明','目标文件','字节数','SHA256']];
  if(asOf) manifest[0].push('到期日','核查日');
  let review=0;
  for(const [i,f] of files.entries()) {
    if(f.issues.size) review++;
    const stem=f.issues.size?'待复核/'+String(i+1).padStart(4,'0')+'-'+safeName(path.parse(f.source).name):'归档/'+f.label;
    let target=stem+f.ext,n=2;
    while(used.has(key(target))) target=stem+'-'+(n++)+f.ext;
    used.add(key(target));
    f.target=target;
    manifest.push([f.source,f.issues.size?'待复核':'已归档',f.people.map(p=>p.name).join('、'),f.materials.map(m=>m.name).join('、'),
      [...f.issues].join('、'),target,f.size,f.hash]);
    if(asOf) manifest.at(-1).push(f.expiry,asOf);
  }
  const {rows,missing,pending,drafts}=checklist?audit(people,materials,slots):{missing:0,pending:0};
  const result={output,total:files.length,archived:files.length-review,review,missing,pending,ignored:ignored.length,dryRun:!!o['dry-run']};
  if(result.dryRun) return {...result,预览:manifest.slice(1).map(([源,状态,,,原因,目标])=>({源,状态:状态==='已归档'?'拟归档':状态,原因,目标})),忽略条目:ignored};
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try {
    const write=(n,v)=>fs.writeFile(path.join(stage,n),v,{flag:'wx',mode:0o600});
    for(const folder of ['归档','待复核']) await fs.mkdir(path.join(stage,folder));
    for(const f of files) {
      const dest=path.join(stage,f.target);
      await fs.mkdir(path.dirname(dest),{recursive:true});
      assert((await fs.lstat(f.file)).isFile()&&await fs.realpath(f.file)===f.file,'源路径变化，请重新预览');
      await fs.copyFile(f.file,dest,fs.constants.COPYFILE_EXCL);
      assert(await digest(dest)===f.hash,'文件内容变化，请重新预览');
    }
    await write('归档清单.csv',writeCsv(manifest));
    if(checklist){
      await write('材料审核.csv',writeCsv(rows));
      await write('催交草稿.txt',['仅供审核，未发送。请先核对待复核文件及未识别的材料，避免重复催交。',...(drafts.length?drafts:['暂无缺件。'])].join('\n\n')+'\n');
    }
    await write('归档报告.json',JSON.stringify({...result,output:'.',忽略条目:ignored,缺件人数:drafts?.length??0},null,2)+'\n');
    await fs.mkdir(output,{mode:0o700});
    for(const n of await fs.readdir(stage)) await fs.rename(path.join(stage,n),path.join(output,n));
  } finally {await fs.rm(stage,{recursive:true,force:true});}
  return result;
}
