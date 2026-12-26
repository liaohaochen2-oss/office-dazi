// This fixed runner is copied into a stand-alone skill. It has no parent
// project dependency and treats rule.json and input data as inert data.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {inputs,writeCsv} from './io.mjs';
import {loadArtifact} from './platform.mjs';
import {readBusinessWorkbook} from './workbook.mjs';
import {execute} from './replay.mjs';
import {headerRow} from './header.mjs';

async function exportXlsx(rows){
  const {Workbook,SpreadsheetFile}=await loadArtifact();
  const book=Workbook.create();
  const tab=book.worksheets.add('处理结果');
  const height=rows.length,width=rows[0].length;
  const safe=rows.map(r=>r.map(v=>typeof v==='string'&&v.startsWith('=')?"'"+v:v));
  const region=tab.getRangeByIndexes(0,0,height,width);
  region.values=safe;
  region.format.rowHeight=23;
  const head=tab.getRangeByIndexes(0,0,1,width);
  head.format.fill='#D8EFEB';
  head.format.font.bold=true;
  for(let j=0;j<width;j++){
    const widest=rows.slice(0,120).reduce((n,r)=>Math.max(n,String(r[j]??'').length*2+4),14);
    tab.getCell(0,j).format.columnWidth=Math.min(52,widest);
  }
  if(height>15)tab.freezePanes.freezeRows(1);
  const blob=await SpreadsheetFile.exportXlsx(book);
  const saved=await SpreadsheetFile.importXlsx(blob.data),r=saved.worksheets.getItemAt(0).getRangeByIndexes(0,0,height,width);
  const values=r.values;
  assert(!r.formulas.some(row=>row.some(Boolean)),'导出出现意外公式');
  assert(rows.every((row,i)=>row.every((v,j)=>v===values[i][j]||safe[i][j]===values[i][j]||
    (v===''&&values[i][j]==null)||typeof v==='number'&&Math.abs(v-values[i][j])<1e-8)),'成品数值回读失败');
  return blob.data;
}
async function rule(){
  let c;
  try{c=JSON.parse(await fs.readFile(new URL('../workflows/rule.json',import.meta.url),'utf8'));}
  catch{throw Error('找不到完整的 workflows/rule.json，请检查技能目录，必要时重新导出。');}
  assert(c?.learned,'请先检查技能规则');
  assert(headerRow(c.header)===c.header,'规则中的表头行号格式错误，请重新导出技能。');
  return c;
}
function replay(c,tables,text){
  try{return execute(c,tables);}
  catch(e){
    // A mistaken heading can contain personal data. Avoid echoing a list of
    // unexpected cells when the user needs a location and a corrective step.
    const msg=e.message;
    if(/(?:补列|清洗)单位记录/.test(msg))throw e;
    if(!/表头|列映射重复|未学习的字段|学习时的字段/.test(msg))throw e;
    const line=c.header?'规则指定原表第 '+c.header+' 行。':'请核对自动识别的表头行。';
    const earlier=msg.match(/第 \d+ 行疑似已有表头或明细/);
    let reason='原表表头无法确认。';
    if(earlier)reason=earlier[0]+'，已停止以免跳过数据。';
    else if(/跨行/.test(msg))reason='所选行不存在或位于跨行单元格内。';
    else if(/空行/.test(msg))reason='所选表头是空行。';
    else if(/列映射重复/.test(msg))reason='表头有重复字段。';
    else if(/未学习的字段|学习时的字段/.test(msg))reason='原表字段与已学规则不一致。';
    const count=text?'引号内的换行也占行，请按原始文本核对。':'请按工作表左侧的行号核对。';
    throw Error(reason+line+count+'如表头位置或字段已变，请重新学习、核验并导出技能。');
  }
}
async function main(){
  const flag={type:'boolean'};
  const usage='用法 node scripts/run.mjs 原始表 新目录 [--dry-run] [--xlsx]';
  let options;
  try{options=parseArgs({allowPositionals:true,options:{'dry-run':flag,xlsx:flag}});}
  catch{throw Error(usage+'。表头位置由已学规则决定，请勿临时覆盖。');}
  const {values:o,positionals:f}=options;
  assert(f.length===2,usage);
  const c=await rule();
  const engine={read:async bytes=>readBusinessWorkbook(bytes,(await loadArtifact()).SpreadsheetFile)};
  const tables=await inputs([f[0]],c,engine);
  assert.equal(tables.length,1,'输入须为一张非空表。请核对规则中指定的工作表名。');
  const m=replay(c,tables,!/\.xlsx$/i.test(f[0])),dir=path.resolve(f[1]),ready=!m.stats.review;
  const audit={...m.stats,ready,header:m.sources[0].header};
  if(m.sources[0].nativeDates)audit.nativeDates=m.sources[0].nativeDates;
  const unitReview=m.review.filter(row=>row.unitIssues?.length).length;
  if(unitReview){
    audit.unitReview=unitReview;
    audit.unitNote=unitReview+' 行的原始单位需要核对。请检查百分比、时间和日期格式，确认业务单位后在副本中修正，再重新运行。';
  }
  const result={output:dir,dryRun:!!o['dry-run'],...audit};
  if(!ready)process.exitCode=2;
  if(o['dry-run'])return result;
  const dest=ready?(o.xlsx?'处理结果.xlsx':'处理结果.csv'):'待复核.csv';
  const data=ready?(o.xlsx?await exportXlsx(m.transformed):writeCsv(m.transformed)):
    writeCsv([['原行号','原因'],...m.review.map(r=>[r.line,r.errors.join('、')])]);
  await fs.mkdir(path.dirname(dir),{recursive:true});
  try{await fs.mkdir(dir,{mode:0o700});}
  catch(e){if(e.code==='EEXIST')throw Error('输出目录已存在，请选择新目录，已有文件不会覆盖。');throw e;}
  const put=(name,bytes)=>fs.writeFile(path.join(dir,name),bytes,{flag:'wx',mode:0o600});
  await put(dest,data);
  await put('核验.json',JSON.stringify(audit,null,2)+'\n');
  return result;
}
try{console.log(JSON.stringify(await main()));}
catch(e){console.error('表格处理失败，'+e.message);process.exitCode=1;}
