// Pure view-model helpers shared by the browser and regression tests.
export function matches(text,parts){
  const normalize=s=>s.normalize('NFKC').toLowerCase();
  const haystack=normalize(parts.join(' '));
  return normalize(text.trim()).split(/\s+/).every(term=>haystack.includes(term));
}
export function resumeImport(imported,origin){
  if(!origin||!imported.length)return {tab:'inbox'};
  return {...origin,file:imported.length===1?imported[0]:''};
}
export function listJobs(jobs,filter,text=''){
  return jobs.filter(j=>(filter==='已撤销'?j.archived:!j.archived&&(filter==='全部'||filter===j.state))&&
    matches(text,[j.title,j.id,j.state,j.detail,j.error,j.timer?(j.timer.manual?'计划重试 手动重试':'定时执行 自动执行'):'']));
}
export function learningLabel(v,candidate){
  return v.active?'使用中':v.approved?'可回退':v.id===candidate?'待确认':'已失效';
}
export const libraryVersion=5;
export function chooseLibrary(jobs,selected){
  return (jobs.find(j=>j.id===selected)||jobs.find(j=>!j.demo&&j.libraryVersion===libraryVersion)||jobs.find(j=>!j.demo)||jobs[0])?.id;
}
export function sourceChoice(list,preferred){
  if(preferred)return list.includes(preferred)?preferred:'';
  return list.length===1?list[0]:'';
}
export function restoreForm(controls,params){
  for(const field of controls){
    const key=field.name;
    if(!key)continue;
    if(field.type==='checkbox'){
      field.checked=Array.isArray(params[key])?params[key].includes(field.value):!!params[key];
      continue;
    }
    if(!Object.hasOwn(params,key))continue;
    const value=String(params[key]??'');
    field.value=field.options&&![...field.options].some(o=>o.value===value)?'':value;
  }
}

export function appendTables(cmd,params,names){
  const added=names.filter(f=>/\.(csv|tsv|xlsx)$/i.test(f));
  const q={...params};
  if(cmd==='collect')q.files=[...new Set([...(params.files||[]),...added.filter(f=>!(/\.xlsx$/i.test(f)))])];
  else if(cmd==='combine')q.files=[...new Set([...(params.files||[]),...added])];
  else if(added.length===1&&q.file&&!q.other)q.other=added[0];
  else if(added.length===1&&!q.file)q.file=added[0];
  return q;
}
export function taskDraft(params){
  if(!params)return params;
  const {file,files,...rest}=params;
  return {...rest,files:Array.isArray(files)?files:file?[file]:[]};
}
export function validatePair(cmd,q){
  if(cmd==='tasks'){
    const {files,other,taskSource}=taskDraft(q);
    if(other&&taskSource?.role==='previous')throw Error('请先移除已关联的上期台账，再从收件箱选择。');
    if(!files.length&&!other&&!taskSource)throw Error('请勾选新增任务清单，或选择上期台账单独滚动。');
    if(files.length+(taskSource?.role==='new'?1:0)>100)throw Error('新增任务清单连同已关联的清单最多 100 份，请减少勾选。');
    if(other&&files.includes(other))throw Error('上期台账不能同时作为新增清单，请取消重复选择。');
    return;
  }
  if(!q.file||q.file!==q.other)return;
  if(['diff','lookup','reconcile','report'].includes(cmd)&&/\.xlsx$/i.test(q.file)){
    const left=q.sheet?.trim(),right=q[cmd==='report'?'previous-sheet':'right-sheet']?.trim();
    if(left&&right&&left.toLowerCase()!==right.toLowerCase())return;
    throw Error('同一工作簿内，请分别指定两张不同的工作表。可点击「读取表头」选择。');
  }
  throw Error('请分别选择两份不同的文件');
}

export function columnNames(value){
  return String(value||'').split(/[，,、]/u).map(k=>k.trim()).filter(Boolean);
}
export function toggleColumn(value,name){
  const keys=new Set(columnNames(value));
  if(keys.has(name))keys.delete(name);
  else keys.add(name);
  return [...keys].join(',');
}

export function keepSources(q,original=[],available=[]){
  if(!['combine','collect','tasks'].includes(q.cmd))return q;
  const present=new Set(available);
  // Preserve unconfirmed missing inputs across imports, but respect deliberate unchecks.
  return {...q,files:[...new Set([...q.files,...original.filter(n=>!present.has(n))])]};
}
export function headingSheet(sheets,value='',fallback=''){
  const name=value.trim()||fallback.trim();
  return name?sheets.find(s=>s.name===name):sheets.length===1?sheets[0]:undefined;
}

// Suggestions authorize no data changes. In particular, a header literally
// named "*" must never widen a single-column hint to the whole sheet.
export function cleanPlans(file,result){
  if(!file||!Array.isArray(result?.cleanBySheet))return [];
  return result.cleanBySheet.flatMap(row=>{
    const copies=Number.isSafeInteger(row.duplicateRows)&&row.duplicateRows>0?row.duplicateRows:0;
    let omitted=false;
    function fields(values=[]){
      const list=[];
      for(const v of values){
        if(typeof v!=='string'||!v.trim()||v.trim()==='*'||v.trim().startsWith('--')||
          /[,，、\u0000-\u001f]/.test(v)||[...list,v.trim()].join(',').length>500){
          omitted=true;continue;
        }
        list.push(v.trim());
      }
      return list.join(',');
    }
    const sheet=/\.xlsx$/i.test(file)?String(row.name??''):'';
    const numeric=/\.xlsx$/i.test(file)&&Array.isArray(row.excelDates)?row.excelDates:[];
    const dates=fields([...new Set([...(row.dates||[]),...numeric])]);
    const excelDates=dates.split(',').filter(k=>k&&numeric.includes(k)).join(',');
    const params={file,sheet,trim:fields(row.trim),dates};
    if(Number.isSafeInteger(row.header)&&row.header>0)params.header=String(row.header);
    if(!params.trim&&!params.dates&&!copies&&!omitted)return [];
    return [{params,copies,omitted,...(excelDates?{excelDates}:{})}];
  });
}

export function absentSources(params,names){
  return ['file','other'].filter(k=>params?.[k]&&params[k]!=='@batch'&&!names.includes(params[k]));
}

export function versionNotice(op,rule,name,version){
  const message='后续重跑和定时计划会使用「'+name+'」的版本 '+version+'，既有结果不变。';
  return op==='rollback'&&rule?.candidate
    ?message+' 回退后，未启用的候选版本 '+rule.candidate+' 将失效。若还要用它，请先取消回退。'
    :message;
}
