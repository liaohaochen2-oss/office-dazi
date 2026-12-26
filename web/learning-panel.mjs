export function calendarLabel(info){
  const dates=info.count?'按 '+info.calendar+' 日期系统读取 '+info.count+' 格日期'+(info.timed?'，其中 '+info.timed+' 格含时间':''):'';
  return dates+(info.partial?(dates?'。':'')+info.partial+' 格仅含时间、时长或部分日期，保留原数值':'');
}

export function calendarNote(pair,tip){
  if(!pair)return '';
  const lines=[];
  if(pair.source)lines.push('原表'+calendarLabel(pair.source));
  if(pair.target)lines.push('成品'+calendarLabel(pair.target));
  const mixed=pair.source&&pair.target&&pair.source.calendar!==pair.target.calendar;
  if(!lines.length)return '';
  return tip((pair.sample?'本次第 '+pair.sample+' 组 · ':'')+lines.join('。')+'。'+
    (mixed?'已按各自日历换算，建议抽查同一笔业务的日期。':''));
}

// Try a complete learning pass without creating a library or retaining examples.
export function mountLearning({form,rule,positions,previous,wireColumns,act,submit,fail,done,h,table,tip}){
  const fields=form.elements,trial=form.querySelector('[data-act="trialLearn"]');
  const save=form.querySelector('[type="submit"]'),panel=form.querySelector('#preview');
  const error=form.closest('dialog').querySelector('#error');
  let revision=0,trialStamp='',reviewed=false;
  fields.rule.readOnly=!!rule;
  const consent=fields.confirm.closest('label');
  panel.after(consent);
  const params=()=>{
    const q=Object.fromEntries(new FormData(form));
    delete q.pickSheet;delete q.pickRight;delete q.confirm;
    return {...q,mode:rule?'append':'new'};
  };
  const needsTrial=()=>rule||reviewed||['header','target-header','source-sheet','target-sheet','more','finished','key','filter','sort','group']
    .some(k=>fields[k].value.trim());
  function update(){
    save.hidden=!!needsTrial()&&!trialStamp;
    consent.hidden=save.hidden;
    trial.textContent=trialStamp?'重新试学':'先试学';
    trial.className=save.hidden?'primary':'ghost';
    if(!trialStamp)panel.innerHTML=needsTrial()?tip('请先试学。确认处理步骤和回放结果后，再保存候选规则。'):'';
  }
  function invalidate(event){
    if(event.target===fields.confirm){error.hidden=true;return;}
    revision++;trialStamp='';fields.confirm.checked=false;error.hidden=true;update();
  }
  for(const right of [false,true]){
    const file=right?fields.other:fields.file;
    const sheetKey=right?'target-sheet':'source-sheet',rowKey=right?'target-header':'header';
    const sheet=fields[sheetKey];
    function sync(){
      sheet.disabled=!/\.xlsx$/i.test(file.value);
      sheet.closest('label').hidden=sheet.disabled;
      if(sheet.disabled)sheet.value='';
    }
    let first=!file.value;
    file.addEventListener('change',()=>{sheet.value=first?positions[sheetKey]||'':'';sync();});
    sync();
    wireColumns(form,right?'run':'learn',right,previous);
    file.addEventListener('change',()=>{
      if(first&&positions[rowKey]){
        fields[rowKey].value=positions[rowKey];
        fields[rowKey].dispatchEvent(new Event('input',{bubbles:true}));
      }
      first=false;
    });
  }
  form.addEventListener('input',invalidate);
  form.addEventListener('change',invalidate);
  update();
  async function preview(){
    if(!form.reportValidity()||trial.disabled)return;
    const ticket=++revision;
    trialStamp='';reviewed=true;fields.confirm.checked=false;
    trial.disabled=true;error.hidden=true;update();
    panel.innerHTML=tip('正在试学并逐组回放，本次不会写入规则库。');
    try{
      const r=await act('rule',{op:'trial',...params()});
      if(ticket!==revision||!form.isConnected)return;
      trialStamp=r.trialStamp;
      panel.innerHTML='<div class="reviewBox"><strong>试学通过 · '+h(r.samples)+' 组回放通过，尚未保存</strong>'+
        (r.calendars||[]).map(pair=>calendarNote(pair,tip)).join('')+
        '<ol>'+r.changes.map(c=>'<li>'+h(c)+'</li>').join('')+'</ol>'+
        '<small>回放只检查参与学习的样例。启用后请用另一批手工成品验证。</small></div>'+
        table([['样例','成品行数','核对单元格','差异'],...r.checks.map(c=>[c.sample,c.rows,c.cells,c.differences])]);
      consent.scrollIntoView({block:'nearest'});
    }catch(e){
      if(ticket===revision&&form.isConnected)fail(e);
    }finally{
      if(form.isConnected){trial.disabled=false;update();}
    }
  }
  trial.onclick=e=>{e.stopPropagation();preview();};
  form.onsubmit=submit(async()=>{
    if(save.hidden)return preview();
    if(!fields.confirm.checked){
      fields.confirm.focus();
      throw Error('请先阅读并勾选本机保留样例的说明。只想看效果，可以点「先试学」。');
    }
    const q=params();
    trial.disabled=true;
    try{
      const result=await act('rule',{op:'evolve',...q,trialStamp,confirm:true});
      if(form.isConnected&&form.closest('dialog').open)await done(result,q.rule);
    }catch(e){
      if(form.isConnected){invalidate({});throw e;}
    }finally{trial.disabled=false;}
  });
}
