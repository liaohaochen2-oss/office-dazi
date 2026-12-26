import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {readMulti,saveMulti} from './multi-io.mjs';
import {discover} from './multi-infer.mjs';
import {align,checkMulti,fieldList,formula,replayMulti} from './multi-model.mjs';
import {discoverPivots,pivotMatches,replayPivot,checkPivot} from './multi-pivot.mjs';
import {discoverMatrices,matrixMatches,replayMatrix,checkMatrix} from './multi-matrix.mjs';
import {readMacro,runMacro,checkMacro,macroFields} from './multi-macro.mjs';
import {same} from './verification.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,16);
const quoted=s=>'「'+s+'」';
const escapeMd=s=>String(s).replace(/[\r\n]+/g,' ').replace(/[<>|\\*_\[\]`]/g,'\\$&');
function descriptions(p){
  const fields=fieldList(p.tables);
  const table=k=>quoted(p.tables[k].name);
  const field=k=>table(fields[k].table)+'的'+quoted(fields[k].name);
  const short=k=>fields.filter(f=>f.name===fields[k].name).length===1?quoted(fields[k].name):field(k);
  const operand=k=>short(k)+(p.joins.some(j=>j.amounts.includes(k))?'合计':'');
  const filter=p.filter?'按'+field(p.filter.field)+'筛选，保留'+p.filter.keep.map(quoted).join('、')+'，排除'+p.filter.drop.map(quoted).join('、'):'保留主表全部明细';
  const side=(j,from)=>field(from?j.left:j.right)+(j.via?' + '+quoted(fields[j.via[from?0:1]].name):'');
  const join=j=>j.mode==='sum'?'按'+side(j,false)+'合计'+j.amounts.map(short).join('、')+'，再匹配'+side(j,true):
    '用'+side(j,true)+'匹配'+side(j,false)+'，每个键只允许一条参照记录';
  const col=c=>c.op==='key'?'按'+field(c.field)+'分组':c.op==='copy'?'直接取自'+field(c.field):
    c.op==='count'?'按组统计明细行数':({sum:'按下式逐行计算后求和',mean:'按下式逐行计算后取平均',value:'按下式逐行计算'})[c.op]+'（'+formula(c.expr,operand)+'）';
  const sort=p.sort?'按'+quoted(p.columns[p.sort.column].name)+(p.sort.direction==='asc'?'升序':'降序')+'排列':'保留主表首次出现的顺序';
  const guard=p.tables.flatMap(t=>t.unique.map(k=>'检查'+field(k)+'非空且不重复'));
  const prefix=['主表用'+table(p.main),filter,...p.joins.map(join)];
  return {table,field,filter,join,col,sort,guard,prefix,steps:[...prefix,
    ...p.columns.map(c=>c.op==='key'?'按'+field(c.field)+'分组'+(fields[c.field].name===c.name?'':'，输出为'+quoted(c.name)):
      quoted(c.name)+col(c)),sort]};
}
const pivotOrder={source:'按来源顺序',grouped:'按行标签分层保留来源顺序',asc:'按行标签升序',desc:'按行标签降序',low:'按行汇总值升序',high:'按行汇总值降序',code:'按行标签字符编码升序'};
function pivotSteps(p,desc){
  const {keys,axis,rowOrder,axisOrder,missing,totalRow,totalColumn}=p.pivot;
  if(p.pivot.axes)return [
    '行字段依次为'+keys.map(desc.field).join('、')+'，列字段依次为'+p.pivot.axes.map(desc.field).join('、'),
    ...p.columns.slice(1).map((m,i)=>quoted(m.name)+(m.op==='count'?'统计明细笔数':desc.col(m))+'，无明细时'+(missing[i]==='zero'?'填零':'留空')),
    pivotOrder[rowOrder]+'，列项目'+({source:'按首次出现顺序',grouped:'分层保留来源顺序',asc:'按名称升序',desc:'按名称降序',code:'按字符编码升序',given:'按样例顺序，新项目追加在后'})[axisOrder]+
      (totalRow?'，末行计算总计':'')+(totalColumn?'，按各指标计算列合计':''),
    ...(p.columns.some(m=>m.op==='mean')?['均值按对应的全部明细重算，合计不对分组均值做简单平均。']:[])];
  const m=p.columns[1];
  return ['行字段依次为'+keys.map(desc.field).join('、')+'，按'+desc.field(axis)+'展开各列',
    (m.op==='count'?'对每个交叉格统计明细行数':desc.col(m))+'，没有记录的格子'+(missing==='zero'?'填零':'留空'),
    pivotOrder[rowOrder]+'，列项目'+({source:'按首次出现顺序',asc:'按名称升序',desc:'按名称降序',code:'按字符编码升序',given:'按样例顺序，新项目追加在后'})[axisOrder]+
      (totalRow?'，末行计算总计':'')+(totalColumn?'，末列计算合计':'')];
}
// A question partitions all surviving plans by just one decision. Rebuild
// the partition from this exact batch on every answer, never trust a posted plan.
function resolve(plans,choice,sources,target,macro){
  const path=choice===undefined?[]:String(choice).split(',');
  assert(path.length<=112&&path.every(x=>/^[0-9a-f]{16}$/.test(x)),'请使用本次学习返回的选项编号');
  const history=[],answers=[];
  if(plans.length===1&&!path.length)return {plan:plans[0],answers};
  const signature=hash([sources,target,macro]);
  let active=plans;
  while(active.length>1){
    const ref=active[0],info=descriptions(ref);
    const decisions=[
      ['以哪张表的每一行作为计算起点？',p=>p.main,p=>info.table(p.main)],
      ['哪些记录应该计入结果？',p=>p.filter,p=>descriptions(p).filter],
      ...ref.joins.map((_,i)=>['这两张表应按哪些列关联？',p=>p.joins[i],p=>info.join(p.joins[i])]),
      ...(ref.pivot?[
        ['透视表的行、列分别使用哪些字段？',p=>[p.pivot.keys,p.pivot.axes??p.pivot.axis],p=>pivotSteps(p,info)[0]],
        ['透视表的指标如何排列？',p=>p.pivot.layout,p=>({first:'先分指标，再按列项目展开',last:'每个列项目内依次列出指标',unlabelled:'列标题只包含项目名称'})[p.pivot.layout]],
        ['透视结果按什么顺序排列？',p=>p.pivot.rowOrder,p=>pivotOrder[p.pivot.rowOrder]]
      ]:[]),
      ['按哪一列分类，还是逐行输出？',p=>p.group,p=>p.group===null?'逐行输出':'按'+info.field(p.group)+'分类'],
      ...ref.columns.map((c,i)=>[ref.pivot?.axes?quoted(c.name)+'这个指标应该怎样计算？':ref.pivot?'每个交叉格应该怎样计算？':quoted(c.name)+'有多种取法，应该用哪一种？',p=>p.columns[i],p=>info.col(p.columns[i])]),
      ['成品应该怎样排列？',p=>p.sort,p=>descriptions(p).sort]
    ];
    const decision=decisions.find(([,get])=>new Set(active.map(p=>JSON.stringify(get(p)))).size>1);
    assert(decision,'多份流程定义无法区分，请用更有区分度的样例重试');
    const [question,get,describe]=decision,groups=new Map();
    for(const p of active){
      const id=hash([signature,history,question,get(p)]);
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(p);
    }
    const options=[...groups].map(([id,items])=>({编号:[...history,id].join(','),说明:describe(items[0])}));
    if(!path.length)return {pending:{通过:false,需确认:true,问题:question,选项:options,步骤:answers,可行方案数:active.length,
      提示:'这些做法都能重现样例。请核实业务口径后用 --choice 加完整选项编号继续，本次未保存。'}};
    const id=path.shift();
    assert(groups.has(id),'选择已失效，原表、成品或确认顺序可能已变，请重新试学');
    active=groups.get(id);
    history.push(id);
    answers.push(question+' '+describe(active[0]));
  }
  assert(!path.length,'选择已失效，请重新试学后再确认');
  return {plan:active[0],answers};
}
function matches(plan,result,target){
  return result.headers.length===target.headers.length&&result.headers.every((name,j)=>name===target.headers[j])&&
    result.rows.length===target.rows.length&&result.rows.every((row,i)=>
      row.every((v,j)=>same(v,target.rows[i][j],plan.columns[j].op)));
}
function reportOf(summary){
  const s=summary,lines=['# '+(s.核对单元格?'多表学习与样例回放':'多表流程复用记录'),'',
    '主表计入 '+s.计入行数+' 行，排除 '+s.排除行数+' 行。输出 '+s.结果行数+' 行。','',
    s.核对单元格?'与同批成品逐格核对了 '+s.核对单元格+' 格，含表头与顺序，差异 0 格。这份成品参与了推断，请另用新批次验证。':
    '本次仅执行已保存规则，未使用成品，也未重新推断。','',
    '## 处理顺序','',...s.步骤.map((x,i)=>(i+1)+'. '+escapeMd(x)),''];
  if(s.用户确认.length)lines.push('## 已确认的选择','',...s.用户确认.map(x=>'- '+escapeMd(x)),'');
  lines.push('## 核对范围','',...s.来源.map(x=>'- '+escapeMd(x.表)+'，有效明细 '+x.明细行数+' 行，表头在第 '+x.表头行+' 行，另跳过 '+x.跳过行数+' 行。'),
    ...s.关联.map(x=>'- '+escapeMd(x.表)+'，'+x.处理+'，匹配 '+x.匹配主表行数+' 行，未使用 '+x.未使用行数+' 行。'),
    ...s.查重.map(x=>'- '+escapeMd(x)),'',...s.注意.map(x=>'- '+escapeMd(x)),'',
    '流程.json 供「复用多表流程」或 apply-multi 使用。明细和核验信息供内部核对，请按权限保管。');
  return lines.join('\n');
}
// v1 remains the format for plain workflows. Version 2 wraps that reusable
// core with the checked macro actions and/or an expandable cross-tab.
function pack(candidate,macro,raw){
  const {pivot,...base}=candidate;
  if(!pivot&&!macro)return base;
  const inputs=macro?raw.map(({name,headers})=>({name,headers})):null;
  return {kind:'office-dazi-multi',version:pivot?.axes||macro?.version===2?3:2,base,pivot:pivot??null,macro,inputs};
}
function validate(plan){
  if(plan?.version===1){checkMulti(plan);return;}
  assert(plan?.kind==='office-dazi-multi'&&plan.version===(plan.pivot?.axes||plan.macro?.version===2?3:2)&&
    Object.keys(plan).sort().join(',')==='base,inputs,kind,macro,pivot,version'&&(plan.pivot||plan.macro),'未知多表流程，请使用学习生成的流程.json');
  if(plan.pivot?.axes)checkMatrix(plan.base,plan.pivot);
  else if(plan.pivot!==null)checkPivot(plan.base,plan.pivot);
  else checkMulti(plan.base);
  if(plan.macro===null){assert(plan.inputs===null,'透视规则存在额外的来源定义');return;}
  checkMacro(plan.macro);
  assert(Array.isArray(plan.inputs)&&plan.inputs.length===plan.base.tables.length&&plan.inputs.every((t,i)=>
    t&&Object.keys(t).sort().join(',')==='headers,name'&&t.name===plan.base.tables[i].name&&
    Array.isArray(t.headers)&&t.headers.length&&t.headers.length<=100&&t.headers.every(x=>typeof x==='string'&&x.trim())&&
    new Set(t.headers).size===t.headers.length),'宏输入结构无效');
}
function prepare(plan,raw){
  if(!plan.macro)return {sources:raw,steps:[],excluded:0};
  // Replay the compiled operations against the original column order even
  // if a new export reorders columns. Never execute VBA or open Excel.
  const mapped=align(plan.inputs,raw);
  const inputs=mapped.map((s,i)=>({...s,name:plan.inputs[i].name}));
  const result=runMacro(plan.macro,inputs);
  result.steps=result.steps.map(text=>text.replace(/「([^」]+)」/g,(piece,name)=>{
    const index=plan.inputs.findIndex(t=>t.name===name);
    return index<0?piece:quoted(mapped[index].name);
  }));
  result.sources.forEach((s,i)=>{s.name=mapped[i].name;});
  return result;
}
async function finish(plan,raw,target,answers,{csv,out,dryRun}){
  validate(plan);
  const base=plan.base??plan;
  const {sources,steps,excluded}=prepare(plan,raw);
  const result=plan.pivot?.axes?replayMatrix(base,plan.pivot,sources):plan.pivot?replayPivot(base,plan.pivot,sources):replayMulti(base,sources);
  if(plan.pivot&&target?.ignored)throw Error('透视成品含额外的小计、说明或重复表头，请关闭分类汇总并仅保留需要核对的行和总计');
  const current={...base,tables:base.tables.map((t,i)=>({...t,name:result.names[i]}))};
  const desc=descriptions(current);
  if(target)assert(plan.pivot?.axes?matrixMatches(plan.pivot,result,target):plan.pivot?pivotMatches(plan.pivot,result,target):matches(base,result,target),'回放未通过逐格比对，未保存流程');
  const notes=['数值最多两位小数，逐行乘除和平均值按两位小数四舍五入。'];
  if(target)notes.push('样例回放无法证明所有未来情况，请另用新批次验证。');
  if(target?.headerLevels)notes.push('成品有 '+target.headerLevels+' 行列标题，已用竖线连接为一行后逐格核对。');
  if(target?.native?.metrics)notes.push('原生透视已按字段规范化标题，核对格数按规范化表格统计。');
  if(plan.pivot&&!csv)notes.push('处理结果按成品顺序展示。可刷新透视页使用同册透视源数据，标签排序或空格显示可能不同。换月请用原表复跑以重算来源。');
  if(target?.native?.op==='mean'||target?.native?.metrics?.some(c=>c.op==='mean'))notes.push('已核对原生透视缓存的未舍入平均值，固定结果保留两位小数。');
  if(target?.ignored)notes.push('成品另有 '+target.ignored+' 行表头或说明未参与核对，请检查核对范围。');
  if(base.joins.some(j=>j.mode==='sum'))notes.push('每个计入的上级键须有分笔记录。分笔缺了一部分时，仅凭现有表无法识别，请另核对原系统笔数与金额。');
  if(result.audit.some(x=>x.未使用行数))notes.push('参照表中有未使用记录，请核对期间和筛选范围。');
  if(!base.sort&&!plan.pivot)notes.push('样例未证明需要额外排序，沿用来源顺序。');
  if(plan.macro)notes.push('仅按静态解析的白名单步骤处理，未运行 VBA。筛选指令仅保留可见行，复跑不需要原宏。');
  if(plan.macro?.version===2){
    const missed=steps.flatMap(s=>s.match(/^宏第 (\d+) 行，.*，命中 0 次$/)?.[1]??[]);
    if(missed.length)notes.push('宏第 '+missed.join('、')+' 行的条件分支在本批未命中，无法用本批验证其结果。请用覆盖这些条件的样例补充核对。');
  }
  const operations=plan.pivot?[...desc.prefix,...pivotSteps({...base,pivot:plan.pivot},desc)]:desc.steps;
  if(steps.length&&!base.filter)operations.splice(1,1);
  const before=raw.find(t=>t.name===result.names[base.main]);
  const excludedMain=before.rows.length-result.included;
  assert(excludedMain>=0,'主表行数异常，已暂停交付');
  const summary={通过:true,来源表数:raw.length,计入行数:result.included,排除行数:excludedMain,结果行数:result.rows.length,
    ...(target?{核对单元格:(target.rows.length+1)*target.headers.length,差异单元格:0}:{}),
    ...(plan.macro?{宏步骤:steps,宏排除行数:excluded}:{}),...(plan.pivot?{透视:result.pivotInfo}:{}),
    表头:result.headers,示例:result.rows.slice(0,5),
    ...(plan.pivot?.totalRow&&result.rows.length>5?{末行总计:result.rows.at(-1)}:{}),
    步骤:[...steps,...operations],用户确认:answers,查重:desc.guard,
    来源:raw.map(s=>({表:s.name,表头行:s.header,明细行数:s.rows.length,跳过行数:s.ignored,跳过原行示例:s.ignoredLines?.slice(0,10)})),
    关联:result.audit,注意:notes};
  if(!dryRun)await saveMulti({...result,out,plan,summary,report:reportOf(summary),csv});
  return summary;
}
function macroOutput(sources,target,computed){
  const [{name,headers}]=sources;
  if(sources.length!==1||target.native||headers.length!==target.headers.length||
     headers.some((h,i)=>h!==target.headers[i]))return null;
  const columns=headers.map((name,field)=>computed.has(field)?{name,op:'value',expr:[[1,field]]}:{name,op:'copy',field});
  const plan={kind:'office-dazi-multi',version:1,main:0,tables:[{name,headers,unique:[]}],joins:[],filter:null,group:null,columns,sort:null};
  return matches(plan,sources[0],target)?plan:null;
}
export async function multiLearn(options){
  const {inputs,target:file,targetSheet,choice}=options;
  const {sources:raw,target}=await readMulti(inputs,file,targetSheet);
  assert(target,'请指定用于学习的同批成品');
  const xlsm=[...new Set([file,...inputs].filter(f=>/\.xlsm$/i.test(f)))];
  const embedded=/\.xlsm$/i.test(file)?file:xlsm.length===1?xlsm[0]:null;
  assert(options.macro||embedded||!xlsm.length,'多份 XLSM 都可能含宏，请明确选择一个宏来源');
  const macroFile=options.macro||embedded;
  const macro=macroFile?await readMacro(macroFile):null;
  const sources=macro?runMacro(macro,raw).sources:raw;
  const computed=macroFields(macro,sources);
  const direct=macro&&macroOutput(sources,target,computed);
  let candidates=direct?[direct]:discoverMatrices(sources,target,computed).map(({base,pivot})=>({...base,pivot}));
  // "直营_A" may be either an existing category or two joined dimensions.
  // Keep both interpretations when the source actually supports both.
  if(!direct&&!target.native?.metrics&&!target.headerLevels)
    candidates.push(...discoverPivots(sources,target,computed).map(({base,pivot})=>({...base,pivot})));
  if(candidates.some(p=>p.pivot)&&target.ignored)throw Error('透视成品含额外的小计、说明或重复表头，请关闭分类汇总并仅保留需要核对的行和总计');
  if(!candidates.length){
    assert(!target.native,'原生透视表未能通过行列、汇总方式和总计核对，请检查源数据范围或将透视页切换为表格形式并关闭分类小计');
    assert(!target.headers.slice(1).some(h=>/[|｜]/.test(h))||!target.rows.some(r=>/^(合计|总计|Grand Total)$/i.test(r[0])),
      '多列透视未能完整核对。请检查列分层、每个指标、明细范围与行列总计。如有计费分支，请提供 BAS 或含源码的 XLSM。');
    assert(macro||sources.length>1,'未识别到透视交叉表。普通单表处理请使用「从样例学习」，多表学习需要 2 到 6 张原表');
    assert(!/^(合计|总计|Grand Total)$/i.test(target.rows.at(-1)?.[0]),'成品中的总计无法与透视规则核对，请检查来源范围、透视列和总计值');
    candidates=discover(sources,target).filter(p=>matches(p,replayMulti(p,sources),target));
  }
  assert(candidates.length,'推断出的规则未通过完整回放，未保存流程，请核对样例');
  const {pending,plan,answers}=resolve(candidates,choice,raw,target,macro);
  return pending??await finish(pack(plan,macro,raw),raw,target,answers,options);
}
async function loadPlan(file){
  const stat=await fs.lstat(file);
  assert(stat.isFile()&&stat.size<=2000000,'请选择有效的多表流程.json 文件');
  const fd=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const actual=await fd.stat();
    assert(actual.isFile()&&actual.dev===stat.dev&&actual.ino===stat.ino&&actual.size===stat.size,'流程文件在读取前已变化，请重新预演');
    const text=await fd.readFile('utf8');
    let plan;
    try{plan=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw Error('无法读取多表流程 JSON，请选择多表学习生成的流程.json');}
    validate(plan);
    return plan;
  }finally{await fd.close();}
}
export async function multiRun(options){
  const plan=await loadPlan(options.plan);
  const {sources}=await readMulti(options.inputs);
  return finish(plan,sources,null,[],options);
}
