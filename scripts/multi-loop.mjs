// A finite language for row transformations. Expressions contain only typed
// literals, scalar slots, same-row fields and a fixed list of operators.
import {money} from './multi-model.mjs';

const invalid='循环或分支结构无效，请核对宏或重新学习';
const syntax='循环内仅支持变量、同行读写、有限循环和分行的条件判断';
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
const upper=s=>s?.toUpperCase();
const name=s=>typeof s==='string'&&/^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(s)&&upper(s)===s&&
  !/^(FOR|EACH|NEXT|IF|THEN|ELSE|ELSEIF|END|TO|STEP|IN|DO|LOOP|WHILE|UNTIL|EXIT|MOD|NOT|AND|OR|TRUE|FALSE|CELLS|ROWS|RANGE|APPLICATION|SHELL|CALL|CREATEOBJECT|EVAL|EXECUTE|CONSTRUCTOR|PROTOTYPE|__PROTO__)$/.test(s);
const text=s=>typeof s==='string'&&s.length<=500&&!/[\p{Cc}\p{Cf}]/u.test(s)&&
  (!/^\s*[=+@-]/.test(s.normalize('NFKC'))||money(s)!==null);
const field=n=>integer(n,0,99);
const types=['LONG','INTEGER','DOUBLE','CURRENCY','SINGLE','STRING','VARIANT','BOOLEAN','RANGE'];
const binary=new Set(['add','sub','mul','div','eq','neq','gt','lt','gte','lte','and','or','mod']);
const unary=new Set(['not','neg','pos']);
const numeric=new Set(['LONG','INTEGER','VARIANT']);
const list=(v,max=128)=>Array.isArray(v)&&v.length>0&&v.length<=max;
const maxDepth=8;
function ensure(ok,msg=invalid){if(!ok)throw Error(msg);}
function shape(item,names){
  const keys=names.split(' ');
  ensure(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).length===keys.length&&keys.every(k=>Object.hasOwn(item,k)));
}
function literal(s){
  ensure(s?.startsWith('"'),syntax);
  return s.slice(1,-1).replaceAll('""','"');
}
function cursor(words){
  let pos=0;
  const peek=()=>upper(words[pos]),take=()=>{ensure(pos<words.length,syntax);return words[pos++];};
  const eat=s=>peek()===s?(pos++,true):false;
  const need=s=>ensure(eat(s),syntax);
  return {peek,take,eat,need,more:()=>pos<words.length,done:()=>ensure(pos===words.length,syntax)};
}
const operator=new Map([
  ['OR',[1,'or']],['AND',[2,'and']],['=',[4,'eq']],['<>',[4,'neq']],['<',[4,'lt']],['<=',[4,'lte']],
  ['>',[4,'gt']],['>=',[4,'gte']],['+',[5,'add']],['-',[5,'sub']],['MOD',[6,'mod']],['*',[7,'mul']],['/',[7,'div']]
]);

export function loopCompiler(column){
  const declarations=new Map(),stack=[];
  let explicit=false;
  function variable(key,type){
    ensure(name(key),'变量名无效或与保留字冲突');
    if(!declarations.has(key)){
      ensure(!explicit,'Option Explicit 要求先用 Dim 声明循环所用变量');
      declarations.set(key,type);
    }
    ensure(declarations.size<=64,'单段宏最多支持 64 个变量');
    return key;
  }
  function parse(words,line,context){
    const {actions,scope,active,variables}=context;
    const {peek,take,eat,need,done,more}=cursor(words);
    const err='循环和分支最多嵌套 8 层';
    const root=stack[0]?.node,tab=root?.sheet??scope??active;
    const current=()=>stack.at(-1);
    const add=item=>{
      const list=current()?.body??actions;
      ensure(list.length<128,'单个循环体或宏的动作超过 128 步');
      list.push(item);
    };
    const open=node=>{
      ensure(stack.length<maxDepth,err);add(node);
      stack.push({node,body:node.op==='if'?node.parts[0].body:node.body});
    };
    if(!stack.length&&eat('DIM')){
      do{
        const key=upper(take()),type=eat('AS')?upper(take()):'VARIANT';
        ensure(name(key)&&types.includes(type)&&!declarations.has(key)&&declarations.size<64,'请核对 Dim 变量名、类型和重复声明');
        declarations.set(key,type);
      }while(eat(','));
      done();return;
    }
    function prefix(){
      if(eat('.')){ensure(scope!==null&&tab===scope,'循环必须在同一张工作表内读写');}
      else if(eat('ACTIVESHEET')){need('.');ensure(active===tab,syntax);}
    }
    function bound(){
      if(peek()==='.'||peek()==='CELLS'||peek()==='ACTIVESHEET'){
        prefix();need('CELLS');need('(');prefix();need('ROWS');need('.');need('COUNT');need(',');
        const side=take();
        ensure(side.startsWith('"')||/^\d+$/.test(side),'确定末行请使用列号或引号内的列字母');
        const k=column(side.startsWith('"')?literal(side):side);
        need(')');need('.');need('END');need('(');need('XLUP');need(')');need('.');need('ROW');
        return ['last',k];
      }
      const s=take(),key=upper(s);
      if(/^\d+$/.test(s)){
        ensure(integer(Number(s),1,100001),'循环边界须为 1 至 100001 的整数');
        return Number(s);
      }
      if(variables.has(key)){
        const info=variables.get(key);
        ensure(info.sheet===tab,'末行变量必须来自循环所在的表');
        return ['last',info.column];
      }
      ensure(name(key)&&declarations.has(key),'循环边界需要常量、已赋值的整数变量或末行变量');
      return ['var',key];
    }
    // Recognize only the canonical finite counter form. The saved plan
    // contains no arbitrary while condition, backward jump or guard script.
    if(eat('DO')){
      ensure(!root,'Do While 只支持最外层的逐行计数循环');
      need('WHILE');
      const key=upper(take()),init=actions.at(-1);
      ensure(init?.op==='initialize'&&init.line===context.previous&&init.name===key&&numeric.has(declarations.get(key))&&
        init.expr.length===1&&init.expr[0][0]==='number'&&integer(init.expr[0][1]/100,2,100001),
        'Do While 前一条语句须将同一计数变量设为明细起始行号');
      need('<=');
      ensure(variables.has(peek())||/^\d+$/.test(peek()),'Do While 上限只允许末行变量或固定行号');
      const to=bound();
      done();actions.pop();
      open({line,op:'loop',name:key,from:init.expr[0][1]/100,to,step:1,sheet:tab,body:[]});
      current().counted=true;
      return;
    }
    if(current()?.counted){
      const f=current();
      if(f.increment){
        ensure(eat('LOOP')&&!more(),'计数变量加一之后必须直接结束 Loop');
        f.node.end=line;stack.pop();return;
      }
      ensure(peek()!=='LOOP'&&peek()!=='NEXT','Do While 须在 Loop 前无条件将计数变量加一');
      if(eat(f.node.name)){
        need('=');need(f.node.name);need('+');need('1');done();
        f.increment=true;return;
      }
    }
    if(eat('FOR')){
      const each=eat('EACH'),key=variable(upper(take()),each?'RANGE':'LONG');
      ensure(!variables.has(key)&&!stack.some(f=>f.node.name===key),'循环变量重复或占用了末行变量');
      let node;
      if(each){
        ensure(!root,'For Each 仅支持顶层的连续单列区域');
        need('IN');prefix();need('RANGE');need('(');
        const m=/^\$?([a-z]{1,2})\$?(\d+):\$?([a-z]{1,2})\$?(\d*)$/i.exec(literal(take()));
        ensure(m&&upper(m[1])===upper(m[3]),'For Each 只支持单列连续区域');
        let to;
        if(m[4])to=Number(m[4]);
        else{need('&');to=bound();}
        need(')');if(eat('.'))need('CELLS');
        node={line,op:'each',name:key,from:Number(m[2]),to,column:column(m[1]),body:[]};
      }else{
        need('=');
        const from=bound();need('TO');const to=bound();
        let step=1;
        if(eat('STEP')){
          const sign=eat('-')?-1:1;
          if(sign===1)eat('+');
          const s=take();
          ensure(/^\d+$/.test(s)&&integer(Number(s),1,100000),'循环步长必须是非零整数，绝对值不超过 100000');
          step=sign*Number(s);
        }
        node={line,op:'loop',name:key,from,to,step,body:[]};
      }
      if(!root)node.sheet=tab;
      done();open(node);return;
    }
    if(eat('NEXT')){
      const node=current()?.node;
      ensure(node&&node.op!=='if'&&(!more()||upper(take())===node.name),'Next 与当前 For 不匹配或缺少 End If');
      done();node.end=line;stack.pop();return;
    }
    if(eat('END')){
      need('IF');done();ensure(current()?.node.op==='if','End If 与 If 不匹配，或尚未结束 For');
      current().node.end=line;stack.pop();return;
    }
    function cell(){
      ensure(root,syntax);
      if(root.op==='each'&&eat(root.name)){
        need('.');
        if(eat('ROW'))return ['row',root.name];
        ensure(eat('VALUE')||eat('VALUE2'),syntax);
        return ['cell',root.column];
      }
      prefix();need('CELLS');need('(');
      ensure(eat(root.name),'循环内的单元格只能引用当前明细行');
      if(root.op==='each'){need('.');need('ROW');}
      need(',');
      const s=take();
      const k=s.startsWith('"')?column(literal(s)):/^\d+$/.test(s)?column(s):upper(s);
      ensure(field(k)||stack.slice(1).some(f=>f.node.name===k),'动态列号必须是内层 For 的计数变量');
      need(')');
      if(eat('.'))ensure(eat('VALUE')||eat('VALUE2'),syntax);
      return ['cell',k];
    }
    function expression(){
      const tokens=[];
      function part(min=1,n=0){
        ensure(n<24,'表达式括号或运算层数过多');
        if(eat('(')){part(1,n+1);need(')');}
        else if(eat('NOT')){part(3,n+1);tokens.push('not');}
        else if(peek()==='-'||peek()==='+'){
          const op=take()==='-'?'neg':'pos';part(8,n+1);tokens.push(op);
        }else if(peek()==='.'||peek()==='CELLS'||peek()==='ACTIVESHEET'||root?.op==='each'&&peek()===root.name)tokens.push(cell());
        else{
          const s=take(),key=upper(s);
          if(s.startsWith('"')){
            const value=literal(s);
            ensure(text(value),'文本常量过长、含控制字符或疑似表格公式');
            tokens.push(['text',value]);
          }
          else if(key==='TRUE'||key==='FALSE')tokens.push(['boolean',key==='TRUE']);
          else if(/^\d/.test(s)){
            const n=money(s);ensure(n!==null,'常量须为最多两位小数的数值');tokens.push(['number',n]);
          }else{
            ensure(name(key)&&declarations.has(key)&&!variables.has(key),'表达式包含未声明的变量或不支持的调用');
            tokens.push(['var',key]);
          }
        }
        while(operator.has(peek())&&operator.get(peek())[0]>=min){
          const [p,op]=operator.get(upper(take()));part(p+1,n+1);tokens.push(op);
        }
      }
      part();ensure(tokens.length<=63,'单条表达式超过 63 个操作或取值');
      return tokens;
    }
    if(eat('IF')){
      ensure(root,'If 必须位于逐行循环内');
      const test=expression();need('THEN');done();
      open({line,op:'if',parts:[{line,test,body:[]}]});return;
    }
    if(peek()==='ELSEIF'||peek()==='ELSE'){
      const frame=current();
      ensure(frame?.node.op==='if'&&frame.node.parts.at(-1).test!==null,'分支缺少 If，或 Else 后还有条件');
      const moreTests=upper(take())==='ELSEIF',test=moreTests?expression():null;
      if(moreTests)need('THEN');
      done();frame.body=[];
      ensure(frame.node.parts.length<16,'一个 If 最多支持 16 个分支');
      frame.node.parts.push({line,test,body:frame.body});return;
    }
    if(peek()==='.'||peek()==='ACTIVESHEET'||peek()==='CELLS'||root?.op==='each'&&peek()===root.name){
      const [kind,k]=cell();
      ensure(kind==='cell','不能修改循环的行号');need('=');
      const expr=expression();done();add({line,op:'write',column:k,expr});return;
    }
    const key=variable(upper(take()),'VARIANT');
    ensure(!variables.has(key)&&!stack.some(f=>f.node.name===key),'不能改写循环变量或末行变量');
    need('=');
    const expr=expression();done();add({line,op:root?'set':'initialize',name:key,expr});
  }
  return {
    parse,
    get active(){return stack.length>0;},
    get declarations(){return [...declarations];},
    requireDeclarations(){explicit=true;},
    lastRow(key){
      ensure(name(key)&&(!explicit||declarations.has(key)),'请先用 Dim 声明有效的末行变量');
      ensure(!declarations.has(key)||numeric.has(declarations.get(key)),'末行变量要求使用整数类型');
    }
  };
}

// Revalidate deserialized actions in full, including branches that this batch
// never enters. Row indices are implicit, and column slots can only reference
// a currently active, bounded inner counter.
export function checkControl(plan,classic,sheet){
  ensure(list(plan.declarations,64));
  const slots=new Map();
  for(const d of plan.declarations){
    ensure(Array.isArray(d)&&d.length===2&&name(d[0])&&types.includes(d[1])&&!slots.has(d[0]));
    slots.set(d[0],d[1]);
  }
  let count=0,previous=0,writes=0;
  const loopNames=[],assigned=new Set(),counters=new Map();
  function position(line){
    ensure(integer(line,previous+1,50000));
    previous=line;
  }
  function scalar(key){
    ensure(slots.has(key)&&slots.get(key)!=='RANGE'&&!loopNames.includes(key));
  }
  function limit(value,outer){
    if(integer(value,outer?2:1,100001))return;
    ensure(Array.isArray(value)&&value.length===2);
    if(value[0]==='last')ensure(field(value[1]));
    else ensure(value[0]==='var'&&numeric.has(slots.get(value[1]))&&assigned.has(value[1]));
  }
  function column(k){
    if(field(k))return;
    ensure(loopNames.slice(1).includes(k));
    const {from,to}=counters.get(k);
    for(const bound of [from,to])ensure(typeof bound!=='number'||bound<=100,'内层列循环越界，列号必须在 1 到 100 之间');
  }
  function expr(tokens){
    ensure(list(tokens,63));
    let n=0;
    for(const t of tokens){
      if(binary.has(t)){ensure(n>=2);n--;continue;}
      if(unary.has(t)){ensure(n>=1);continue;}
      ensure(Array.isArray(t)&&t.length===2);
      const [key,v]=t;
      if(key==='number')ensure(integer(v,-999999999999999,999999999999999));
      else if(key==='text')ensure(text(v));
      else if(key==='boolean')ensure(typeof v==='boolean');
      else if(key==='cell'){ensure(loopNames.length);column(v);}
      else if(key==='row')ensure(v===loopNames[0]&&slots.get(v)==='RANGE');
      else if(key==='var')ensure(slots.has(v)&&slots.get(v)!=='RANGE'&&(slots.get(v)!=='VARIANT'||assigned.has(v)||loopNames.includes(v)));
      else ensure(false);
      n++;
    }
    ensure(n===1);
  }
  function visit(a,depth){
    ensure(depth<=maxDepth&&++count<=256);
    position(a?.line);
    if(a.op==='loop'||a.op==='each'){
      const outer=depth===0;
      shape(a,'op line end name from to body '+(a.op==='each'?'column':'step')+(outer?' sheet':''));
      ensure(!outer||sheet(a.sheet));
      ensure(!loopNames.includes(a.name)&&list(a.body));
      if(a.op==='each'){
        ensure(outer&&field(a.column)&&slots.get(a.name)==='RANGE');
      }else ensure(numeric.has(slots.get(a.name))&&integer(a.step,-100000,100000)&&a.step!==0);
      limit(a.from,outer);limit(a.to,outer);
      loopNames.push(a.name);counters.set(a.name,a);
      for(const child of a.body)visit(child,depth+1);
      loopNames.pop();counters.delete(a.name);position(a.end);
    }else if(a.op==='if'){
      shape(a,'op line end parts');ensure(depth>0&&list(a.parts,16));
      for(const [i,b] of a.parts.entries()){
        shape(b,'line test body');
        if(i===0)ensure(b.line===a.line);else position(b.line);
        if(b.test===null)ensure(i>0&&i===a.parts.length-1);else expr(b.test);
        ensure(list(b.body));
        for(const child of b.body)visit(child,depth+1);
      }
      position(a.end);
    }else if(a.op==='write'){
      shape(a,'op line column expr');ensure(depth>0);column(a.column);expr(a.expr);writes++;
    }else if(a.op==='set'||a.op==='initialize'){
      shape(a,'op line name expr');ensure((depth===0)===(a.op==='initialize'));
      scalar(a.name);expr(a.expr);assigned.add(a.name);
    }else{
      ensure(depth===0);classic(a);
      if(a.fill!==undefined&&a.fill!==null)position(a.fill);
    }
  }
  try{for(const a of plan.actions)visit(a,0);}
  catch(e){
    if(!previous)throw e;
    throw Error('宏第 '+previous+' 行，'+e.message,{cause:e});
  }
  ensure(writes>0,'循环须包含至少一次同行单元格赋值');
}
