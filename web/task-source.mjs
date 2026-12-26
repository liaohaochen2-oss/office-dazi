// Only fixed product labels and the desk's own job ID belong in the card.
// Job titles, input filenames and individual task identifiers may be private.
const sources=[
  {cmd:'extract',role:'new',name:'产物/待办清单.csv',label:'提取待办',file:'待办清单.csv',
    action:'用待办更新台账',note:'把提取的待办作为新增清单，先核对负责人、期限和状态。'},
  {cmd:'report',role:'new',name:'产物/汇报/跟进清单.csv',label:'汇报跟进',file:'跟进清单.csv',
    action:'用跟进清单更新台账',note:'把汇报中的跟进事项作为新增清单，待确认项会单独列出。'},
  {cmd:'tasks',role:'previous',name:'产物/任务台账.csv',label:'完整台账',file:'任务台账.csv',
    action:'作为上期台账',note:'沿用完整台账的进度，可单独滚动，也可补充新增清单。'}
];

function sourceType(source){
  if(!source||typeof source.id!=='string'||!/^\d{13}-[a-f0-9]{8}$/.test(source.id)||
    !Number.isSafeInteger(source.size)||source.size<=0||typeof source.sha256!=='string'||
    !/^[a-f0-9]{64}$/.test(source.sha256))return;
  return sources.find(s=>s.role===source.role&&s.name===source.name);
}

export function taskAction(job,{h,btn}){
  const result=job?.result,source=result?.taskSource,type=sourceType(source);
  if(!type||type.cmd!==job.cmd||source.id!==job.id||job.archived||job.removed||
    job.demo||job.params?.demo||job.sample||result.demo||result.dryRun||result.paused||result.finished===false||
    !['已完成','需核对'].includes(job.state)||!Array.isArray(job.files))return '';
  if(job.params?.cmd&&job.params.cmd!==job.cmd)return '';
  if(job.cmd==='extract'&&result.tasks===0||job.cmd==='tasks'&&result.total===0)return '';
  // Details are a snapshot. Hide the entry for a missing or changed output.
  // The desk rechecks the signed source before opening and before executing.
  const files=job.files.filter(f=>f?.name===source.name);
  if(files.length!==1||files[0].size!==source.size)return '';
  return '<section class="taskSourceAction" aria-label="关联任务台账"><div><h3>'+h(type.file)+'</h3>'+
    '<p>'+h(type.note)+'</p></div>'+btn('useTaskSource',type.action,'primary',job.id,'arrow')+'</section>';
}

export function taskSourceCard(source,{h,tip,preview=false}){
  if(!source)return '';
  const type=sourceType(source);
  const detach='<button type="button" class="link" data-detach-source>移除关联</button>';
  if(!type){
    const warning=tip('关联来源记录不完整，请从原任务的结果页重新关联。','warn');
    return preview?warning:'<section class="taskSourceCard wide">'+warning+detach+'</section>';
  }
  const role=type.role==='previous'?'上期台账':'新增清单';
  const title=h(role+' · '+type.label+' · '+type.file);
  const id='<span class="taskSourceId">工作台任务编号 <code>'+h(source.id)+'</code></span>';
  if(preview)return '<div class="taskSourceRef"><strong>只读关联 · '+title+'</strong>'+id+'</div>';
  return '<section class="taskSourceCard wide" aria-label="只读关联来源">'+
    '<div><h3><span class="badge">只读关联</span> '+title+'</h3>'+id+
    '<p>直接读取原任务结果，不复制进收件箱。移除关联不会删除原文件。</p></div>'+
    detach+'</section>';
}
