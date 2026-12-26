import assert from 'node:assert/strict';

const local=['desk','history','undo','restore','repeat','tick','schedule'];
const learn=['evolve','versions','adopt','rollback','export-skill'];
export const v3=[...local,...learn,'collect','clean','combine','diff','lookup','reconcile','check','mask','index','ask','search','catalog','inbox'];
export const help3=[
  'desk [工作目录] [--open]    启动本机工作台',
  'clean 表格 新目录 [--trim 列名或*] [--dates 日期列 [--excel-dates]] [--dedupe] [--sheet 表名] [--header N] [--dry-run]',
  '清洗 XLSX 时，--excel-dates 仅转换所选列中可确认的 Excel 原生纯日期，需要 Python 3.10 或更高版本。含时间或格式不明的数字留待复核。',
  'combine 表1 [表2 ...] 新目录 [--by 拆分列] [--key 唯一列] [--sheet 表名] [--header N] [--dry-run]',
  'lookup 主表 参照表 新目录 --key 匹配列 --fields 补入列 [--right-key 参照匹配列] [--sheet 主表工作表] [--right-sheet 参照工作表] [--header N] [--right-header M] [--dry-run]',
  'diff 上期表 本期表 新目录 --key 匹配列 [--fields 比较列] [--sheet 上期工作表] [--right-sheet 本期工作表] [--header N] [--right-header M] [--dry-run]',
  'reconcile 订单表 回款表 新目录 --key 单号列 --amount 金额列 [--right-key 回款单号列] [--right-amount 回款金额列] [--sheet 订单工作表] [--right-sheet 回款工作表] [--header N] [--right-header M] [--dry-run]',
  'N、M 是原表中的表头行号，范围为 1 至 1048576。合并时所有表共用 N。双表操作的第二份表格单独使用 M，省略时按默认方式识别。',
  'inbox 收件目录 新目录 [--history 规则库目录] [--dry-run]',
  'collect 输出.xlsx 输入.csv [其他.tsv ...] [--dry-run]  每份表一个工作表，保留编号原文',
  'check 表格 新目录 [--sheet 表名] [--header N] [--key 键] [--required 必填列] [--previous 上期表 [--previous-sheet 上期工作表名] [--previous-header M]] [--threshold 百分比] [--dry-run]',
  'mask 表格 新目录 [--fields 额外遮盖列] [--sheet-fields 按页遮盖列JSON] [--sheet 表名] [--header N] [--dry-run]',
  '体检和脱敏的 N 为原表表头行号。仅体检可指定上期表头行号 M，省略时按上期表自身的默认位置读取。',
  'catalog [模板ID [文件 新目录]]',
  'index 输入目录 新库目录',
  'ask 库目录 问题    search 库目录 关键词',
  'evolve 规则库 原表 成品 [原表2 成品2] [--replace 样例序号] [--dry-run]',
  'versions 规则库    adopt 或 rollback 规则库 版本号 --confirm',
  'export-skill 规则库 新技能目录 [--confirm]',
  'history 工作目录    undo 或 restore 或 repeat 工作目录 任务编号',
  'schedule 工作目录 list|create|pause|enable|remove [编号] [daily|weekly|monthly] [HH:MM] [星期或日]',
  'schedule 工作目录 prepare-retry 计划编号    核对本次重试范围与确认码',
  'schedule 工作目录 retry 计划编号 --stamp 确认码 --confirm    手动重试，保持原排期',
  'tick 工作目录    检查当日到期计划',
  'workflow 方案.json 收件目录 新目录 [--preview | --checkpoint | --resume 上次输出目录]'];
// Keep the desk and workflow preflight in sync without loading the XLSX engine.
export function validateExcelDates(file,dates,step=''){
  const prefix=step?'步骤「'+step+'」':'';
  assert(typeof file==='string'&&/\.xlsx$/i.test(file),prefix+'转换 Excel 原生日期只支持 XLSX 文件。请更换原表或关闭此选项。');
  assert(typeof dates==='string'&&dates.trim(),prefix+'转换 Excel 原生日期前，请先指定日期列 dates。');
  const fields=dates.split(/[,，、]/).map(x=>x.trim());
  assert(fields.every(k=>k&&k!=='*')&&new Set(fields.map(k=>k.normalize('NFKC').toLowerCase())).size===fields.length,
    prefix+'请用逗号逐列指定日期列 dates，不能留空、重复或使用 *。');
}
export async function dispatch(cmd,args){
  if(local.includes(cmd))return (await import('./desk.mjs')).desk(cmd,args);
  if(learn.includes(cmd))return (await import('./evolve.mjs')).evolve(cmd,args);
  if(cmd==='collect')return (await import('./collect.mjs')).collect(args);
  if(cmd==='clean')return (await import('./clean.mjs')).clean(args);
  if(cmd==='combine')return (await import('./combine.mjs')).combine(args);
  if(cmd==='lookup')return (await import('./lookup.mjs')).lookup(args);
  if(cmd==='diff')return (await import('./diff.mjs')).diff(args);
  if(cmd==='reconcile')return (await import('./reconcile.mjs')).reconcile(args);
  if(cmd==='catalog')return (await import('./catalog.mjs')).catalog(args);
  if(cmd==='inbox')return (await import('./inbox.mjs')).inbox(args);
  if(['ask','index','search'].includes(cmd))return (await import('./library.mjs')).library(cmd,args);
  return (await import('./audit.mjs')).audit(cmd,args);
}
