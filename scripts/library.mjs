// The executable and mode are fixed. Questions travel only as UTF-8 data.
import {spawn} from 'node:child_process';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pythonBin} from './platform.mjs';

function run(job){
  return new Promise((resolve,reject)=>{
    const script=fileURLToPath(new URL('./library.py',import.meta.url));
    const cli=spawn(pythonBin(),['-I','-B','-X','utf8',script],{windowsHide:true});
    cli.once('error',e=>reject(Error('请检查 DAZI_PYTHON 或安装含 SQLite 的 Python 3.10+。'+e.message)));
    const stdout=[],stderr=[];
    let length=0;
    cli.stdout.on('data',b=>{
      length+=b.length;
      if(length>32*1024*1024){cli.kill();reject(Error('结果太大，请缩小范围或降低 --limit'));}
      else stdout.push(b);
    });
    cli.stderr.on('data',b=>stderr.push(b));
    cli.once('close',code=>{
      if(code)return reject(Error(Buffer.concat(stderr).toString('utf8').trim().slice(-900)||'本地查询异常'));
      try{resolve(JSON.parse(Buffer.concat(stdout).toString('utf8')));}
      catch{reject(Error('未收到有效查询结果，请检查 Python 环境'));}
    });
    cli.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e);});
    cli.stdin.end(JSON.stringify(job));
  });
}

export async function library(cmd,args){
  assert(['index','ask','search'].includes(cmd),'不支持的库操作');
  const val={type:'string'},flag={type:'boolean'};
  const common={file:val,sheet:val,limit:val};
  const options=cmd==='index'?{}:cmd==='search'?common:{
    ...common,'as-of':val,from:val,to:val,date:val,group:val,value:val,
    where:{...val,multiple:true},all:flag
  };
  const {values:o,positionals:p}=parseArgs({args,options,allowPositionals:true});
  if(cmd==='index'){
    assert(p.length===2,'index 输入目录 新库目录');
    return run({cmd,source:path.resolve(p[0]),output:path.resolve(p.at(-1))});
  }
  assert(p.length===2&&p[1].trim()&&p[1].length<=500,cmd+' 库目录 问题或关键词');
  const limit=Number(o.limit??20);
  assert(Number.isInteger(limit)&&limit>=1&&limit<=100,'--limit 为 1 至 100 的整数');
  return run({cmd,folder:path.resolve(p[0]),question:p[1].trim(),...o,limit});
}
