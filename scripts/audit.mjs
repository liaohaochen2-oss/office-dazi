import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pythonBin} from './platform.mjs';
import {headerRow} from './header.mjs';

const previousHint='只有体检 check 选择了 --previous 上期表，才能使用 --previous-header 上期表头行或 --previous-sheet 上期工作表名。';
const usage=cmd=>cmd+' 表格 新目录 [--sheet 表名] [--header 表头行号] '+
  (cmd==='check'?'[--key 匹配列] [--required 必填列] [--previous 上期表 [--previous-sheet 上期工作表名] [--previous-header 上期表头行号]] [--threshold 百分比]':'[--fields 额外遮盖列] [--sheet-fields 按页遮盖列JSON]')+' [--dry-run]';

function run(job){
  const r=spawnSync(pythonBin(),['-I','-B','-X','utf8',fileURLToPath(new URL('./audit.py',import.meta.url))],
    {encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,input:JSON.stringify(job)});
  if(r.error?.code==='ENOBUFS')throw Error('结果摘要过大，请用 --sheet 指定一张工作表，或把表格拆成较小的副本后再检查。');
  if(r.error)throw Error('请检查 Python 3.10+ 或 DAZI_PYTHON。'+r.error.message);
  if(r.status!==0)throw Error(r.stderr.trim().split('\n').at(-1)||'表格处理未完成');
  return JSON.parse(r.stdout);
}

export async function auditColumns(cmd,file,{header,showRows=false,sheet}={}){
  assert(['check','mask'].includes(cmd),'请选择表格体检或数据脱敏。');
  assert(typeof file==='string'&&file.trim(),'请先选择表格。');
  assert(typeof showRows==='boolean','请明确是否查看前几行。');
  assert(sheet===undefined||typeof sheet==='string','请填写工作表名称。');
  const job={cmd,file:path.resolve(file),inspect:true,showRows};
  if(sheet?.trim())job.sheet=sheet;
  if(header!==undefined&&!(typeof header==='string'&&!header.trim()))job.header=headerRow(header);
  return run(job);
}

export async function audit(cmd,args){
  assert(['check','mask'].includes(cmd),'请选择表格体检或数据脱敏。');
  const val={type:'string'};
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,tokens:true,options:{
      sheet:val,header:val,'dry-run':{type:'boolean'},
      ...(cmd==='mask'?{fields:val,'sheet-fields':val}:{key:val,required:val,previous:val,'previous-header':val,'previous-sheet':val,threshold:val})
    }});
  }catch(e){
    if(cmd==='check'&&args.some(arg=>/^--sheet-fields(?:=|$)/.test(arg)))throw Error('--sheet-fields 仅用于脱敏 mask，请从体检参数中移除。');
    if(cmd==='mask'&&args.some(arg=>/^--previous(?:-header|-sheet)?(?:=|$)/.test(arg)))throw Error(previousHint);
    if(e.code==='ERR_PARSE_ARGS_INVALID_OPTION_VALUE'&&/--(?:previous-)?header/.test(e.message)){
      throw Error('表头行请填写 1 至 1048576 的整数。'+usage(cmd));
    }
    throw Error('参数不完整或选项拼写有误。'+usage(cmd));
  }
  const {values:o,positionals:p,tokens}=parsed,seen=new Set();
  for(const {kind,name} of tokens){
    if(kind!=='option')continue;
    assert(!seen.has(name),'--'+name+' 重复，请只填写一次。');
    seen.add(name);
  }
  assert(p.length===2&&p.every(x=>x.trim()),usage(cmd));
  for(const [key,value] of Object.entries(o)){
    if(key==='header'||key==='previous-header'){
      try{o[key]=headerRow(value);}
      catch(e){throw Error((key==='previous-header'?'上期':'')+e.message);}
    }else if(typeof value==='string')assert(value.trim(),'--'+key+' 不能为空，请填写或移除此选项。');
  }
  assert(!(o['previous-header']||o['previous-sheet'])||o.previous,previousHint);
  if(o['sheet-fields']!==undefined)assert(Buffer.byteLength(o['sheet-fields'])<=65536,'--sheet-fields 超过 64 KiB，请减少按页选择的列。');
  if(o.previous)o.previous=path.resolve(o.previous);
  return run({cmd,file:path.resolve(p[0]),output:path.resolve(p[1]),...o});
}
