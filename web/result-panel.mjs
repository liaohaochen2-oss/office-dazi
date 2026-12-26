import {matchResults,resultKind,resultWarning,validateBundle,textTable,validateCollection,collectionSummary,maskedBundlePlan} from './results.mjs';

const viewable=/\.(csv|tsv|md|json|txt)$/i;
const primary=/\/(清洗结果|修改明细|补列结果|合并明细|对账结果|差异清单|变化清单|待复核|处理结果|输出结果|打开结果|体检清单|脱敏|岗位汇报|经营看板)/;
const priority=file=>primary.test(file.name)?0:/\.json$/i.test(file.name)?2:1;
const relative=file=>file.name.slice('产物/'.length);
const pageSize=25;
const previewable=f=>viewable.test(f.name)&&f.size<4*1024*1024;
function sizeText(bytes){
  if(bytes<1024)return bytes+' 字节';
  return bytes<1048576?(bytes/1024).toFixed(1)+' KiB':(bytes/1048576).toFixed(1)+' MiB';
}
function download(blob,name){
  const link=document.createElement('a'),url=URL.createObjectURL(blob);
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}

// Use a second native dialog. Returning from a preview keeps the original
// query, page, checked files, focus and scroll position intact.
function overlay(title,body,large=false){
  const box=document.createElement('dialog');
  box.className=large?'fileOverlay large':'fileOverlay';
  box.setAttribute('aria-label',title);
  box.innerHTML=body;
  box.addEventListener('click',e=>{
    e.stopPropagation();
    if(e.target.closest('[data-back]'))box.close();
  });
  box.onclose=()=>box.remove();
  document.body.append(box);
  box.showModal();
  return box;
}

function maskList(entries,h,files){
  return '<ol class="packList" aria-label="脱敏副本清单" tabindex="0">'+entries.map((item,i)=>{
    const preview=files&&previewable(files[i])?'<button type="button" class="link" data-mask-preview="'+i+
      '" aria-label="预览 '+h(item.label)+'">预览</button>':'';
    return '<li><strong>'+h(item.label)+'</strong>'+
      (item.masked?'':' <span class="badge warn maskNoHits">未遮盖</span>')+preview+
      '<br>输出 '+item.rows+' 行 · 遮盖 '+item.masked+' 格 · 保留 '+item.kept+' 个非空值</li>';
  }).join('')+'</ol>';
}

function maskCard(plan,h){
  if(!plan)return '';
  const action='<button type="button" data-do="maskBundle" class="primary" aria-haspopup="dialog"'+
    (plan.problem?' disabled':'')+'>只下载脱敏副本</button>';
  const top='<div class="bar">'+action+
    (plan.entries?'<strong>共 '+plan.entries.length+' 份 CSV</strong>':'')+'</div>';
  if(plan.problem)return '<section class="note warn maskBundleCard">'+top+
    '<div class="maskBundleProblem" role="status">'+h(plan.problem)+'</div>'+
    (plan.zero?'<details><summary>查看未遮盖的副本</summary>'+maskList(plan.entries,h)+'</details>':'')+'</section>';
  return '<section class="note green maskBundleCard" aria-label="脱敏副本下载">'+top+
    '<div>仅打包本次生成的全部脱敏表，排除原件和内部核验文件。下方筛选和勾选不影响此下载。</div>'+
    (plan.zero?'<strong class="caution maskNoHits">有 '+plan.zero+' 张表未遮盖，将一并下载，请先核对。</strong>':'')+'</section>';
}

export function mountResults(root,job,{h,btn,tip,table,request,refresh,toast}){
  const {cmd,id}=job;
  const allowed=['已完成','需核对'].includes(job.state);
  const files=[...job.files].sort((a,b)=>priority(a)-priority(b));
  const byName=new Map(files.map(f=>[f.name,f]));
  const kinds=[...new Set(files.map(f=>resultKind(f.name,cmd)))];
  const canCollect=allowed&&files.some(f=>textTable(f.name));
  const masked=maskedBundlePlan(job);
  if(canCollect)kinds.unshift('仅 CSV / TSV');
  const chosen=new Set();
  const selected=()=>files.filter(f=>chosen.has(f.name));
  const stamp=f=>({name:f.name,size:f.size,mtimeMs:f.mtimeMs,revision:f.revision});
  const send=async(data,binary=true,signal)=>{
    try{return await request('/api',JSON.stringify({...data,id}),binary,signal);}
    catch(e){
      if(e.name==='TypeError'||e.name==='SyntaxError')throw Error('本机服务未能完整返回文件。请检查启动窗口后重试。');
      throw e;
    }
  };
  const pageButton=(action,label,css='link')=>'<button type="button" data-do="'+action+'" class="'+css+'">'+label+'</button>';
  let page=0,filtered=files,onlySelected=false;
  const $=s=>root.querySelector(s);
  root.innerHTML='<div class="bar"><h2>结果文件（'+files.length+'）</h2>'+
    pageButton('reload','刷新列表')+'</div>'+
    maskCard(masked,h)+
    '<div class="fileFilters"><input id="resultSearch" type="search" placeholder="按文件名或子目录查找" aria-label="筛选结果文件">'+
    '<select aria-label="筛选文件类别"><option value="">全部类别</option>'+kinds.map(k=>'<option>'+h(k)+'</option>').join('')+'</select></div>'+
    (allowed?'<div class="fileTools"><div class="actions">'+pageButton('matched','选择匹配项')+
      pageButton('selected','只看已选')+pageButton('clear','清空选择')+'</div>'+
      '<span class="grow" role="status" id="fileCount"></span>'+(canCollect?pageButton('collect','合成 Excel','ghost'):'')+pageButton('pack','打包所选','primary')+'</div>':'')+
    '<div id="resultError" class="note warn" role="alert" hidden></div>'+
    '<div id="filePage"></div><div id="resultItems"></div><div class="pageBottom"></div>';
  const search=$('#resultSearch'),kind=$('select'),list=$('#resultItems'),error=$('#resultError');
  const action=k=>$('[data-do="'+k+'"]');
  const showError=msg=>{
    error.textContent=msg;error.hidden=!msg;
    if(msg)error.scrollIntoView({block:'nearest'});
  };
  const onPage=()=>filtered.slice(page*pageSize,(page+1)*pageSize);
  function summary(){
    if(!allowed)return;
    const picked=selected(),hidden=picked.length-filtered.filter(f=>chosen.has(f.name)).length;
    const all=filtered.length&&filtered.every(f=>chosen.has(f.name));
    action('matched').textContent=(all?'取消匹配项':'选择匹配项')+' ('+filtered.length+')';
    action('matched').disabled=!filtered.length;
    const pageSelected=onPage().every(f=>chosen.has(f.name));
    for(const b of root.querySelectorAll('[data-do=page]'))b.textContent=pageSelected?'取消本页':'选择本页';
    action('selected').textContent=onlySelected?'返回全部':'只看已选';
    action('selected').setAttribute('aria-pressed',String(onlySelected));
    action('selected').disabled=!onlySelected&&!chosen.size;
    action('clear').disabled=!chosen.size;
    const size=picked.reduce((s,f)=>s+f.size,0);
    $('#fileCount').textContent='已选 '+picked.length+' 份'+(picked.length?' · '+sizeText(size):'')+(hidden?'，筛选外 '+hidden+' 份':'');
    let issue='';
    if(picked.length)try{validateBundle(picked);}catch(e){issue=e.message;}
    action('pack').disabled=!picked.length||!!issue;
    if(canCollect)action('collect').disabled=!picked.length||!!issue;
    showError(issue);
  }
  function row(f){
    const label=relative(f),kind=resultKind(f.name,cmd),warning=resultWarning(f.name,cmd);
    const canPreview=previewable(f);
    const info='<span class="grow"><strong>'+h(label)+'</strong><small>'+h(kind)+'　'+sizeText(f.size)+
      (['内部资料','原表','脱敏','待复核'].includes(kind)&&warning?'　<span class="caution" title="'+h(warning)+'">分享前核对</span>':'')+'</small></span>';
    const file=allowed?'<label class="grow resultLabel"><input type="checkbox" value="'+h(f.name)+'" aria-label="选择 '+h(label)+'" '+(chosen.has(f.name)?'checked':'')+'>'+info+'</label>':info;
    return '<div class="item">'+file+'<div class="actions">'+(canPreview?btn('view','预览','link',f.name):'')+btn('download','下载','link',f.name,'down')+'</div></div>';
  }
  function draw(){
    filtered=matchResults(onlySelected?selected():files,{text:search.value,kind:kind.value},cmd);
    const total=Math.max(1,Math.ceil(filtered.length/pageSize));
    page=Math.max(0,Math.min(page,total-1));
    const start=page*pageSize+1,end=Math.min(filtered.length,start+pageSize-1);
    const controls='<div class="filePagination"><div class="actions"><small>第 '+start+'–'+end+' 份，共 '+filtered.length+' 份</small>'+(allowed?pageButton('page','选择本页'):'')+'</div>'+
      '<div class="actions">'+pageButton('prev','上一页')+'<span>'+(page+1)+' / '+total+'</span>'+pageButton('next','下一页')+'</div></div>';
    $('#filePage').innerHTML=total>1?controls:'';
    $('.pageBottom').innerHTML=total>1?controls:'';
    for(const b of root.querySelectorAll('[data-do=prev]'))b.disabled=page===0;
    for(const b of root.querySelectorAll('[data-do=next]'))b.disabled=page===total-1;
    list.className=filtered.length?'box':'empty';
    list.innerHTML=filtered.length?onPage().map(row).join(''):'<p>当前范围内没有结果文件。</p>'+pageButton('reset','查看全部文件');
    summary();
  }
  function reset(){
    search.value='';kind.value='';page=0;
  }
  function preview(f,r,back='返回结果'){
    const warning=resultWarning(f.name,cmd);
    const body=r.empty?tip('这个文件为空。'):r.rows?tip('共 '+r.total+' 条记录'+(r.total>100?'，仅显示前 100 条':'')+(r.wide?'，仅显示前 100 列':'')+'。')+table(r.rows):'<pre>'+h(r.text)+'</pre>';
    overlay('预览 '+relative(f),'<div class="bar"><h2>'+h(relative(f))+'</h2><button class="ghost" data-act="detail" data-back>'+h(back)+'</button></div>'+
      (warning?tip(warning,'warn'):'')+body,true);
  }
  function maskBundle(){
    if(!masked||masked.problem)return;
    const {picked,entries,zero,size,masked:hits,kept}=masked;
    const title='核对脱敏副本';
    const box=overlay(title,'<h2>'+title+'</h2><p>共 '+picked.length+' 份 CSV，'+sizeText(size)+
      '。已遮盖 '+hits+' 格，保留 '+kept+' 个非空值。</p>'+
      '<p>不含原件和内部核验文件。ZIP 未加密，仅下载到本机。</p>'+
      (zero?'<div class="note warn maskNoHits"><strong>有 '+zero+' 张表未遮盖任何内容</strong>，仍会一并下载。如需补充遮盖，请返回「修改设置」重新选择字段。</div>':'')+
      maskList(entries,h,picked)+
      '<p>请逐份预览或打开副本，检查表头、备注和组合信息是否仍能识别个人。</p>'+
      '<label class="check pad"><input type="checkbox" data-mask-confirm><span>我已逐份核对保留内容'+
      (zero?'，包括未遮盖的工作表':'')+'</span></label>'+
      '<div class="note bad maskBundleProblem" role="alert" hidden></div>'+
      '<footer><button type="button" data-back class="ghost">返回核对</button>'+
      '<button type="button" data-do="saveMaskedZip" class="primary" disabled>确认下载 ZIP</button></footer>');
    box.classList.add('maskBundleDialog');
    const check=box.querySelector('[data-mask-confirm]'),submit=box.querySelector('[data-do=saveMaskedZip]');
    const back=box.querySelector('[data-back]'),problem=box.querySelector('[role=alert]');
    const controller=new AbortController();
    box.addEventListener('close',()=>controller.abort(),{once:true});
    check.onchange=()=>{submit.disabled=check.disabled||!check.checked;};
    for(const button of box.querySelectorAll('[data-mask-preview]'))button.onclick=async()=>{
      if(!box.open||check.disabled||!root.isConnected)return;
      const file=picked[Number(button.dataset.maskPreview)];
      check.disabled=button.disabled=submit.disabled=true;
      button.textContent='读取中…';
      problem.hidden=true;
      try{
        const result=await send({action:'view',masked:true,...stamp(file)},false,controller.signal);
        if(result?.maskVerified!==true)throw Error('无法核实这份副本，已停止预览。');
        if(box.open&&root.isConnected)preview(file,result,'返回清单');
      }catch(e){
        if(!box.open)return;
        check.checked=false;
        problem.textContent=e.message+' 请返回列表核对文件后再试。';
        problem.hidden=false;
        problem.scrollIntoView({block:'nearest'});
      }finally{
        check.disabled=button.disabled=false;
        button.textContent='预览';
        submit.disabled=!check.checked;
      }
    };
    submit.onclick=async()=>{
      if(!box.open||!root.isConnected||!check.checked||check.disabled||submit.disabled)return;
      check.disabled=submit.disabled=true;
      submit.textContent='正在核验并打包…';
      back.textContent='取消下载';
      problem.hidden=true;
      try{
        const blob=await send({action:'maskBundle',files:picked.map(stamp),confirm:true},true,controller.signal);
        if(!box.open||!root.isConnected)return;
        download(blob,'办公搭子-脱敏副本-'+id+'.zip');
        box.close();
        toast('已提交浏览器下载，共 '+picked.length+' 份脱敏副本。');
      }catch(e){
        if(!box.open)return;
        problem.textContent=e.message+' 本次未下载。请返回刷新列表，若仍失败，请重新脱敏。';
        problem.hidden=false;
        check.checked=check.disabled=false;
        submit.textContent='确认下载 ZIP';
        back.textContent='返回核对';
        problem.scrollIntoView({block:'nearest'});
        back.focus();
      }
    };
  }
  async function pack(excel=false){
    const picked=selected(),size=excel?validateCollection(picked):validateBundle(picked);
    showError('');
    const warnings=[...new Set(picked.map(f=>resultWarning(f.name,cmd)).filter(Boolean))];
    const hidden=picked.length-filtered.filter(f=>chosen.has(f.name)).length;
    const title=excel?'合成 Excel 工作簿':'核对下载清单';
    const note=excel?'每份表格单独一页，原文件不变。工作簿未加密。':'保留子目录，ZIP 未加密。仅下载到本机。';
    const box=overlay(title,'<h2>'+title+'</h2><p>共 '+picked.length+' 份，'+sizeText(size)+'。'+note+'</p>'+
      (hidden?tip('其中 '+hidden+' 份在当前筛选范围之外，请核对下方完整清单。','warn'):'')+
      (warnings.length?'<div class="note warn"><strong>分享前请核对</strong><ul>'+warnings.map(s=>'<li>'+h(s)+'</li>').join('')+'</ul></div>':tip('请检查内容和接收范围，文件不会自动脱敏。'))+
      (excel?'<div id="excelSummary" role="status">正在核对工作表…</div>':'<ol class="packList">'+picked.map(f=>'<li>'+h(relative(f))+' <small>'+sizeText(f.size)+'</small></li>').join('')+'</ol>')+
      '<div class="note bad" role="alert" hidden></div><footer><button data-back class="ghost">返回修改</button>'+
      (excel?'<button data-do="saveExcel" class="primary" disabled>确认下载 Excel</button>':'<button data-do="saveZip" class="primary">确认下载 ZIP</button>')+'</footer>',excel);
    const submit=box.querySelector('footer .primary'),back=box.querySelector('[data-back]'),problem=box.querySelector('[role=alert]');
    if(excel){
      const c=new AbortController(),preview=box.querySelector('#excelSummary');
      box.addEventListener('close',()=>c.abort(),{once:true});
      try{
        const plan=await send({action:'collectPreview',files:picked.map(stamp)},false,c.signal);
        if(!box.open||!root.isConnected)return;
        preview.innerHTML=collectionSummary(plan,tip,table);
        submit.disabled=false;
      }catch(e){
        if(!box.open)return;
        preview.remove();submit.remove();
        problem.hidden=false;problem.textContent=e.message;
        back.focus();return;
      }
    }
    submit.onclick=async()=>{
      const c=new AbortController();
      box.addEventListener('close',()=>c.abort(),{once:true});
      submit.disabled=true;submit.textContent=excel?'正在生成工作簿…':'正在打包…';back.textContent='取消下载';problem.hidden=true;
      try{
        const blob=await send({action:excel?'collect':'bundle',files:picked.map(stamp),confirm:true},true,c.signal);
        if(!box.open||!root.isConnected)return;
        download(blob,'办公搭子-'+job.title.split(' · ')[0].replace(/[\\/:*?"<>|]/g,'-').slice(0,50)+'-'+id+(excel?'.xlsx':'.zip'));
        box.close();toast(excel?'已提交浏览器下载，共 '+picked.length+' 张工作表。':'已提交浏览器下载，共 '+picked.length+' 份。');
      }catch(e){
        if(!box.open)return;
        problem.hidden=false;problem.textContent=e.message;
        problem.scrollIntoView({block:'nearest'});
        submit.disabled=false;submit.textContent='重新下载';back.textContent='返回修改';
      }
    };
  }
  search.oninput=kind.onchange=()=>{page=0;draw();};
  list.onchange=e=>{
    if(!e.target.matches('input[type=checkbox]'))return;
    const {checked,value}=e.target;
    if(checked)chosen.add(value);else chosen.delete(value);
    if(onlySelected)draw();else summary();
  };
  root.onclick=async e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled)return;
    e.stopPropagation();
    const a=b.dataset.do||b.dataset.act;
    if(a==='maskBundle'){maskBundle();return;}
    if(a==='reload'){
      if(chosen.size){
        const box=overlay('刷新结果文件','<h2>刷新结果文件</h2><p>刷新将清空本次勾选，重新读取所有文件信息。</p>'+
          '<footer><button data-back class="ghost">取消</button><button class="primary" data-do="refreshNow">清空并刷新</button></footer>');
        box.querySelector('[data-do=refreshNow]').onclick=()=>{box.close();refresh().catch(err=>showError(err.message));};
      }else refresh().catch(err=>showError(err.message));
      return;
    }
    if(a==='view'||a==='download'){
      const f=byName.get(b.dataset.v);
      b.disabled=true;
      try{
        const result=await send({action:a,...stamp(f)},a==='download');
        if(root.isConnected&&root.closest('dialog')?.open){
          if(a==='download')download(result,relative(f).split('/').pop());
          else if(b.isConnected)preview(f,result);
        }
      }catch(err){if(root.isConnected)showError(err.message);}
      finally{b.disabled=false;}
      return;
    }
    if(a==='pack'||a==='collect'){
      try{await pack(a==='collect');}catch(err){showError(err.message);}
      return;
    }
    if(a==='matched'||a==='page'){
      const target=a==='page'?onPage():filtered;
      const clearing=target.every(f=>chosen.has(f.name));
      for(const f of target)if(clearing)chosen.delete(f.name);else chosen.add(f.name);
    }
    if(a==='selected'){onlySelected=!onlySelected;reset();}
    if(a==='clear'){chosen.clear();onlySelected=false;}
    if(a==='reset'){onlySelected=false;reset();}
    if(a==='prev')page--;
    if(a==='next')page++;
    draw();
    if(['prev','next'].includes(a))root.scrollIntoView({block:'start'});
  };
  draw();
}
