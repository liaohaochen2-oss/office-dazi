import assert from 'node:assert/strict';
import {headerRow,physicalLine,withHeader} from './header.mjs';
import {diagnoseVerification,same} from './verification.mjs';
import {checkReplayPrefix,decimal,dateISO,run,str,unique,ok,unitLabels} from './core.mjs';
import {value,arithmetic,aggregate,execute,sorted,isId,binary,dateField,bareDateNumber} from './replay.mjs';

const normalized=x=>str(x).normalize('NFKC').replace(/\s/g,'').toLowerCase();
const eq=(a,b)=>str(a)===str(b);
const distinct=xs=>unique(xs.map(str)).length;
function rowsEqual(a,b) {
  return a.length===b.length&&a.every((row,i)=>row.length===b[i].length&&row.every((v,k)=>eq(v,b[i][k])));
}

const unitAdvice={
  percentage:'请在两份副本中统一用小数表示比例，并将格式改为普通数字',
  clock:'请在副本中明确写成时分秒文本，或补上完整的年月日',
  partial:'请在副本中把时长换成标明单位的数值，或补全日期和时间',
  date:'请在副本中核实公式的日期和时间，粘贴为含完整年月日的值'
};
function rejectUnit(tab,role,line,{column,unit}){
  const action=unitAdvice[unit]??'请用原工作簿核实年月日，再在副本中写成完整的日期或日期时间';
  let letter='';
  for(let k=column;k>0;k=Math.floor((k-1)/26))letter=String.fromCharCode(65+(k-1)%26)+letter;
  const suffix=' / '+tab.name;
  const file=str(tab.source).replaceAll('\\','/').split(suffix)[0].split('/').at(-1);
  const origin=[file,tab.name].filter(Boolean).join(' / ');
  throw Error(role+(origin?'「'+origin+'」':'')+'第 '+line+' 行第 '+column+' 列（'+letter+line+
    '）为'+unitLabels[unit]+'，不能直接作为样例。'+action+'。'+
    (role==='原表'?'若该列与规则无关，可从样例副本中移除。':''));
}

// Before inference every source column can become a key, a filter or an
// operand. Use the same unit and provenance checks as replay, but include
// all candidate columns before normalization could discard that evidence.
function sampleModel(tab,line,role,formulaUnits){
  const model=run({version:1,header:line},[{...tab,options:{}}],[],{checkAllUnits:true});
  for(const row of model.rows){
    if(row.skip)continue;
    const issue=row.unitIssues?.[0]??formulaUnits?.get(row.line);
    if(issue)rejectUnit(tab,role,row.line,issue);
  }
  return model;
}

// Only read same-row arithmetic in the reference workbook. Never run a
// spreadsheet formula as JavaScript or copy it into executable instructions.
function resolveTarget(sheet) {
  let formulas=0;
  const formulaUnits=new Map();
  const index=s=>[...s].reduce((n,x)=>n*26+x.charCodeAt(0)-64,0)-1-(sheet.offset??0);
  const data=sheet.data.map((row,i)=>row.map((v,j)=>{
    if(!sheet.fx?.[i]?.[j]) return v;
    const unit=sheet.formulaUnit?.(i,j);
    if(unit){
      // Do not interpret the cached number. Keep the record present until
      // source-status and subtotal exclusions have been applied.
      const line=physicalLine(sheet,i);
      if(!formulaUnits.has(line))formulaUnits.set(line,{column:(sheet.offset??0)+j+1,unit});
      return sheet.fx[i][j];
    }
    const expr=str(sheet.fx[i][j]).toUpperCase().replace(/[\s$]/g,'').replace(/^=/,'');
    const body=expr.match(/^ROUND\((.+),2\)$/)?.[1]??expr;
    const m=body.match(/^([A-Z]+)(\d+)([+*\/-])([A-Z]+)(\d+)$/);
    assert(m&&+m[2]===i+sheet.start&&+m[5]===i+sheet.start,
      '结果表第 '+(i+sheet.start)+' 行含暂不支持的公式。请复制并粘贴为值后学习');
    const op={'+':'add','-':'sub','*':'mul','/':'div'}[m[3]];
    const result=arithmetic(op,row[index(m[1])],row[index(m[4])]);
    assert(result!==null,'结果公式的引用列须为可用数值');
    formulas++;
    return result;
  }));
  return {data:{...sheet,data,fx:undefined},formulas,formulaUnits};
}

function checkText(v,where){
  if(typeof v!=='string')return;
  const text=v.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+/u,'').trimEnd();
  assert(!/^[=+@-]/.test(text)||/^[+-](?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text),
    where+'含疑似公式文本，请核对后在副本中粘贴为值');
}

// Validate the same physical row for inspection, one-shot learning and
// history. Do this before run() can synthesize column names or skip rows.
function checkedTable(sheets,header,source){
  const role=source?'原表':'人工成品',flag=source?'--header':'--target-header';
  assert(sheets.length===1,role+'需明确选择一张非空工作表，请用 '+(source?'--source-sheet':'--target-sheet')+' 指定表名');
  const original=sheets[0];
  let line=headerRow(header);
  if(line===undefined){
    for(let i=0;i<Math.min(original.data.length,30);i++){
      const row=original.data[i].filter(str);
      if(!row.length)continue;
      line??=physicalLine(original,i);
      if(row.length>=2){line=physicalLine(original,i);break;}
    }
    assert(line!==undefined,role+'找不到表头，请用 '+flag+' 指定列名所在的原始行号');
  }
  const tab=withHeader(original,line);
  const at=role+'第 '+line+' 行';
  const key=v=>normalized(v).replace(/[\p{Cf}\p{Cc}]/gu,'');
  const headings=Array.from(tab.data[0],key);
  const left=headings.findIndex(Boolean),end=headings.findLastIndex(Boolean)+1;
  assert(!tab.fx?.[0]?.some(Boolean),at+'表头含公式，请在副本中改为固定列名');
  assert(left>=0&&headings.slice(left,end).every(Boolean),at+'表头含空列名，请补全列名');
  const fields=headings.slice(left,end);
  assert(new Set(fields).size===fields.length,at+'表头有重复列名，请在副本中改为不同名称');
  // A later copy of the header must not silently discard earlier records.
  // A one-column heading followed by a wider detail row is also ambiguous.
  const label=v=>/(?:单号|编号|工号|条码|手机号|证件号|身份证|编码|电话|邮编|账号|流水号|日期|金额|(?:^|_)id)$/.test(v)||
    /^(?:姓名|名称|负责人|联系人|职位|部门|人员|客户|商品|产品|品名|项目|数量|单价|总价|序号|状态|备注|name|amount|date|department)$/.test(v);
  for(let i=0;i<original.data.length-tab.data.length;i++){
    const before=role+'第 '+physicalLine(original,i)+' 行';
    assert(!original.fx?.[i]?.some(Boolean),before+'在表头前含公式，请在副本中核对');
    if(source)for(const v of original.data[i])checkText(v,before);
    const prior=original.data[i].map(key).filter(Boolean);
    if(!prior.length)continue;
    const repeated=prior.length===fields.length&&prior.every((v,j)=>v===fields[j]);
    const sameWidth=prior.length>1&&prior.length===fields.length&&!fields.some(label);
    const likelyHeader=(prior.some(label)||sameWidth)&&!prior.some(v=>/[:：]/.test(v));
    assert(!repeated&&!likelyHeader,at+'之前的第 '+physicalLine(original,i)+' 行疑似已有表头，请核对'+role+'，避免跳过明细');
  }
  const looksLikeData=v=>/^(?:[+-]?\d+(?:[.,]\d+)*%?|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\S+@\S+\.\S+)$/.test(v);
  const privateValue=v=>/^(?:1[3-9]\d{9}|\d{15,19}x?|\S+@\S+\.\S+)$/.test(v);
  const numericDetail=fields.some(v=>looksLikeData(v)&&!/^(?:19|20)\d{2}$/.test(v));
  assert(!fields.some(privateValue)&&!fields.every(looksLikeData)&&!(numericDetail&&!fields.some(label)),
    at+'疑似明细，请用 '+flag+' 指定实际表头行');
  for(let i=0;i<tab.data.length;i++){
    const row=tab.data[i],fx=tab.fx?.[i];
    const where=role+'第 '+physicalLine(tab,i)+' 行';
    if(source)assert(!fx?.some(Boolean),where+'含公式，请在副本中粘贴为值再学习');
    for(let j=0;j<Math.max(row.length,fx?.length??0);j++){
      const v=row[j];
      if(!fx?.[j]&&(v==null||v===''))continue;
      assert(j>=left&&j<end,where+'有值超出表头范围，请核对列位置');
      // Real same-row arithmetic is checked by resolveTarget. Text must not
      // be treated as an executable formula or accepted as a formula result.
      if(!fx?.[j])checkText(v,where+(i?'':'表头'));
    }
  }
  assert(tab.data.length>1,at+'表头后没有明细');
  return {tab,line};
}

export function targetTable(sheets,header) {
  const {tab,line}=checkedTable(sheets,header,false);
  const {data,formulas,formulaUnits}=resolveTarget(tab);
  const m=sampleModel(data,line,'人工成品',formulaUnits);
  assert(!m.stats.review,'结果表存在无法核实的单元格');
  const rows=m.rows.filter(ok);
  assert(rows.length,'结果表没有明细');
  const body=rows.map(r=>m.names.map(k=>{
    const v=r.values[k];
    return typeof v==='number'&&dateField(k)?dateISO(str(v))??v:v;
  }));
  return {names:m.names,body,formulas,ignored:m.stats.skipped,header:line,lines:rows.map(r=>r.line),
    offset:tab.offset??0,sheet:tab.name};
}

export function sourceTable(sheets,header) {
  const {tab,line}=checkedTable(sheets,header,true);
  const start=sheets[0].data.length-tab.data.length;
  // Normalizing an example removes the prefix. Check it now, while it is
  // still available, under the identical constraints used for future runs.
  if(start)checkReplayPrefix(sheets[0],start,tab.data[0].map(str).filter(Boolean));
  const m=sampleModel(tab,line,'原表');
  assert(!m.stats.review,'原表存在公式或异常字段，请在副本中粘贴为值再学习');
  const rows=m.rows.filter(ok);
  assert(rows.length,'原表缺少有效明细，请核对表头和明细所在位置');
  // Several small examples can supply the required two records jointly.
  return {names:m.names,rows:rows.map(r=>r.values),ignored:m.stats.skipped,header:line,
    lines:rows.map(r=>r.line),offset:tab.offset??0,sheet:tab.name};
}

// An anchor is used to align examples, not to memorize output rows.
function anchors(src,t,key) {
  const options=[];
  const [from,to=from]=key?key.split('='):[];
  for(const f of src.names) {
    if(key&&f!==from) continue;
    const ids=new Map(src.rows.map(r=>[str(r[f]),r]));
    if(ids.has('')||ids.size!==src.rows.length) continue;
    for(const [j,name] of t.names.entries()) {
      if(key&&name!==to) continue;
      const values=t.body.map(r=>str(r[j]));
      if(distinct(values)!==t.body.length||!values.every(v=>ids.has(v))) continue;
      const score=(isId(f)?20:0)+(normalized(f)===normalized(name)?10:0)+(isId(name)?5:0);
      options.push({f,j,score,rows:values.map(v=>ids.get(v))});
    }
  }
  if(key) assert(options.length,'指定键无法唯一对齐，请检查原列=结果列、缺失值或重号');
  options.sort((a,b)=>b.score-a.score);
  if(options.length){
    const best=options[0];
    for(const opt of options.slice(1)) if(opt.score===best.score)
      assert(best.rows.every((v,i)=>v===opt.rows[i]),'多种行对应关系都成立，请用 --key 原列=结果列 指定');
    return best;
  }
  if(src.rows.length===t.body.length) return {rows:src.rows};
  return null;
}

function inferFilter(src,aligned,field) {
  if(aligned.length===src.rows.length) {
    assert(!field,'示例没有筛除行，不能指定 --filter');
    return;
  }
  const selected=new Set(aligned),options=[];
  for(const k of src.names){
    if((field&&field!==k)||isId(k)) continue;
    const keep=new Set(),drop=new Set();
    for(const row of src.rows) (selected.has(row)?keep:drop).add(str(row[k]));
    if(keep.has('')||drop.has('')||[...keep].some(x=>drop.has(x))) continue;
    const values=[...keep,...drop];
    // Boundaries from observations, not an invented midpoint. Values
    // between both witnessed sides require a human decision.
    if(!dateField(k)&&values.length>=3&&values.every(x=>decimal(x)!==null)) {
      const bounds=set=>{
        let min=Infinity,max=-Infinity;
        for(const v of set) { const n=decimal(v);min=Math.min(min,n);max=Math.max(max,n); }
        return {min,max};
      };
      const a=bounds(keep),b=bounds(drop);
      if(a.min>b.max) options.push({field:k,kind:'range',low:b.max,high:a.min,keepSide:'high'});
      if(a.max<b.min) options.push({field:k,kind:'range',low:a.max,high:b.min,keepSide:'low'});
      continue;
    }
    if(values.length>=src.rows.length||values.length>32) continue;
    if(!field&&(values.some(x=>decimal(x)!==null||x.length>40||dateISO(x))||values.length>Math.max(2,Math.ceil(src.rows.length/2)))) continue;
    options.push({field:k,keep:[...keep],drop:[...drop]});
  }
  assert(options.length,'行数变化无法用单个分类或数值边界解释。请核实人工删行、区间筛选或分组方式');
  assert(options.length===1,'多个字段均能解释筛选，请用 --filter 指定一列：'+options.map(x=>x.field).join('、'));
  return options[0];
}
function fitColumn(name,expected,names,rows,forced) {
  const matches=(op,fields)=>rows.every((r,i)=>same(value({name,op,fields},r),expected[i],op));
  const direct=names.find(f=>normalized(f)===normalized(name));
  const rules=[];
  const dated=dateField(name);
  assert(!dated||!expected.some(bareDateNumber),
    '成品日期列「'+name+'」含无格式数字，无法核实年月日，请在副本中填写完整日期');
  let missingDate=false;
  for(const f of names) {
    if(forced&&f!==forced) continue;
    const ops=['copy'];
    if(!isId(name)&&!isId(f)) {
      const calendar=dateField(f)||dated;
      if(calendar&&rows.some(r=>bareDateNumber(r[f]))){
        if(dateField(f))missingDate=true;
        continue;
      }
      if(calendar||rows.some(r=>/[-/.年月]/.test(str(r[f]))&&dateISO(str(r[f])))){
        // A native date and its ISO reference now look identical. Prefer
        // normalization so the next batch can mix Excel days and text dates.
        ops.unshift('date');
        ops.push('month');
      }
      if(rows.some(r=>/[¥￥,]/.test(str(r[f]))||/^-?\d+\.\d+0$/.test(str(r[f])))) ops.push('number');
      if(distinct(expected)>=2) ops.push('wan','fen');
    }
    ops.push('upper','lower');
    for(const op of ops) {
      if(matches(op,[f])) {
        const rule={name,op,fields:[f]};
        if(f===direct||forced) return rule;
        rules.push(rule);
        break;
      }
    }
  }
  if(rows.length>=3&&distinct(expected)>=2&&!isId(name)&&!dateField(name)&&
    expected.every(v=>decimal(v)!==null)) {
    const candidates=names.filter(f=>!isId(f)&&!dateField(f)&&rows.every(r=>decimal(r[f])!==null));
    assert(candidates.length<=64,'数值列太多，请先提供较小且有代表性的样本');
    for(const [i,a] of candidates.entries()) for(const [j,b] of candidates.entries()) {
      if(i===j) continue;
      for(const op of binary){
        if(i>j&&['mul','add'].includes(op)) continue;
        if(matches(op,[a,b])) rules.push({name,op,fields:[a,b]});
      }
    }
  }
  if(!rules.length&&dated&&missingDate)
    throw Error('原表日期列含无格式数字，无法核实年月日，请在副本中填写完整日期后再学习');
  assert(rules.length,'无法推断结果列「'+name+'」。请检查人工改值、额外数据来源或增加样本');
  assert(rules.length===1,'结果列「'+name+'」有多种解释：'+rules.slice(0,8).map(r=>r.op+'('+r.fields.join(',')+')').join('、')+'。请补充能区分的样本，例如数量不为 1 的记录');
  return rules[0];
}

function ordering(columns,body,expected,hint) {
  if(!hint&&rowsEqual(body,expected)) return;
  const options=[];
  for(const [column,rule] of columns.entries()) {
    const values=body.map(row=>row[column]);
    if(distinct(values)<2) continue;
    const as=!isId(rule.name)&&values.every(v=>decimal(v)!==null)?'number':'text';
    for(const direction of ['asc','desc']){
      if(hint&&hint!==rule.name+':'+direction) continue;
      const opt={column,direction,as};
      if(rowsEqual(sorted(body,opt),expected)) options.push(opt);
    }
  }
  assert(options.length,'无法用单列稳定排序重现目标顺序，请核实手工排序和并列值');
  assert(options.length===1,'排序存在多种解释。请用 --sort 指定 '+options.map(x=>columns[x.column].name+':'+x.direction).join(' 或 '));
  return options[0];
}

function detailPlan(src,t,opts) {
  const anchor=anchors(src,t,opts.key);
  assert(anchor,'无法对齐明细，需保留稳定的标识列或给出可匹配的分组汇总表');
  const filter=inferFilter(src,anchor.rows,opts.filter);
  const columns=t.names.map((name,i)=>fitColumn(name,t.body.map(r=>r[i]),src.names,anchor.rows,
    anchor.j===i&&(opts.key||isId(anchor.f))?anchor.f:null));
  const key=anchor.f&&(isId(anchor.f)||opts.key)?anchor.f:undefined;
  return {mode:'detail',columns,key,filter};
}

function groupPlan(src,t,opts) {
  assert(!opts.filter&&!opts.key,'分组学习不应指定明细筛选或主键');
  const plans=[];
  for(const f of src.names) {
    if(opts.group&&f!==opts.group) continue;
    const groups=new Map();
    for(const row of src.rows){
      const v=str(row[f]);
      if(!groups.has(v)) groups.set(v,[]);
      groups.get(v).push(row);
    }
    if(groups.has('')||groups.size<2||groups.size!==t.body.length||groups.size===src.rows.length) continue;
    for(const [j,name] of t.names.entries()){
      const labels=t.body.map(r=>str(r[j]));
      if(distinct(labels)!==labels.length||!labels.every(x=>groups.has(x))) continue;
      const columns=[];
      for(const [k,n] of t.names.entries()){
        if(k===j) {columns.push({name,op:'key',fields:[f]});continue;}
        const candidates=[{op:'count',fields:[]}];
        for(const field of src.names.filter(x=>x!==f&&!isId(x)&&!dateField(x))) {
          for(const op of ['sum','mean']) candidates.push({op,fields:[field]});
        }
        const found=candidates.filter(rule=>labels.every((x,i)=>same(aggregate(rule,groups.get(x)),t.body[i][k],rule.op)));
        if(found.length!==1) break;
        columns.push({name:n,...found[0]});
      }
      if(columns.length===t.names.length&&columns.length>=2) plans.push({mode:'group',columns});
    }
  }
  assert(plans.length===1,'无法唯一推断分组列或合计、计数、平均值。请增加有不同组大小的样本或指定 --group');
  return plans[0];
}

export function verify(c,sheets,t,{diagnose=true}={}) {
  const model=execute(c,sheets);
  const actual=model.transformed;
  assert(actual,'验证需要学习生成的流程');
  const expected=[t.names,...t.body];
  const examples=[];
  // A unit conflict removes the affected record from replay. Positional
  // mismatches after it may contain unrelated customers' rows.
  const positionsOnly=model.review.some(r=>r.unitIssues?.length);
  let errors=0,checked=0;
  for(let i=0;i<Math.max(actual.length,expected.length);i++) {
    const a=actual[i]??[],e=expected[i]??[];
    for(let j=0;j<Math.max(a.length,e.length);j++){
      const rule=c.learned.columns[j];
      const valid=j<a.length&&j<e.length&&(i===0?eq(a[j],e[j]):same(a[j],e[j],rule.op));
      checked++;
      if(!valid) {
        errors++;
        if(examples.length<8) examples.push(positionsOnly?{结果行:i+1,列号:j+1}:
          {结果行:i+1,列:t.names[j]??rule?.name,期望:e[j]??null,实际:a[j]??null});
      }
    }
  }
  const report={通过:!errors&&!model.stats.review,核对单元格:checked,差异单元格:errors,
    期望行数:t.body.length,结果行数:actual.length-1,待复核:model.stats.review,差异示例:examples};
  if(!report.通过&&diagnose)report.诊断=diagnoseVerification(c.learned,model,t,errors);
  return {model,report};
}

export function learn(sheets,targets,opts={}) {
  const src=sourceTable(sheets,opts.header),t=targetTable(targets,opts.targetHeader);
  assert(src.rows.length>=2,'至少需要两条原始明细');
  assert(t.body.length>=2,'样例太少，至少需要两条结果明细或两组汇总');
  const failures=[],success=[];
  const seen=new Set();
  const distinctRows=src.rows.filter(r=>{
    const key=JSON.stringify(src.names.map(k=>r[k]??''));
    if(seen.has(key)) return false;
    seen.add(key);return true;
  });
  const variants=[{rows:src.rows,duplicates:'none'}];
  if(distinctRows.length<src.rows.length&&distinctRows.length>=t.body.length)
    variants.push({rows:distinctRows,duplicates:'exact'});
  for(const variant of variants) {
    for(const build of opts.group?[groupPlan]:opts.key||opts.filter?[detailPlan]:[detailPlan,groupPlan]) {
      try {
        const plan=build({...src,rows:variant.rows},t,opts);
        const learned={schema:1,inputs:src.names,...plan};
        const c={version:1,title:'样例流程回放',duplicates:variant.duplicates,learned};
        if(opts.header!==undefined) c.header=src.header;
        if(opts.sourceSheet) c.sheets=[opts.sourceSheet];
        const model=execute(c,sheets);
        const body=model.transformed.slice(1);
        const expected=t.body.map(row=>row.map((v,j)=>{
          const op=plan.columns[j].op;
          return ['number','yuan','wan','fen','sum','count','mean',...binary].includes(op)?decimal(v):v;
        }));
        learned.sort=ordering(plan.columns,body,expected,opts.sort);
        const {report}=verify(c,sheets,t,{diagnose:false});
        assert(report.通过,'回放未通过，请检查列值、排序或空值');
        success.push({c,report,rawRows:src.rows.length,ignored:[src.ignored,t.ignored],formulas:t.formulas});
      } catch(e){failures.push(e.message);}
    }
  }
  assert(success.length,unique(failures).join('\n'));
  assert(success.length===1,'多种明细或分组规则均能重现样例，请明确 --key 或 --group，或补充样例');
  return success[0];
}
