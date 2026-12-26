import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {str,status,period,ok} from './core.mjs';

export function parseCsv(s,delimiter=',') {
  const data=[],lines=[];
  let row=[],v='',quoted=false,after=false,line=1,start=1;
  for(let i=0;i<s.length;i++) {
    const ch=s[i];
    if(quoted) {
      if(ch==='"') { if(s[i+1]==='"') {v+='"';i++;} else {quoted=false;after=true;} }
      else {v+=ch;if(ch==='\n'||ch==='\r'&&s[i+1]!=='\n') line++;}
    } else if(ch===delimiter) {row.push(v);v='';after=false;}
    else if(ch==='\n'||ch==='\r') {
      if(ch==='\r'&&s[i+1]==='\n') i++;
      row.push(v);data.push(row);lines.push(start);
      row=[];v='';after=false;start=++line;
    } else if(ch==='"'&&!v&&!after) quoted=true;
    else {assert(!after&&ch!=='"','CSV 引号格式错误，行 '+line);v+=ch;}
  }
  assert(!quoted,'CSV 引号未闭合');
  if(row.length||v||after){data.push([...row,v]);lines.push(start);}
  return {data,lines,start:1};
}

export function safeName(v) {
  let name=str(v).normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/^[. ]+|[. ]+$/g,'');
  if(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name='_'+name;
  return Array.from(name).slice(0,60).join('')||'数据';
}
export function decodeTable(bytes,name){
  // Excel's Unicode Text file is usually UTF-16LE. A declared encoding is
  // authoritative; a damaged file should not be reinterpreted as another charset.
  const mark=bytes.subarray(0,3).toString('hex');
  const declared=mark.startsWith('fffe')?'utf-16le':mark.startsWith('feff')?'utf-16be':mark==='efbbbf'?'utf-8':null;
  for(const encoding of declared?[declared]:['utf-8','gb18030']){
    try{return new TextDecoder(encoding,{fatal:true}).decode(bytes);}
    catch(e){if(e.code!=='ERR_ENCODING_INVALID_ENCODED_DATA')throw e;}
  }
  throw Error(name+' 文本编码异常，请先检查文件是否完整，再另存为 UTF-8');
}
export async function inputs(files,c,engine) {
  const sheets=[],names=new Set();
  for(const file of files) {
    const name=path.basename(file),ext=path.extname(file).toLowerCase();
    assert(!name.startsWith('~$')&&!names.has(name),'排除临时文件和同名文件 '+name);
    names.add(name);
    const bytes=await fs.readFile(file);
    let parts;
    if(ext==='.xlsx') {
      assert(engine,'XLSX 需要 Codex 表格运行环境');
      parts=await engine.read(bytes);
    } else {
      assert(['.csv','.tsv'].includes(ext),'支持 .xlsx、.csv 和 .tsv');
      const raw=decodeTable(bytes,name);
      parts=[{...parseCsv(raw,ext==='.tsv'?'\t':','),name:'文本'}];
    }
    const options=c.sources?.[name]??{};
    const selected=options.sheets??c.sheets??[];
    for(const k of selected) assert(parts.some(p=>p.name===k),name+' 缺少指定工作表 '+k);
    const valid=parts.filter(p=>(!selected.length||selected.includes(p.name))&&p.data.some(r=>r.some(x=>str(x))));
    assert(valid.length,name+' 没有选中的非空表');
    for(const p of valid) sheets.push({...p,options,source:name+' / '+p.name});
  }
  return sheets;
}

// Audit outputs have canonical field names and may merge different input
// layouts. Regenerate the unit trace against the final output headings.
function traceOutput(m,right,cols,headers,rows,seen){
  const sources=(m.sources??[]).filter(s=>s.side===(right?'右表':'主表'));
  const traces=new Map();
  for(const s of sources)for(const col of s.columns){
    if(col.unitTrace)traces.set(col.name,true);
  }
  if(!traces.size&&!rows.some(r=>r.inputUnits?.length))return;
  for(const s of sources)for(const col of s.columns){
    if(traces.has(col.name)&&!col.isUnitMarker)traces.set(col.name,false);
  }
  const output=cols.findIndex((k,i)=>traces.get(k)&&/^清洗_原单位(?:_\d+)?$/.test(headers[i+2]));
  for(const [i,k] of cols.entries()){
    if(!traces.has(k)||i===output)continue;
    // Keep a readable copy of previous lookup traces or mixed business
    // fields. Their old column names can no longer address this sheet.
    let name=headers[i+2]+'（原表记录）';
    while(seen.has(name.toLowerCase()))name+='_';
    headers[i+2]=name;seen.add(name.toLowerCase());
  }
  if(output<0){
    let key='清洗_原单位';
    for(let n=2;seen.has(key.toLowerCase());n++)key='清洗_原单位_'+n;
    headers.splice(-2,0,key);
  }
  const labels=new Map(cols.map((k,i)=>[k,headers[i+2]]));
  return (line,row)=>{
    const groups=new Map();
    for(const {field,unit} of row.inputUnits??[]){
      const kind=unit==='percentage'?'百分比':unit==='date1900'?'日期序号1900':
        unit==='date1904'?'日期序号1904':'时间或局部日期';
      if(!groups.has(kind))groups.set(kind,[]);
      groups.get(kind).push(labels.get(field));
    }
    const value=groups.size?JSON.stringify({办公搭子:'清洗/v1',...Object.fromEntries(groups)}):'';
    if(output<0)line.push(value);
    else line[output+2]=value;
  };
}
export function detail(m,rows=m.rows,right=false) {
  const {c}=m,cols=right?m.refNames:m.names;
  const headers=['处理状态','核对说明',...cols];
  const amounts=new Set(Object.keys(c.money??{}));
  if(!right)for(const k of c.join?.fields??[])if(Object.hasOwn(c.money??{},k))amounts.add('匹配_'+k);
  const hasAmounts=cols.some(k=>amounts.has(k));
  if(c.join) {
    headers.push('关联结果');
    if(!right&&c.join.mode!=='lookup') headers.push('左减右（元）');
  }
  if(!right&&c.date) headers.push('统计周期');
  if(hasAmounts) headers.push('原金额与单位');
  headers.push('来源表','原行号');
  // Reserve generated labels first. Workbook formulas locate the computed
  // period by name and must never bind to an old column from the input.
  const seen=new Set([...headers.slice(0,2),...headers.slice(cols.length+2)].map(k=>k.toLowerCase()));
  for(let i=2;i<cols.length+2;i++) {
    if(amounts.has(headers[i])) headers[i]+='（元）';
    while(seen.has(headers[i].toLowerCase())) headers[i]+='_';
    seen.add(headers[i].toLowerCase());
  }
  const trace=traceOutput(m,right,cols,headers,rows,seen);
  const body=rows.map(r=>{
    const line=[right?r.skip||(r.errors.length?'待复核':'参考行'):status(r),[...new Set(r.errors)].join('、'),...cols.map(k=>r.values[k]??null)];
    if(c.join) {line.push(r.match);if(!right&&c.join.mode!=='lookup') line.push(r.delta??null);}
    if(!right&&c.date) line.push(ok(r)?period(r.values[c.date],c.period):null);
    if(hasAmounts) line.push(r.raw.join('，'));
    trace?.(line,r);
    return [...line,r.source,r.line];
  });
  return [headers,...body];
}
function positions(list) {
  const items=list.slice(0,3).map(r=>r.source+' 第'+r.line+'行');
  if(list.length>3) items.push('等'+list.length+'行');
  return items.join('\n');
}
function recommendation(x) {
  const rows=[...x.primary,...x.reference];
  if(rows.some(r=>r.errors.includes('右表流水键重复'))) return '核实重复流水号，避免重复累计';
  if(x.match==='金额不符') return x.diff>0?'主表较多，核实漏记或分笔未齐':'右表较多，核实多记或退款';
  if(x.match==='仅左表') return '查找右表记录，确认期间和键值';
  if(x.match==='仅右表') return '核实主表是否漏单或已被筛除';
  if(x.match==='键重复') return '确认是一单多行还是编号重复';
  if(x.match==='缺匹配键') return '补齐匹配字段后重新核对';
  return '核实原始字段，修正后重跑';
}
export function tables(m) {
  const t={};
  const amounts=m.c.join && m.c.join.mode!=='lookup';
  const money=amounts?['主表金额（元）','右表合计（元）','左减右（元）']:[];
  const figures=x=>amounts?[x.leftAmount,x.rightAmount,x.diff]:[];
  if(m.pending.length) {
    t['差异清单']=[[...m.c.join.key,'异常类型',...money,'建议处理','原表问题','主表位置','右表位置'],
      ...m.pending.map(x=>{
        const errors=new Set([...x.primary,...x.reference].flatMap(r=>r.errors));
        errors.delete(x.match);
        return [...x.key,x.match,...figures(x),recommendation(x),[...errors].join('、'),
          positions(x.primary),positions(x.reference)];
      })];
  }
  t['合并明细']=detail(m);
  if(m.review.length) t['待复核']=detail(m,m.review);
  if(m.c.join) {
    t['关联核对']=[[...m.c.join.key,'左表行数','右表行数','关联结果',...money],
      ...m.matches.map(x=>[...x.key,x.left,x.right,x.match,...figures(x)])];
    t['右表明细']=detail(m,m.refs,true);
  }
  return t;
}
export function writeCsv(rows) {
  const escape=v=>{
    let s=String(v??'');
    if(typeof v==='string'&&/^[\s\uFEFF]*[=@+\-]/.test(s)) s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+rows.map(r=>r.map(escape).join(',')).join('\r\n')+'\r\n';
}
const periodName={day:'日报',week:'周报（周一开始）',month:'月报'};
export function narrative(m) {
  const {c,rows,stats:s,matches,groups,periods}=m;
  const money=Object.hasOwn(c.money??{},c.metric);
  const fmt=v=>v==null?'暂无':v.toLocaleString('zh-CN',{minimumFractionDigits:money?2:0,maximumFractionDigits:money?2:10})+(money?' 元':'');
  const lines=['# '+(c.title||'办公搭子数据报告'),'',
    '本次处理 '+rows.length+' 行，计入 '+s.accepted+' 行，待复核 '+s.review+' 行，排除 '+s.skipped+' 行。'];
  const heldUnits=rows.filter(r=>r.unitIssues?.length).length+(m.refs??[]).filter(r=>r.unitIssues?.length).length;
  if(heldUnits)lines.push('有 '+heldUnits+' 行原始单位与字段用途不符。以下结果只反映已计入的记录，核对原表及单位后请重新运行。');
  if(c.metric) lines.push('已计入的'+c.metric+'合计为 '+fmt(s.total)+'。');
  if(m.transformed) lines.push('处理结果包含 '+s.outputRows+' 行。按样例生成的成品与核对明细分开保存。');
  if(groups.length&&!heldUnits) lines.push('按'+c.group+'汇总，'+groups[0].key+'的'+c.metric+'最高，为 '+fmt(groups[0].total)+'。');
  if(matches.length) lines.push('关联键共 '+matches.length+' 组。'+Object.entries(matches.reduce((a,x)=>{a[x.match]=(a[x.match]??0)+1;return a;},{})).map(([k,v])=>k+' '+v+' 组').join('，')+'。');
  if(c.join?.mode==='sum'||c.join?.mode==='compare') lines.push('只把核对一致且通过其他检查的主表行计入统计。差额按主表金额减右表金额计算。');
  if(m.pending.length) {
    lines.push('','## 对账待办','',
      '「差异清单」包含 '+m.pending.length+' 项，按匹配键归组，缺键记录每行单列。');
    if(m.audit.分类.金额不符) {
      const amount=v=>v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+' 元';
      lines.push('在超出容差的可比记录中，主表较多 '+amount(m.audit.主表较多元)+'，右表较多 '+amount(m.audit.右表较多元)+'。两者分别统计，不包含缺单或无法核实的金额。');
      for(const item of m.pending.slice(0,3).filter(x=>x.match==='金额不符')) {
        lines.push('- '+item.key.join(' / ').replace(/[\r\n<>\[\]!*]/g,' ')+'，差额 '+amount(item.diff)+'。'+recommendation(item)+'。');
      }
    }
  }
  if(s.review) lines.push('请查阅「待复核」，按来源表和行号核实后重跑。');
  if(s.rightInvalid) lines.push('右表有 '+s.rightInvalid+' 行数据异常，其中缺少匹配键 '+s.rightMissing+' 行，流水键重复 '+s.rightDuplicates+' 行。请核对「右表明细」。');
  const section=(title,list)=>{
    if(list.length) lines.push('','## '+title,'',...list.map(x=>'- '+x.key+' 共 '+x.count+' 行，'+fmt(x.total)));
  };
  section(c.group+'排名',groups);
  section(periodName[c.period],periods);
  return lines.join('\n')+'\n';
}
