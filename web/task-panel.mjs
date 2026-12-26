// A task can need several corrections. Only the fixed categories are public:
// never render the source text, an owner, or a saved note from the ledger.
const conflict='任务冲突或来源待核对';
const advice=new Map([
  [conflict,'对照原表和「冲突说明」核实内容。若实际是两件事，请分别编号。确认解决后再清空冲突说明。'],
  ['负责人不明确','每项只填一位负责人，检查「经办人」「责任人」等列是否一致。'],
  ['截止日期缺失或无效','补全截止日期，按 YYYY-MM-DD 填写。'],
  ['截止日期含时刻','台账按天统计。先核实具体时刻，再决定是否改成只含年月日的日期。'],
  ['任务状态需确认','核实进度，填写「待处理」「进行中」「已完成」或「已取消」等明确状态。'],
  ['原始单位需核对','对照原件更正格式或数值，保留「单位核对」列供下次检查。']
]);
const count=value=>Number.isSafeInteger(value)&&value>=0;
const date=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return '';
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value?value:'';
};

function reviewBlock(r,h,preview){
  if(!r.review)return '';
  const issues=new Map();
  if(Array.isArray(r.reviewReasons))for(const item of r.reviewReasons){
    if(advice.has(item?.reason)&&count(item.count)&&item.count&&item.count<=r.review)
      issues.set(item.reason,item.count);
  }
  if(count(r.conflicts)&&r.conflicts&&r.conflicts<=r.review)issues.set(conflict,r.conflicts);
  const entries=[...issues].sort((a,b)=>b[1]-a[1]);
  const reasons=entries.length?'<ul class="taskReasons">'+entries.map(([reason,n])=>
    '<li>'+h(reason)+' <strong>'+n+' 项</strong></li>').join('')+'</ul>':'';
  const more=entries.length?'<details class="taskAdvice"><summary>如何修正台账</summary><ul>'+
    entries.map(([key])=>'<li>'+h(advice.get(key))+'</li>').join('')+'</ul></details>':'';
  return '<section class="taskReview"><h4>待复核 '+r.review+' 项，暂不提醒</h4>'+reasons+
    (entries.length>1?'<small>一项任务可能有多个原因，分类数量不能相加。</small>':'')+
    '<p>'+(preview?'执行后先看':'先看')+'「待复核.csv」，在「任务台账.csv」的副本中修正并保留任务编号。下次把修订后的完整台账选为上期台账。</p>'+
    more+'</section>';
}

function remindersBlock(r,ready,preview){
  if(!ready){
    const reason=!r.total?'本次没有任务进入台账。':r.review?'待复核任务核实后，可在下次更新时生成提醒。':
      preview?'任务均已结束，确认执行后将留档。':'任务均已结束，已在台账中留档。';
    return '<p class="taskDraft">'+reason+'暂无可提醒项，不会发送消息。</p>';
  }
  const owners=count(r.owners)&&r.owners>0&&r.owners<=ready?' · '+r.owners+' 位负责人':'';
  const valid=count(r.overdue)&&r.overdue<=ready;
  const complete=valid&&count(r.dueToday)&&count(r.upcoming)&&r.overdue+r.dueToday+r.upcoming===ready;
  const timing=valid?'<ul class="taskTiming"><li'+(r.overdue?' class="taskLate"':'')+'>已逾期 <strong>'+r.overdue+' 项</strong></li>'+
    (complete?'<li>当日到期 <strong>'+r.dueToday+' 项</strong></li><li>尚未到期 <strong>'+r.upcoming+' 项</strong></li>':'')+'</ul>':'';
  const action=preview?'确认执行后将按负责人和截止日期整理「提醒草稿.txt」，':
    '请在「提醒草稿.txt」逐人核对'+(valid&&r.overdue?'，优先跟进逾期项':'')+'。工作台';
  return '<section class="taskDue"><h4>可提醒 '+ready+' 项'+owners+'</h4>'+timing+
    '<p class="taskDraft">'+action+'不会自动发送。</p></section>';
}

export function taskSummary(r,{h,tip,preview}){
  if(!r)return '';
  const dry=!!(preview||r.dryRun||r.previewStamp);
  const day=date(r.asOf);
  const {total,review,added,carried,closed,duplicates,skipped}=r;
  // Older jobs stored the three ledger states but did not separately count
  // reminders, recipients or future deadlines. Don't fabricate those details.
  const balanced=[total,review,closed].every(count)&&total>=review+closed;
  const ready=balanced?total-review-closed:null;
  const start='<section class="taskSummary" data-phase="'+(dry?'preview':'result')+'" aria-label="任务台账摘要">'+
    '<div class="taskHead"><h3>台账'+(count(total)?'共 '+total+' 项':'摘要')+'</h3>'+
    (day?'<span>核查日 <time datetime="'+day+'">'+day+'</time></span>':'')+'</div>';
  if(!balanced||r.reminders!==undefined&&r.reminders!==ready){
    const known=[['待复核',review],['已逾期',r.overdue]].filter(([,n])=>count(n)).map(([k,n])=>k+' '+n+' 项');
    return start+tip((known.length?known.join('，')+'。':'')+'统计信息不完整，请核对台账。提醒草稿不会自动发送。','warn')+'</section>';
  }
  const states=[['可提醒',ready,'taskReady'],['待复核',review,review?'taskHeld':''],['已结束',closed,'']];
  const counts='<dl class="taskCounts">'+states.map(([label,n,cls])=>'<div class="'+cls+'"><dt>'+label+
    '</dt><dd>'+n+'</dd></div>').join('')+'</dl>';
  const flow=count(added)&&count(carried)&&added+carried===total-closed?
    '<p class="taskFlow">未结束任务中，本期新增 '+added+' 项，上期滚动 '+carried+' 项'+(review?'，其中已含待复核项':'')+'。</p>':'';
  const removed=[count(duplicates)&&duplicates?'同编号重复 '+duplicates+' 行':'',
    count(skipped)&&skipped?'来源已排除 '+skipped+' 行':''].filter(Boolean);
  return start+counts+flow+(removed.length?'<p class="taskRemoved">'+removed.join('，')+'，不另计入总数。</p>':'')+
    remindersBlock(r,ready,dry)+reviewBlock(r,h,dry)+'</section>';
}
