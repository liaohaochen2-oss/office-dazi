// Local calendar rules and projection for the plan list. A recorded automatic
// date is reserved before work starts, including after restart or clock rollback.
export function dateKey(d){
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
export function isDue(item,now){
  const day=dateKey(now);
  return item.enabled&&day>=item.start&&(!item.last||item.last<day)&&item.time<=now.toTimeString().slice(0,5)&&
    (item.cycle==='daily'||item.cycle==='weekly'&&item.day===(now.getDay()||7)||item.cycle==='monthly'&&item.day===now.getDate());
}
export const clockTime=v=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const calendarDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export function validTimer(item,name){
  const idPattern=/^\d{13}-[0-9a-f]{8}$/;
  return item&&typeof item.id==='string'&&idPattern.test(item.id)&&(item.job===undefined||typeof item.job==='string'&&idPattern.test(item.job))&&
    (item.sourceStamp===undefined||typeof item.sourceStamp==='string'&&/^[0-9a-f]{64}$/.test(item.sourceStamp))&&
    (item.manual===undefined||typeof item.manual==='boolean')&&(item.result===undefined||typeof item.result==='string')&&
    (item.problem===undefined||typeof item.problem==='string')&&(item.title===undefined||typeof item.title==='string')&&
    item.id+'.json'===name&&typeof item.source==='string'&&idPattern.test(item.source)&&
    typeof item.enabled==='boolean'&&clockTime(item.time)&&calendarDay(item.start)&&
    (item.last===undefined||calendarDay(item.last))&&['daily','weekly','monthly'].includes(item.cycle)&&
    Number.isInteger(item.day)&&item.day>=1&&item.day<=(item.cycle==='daily'?1:item.cycle==='weekly'?7:31);
}

export function nextTime(item,now){
  if(!item.enabled||item.invalid)return null;
  if(isDue(item,now))return '今日已到时，等待执行';
  const day=new Date(now);
  day.setHours(23,59,0,0);
  const start=item.last&&item.last>item.start?item.last:item.start;
  if(dateKey(day)<start){
    const [y,m,d]=start.split('-').map(Number);
    day.setFullYear(y,m-1,d);
  }
  for(let i=0;i<65;i++,day.setDate(day.getDate()+1)){
    if(isDue(item,day))return dateKey(day)+' '+item.time;
  }
  return null;
}

const retryStates=new Set(['失败','已暂停','已中断','需核对']);
function activeProcess(owner){
  if(!Number.isSafeInteger(owner)||owner<=0||owner>2147483647)return false;
  try{process.kill(owner,0);return true;}
  catch(e){return e.code!=='ESRCH';}
}
export function describeTimer(item,latest,now){
  const result={...item,next:nextTime(item,now),retryable:false};
  if(item.invalid||!item.last)return result;
  if(item.result==='运行中'){
    // Only a job with this exact plan/day can settle an interrupted reservation.
    const related=latest?.timer?.id===item.id&&latest?.timer?.day===item.last;
    if(related&&latest.state!=='运行中'){
      result.result=latest.state;
      result.problem=latest.error||(['已暂停','需核对'].includes(latest.state)?latest.detail:'');
    }else if(!activeProcess(item.owner)){
      result.result='已中断';
      result.problem='上次服务在写回执行结果前退出。请先检查任务记录和产物，系统不会在同一天自动补跑。';
    }
  }
  if(!result.problem&&latest){
    if(result.result==='失败'||result.result==='已中断')result.problem=latest.error||'请查看任务记录，确认资料齐全后再重试。';
    if(result.result==='已暂停'||result.result==='需核对')result.problem=latest.detail||'请打开最近任务，核对结果与异常。';
  }
  if(item.job&&!latest&&result.result!=='运行中'&&!result.problem)result.problem='最近任务已撤销或找不到，请查看任务记录。';
  result.retryable=retryStates.has(result.result)&&!!latest&&latest.state!=='运行中'&&!isDue(item,now);
  return result;
}
