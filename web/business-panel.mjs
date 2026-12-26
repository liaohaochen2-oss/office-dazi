const units=[['percentage','百分比'],['clock','日内时刻'],['partial','时长或局部日期'],['date','日期']];
export function unitLabels(entry){
  return units.filter(([k])=>entry[k]).map(([k,label])=>label+' '+entry[k]+' 格').join('、');
}

export function businessNotice(rows,q){
  const issues=[];
  for(const [i,table] of rows.entries()){
    if(!table?.columns)continue;
    const label=i?'上期':'本期';
    for(const [key,role] of [['group','分组'],['value','指标'],['date','日期']]){
      const name=q[key]?.trim();
      if(!name||i&&key==='date')continue;
      const info=table.units?.find(x=>x.column===name);
      const ref=label+role+'列「'+name+'」';
      if(!table.columns.includes(name))issues.push(ref+'不存在。');
      else if(info&&(info.percentage||info.clock||info.partial||key==='value'&&info.date))
        issues.push(ref+'含'+unitLabels(info)+'。');
    }
  }
  return issues.length?issues.join('')+'请核对所选列和单位。预演时会逐行检查。':'';
}

export function mountBusiness({form,tool,act,h,tip}){
  const pair=tool==='report',el=form.elements;
  const detail=document.createElement('div');
  detail.className='wide businessAdvice';detail.setAttribute('aria-live','polite');
  if(pair)el.value.closest('label').after(detail);
  const results=[],reset=[];
  function advise(){
    if(!pair)return;
    const q={group:el.group.value,value:el.value.value,date:el.date.value};
    const message=businessNotice(results,q);
    detail.innerHTML=message?tip(message,'warn'):'';
    const current=results[0]?.columns,previous=results[1]?.columns;
    const previousSet=previous&&new Set(previous);
    const shared=current&&previous?current.filter(n=>previousSet.has(n)):current??previous;
    for(const [key,names] of [['group',shared],['value',shared],['date',current]]){
      const id='dazi-'+key+'-choices';
      if(!names?.length){el[key].removeAttribute('list');continue;}
      const list=document.createElement('datalist');
      list.id=id;list.innerHTML=names.map(n=>'<option value="'+h(n)+'"></option>').join('');
      detail.append(list);el[key].setAttribute('list',id);
    }
    if(current&&previous){
      detail.insertAdjacentHTML('beforeend','<small>'+h(shared.length?'两期有 '+shared.length+' 个同名字段。分组和指标可从中选择，日期只读本期。':'两期没有同名列，请检查工作表和表头。')+'</small>');
    }
  }
  if(pair)for(const key of ['group','value','date'])el[key].addEventListener('input',advise);
  for(let i=0;i<(pair?2:1);i++){
    const file=i?el.other:el.file,sheet=i?el['previous-sheet']:el.sheet;
    const label=pair?(i?'上期':'本期'):'原表',side=i?'right':'left';
    const box=document.createElement('div');
    box.className='wide columnPicker businessFields';box.dataset.side=side;
    sheet.closest('label').after(box);
    let ticket=0;
    const excel=()=>/\.xlsx$/i.test(file.value);
    const target=()=>sheet.value.trim()||(i&&el.file.value!==file.value&&/\.xlsx$/i.test(el.file.value)?el.sheet.value.trim():'');
    function clear(){
      ticket++;results[i]=null;
      sheet.disabled=!excel();sheet.closest('label').hidden=sheet.disabled;
      box.innerHTML=file.value?'<button type="button" class="link" data-act="columns" data-v="'+side+'">读取'+label+'表头和单位</button>':'';
      advise();
    }
    reset[i]=clear;
    function change(){
      clear();
      if(!i&&pair&&!el['previous-sheet'].value)reset[1]?.();
    }
    file.addEventListener('change',()=>{sheet.value='';change();});
    sheet.addEventListener('input',change);
    box.onclick=e=>{if(e.target.closest('[data-act=columns]'))read();};
    async function read(){
      const current=++ticket;
      const selected=excel()?target():'';
      box.innerHTML='<small>正在核对'+label+'字段…</small>';
      try{
        const [r]=await act('columns',{tool,name:file.value,sheet:selected});
        if(ticket!==current||!form.isConnected)return;
        results[i]=r;advise();
        box.replaceChildren();
        if(excel()&&(r.tabs.length>1||r.chooseSheet)){
          const options=r.tabs.map(n=>'<option value="'+h(n)+'" '+(selected===n?'selected':'')+'>'+h(n)+'</option>').join('');
          box.innerHTML='<label class="field"><span>'+label+'工作表</span><select aria-label="'+label+'工作表"><option value="">请选择工作表</option>'+options+'</select></label>';
          box.querySelector('select').onchange=e=>{
            sheet.value=e.target.value;sheet.dispatchEvent(new Event('input',{bubbles:true}));read();
          };
        }
        if(r.error){box.insertAdjacentHTML('beforeend',tip(label+' · '+r.error,'warn'));return;}
        if(r.chooseSheet)return;
        const header=(excel()?'「'+r.name+'」 · ':'')+'第 '+r.row+' 行 · '+r.columns.length+' 列';
        const details=r.units.map(x=>'<small>'+h(x.column+' · '+unitLabels(x))+'</small>').join('');
        box.insertAdjacentHTML('beforeend','<small>'+h(header)+'</small><small class="columnNames">'+
          h(r.columns.slice(0,12).join('、'))+(r.columns.length>12?'…':'')+'</small>'+
          (details?'<details '+(r.units.length<=5?'open ':'')+'class="unitDetails"><summary>'+r.units.length+' 列含百分比或日期时间</summary>'+details+'</details>':''));
      }catch(e){
        if(ticket===current&&form.isConnected){
          clear();box.insertAdjacentHTML('beforeend',tip(label+' · '+e.message,'warn'));
        }
      }
    }
    clear();
  }
}

export function unitResult(r,tool,{tip},preview){
  const s=tool==='catalog'?r:r.completed?.find(x=>x.command==='analyze')?.result?.summary;
  if(!s?.unitReview||!s.unitNote)return '';
  const help=tool==='catalog'?'':'各期合计只含可用分组，暂不展示整体变化率。';
  const actions=preview&&tool==='report'?Object.entries({value:'指标',group:'分组',date:'日期'})
    .filter(([key])=>(s.unitFields??['value']).includes(key))
    .map(([key,name])=>'<button type="button" data-fix-metric="'+key+'" class="link">重选'+name+'列</button>').join(''):'';
  return '<div class="unitResult">'+tip(s.unitNote+help,'warn')+actions+'</div>';
}
