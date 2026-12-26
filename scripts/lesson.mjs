import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {learn,verify,targetTable} from './learn.mjs';
import {headerRow} from './header.mjs';
import {inputs,writeCsv} from './io.mjs';
import {execute} from './replay.mjs';

const names={copy:'保留',key:'分组',sum:'求和',count:'计数',mean:'平均值',date:'统一日期',month:'提取月份',
  number:'转数值',yuan:'按元读取',wan:'万元转元',fen:'分转元',upper:'转大写',lower:'转小写',
  add:'相加',sub:'相减',mul:'相乘',div:'相除'};
const escaped=x=>String(x).replace(/[\r\n]+/g,' ').replace(/[\\|<>[\]*_`]/g,'\\$&');
function calendarInfo(raw,finished){
  const source=raw[0]?.nativeDates,target=finished[0]?.nativeDates;
  return source||target?{日期识别:{...(source?{source}:{}),...(target?{target}:{})}}:{};
}
function describe(lesson) {
  const {c,report,rawRows,ignored,formulas}=lesson,p=c.learned;
  const lines=['# 办公搭子样例学习报告','',
    '原表有 '+rawRows+' 行明细，回放生成 '+report.结果行数+' 行。含表头逐格核对 '+report.核对单元格+' 个单元格，差异为 0。',
    '这只说明规则能重现这批样例。建议用另一批已处理数据独立验证后再正式复用。','',
    '## 学到的处理步骤','',
    p.mode==='group'?'- 按一个字段分组统计。':'- 按明细生成结果。'+(p.key?'用「'+escaped(p.key)+'」识别重复记录。':'没有强制唯一的明细键。'),
    '- 去除文本首尾空白，跳过空行、原表汇总行和重复表头。样例中原表和结果表分别跳过 '+ignored[0]+' 和 '+ignored[1]+' 行汇总或重复表头。'];
  for(const [kind,info] of Object.entries(report.日期识别||{})){
    lines.push('- '+(kind==='source'?'原表':'成品')+'按 Excel '+info.calendar+' 日期系统读取了 '+info.count+' 个日期单元格，其中 '+info.timed+' 个带时间。');
  }
  if(c.duplicates==='exact') lines.push('- 按所有原列去除重复副本，保留首次出现的记录。');
  if(p.filter?.kind==='range') {
    const {field,low,high,keepSide}=p.filter;
    const condition=keepSide==='high'?'不小于 '+high+' 的保留，不大于 '+low+' 的排除':'不大于 '+low+' 的保留，不小于 '+high+' 的排除';
    lines.push('- 按「'+escaped(field)+'」筛选。'+condition+'。中间区间没有样本，交给人工复核。');
  } else if(p.filter) lines.push('- 按「'+escaped(p.filter.field)+'」筛选，保留 '+escaped(p.filter.keep.join('、'))+'，排除 '+escaped(p.filter.drop.join('、'))+'。未见类别进入复核。');
  if(p.sort) lines.push('- 结果按「'+escaped(p.columns[p.sort.column].name)+'」'+(p.sort.direction==='desc'?'降序':'升序')+'排列。');
  else lines.push('- 保留来源顺序。样例无法证明是否需要额外排序。');
  lines.push('','## 输出列','','| 输出 | 操作 | 来源 |','|---|---|---|');
  for(const rule of p.columns) lines.push('| '+escaped(rule.name)+' | '+names[rule.op]+' | '+escaped(rule.fields.join('、')||'组内行数')+' |');
  if(formulas) lines.push('','按同一行的数值计算验证了 '+formulas+' 个参考公式。只输出结果值。');
  lines.push('','## 复用前检查','','请确认筛选范围、排序、列映射和计算口径。四则运算与平均值按两位小数四舍五入。新表缺列或多列会停止，异常明细保留在审计结果中。','',
    '将本目录的 流程.json 交给 run 或 batch。处理结果文件只含目标列，审计文件含原始字段，请注意分享范围。');
  return lines.join('\n')+'\n';
}

export async function resultFile(dir,model,csv,engine){
  if(csv) await fs.writeFile(path.join(dir,'处理结果.csv'),writeCsv(model.transformed),{flag:'wx'});
  else await engine.exportResult(dir,model.transformed);
}

// One parser for learn, verify and evolve. Never silently use the last
// occurrence of a header or sheet option when several were supplied.
export function parseLessonArgs(args,options){
  // Excel permits a leading hyphen in sheet names. Keep a separate value
  // from the desktop from being parsed as a short option.
  const argv=[];
  for(let i=0;i<args.length;i++){
    const flag=args[i];
    if(['--source-sheet','--target-sheet'].includes(flag)&&/^-(?!-)/.test(args[i+1]??''))
      argv.push(flag+'='+args[++i]);
    else argv.push(flag);
  }
  let parsed;
  try{
    parsed=parseArgs({args:argv,tokens:true,allowPositionals:true,options});
  }catch(e){
    const option=e.message.match(/--(?:target-header|target-sheet|source-sheet|header|issues)\b/)?.[0];
    throw Error(option?option+' 缺少有效值，请填写或移除此选项':'请检查学习或验证命令的参数，运行 --help 查看用法');
  }
  const {values,tokens}=parsed,seen=new Set();
  for(const {kind,name} of tokens){
    if(kind!=='option')continue;
    assert(!seen.has(name),'--'+name+' 重复，请只指定一次');
    seen.add(name);
    const v=values[name];
    if(typeof v!=='string')continue;
    assert(v.trim(),'--'+name+' 不能为空，请填写或移除此选项');
    if(name==='header'||name==='target-header'){
      try{values[name]=headerRow(v);}
      catch(e){throw Error('--'+name+' '+e.message);}
    }
  }
  return parsed;
}

export async function lessonCommand(cmd,args,{loadEngine,readRules,version,root}) {
  const check=cmd==='verify';
  const text={type:'string'},switchOption={type:'boolean'};
  const {positionals:flags,values}=parseLessonArgs(args,{
    csv:switchOption,'dry-run':switchOption,key:text,filter:text,sort:text,group:text,issues:text,
    'source-sheet':text,'target-sheet':text,header:text,'target-header':text
  });
  const csv=values.csv,dry=values['dry-run'],opts={};
  for(const [name,v] of Object.entries(values)){
    if(typeof v!=='boolean')opts[name.replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=v;
  }
  assert(flags.length===3&&!flags.some(x=>x.startsWith('--')),'请检查参数，运行 --help 查看学习命令');
  if(check) assert(!['key','filter','sort','group'].some(k=>opts[k]),'verify 只验证已有规则，不重新推断');
  if(opts.issues){
    assert(check,'--issues 仅用于 verify 验证已有规则');
    assert(!dry,'--issues 需要写入文件，不能与 --dry-run 同时使用');
    assert(path.extname(opts.issues).toLowerCase()==='.csv'&&!/[\\/]$/.test(opts.issues),
      '--issues 请指定一个新的 .csv 文件');
    opts.issues=path.resolve(opts.issues);
    const existing=await fs.lstat(opts.issues).catch(e=>{
      if(e.code!=='ENOENT')throw Error('--issues 无法检查清单位置，请核对目录和访问权限',{cause:e});
    });
    assert(!existing,'--issues 文件已存在，请使用新文件名，已有内容不会覆盖');
  }
  const current=check?await readRules(flags.shift()):null;
  const [source,target,out]=flags;
  const engine=[source,target].some(f=>/\.xlsx$/i.test(f))||(!check&&!csv&&!dry)?await loadEngine():null;
  const raw=await inputs([source],{sheets:opts.sourceSheet?[opts.sourceSheet]:current?.sheets},engine);
  const finished=await inputs([target],{sheets:opts.targetSheet?[opts.targetSheet]:[]},engine);
  if(check){
    assert(current.learned,'请提供学到的流程.json');
    if(opts.header) current.header=opts.header;
    const t=targetTable(finished,opts.targetHeader);
    const {model,report}=verify(current,raw,t);
    Object.assign(report,calendarInfo(raw,finished));
    if(!report.通过&&opts.issues){
      const {saveVerificationIssues}=await import('./verification.mjs');
      await saveVerificationIssues(opts.issues,current.learned,model,t,report);
    }
    console.log(JSON.stringify(report,null,2));
    if(!report.通过) process.exitCode=2;
    return;
  }
  const lesson=learn(raw,finished,opts);
  const {c,report}=lesson;
  Object.assign(report,calendarInfo(raw,finished));
  if(dry) return console.log(JSON.stringify({规则:c,回放:report},null,2));
  const model=execute(c,raw);
  const parent=path.dirname(path.resolve(out));
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try {
    await resultFile(stage,model,csv,engine);
    const write=(name,v)=>fs.writeFile(path.join(stage,name),v,{flag:'wx'});
    await write('流程.json',JSON.stringify(c,null,2)+'\n');
    await write('学习报告.md',describe(lesson));
    await write('核验.json',JSON.stringify({version,...model.stats,回放:report,来源:model.sources},null,2)+'\n');
    await fs.mkdir(out);
    for(const name of await fs.readdir(stage)) await fs.rename(path.join(stage,name),path.join(out,name));
    console.log(JSON.stringify({输出:path.resolve(out),...report}));
  } finally {await fs.rm(stage,{recursive:true,force:true});}
}
