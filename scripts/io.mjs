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
      else {v+=ch;if(ch==='\n') line++;}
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
      let raw;
      try {raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
      catch {raw=new TextDecoder('gb18030',{fatal:true}).decode(bytes);}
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

export function detail(m,rows=m.rows,right=false) {
  const {c}=m,cols=right?m.refNames:m.names;
  const headers=['处理状态','核对说明',...cols];
  const hasAmounts=cols.some(k=>Object.hasOwn(c.money??{},k));
  if(c.join) {
    headers.push('关联结果');
    if(!right&&c.join.mode!=='lookup') headers.push('左减右（元）');
  }
  if(!right&&c.date) headers.push('统计周期');
  if(hasAmounts) headers.push('原金额与单位');
  headers.push('来源表','原行号');
  const seen=new Set();
  for(let i=0;i<headers.length;i++) {
    if(Object.hasOwn(c.money??{},headers[i])&&i>=2&&i<cols.length+2) headers[i]+='（元）';
    while(seen.has(headers[i].toLowerCase())) headers[i]+='_';
    seen.add(headers[i].toLowerCase());
  }
  const body=rows.map(r=>{
    const line=[right?r.skip||(r.errors.length?'待复核':'参考行'):status(r),[...new Set(r.errors)].join('、'),...cols.map(k=>r.values[k]??null)];
    if(c.join) {line.push(r.match);if(!right&&c.join.mode!=='lookup') line.push(r.delta??null);}
    if(!right&&c.date) line.push(ok(r)?period(r.values[c.date],c.period):null);
    if(hasAmounts) line.push(r.raw.join('，'));
    return [...line,r.source,r.line];
  });
  return [headers,...body];
}
export function tables(m) {
  const t={'合并明细':detail(m)};
  if(m.review.length) t['待复核']=detail(m,m.review);
  if(m.c.join) {
    t['关联核对']=[[...m.c.join.key,'左表行数','右表行数','关联结果',...(m.c.join.mode==='lookup'?[]:['左减右（元）'])],
      ...m.matches.map(x=>[...x.key,x.left,x.right,x.match,...(m.c.join.mode==='lookup'?[]:[x.diff])])];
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
  if(c.metric) lines.push('已计入的'+c.metric+'合计为 '+fmt(s.total)+'。');
  if(groups.length) lines.push('按'+c.group+'汇总，'+groups[0].key+'的'+c.metric+'最高，为 '+fmt(groups[0].total)+'。');
  if(matches.length) lines.push('关联键共 '+matches.length+' 组。'+Object.entries(matches.reduce((a,x)=>{a[x.match]=(a[x.match]??0)+1;return a;},{})).map(([k,v])=>k+' '+v+' 组').join('，')+'。');
  if(c.join?.mode==='sum'||c.join?.mode==='compare') lines.push('只把核对一致且通过其他检查的主表行计入统计。差额按主表金额减右表金额计算。');
  if(s.review) lines.push('请查阅「待复核」，按来源表和行号核实后重跑。');
  if(s.rightInvalid) lines.push('右表有 '+s.rightInvalid+' 行数据异常，其中缺少匹配键 '+s.rightMissing+' 行，流水键重复 '+s.rightDuplicates+' 行。请核对「右表明细」。');
  const section=(title,list)=>{
    if(list.length) lines.push('','## '+title,'',...list.map(x=>'- '+x.key+' 共 '+x.count+' 行，'+fmt(x.total)));
  };
  section(c.group+'排名',groups);
  section(periodName[c.period],periods);
  return lines.join('\n')+'\n';
}
