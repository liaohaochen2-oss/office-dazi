#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';
import {commands,usage,office} from './office.mjs';
import {config,layout} from './core.mjs';
import {execute} from './replay.mjs';
import {unitReview} from './verification.mjs';
import {lessonCommand,resultFile} from './lesson.mjs';
import {inputs,detail,tables,narrative,writeCsv,safeName} from './io.mjs';
import {batchFiles,drift,coverage} from './batch.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const scripts=path.join(root,'scripts');
const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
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
    for(const name of ['io.mjs','excel.mjs','core.mjs','row-status.mjs','sales.mjs','workbook.mjs','workbook-dates.mjs','xlsx-calendar.mjs'])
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
const loadEngine=async()=>import(pathToFileURL(path.join(await enginePath(),'excel.mjs')).href);
const multiUsage={
  infer:'infer 原表... --target 成品 --out 新目录 [--target-sheet 工作表] [--macro 文件.bas或.xlsm] [--choice 编号] [--dry-run] [--csv]',
  'apply-multi':'apply-multi 流程.json 新目录 原表... [--dry-run] [--csv]'
};
async function multiCommand(cmd,args){
  const learn=cmd==='infer',val={type:'string'},flag={type:'boolean'};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,tokens:true,options:{
      'dry-run':flag,csv:flag,...(learn?{target:val,out:val,'target-sheet':val,choice:val,macro:val}:{})
    }});
  }catch{throw Error('请核对参数。用法 '+multiUsage[cmd]);}
  const {values:o,positionals:p,tokens}=parsed,seen=new Set();
  for(const {kind,name} of tokens)if(kind==='option'){
    assert(!seen.has(name),'--'+name+' 重复，请只填写一次。');
    seen.add(name);
    if(typeof o[name]==='string')assert(o[name].trim(),'--'+name+' 不能为空。');
  }
  assert(p.every(v=>v.trim())&&(learn?o.target&&(o.out||o['dry-run']):p.length>=3),'用法 '+multiUsage[cmd]);
  const raw=learn?p:p.slice(2),out=learn?o.out:p[1];
  assert(raw.length>=1&&raw.length<=6&&raw.every(f=>/\.(csv|tsv|xlsx|xlsm)$/i.test(f)),
    '请提供合计 1 至 6 张原表，支持 CSV、TSV、XLSX 和 XLSM。');
  if(learn){
    assert(/\.(csv|tsv|xlsx|xlsm)$/i.test(o.target),'请用 CSV、TSV、XLSX 或 XLSM 文件作为成品。');
    assert(!o.macro||/\.(bas|xlsm)$/i.test(o.macro),'--macro 仅接受 .bas 或 .xlsm 文件，只静态读取，不运行宏。');
    assert(!o.choice||/^[a-f0-9]{16}(,[a-f0-9]{16})*$/.test(o.choice),'--choice 请使用上次预演返回的选项编号。');
    assert(!o['target-sheet']||/\.xls[xm]$/i.test(o.target),'仅 Excel 成品可指定 --target-sheet 工作表。');
  }else assert(/\.json$/i.test(p[0]),'请指定多表学习生成的流程.json。');
  const options={inputs:raw.map(f=>path.resolve(f)),out:out&&path.resolve(out),dryRun:!!o['dry-run'],csv:!!o.csv};
  const {multiLearn,multiRun}=await import('./multi.mjs');
  const result=learn?await multiLearn({...options,target:path.resolve(o.target),targetSheet:o['target-sheet'],choice:o.choice,
    macro:o.macro&&path.resolve(o.macro)}):
    await multiRun({...options,plan:path.resolve(p[0])});
  if(result.需确认||result.通过===false)process.exitCode=2;
  console.log(JSON.stringify(result));
}
async function main() {
  let cmd=flags.shift();
  if(!cmd||['-h','--help','help'].includes(cmd)){
    console.log(['办公搭子 v'+version,...usage,
      ...Object.values(multiUsage),
      '多级关联可用 2 至 6 张原表，透视或参考宏也可用 1 张。普通单表整理请用 learn。',
      'infer --dry-run 可省略 --out，遇到多个可行方案时按提示用 --choice 确认。',
      '优先静态读取 XLSM 成品中的宏，成品不带宏格式时默认读取唯一一份 XLSM 原表。可用 --macro 另选 BAS 或 XLSM。',
      '不会运行宏，复用只需流程.json 和新原表。',
      'inspect --for infer 成品   列出可选的非空工作表',
      'learn 原表 处理后表 新目录 [--key 原列=目标列] [--filter 原列] [--sort 结果列:desc] [--group 原列] [--csv] [--dry-run]',
      'verify 流程.json 另一批原表 另一批处理后表 [--issues 新定位清单.csv]  仅不通过时写入位置清单',
      'learn 和 verify 可指定 --source-sheet 原工作表 --target-sheet 结果工作表 --header 原表头行 --target-header 结果表头行',
      'inspect --for clean|combine|lookup|diff|reconcile|check|mask|learn|verify 表格 [--header 行号] [--sheet 表名]   读取对应工具实际使用的表头',
      'inspect --for clean|combine|lookup|diff|reconcile|check|mask|learn|verify 表格 --preview-rows [--sheet 表名]   在本机查看前 10 条非空记录的片段',
      'inspect --for report|catalog 表格 [--sheet 表名]   核对业务字段和单位，不显示业务明细',
      'inspect [--config 流程.json] 左表... [--right 右表...]',
      'run 流程.json 新目录 左表... [--right 右表...] [--template 模板.xlsx] [--csv] [--dry-run]',
      'batch 流程.json或上期结果目录 新目录 收件目录 [--template 模板.xlsx] [--csv] [--dry-run]',
      'merge 结果.xlsx 销售表...'].join('\n'));
    return;
  }
  if(cmd==='--version') return console.log(version);
  if(Object.hasOwn(multiUsage,cmd))return multiCommand(cmd,flags);
  if(commands.includes(cmd)){
    const result=await office(cmd,flags);
    if(cmd==='desk')return;
    if(cmd==='schedule'&&['失败','已中断'].includes(result.state))process.exitCode=1;
    if(cmd==='schedule'&&['已暂停','需核对'].includes(result.state))process.exitCode=2;
    if(cmd==='repeat'&&result.state==='失败')process.exitCode=1;
    if(cmd==='repeat'&&result.state==='已暂停')process.exitCode=2;
    if(['workflow'].includes(cmd)&&result.paused)process.exitCode=2;
    return console.log(JSON.stringify(result));
  }
  if(['learn','verify'].includes(cmd)) return lessonCommand(cmd,flags,{take,loadEngine,readRules,version,root});
  if(['merge','sales-inspect'].includes(cmd)) {
    const base=await enginePath();
    const child=spawnSync(process.execPath,[path.join(base,'sales.mjs'),cmd==='sales-inspect'?'inspect':cmd,...flags],
      {stdio:'inherit',env:{...process.env,DAZI_FIELDS:process.env.DAZI_FIELDS||path.join(scripts,'fields.json')}});
    process.exitCode=child.status??1;
    return;
  }
  assert(['run','batch','inspect'].includes(cmd),'未知命令，请用 --help');
  if(cmd==='inspect'&&flags.includes('--for')){
    const inlineSheet=flags.findIndex(f=>f.startsWith('--sheet='));
    if(inlineSheet>=0)flags.splice(inlineSheet,1,'--sheet',flags[inlineSheet].slice('--sheet='.length));
    const tool=take('--for',true),raw=take('--header',true),show=take('--preview-rows'),selected=take('--sheet',true);
    const {withHeader,headerRow,sampleHeadings}=await import('./header.mjs');
    const header=headerRow(raw);
    assert(selected===undefined||selected.trim(),'请填写非空工作表名');
    assert(!show||raw===undefined,'查看前几行时请勿填写 --header，可从预览中选择表头行');
    if(['report','catalog'].includes(tool)){
      assert(!show&&raw===undefined&&flags.length===1&&!flags[0].startsWith('--'),'此工具只支持查看首行表头和单位，不支持指定表头或查看原值');
      const {businessHeadings}=await import('./platform.mjs');
      return console.log(JSON.stringify(await businessHeadings(flags[0],selected)));
    }
    assert(['clean','combine','lookup','diff','reconcile','check','mask','learn','verify','infer'].includes(tool)&&flags.length===1&&!flags[0].startsWith('--'),
      '用法 inspect --for clean、combine、lookup、diff、reconcile、check、mask、learn、verify 或 infer，再指定一份表格。使用 --header 行号时只填写一次');
    if(tool==='check'||tool==='mask'){
      const {auditColumns}=await import('./audit.mjs');
      return console.log(JSON.stringify(await auditColumns(tool,flags[0],{header,showRows:!!show,sheet:selected})));
    }
    if(tool==='infer'){
      assert(!show&&raw===undefined&&!selected,'多表学习仅列出可选表名，请使用 inspect --for infer 成品。');
      const {multiSheets}=await import('./multi-io.mjs');
      return console.log(JSON.stringify(await multiSheets(flags[0])));
    }
    const {readBusinessWorkbook,readCleaningWorkbook,readTableWorkbook,zeroPadded}=await import('./workbook.mjs');
    const {loadArtifact}=await import('./platform.mjs');
    const {str}=await import('./core.mjs');
    const {columnsOf}=await import('./combine.mjs');
    const verify=tool==='verify'||tool==='learn';
    const target=verify?(await import('./learn.mjs'))[tool==='learn'?'sourceTable':'targetTable']:null;
    const {lookupUnits}=await import('./row-status.mjs');
    const reader=verify?readBusinessWorkbook:tool==='clean'?readCleaningWorkbook:readTableWorkbook;
    const tabs=await inputs(flags,{}, {read:async bytes=>reader(bytes,(await loadArtifact()).SpreadsheetFile)});
    const relevant=selected===undefined?tabs:tabs.filter(tab=>tab.name===selected);
    assert(relevant.length,'未找到所选的非空工作表，请核对工作表名');
    // A header on one sheet could be a private detail record on another.
    if(relevant.length>1&&(verify||show||raw!==undefined))
      return console.log(JSON.stringify(relevant.map(t=>({name:t.name,chooseSheet:true}))));
    if(show){
      const tab=relevant[0];
      const sample=tab.dateIssue?{name:tab.name,error:tab.dateIssue}:sampleHeadings(tab,zeroPadded);
      if(tab.nativeDates&&!tab.dateIssue)sample.nativeDates=tab.nativeDates;
      if(tab.percentages&&!tab.dateIssue)sample.percentages=tab.percentages;
      if(tabs.length>1)sample.tabs=tabs.map(t=>t.name);
      return console.log(JSON.stringify([sample]));
    }
    const isFormula=tool==='clean'?(await import('./clean.mjs')).isCleanFormula:
      tool==='lookup'?(await import('./lookup.mjs')).isLookupFormula:null;
    const headings=relevant.map(original=>{
      // Use the same physical rows as the selected operation. A malformed
      // worksheet must not prevent selecting a different sheet in the file.
      try{
        assert(!original.dateIssue,original.dateIssue);
        if(verify){
          const t=target([original],header);
          return {name:original.name,row:t.header,columns:t.names,...(original.nativeDates?{nativeDates:original.nativeDates}:{})};
        }
        const tab=withHeader(original,header);
        const meta=tool==='combine'?columnsOf(tab,header!==undefined):null;
        const index=meta?meta.start-1:['clean','lookup'].includes(tool)?tab.data.findIndex(row=>row.some(str)):0;
        const row=tab.lines?.[index]??tab.start+index;
        const columns=meta?.fields??Array.from(tab.data[index],str);
        const keys=['clean','lookup'].includes(tool)?columns.map(k=>k.normalize('NFKC').toLowerCase()):columns;
        if(!columns.length||!columns.every(Boolean)||new Set(keys).size!==columns.length||tab.fx?.[index]?.some(Boolean)||
            isFormula&&columns.some(isFormula))
          throw Error('第 '+row+' 行表头有空白、重复或公式。请选择有完整列名的一行，或在副本中整理表头。');
        lookupUnits(tab,columns,index);
        const rates=tab.rateColumns?.(index)??new Map();
        if(tab.cleanStyle){
          for(let i=index+1;i<tab.data.length;i++)for(const [j,value] of tab.data[i].entries()){
            if(typeof value==='number'&&!rates.has(j)&&tab.cleanStyle(tab.start+i,tab.offset+j+1)?.kind==='percentage')
              rates.set(j,1);
          }
        }
        const rateColumns=rates.size?columns.filter((_,j)=>rates.has(j)):[];
        const selectable=columns.filter((_,j)=>!tab.unitMarkers.has(j));
        return {name:tab.name,row,columns:selectable,...(tab.nativeDates?{nativeDates:tab.nativeDates}:{}),
          ...(rateColumns.length?{rateColumns}:{})};
      }catch(e){return {name:original.name,error:e.message,columns:[]};}
    });
    return console.log(JSON.stringify(headings));
  }
  const csv=take('--csv'),dry=take('--dry-run'),template=take('--template',true);
  let cfg=cmd==='inspect'?take('--config',true):flags.shift();
  assert(cmd==='inspect'||cfg,'请指定流程');
  let previous;
  if(cmd==='batch'&&(await fs.stat(cfg)).isDirectory()){
    previous=await readRules(path.join(cfg,'核验.json'));
    assert(Array.isArray(previous.来源),'上次核验记录缺少来源');
    cfg=path.join(cfg,'流程.json');
  }
  const out=cmd==='inspect'?null:flags.shift();
  if(out!=null) assert(!out.startsWith('--'),'缺少输出目录');
  const c=cfg?await readRules(cfg):{version:1};
  const map=config(c);
  if(cmd==='batch') {
    assert(flags.length===1,'batch 需要一个收件目录');
    const dir=flags.shift();
    const relative=path.relative(path.resolve(dir),path.resolve(out));
    assert(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative),'输出目录请放在收件目录之外');
    flags.push(...await batchFiles(dir,c));
  }
  const sep=flags.indexOf('--right');
  const files=sep<0?flags:flags.slice(0,sep),refs=sep<0?[]:flags.slice(sep+1);
  assert(files.length && (sep<0||refs.length),'请明确输入文件');
  assert(![...files,...refs].some(f=>f.startsWith('--')),'有未知参数');
  const needExcel=[...files,...refs].some(f=>/\.xlsx$/i.test(f))||(!csv&&!dry&&cmd!=='inspect');
  const engine=needExcel?await loadEngine():null;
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
  const m=execute(c,left,right);
  const result={version,...m.stats,...coverage(m,previous),对账:m.audit,分表数:m.splits.length,关联组数:m.matches.length,
    右表单独出现:m.matches.filter(x=>x.match==='仅右表').length,来源:m.sources};
  const units=unitReview(m);
  if(units)result.unitReview=units;
  const calendars=m.sources.flatMap(s=>s.nativeDates?[s.nativeDates]:[]);
  if(calendars.length)result.calendars=calendars;
  if(previous){
    const changes=drift(previous.来源,m.sources);
    result.结构变化=changes;
    result.上次主表行数=previous.accepted+previous.review+previous.skipped;
    if(!dry&&(changes.length||result.分组变化?.未再出现.length))
      throw Error('工作表结构变更或上期分组缺失，已暂停输出。请先用 --dry-run 查看结构变化和分组变化，核实后明确传入流程.json 运行。');
  }
  if(dry) return console.log(JSON.stringify(result,null,2));
  const parent=path.dirname(path.resolve(out));
  assert(!await exists(out),'输出路径已存在，请选新目录');
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try {
    const write=(n,v)=>fs.writeFile(path.join(stage,n),v,{flag:'wx'});
    if(m.transformed) await resultFile(stage,m,csv,engine);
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
    console.log(JSON.stringify({输出:path.resolve(out),...m.stats,对账:m.audit,分表:m.splits.length,关联组数:m.matches.length,calendars:result.calendars,unitReview:result.unitReview}));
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
