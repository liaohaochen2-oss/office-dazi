// Parse a closed subset of VBA into data. The runner accepts only that data,
// never an Office application, macro call, arbitrary expression or file path.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {decodeTable} from './io.mjs';
import {vbaModules} from './multi-vba.mjs';
import {loopCompiler,checkControl} from './multi-loop.mjs';
import {loopMachine,numericField} from './multi-loop-run.mjs';
import {money,product,amount,measure} from './multi-model.mjs';
import {compareValues} from './replay.mjs';

const unknown='不支持这条 VBA 指令或参数，已停止整段宏。请核对循环、分支、筛选、同行计算、填充和排序步骤';
const shapeError='宏流程结构或动作无效，请使用静态学习生成的原始流程';
function check(ok,message=unknown){if(!ok)throw Error(message);}
const location=(n,msg)=>'宏第 '+n+' 行：'+msg;
const safeText=(s,n=500)=>typeof s==='string'&&s.length>0&&s.length<=n&&s.trim()===s&&!/[\p{Cc}\p{Cf}]/u.test(s);
const integer=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
const col=n=>integer(n,0,99);
const ref=s=>typeof s==='string'&&/^[a-z]{1,2}$/i.test(s);
const validSheet=s=>s===null||safeText(s)&&!/[\\/:*?\[\]]/.test(s);
const literal=s=>safeText(s)&&!/[?*~]/.test(s)&&!/[<>=]/.test(s[0]);
const label=s=>safeText(s)&&!/^[-=+@]/.test(s.normalize('NFKC'));
const upper=s=>s?.toUpperCase();
function column(s){
  const n=ref(s)?[...upper(s)].reduce((x,c)=>x*26+c.charCodeAt(0)-64,0)-1:
    /^\d+$/.test(s)?Number(s)-1:NaN;
  check(col(n),'列位置无效，仅支持前 100 列');
  return n;
}
const ops={'+':'add','-':'sub','*':'mul','/':'div'};
const binary=t=>['add','sub','mul','div'].includes(t);

// Convert a same-row A1 / R1C1 arithmetic expression to bounded postfix data.
// Relative references resolve once at the target column, never at runtime.
function formula(text,style,dest){
  const msg='公式只支持同行列引用、两位以内小数、加减乘除和括号，不能引用其他行或调用函数';
  check(text.startsWith('=')&&text.length<=500,msg);
  const tokens=[],stack=[];
  let expect=true;
  for(let i=1;i<text.length;){
    if(/\s/.test(text[i])){i++;continue;}
    const c=text[i],rest=text.slice(i);
    if(expect&&c==='('){stack.push(c);i++;continue;}
    if(!expect&&c===')'){
      while(stack.length&&stack.at(-1)!=='(')tokens.push(ops[stack.pop()]);
      check(stack.pop()==='(',msg);i++;continue;
    }
    if(!expect&&Object.hasOwn(ops,c)){
      while(stack.length&&stack.at(-1)!=='('&&('*/'.includes(stack.at(-1))||'+-'.includes(c)))tokens.push(ops[stack.pop()]);
      stack.push(c);expect=true;i++;continue;
    }
    check(expect,msg);
    const num=/^[+-]?\d+(?:\.\d{1,2})?/.exec(rest);
    if(num){
      const n=money(num[0]);
      check(n!==null,msg);
      tokens.push(['number',n]);i+=num[0].length;
    }else{
      const m=style==='FORMULAR1C1'?/^R(?:\[0\])?C(?:\[([+-]?\d+)\]|(\d+))/i.exec(rest):/^\$?([A-Z]{1,2})2/i.exec(rest);
      check(m,msg);
      const k=style==='FORMULAR1C1'?(m[1]!=null?dest+Number(m[1]):column(m[2])):column(m[1]);
      check(col(k)&&k!==dest,'公式越界或循环引用了自身');
      tokens.push(['column',k]);i+=m[0].length;
    }
    expect=false;
  }
  check(!expect&&!stack.includes('('),msg);
  while(stack.length)tokens.push(ops[stack.pop()]);
  return tokens;
}
function validateExpr(expr,dest){
  check(Array.isArray(expr)&&expr.length<=63,shapeError);
  let depth=0,fields=0;
  for(const token of expr){
    if(binary(token)){check(depth>=2,shapeError);depth--;continue;}
    check(Array.isArray(token)&&token.length===2,shapeError);
    const [tag,n]=token;
    if(tag==='column'){check(col(n)&&n!==dest,shapeError);fields++;}
    else check(tag==='number'&&integer(n,-999999999999999,999999999999999),shapeError);
    depth++;
  }
  check(depth===1&&fields,'同行公式须引用至少一列有效数据');
}
function exact(v,keys){
  const names=keys.split(' ');
  check(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k)),shapeError);
}
function validateAction(a){
  check(a&&integer(a.line,1,50000)&&validSheet(a.sheet)&&col(a.column),shapeError);
  if(a.op==='header'){
    exact(a,'line op sheet column value');
    check(label(a.value),shapeError);
    return;
  }
  check(integer(a.end,0,1048576)&&a.end!==1&&(a.last===null||a.end===0&&col(a.last)),shapeError);
  if(a.op==='formula'){
    exact(a,'line op sheet column end last expr fill');
    check(a.fill===null||integer(a.fill,a.line+1,50000),shapeError);
    validateExpr(a.expr,a.column);
    return;
  }
  check(col(a.first)&&(a.width===null||col(a.width))&&a.column>=a.first&&(a.width===null||a.column<=a.width),shapeError);
  if(a.op==='filter'){
    exact(a,'line op sheet column end last first width value');
    check(literal(a.value),shapeError);
  }else{
    exact(a,'line op sheet column end last first width direction');
    check(a.op==='sort'&&a.first===0&&['asc','desc'].includes(a.direction),shapeError);
  }
}
export function checkMacro(plan){
  exact(plan,plan?.version===2?'kind version actions declarations':'kind version actions');
  check(plan.kind==='office-dazi-macro'&&[1,2].includes(plan.version)&&Array.isArray(plan.actions)&&integer(plan.actions.length,1,128),shapeError);
  if(plan.version===2)return checkControl(plan,validateAction,validSheet);
  let previous=0;
  for(const a of plan.actions){
    validateAction(a);
    check(a.line>previous,shapeError);
    previous=a.fill??a.line;
  }
}

// String literals may contain apostrophes, commas and doubled quotes. A
// colon is illegal except as part of :=, so a second command cannot hide.
function tokenize(line){
  const token=/(?:[\p{L}_][\p{L}\p{N}_]*|\d+(?:\.\d+)?|"(?:[^"]|"")*"|:=|<>|>=|<=|[()=.,&+*<>\/-])/uy;
  const words=[];
  for(let i=0;i<line.length;){
    if(line[i]==="'")break;
    if(/\s/.test(line[i])){i++;continue;}
    token.lastIndex=i;
    const m=token.exec(line);
    check(m);
    words.push(m[0]);i=token.lastIndex;
  }
  return words;
}
const quoted=s=>s?.startsWith('"');
const value=s=>quoted(s)?s.slice(1,-1).replaceAll('""','"'):s;
const identifier=s=>typeof s==='string'&&/^[\p{L}_][\p{L}\p{N}_]{0,127}$/u.test(s);
function readRange(text,dynamic){
  const m=/^\$?([a-z]{1,2})\$?([1-9]\d{0,6})(?::\$?([a-z]{1,2})\$?(\d{0,7}))?$/i.exec(text);
  check(m&&((m[4]==='')===dynamic),'仅支持明确的 A1 单元格、矩形范围或已确认的末行变量');
  const first=column(m[1]),width=m[3]?column(m[3]):first,start=Number(m[2]),end=dynamic?0:Number(m[4]??m[2]);
  check(first<=width&&(!end||start<=end&&end<=1048576));
  return {first,width,start,end};
}
function parseModule({name,code},plans){
  const lines=code.split(/\r\n?|\n/);
  check(lines.length<=50000,'宏源文件超过 5 万行，请提供精简的单段宏');
  let active=null,scope=null,selected=null,sub=false,closed=false,pending=[],start,number,proc,previous;
  const actions=[],variables=new Map(),loops=loopCompiler(column);
  function emit(op,attrs){
    const a={line:number,op,...attrs};
    validateAction(a);
    check(actions.length<128,'一段宏最多支持 128 步');
    actions.push(a);
  }
  function statement(words){
    let at=0;
    const peek=()=>upper(words[at]),take=()=>{check(at<words.length);return words[at++];};
    const eat=s=>peek()===s?(at++,true):false;
    const need=s=>check(eat(s));
    const done=()=>check(at===words.length);
    const string=()=>{const s=take();check(quoted(s));return value(s);};
    const numberToken=()=>{const s=take();check(/^\d+$/.test(s));return Number(s);};
    function sheet(){
      if(eat('.')){check(scope!==null);return scope;}
      if(eat('ACTIVESHEET')){need('.');return active;}
      if(eat('THISWORKBOOK')||eat('ACTIVEWORKBOOK'))need('.');
      if(eat('WORKSHEETS')||eat('SHEETS')){
        need('(');const s=string();need(')');check(validSheet(s));
        if(at<words.length)need('.');
        return s;
      }
      return active;
    }
    function range(s){
      let r,last=null;
      if(eat('RANGE')){
        need('(');const text=string(),dynamic=eat('&');
        if(dynamic){
          const item=variables.get(upper(take()));
          check(item&&item.sheet===s,'末行变量必须来自同一张表');
          last=item.column;
        }
        need(')');
        r=readRange(text,dynamic);
        if(peek()==='.'&&upper(words[at+1])==='CURRENTREGION'){
          at+=2;
          check(!r.first&&!r.width&&r.start===1&&r.end===1);
          r={first:0,width:null,start:1,end:0};
        }
      }else if(eat('CELLS')){
        if(eat('(')){
          const row=numberToken();need(',');const c=column(value(take()));need(')');
          r={first:c,width:c,start:row,end:row};
        }else r={first:0,width:null,start:1,end:0};
      }else if(eat('COLUMNS')){
        need('(');const text=value(take());need(')');
        const sides=text.split(':');check(sides.length<=2);
        r={first:column(sides[0]),width:column(sides.at(-1)),start:1,end:0,whole:true};
      }else if(eat('USEDRANGE'))r={first:0,width:null,start:1,end:0};
      else if(eat('SELECTION')||eat('ACTIVECELL')){
        check(selected,'未找到前面选中的单元格');
        if(upper(words[at-1])==='ACTIVECELL')check(selected.start===selected.end&&selected.first===selected.width);
        return selected;
      }else check(false);
      return {...r,sheet:s,last};
    }
    const getRange=()=>range(sheet());
    if(!sub&&eat('ATTRIBUTE')){
      check(!closed);
      const key=upper(take());need('=');
      if(['VB_NAME','VB_BASE','VB_DESCRIPTION'].includes(key))string();
      else{
        check(['VB_GLOBALNAMESPACE','VB_CREATABLE','VB_PREDECLAREDID','VB_EXPOSED','VB_TEMPLATEDERIVED','VB_CUSTOMIZABLE'].includes(key));
        check(eat('TRUE')||eat('FALSE'));
      }
      return done();
    }
    if(!sub&&eat('OPTION')){check(!closed);need('EXPLICIT');loops.requireDeclarations();return done();}
    if(!sub){
      check(!closed&&!plans.length,'只可学习一个明确的 Sub，请单独导出要学习的宏');
      if(peek()==='PUBLIC'||peek()==='PRIVATE')at++;
      need('SUB');
      proc=take();
      check(identifier(proc)&&!/^(?:auto_?(?:open|close|activate|deactivate)|workbook_|worksheet_|document_|userform_)/i.test(proc),
        '自动运行宏或事件处理程序不能学习');
      need('(');need(')');done();sub=true;return;
    }
    if(loops.active||['FOR','DO','DIM'].includes(peek())||identifier(words[0])&&words[1]==='='&&!words.some(w=>upper(w)==='XLUP')){
      loops.parse(words,number,{actions,scope,active,variables,previous});
      return;
    }
    // Excel's recorder stores its keyboard shortcut and description as
    // procedure attributes. Only these inert, quoted metadata forms are valid.
    if(eat('ATTRIBUTE')){
      need(upper(proc));need('.');
      if(eat('VB_PROCDATA')){need('.');need('VB_INVOKE_FUNC');}
      else need('VB_DESCRIPTION');
      need('=');string();return done();
    }
    if(eat('END')){
      if(eat('WITH')){check(scope!==null);scope=null;}
      else{need('SUB');check(scope===null);closed=true;sub=false;plans.push({actions,declarations:loops.declarations});}
      return done();
    }
    if(eat('WITH')){
      check(scope===null&&['THISWORKBOOK','ACTIVEWORKBOOK','WORKSHEETS','SHEETS'].includes(peek()));
      scope=sheet();check(scope!==null);return done();
    }
    if(identifier(words[0])&&words[1]==='='){
      const key=upper(take());need('=');
      const s=sheet();need('CELLS');need('(');
      if(peek()==='.')check(sheet()===s);
      need('ROWS');need('.');need('COUNT');need(',');
      const k=column(value(take()));need(')');need('.');need('END');need('(');need('XLUP');need(')');need('.');need('ROW');done();
      loops.lastRow(key);variables.set(key,{sheet:s,column:k});return;
    }
    const s=sheet();
    if(eat('ACTIVATE')||eat('SELECT')){
      check(s!==null);active=s;selected=null;return done();
    }
    const r=range(s);
    need('.');
    const op=upper(take());
    const {sheet:tab,first,width,start:row,end,last}=r;
    if(op==='SELECT'||op==='ACTIVATE'){selected=r;active=tab;return done();}
    if(['VALUE','VALUE2','FORMULA','FORMULAR1C1'].includes(op)){
      check(first===width);
      need('=');const text=string();done();
      if(row===1&&end===1){
        check(label(text),'列名必须是非空的普通文字');
        return emit('header',{sheet:tab,column:first,value:text});
      }
      check((row===2||r.whole)&&op.startsWith('FORMULA'),'仅支持从第 2 行开始的同行公式');
      return emit('formula',{sheet:tab,column:first,end,last,expr:formula(text,op,first),fill:null});
    }
    if(op==='FILLDOWN'||op==='AUTOFILL'){
      let target=r;
      if(op==='AUTOFILL'){
        need('DESTINATION');need(':=');target=getRange();
        if(eat(',')){need('TYPE');need(':=');need('XLFILLDEFAULT');}
      }
      done();
      const prev=actions.at(-1);
      check(prev?.op==='formula'&&prev.end===2&&prev.fill===null&&prev.sheet===tab&&prev.column===first&&
        first===width&&row===2&&target.sheet===tab&&target.first===first&&target.width===first&&target.start===2&&
        (op==='FILLDOWN'||end===2),'填充必须紧跟第 2 行的单列公式，且起点、列和工作表须一致');
      prev.end=target.end;prev.last=target.last;prev.fill=number;
      validateAction(prev);return;
    }
    check((op==='AUTOFILTER'||op==='SORT')&&row===1&&end!==1);
    const args=new Map();
    do{
      const key=upper(take());need(':=');check(!args.has(key));
      let val;
      if(op==='AUTOFILTER'&&key==='FIELD')val=numberToken();
      else if(op==='AUTOFILTER'&&key==='CRITERIA1'){
        val=quoted(words[at])?string():String(numberToken());
        val=val.replace(/^=/,'');
        check(literal(val),'AutoFilter 只支持单项等值条件，不支持通配符或比较范围');
      }else if(op==='SORT'&&key==='KEY1'){
        const dest=getRange();
        check(dest.sheet===tab&&dest.first===dest.width);
        val=dest.first;
      }else if(op==='SORT'&&['HEADER','ORDER1'].includes(key))val=upper(take());
      else check(false);
      args.set(key,val);
    }while(eat(','));
    done();
    const common={sheet:tab,first,width,end,last};
    if(op==='AUTOFILTER'){
      check(args.size===2&&args.get('FIELD')>0);
      return emit('filter',{...common,column:first+args.get('FIELD')-1,value:args.get('CRITERIA1')});
    }
    check(args.get('HEADER')==='XLYES'&&['XLASCENDING','XLDESCENDING'].includes(args.get('ORDER1')),
      '单键排序需要指定 Header:=xlYes 和 Order1:=xlAscending 或 xlDescending');
    emit('sort',{...common,column:args.get('KEY1'),direction:args.get('ORDER1')==='XLASCENDING'?'asc':'desc'});
  }
  try{
    for(const [i,line] of lines.entries()){
      if(!pending.length)start=i+1;
      number=start;
      check(line.length<=4096&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(line),'宏语句过长或含异常控制字符');
      if(!pending.length&&/^\s*rem(?:\s|$)/i.test(line))continue;
      const tokens=tokenize(line);
      check(pending.length+tokens.length<=256,'单条宏指令过长');
      pending.push(...tokens);
      if(pending.at(-1)==='_'){pending.pop();check(pending.length);continue;}
      if(pending.length){statement(pending);previous=number;}
      pending=[];
    }
    check(!sub&&!pending.length,'宏缺少 End Sub 或续行不完整');
  }catch(e){throw Error('「'+name+'」'+location(number,e.message),{cause:e});}
}

export async function readMacro(file){
  check(typeof file==='string'&&/\.(bas|xlsm)$/i.test(file)&&!path.basename(file).startsWith('~$'),'请选择一个 BAS 或 XLSM 宏文件');
  const bas=/\.bas$/i.test(file),stat=await fs.lstat(file,{bigint:true});
  check(stat.isFile()&&stat.size>0&&stat.size<=(bas?2:64)*1024*1024,'请选择非空的普通宏文件，BAS 最大 2 MiB，XLSM 最大 64 MiB');
  const fd=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  const verify=now=>check(now.isFile()&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>stat[k]===now[k]),'宏文件读取期间已变化，请重新选择');
  let bytes;
  try{
    verify(await fd.stat({bigint:true}));
    bytes=Buffer.alloc(Number(stat.size));
    let at=0;
    while(at<bytes.length){
      const {bytesRead}=await fd.read(bytes,at,bytes.length-at,at);
      check(bytesRead,'宏文件读取不完整');at+=bytesRead;
    }
    verify(await fd.stat({bigint:true}));verify(await fs.lstat(file,{bigint:true}));
  }finally{await fd.close();}
  const modules=bas?[{name:path.basename(file),code:decodeTable(bytes,path.basename(file))}]:vbaModules(bytes);
  const plans=[];
  for(const mod of modules)parseModule(mod,plans);
  check(plans.length===1&&plans[0].actions.length,'未找到唯一且包含可复用动作的 Sub');
  const {actions,declarations}=plans[0];
  const control=actions.some(a=>['loop','each','initialize'].includes(a.op));
  const plan={kind:'office-dazi-macro',version:control?2:1,actions,...(control?{declarations}:{})};
  checkMacro(plan);
  return plan;
}

function findSource(sources,sheet){
  const key=s=>upper(s.normalize('NFC'));
  if(sheet===null){
    check(sources.length===1,'宏没有指定工作表，多张原表时请明确写出 Worksheets("表名")');
    return sources[0];
  }
  const matches=sources.filter(s=>{
    const name=s.name.includes(' / ')?s.name.slice(s.name.lastIndexOf(' / ')+3):s.name.replace(/\.(csv|tsv)$/i,'');
    return key(name)===key(sheet);
  });
  check(matches.length===1,'找不到唯一的宏工作表「'+sheet+'」，请核对工作表或 CSV 文件名');
  return matches[0];
}
const symbol={add:'+',sub:'−',mul:'×',div:'÷'};
// References use the post-macro schema. Only an exact multiplication of
// two input columns can be folded into a product during inference.
export function macroFields(plan,sources){
  const computed=new Map();
  if(!plan)return computed;
  checkMacro(plan);
  for(const a of plan.actions)if(a.op==='formula'){
    const i=sources.indexOf(findSource(sources,a.sheet));
    if(!numericField(sources[i].headers[a.column]))continue;
    const offset=sources.slice(0,i).reduce((n,t)=>n+t.headers.length,0);
    const [x,y,op]=a.expr;
    computed.set(offset+a.column,a.expr.length===3&&op==='mul'&&x[0]==='column'&&y[0]==='column'?
      [offset+x[1],offset+y[1]]:null);
  }
  for(const a of plan.actions)if(a.op==='loop'||a.op==='each'){
    const s=findSource(sources,a.sheet),i=sources.indexOf(s);
    const offset=sources.slice(0,i).reduce((n,t)=>n+t.headers.length,0);
    const destinations=new Set(),nonNumeric=new Set();
    const types=new Map(plan.declarations);
    const numeric=k=>{
      const name=s.headers[k];
      return name&&numericField(name)&&
        s.rows.every(r=>money(r[k])!==null&&!/^0\d/.test(r[k]));
    };
    function collect(node){
      if(node.op==='write'&&typeof node.column==='number'){
        destinations.add(node.column);
        const end=node.expr.at(-1);
        const isNumber=Array.isArray(end)?
          end[0]==='number'||end[0]==='var'&&['LONG','INTEGER','DOUBLE','CURRENCY','SINGLE'].includes(types.get(end[1]))||
          end[0]==='cell'&&typeof end[1]==='number'&&numeric(end[1]):
          ['add','sub','mul','div','mod','neg','pos'].includes(end);
        if(!isNumber)nonNumeric.add(node.column);
      }else if(node.op==='if')for(const branch of node.parts)branch.body.forEach(collect);
      else if(node.body)node.body.forEach(collect);
    }
    collect(a);
    for(const k of destinations)if(!nonNumeric.has(k)&&numeric(k))computed.set(offset+k,null);
  }
  return computed;
}
function calculate(expr,row,where){
  const values=[];
  for(const token of expr){
    if(binary(token)){
      const b=values.pop(),a=values.pop();
      const n=token==='add'?a+b:token==='sub'?a-b:product(a,b,token);
      check(integer(n,-999999999999999,999999999999999),where+' 的公式除数为零或结果超出支持精度');
      values.push(n);
    }else{
      const [tag,k]=token,n=tag==='number'?k:money(row[k]);
      check(n!==null,where+' 第 '+(k+1)+' 列应为非空且最多两位小数的数值');
      values.push(n);
    }
  }
  return amount(values[0]);
}
function expressionText(expr,headers){
  const parts=[];
  for(const token of expr){
    if(binary(token)){
      const b=parts.pop(),a=parts.pop();
      parts.push('（'+a+' '+symbol[token]+' '+b+'）');
    }else parts.push(token[0]==='column'?'「'+headers[token[1]]+'」':amount(token[1]));
  }
  return parts[0];
}
function sourceCopy(t){
  check(t&&safeText(t.name)&&Array.isArray(t.headers)&&integer(t.headers.length,1,100)&&
    t.headers.every(k=>safeText(k))&&new Set(t.headers).size===t.headers.length&&
    Array.isArray(t.rows)&&integer(t.rows.length,1,100000)&&t.rows.every(r=>Array.isArray(r)&&
      r.length===t.headers.length&&r.every(v=>typeof v==='string')),'宏需要有效的原表表头和明细');
  const lines=t.lines??t.rows.map((_,i)=>i+2);
  check(Array.isArray(lines)&&lines.length===t.rows.length&&lines.every(i=>integer(i,1,Number.MAX_SAFE_INTEGER)),'原表行号与明细不符');
  return {...t,headers:[...t.headers],lines:[...lines],rows:t.rows.map(r=>[...r])};
}
export function runMacro(plan,inputs){
  checkMacro(plan);
  check(Array.isArray(inputs)&&integer(inputs.length,1,6),'宏需要 1 至 6 张有效原表');
  const sources=inputs.map(sourceCopy),steps=[],filters=new Map(),pending=new Map(),formulas=new Map();
  const machine=plan.version===2?loopMachine(plan):null;
  let excluded=0,budget=40000000;
  for(const a of plan.actions){
    try{
      if(a.op==='initialize'){steps.push(machine.initialize(a));continue;}
      const s=findSource(sources,a.sheet),{headers,rows,lines}=s,c=a.column;
      budget-=rows.length*(a.expr?.length??1);
      check(budget>=0,'本批宏计算量较大，请分批处理');
      const note=text=>steps.push('宏第 '+a.line+' 行，表「'+s.name+'」'+text);
      check((s.header??1)===1&&!s.ignored,'宏按单元格位置处理，请在副本中仅保留首行列名和连续明细');
      if(!pending.has(s)){
        pending.set(s,new Set());
        filters.set(s,new Map());
        formulas.set(s,new Set());
      }
      const blanks=pending.get(s),computed=formulas.get(s),conditions=filters.get(s);
      if(a.op==='loop'||a.op==='each'){
        steps.push(...machine.run(a,s,{blanks,conditions,computed}));
        continue;
      }
      if(a.op==='header'){
        check(c<=headers.length&&!headers.some((name,j)=>j!==c&&name===a.value),'表头位置不连续或列名重复');
        if(c===headers.length){
          for(const r of rows)r.push('');
          blanks.add(c);
        }
        headers[c]=a.value;
        note('第 '+(c+1)+' 列表头设为「'+a.value+'」');
        continue;
      }
      check(c<headers.length,'列位置超出表头范围，新增公式列请先设置第 1 行列名');
      check(!a.end||a.end>=rows.length+1,'宏指定的范围未覆盖全部明细，请核实末行或使用动态末行');
      check(a.last===null||a.last<headers.length&&rows.at(-1)[a.last].trim(),'宏用于确定末行的列不存在或末行为空');
      const name='「'+headers[c]+'」';
      if(a.op==='formula'){
        check(!computed.has(c)&&!computed.has('loop'+c)&&!conditions.has(c)&&!computed.has('sort'+c),'同一列重复计算或先筛选排序再覆盖该列，无法安全复跑');
        for(const token of a.expr)if(token[0]==='column'){
          const k=token[1];
          check(k<headers.length&&!blanks.has(k)&&measure(headers[k]),'公式引用了未就绪的列、编号、日期或比例');
          check(!computed.has('input'+c),'公式将覆盖早先计算所依据的列');
          computed.add('input'+k);
        }
        for(const [i,row] of rows.entries())row[c]=calculate(a.expr,row,'「'+s.name+'」原第 '+lines[i]+' 行');
        blanks.delete(c);computed.add(c);
        note(name+' = '+expressionText(a.expr,headers)+'，'+(a.fill?'按第 '+a.fill+' 行指令向下填充':'逐行计算')+' '+rows.length+' 行，乘除按两位小数四舍五入');
        continue;
      }
      check((a.width===null||a.width<headers.length)&&!blanks.has(c),'宏范围超出当前原表或引用了尚未填充的列');
      if(a.op==='filter'){
        check(!conditions.has(c),'同一列重复筛选，无法确认最终条件');
        conditions.set(c,a.value);
        note('筛选'+name+'等于「'+a.value+'」的可见明细');
      }else{
        check(a.width===null||a.width===headers.length-1,'排序须覆盖所有数据列，避免行错位');
        const numeric=measure(headers[c])&&rows.every(r=>money(r[c])!==null&&!/^0\d/.test(r[c]));
        const order=rows.map((_,i)=>i).sort((i,j)=>compareValues(rows[i][c],rows[j][c],numeric?'number':'text')*(a.direction==='asc'?1:-1));
        s.rows=order.map(i=>rows[i]);s.lines=order.map(i=>lines[i]);
        computed.add('sort'+c);
        note('按'+name+'以'+(numeric?'数值':'文本')+(a.direction==='asc'?'升序':'降序')+'排列');
      }
    }catch(e){throw Error(location(a.line,e.message),{cause:e});}
  }
  // AutoFilter changes visibility, not the physical range addressed by later
  // formulas. Project visible rows only after all the supported actions.
  for(const [s,conditions] of filters){
    check(!pending.get(s).size,'宏在「'+s.name+'」只添加了列名，未提供对应的计算');
    if(!conditions.size)continue;
    const keep=[];
    for(const [i,row] of s.rows.entries()){
      let visible=true;
      for(const [c,v] of conditions)if(upper(row[c])!==upper(v)){visible=false;break;}
      if(visible)keep.push(i);
    }
    check(keep.length,'宏筛选后「'+s.name+'」没有可用明细，请核对筛选值或数据期间');
    const skipped=s.rows.length-keep.length;
    excluded+=skipped;
    steps.push('「'+s.name+'」宏筛选保留 '+keep.length+' 行，排除 '+skipped+' 行');
    s.rows=keep.map(i=>s.rows[i]);s.lines=keep.map(i=>s.lines[i]);
  }
  return {sources,steps,excluded};
}
