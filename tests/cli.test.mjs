import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../',import.meta.url));
function cli(...args){
  return spawnSync(process.execPath,['scripts/dazi.mjs',...args],{cwd,encoding:'utf8',env:{...process.env,DAZI_PREVIEW:''}});
}
const temporary=async fn=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'office-dazi-test-'));
  try{await fn(s=>path.join(home,s));}
  finally{await fs.rm(home,{recursive:true,force:true});}
};
test('命令行 CSV 演示、预检、重跑与冲突保护',()=>temporary(async p=>{
  const x=cli('demo',p('本期'),'--csv');
  assert.equal(x.status,0,x.stderr);
  assert.equal(JSON.parse(x.stdout).total,53600.5);
  assert.equal(cli('demo',p('本期'),'--csv').status,1);
  const args=['run',p('本期/流程.json'),p('下期'),'examples/beijing.csv','examples/chengdu.csv','--right','examples/payments.csv','--csv'];
  assert.equal(cli(...args,'--dry-run').status,0);
  await assert.rejects(fs.access(p('下期')));
  assert.equal(cli(...args).status,0);
  assert.deepEqual(await fs.readFile(p('下期/核验.json')),await fs.readFile(p('本期/核验.json')));
  assert.equal((await fs.readdir(p('下期/分表'))).length,2);
  assert.deepEqual(await fs.readFile(p('下期/归档/销售-001-beijing.csv')),await fs.readFile(path.join(cwd,'examples/beijing.csv')));
}));
test('Excel 汇总、分表回读、模板填报与原型兼容',{skip:!process.env.DAZI_XLSX},()=>temporary(async p=>{
  const call=(...args)=>{const x=cli(...args);assert.equal(x.status,0,x.stderr);return x.stdout;};
  call('demo',p('月报'));
  const split=p('月报/分表/001-北京.xlsx');
  assert.match(call('inspect',split),/原行号/);
  await fs.writeFile(p('template.json'),JSON.stringify({version:1,template:{sheet:'明细',cells:{Q1:'title',Q2:'accepted'}}}));
  call('run',p('template.json'),p('再导入'),split,'--template',split);
  await fs.access(p('再导入/模板填报.xlsx'));
  assert.equal((await fs.readdir(p('月报/分表'))).length,2);
  call('demo',p('旧版.xlsx'));
}));
