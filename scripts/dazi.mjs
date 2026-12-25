#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {config,layout,run} from './core.mjs';
import {inputs,detail,tables,narrative,writeCsv,safeName} from './io.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const scripts=path.join(root,'scripts');
const flags=process.argv.slice(2);
const win=process.platform==='win32';
const runtime=process.env.DAZI_NODE_HOME||path.join(os.homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','node');
const binary=path.join(runtime,win?'node.exe':'bin/node');
const exists=async f=>fs.access(f).then(()=>true,()=>false);
let tmp;
async function enginePath() {
  // Link the user's runtime temporarily. Never install packages or bundle the engine.
  const modules=path.join(runtime,'node_modules');
  if(await exists(path.join(modules,'@oai','artifact-tool'))) {
    tmp=await fs.mkdtemp(path.join(os.tmpdir(),'dazi-runtime-'));
    await fs.symlink(modules,path.join(tmp,'node_modules'),win?'junction':'dir');
    for(const name of ['io.mjs','excel.mjs','core.mjs','sales.mjs'])
      await fs.copyFile(path.join(scripts,name),path.join(tmp,name));
    return tmp;
  }
  try {createRequire(import.meta.url).resolve('@oai/artifact-tool');return scripts;}
  catch {throw Error('未找到 @oai/artifact-tool。请设置 DAZI_NODE_HOME，纯文本输入输出可用 --csv。');}
}
function take(name,value=false) {
  const i=flags.indexOf(name);
  if(i<0) return;
  assert(!value||flags[i+1]&&!flags[i+1].startsWith('--'),name+' 缺少值');
  return value?flags.splice(i,2)[1]:flags.splice(i,1)[0];
}
async function readRules(f) {
  return JSON.parse((await fs.readFile(f,'utf8')).replace(/^\uFEFF/,''));
}
const example=name=>path.join(root,'examples',name);
async function main() {
  let cmd=flags.shift();
  if(!cmd||['-h','--help','help'].includes(cmd)){
    console.log('办公搭子 v1.0.0\\ninspect [--config 流程.json] 左表... [--right 右表...]\\nrun 流程.json 新目录 左表... [--right 右表...] [--template 模板.xlsx] [--csv] [--dry-run]\\ndemo 新目录 [--csv]\\nmerge 结果.xlsx 销售表...'.replaceAll('\\n','\n'));
    return;
  }
  if(cmd==='--version') return console.log('1.0.0');
  if(['merge','sales-inspect'].includes(cmd)||cmd==='demo'&&/\.xlsx$/i.test(flags[0])) {
    const base=await enginePath();
    const child=spawnSync(process.execPath,[path.join(base,'sales.mjs'),cmd==='sales-inspect'?'inspect':cmd,...flags],
      {stdio:'inherit',env:{...process.env,DAZI_FIELDS:process.env.DAZI_FIELDS||path.join(scripts,'fields.json')}});
    process.exitCode=child.status??1;
    return;
  }
  assert(['run','inspect','demo'].includes(cmd),'未知命令，请用 --help');
  const csv=take('--csv'),dry=take('--dry-run'),template=take('--template',true);
  const cfg=cmd==='demo'?example('monthly.json'):cmd==='run'?flags.shift():take('--config',true);
  assert(cmd!=='run'||cfg,'请指定流程');
  const out=cmd==='inspect'?null:flags.shift();
  if(out!=null) assert(!out.startsWith('--'),'缺少输出目录');
  const c=cfg?await readRules(cfg):{version:1};
  const map=config(c);
  if(cmd==='demo'){
    assert(!flags.length,'演示只接受输出目录');
    flags.push(example('beijing.csv'),example('chengdu.csv'),'--right',example('payments.csv'));
  }
  const sep=flags.indexOf('--right');
  const files=sep<0?flags:flags.slice(0,sep),refs=sep<0?[]:flags.slice(sep+1);
  assert(files.length && (sep<0||refs.length),'请明确输入文件');
  assert(![...files,...refs].some(f=>f.startsWith('--')),'有未知参数');
  const needExcel=[...files,...refs].some(f=>/\.xlsx$/i.test(f))||(!csv&&!dry&&cmd!=='inspect');
  const engine=needExcel?await import(pathToFileURL(path.join(await enginePath(),'excel.mjs')).href):null;
  const left=await inputs(files,c,engine),right=await inputs(refs,{...c,sheets:[]},engine);
  if(cmd==='inspect'){
    const info=(arr,side)=>arr.map(s=>{
      const {header,columns}=layout(s,c,map,side);
      return {来源:s.source,表头行:header,字段:columns,行数:s.data.length};
    });
    console.log(JSON.stringify([...info(left,'left'),...info(right,c.join?'right':'left')],null,2));
    return;
  }
  assert(out,'需要一个尚不存在的输出目录');
  assert(!!template===!!c.template,'模板路径与流程 template 必须配套');
  assert(!template||(!csv&&/\.xlsx$/i.test(template)),'模板填报需要 XLSX 模式');
  const m=run(c,left,right);
  const result={version:'1.0.0',...m.stats,分表数:m.splits.length,关联组数:m.matches.length,
    右表单独出现:m.matches.filter(x=>x.match==='仅右表').length,来源:m.sources};
  if(dry) return console.log(JSON.stringify(result,null,2));
  const parent=path.dirname(path.resolve(out));
  assert(!await exists(out),'输出路径已存在，请选新目录');
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try {
    const write=(n,v)=>fs.writeFile(path.join(stage,n),v,{flag:'wx'});
    if(m.splits.length) await fs.mkdir(path.join(stage,'分表'));
    if(csv) {
      for(const [name,rows] of Object.entries(tables(m))) await write(name+'.csv',writeCsv(rows));
      for(const [i,g] of m.splits.entries()) await write('分表/'+String(i+1).padStart(3,'0')+'-'+safeName(g.key)+'.csv',writeCsv(detail(m,g.list)));
      for(const [k,list] of [['分组排名',m.groups],['周期分析',m.periods]]) if(list.length)
        await write(k+'.csv',writeCsv([['项目','行数',c.metric],...list.map(x=>[x.key,x.count,x.total])]));
    } else await engine.exportBook(stage,m,template);
    if(c.rename){
      await fs.mkdir(path.join(stage,'归档'));
      for(const [i,f] of files.entries()){
        const {name,ext}=path.parse(f);
        const label=c.rename.replaceAll('{name}',()=>name).replaceAll('{index}',String(i+1).padStart(3,'0'));
        await fs.copyFile(f,path.join(stage,'归档',safeName(label)+ext),fs.constants.COPYFILE_EXCL);
      }
    }
    await write('流程.json',JSON.stringify(c,null,2)+'\n');
    await write('核验.json',JSON.stringify(result,null,2)+'\n');
    await write('报告.md',narrative(m));
    await fs.mkdir(out);
    for(const n of await fs.readdir(stage)) await fs.rename(path.join(stage,n),path.join(out,n));
    console.log(JSON.stringify({输出:path.resolve(out),...m.stats,分表:m.splits.length,关联组数:m.matches.length}));
  } finally {await fs.rm(stage,{recursive:true,force:true});}
}
if(!process.env.DAZI_CHILD&&await exists(binary)&&process.execPath!==binary&&!flags.includes('--csv')){
  const child=spawnSync(binary,process.argv.slice(1),{stdio:'inherit',env:{...process.env,DAZI_CHILD:'1'}});
  process.exitCode=child.status??1;
} else {
  try{await main();}
  catch(err){console.error(process.env.DAZI_DEBUG?err.stack:'办公搭子：'+err.message);process.exitCode=1;}
  finally{if(tmp) await fs.rm(tmp,{recursive:true,force:true});}
}
