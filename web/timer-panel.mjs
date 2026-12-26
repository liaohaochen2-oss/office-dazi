// The schedule's enable switch and the outcome of its last task are independent.
// In particular a failed job need not mean that the next run has been cancelled.
const states=new Set(['已完成','需核对','已暂停','运行中','失败','已中断']);
const fallback={
  '失败':'这次执行失败。请检查输入文件和原任务设置。',
  '已中断':'上次运行没有完成。请确认任务已停止，再决定是否重试。',
  '已暂停':'任务已暂停，请检查最近的任务记录。',
  '需核对':'有内容需要人工核对，请先检查本次结果。',
  '待确认':'暂时无法确定上次执行结果，请刷新或查看任务记录。'
};
const clean=v=>typeof v==='string'?v.trim():'';
function cadence(t){
  const day=Number.isInteger(t.day)?t.day:0;
  const cycle=t.cycle==='daily'?'每天':
    t.cycle==='weekly'&&day>=1&&day<=7?'每周'+'日一二三四五六日'[day]:
    t.cycle==='monthly'&&day>=1&&day<=31?'每月 '+day+' 日':'周期待确认';
  return cycle+' '+clean(t.time);
}
function localTime(created){
  if(typeof created!=='string'||!created.includes('T'))return '';
  const date=new Date(created);
  if(!Number.isFinite(date.getTime()))return '';
  const pad=n=>String(n).padStart(2,'0');
  return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+
    ' '+pad(date.getHours())+':'+pad(date.getMinutes());
}

function entry(t,jobs){
  if(t.invalid)return {t,priority:0,attention:true};
  const source=jobs.get(t.source),recent=jobs.get(t.job);
  const result=clean(t.result)||clean(recent?.state);
  const status=states.has(result)?result:result.endsWith('已暂停')?'已暂停':
    (result||t.last||t.job||t.manual?'待确认':'');
  const blocked=!source||source.archived;
  const message=clean(t.problem);
  const reason=result&&status!==result?
    result+(message&&!blocked&&message!==result?'。'+message:''):message||fallback[status]||'';
  const attention=blocked||!!reason;
  const retry=t.retryable===true&&!blocked&&
    (recent?!recent.archived&&recent.state!=='运行中':t.unstarted===true)&&['失败','已中断','已暂停','需核对'].includes(status);
  const priority=attention?(status==='需核对'&&!blocked?2:1):status==='运行中'?3:t.enabled?4:5;
  return {t,priority,attention,source,recent,status,reason,retry};
}

// Never place raw task errors or the task's input parameters in this view.
function explanation(text,h){
  if(!text)return '';
  const compact=text.replace(/\s+/g,' ');
  if(compact.length<=74)return '<p>'+h(compact)+'</p>';
  return '<details class="timerReason"><summary><span>'+h(Array.from(compact).slice(0,48).join(''))+
    '… <strong>查看完整原因</strong></span><strong>收起原因</strong></summary><p>'+h(text)+'</p></details>';
}

function card(entry,{h,btn,tile,badge,tip}){
  const {t,attention,source,recent,status,reason,retry}=entry;
  const label=t.invalid?'计划文件异常':(clean(t.title)||'定时任务')+' · '+cadence(t);
  const start='<article class="timerCard panel'+(attention?' timerAttention':'')+'" data-timer="'+h(t.id)+'" aria-label="'+h(label)+'">';
  if(t.invalid)return start+'<div class="timerIdentity">'+tile('file',2)+
    '<div><h2>计划文件异常</h2><small>'+h(t.id)+'</small></div></div>'+
    '<div class="timerAlert">'+tip('无法读取这项计划。请在工作目录的「计划」文件夹中检查对应文件。','warn')+
    btn('folder','打开工作目录','ghost','','folder')+'</div></article>';

  const next=t.enabled?(clean(t.next)||'等待更新'):'暂无安排';
  const when=localTime(t.started)||localTime(recent?.created)||(!t.manual?clean(t.last):'');
  const lastLabel=t.manual?'最近执行 · 手动重试':'最近执行';
  const result=status?badge(status):'<span class="small">尚未执行</span>';
  const heading='<div class="timerMain"><div class="timerIdentity">'+tile('clock',attention?2:status==='运行中'?1:0)+
    '<div><h2>'+h(clean(t.title)||'定时任务')+'</h2><div class="timerCycle">'+
    badge(t.enabled?'已启用':'已停用')+'<span>'+h(cadence(t))+'</span></div></div></div>'+
    '<dl class="timerTimes"><div><dt>下次执行</dt><dd>'+h(next)+'</dd></div>'+
    '<div><dt>'+lastLabel+'</dt><dd>'+result+(when?'<span>'+h(when)+'</span>':'')+'</dd></div></dl></div>';

  let alert='';
  if(attention){
    const sourceNote=!source?'原任务已移除或无法读取。请从任务记录重新创建计划。':
      source.archived?'原任务已撤销。请先恢复原任务，'+(t.enabled?'以便下次执行。':'再启用计划。'):'';
    const action=source?.archived?btn('restore','恢复原任务','ghost',source.id):
      retry?btn('retryTimer','手动重试','primary',t.id):'';
    // Keep the recovery step visible even if the full error needs expanding.
    alert='<div class="timerAlert"><div>'+explanation(reason,h)+
      (sourceNote?'<p>'+h(sourceNote)+'</p>':'')+'</div>'+action+'</div>';
  }

  const more=[];
  if(t.start)more.push('<span>生效日期 '+h(t.start)+'</span>');
  if(t.manual)more.push('<span>最近自动执行 '+h(clean(t.last)||'尚无记录')+'</span>');
  if(t.cycle==='monthly'&&t.day>28)more.push('<span>当月没有 '+h(t.day)+' 日时，跳过该月。</span>');
  if(source&&!source.archived)more.push(btn('detail','查看原任务','link',source.id));
  const details=more.length?'<details class="timerMore"><summary>计划详情</summary><div>'+more.join('')+'</div></details>':'';
  const latest=!t.job?'':!recent?(status==='运行中'?'<small>正在生成任务记录</small>':'<small>最近任务已移除或无法读取</small>'):
    recent.archived?btn('restore','恢复最近任务','link',recent.id):
    btn('detail',status==='已完成'||status==='需核对'?'查看结果':'查看最近任务','link',recent.id);
  const switcher=t.enabled?btn('pause','暂停','link',t.id):source&&!source.archived?btn('enable','启用','link',t.id):'';
  return start+heading+alert+'<div class="timerFoot">'+details+'<div class="actions">'+latest+switcher+
    btn('remove','移除','link danger',t.id)+'</div></div></article>';
}

export function timerPanel(state,ui){
  const {bar,btn,empty}=ui;
  const heading=bar('定时计划','按电脑本地时间运行。请保持工作台启动窗口开启。',
    btn('reload','刷新','ghost','','refresh')+btn('nav','从任务记录创建','primary','time','plus'));
  if(!state.timers?.length)return heading+empty('还没有定时计划',
    '打开一项已完成的个人任务，选择「设为定时」，就能按天、周或月自动运行。');
  const jobs=new Map((state.jobs||[]).filter(j=>clean(j.id)).map(j=>[j.id,j]));
  const entries=state.timers.map(t=>entry(t,jobs));
  // Urgent issues first. For healthy active plans, today's queued runs precede
  // upcoming local dates. Preserve the original order for equivalent entries.
  const upcoming=t=>/^\d{4}-\d{2}-\d{2}/.test(t.next)?'1'+t.next:t.next?'0':'2';
  entries.sort((a,b)=>a.priority-b.priority||
    (a.priority===4?upcoming(a.t).localeCompare(upcoming(b.t)):0));
  const count=entries.filter(e=>e.attention).length;
  const enabled=entries.filter(e=>!e.t.invalid&&e.t.enabled).length;
  const summary='<div class="timerOverview"><span>共 '+entries.length+' 项计划 · 已启用 '+enabled+' 项</span>'+
    (count?'<strong>'+count+' 项需要处理，已置顶</strong>':'')+'</div>';
  return heading+'<section class="timerBoard" aria-label="计划列表">'+summary+
    entries.map(e=>card(e,ui)).join('')+'</section>';
}
