import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {parseArgs} from 'node:util';
import {pythonBin} from './platform.mjs';
import {writeCsv} from './io.mjs';
import {sourceLabel} from './charts.mjs';

const money=x=>x==null?'—':x.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const pct=x=>x==null?'—':x.toFixed(2)+'%';
const clean=s=>String(s).replace(/[\u0000-\u001f]/g,' ').trim();
const cut=(s,n)=>[...s].length<=n?s:[...s].slice(0,n-1).join('')+'…';
const change=(label,n)=>n==null?label+'无法计算':Math.abs(n)<0.005?
  label+(n===0?'持平':'变动不足 0.01%'):label+(n<0?'下降 ':'增长 ')+pct(Math.abs(n));
const finite=x=>x===null||Number.isFinite(x);
function check(data){
  const {summary:s,groups,issues,goal}=data;
  assert(data.version===1&&s&&Array.isArray(groups)&&groups.length&&Array.isArray(issues)&&
    data.value&&data.group&&data.sources?.current&&data.sources?.previous,'请提供 analyze 生成的分析结果.json');
  const close=(a,b)=>a===b||a!=null&&b!=null&&Math.abs(a-b)<1e-6;
  assert(Number.isFinite(s.current)&&Number.isFinite(s.previous)&&finite(goal)&&Number.isSafeInteger(s.validRows),'指标缺失');
  if(s.unitReview!=null||s.unitNote!=null){
    assert(Number.isSafeInteger(s.unitReview)&&s.unitReview>0&&s.provisional===true&&
      typeof s.unitNote==='string'&&s.unitNote.trim(),'单位复核信息不完整，请重新分析');
  }
  for(const item of [s,...groups]){
    for(const k of ['current','previous','year','mom','yoy','delta']) assert(finite(item[k]),'分析数据无效 '+k);
    for(const [base,rate] of [['previous','mom'],['year','yoy']]){
      const x=item[base];
      assert(close(x>0&&item.current!=null?(Math.round(item.current*100)-Math.round(x*100))*100/Math.round(x*100):null,item[rate]),'增长率不符，请重新分析');
    }
  }
  // The executive summary names the first row as leader. Verify both order
  // and competition ranks, including ties and rows with no current amount.
  const names=new Set();
  for(const [i,g] of groups.entries()){
    assert(typeof g.name==='string'&&g.name.trim()&&!names.has(g.name),'分组为空或重复，请重新分析');
    names.add(g.name);
    const prev=groups[i-1];
    if(g.current!==null&&prev)
      assert(prev.current!==null&&prev.current>=g.current,'分组排序不符，请重新分析');
    const rank=g.current===null?null:g.current===prev?.current?prev.rank:i+1;
    assert(g.rank===rank,'分组排名不符，请重新分析');
  }
  for(const k of ['current','previous','year']){
    const rows=groups.filter(g=>g[k]!=null);
    assert((!rows.length&&s[k]==null)||(rows.length&&s[k]!=null&&rows.reduce((a,g)=>a+Math.round(g[k]*100),0)===Math.round(s[k]*100)),'分组与合计不符，请重新分析');
  }
  assert(close(goal>0?Math.round(s.current*100)*100/Math.round(goal*100):null,s.attainment),'目标完成率不符');
}
const unitIssue=reason=>/^(指标列|分组列|日期列)「|单位不符/.test(reason);
function action(reason){
  if(unitIssue(reason))return '核对原表单位和所选列，修正后重新分析';
  if(reason.includes('未报'))return '核对该期报送范围，确认是否需要补报';
  if(reason.includes('基数'))return '核对比较期基数，直接比较两期数值';
  if(reason.includes('环比'))return '按原单复核波动较大的明细';
  return '核对原表字段，修正后重新汇总';
}
export function brief(data,o={}){
  check(data);
  const {summary:s,groups,issues,goal,sources,trend}=data;
  const value=clean(data.value),group=clean(data.group),theme=o.theme??'蓝';
  const period=o.period??'月报';
  assert(['日报','周报','月报'].includes(period),'--period 支持日报、周报、月报');
  assert(['蓝','绿'].includes(theme),'--theme 支持蓝、绿');
  const label=clean(o.label||''),title=clean(o.title||value+period).replace(/[。.]+$/,'');
  assert(title&&[...title].length<=32&&[...label].length<=32,'请用 32 字以内的标题和期间');
  const units=s.unitReview>0;
  const note=units?'暂估，仅汇总各期完整分组。'+clean(s.unitNote):
    s.provisional?'各期分组范围不同或有无效记录，合计暂供核对，暂不列整体增减率。':'';
  const total=units?'已计入的'+value+'本期为 '+money(s.current)+'，上期为 '+money(s.previous)+'，暂不比较整体变化。':
    '本期'+value+'合计 '+money(s.current)+'，上期为 '+money(s.previous)+'。';
  const ratios=[change('环比',s.mom)];
  if(s.year!=null)ratios.push(change('同比',s.yoy));
  const result=note+total+(s.provisional?'':ratios.join('，')+'。');
  const target=goal!=null?'本期目标为 '+money(goal)+(units?'，单位核实后再计算完成率。':'，按已计入数据计算，完成率为 '+pct(s.attainment)+'。'):'';
  const top=groups.filter(g=>g.current!=null).slice(0,6);
  const leaders=groups.filter(g=>g.rank===1);
  const lead=units?'下表只列本期完整分组，暂不作整体排名。':
    leaders.length>1?leaders.length+' 个分组并列第一，均为 '+money(top[0].current)+'。':
    cut(clean(top[0].name),28)+'在已计入的分组中最高，为 '+money(top[0].current)+'。';
  const priority=x=>units&&unitIssue(x.reason)?-1:x.row!=null?0:x.reason.includes('未报')?1:2;
  const focus=issues.slice().sort((a,b)=>priority(a)-priority(b));
  const actions=[...new Set(focus.map(x=>action(x.reason)))];
  const tasks=focus.map(x=>[x.period,x.group,x.row??'',x.reason,action(x.reason),'待核对',label]);
  const review=issues.length?'共 '+issues.length+' 条核对事项。'+actions.join('。')+'。':'未发现缺报、无效行或达到设定阈值的环比波动。';
  const scope='本期计入 '+s.validRows+' 行，暂缓 '+s.invalidRows+' 行。'+(data.coverage?.current.excludedRows?'来源已排除 '+data.coverage.current.excludedRows+' 行。':'')+'环比波动提醒阈值为 '+data.threshold+'%。';
  const source=['current','previous','year'].filter(k=>sources[k]).map(k=>
    ({current:'本期',previous:'上期',year:'去年同期'})[k]+clean(sourceLabel(data,k))).join('、');
  const columns=[group,'本期','上期','环比',...(s.year==null?[]:['同比'])];
  const table=[columns,...top.map(g=>[clean(g.name),money(g.current),money(g.previous),pct(g.mom),...(s.year==null?[]:[pct(g.yoy)])])];
  const comparison=[['比较口径',value,'变化或完成率'],[units?'本期暂估':'本期',money(s.current),'—'],
    [units?'上期暂估':'上期',money(s.previous),pct(s.provisional?null:s.mom)],
    ...(s.year==null?[]:[[units?'去年同期暂估':'去年同期',money(s.year),pct(s.provisional?null:s.yoy)]]),
    ...(goal==null?[]:[['本期目标',money(goal),pct(units?null:s.attainment)]])];
  const ranking=(units?'暂估 · 按':'按')+group+'汇总'+(groups.filter(g=>g.current!=null).length>top.length?'（本期前六项）':'');
  const span=trend?.length?(units?'本期已计入记录':'本期记录')+'日期从 '+trend[0].date+' 至 '+trend.at(-1).date+'。':'';
  const groupsByName=new Map(groups.map(g=>[g.name,g]));
  const highlights=focus.slice(0,3).map(x=>{
    const g=groupsByName.get(x.group);
    const reason=x.row==null&&x.reason.startsWith('环比')&&g?change('环比',g.mom):clean(x.reason);
    return cut(clean(x.group||'未分组'),16)+(x.row?'（'+x.period+'第 '+x.row+' 行）':'')+'，'+reason+'。';
  });
  const detail=units?'仅比较两期均有完整记录的分组。横线表示暂缓、缺少数据或比较基数非正。':
    note?'各期按有效记录分别汇总，增减比例仅供核查。':'';
  const intro=[label,title].filter(Boolean).join(' ');
  const message='【'+intro+'】'+result+target+(units?'':lead)+(tasks.length?'有 '+tasks.length+' 条核对事项，请先'+actions[0]+'。':'');
  const text=[intro,result+target,ranking,lead,table.map(row=>row.join('\t')).join('\n'),detail,'核对事项',
    ...highlights,review,scope+span,'数据来自'+source+'。缺少明细或比较基数非正时不计算增长率。'].filter(Boolean).join('\n\n')+'\n';
  return {intro,title,theme,period,label,note,result,target,lead,scope,span,source,table,ranking,comparison,review,detail,
    ...(units?{unitReview:s.unitReview,unitNote:clean(s.unitNote)}:{}),
    highlights,tasks,message,text,value,group,issueCount:issues.length,amount:money(s.current)};
}
export async function report(args){
  const {values:o,positionals:files}=parseArgs({args,allowPositionals:true,options:{
    period:{type:'string'},label:{type:'string'},title:{type:'string'},theme:{type:'string'},
    'text-only':{type:'boolean'},formats:{type:'string'}}});
  assert(files.length===2,'用法 report 分析结果.json 新目录 [--period 周报] [--label 第42周]');
  assert(!(o.formats&&o['text-only']),'--formats 和 --text-only 不能一起使用');
  const formats=o['text-only']?[]:(o.formats||'docx,pptx').split(',');
  assert(formats.every(x=>['docx','pptx'].includes(x)),'--formats 支持 docx,pptx');
  const b=brief(JSON.parse((await fs.readFile(files[0],'utf8')).replace(/^\uFEFF/,'')),o);
  const output=path.resolve(files[1]);
  await fs.mkdir(path.dirname(output),{recursive:true});
  const dir=await fs.mkdtemp(path.join(path.dirname(output),'.office-dazi-'));
  const save=(name,v)=>fs.writeFile(path.join(dir,name),v,{flag:'wx',mode:0o600});
  try{
    await save('工作汇报.txt',b.text);
    await save('群消息草稿.txt',b.message+'\n');
    const batchId=randomUUID();
    await save('跟进清单.csv',writeCsv([['期间','分组','原行号','核对原因','建议动作','进度','报告期','报告批次'],
      ...b.tasks.map(row=>[...row,row[6]?'':batchId])]));
    if(formats.includes('docx')){
      const r=spawnSync(pythonBin(),['-I','-B','-X','utf8',fileURLToPath(new URL('./report.py',import.meta.url)),path.join(dir,'工作汇报.docx')],
        {input:JSON.stringify({...b,tasks:[]}),encoding:'utf8',timeout:45000});
      if(r.status!==0)throw Error('Word 生成失败，请检查 DAZI_PYTHON 和 python-docx。'+(r.error?.message||r.stderr));
    }
    if(formats.includes('pptx'))await (await import('./slides.mjs')).slides(b,path.join(dir,'汇报演示.pptx'));
    const names=(await fs.readdir(dir)).filter(n=>!n.endsWith('.inspect.ndjson'));
    await fs.mkdir(output,{mode:0o700});
    for(const n of names)await fs.rename(path.join(dir,n),path.join(output,n));
    return {output,files:names,review:b.issueCount,provisional:!!b.note,
      ...(b.unitReview?{unitReview:b.unitReview,unitNote:b.unitNote}:{})};
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
