import assert from 'node:assert/strict';
import {dateISO} from './core.mjs';

// Workflow plans, new multi-select forms and saved single-list jobs all use
// these checks. The optional prior ledger is always the last source in a stamp.
export function taskInputs(q){
  const hasMany=Object.hasOwn(q,'files');
  if(hasMany)assert(!Object.hasOwn(q,'file'),'请选择一种新增清单方式，请勿同时提交单文件和多文件设置。');
  else assert(q.file===undefined||typeof q.file==='string','请重新选择新增任务清单。');
  assert(q.other===undefined||typeof q.other==='string','请重新选择一份上期台账。');
  const files=hasMany?q.files:q.file?[q.file]:[];
  const linked=Object.hasOwn(q,'taskSource');
  const role=linked?q.taskSource?.role:null;
  if(linked){
    assert(role==='new'||role==='previous','关联来源无效，请从原任务结果重新选择清单。');
    assert(role!=='previous'||!q.other,'已关联一份上期台账。如要更换，请先移除关联。');
  }
  assert(Array.isArray(files)&&files.length+(role==='new'?1:0)<=100,'新增任务清单连同关联来源最多 100 份，请减少勾选。');
  assert(files.length||q.other||linked,'请勾选新增任务清单，或选择上期台账单独滚动。');
  const all=q.other?[...files,q.other]:files;
  assert(all.every(name=>typeof name==='string'&&name===name.trim()&&/\.(?:csv|xlsx|tsv)$/i.test(name)),
    '任务清单和上期台账仅支持 CSV、TSV 或单表 XLSX。');
  assert(!q.other||!files.includes(q.other),'上期台账不能同时勾选为新增清单，请取消重复选择。');
  assert(new Set(files).size===files.length,'同一份新增任务清单只能勾选一次。');
  const day=q['as-of'];
  if(day!==undefined&&day!=='')assert(typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&dateISO(day)===day,
    '核查日期请填写有效的 YYYY-MM-DD，留空使用本机日期。');
  return {files,all};
}
