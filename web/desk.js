import {mountScope,queryWarnings,scopeFields} from './library-panel.mjs';
import {mountBusiness,unitResult} from './business-panel.mjs';
import {mountLearning,calendarLabel,calendarNote} from './learning-panel.mjs';
import {multiJob,multiDraft,multiForm,multiSummary,mountMulti,mountMultiView} from './multi-panel.mjs';
import {taskAction,taskSourceCard} from './task-source.mjs';
import {taskSummary} from './task-panel.mjs';
import {timerPanel} from './timer-panel.mjs';
import {replayUnits,verificationPanel} from './verification-panel.mjs';
import * as ui from './experience.mjs';
import {mountMask,maskSummary,addMaskField,scopedMaskEditor} from './mask-panel.mjs';
import {cleanUnitSummary,tableDateReview,tableUnitReview,percentageColumns,headerCaption,mountHeaderPicker} from './header-picker.mjs';
import {collectionSummary} from './results.mjs';
import {mountResults} from './result-panel.mjs';
import {importBatch,resumeDraft,importReceipt} from './imports.mjs';
const $=s=>document.querySelector(s), dialog=$('#dialog'), content=$('#content');
const token=location.hash.slice(1)||sessionStorage.getItem('desk');
if(location.hash){sessionStorage.setItem('desk',token);history.replaceState(null,'','/');}
const h=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const paths={
 clean:'M9 4H4V20H18V13M4 10H9M4 15H18M9 10V20M16 2L17.8 6.2 22 8 17.8 9.8 16 14 14.2 9.8 10 8 14.2 6.2Z',
 combine:'M4 3H10V8H4ZM14 3H20V8H14ZM7 8V12H17V8M12 12V16M8 16H16V21H8Z',
 lookup:'M3 4H11V20H3ZM3 10H11M14 4H21V10H14ZM14 16H21M17.5 12.5V19.5',
 diff:'M4 6H20L16 2M20 18H4L8 22M4 12H9M15 12H20',
 reconcile:'M5 3H19V21L16 19 12 21 8 19 5 21ZM9 8H15M9 13L11 15 15 11',
 home:'M3 11 12 3 21 11V21H15V14H9V21H3Z',inbox:'M3 14 6 4H18L21 14V20H3ZM3 14H8L10 17H14L16 14H21',
 catalog:'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
 query:'M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L21 21',
 rules:'M12 2 21 7 12 12 3 7ZM3 12 12 17 21 12M3 17 12 22 21 17',
 time:'M3 6V11H8M3 11A9 9 0 1 1 5 18M12 7V12L15 14',
 clock:'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M12 7V12L16 14',
 folder:'M3 6Q3 4 5 4H10L12 7H19Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM3 10H21',
 down:'M12 3V16M7 11L12 16 17 11M4 16V20H20V16',
 upload:'M12 16V3M7 8L12 3 17 8M4 16V20H20V16',
 check:'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M8 12 11 15 16 9',
 scan:'M9 3H4Q3 3 3 4V9M15 3H20Q21 3 21 4V9M3 15V20Q3 21 4 21H9M21 15V20Q21 21 20 21H15M7 12H10L12 8 14 16 16 12H18',
 mask:'M12 2 20 5V12Q20 18 12 22Q4 18 4 12V5ZM9 12 11 14 15 9',
 report:'M4 20H20M6 16V10M12 16V4M18 16V7',
 file:'M5 3H14L19 8V21H5ZM14 3V8H19M9 12H15M9 16H14',
 play:'M6 4 20 12 6 20Z',arrow:'M5 12H19M13 6 19 12 13 18',close:'M5 5L19 19M5 19L19 5',
 refresh:'M4 10A8 8 0 0 1 18 6L20 9M20 4V9H15M20 14A8 8 0 0 1 6 18L4 15M4 20V15H9',
 tools:'M14 5H21M3 5H8M8 3H14V7H8ZM3 12H14M18 12H21M14 10H18V14H14ZM3 19H6M10 19H21M6 17H10V21H6Z',
 plus:'M12 4V20M4 12H20',next:'M9 5L16 12 9 19'
};
const icon=(name,size=18)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.file}"/></svg>`;
const art=`<svg viewBox="0 0 410 252" class="art" aria-hidden="true"><defs>
<linearGradient id="folderFill" x2=".2" y2="1"><stop stop-color="#99e5b8"/><stop offset="1" stop-color="#42b997"/></linearGradient>
<pattern id="dots" width="19" height="19" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#b7daca" opacity=".26"/></pattern></defs>
<rect width="410" height="252" fill="url(#dots)"/><circle cx="216" cy="126" r="115" fill="#c8f7e6" opacity=".055"/>
<g transform="rotate(-7,213,130)"><path d="M102 191V75Q102 64 113 64H172L194 84H307Q321 84 321 97V193Q321 207 308 207H117Q102 207 102 191" fill="#28a083"/>
<g transform="rotate(15,220,130)"><rect x="158" y="43" width="145" height="130" rx="8" fill="#a8cbfb"/><path d="M176 59H248M176 72H219" stroke="#558bb8" stroke-width="5" stroke-linecap="round"/></g>
<rect x="128" y="55" width="142" height="121" rx="7" fill="#fafdf7"/><path d="M145 74H203M145 86H178" stroke="#accbbf" stroke-width="5" stroke-linecap="round"/>
<path d="M149 111V129M165 99V129M181 106V129M197 94V129" stroke="#228a71" stroke-width="9"/>
<path d="M105 195 87 125Q84 113 97 113H174L194 130H302Q315 130 317 143L330 193Q332 207 318 207H120Q108 207 105 195" fill="url(#folderFill)" stroke="#a4e6c2" stroke-width="1.5"/>
<path d="M126 185H169" stroke="#fff" opacity=".7" stroke-width="5" stroke-linecap="round"/></g>
<circle cx="295" cy="88" r="27" fill="#ffce7c"/><path d="M283 87L292 96 307 80" stroke="#805329" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
<path d="M91 44V69M78 56H104M350 149V165M342 157H358" stroke="#cfebc6" stroke-linecap="round" stroke-width="3"/><circle cx="128" cy="222" r="4" fill="#ffcf84"/></svg>`;
const btn=(a,label,c='ghost',v='',ic='')=>`<button type="button" data-act="${a}" data-v="${h(v)}" class="${c}">${ic?icon(ic):''}${h(label)}</button>`;
const tile=(ic,i=0)=>`<span class="tile tone${i%4}">${icon(ic,22)}</span>`;
const tip=(s,c='plain')=>`<div class="note ${c}">${h(s)}</div>`;
const badge=(s)=>`<span class="badge ${({'失败':'bad','已中断':'warn','需核对':'warn','已暂停':'warn','已撤销':'muted','运行中':'info','已停用':'muted','已失效':'muted','待确认':'warn'})[s]||''}">${h(s)}</span>`;
const table=rows=>rows?.length?`<div class="scroll"><table>${rows.map((row,i)=>'<tr>'+row.map(v=>i?'<td>'+h(v)+'</td>':'<th>'+h(v)+'</th>').join('')+'</tr>').join('')}</table></div>`:'';
const empty=(title,text,action='')=>`<div class="empty panel">${tile('folder')}<h3>${h(title)}</h3><p>${h(text)}</p>${action}</div>`;
const bar=(t,d='',actions='')=>`<div class="bar"><div><h1>${h(t)}</h1><p>${h(d)}</p></div><div class="actions">${actions}</div></div>`;
const section=(t,a='')=>`<div class="bar"><h2>${h(t)}</h2>${a}</div>`;
const when=x=>new Date(x).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const nav={home:'工作台',inbox:'收件箱',catalog:'岗位模板',tools:'工具箱',query:'查数与检索',rules:'规则学习',time:'任务记录',clock:'定时计划'};
const tools={
 collect:['合成 Excel','每份 CSV、TSV 单独一页，保留前导零和长编号','file'],
 combine:['合并与拆分','多表按列名汇总，按部门等拆表','combine'],
 lookup:['跨表补列','用工号、单号等匹配另一张表','lookup'],
 diff:['两期找变化','逐行核对新增、删除和修改','diff'],
 reconcile:['回款核对','按订单合计多笔到账，找出差额','reconcile'],
 clean:['表格清洗','去首尾空格、统一日期、移出重复行','clean'],
 check:['表格体检','查重、核对金额异常','scan'],
 mask:['数据脱敏','遮盖个人信息与敏感列','mask'],
 report:['经营汇报','两期对比，生成看板','report'],
 extract:['文档提取','提取资料中的待办','file'],
 organize:['归档与缺件核查','按姓名归档副本，列出缺件','folder'],
 fill:['批量套模板','用名单填充 Word，可转 PDF','file'],
 convert:['Word 转 PDF','批量转换，检查中文显示','file'],
 tasks:['更新任务台账','合并待办、滚动上期、预演提醒','check'],
 workflow:['运行多步方案','执行已有 JSON 方案，支持续跑','rules'],
 run:['应用所学规则','按已启用的规则处理新表格','rules'],
 infer:['多表学习','学习多级关联、多指标透视和 VBA 宏中的条件与循环','combine'],
 'apply-multi':['复用多表流程','选择之前学到的流程，处理新一批原表','play'],
 inbox:['智能收件箱','识别重复文件，匹配历史规则','inbox'],
 index:['建立资料库','将收件箱编入本地检索库','query'],
 catalog:['使用岗位模板','','catalog']
};
let navigation=0,selection=0,state,templates,tab='home',role='全部',filter='全部',jobId='',toastClock,ruleName='',ruleInfo=null,libraryId='',selectedFile='';
const act=(action,data={})=>request('/api',JSON.stringify({action,...data}));
async function request(url,data,download=false,signal){
  const res=await fetch(url,{method:'POST',headers:{'X-Dazi':token},body:data,signal});
  if(!res.ok)throw Error((await res.json()).error||'无法连接工作台');
  return download?res.blob():res.json();
}
function toast(s){const e=$('#toast');e.textContent=s;clearTimeout(toastClock);toastClock=setTimeout(()=>e.textContent='',3800);}
function fail(e){
  const msg=String(e.message).replace('Failed to fetch','与本机服务的连接已断开，请重新启动工作台。');
  if(dialog.open){$('#error').textContent=msg;$('#error').hidden=false;$('#error').scrollIntoView({block:'nearest'});}
  else toast(msg);
}
function modal(title,body,large=false){
  delete dialog.dataset.resume;
  jobId='';dialog.taskSource=null;dialog.setAttribute('aria-label',title);dialog.className=large?'large':'';
  dialog.innerHTML=`<div class="bar"><h2>${h(title)}</h2><button data-act="close" aria-label="关闭" class="icon">${icon('close')}</button></div>${body}<div id="error" role="alert" class="note bad" hidden></div>`;
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
}
dialog.onclose=()=>{if(!dialog.open){jobId='';dialog.replaceChildren();delete dialog.dataset.resume;if(state?.busy)refreshBusy();}};
async function refreshBusy(){
  if(dialog.open||!state.busy)return;
  try{
    const data=await act('state');
    if(dialog.open)return;
    state=data;
    if(['time','home','clock'].includes(tab)&&document.activeElement?.id!=='jobSearch')render();
    else $('#local').textContent=state.busy?'正在处理':'本机处理';
    if(data.busy)setTimeout(refreshBusy,1500);
  }catch(e){fail(e);}
}
function render(){
  $('#menu').innerHTML=Object.entries(nav).map(([id,t],i)=>(i===2?'<small>常用功能</small>':i===6?'<small>管理</small>':'')+`<button class="${tab===id?'active':''}" data-act="nav" data-v="${id}">${icon(id)}${t}${id==='inbox'&&state.inputs.length?'<i>'+state.inputs.length+'</i>':''}</button>`).join('');
  $('#crumb').innerHTML=icon(tab)+nav[tab];
  $('#jump').innerHTML=icon('query',17)+'搜索工具、模板、文件<kbd>'+(navigator.platform.includes('Mac')?'⌘':'Ctrl')+' K</kbd>';
  $('#local').textContent=state.busy?'正在处理':'本机处理';
  $('#refresh').innerHTML=icon('refresh');$('#folder').innerHTML=icon('folder')+'工作目录';
  $('#env').innerHTML=icon('tools')+'环境检查';
  $('#help').innerHTML=icon('file')+'功能指南';
  content.innerHTML=({home,inbox,catalog,tools:toolbox,query,rules,time:records,clock:timers})[tab]();
  if($('#question')){
    const form=$('#question');
    form.scopeControls=mountScope(form,{act,tip,h});
    libraryHint(form);
  }
  if(innerWidth<=760)$('#menu').scrollLeft=Math.max(0,$('#menu .active').offsetLeft-52);
}
async function reload(next=tab){
  const id=++navigation,data=await act('state');
  if(navigation!==id)return;
  state=data;tab=next;render();
}
const active=()=>state.jobs.filter(j=>!j.archived);
const pick=()=>btn('upload','导入文件','primary','','upload');
function cards(keys){
  return keys.map((k,i)=>{
    const [name,desc,ic]=tools[k];
    return `<button data-act="tool" data-v="${k}" class="card"><span class="bar">${tile(ic,i)}${icon('arrow',17)}</span><h3>${name}</h3><p>${desc}</p></button>`;
  }).join('');
}
function jobs(list){
  if(!list.length)return empty('这里还没有任务','导入要处理的文件，完成后可在此查看结果。',pick());
  return '<div class="box">'+list.map(j=>`<div class="item">${tile(tools[j.cmd]?.[2]||'report')}<button class="grow" data-act="${j.archived?'restore':'detail'}" data-v="${j.id}">${h(j.title)}<small>${j.timer?(j.timer.manual?'计划重试 · ':'定时执行 · '):''}${when(j.created)}　${h(j.error?.slice(0,70)||j.detail||'处理中')}</small></button>${badge(j.archived?'已撤销':j.state)}${btn(j.archived?'restore':'detail',j.archived?'恢复':'查看','link',j.id)}</div>`).join('')+'</div>';
}
function home(){
  return `<section class="hero">${art}<small>本地工作区 · V4.0</small><h1>${state.inputs.length?'收件箱有 '+state.inputs.length+' 份文件':'今天，先处理哪份文件？'}</h1><p>${state.inputs.length?'查看文件分类、重复项和匹配的处理方式，确认后再执行。':'把表格、文档或图片拖到这里，原件不变。'}</p>
  <div class="actions">${state.inputs.length?btn('nav','查看收件箱','','inbox','inbox'):pick()}${btn('assistant','描述工作目标','ghost','','search')}</div></section>
  ${section('常用工具',btn('nav','全部工具','link','tools','arrow'))}<div class="grid quick">${cards(['check','mask','report','extract'])}</div>
  ${active().length?section('最近任务',btn('nav','全部记录','link','time','arrow'))+jobs(active().slice(0,4)):section('第一次使用')+onboarding()}`;
}
function onboarding(){
  return '<div class="grid welcome">'+[
    ['rules','让它学会你的做法','用原表和成品学习，再拿下个月的表验证。','规则学习'],
    ['catalog','按岗位选模板','浏览 '+templates.length+' 套模板，查看所需字段和格式。','岗位模板'],
    ['query','用中文查数据','查销售排名、合同编号，定位到原文件。','查数与检索']
  ].map(([id,title,desc,label],i)=>'<button class="card" data-act="nav" data-v="'+id+'"><span class="bar">'+tile(id,i+1)+'<span class="go">'+label+icon('next',14)+'</span></span><h3>'+title+'</h3><p>'+desc+'</p></button>').join('')+'</div>';
}
function inbox(){
  const list=(files,shelf=false)=>'<div class="box">'+files.map(f=>`<div class="item">${tile('file',1)}<div class="grow">${h(f.name)}<small>${Math.ceil(f.size/1024)} KB</small></div>
    ${shelf?'':btn('choose','处理','link',f.name)}${btn(shelf?'take':'shelve',shelf?'放回':'移出','link',f.name)}</div>`).join('')+'</div>';
  return bar('收件箱','导入的是本地副本。不会修改原文件。',btn('inputFolder','打开目录','ghost','','folder')+pick())+
    `<button class="drop" data-act="upload">${icon('upload')}拖放文件到此处，或点击选择</button>`+
    section('当前文件（'+state.inputs.length+'）',state.inputs.length?btn('scan','识别并推荐','primary','','scan'):'')+
    (state.inputs.length?list(state.inputs):empty('等待导入','选择文件或将文件拖到此处。',pick()))+
    (state.shelf.length?section('已移出，可随时放回')+list(state.shelf,true):'');
}
function toolbox(){
  const groups=[
    ['表格处理',['combine','collect','lookup','diff','reconcile','check','clean','mask','report']],
    ['文档与归档',['extract','organize','fill','convert']],
    ['台账与流程',['tasks','index','run','infer','apply-multi','workflow']]
  ];
  return bar('工具箱','先选要完成的工作。结果单独保存，原件不变。',btn('tool','智能收件箱','ghost','inbox','inbox')+btn('env','环境检查')+pick())+
    groups.map(([title,items])=>section(title)+'<div class="grid tools">'+cards(items)+'</div>').join('');
}
const tpl=id=>templates.find(t=>t.id===id);
function listTemplates(text=''){
  const list=templates.filter(t=>(role==='全部'||t.role===role)&&ui.matches(text,[t.id,t.role,t.title,t.description,...t.fields]));
  return list.length?list.map((t,i)=>`<button class="card" data-act="template" data-v="${t.id}"><span class="bar"><span class="badge tone${i%4}">${h(t.role)}</span>${icon('arrow',16)}</span><h3>${h(t.title)}</h3><p>${h(t.description)}</p><small>${h(t.fields.slice(0,4).join('、'))}${t.fields.length>4?'…':''}</small></button>`).join(''):empty('没有匹配的模板','换个关键词，或选择全部岗位。');
}
function tabs(list,current,action){return '<div class="tabs">'+list.map(n=>btn(action,n,current===n?'active':'',n)).join('')+'</div>';}
function catalog(){
  return bar('岗位模板','共 '+templates.length+' 套，每套均可查看所需字段并预演。','<input class="search" id="find" type="search" placeholder="搜索岗位、任务或字段" aria-label="搜索模板">')+
    tabs(['全部',...new Set(templates.map(t=>t.role))],role,'role')+'<div class="grid tools" id="templates">'+listTemplates()+'</div>';
}
let taskText='';
function recordList(){
  const all=ui.listJobs(state.jobs,filter,taskText);
  return all.length?jobs(all):empty('没有对应的任务',taskText?'请更换关键词或清除筛选。':'完成的任务会显示在这里。',taskText||filter!=='全部'?btn('clearJobs','清除筛选'):'');
}
function records(){
  return bar('任务记录','撤销只移动结果目录，可随时恢复。','<input type="search" id="jobSearch" class="search" placeholder="搜索任务、文件名或错误" aria-label="搜索任务" value="'+h(taskText)+'">')+
    tabs(['全部','运行中','已完成','需核对','已暂停','失败','已中断','已撤销'],filter,'filter')+'<div id="recordList">'+recordList()+'</div>';
}
function timers(){return timerPanel(state,{bar,btn,tile,badge,h,tip,empty});}

// Keep an open plan board current without resetting expanded details or
// stealing focus from a confirmation dialog.
let checkingTimers=false;
async function refreshTimers(){
  if(checkingTimers||tab!=='clock'||dialog.open||document.hidden)return;
  checkingTimers=true;
  const activePage=navigation;
  try{
    const data=await act('state');
    if(tab!=='clock'||dialog.open||navigation!==activePage)return;
    const changed=JSON.stringify(state.timers)!==JSON.stringify(data.timers)||
      state.busy!==data.busy||JSON.stringify(state.jobs)!==JSON.stringify(data.jobs);
    if(!changed)return;
    const expanded=new Set([...content.querySelectorAll('.timerCard details[open]')].map(e=>e.closest('article').dataset.timer+' '+e.className));
    state=data;render();
    for(const el of content.querySelectorAll('.timerCard details'))
      el.open=expanded.has(el.closest('article').dataset.timer+' '+el.className);
  }catch{if(tab==='clock')$('#local').textContent='连接中断，请刷新';}
  finally{checkingTimers=false;}
}
setInterval(refreshTimers,8000);

const choice=(key,label,arr,value='',required=false,wide=false)=>`<label class="field ${wide?'wide':''}"><span>${h(label)}</span><select name="${key}" ${required?'required':''}>${arr.map(v=>{
  const [id,t]=Array.isArray(v)?v:[v,v];return `<option value="${h(id)}" ${value===id?'selected':''}>${h(t)}</option>`;}).join('')}</select></label>`;
const field=(name,label,placeholder='',required=false,wide=false,value='',type='text')=>`<label class="field ${wide?'wide':''}"><span>${h(label)}</span><input type="${type}" name="${name}" value="${h(value)}" placeholder="${h(placeholder)}" ${required?'required':''}></label>`;
const yes=(name,text,checked=false)=>`<label class="check wide"><input type="checkbox" name="${name}" value="1" ${checked?'checked':''}>${h(text)}</label>`;
const sheet=()=>field('sheet','工作表名（选填）','仅一张表时无需填写');
const nameField=()=>field('name','命名列（选填）','例如 姓名');
const tableType=/\.(csv|xlsx|tsv)$/i,docs=/\.(txt|md|pdf|docx|png|jpe?g|tiff?|heic|bmp|webp)$/i;
function files(label='数据表',key='file',match=tableType,optional=false){
  const list=state.inputs.map(f=>f.name).filter(f=>match.test(f));
  if(optional==='整个收件箱'){
    return choice(key,label,[['',list.length?'请明确选择处理范围':'请先导入匹配的文件'],...list,
      ...(list.length?[['@batch','整个收件箱（全部匹配文件）']]:[])],ui.sourceChoice(list,selectedFile),true,true);
  }
  return choice(key,label,[['',optional?(optional===true?'不使用':optional):list.length?'请选择文件':'请先导入匹配的文件'],...list],key==='file'?(selectedFile||(!optional&&list.length===1?list[0]:'')):'',!optional,true);
}
const multiTools=['combine','collect','lookup','diff','reconcile'];
const sheetPair=(label,right=false)=>field(right?'right-sheet':'sheet',label+'的工作表（选填）',right?'默认同左表，或单独指定':'可读取表头后选择');
function tableList(pattern=tableType,ledger=false){
  const files=state.inputs.filter(x=>pattern.test(x.name));
  if(!files.length)return '';
  return '<fieldset class="wide tableList"><legend>'+(ledger?'新增任务清单（可多选）':'勾选要处理的表格')+'</legend>'+
    '<div class="bar"><small id="pickedCount" aria-live="polite"></small>'+btn('toggleTables','全选','link')+'</div>'+
    (files.length>6?'<input type="search" id="tableFilter" aria-label="按文件名筛选" placeholder="按文件名筛选">':'')+
    (ledger?'<small class="taskScope" role="status"></small>':'')+
    '<div class="listBody">'+files.map(({name})=>'<label class="check"><input type="checkbox" name="files" value="'+h(name)+'" '+(name===selectedFile||files.length===1?'checked':'')+'>'+h(name)+'</label>').join('')+'</div></fieldset>';
}
function wireTables(form,linked){
  const list=form.querySelector('.tableList'),boxes=[...form.querySelectorAll('[name="files"]')];
  const toggle=list.querySelector('button'),filter=$('#tableFilter');
  const scope=list.querySelector('.taskScope'),prior=scope&&form.elements.other;
  const shown=()=>boxes.filter(b=>!b.disabled&&!b.closest('label').hidden);
  const count=()=>{
    const visible=shown(),picked=boxes.filter(b=>b.checked);
    const total=boxes.filter(b=>!b.disabled).length;
    $('#pickedCount').textContent='已选 '+picked.length+' / '+total+' 份'+(visible.length<total?' · 当前显示 '+visible.length+' 份':'');
    if(scope&&linked?.role==='previous')scope.textContent=picked.length?'将与关联的上期台账合并。':'本次仅滚动关联的上期台账。';
    else if(scope&&linked?.role==='new')scope.textContent='加上关联的清单，共 '+(picked.length+1)+' 份新增清单。'+(prior.value?'另含上期台账。':'');
    else if(scope)scope.textContent=prior.value?(picked.length?'将合并新清单和上期进度。':'本次仅滚动上期台账。')+'上期文件已从新增选项中排除。':
      (picked.length?'本次从新增清单建立台账。':'勾选新增任务，或只在上方选择一份上期台账。');
    toggle.disabled=!visible.length;
    toggle.textContent=(visible.every(b=>b.checked)?'取消全选':'全选')+(visible.length<boxes.length?'当前结果':'');
  };
  if(filter){
    filter.oninput=e=>{
      e.stopPropagation();
      for(const b of boxes)b.closest('label').hidden=!ui.matches(filter.value,[b.value]);
      count();
    };
    filter.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  }
  if(prior){
    const update=()=>{
      for(const b of boxes){
        b.disabled=b.value===prior.value;
        if(b.disabled)b.checked=false;
      }
      count();
    };
    prior.addEventListener('change',update);
    update();
  }
  list.addEventListener('change',count);
  toggle.onclick=e=>{
    e.stopPropagation();
    const visible=shown(),pick=visible.some(b=>!b.checked);
    for(const b of visible)b.checked=pick;
    list.dispatchEvent(new Event('input',{bubbles:true}));
    list.dispatchEvent(new Event('change'));count();
  };
  count();
}
function dialogForm(title,form,info='',button='开始处理',before='',after=''){
  modal(title,before+`<form id="form"><div class="form">${form}</div>${info?tip(info):''}<div id="preview" aria-live="polite"></div><footer>${after}${btn('close','取消','ghost')}<button type="submit" class="primary">${h(button)}</button></footer></form>`);
}

function tool(k,t='',file='',previous=null){
  if(file&&!state.inputs.some(f=>f.name===file))return modal('文件已移出',tip('找不到「'+file+'」。请放回原文件，或在收件箱重新选择。','warn')+btn('nav','返回收件箱','primary','inbox'));
  if(multiJob(k)){
    const q=multiDraft(k,previous,file,state.env.artifact);
    const helpers={h,btn,table,tip,choice,when,act,start,fail,matches:ui.matches,tab};
    modal(tools[k][0],multiForm(state,q,helpers,previous?._checkScope),true);
    mountMulti($('#form'),q,state,helpers);
    return;
  }
  selectedFile=file;
  if(k==='tasks')previous=ui.taskDraft(previous);
  const linked=k==='tasks'?previous?.taskSource:null;
  const title=tools[k][0],item=tpl(t);
  const lite=yes('lite','轻量模式，只输出网页、文本与 CSV',!state.env.artifact||!state.env.python?.docx);
  const forms={
    collect:()=>tableList(/\.(csv|tsv)$/i),
    combine:()=>tableList()+field('by','按哪列拆分（选填）','例如 部门，留空只合并')+field('key','唯一列（选填）','例如 工号，重复或空值待复核')+sheet(),
    lookup:()=>files('主表 · 要补充的表格')+field('key','主表匹配列','例如 工号',true)+sheetPair('主表')+
      files('参照表 · 从这里查找信息','other')+field('right-key','参照表匹配列（选填）','默认与主表匹配列相同')+sheetPair('参照表',true)+
      field('fields','从参照表补入哪些列','读取参照表表头后点选，或输入 部门,岗位',true,true),
    diff:()=>files('上期表 · 变更前')+files('本期表 · 变更后','other')+sheetPair('上期')+sheetPair('本期',true)+field('key','匹配列','工号，或 姓名,部门',true)+field('fields','只比较这些列（选填）','例如 部门,岗位'),
    reconcile:()=>files('订单表 · 应收')+field('key','订单号列','例如 订单号',true)+field('amount','订单金额列','例如 应收金额',true)+files('回款表 · 实收','other')+field('right-key','回款表单号列（选填）','默认与订单号列相同')+field('right-amount','到账金额列（选填）','默认与订单金额列相同')+sheetPair('订单')+sheetPair('回款',true),
    clean:()=>files('要清洗的表格')+sheet()+
      field('trim','去除首尾空格的列（选填）','例如 姓名,部门，输入 * 处理所有列',false,true)+
      field('dates','统一日期的列（选填）','例如 入职日期，统一为 YYYY-MM-DD',false,true)+
      '<div class="wide excelDateOption" hidden>'+yes('excel-dates','同时转换所选列中的原生 Excel 日期')+
      '<small>只转换格式明确且不含时间的数字日期，需 Python 3.10+。不勾选时，所选日期列中的数字会留待复核。</small></div>'+
      yes('dedupe','移出原始内容完全相同的重复行，每组保留第一行'),
    check:()=>files('本期表格')+field('sheet','本期工作表（选填）','留空检查所有工作表')+field('key','查重字段（选填）','默认识别单号、工号等')+
      field('required','必填列（选填）','客户,电话',false,true)+files('对比上期（选填）','other',tableType,true)+
      field('previous-sheet','上期工作表（选填）','默认沿用本期表名')+field('threshold','行数变化提醒（%）','默认 30'),
    mask:()=>files()+field('sheet','工作表名（选填）','留空处理全部工作表',false,true)+
      field('fields','所有选中表都要遮盖的列（选填）','例如 客户编码,合同号',false,true)+
      '<input type="hidden" name="sheet-fields"><section class="wide maskScope" aria-live="polite"></section>',
    report:()=>files('本期表')+field('sheet','本期工作表（选填）','多张表时请读取表头选择',false,true)+
      files('上期表','other')+field('previous-sheet','上期工作表（选填）','默认沿用本期表名，同一文件须选择其他页',false,true)+field('group','分组列','门店',true)+field('value','指标列','销售额（元）',true)+field('goal','目标（选填）','例如 10000')+field('threshold','波动提醒（%）','默认 20')+field('date','日期列（选填）','用于每日走势')+choice('period','报告类型',['月报','周报','日报'])+choice('theme','汇报配色',['蓝','绿'])+field('label','期间（选填）','例如 2026 年 11 月',false,true)+lite,
    catalog:()=>files()+sheet()+field('as-of','核查日期（选填）','',false,false,'','date'),
    extract:()=>files('资料','file',docs,'整个收件箱')+field('fields','提取字段（选填）','姓名,部门,金额',false,true),
    convert:()=>files('Word 文档','file',/\.docx$/i,'整个收件箱'),
    fill:()=>files('模板（含 {{姓名}} 等占位符）','file',/\.docx$/i)+files('名单','other')+nameField()+sheet()+yes('pdf','同时导出 PDF（需要 LibreOffice）'),
    organize:()=>files('名册（选填）','other',tableType,true)+field('required','材料清单（选填）','身份证,简历,培训证明')+nameField()+field('template','归档路径（选填）','例如 {归属}/{材料}-{原名}',false,true),
    workflow:()=>files('多步方案','file',/\.json$/i),
    run:()=>choice('rule','已启用的规则库',[['','选择规则库'],...state.enabledRules],t,true,true)+files('新的原表')+files('用人工成品核对（选填）','other',tableType,'只处理新原表，不核对成品')+field('target-sheet','成品工作表（选填）','多张表时请选择一张',false,true)+yes('csv','输出 CSV',!state.env.artifact),
    tasks:()=>taskSourceCard(linked,{h,tip})+files('上期台账（选填）','other',tableType,'本次不滚动上期台账')+tableList(tableType,true)+
      field('as-of','核查日期（留空按运行当天）','',false,true,'','date'),
    index:()=>'',inbox:()=>''
  };
  const tips={
    run:'请选择未参与学习的新原表。核对时请另选同批次的人工成品，先预演再保存。按位置逐格比较，顺序不同也会提示。',
    lookup:'主表可以多次引用同一个编号。参照表的编号需唯一，未匹配或重号时会标出待复核。原有列会保留。',
    clean:'至少选一项。按照清洗前的原始值去重。结果另存 CSV，待复核和已排除行分开记录。修改明细含原值，请勿直接分享。',
    collect:'每份文件单独一张工作表，首行冻结。按下方预览顺序生成新的工作簿，保留原件。',
    tasks:linked?.role==='previous'?'当前使用原任务生成的完整台账。如有人工修订版，请移除关联，导入修订版并选为上期台账。':
      linked?'已关联一份新增清单。可补充其他清单或选择上期台账。请勿重复勾选同一份内容。':
      '新增清单请包含任务、负责人、截止日期，建议填写任务编号。上期请选择修订过的完整台账。先核对提醒范围，草稿只保存在本机。',
    combine:'勾选多份可按列名合并。只拆一张表时，勾选它并填写拆分列。每行保留来源。',
    diff:'按两期都能唯一识别一行的列匹配。可用逗号分隔多列。重复或空值会单列复核。',
    reconcile:'一笔订单可对应多笔回款，退款填负数。差额按应收减去净回款计算。请使用相同币种和单位。',
    check:'只列出问题和处理建议，疑似重复不会自动删除。',mask:'默认识别常见个人信息和薪酬列。导出为 CSV，公式不保留，隐藏行不导出。请逐列复核再分享。',report:'请用相同单位、覆盖对应期间的两份表。按原表字段名填写。',extract:'识别结果保留原文，图片和扫描页需要复核。',organize:'扫描整个收件箱。默认按文件类型复制归档，有名册和材料清单时会列出缺件。',workflow:'文件路径相对于收件箱。先检查方案是否可信，执行时保留断点。',inbox:'扫描整个收件箱，只推荐操作，不会执行建议或改动原件。',index:'将收件箱中的表格和文档内容存入本机 SQLite 快照，包含原文。资料变化后需重建。'};
  const listTool=['combine','collect','tasks'].includes(k),needsPreview=['clean','collect','mask','tasks'].includes(k);
  const preview=[...multiTools,'tasks','clean','check','mask','catalog','inbox','workflow','report','run','organize'].includes(k);
  const before=item?'<p>'+h(item.description)+'</p><details class="sample" open><summary>所需字段和格式</summary>'+table([item.fields,item.formats])+'</details>':'';
  dialogForm(item?.title||title,forms[k](),tips[k]||'结果保存到新的独立目录，原件不变。',k==='index'?'建立本地索引':k==='clean'?'保存清洗结果':k==='collect'?'保存工作簿':k==='mask'?'保存脱敏副本':k==='tasks'?'保存台账和草稿':'开始处理',before,preview?btn('preview',k==='clean'?'预演清洗':k==='collect'?'预览工作表':k==='mask'?'预演脱敏':k==='tasks'?'预演台账':'先预演'):'');
  const form=$('#form');
  if(listTool&&!linked&&!form.querySelector('.tableList')||form.querySelector('select[required] option:only-child[value=""]')||!state.inputs.length&&['index','convert','extract','inbox','organize'].includes(k)){
    const initial=Object.fromEntries([...form.querySelectorAll('input[type=checkbox]:checked')].filter(x=>x.name!=='files').map(x=>[x.name,x.value]));
    dialog.dataset.resume=JSON.stringify({tab,tool:k,template:t,params:previous||initial});
    const noRule=k==='run'&&!state.enabledRules.length;
    form.innerHTML=tip(noRule?'先从一对原表和成品学习一套规则，核对后启用。':k==='collect'?'请先导入 CSV 或 TSV，每份文件会成为一张工作表。':'收件箱中还没有匹配的文件。导入后可继续设置。')+`<footer>${noRule?btn('nav','去学习','primary','rules'):pick()}</footer>`;
    return;
  }
  const params=()=>{
    const data=new FormData(form),q={...Object.fromEntries(data),cmd:k,...(item?{template:t}:{})};
    if(listTool)q.files=data.getAll('files');
    if(linked)q.taskSource=linked;
    for(const key of ['sheet-fields','header','right-header','previous-header','previous-sheet','target-header','target-sheet'])if(q[key]==='')delete q[key];
    if(k==='report'&&!/\.xlsx$/i.test(q.other))delete q['previous-sheet'];
    if(k==='run'&&!q.other){delete q['target-sheet'];delete q['target-header'];}
    if(k==='check'&&!q.other){delete q['previous-header'];delete q['previous-sheet'];delete q.threshold;}
    delete q.pickSheet;delete q.pickRight;delete q.confirmFiles;delete q.confirmScope;delete q.confirmMissing;
    return q;
  };
  if(previous)ui.restoreForm(form.elements,previous);
  const available=state.inputs.map(f=>f.name);
  const missing=listTool?previous?.files?.filter(n=>!available.includes(n))||[]:[];
  const absent=ui.absentSources(previous,available);
  if(absent.length){
    form.querySelector('.form').insertAdjacentHTML('beforebegin',tip('上次选用的文件已移出。请放回、改选文件，或确认不再使用可选文件。'+absent.map(key=>previous[key]).join('、'),'warn'));
    form.querySelector('footer').insertAdjacentHTML('beforebegin',yes('confirmMissing','我已核对缺少的文件及当前选择'));
    form.elements.confirmMissing.required=true;
  }
  if(previous?._checkScope){
    form.querySelector('footer').insertAdjacentHTML('beforebegin',yes('confirmScope',k==='mask'?'我已核对导入结果，会重新确认每张表的遮盖范围':k==='tasks'?'我已区分上期台账和本次新增任务清单':'我已核对导入结果和本次处理范围'));
    form.elements.confirmScope.required=true;
  }
  form.captureDraft=()=>{
    const data=ui.keepSources(params(),missing,available);
    for(const key of absent)if(!data[key])data[key]=previous[key];
    if(previous?._checkScope)data._checkScope=true;
    if(previous?._fromCheck&&form.elements.file.value===previous.file&&data.file===previous.file&&data.sheet===(previous.sheet||'')&&String(data.header||'')===String(previous.header||'')){
      data._fromCheck=true;data._copies=previous._copies;
      if(previous._excelDateHint)data._excelDateHint=previous._excelDateHint;
    }
    return data;
  };
  form.importContext=()=>({tab,tool:k,template:t,params:form.captureDraft()});
  if(linked){
    if(linked.role==='previous'){
      form.elements.other.disabled=true;
      form.elements.other.closest('label').hidden=true;
    }
    form.querySelector('[data-detach-source]').onclick=()=>{
      const draft=form.captureDraft();
      delete draft.taskSource;
      tool('tasks','','',draft);
      toast('已移除本次关联，原任务和文件仍保留。');
    };
  }
  const anchor=form.querySelector('.form');
  const info=k==='collect'?'仅显示 CSV、TSV · 最多 50 份、16 MiB、50 万格':k==='tasks'?'CSV、TSV 或单表 XLSX · 最多 100 份新增清单':multiTools.includes(k)?'支持 XLSX、CSV、TSV':'导入后请核对文件和设置';
  anchor.insertAdjacentHTML('beforebegin','<div class="bar tableImport"><small>'+info+'</small>'+btn('upload','补充导入','link','','upload')+'</div>');
  if(multiTools.includes(k)||listTool){
    if(listTool){
      if(form.querySelector('.tableList'))wireTables(form,linked);
      if(missing.length){
        anchor.insertAdjacentHTML('afterbegin',tip('以下原表已移出，请放回或重新选择。'+missing.join('、'),'warn'));
        anchor.insertAdjacentHTML('beforeend',yes('confirmFiles','我已核对本次勾选的表格，确认按当前范围处理'));
        form.elements.confirmFiles.required=true;
      }
    }
    if(!listTool)wireColumns(form,k,true,previous);
  }
  if(k==='check'){
    const prior=form.elements.other;
    const sync=()=>{
      for(const key of ['previous-sheet','threshold']){
        const input=form.elements[key];
        input.closest('label').hidden=!prior.value;
        input.disabled=!prior.value;
      }
    };
    prior.addEventListener('change',()=>{form.elements['previous-sheet'].value='';sync();});
    sync();wireColumns(form,k,true,previous);
  }
  if(k==='run'){
    const target=form.elements.other,sheet=form.elements['target-sheet'];
    const sync=()=>{
      sheet.disabled=!/\.xlsx$/i.test(target.value);
      sheet.closest('label').hidden=sheet.disabled;
      if(sheet.disabled)sheet.value='';
    };
    target.addEventListener('change',()=>{sheet.value='';sync();});
    sync();wireColumns(form,k,true,previous);
  }
  if(k==='catalog'||k==='report')mountBusiness({form,tool:k,act,h,tip});
  if(k!=='collect'&&[...multiTools,'clean','check','mask'].includes(k))wireColumns(form,k,false,previous);
  if(k==='clean'){
    const scope=['file','sheet','header','dates'].map(key=>form.elements[key]);
    const option=form.querySelector('.excelDateOption'),box=form.elements['excel-dates'];
    let last;
    const sync=()=>{
      const values=scope.map(x=>x.value);
      option.hidden=!/\.xlsx$/i.test(values[0])||!values[3].trim();
      box.disabled=option.hidden;
      if(box.disabled||last&&values.some((v,i)=>v!==last[i]))box.checked=false;
      last=values;
    };
    for(const input of scope)for(const event of ['input','change'])input.addEventListener(event,sync);
    sync();
  }
  const runButton=form.querySelector('[type=submit]'),previewButton=form.querySelector('[data-act="preview"]');
  const requiresPreview=()=>needsPreview||k==='run'&&!!form.elements.other.value||!!(form.querySelector('.headerPicker [name=header]')?.value||form.elements['right-header']?.value||form.elements['previous-header']?.value);
  function previewStep(ready){
    if(!previewButton)return;
    const required=requiresPreview();
    runButton.hidden=required&&!ready;
    if(k==='run'){
      runButton.textContent=required?'保存结果与核对报告':'开始处理';
      previewButton.textContent=required?'预演核对':'先预演';
    }
    previewButton.hidden=required&&ready;
    if(!needsPreview)previewButton.className=required?'primary':'ghost';
  }
  previewStep(false);
  if(needsPreview){
    previewButton.className='primary';
    form.querySelector('footer').append(previewButton);
    previewStep(false);
    if(k==='clean'&&previous?._fromCheck&&form.elements.file.value===previous.file){
      form.insertAdjacentHTML('afterbegin',tip('已带入这张表的体检建议，请核对列名。'+
        (previous._excelDateHint?'「'+previous._excelDateHint+'」含原生 Excel 日期，确认要转换时请勾选。':'')+
        (previous._copies?'发现 '+previous._copies+' 行疑似完全重复，确认后可勾选移出。':'去重默认关闭。')));
      const suggestion=form.firstElementChild;
      const resetHints=()=>{
        if(!suggestion.isConnected)return;
        form.elements.trim.value=form.elements.dates.value='';
        form.elements.dedupe.checked=false;
        suggestion.replaceWith(document.createTextNode('已切换数据来源，请按当前表格重新选择清洗范围。'));
        for(const key of ['trim','dates'])form.elements[key].dispatchEvent(new Event('input',{bubbles:true}));
      };
      form.elements.file.addEventListener('change',resetHints);
      form.elements.sheet.addEventListener('input',resetHints);
      form.elements.header.addEventListener('input',resetHints);
    }
  }
  let stamp='',revision=0,maskState={};
  const scope=k==='mask'?scopedMaskEditor(form,{h,preview:previewButton,fail}):null;
  if(k==='mask')for(const field of ['file','sheet','header']){
    form.elements[field].addEventListener('input',()=>{maskState={};scope.reset();});
  }
  form.oninput=()=>{if(['catalog','report','reconcile'].includes(k))runButton.textContent='开始处理';revision++;stamp='';previewStep(false);$('#preview').replaceChildren();$('#error').hidden=true;};
  form.onsubmit=submit(()=>{
    if(requiresPreview()&&!stamp){previewButton.click();return;}
    const q=params();
    if(q.file==='@batch')q.file='';
    ui.validatePair(k,q);
    return start(stamp?{...q,previewStamp:stamp}:q).catch(error=>{
      if(form.isConnected&&stamp){
        stamp='';previewStep(false);
        form.querySelector('#preview').replaceChildren();
        previewButton.textContent='重新预演';
      }
      throw error;
    });
  });
  if(preview)form.querySelector('[data-act="preview"]').onclick=async e=>{
    if(!form.reportValidity())return;
    const el=e.currentTarget,rev=++revision,run=form.querySelector('[type=submit]');
    stamp='';el.disabled=run.disabled=true;$('#error').hidden=true;$('#preview').innerHTML=tip('正在预演，本次不会保存产物。');
    try{const q=params();ui.validatePair(k,q);const result=await act('preview',{params:q});
      if(form.isConnected&&dialog.open&&rev===revision){stamp=result.previewStamp;previewStep(true);
        if($('.sample'))$('.sample').open=false;
        $('#preview').innerHTML='<div class="previewTitle">预演结果 <small>尚未保存</small></div>'+summary(result,k,q);
        if(k==='clean')for(const button of form.querySelectorAll('[data-add-date]'))button.onclick=()=>{
          const input=form.elements.dates;
          input.value=[input.value.trim(),button.dataset.addDate].filter(Boolean).join('、');
          input.dispatchEvent(new Event('input',{bubbles:true}));
          const box=form.elements['excel-dates'];
          box.scrollIntoView({block:'center'});box.focus();
        };
        const metric=form.querySelectorAll('[data-fix-metric]');
        for(const button of metric)button.onclick=()=>{
          const input=form.elements[button.dataset.fixMetric];
          input.scrollIntoView({block:'center'});input.focus();input.select();
        };
        if(k==='tasks')run.textContent=result.reminders?'保存台账和草稿':'保存台账';
        if(k==='report')run.textContent=metric.length?'保存暂估汇报':'开始处理';
        if(k==='catalog')run.textContent=result.unitReview?'保存待复核结果':'开始处理';
        if(k==='reconcile')run.textContent=form.querySelector('[data-fix-amount]')?'保存待复核结果':'开始处理';
        for(const button of form.querySelectorAll('[data-fix-amount]'))button.onclick=()=>{
          const input=form.elements[button.dataset.fixAmount];
          input.scrollIntoView({block:'center'});input.focus();input.select();
        };
        if(k==='run'&&(result.compare?.通过===false||result.unitReview))run.textContent='保存需核对的结果';
        if(k==='mask'){
          run.textContent=result.masked?'保存脱敏副本':'保存未遮盖副本';
          mountMask(form.querySelector('.maskPanel'),result,{h,state:maskState,...scope,add:name=>{
            const input=form.elements.fields;
            try{input.value=addMaskField(input.value,name);}catch(e){fail(e);return;}
            input.dispatchEvent(new Event('input',{bubbles:true}));
            previewButton.click();
          }});
        }
        $('#preview').scrollIntoView({block:'start'});
      }
    }
    catch(err){if(form.isConnected&&dialog.open&&rev===revision){stamp='';previewStep(false);$('#preview')?.replaceChildren();fail(err);}}finally{el.disabled=run.disabled=false;}
  };
}
function multiFieldPicker(input){
  const el=document.createElement('div');
  el.className='wide fieldChoices';el.hidden=true;el.dataset.for=input.name;
  el.setAttribute('role','group');
  el.setAttribute('aria-label',input.closest('label').querySelector('span').textContent);
  input.closest('label').after(el);
  const sync=()=>{
    const current=new Set(ui.columnNames(input.value));
    for(const b of el.querySelectorAll('button'))b.setAttribute('aria-pressed',String(current.has(b.dataset.column)));
  };
  input.addEventListener('input',sync);
  el.onclick=e=>{
    const b=e.target.closest('[data-column]');
    if(!b)return;
    input.value=ui.toggleColumn(input.name==='trim'&&input.value.trim()==='*'?'':input.value,b.dataset.column);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  };
  return (columns=[])=>{
    const names=[...new Set(columns.map(x=>x.trim()).filter(x=>x&&x!=='*'&&!x.startsWith('--')&&!/[，,、]/.test(x)))];
    el.hidden=!names.length;
    el.innerHTML=names.length?'<small>点选多列，再点一次可取消</small><div>'+names.map(n=>
      '<button type="button" data-column="'+h(n)+'">'+h(n)+'</button>').join('')+'</div>':'';
    sync();
  };
}
function wireColumns(form,k,right=false,previous=null){
  const group=k==='combine',file=group?form.querySelector('.tableList'):form.elements[right?'other':'file'];
  const filename=()=>group?file.querySelector('input[name=files]:checked')?.value:file.value;
  const fields=right?({lookup:['right-key','fields'],reconcile:['right-key','right-amount']}[k]||[]):
    ({learn:[],clean:['trim','dates'],report:['group','value','date'],mask:['fields'],combine:['by','key'],lookup:['key'],diff:['key','fields'],reconcile:['key','amount']}[k]||['key','required']);
  const sheet=form.elements[right?(k==='run'?'target-sheet':k==='check'?'previous-sheet':'right-sheet'):k==='learn'?'source-sheet':'sheet'],picker=right?'pickRight':'pickSheet',listId=right?'rightHeadings':'headings';
  const slot=document.createElement('div');slot.className='wide columnPicker';
  (group?file:file.closest('label')).after(slot);
  const multiple=k==='clean'||k==='mask'?fields:k==='check'&&!right?['required']: fields.includes('fields')&&['diff','lookup'].includes(k)?['fields']:[];
  const chips=multiple.map(name=>multiFieldPicker(form.elements[name]));
  let ticket=0,sheets=[];
  const editor=['clean','combine','diff','lookup','reconcile','check','mask','run','learn'].includes(k)?
    mountHeaderPicker({form,slot,k,right,filename,sheet,previous,read,initial,act,h,tip}):null;
  function clear(){
    for(const show of chips)show();
    for(const key of fields)form.elements[key].removeAttribute('list');
  }
  function initial(){
    ticket++;sheets=[];clear();
    const name=filename();
    slot.innerHTML=name?btn('columns',k==='run'?'核对成品表头':k==='learn'?'核对原表表头':group?'读取首份表头，选择字段':'读取表头，选择字段','link',right?'right':'left','scan'):'';
  }
  function display(){
    if(!sheets.length)return;
    const name=filename(),excel=/\.xlsx$/i.test(name);
    const fallback=right&&k!=='run'&&(k!=='check'||/\.xlsx$/i.test(form.elements.file.value))?form.elements.sheet.value.trim():'';
    const s=excel?ui.headingSheet(sheets,sheet.value,fallback):sheets[0];
    // Reading headings alone must never change the effective sheet.
    const hasPicker=excel&&(sheets.length>1||!s);
    const options=[['',fallback?'沿用「'+fallback+'」':'请选择工作表'],...sheets.map(t=>t.name)];
    slot.innerHTML=(hasPicker?choice(picker,'工作表',options,s?.name||''):'')+'<div class="headingInfo"></div>';
    if(hasPicker)form.elements[picker].onchange=e=>{
      sheet.value=e.target.value;
      sheet.dispatchEvent(new Event('input',{bubbles:true}));
    };
    const target=slot.querySelector('.headingInfo');
    if(!s||s.chooseSheet){
      clear();
      const requested=sheet.value.trim()||fallback;
      target.innerHTML=requested?tip('没有找到「'+requested+'」，请从当前文件中选择工作表。','warn'):'<small>请选择工作表，确认后再读取字段。</small>';
      return;
    }
    if(s.error){clear();target.innerHTML=tip(s.error,'warn');editor?.reveal();return;}
    const names=s.columns.filter(x=>k!=='clean'||(x!=='*'&&!/[，,、]/.test(x))).map(x=>'<option value="'+h(x)+'"></option>').join('');
    const info=(group?name+' · ':'')+(excel?'「'+s.name+'」 · ':'')+'第 '+s.row+' 行 · '+s.columns.length+' 列';
    const units=percentageColumns(s.rateColumns,k);
    target.innerHTML='<small>'+h(info)+(fields.length?'。点击输入框选择字段。':'')+'</small>'+
      (units?'<small class="tableRates">'+h(units)+'</small>':'')+
      (s.nativeDates?'<small>'+h(calendarLabel(s.nativeDates))+'。</small>':'')+
      '<small class="columnNames">'+h(s.columns.slice(0,12).join('、'))+(s.columns.length>12?'…':'')+'</small><datalist id="'+listId+'">'+names+'</datalist>';
    for(const key of fields)form.elements[key].setAttribute('list',listId);
    for(const show of chips)show(s.columns);
  }
  file.addEventListener('change',e=>{
    if(e.target.id==='tableFilter')return;
    editor?.sourceChanged(group);initial();form.dispatchEvent(new Event('input'));
  });
  const changeSheet=()=>{
    if(editor&&sheets[0]?.chooseSheet&&sheet.value.trim()){
      editor.sourceChanged(true);read();
    }else if(!editor?.sourceChanged())display();
  };
  sheet.addEventListener('input',changeSheet);
  if(right&&k!=='run')form.elements.sheet.addEventListener('input',()=>{if(!sheet.value.trim()&&/\.xlsx$/i.test(filename()))changeSheet();});
  initial();
  slot.onclick=e=>{if(e.target.closest('[data-act="columns"]'))read();};
  async function read(){
    const current=++ticket,name=filename();
    if(!name)return;
    slot.innerHTML='<small>正在本机读取表头…</small>';
    try{
      const header=editor?.input.value;
      const inherit=right&&k!=='run'&&(k!=='check'||/\.xlsx$/i.test(form.elements.file.value));
      const selected=(header||k==='run'||k==='learn')&&(sheet.value.trim()||(inherit?form.elements.sheet.value.trim():''));
      const result=await act('columns',{name,tool:k,header,sheet:selected});
      if(current!==ticket||!form.isConnected)return;
      if(!result.length)throw Error('没有读到表头，请核对文件或手动填写字段名');
      sheets=result;display();
    }catch(err){if(current===ticket&&form.isConnected){initial();editor?.reveal();fail(err);}}
  }
}
function submit(fn){
  return async e=>{e.preventDefault();const b=e.currentTarget.querySelector('[type=submit]');const label=b.textContent;b.disabled=true;b.textContent='处理中…';
    try{await fn(e.currentTarget);}catch(err){fail(err);}finally{b.disabled=false;b.textContent=label;}};
}
function reportSummary(steps){
  const s=steps.find(x=>x.command==='analyze')?.result?.summary;
  if(!s)return '';
  const fmt=x=>Number.isFinite(x)?x.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
  const metrics=[[s.unitReview?'本期暂估':'本期合计',fmt(s.current)],[s.unitReview?'上期暂估':'上期合计',fmt(s.previous)],['环比变化',s.provisional||s.mom==null?'—':fmt(s.mom)+'%']];
  return '<div class="metrics">'+metrics.map(([key,value])=>'<div><small>'+key+'</small><strong>'+h(value)+'</strong></div>').join('')+'</div>'+
    (s.provisional&&!s.unitReview?tip('报送范围或明细有待核对，合计暂估。请先查看异常清单。','warn'):'');
}
function cleanSuggestions(r,q){
  const plans=ui.cleanPlans(q?.file,r);
  if(!plans.length)return '';
  const rows=plans.map(({params,copies,omitted,excelDates})=>{
    const highlights=[
      params.header?'使用第 '+params.header+' 行表头':'',
      params.trim?'去首尾空格 · '+params.trim:'',
      params.dates?'统一日期 · '+params.dates:'',
      excelDates?'发现原生 Excel 日期 · '+excelDates+'，需手动勾选转换':'',
      copies?'疑似完全重复 '+copies+' 行，去重默认关闭':'',
      omitted?'部分列名无法自动带入，请手动核对':''
    ].filter(Boolean).map(line=>'<small>'+h(line)+'</small>').join('');
    const options=JSON.stringify({...params,_fromCheck:true,_copies:copies,_excelDateHint:excelDates});
    return '<div class="item"><div class="grow"><strong>'+h(params.sheet||params.file)+'</strong>'+highlights+'</div>'+
      btn('prepareClean','设置清洗','ghost',options,'clean')+'</div>';
  });
  return '<section class="cleanSuggestions"><h3>可选清洗建议</h3><div class="box">'+rows.slice(0,4).join('')+'</div>'+
    (rows.length>4?'<details class="sample"><summary>还有 '+(rows.length-4)+' 张表</summary><div class="box">'+rows.slice(4).join('')+'</div></details>':'')+'</section>';
}
function summary(r,cmd,q){
  if(!r)return '';
  if(multiJob(cmd))return multiSummary(r,cmd,{h,tip,table});
  if(r.completed)return (r.paused?tip(r.paused,'warn'):reportSummary(r.completed))+unitResult(r,cmd,{tip},!!r.previewStamp)+'<div class="box">'+r.completed.map(s=>`<div class="item"><div class="grow"><strong>${h(s.id)}</strong>${s.result.diagnosis?'<small>'+h(s.result.diagnosis.summary)+'</small><small>'+h(s.result.diagnosis.advice)+'</small>':''}</div>${s.reused?badge('已复用'):''}${s.result.review||s.result.pending||s.result.missing||s.result.alerts||s.result.overdue||s.result.passed===false?badge('需核对'):badge('已完成')}${s.result.review?h(s.result.review)+' 项':''}${s.result.overdue?' 逾期 '+h(s.result.overdue)+' 项':''}</div>`).join('')+'</div>';
  if(cmd==='check')return '<div class="reviewTable"><small class="headerScope">'+h(headerCaption(cmd,r,q))+'</small>'+tip('检查 '+r.total+' 行，发现 '+r.review+' 项。高风险 '+r.levels.高+' 项，中风险 '+r.levels.中+' 项，低风险 '+r.levels.低+' 项。',r.review?'warn':'green')+cleanSuggestions(r,q)+(r.review>r.issues.length?'<small>按风险显示前 '+h(r.issues.length)+' 项，全部问题见保存后的体检清单。</small>':'')+
    table(r.issues.length?[['工作表','位置','字段','风险','问题','建议'],...r.issues]:[])+
    (q?.file?'<div class="actions pad">'+btn('prepareMask','用这份表设置脱敏','ghost',JSON.stringify({file:q.file,sheet:q.sheet,header:q.header}))+'</div>':'')+'</div>';
  if(cmd==='mask')return maskSummary(r,{tip});
  if(cmd==='tasks'){
    const {files,other,taskSource}=ui.taskDraft(q||{});
    const count=files.length+(taskSource?.role==='new'?1:0);
    const origin=taskSourceCard(taskSource,{h,tip,preview:true});
    const scope='<details class="taskSelection"><summary>核对输入 · 新增 '+count+' 份'+(other||taskSource?.role==='previous'?'，含上期台账':'，无上期台账')+'</summary>'+
      origin+(other?'<p>上期台账 · '+h(other)+'</p>':'')+(files.length?'<ol start="'+(taskSource?.role==='new'?2:1)+'">'+files.map(n=>'<li>'+h(n)+'</li>').join('')+'</ol>':'')+'</details>';
    return scope+taskSummary(r,{h,tip,table,preview:!!r.previewStamp});
  }
  if(cmd==='inbox')return tip(r.summary||'已检查 '+r.total+' 个文件。')+'<div class="box">'+r.files.slice(0,60).map((f,i)=>`<div class="item"><div class="grow"><strong>${h(f.file)}</strong><small>${h(f.type)}　${h(f.action)}　${h(f.reason)}</small><div class="actions">${f.templates.slice(0,3).map(id=>btn('match',tpl(id)?.title||id,'link',id+':'+encodeURIComponent(f.file))).join('')}${f.workflows.map(p=>btn('apply','应用 '+p.split('/')[0],'link',p.split('/')[0]+':'+encodeURIComponent(f.file))).join('')}</div></div>${btn('choose','选择工具','ghost',f.file)}</div>`).join('')+'</div>'+(r.files.length>60?tip('仅展示前 60 项，完整结果请查看清单。'):'');
  if(cmd==='collect')return collectionSummary(r,tip,table);
  if(cmd==='clean'||multiTools.includes(cmd)){
    const warnings=Array.isArray(r.warnings)?r.warnings:[];
    const caption=headerCaption(cmd,r,q);
    const dates=cmd==='clean'&&r.excelDates;
    const dateReview=dates?'<section class="dateReview"><h3>原生 Excel 日期 · '+h(dates.calendar)+' 日期系统</h3>'+
      table([['日期列',r.dryRun?'将转换':'已转换','待核实','同行暂缓'],...dates.columns.map(c=>[c.name,c.converted,c.review,c.deferred])])+'</section>':'';
    return (caption?'<small class="headerScope">'+h(caption)+'</small>':'')+(cmd==='clean'?'<div class="reviewTable">':'')+tip(r.summary,r.review||r.pending||r.alerts||warnings.length?'warn':'green')+
      tableUnitReview(r,cmd,{h,tip},!!r.previewStamp)+tableDateReview(r,cmd,{h,tip})+dateReview+(cmd==='clean'?cleanUnitSummary(r,q,{h,table}):'')+(dates?'<div class="note plain">'+warnings.map(h).join('<br>')+'</div>':warnings.slice(0,4).map(w=>tip(w,'warn')).join('')+
        (warnings.length>4?'<details class="sample"><summary>还有 '+(warnings.length-4)+' 条提示</summary>'+warnings.slice(4).map(w=>tip(w,'warn')).join('')+'</details>':''))+
      (r.issues?.length>1?'<details class="sample" open><summary>待复核示例 · 最多 5 行</summary>'+table(r.issues)+'</details>':'')+
      (cmd==='reconcile'&&!r.sources?.payments?.transaction?tip('回款表没有可识别的流水号。每行都按一笔回款统计，请检查有没有重复导入。','warn'):'')+
      (r.preview?.length>1?'<small>'+(cmd==='clean'?'清洗明细':'结果节选')+' · 最多 5 行</small>'+table(r.preview):'')+(cmd==='clean'?'</div>':'');
  }
  if(cmd==='catalog')return tip(r.summary,r.review||r.alerts?'warn':'plain')+unitResult(r,cmd,{tip},!!r.previewStamp)+(r.preview?table(r.preview):'')+(r.issues?.length>1?table(r.issues):'');
  if(cmd==='run'&&r.compare)return verificationPanel(r.compare,{h,tip,table,preview:!!r.previewStamp});
  if(cmd==='run')return tip('计入 '+r.accepted+' 行，排除 '+r.skipped+' 行，待复核 '+r.review+' 行。',r.review?'warn':'green')+
    replayUnits(r.unitReview,{h,tip,table})+(r.calendars||[]).map(source=>calendarNote({source},tip)).join('');
  if(cmd==='export-skill')return tip('技能已通过独立自测。打开结果目录，可取得完整的 '+r.name+' 文件夹。请复查字段与条件后再分享。','green');
  if(cmd==='index')return tip(r.summary||'资料库已建立，可按原文查找或提问。');
  const labels={total:'总数',accepted:'计入',review:'待复核',archived:'归档',missing:'缺件',pending:'待确认',overdue:'逾期',skipped:'排除',tasks:'待办'};
  return tip(Object.entries(labels).filter(([k])=>r[k]!=null).map(([k,l])=>l+' '+r[k]).join('，')||'处理完成，请核对输出文件。');
}
async function start(params,repeatId=''){
  const {id}=await act(repeatId?'repeat':'run',{params,id:repeatId});
  if(params?.cmd==='index'&&!params.demo)libraryId=id;
  filter='全部';taskText='';await reload('time');await detail(id);
}
async function detail(id,auto=false){
  const j=await act('details',{id});
  if(auto&&(!dialog.open||jobId!==id))return;
  const live=j.state==='运行中',failed=['失败','已暂停','已中断'].includes(j.state);
  const simulated=j.params.demo||['office-demo','admin','practice'].includes(j.cmd);
  const linked=state.timers.find(t=>t.job===id&&t.retryable);
  const timed=!failed&&!simulated&&j.cmd!=='infer'&&j.cmd!=='export-skill'&&j.result?.compare?.通过!==false;
  const adjustable=!j.params.demo&&(multiJob(j.cmd)||[...multiTools,'clean','catalog','check','mask','report','extract','convert','organize','fill','tasks','workflow','run'].includes(j.cmd));
  const showResults=!live&&(j.files.length||j.cmd==='mask'&&j.result?.maskFiles?.length);
  modal(j.title,`<div class="bar">${badge(j.state)}<small class="grow">${when(j.created)}　${h(j.params.file||'')}</small>${!live&&j.files.length?btn('jumpFiles','结果文件 · '+j.files.length,'link','','down'):''}</div>`+
    (j.timer?'<div class="bar"><small>'+h(j.timer.manual?'计划 · 手动重试':'计划 · 自动执行')+'　'+h(j.timer.day)+'</small>'+btn('nav','查看定时计划','link','clock','clock')+'</div>':'')+
    (j.error?tip(j.error,'bad'):'')+(live?tip('正在本机处理，关闭此面板不会取消任务。','info'):'')+
    summary(j.result||j.progress,j.cmd,j.params)+
    (!live&&!failed?taskAction(j,{h,btn,tip}):'')+
    (j.cmd==='infer'&&j.state==='已完成'&&j.result?.通过===true&&j.files.some(f=>f.name==='产物/流程.json')?
      '<div class="multiCallout"><div><h3>下次可直接用这份流程</h3><p>选择新原表即可预演，无需再次上传成品。</p></div>'+btn('applyMulti','用新表复用','primary',id,'arrow')+'</div>':'')+
    (live?'':`<div class="actions pad">${btn('jobFolder','打开结果目录','primary',id,'folder')}${j.cmd==='index'&&!failed?btn('useDb','查数与检索','ghost',id):''}${linked?btn('retryTimer','手动重试','ghost',linked.id,'refresh'):!simulated&&j.cmd!=='export-skill'?btn('repeat',failed?'重试 / 续跑':'再跑一次','ghost',id,'refresh'):''}${adjustable?btn('editJob','修改设置','ghost',id,'tools'):''}${timed?btn('timer','设为定时','ghost',id,'clock'):''}${btn('undo','撤销','link danger',id)}</div>`)+
    (showResults?(failed?tip('任务尚未成功完成，以下文件仅供排查。','warn'):'')+'<section id="resultPanel" aria-label="任务结果文件"></section>':''),true);
  jobId=id;
  if(!live&&multiJob(j.cmd)&&j.result)mountMultiView(dialog,j.result,{h});
  if(j.cmd==='tasks')dialog.taskSource=j.params.taskSource;
  if(!live&&j.cmd==='mask'&&j.result)mountMask(dialog.querySelector('.maskPanel'),j.result,{h});
  if(showResults)mountResults($('#resultPanel'),j,{h,btn,tip,table,request,toast,refresh:async()=>{
    await detail(id,true);
    if(jobId===id)$('#resultPanel')?.scrollIntoView({block:'start'});
  }});
  if(live)setTimeout(async()=>{if(dialog.open&&jobId===id){try{await reload(tab);await detail(id,true);}catch(e){fail(e);}}},950);
}
let queryTicket=0;
function query(){
  const db=active().filter(x=>x.cmd==='index'&&['已完成','需核对'].includes(x.state));
  const heading=bar('查数与检索','查数会按表头和问题匹配统计规则。全文检索可定位原文。',btn('tool','从收件箱建库','primary','index','plus'));
  if(!db.length)return heading+empty('先选一批资料','将文件导入收件箱，再点「从收件箱建库」。',state.inputs.length?btn('nav','查看收件箱','ghost','inbox'):pick());
  return heading+`<div class="panel"><form id="question"><div class="form">${choice('id','资料库',db.map(j=>[j.id,(j.libraryVersion!==ui.libraryVersion?'旧版 · ':j.demo?'演示 · ':'资料库 · ')+j.documents+' 份 · '+when(j.created)+' · '+j.id.slice(-4)]),ui.chooseLibrary(db,libraryId))}${choice('mode','查询方式',['表格查数','全文检索'])}${field('question','问题或关键词','例如 哪个客户的销售额最高',true,true)}</div>
    <div id="libraryHint"></div>${scopeFields({field})}
    <div class="actions pad"><button class="primary" type="submit">查询</button></div></form><div id="answer" aria-live="polite"></div></div>`;
}
function libraryHint(form){
  const current=state.jobs.find(j=>j.id===form.elements.id.value);
  const old=current?.libraryVersion!==ui.libraryVersion;
  $('#libraryHint').innerHTML=(current?.demo?tip('当前是模拟资料库，查询结果仅供练习。'):'')+(old?tip('旧资料库可继续全文检索。旧库缺少完整的单位或来源审核记录，请用原始资料在新目录重新建库后查数。','warn'):'');
  return old;
}
async function ask(form){
  const ticket=++queryTicket;
  if(libraryHint(form)&&form.elements.mode.value!=='全文检索'){
    $('#answer').innerHTML=tip('请按上方提示重建资料库。','warn');return;
  }
  const q=Object.fromEntries(new FormData(form));libraryId=q.id;
  $('#answer').innerHTML=tip('正在查询…');
  try{
    const r=await act('query',{...q,search:q.mode==='全文检索'});
    if(ticket!==queryTicket||!form.isConnected)return;
    $('#answer').innerHTML=(state.jobs.some(j=>j.id===q.id&&j.demo)?badge('模拟资料'):'')+`<div class="answer">${h(r.answer)}</div>`+table([r.columns,...r.rows])+queryWarnings(r,{table,tip})+
      (r.tables?.length?'<div class="reviewTable">'+section('实际统计字段')+table([['来源','分组','数值','日期'],...r.tables.map(t=>[t.file+' / '+t.sheet,t.fields.group||'全部',t.fields.amount||'按行',t.fields.date||'不限'])])+'</div>':'')+
      (r.sources?.length?section('来源位置')+table([['文件','工作表','页码','行号'],...r.sources.slice(0,20).map(s=>[s.file,s.sheet,s.page,s.row])]):'');
  }catch(e){
    if(ticket===queryTicket&&form.isConnected&&$('#answer')){
      $('#answer').innerHTML=tip(e.message,'bad');
      if(e.message.includes('多个表可以回答'))await form.scopeControls.read();
    }
  }
}
function rules(){
  const inf=ruleInfo,uses=active().filter(j=>j.cmd==='run'&&j.state==='已完成'&&j.detail&&j.title.endsWith('· '+ruleName)).length;
  const left=state.rules.map(n=>`<button data-act="rule" data-v="${h(n)}" class="${n===ruleName?'primary':'ghost'}">${state.demoRules.includes(n)?icon('play',15):''}${h(n)}</button>`).join('');
  const heading=bar('规则学习','用同一批次的原表和人工成品学习，核对后再处理新表。',btn('learn','从样例学习','primary','','plus'))+
    '<section class="multiCallout"><div><h3>从成品学习多级关联和多指标透视</h3><p>可关联 2–6 张原表，透视或参考宏也可用 1 张。支持同册工作表。宏只做静态分析。</p></div>'+
    '<div class="actions">'+btn('tool','多表学习','primary','infer','combine')+btn('tool','复用多表流程','ghost','apply-multi','play')+'</div></section>'+section('单表规则库');
  if(!left)return heading+empty('准备一份原表和一份理想成品','候选规则需确认才启用，原始样例数据将保存在本地规则库。',pick());
  return heading+'<div class="actions pad">'+left+'</div>'+(!inf?tip('请选择一个规则库查看版本。'):
    `<div class="panel">${section(ruleName,inf.demo?badge('模拟资料'):btn('learn','补充样例或纠错','ghost',ruleName))}
    ${inf.demo?tip('旧版演示库已停用。使用个人表格时，请点「从样例学习」新建独立规则库。'):''}
    <p>启用版本　${inf.active||'未启用'}　　已验证样例　${inf.samples} 组</p>
    ${inf.candidate?'<div class="reviewBox"><strong>请核对版本 '+h(inf.candidate)+' 的处理步骤</strong><ol>'+inf.changes.map(s=>'<li>'+h(s)+'</li>').join('')+'</ol><small>启用前不会影响已有任务。新样例以上次启用的版本为基础。</small></div>':''}
    ${(inf.calendars||[]).map(pair=>calendarNote(pair,tip)).join('')}
    ${inf.checks.length?table([['样例','行数','核对单元格','差异','通过'],...inf.checks.map(x=>[x.sample,x.rows,x.cells,x.differences,x.passed?'是':'否'])]):''}
    ${uses>=5?tip('此规则已多次成功执行。可导出为独立 Skill，分享前请核查字段和筛选值。','green'):''}
    <div class="actions pad">${!inf.demo&&inf.candidate?btn('adopt','启用候选版本','primary',inf.candidate):''}${!inf.demo&&inf.active?btn('apply','处理新表','primary',ruleName)+btn('export','导出独立 Skill','ghost'):''}</div>
    ${section('版本记录')}<div class="box">${[...inf.versions].reverse().map(v=>`<div class="item"><div class="grow">版本 ${v.id}　${when(v.created)}<details><summary>查看改动</summary><ol>${v.changes.map(s=>'<li>'+h(s)+'</li>').join('')}</ol></details></div>${v.approved&&!v.active?btn('rollback','回退到此版','link',v.id):badge(ui.learningLabel(v,inf.candidate))}</div>`).join('')}</div></div>`);
}
async function selectRule(rule){
  const ticket=++selection;
  const info=await act('rule',{op:'versions',rule});
  if(tab!=='rules'||ticket!==selection)return;
  ruleInfo=info;ruleName=rule;render();
}
function learn(rule,previous=null){
  selectedFile='';
  if(state.inputs.filter(x=>tableType.test(x.name)).length<2&&!state.inputs.some(x=>/\.xlsx$/i.test(x.name))){
    modal('从样例学习',tip('请先导入同一批数据的原表和成品，也可以导入一个含两张工作表的 Excel 文件。')+pick());
    dialog.dataset.resume=JSON.stringify({tab,tool:'learn',rule,params:previous||{}});return;
  }
  dialogForm('从样例学习',field('rule','规则库名称','例如 门店月报',true,true,rule)+files('原表')+field('source-sheet','原工作表（选填）','可先点「核对原表表头」选择')+
    files('人工成品','other')+field('target-sheet','成品工作表（选填）','可先点「核对成品表头」选择')+
    '<details class="wide"><summary>同时学习第二组样例（可选）</summary><small>请选择另一批数据。两组共用各自的表头行号、工作表名和匹配设置。</small><div class="form">'+
    files('第二组原表','more',tableType,true)+files('第二组成品','finished',tableType,true)+'</div></details>'+
    '<details class="wide"><summary>指定匹配、筛选、排序或汇总（可选）</summary><div class="form">'+
    field('key','匹配字段','订单编号=单号')+field('filter','筛选字段','状态,类型')+
    field('sort','排序方式','销售额:desc')+field('group','分组汇总字段','门店')+
    '</div></details>'+
    (rule?field('replace','纠正原样例序号（追加时留空）','例如 1',false,true):'')+
    yes('confirm','同意将业务样例明文保存在本机规则库，供以后验证'),
    '试学不写入规则库。保存后只生成候选规则，需另行启用。','保存候选规则','',btn('trialLearn','先试学'));
  const editor=$('#form');
  editor.querySelector('.form').insertAdjacentHTML('beforebegin','<div class="bar tableImport"><small>原表和成品需来自同一批数据，可选同一 Excel 的不同工作表</small>'+btn('upload','补充导入','link','','upload')+'</div>');
  if(previous){
    ui.restoreForm(editor.elements,{...previous,confirm:false});
    for(const block of editor.querySelectorAll('details')){
      if([...block.querySelectorAll('select,input')].some(el=>el.value))block.open=true;
    }
  }
  editor.importContext=()=>({tab,tool:'learn',rule,params:Object.fromEntries(new FormData(editor))});
  const positions=rule&&rule===ruleName?ruleInfo?.positions||{}:{};
  if(rule)editor.querySelector('.form').insertAdjacentHTML('beforebegin',
    tip('追加或纠错时以已启用版本为基础，留空的设置沿用原规则。若已有候选，保存后将由新候选接替。'));
  mountLearning({form:editor,rule,positions,previous,wireColumns,act,submit,fail,h,table,tip,done:async(r,name)=>{
    selection++;ruleInfo=r;ruleName=name;dialog.close();await reload('rules');
  }});
}


function assistant(){
  modal('描述工作目标',`<form id="assistant" autocomplete="off">
    <p>写下手头的资料和想得到的结果。只推荐工具，打开后由你选择文件、预演和保存。</p>
    <label>工作目标<textarea rows="3" maxlength="2000" name="text" required></textarea></label>
    <label>匹配方式<select name="provider"><option value="local">本机匹配 · 离线</option><option value="deepseek">DeepSeek</option><option value="qwen">通义千问 · 北京</option><option value="openai">OpenAI</option></select></label>
    <section hidden id="cloudFields">
      <div class="form"><label>模型 ID<input name="model" maxlength="120"></label><label>API Key<input name="key" type="password" autocomplete="new-password" maxlength="512"></label></div>
      <label id="cloudWorkspace" hidden>工作空间 ID（使用专属地址时填写）<input name="workspace" maxlength="64"></label>
      <p>仅发送上方填写的目标和工具清单，不读取收件箱。请勿输入敏感信息。服务商可能收费，密钥仅用于本次请求。</p>
      <label class="check"><input type="checkbox" name="confirm">同意本次发送到所选模型服务</label>
    </section>
    <div class="actions pad"><button class="primary" type="submit">匹配工具</button></div>
    <div id="advice" aria-live="polite"></div></form>`);
  const form=$('#assistant'),f=form.elements,answer=$('#advice'),submit=form.querySelector('[type=submit]');
  f.provider.onchange=()=>{
    const online=f.provider.value!=='local';
    $('#cloudFields').hidden=!online;$('#cloudWorkspace').hidden=f.provider.value!=='qwen';
    f.key.value=f.model.value=f.workspace.value='';f.confirm.checked=false;
    f.key.required=f.model.required=f.confirm.required=online;
    submit.textContent=online?'发送并获取建议':'匹配工具';
  };
  form.oninput=e=>{answer.replaceChildren();if(e.target!==f.confirm)f.confirm.checked=false;};
  form.onsubmit=async e=>{
    e.preventDefault();submit.disabled=true;answer.textContent='正在匹配…';
    const params={text:f.text.value,provider:f.provider.value};
    if(params.provider!=='local')Object.assign(params,{model:f.model.value.trim(),key:f.key.value.trim(),workspace:f.workspace.value.trim(),confirm:f.confirm.checked});
    f.key.value='';f.confirm.checked=false;
    try{
      const res=await act('suggest',params);
      if(!form.isConnected||params.text!==f.text.value||params.provider!==f.provider.value)return;
      answer.innerHTML=tip(res.note)+'<div class="actions pad">'+res.ids.map(id=>tools[id]?btn('tool',tools[id][0],'ghost',id):btn('nav',nav[id],'ghost',id)).join('')+'</div>';
    }catch(e){answer.textContent=e.message}
    finally{submit.disabled=false}
  };
  f.text.focus();
}

function guide(){
  const steps=[
    ['inbox','有很多零散文件','把文件拖入收件箱，识别重复件、版本和可用模板。'],
    ['catalog','要做考勤、盘点或核算','按岗位选择模板，核对字段后导入表格。'],
    ['rules','每月做同样的表格','普通单表可从样例学习。多级关联、透视和参考 VBA 宏，请选「多表学习」。'],
    ['tools','查问题、去重或统一日期','先做表格体检，确认建议后点「设置清洗」，预演再保存。'],
    ['tools','合并、跨表补列、找变化或核对回款','勾选要合并的文件，或选择两张表，按工号、订单号等匹配。'],
    ['tools','每周从会议纪要跟进待办','从提取结果点「用待办更新台账」，核对负责人和期限后保存草稿。'],
    ['tools','要出汇报或处理文档','用经营汇报对比两期，或提取资料、批量套用 Word 模板。'],
    ['query','要查金额或找合同','先从收件箱建库，按照问题查表或按关键词找原文。'],
    ['time','想重跑或修改设置','打开任务查看结果、恢复撤销，或调整参数后另存一份。'],
    ['clock','想定时运行','从已完成的个人任务设为定时，运行期间保持启动窗口开启。']
  ];
  modal('按场景找功能','<div class="box">'+steps.map(([v,title,msg])=>'<button class="item helpRow" data-act="nav" data-v="'+v+'">'+tile(v)+'<span class="grow">'+title+'<small>'+msg+'</small></span>'+icon('next')+'</button>').join('')+'</div>'+
    tip('自定义对账和批次变化检查可使用流程方案。详见压缩包中的 README 和 references/guide.md。')+btn('env','检查运行环境'));
}
function environment(){
  const {node,artifact,python:p,pythonIssue,pythonVersion,macVision}=state.env;
  const status=(label,ok,detail)=>[label,ok?'已检测到':'未检测到',detail];
  const rows=[['组件','检测结果','用途'],['Node.js',node,'工作台、基础表格和合成 Excel'],
    status('表格引擎',artifact,'Excel 读写、透视、看板'),
    ['Python 3.10+',p?pythonVersion:pythonVersion?'版本过低':'未检测到','文档处理、Excel 原生日期清洗']];
  const notes=[];
  if(pythonIssue)notes.push(pythonIssue+' 可用 DAZI_PYTHON 指定解释器后重启工作台。');
  if(p){
    rows.push(status('SQLite',p.sqlite,'体检、脱敏、建库和查数'),
      status('lxml',p.lxml,'提取和套用 Word 模板'),status('python-docx',p.docx,'生成 Word 汇报'),status('python-pptx',p.pptx,'生成 PPT 汇报'),
      status('LibreOffice',p.soffice,'Word 转 PDF'),status('pypdfium2',p.pypdfium2,'读取和回查 PDF'),
      status('Pillow',p.PIL,'扫描版 PDF 转图片'),
      status('文字识别',macVision||p.ocrLanguages,'识别图片中的中英文'));
    if(!macVision&&p.tesseract&&!p.ocrLanguages)notes.push('已找到 Tesseract，请确认 chi_sim 和 eng 两个语言包都已安装。');
  }
  if(!p||!artifact)notes.push('仍可核对分笔回款，处理 CSV 或将多份文本表合成 Excel。');
  modal('环境检查',notes.map(msg=>tip(msg)).join('')+'<div class="componentList">'+table(rows)+'</div>'+
    tip('按需配置组件，详见 README 的「环境与隐私」。更改后重启工作台。检测结果仅供参考，扫描识别请用一页样本试跑。')+
    tip('工作目录 '+state.root)+tip('工作台只在本机运行，关闭启动窗口会停止计划。')+btn('folder','打开工作目录','primary'),true);
}
function chooseFile(file){
  if(/\.(?:bas|xlsm)$/i.test(file)){
    const book=/\.xlsm$/i.test(file);
    modal('这份文件用来做什么？',tip(file)+
      '<h3>学习新流程</h3><p>只静态分析宏，不运行或展示宏代码。'+
      (book?'如果原表和成品都在这一册，请先选「作为成品」。':'')+'</p><div class="actions pad">'+
      (book?btn('chosen','作为成品','primary','infer:'+encodeURIComponent(file))+
        btn('multiSource','作为原表','ghost',file)+btn('multiMacro','仅参考其中的宏','ghost',file):
        btn('chosen','作为参考宏','primary','infer:'+encodeURIComponent(file)))+'</div>'+
      (book?'<h3>复用已有流程</h3><div class="actions pad">'+
        btn('chosen','用已学流程处理这份原表','ghost','apply-multi:'+encodeURIComponent(file))+'</div>':''));
    return;
  }
  const keys=tableType.test(file)?[...multiTools,'check','clean','mask','report','run','infer','apply-multi','tasks'].filter(k=>k!=='collect'||!/\.xlsx$/i.test(file)):/\.json$/i.test(file)?['workflow','apply-multi']:docs.test(file)?['extract',...(/\.docx$/i.test(file)?['fill','convert']:[])]:[];
  modal('选择处理方式',tip(file)+'<div class="actions">'+keys.map(k=>btn('chosen',tools[k][0],'ghost',k+':'+encodeURIComponent(file))).join('')+btn('scan','识别整个收件箱','ghost')+btn('nav','浏览岗位模板','ghost','catalog')+'</div>');
}
function confirmAction(title,message,fn){
  dialogForm(title,'',message,title);
  $('#form').onsubmit=submit(fn);
}
async function retryTimer(id){
  const previous=state.timers.find(t=>t.id===id);
  modal('核对重试范围',tip('正在检查本次资料和上次结果…'));
  const panel=dialog.firstElementChild;
  const again=()=>btn('retryTimer','重新核对','primary',id,'refresh');
  let info;
  try{
    info=await act('timer',{op:'prepare-retry',id});
  }catch(error){
    if(!panel.isConnected||!dialog.open)return;
    modal('暂时无法重试',tip(error.message,'warn')+
      '<p>请核对上次任务和收件箱。缺少文件时，请按原文件名放回，再重新核对。</p><footer>'+
      btn('nav','查看收件箱','ghost','inbox')+btn('nav','返回计划','ghost','clock')+again()+'</footer>');
    return;
  }
  if(!panel.isConnected||!dialog.open)return;
  const files=info.files.map(n=>'<li>'+h(n)+'</li>').join('');
  const scope='<section class="retryScope"><h3>'+h(info.title)+'</h3>'+
    '<small>'+h(info.last)+' 自动执行对应的计划 · 最近状态 '+h(info.result)+'</small>'+
    (info.unstarted?tip('上次服务中断，没有可复用的任务记录。确认后会从头执行，请先检查是否已有结果。','warn'):'')+
    (previous&&previous.job!==info.job?tip('最近任务已有变化，请重新核对本次资料。','warn'):'')+
    taskSourceCard(info.taskSource,{h,tip,preview:true})+
    (info.rule?'<p>使用当前已启用的规则「'+h(info.rule)+'」</p>':'')+
    (info.taskSource&&!info.files.length?'<p>仅使用上方的关联结果。</p>':
    '<p>'+(info.wholeInbox?(info.cmd==='workflow'?'按方案读取收件箱中的资料':'处理整个收件箱'):'读取下列同名资料的最新内容')+
    '，共 '+info.files.length+' 份</p><ul class="scroll">'+(files||'<li>收件箱为空</li>')+'</ul>')+
    '<small>'+h(info.paused?'计划已停用，重试后仍保持停用。':'下次自动执行为 '+(info.next||'原定时间')+'。')+'</small></section>';
  dialogForm('确认手动重试','', '将生成一份新结果，保留原有记录和自动排期。请先确认上次处理已结束。','确认重试',scope);
  const form=$('#form');
  form.onsubmit=submit(async()=>{
    const status=$('#preview');
    status.innerHTML=tip('正在处理，请勿重复提交。关闭面板后可从定时计划查看结果。');
    try{
      const {id:job}=await act('timer',{id,op:'retry',confirm:true,stamp:info.stamp});
      if(!form.isConnected||!dialog.open){await refreshTimers();return;}
      await reload('clock');
      if(form.isConnected&&dialog.open)await detail(job);
    }catch(e){
      if(!form.isConnected||!dialog.open)return;
      modal('请重新核对',tip(e.message,'warn')+'<footer>'+btn('nav','返回计划','ghost','clock')+again()+'</footer>');
    }
  });
}
function timerForm(id,source){
  dialogForm('设为定时',choice('cycle','运行周期',[['daily','每天'],['weekly','每周'],['monthly','每月']])+field('time','本机时间','',true,false,'09:00','time')+'<div id="day"></div>',
    (source?'关联清单固定为下方任务生成的版本。若来源已撤销或内容变化，计划将暂停。其他同名输入按运行时读取。':'使用同名输入的最新内容，生成新的结果。')+
    '仅在本机服务运行时执行。若今天已过指定时间，从下个周期开始。','保存计划',taskSourceCard(source,{h,tip,preview:true}));
  const form=$('#form');
  form.elements.cycle.onchange=()=>{
    const cycle=form.elements.cycle.value;
    $('#day').innerHTML=cycle==='daily'?'':choice('day',cycle==='weekly'?'星期':'日期（当月无此日则跳过）',Array.from({length:cycle==='weekly'?7:31},(_,i)=>[i+1,cycle==='weekly'?'星期'+'一二三四五六日'[i]:i+1+' 日']));
  };
  form.onsubmit=submit(async f=>{
    await act('timer',{id,op:'create',...Object.fromEntries(new FormData(f))});
    dialog.close();await reload('clock');toast('已保存定时计划');
  });
}
async function exportForm(){
  dialogForm('导出独立 Skill',field('name','技能名称（英文小写，可用数字和短横线）','例如 sales-helper',true,true),'仅导出已启用版本。下一步可检查包含的字段和条件。','查看导出内容');
  $('#form').onsubmit=submit(async form=>{
    const name=form.elements.name.value;
    const r=await act('rule',{op:'preview',rule:ruleName,name});
    modal('确认导出 '+name,tip(r.warnings.join(' '),'warn')+table([['项目','包含内容'],['输入列',r.fields.input.join('、')],['输出列',r.fields.output.join('、')],['工作表',r.fields.sheets.join('、')||'默认']])+
      (r.fields.filter?'<pre>'+h(JSON.stringify(r.fields.filter,null,2))+'</pre>':'')+'<footer>'+btn('close','取消')+(r.blocked?'':btn('goExport','确认导出到本机','primary',name+':'+r.exportStamp))+'</footer>');
  });
}
let importing=false;
async function importFiles(files){
  if(!files.length)return;
  if(importing)return toast('请先完成当前导入。');
  const context=dialog.open?dialog.querySelector('#form')?.importContext?.():null;
  const origin=context||(dialog.open&&dialog.dataset.resume?JSON.parse(dialog.dataset.resume):null);
  if(dialog.open&&!origin)return toast('请先关闭当前窗口，再把文件拖入收件箱。');
  if(!dialog.open&&tab==='query'&&$('#question')?.elements.question.value.trim()){
    return toast('请先保留问题内容，再到收件箱导入文件。');
  }
  const transfer=$('#transfer'),current=dialog.open?dialog.firstElementChild:null,navId=navigation;
  const send=(file,mode)=>request('/upload?mode='+mode+'&name='+encodeURIComponent(file.name),file);
  importing=true;
  try{
    const report=await importBatch(files,transfer,send,h);
    const updated=await act('state');
    if(navId!==navigation||current!==(dialog.open?dialog.firstElementChild:null)||Boolean(origin)!==dialog.open){
      toast(report.text+'。请刷新收件箱查看。');return;
    }
    state=updated;
    const back=origin||{tab:'inbox'};
    navigation++;tab=back.tab;render();
    const notice=importReceipt(report,h,Boolean(origin));
    if(origin){
      const draft=resumeDraft(origin,report);
      if(back.tool==='learn')learn(back.rule,draft);
      else tool(back.tool,back.template||'','',draft);
      const form=$('#form');
      if(notice){
        if(form)form.insertAdjacentHTML('afterbegin',notice);
        else dialog.querySelector('.bar').insertAdjacentHTML('afterend',notice);
      }
    }else if(notice)content.querySelector('.drop').insertAdjacentHTML('afterend',notice);
    toast(report.text);
  }finally{importing=false;}
}
async function moveFile(name,restore){
  try{await act('shelf',{name,restore});}
  catch(e){
    if(!restore||!e.message.includes('同名文件已存在'))throw e;
    confirmAction('以新名称放回','收件箱里已有「'+name+'」。原有文件会保留，移出的这份会用带序号的新名称放回。按原名设置的计划仍读原名，处理整个收件箱时会包含两份。',async()=>{
      const r=await act('shelf',{name,restore:true,asCopy:true});
      dialog.close();await reload('inbox');
      content.querySelector('.drop').insertAdjacentHTML('afterend',tip('已用新名称放回「'+r.name+'」。请核对两个版本，避免重复计入。','green'));
    });
    return;
  }
  await reload();toast(restore?'已放回收件箱':'已移出，可从下方放回');
}
$('#picker').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';importFiles(files).catch(fail);};
window.ondragover=e=>{e.preventDefault();if(e.dataTransfer.types.includes('Files'))document.body.classList.add('drag');};
window.ondragleave=e=>{if(!e.relatedTarget)document.body.classList.remove('drag');};
window.ondrop=e=>{e.preventDefault();document.body.classList.remove('drag');importFiles(Array.from(e.dataTransfer.files)).catch(fail);};
document.oninput=e=>{if(e.target.id==='jobSearch'){taskText=e.target.value;$('#recordList').innerHTML=recordList();}if(e.target.form?.matches('#question')){queryTicket++;if(e.target.name==='id')libraryId=e.target.value;$('#answer').replaceChildren();libraryHint(e.target.form);}if(e.target.id==='find')$('#templates').innerHTML=listTemplates(e.target.value);};
document.addEventListener('submit',e=>{if(e.target.matches('#question')){e.preventDefault();ask(e.target).catch(fail);}});
document.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-act]');
  if(!b||b.disabled)return;
  const {act:a,v=''}=b.dataset;
  b.disabled=true;
  try{
    switch(a){
      case 'close':dialog.close();break;
      case 'nav':case 'reload':{
        if(dialog.open)dialog.close();
        await reload(a==='nav'?v:tab);
        if(tab==='rules'&&state.rules.length)await selectRule(state.rules.includes(ruleName)?ruleName:state.rules[0]);
        if(a==='nav'){window.scrollTo(0,0);toast('');}else toast('已刷新');
        break;
      }
      case 'search':openSearch();break;
      case 'assistant':assistant();break;
      case 'help':guide();break;
      case 'env':environment();break;
      case 'folder':case 'inputFolder':case 'jobFolder':await act('folder',{id:a==='jobFolder'?v:undefined,input:a==='inputFolder'});break;
      case 'upload':$('#picker').click();break;
      case 'shelve':case 'take':
        await moveFile(v,a==='take');break;
      case 'scan':await start({cmd:'inbox'});break;
      case 'choose':chooseFile(v);break;
      case 'multiSource':case 'multiMacro':
        tool('infer','','',a==='multiSource'?{files:[v]}:{macro:v});break;
      case 'chosen':case 'apply':case 'match':{
        const [key,file]=v.split(':');
        tool(a==='chosen'?key:a==='apply'?'run':'catalog',key,decodeURIComponent(file||''));break;
      }
      case 'useTaskSource':{
        if(jobId!==v||!dialog.open)break;
        const source=await act('taskSource',{id:v}),updated=await act('state');
        if(jobId!==v||!dialog.open||!b.isConnected)break;
        state=updated;
        tool('tasks','','',{taskSource:source,files:[],other:''});
        break;
      }
      case 'prepareMask':case 'prepareClean':{
        const params=JSON.parse(v);
        const updated=await act('state');
        if(!dialog.open||!b.isConnected)break;
        state=updated;tool(a==='prepareMask'?'mask':'clean','',params.file,params);break;
      }
      case 'tool':tool(v);break;
      case 'applyMulti':{
        if(jobId!==v||!dialog.open)break;
        const updated=await act('state');
        if(jobId!==v||!dialog.open||!b.isConnected)break;
        state=updated;
        tool('apply-multi','','',{planId:v,files:[]});
        break;
      }
      case 'clearJobs':taskText='';filter='全部';render();break;
      case 'filter':filter=v;render();break;
      case 'role':{
        const text=$('#find').value;role=v;render();$('#find').value=text;$('#templates').innerHTML=listTemplates(text);break;
      }
      case 'template':tool('catalog',v);break;
      case 'detail':await detail(v);break;
      case 'jumpFiles':$('#resultPanel')?.scrollIntoView({block:'start'});$('#resultSearch')?.focus({preventScroll:true});break;
      case 'editJob':{
        const {params:q}=await act('details',{id:v});
        state=await act('state');
        tool(q.cmd,q.cmd==='catalog'?q.template:q.cmd==='run'?q.rule:'','',q);break;
      }
      case 'repeat':await start(null,v);break;
      case 'undo':case 'restore':
        confirmAction(a==='undo'?'确认撤销':'确认恢复',a==='undo'?'结果将移入「已撤销」，可随时恢复。对应的定时计划到期时若找不到原任务将暂停。':'本次结果将移回任务记录，已暂停的计划需单独启用。',async()=>{
          await act('move',{id:v,restore:a==='restore'});dialog.close();taskText='';filter=a==='undo'?'已撤销':'全部';await reload(tab==='clock'?'clock':'time');
        });break;
      case 'timer':timerForm(v,v===jobId?dialog.taskSource:null);break;
      case 'retryTimer':await retryTimer(v);break;
      case 'pause':case 'enable':await act('timer',{id:v,op:a});await reload();break;
      case 'remove':confirmAction('移除计划','只取消后续自动运行，已生成的任务记录会保留。',async()=>{await act('timer',{id:v,op:a});dialog.close();await reload();});break;
      case 'useDb':libraryId=v;dialog.close();await reload('query');break;
      case 'learn':learn(v);break;
      case 'rule':await selectRule(v);break;
      case 'adopt':case 'rollback':
        confirmAction(a==='adopt'?'确认启用':'确认回退',ui.versionNotice(a,ruleInfo,ruleName,v),async()=>{
          ruleInfo=await act('rule',{op:a,rule:ruleName,version:v,confirm:true});selection++;dialog.close();await reload('rules');toast('已切换到版本 '+v);
        });break;
      case 'export':await exportForm();break;
      case 'goExport':{
        const [name,exportStamp]=v.split(':');
        await start({cmd:'export-skill',rule:ruleName,name,exportStamp,confirm:true});break;
      }
    }
  }catch(err){fail(err);}finally{b.disabled=false;}
});
function openSearch(){
  if(!state||dialog.open||importing)return;
  modal('快速查找','<input id="jumpText" type="search" aria-label="快速查找" placeholder="试试 库存、去重、订单号 或文件名"><div id="hits"></div>');
  const input=$('#jumpText'),hits=$('#hits');
  const rows=[
    ...Object.entries(nav).map(([v,label])=>['页面',label,'nav',v,v==='rules'?'学习流程 纠错 样例':v==='clock'?'每月 每周 自动':'']),
    ...Object.entries(tools).filter(([v])=>v!=='catalog').map(([v,[label,d]])=>['工具',label,'tool',v,d+' '+({report:'经营看板与汇报 月报 周报 日报 演示文稿 PPT',mask:'隐私 遮盖 匿名',clean:'去重 去空格 日期 日期格式 清理 重复行 规范化',check:'查重 重复 异常',collect:'多工作表 分页 合册 保存编号 长数字 转换 XLSX Excel CSV TSV',combine:'合表 拼表 汇总 拆表 分表',lookup:'关联 匹配 查找 VLOOKUP XLOOKUP 补充 带出 字段 工号',diff:'对比 比较 不同 差异 变更',tasks:'催办 提醒 逾期 到期 截止日期 上期 进度 任务清单 跟进',reconcile:'应收 实收 对账 收款 欠款 退款'}[v]||'')]),
    ...templates.map(t=>[t.role,t.title,'template',t.id,[...t.fields,t.description,t.id].join(' ')]),
    ...state.inputs.map(f=>['收件箱',f.name,'choose',f.name,'']),
    ...active().map(j=>['任务',j.title,'detail',j.id,j.state+' '+(j.detail||'')])
  ];
  let cur=0,found=[];
  const show=()=>{
    cur=0;found=rows.filter(([kind,label,a,v,d])=>ui.matches(input.value,[label,kind,d])).slice(0,25);
    hits.innerHTML=found.length?found.map(([kind,label,a,v],i)=>'<button class="hit '+(i?'':'current')+'" data-act="'+a+'" data-v="'+h(v)+'"><small>'+h(kind)+'</small><span>'+h(label)+'</span>'+icon('next',15)+'</button>').join(''):tip('未找到匹配项，请换个词试试。');
    hits.scrollTop=0;
  };
  input.oninput=show;
  input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();dialog.close();return;}
    if(!found.length)return;
    if(e.key==='Enter'){e.preventDefault();hits.children[cur].click();}
    if(!['ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();hits.children[cur].classList.remove('current');
    cur=(cur+found.length+(e.key==='ArrowDown'?1:-1))%found.length;
    hits.children[cur].classList.add('current');hits.children[cur].scrollIntoView({block:'nearest'});
  };
  show();input.focus();
}
document.addEventListener('keydown',e=>{
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!dialog.open){e.preventDefault();openSearch();}
});
async function boot(){
  try{templates=await act('templates');await reload();}
  catch(e){content.innerHTML=tip(e.message,'bad');}
}
boot();
