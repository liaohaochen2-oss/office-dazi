// Only typed records produced by the parser and accepted by checkControl
// reach this runner. It has no access to the macro source or file system.
import {money,product,amount,measure} from './multi-model.mjs';

const symbol={add:'+',sub:'−',mul:'×',div:'÷',mod:'取余',and:'且',or:'或',
  gt:'>',gte:'≥',lt:'<',lte:'≤',eq:'=',neq:'≠',not:'非',neg:'−',pos:'+'};
const bool=v=>typeof v==='boolean';
const cell=v=>v!==null&&typeof v==='object';
const str=v=>cell(v)?v.raw:typeof v==='number'?amount(v):bool(v)?v?'TRUE':'FALSE':v;
export const numericField=h=>measure(h)&&!/状态|标记|类型|类别|名称|姓名|渠道|部门|编码|编号|代码|号码|单号/.test(h);
function check(ok,msg){if(!ok)throw Error(msg);}
function safe(n){
  check(Number.isSafeInteger(n)&&Math.abs(n)<1e15,'金额超出精度、除数为零或表达式无效');
  return n;
}
function num(v){
  if(typeof v==='number')return v;
  check(cell(v)&&numericField(v.name),'只有数值列和数值变量可参与算术运算，编号、日期、类别和比例请先核实');
  const n=money(v.raw);
  check(n!==null,'「'+v.name+'」需要非空且最多两位小数的数值');
  return n;
}
function truth(v){check(bool(v),'分支条件需要布尔值或明确的比较式');return v;}
function comparison(a,b,op){
  let x=a,y=b;
  if(typeof a==='number'||typeof b==='number'||cell(a)&&cell(b)&&numericField(a.name)&&numericField(b.name)&&
    money(a.raw)!==null&&money(b.raw)!==null&&!/^0\d/.test(a.raw)&&!/^0\d/.test(b.raw)){
    x=num(a);y=num(b);
  }else if(bool(a)||bool(b)){
    x=truth(a);y=truth(b);
  }else{
    x=str(a);y=str(b);
    check(op==='eq'||op==='neq','文本条件仅支持相等或不等，大小比较请使用数值');
  }
  return op==='eq'?x===y:op==='neq'?x!==y:op==='gt'?x>y:op==='gte'?x>=y:op==='lt'?x<y:x<=y;
}
function binary(op,a,b){
  if(op==='and'||op==='or'){
    const x=truth(a),y=truth(b);
    return op==='and'?x&&y:x||y;
  }
  if(['eq','neq','lt','gt','lte','gte'].includes(op))return comparison(a,b,op);
  const x=num(a),y=num(b);
  if(op==='mod'){
    check(x%100===0&&y%100===0&&y!==0,'取余需要整数及非零除数');
    return x%y;
  }
  return safe(op==='add'?x+y:op==='sub'?x-y:product(x,y,op));
}
function cast(type,v){
  if(type==='VARIANT')return v;
  if(type==='STRING')return str(v);
  if(type==='BOOLEAN')return truth(v);
  const n=num(v);
  if(type==='LONG'||type==='INTEGER'){
    const max=type==='LONG'?2147483648:32768;
    check(n%100===0&&n/100>=-max&&n/100<max,'整数变量超出范围或含有小数');
  }
  return n;
}
function output(v){
  const s=str(v);
  check(typeof s==='string'&&s.length<=32767&&!/[\p{Cc}\p{Cf}]/u.test(s)&&
    (!/^\s*[=+@-]/.test(s.normalize('NFKC'))||money(s)!==null),'写入内容疑似公式、含控制字符或超出单元格长度，已停止处理');
  return s;
}
function exprText(tokens,field){
  const parts=[];
  for(const t of tokens){
    if(Array.isArray(t)){
      const [tag,v]=t;
      parts.push(tag==='cell'?field(v):tag==='text'?'「'+v+'」':tag==='number'?amount(v):tag==='boolean'?v?'真':'假':
        tag==='row'?v+' 所在行':v);
    }else if(['not','pos','neg'].includes(t))parts.push(symbol[t]+parts.pop());
    else{
      const b=parts.pop(),a=parts.pop();
      parts.push('（'+a+' '+symbol[t]+' '+b+'）');
    }
  }
  return parts[0];
}
function explain(root,s,counts){
  const field=k=>typeof k==='string'?'第 '+k+' 列':'「'+s.headers[k]+'」';
  const term=b=>Array.isArray(b)?b[0]==='last'?field(b[1])+'末行':b[1]:String(b);
  const hits=a=>counts.get(a)??0;
  const steps=[];
  function line(n,text){steps.push('宏第 '+n+' 行，'+text);}
  function visit(a,inner){
    if(a.op==='loop'||a.op==='each'){
      const subject=inner?'内层循环':'表「'+s.name+'」'+(a.op==='each'?'逐格循环 '+field(a.column):'循环');
      const asColumn=inner&&a.body.some(child=>child.column===a.name||
        child.expr?.some(t=>t[0]==='cell'&&t[1]===a.name));
      let labels='';
      if(asColumn&&Number.isInteger(a.from)&&Number.isInteger(a.to)&&Math.max(a.from,a.to)<=s.headers.length){
        const n=Math.floor((a.to-a.from)/a.step)+1;
        if(n>0&&n<=8)labels='，涉及'+Array.from({length:n},(_,i)=>field(a.from-1+i*a.step)).join('、');
      }
      line(a.line,subject+' '+a.name+' 从 '+term(a.from)+' 到 '+term(a.to)+'，步长 '+(a.step??1)+labels+'，执行 '+hits(a)+' 次');
      for(const child of a.body)visit(child,true);
    }else if(a.op==='if'){
      for(const [i,b] of a.parts.entries()){
        line(b.line,(b.test?(i?'否则如果 ':'如果 ')+exprText(b.test,field):'否则')+'，命中 '+hits(b)+' 次');
        for(const child of b.body)visit(child,true);
      }
    }else line(a.line,(a.op==='write'?field(a.column):a.name)+' 取 '+exprText(a.expr,field)+'，赋值 '+hits(a)+' 次');
  }
  visit(root,false);
  return steps;
}
export function loopMachine(plan){
  const types=new Map(plan.declarations),values=new Map();
  for(const [k,t] of types)if(t!=='VARIANT'&&t!=='RANGE')values.set(k,t==='STRING'?'':t==='BOOLEAN'?false:0);
  let work=20000000,remaining=1000000;
  function spend(n){
    work-=n;
    check(work>=0,'循环动作和表达式超过 2000 万步，请分批处理');
  }
  function get(key){
    check(values.has(key),'变量「'+key+'」在本分支尚未赋值');
    return values.get(key);
  }
  function index(key){
    const n=num(get(key))/100;
    check(Number.isInteger(n),'循环边界或列号应为整数');
    return n;
  }
  function evaluate(expr,read){
    spend(expr.length);
    const stack=[];
    for(const t of expr){
      if(Array.isArray(t)){
        const [tag,v]=t;
        stack.push(tag==='cell'?read(v):tag==='var'||tag==='row'?get(v):v);
      }else if(t==='not')stack.push(!truth(stack.pop()));
      else if(t==='neg'||t==='pos')stack.push((t==='neg'?-1:1)*num(stack.pop()));
      else{
        const b=stack.pop();
        stack.push(binary(t,stack.pop(),b));
      }
    }
    return stack[0];
  }
  function initialize(a){
    values.set(a.name,cast(types.get(a.name),evaluate(a.expr)));
    return '宏第 '+a.line+' 行，'+a.name+' 初始值为 '+exprText(a.expr);
  }
  function run(root,s,{blanks,conditions,computed}){
    const counts=new Map(),written=new Set(),{headers,rows,lines}=s;
    let row=-1,line=root.line;
    const hit=a=>counts.set(a,(counts.get(a)??0)+1);
    function column(k){
      const i=typeof k==='string'?index(k)-1:k;
      check(i>=0&&i<headers.length,'列号超出当前原表范围，新增列请先在第 1 行设置列名');
      return i;
    }
    function writable(i){
      check(!conditions.has(i)&&!computed.has('sort'+i)&&!computed.has('input'+i)&&!computed.has(i),
        '循环不能覆盖已筛选、排序的键或前面公式涉及的列');
      return i;
    }
    // Check every branch against the schema, including unreachable branches.
    function scan(a){
      line=a.line;
      if(a.op==='loop'||a.op==='each'){
        if(a.op==='each')column(a.column);
        for(const v of [a.from,a.to])if(Array.isArray(v)&&v[0]==='last')column(v[1]);
        for(const child of a.body)scan(child);
      }else if(a.op==='if'){
        for(const b of a.parts){
          line=b.line;
          if(b.test)inspect(b.test);
          for(const child of b.body)scan(child);
        }
      }else{
        if(a.op==='write'&&typeof a.column==='number')writable(column(a.column));
        inspect(a.expr);
      }
    }
    function inspect(tokens){
      for(const t of tokens)if(t[0]==='cell'&&typeof t[1]==='number')column(t[1]);
    }
    function bound(v){
      if(typeof v==='number')return v;
      if(v[0]==='var')return index(v[1]);
      const k=column(v[1]);
      check(rows.at(-1)[k].trim(),'确定末行的列「'+headers[k]+'」在最后一行为空，请核对数据范围');
      return rows.length+1;
    }
    function read(k){
      const i=column(k);
      return {name:headers[i],raw:rows[row][i]};
    }
    function execute(a){
      line=a.line;
      spend(1);
      if(a.op==='loop'||a.op==='each'){
        const outer=root===a,from=bound(a.from),to=bound(a.to),step=a.step??1;
        const min=outer?2:1,max=outer?rows.length+1:100001;
        check(from>=min&&from<=max&&to>=min&&to<=max,'循环边界超出'+(outer?'现有明细行':'内层计数范围'));
        const n=Math.max(0,Math.floor((to-from)/step)+1);
        check(n>0,'循环范围与步长方向不一致，未处理任何行');
        remaining-=n;
        check(remaining>=0,'本批循环超过 100 万次，请缩小范围或分批处理');
        for(let i=0;i<n;i++){
          line=a.line;
          const k=from+i*step;
          if(outer)row=k-2;
          values.set(a.name,a.op==='each'?k*100:cast(types.get(a.name),k*100));
          hit(a);
          for(const child of a.body)execute(child);
        }
        values.delete(a.name);
      }else if(a.op==='if'){
        for(const b of a.parts){
          line=b.line;
          if(b.test!==null&&!truth(evaluate(b.test,read)))continue;
          hit(b);
          for(const child of b.body)execute(child);
          break;
        }
      }else{
        const v=evaluate(a.expr,read);
        if(a.op==='write'){
          const k=writable(column(a.column));
          rows[row][k]=output(v);
          written.add(k);blanks.delete(k);
        }else values.set(a.name,cast(types.get(a.name),v));
        hit(a);
      }
    }
    try{
      scan(root);execute(root);
    }catch(e){
      throw Error('循环指令第 '+line+' 行'+(row<0?'':'，原表第 '+lines[row]+' 行')+'，'+e.message,{cause:e});
    }
    for(const i of written)computed.add('loop'+i);
    return explain(root,s,counts);
  }
  return {initialize,run};
}
