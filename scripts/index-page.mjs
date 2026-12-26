// The index contains relative links only. Keep it usable offline without scripts.
const escape=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const link=(id,n)=>'<a href="./'+(id?encodeURIComponent(id)+'/':'')+encodeURIComponent(n)+'">'+escape(n)+'</a>';
const labels={clean:'表格清洗',lookup:'跨表补列',combine:'合并与拆分',diff:'两期找变化',reconcile:'回款核对',check:'表格体检',mask:'数据脱敏',catalog:'岗位模板',inbox:'智能收件箱',index:'本地资料库',learn:'学习表格规则',verify:'独立验证',run:'处理表格',batch:'批量处理',extract:'提取字段和待办',
  organize:'归档与核查',analyze:'经营分析',report:'工作汇报',tasks:'任务跟进',fill:'批量填报',convert:'转换文档'};
const failed=({command,result:r})=>command==='verify'&&(r.passed!==true||r.differences!==0||r.review!==0);
function guidance(r,files){
  const reason=r.diagnosis?.summary||(r.differences?'验证结果与人工成品有差异。':'还有待复核行，暂不能确认规则通过。');
  const advice=r.diagnosis?.advice||(r.review?'请检查验证原表中的待复核行。':'请对照差异位置，核实原表与人工成品的批次、行列顺序和计算口径。');
  const tip=files.includes('核对定位.csv')?'请先打开核对定位.csv 查找问题位置。':'';
  return '<aside><strong>'+escape(reason)+'</strong><p>'+escape(advice)+'</p><small>'+tip+'独立验证.json 可能包含原始值，请在本地核对。</small></aside>';
}
function line(step,i){
  const {id,command:c,result:r,files,reused}=step;
  const warn=r.review||r.missing||r.overdue||r.alerts||r.pending||failed(step);
  const metrics={
    clean:r.summary,lookup:r.summary,combine:r.summary,diff:r.summary,reconcile:r.summary,
    check:'检查 '+r.total+' 行',
    mask:'处理 '+r.total+' 行，遮盖 '+r.masked+' 个单元格',
    catalog:'处理 '+r.total+' 行，关注 '+r.alerts+' 项',
    index:'收录 '+r.files+' 份资料',
    learn:'样例回放核对 '+r.check?.核对单元格+' 个单元格',
    verify:(failed(step)?'未通过':'已通过')+' · 核对 '+r.cells+' 个单元格，差异 '+r.differences+' 格，待复核 '+r.review+' 行',
    run:'计入 '+r.accepted+' 行，排除 '+r.skipped+' 行',
    batch:'计入 '+r.accepted+' 行，排除 '+r.skipped+' 行',
    extract:'共 '+r.total+' 份文档，提取 '+r.tasks+' 条候选待办',
    organize:'归档 '+r.archived+' 份，未找到 '+r.missing+' 项',
    analyze:'本期计入 '+r.summary?.validRows+' 行'+(r.summary?.provisional?'，各期合计暂供核对':''),
    report:'生成 '+r.files?.length+' 个文件'+(r.provisional?'，合计暂供核对':''),
    tasks:'共 '+r.total+' 项，已结束 '+r.closed+' 项，逾期 '+r.overdue+' 项'
  };
  const unitNote=c==='catalog'?r.unitNote:c==='analyze'?r.summary?.unitNote:null;
  const msg=[metrics[c]||'共处理 '+r.total+' 份',r.pending?'待处理 '+r.pending+' 项':'',r.review&&c!=='verify'?'需核对 '+r.review+' 项':''].filter(Boolean).join('，');
  return '<section><div><small>'+String(i+1).padStart(2,'0')+'　'+escape(id)+(reused?' · 已复用':'')+'</small><h2>'+labels[c]+'</h2></div><div><p class="'+(warn?'warn':'')+'">'+escape(msg)+'</p>'+(unitNote?'<aside>'+escape(unitNote)+'</aside>':'')+(failed(step)?guidance(r,files):'')+'<nav>'+files.map(f=>link(id,f)).join('')+'</nav></div></section>';
}
export function indexPage({title,completed,paused,finished,checkpoint},total){
  const name=escape(title||'办公处理结果');
  const remaining=total-completed.length;
  const next=paused&&completed.length&&failed(completed.at(-1))?'<p>'+(remaining>0?'还有 '+remaining+' 步未执行。':'')+
    (checkpoint?'修正后请指定新结果目录，用 --resume 指向本次结果目录。未通过的验证会重新执行。':'本次未保存断点。修正后请指定新结果目录重新运行，如需保存断点请加 --checkpoint。')+'</p>':'';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${name}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f8fa;font:16px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#172f40}
main{max-width:1020px;margin:auto;padding:46px 28px}header{background:#123d50;color:white;padding:32px 36px;border-radius:14px 14px 0 0}
small,footer{font-size:14px;color:#527080}header small{color:#ade5d8;letter-spacing:.06em}h1{font-size:clamp(24px,4vw,34px);margin:9px 0}h2{font-size:19px;margin:0}p{margin:0 0 7px}
section{background:#fff;display:grid;grid-template-columns:28% 1fr;gap:18px;border-bottom:1px solid #dbe7ea;padding:23px 36px}
nav{display:flex;flex-wrap:wrap;gap:5px 21px}a{color:#006d68;text-decoration-thickness:1px;text-underline-offset:4px;font-size:15px}a:hover{color:#0b3653}
aside{margin:10px 0;padding:12px 16px;background:#fff7eb;border-left:3px solid #be712d}
.warn{color:#8f420b}footer{padding:24px 0}main{overflow-wrap:anywhere} @media(max-width:640px){main{padding:15px}header,section{padding:20px}section{grid-template-columns:1fr;gap:8px}}
</style><main><header><small>办公搭子　已执行 ${completed.length} / ${total} 步</small><h1>${name}</h1>
<p>${escape(paused||(finished===false?'执行中或已中断，可从上次记录继续。':'请先核对标出的事项。各步独立计数，同一事项可能在多处出现。'))}</p>${next}</header>
${completed.map(line).join('')}<footer><nav>${link('','执行记录.json')}${link('','执行方案.json')}</nav>
<p>核验材料可能包含原始字段与个人信息。请按需分享成品，消息和提醒均为草稿。</p></footer></main></html>`;
}
