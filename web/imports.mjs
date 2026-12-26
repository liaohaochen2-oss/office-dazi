// Keep the user's File objects only for the lifetime of this interaction.
// The server rechecks a chosen "reuse" against the actual file a second time.
import {appendTables,resumeImport,taskDraft} from './experience.mjs';

const table=/\.(csv|tsv|xlsx)$/i;
const doc=/\.(txt|md|pdf|docx|png|jpe?g|tiff?|heic|bmp|webp)$/i;
const word=/\.docx$/i;
const labels={saved:'导入',copied:'另存',reused:'复用',skipped:'跳过',failed:'失败'};
export function receipt(items){
  const rows=items.map(({file,name,status,message,original})=>({
    source:file.name,status,name,message,original
  }));
  const names=[...new Set(rows.filter(x=>['saved','copied','reused'].includes(x.status)).map(x=>x.name))];
  const text=Object.entries(labels).map(([s,label])=>{
    const n=rows.filter(x=>x.status===s).length;
    return n?label+' '+n+' 份':'';
  }).filter(Boolean).join('，');
  return {rows,names,text};
}

export async function transfer(items,send,progress,stopped){
  for(const [i,x] of items.entries()){
    if(stopped()||x.mode==='skip'){
      x.status='skipped';
      x.message=stopped()?'已停止后续导入':'保留已有文件，本次未导入';
      continue;
    }
    progress(i,x);
    try{
      const r=await send(x.file,x.mode);
      if(r.status==='conflict'){
        x.original=r.name;x.conflict=r;x.status='conflict';
      }else{
        if(!['saved','reused'].includes(r.status)||!r.name)throw Error('导入状态不明，请核对收件箱');
        x.name=r.name;x.status=x.mode==='copy'?'copied':r.status;
        delete x.message;
      }
    }catch(e){
      x.status='failed';
      x.message=String(e.message).replace('Failed to fetch','本机连接已断开，请检查工作台服务并重新检查文件。');
    }
  }
}

// Only fill unambiguous roles. Never infer the order of two uploaded tables.
// A same-name copy may be a replacement or an additional period, so unselect
// its old counterpart and ask the user to choose if that role was already set.
export function resumeDraft(origin,report){
  const {tool:k,params={}}=origin;
  const q={...params},names=report.names;
  const copies=report.rows.filter(x=>x.status==='copied');
  const changed=new Set(copies.map(x=>x.original));
  const ambiguous=names.some(n=>changed.has(n));
  const missing=[];
  for(const key of ['file','other','more','finished']){
    if(q[key]&&changed.has(q[key])){q[key]='';missing.push(key);}
  }
  if(q.file==='@batch')q.file='';
  delete q.confirm;
  if(k==='learn'){
    for(const [role,rowKey,sheetKey] of [['file','header','source-sheet'],['other','target-header','target-sheet']]){
      if(!q[role]||report.rows.some(r=>r.status==='saved'&&r.name===q[role])){
        delete q[rowKey];delete q[sheetKey];
      }
    }
    delete q.trialStamp;
    return q;
  }
  if(report.rows.some(x=>x.status==='copied'||x.status==='failed'||x.status==='skipped'))q._checkScope=true;
  if(k==='infer'||k==='apply-multi'){
    // A source, target or plan might have been replaced. Keep explicit
    // unaffected selections only. Never apply answers from a prior trial.
    delete q.choice;delete q.choiceStamp;delete q.previewStamp;
    q.files=(q.files||[]).filter(n=>!changed.has(n));
    if(!q.other||report.rows.some(x=>x.status==='saved'&&x.name===q.other))delete q['target-sheet'];
    if(k==='apply-multi')delete q.macro;
    else if(q.macro&&(changed.has(q.macro)||report.rows.some(x=>x.status==='saved'&&x.name===q.macro))){
      delete q.macro;
      q._checkScope=true;
    }
    if(k==='apply-multi'&&!q.planId&&!q.file&&!q._checkScope){
      const plans=names.filter(n=>/\.json$/i.test(n));
      if(plans.length===1)q.file=plans[0];
    }
    return q;
  }
  if(k==='tasks'){
    const draft=taskDraft(q);
    const previousCopies=new Set(copies.filter(r=>r.original===params.other).map(r=>r.name));
    const additions=names.filter(n=>table.test(n)&&n!==draft.other&&!changed.has(n)&&!previousCopies.has(n));
    draft.files=[...new Set([...draft.files.filter(n=>!changed.has(n)&&n!==draft.other),...additions])];
    if(names.some(n=>!table.test(n))||report.rows.some(r=>r.status==='saved'&&r.name===params.other))draft._checkScope=true;
    return draft;
  }
  if(k==='combine'||k==='collect'){
    if(k==='collect'&&names.some(n=>!/\.(csv|tsv)$/i.test(n)))q._checkScope=true;
    q.files=(q.files||[]).filter(n=>!changed.has(n));
    return appendTables(k,q,names.filter(n=>!changed.has(n)));
  }
  if(['index','inbox','organize'].includes(k))return q;
  if(k==='clean'&&(missing.includes('file')||report.rows.some(r=>r.status==='saved'&&r.name===q.file))){
    q.trim='';q.dates='';q.sheet='';q.dedupe=false;delete q['excel-dates'];delete q._excelDateHint;delete q._fromCheck;delete q.header;
  }
  if(k==='run'&&(!q.other||report.rows.some(r=>r.status==='saved'&&r.name===q.other))){
    delete q['target-header'];delete q['target-sheet'];
  }
  if(k==='check'||k==='mask'){
    if(!q.file||report.rows.some(r=>r.status==='saved'&&r.name===q.file)){
      delete q.header;delete q.sheet;
      if(k==='mask'&&q['sheet-fields']){delete q['sheet-fields'];q._checkScope=true;}
    }
    if(k==='check'&&(!q.other||report.rows.some(r=>r.status==='saved'&&r.name===q.other))){
      delete q['previous-header'];delete q['previous-sheet'];
    }
  }
  if(['lookup','diff','reconcile','report'].includes(k)){
    q.file??='';q.other??='';
    if(!q.file)delete q.header;
    if(!q.other)delete q['right-header'];
    if(missing.length||ambiguous||report.rows.some(x=>x.status==='skipped'||x.status==='failed'))return q;
    return appendTables(k,q,names.filter(n=>n!==q.file&&n!==q.other));
  }
  const matching=pattern=>names.filter(n=>pattern.test(n)&&!changed.has(n));
  const first=matching(({fill:word,convert:word,extract:doc,workflow:/\.json$/i})[k]||table);
  if(!q.file)q.file=resumeImport(first,origin).file||'';
  if(k==='fill'&&!q.other){
    const sheets=matching(table);
    q.other=sheets.length===1?sheets[0]:'';
  }
  return q;
}

// A separate modal freezes the underlying form while it is being refreshed.
export async function importBatch(files,box,send,h){
  const items=files.map(file=>({file,mode:'check'}));
  let stop=false;
  const show=(title,body)=>{
    box.innerHTML='<h2 id="importHeading">'+title+'</h2>'+body;
    if(!box.open)box.showModal();
    box.scrollTop=0;
  };
  const run=async queue=>{
    show('正在导入本机收件箱','<p role="status"></p><progress value="0" max="'+queue.length+'"></progress>'+
      '<footer><small>已保存的文件会保留</small><button class="ghost" type="button">停止后续导入</button></footer>');
    const button=box.querySelector('button');
    button.onclick=()=>{stop=true;button.disabled=true;button.textContent='正在完成当前文件…';};
    box.oncancel=e=>{e.preventDefault();button.click();};
    await transfer(queue,send,(i,item)=>{
      box.querySelector('p').textContent='第 '+(i+1)+' / '+queue.length+' 份　'+item.file.name;
      box.querySelector('progress').value=i;
    },()=>stop);
  };
  const decide=(cancel,action)=>new Promise(resolve=>{
    const done=value=>{box.oncancel=null;box.onclick=null;resolve(value);};
    box.oncancel=e=>{e.preventDefault();done(cancel);};
    box.onclick=e=>{
      const b=e.target.closest('button[data-choice]');
      if(b&&action(b.dataset.choice)!==false)done(b.dataset.choice);
    };
  });
  const conflicts=async queue=>{
    const same=queue.filter(x=>x.conflict.same).length;
    const format=n=>Number(n).toLocaleString('zh-CN')+' 字节';
    const rows=queue.map(({file,conflict:c},i)=>{
      const detail=c.same?'文件内容完全一致，复用时不会重复保存。':
        '已有 '+format(c.size)+'，新文件 '+format(file.size)+'。另存时预计命名为「'+c.suggestion+'」。';
      return '<div class="collision"><div class="grow"><strong>'+h(file.name)+'</strong>'+
        '<span class="badge '+(c.same?'':'warn')+'">'+(c.same?'内容相同':'内容不同')+'</span>'+
        '<small>'+h(detail)+'</small></div><select aria-label="第 '+(i+1)+' 份 '+h(file.name)+' 的处理方式">'+
        (c.same?'<option value="reuse">复用已有文件</option>':'')+'<option value="skip">跳过这份</option>'+
        (c.same?'':'<option value="copy">另存为副本</option>')+'</select></div>';
    }).join('');
    show('有 '+queue.length+' 份文件重名','<p>原文件不会被覆盖。另存后，按文件名设置的计划仍读原名，处理整个收件箱时会包含两个版本。</p>'+
      (queue.length>1?'<div class="actions">'+(same?'<button data-choice="reuse" class="link">相同内容全部复用</button>':'')+
        (queue.length>same?'<button data-choice="copy" class="link">不同内容全部另存</button>':'')+'</div>':'')+
      '<div class="box">'+rows+'</div><footer><button class="ghost" data-choice="skip">'+(queue.length>1?'跳过全部重名文件':'跳过')+
      '</button><button class="primary" data-choice="continue">按选择继续</button></footer>');
    const fields=[...box.querySelectorAll('select')];
    fields[0].focus({preventScroll:true});
    const choice=await decide('skip',action=>{
      if(['copy','reuse'].includes(action)){
        for(const field of fields)if(field.querySelector('option[value="'+action+'"]'))field.value=action;
        return false;
      }
    });
    queue.forEach((x,i)=>{x.mode=choice==='skip'?'skip':fields[i].value;});
  };
  try{
    let queue=items;
    while(queue.length){
      await run(queue);
      const collisions=queue.filter(x=>x.status==='conflict');
      if(collisions.length){
        if(stop)collisions.forEach(x=>{x.status='skipped';x.message='已停止后续导入';});
        else{await conflicts(collisions);await run(collisions);}
      }
      const failed=items.filter(x=>x.status==='failed');
      if(!failed.length||stop)break;
      show('有 '+failed.length+' 份文件未能导入','<p>'+receipt(items).text+'。已成功的文件会保留。</p><div class="box">'+
        failed.map(x=>'<div class="item"><div class="grow"><strong>'+h(x.file.name)+'</strong><small>'+h(x.message)+'</small></div></div>').join('')+
        '</div><footer><button class="ghost" data-choice="retry">重新检查失败项</button><button class="primary" data-choice="done">完成导入</button></footer>');
      box.querySelector('[data-choice=done]').focus({preventScroll:true});
      if(await decide('done',()=>{})!=='retry')break;
      queue=failed;
      for(const x of queue)x.mode='check';
    }
    return receipt(items);
  }finally{
    box.oncancel=null;box.onclick=null;box.replaceChildren();box.close();
  }
}

export function importReceipt(report,h,inForm=false){
  const details=report.rows.filter(x=>inForm||x.status!=='saved');
  if(!details.length)return '';
  const line=x=>'<li>'+labels[x.status]+' · '+h(x.source)+(x.name&&x.name!==x.source?' → <strong>'+h(x.name)+'</strong>':'')+
      (x.message?'　'+h(x.message):'')+'</li>';
  const problem=details.some(x=>x.status==='failed'||x.status==='skipped');
  const copies=details.some(x=>x.status==='copied');
  return '<details class="importReceipt note '+(problem?'warn':'green')+'"'+(details.length<=4&&(copies||problem||details.some(x=>x.status==='reused'))?' open':'')+'>'+
    '<summary>'+h(report.text)+'</summary><ul>'+details.map(line).join('')+'</ul>'+
    (copies?'<small>原文件仍在收件箱。请核对当前选择，避免两个版本重复计入。</small>':'')+'</details>';
}
