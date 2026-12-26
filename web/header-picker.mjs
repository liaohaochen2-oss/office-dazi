const paired={lookup:['主表','参照表'],diff:['上期表','本期表'],reconcile:['订单表','回款表']};
export function headerCaption(cmd,r,q={}){
  if(cmd==='check'){
    const row=q.header?'第 '+q.header+' 行':'首个非空行';
    const previous=q['previous-header']?'第 '+q['previous-header']+' 行':'首个非空行';
    return '表头位置为本期'+row+(q.other?'，上期'+previous:'')+'。请核对明细范围。';
  }
  if(!q.header&&!q['right-header'])return '';
  const roles=paired[cmd];
  const label=roles?roles[0]+'第 '+r.header+' 行，'+roles[1]+'第 '+r.rightHeader+' 行':
    (cmd==='combine'?'全部所选表格':'')+'第 '+(r.header??q.header)+' 行';
  return '表头位置为'+label+'。仅处理各自表头下方的明细，请核对是否漏行。';
}

export function mountHeaderPicker({form,slot,k,right,filename,sheet,previous,read,initial,act,h,tip}){
  const group=k==='combine',side=right?'right':'left',key=right?(k==='run'?'target-header':k==='check'?'previous-header':'right-header'):'header';
  const label=k==='run'?'成品':k==='check'?(right?'上期':'本期'):paired[k]?.[right?1:0]||(group?'全部表格':'原表');
  const box=document.createElement('details');
  box.className='wide headerPicker';box.dataset.side=side;
  box.innerHTML='<summary></summary><div class="rowControls">'+
    '<label class="field"><span>'+label+'表头行号</span><input type="text" name="'+key+'" inputmode="numeric" placeholder="默认位置" autocomplete="off"></label>'+
    '<button type="button" data-head="sample" class="ghost">查看'+(group?'首份表格':'')+'前几行</button>'+
    '<button type="button" data-head="apply" class="ghost">读取这一行</button>'+
    '<button type="button" data-head="clear" class="link">恢复默认</button></div>'+
    '<small>'+(group?'所有勾选文件共用这个行号。':'')+'按原表行号填写，表头上方的行不会计入明细。预览片段仅在本机显示。</small>'+
    '<div class="rowOptions" aria-live="polite"></div>';
  slot.after(box);
  const input=box.querySelector('input'),caption=box.querySelector('summary'),options=box.querySelector('.rowOptions');
  const get=k=>box.querySelector('[data-head="'+k+'"]');
  let ticket=0;
  input.value=previous?.[key]??'';
  const sync=()=>{
    const row=input.value;
    caption.textContent=row?label+'表头 · 第 '+row+' 行（可修改）':'表头不在首行？';
    get('clear').hidden=!row;
    get('apply').disabled=!row||!filename();
    get('sample').disabled=!filename();
    box.hidden=!filename()&&!row;
  };
  function resetPreview(){
    ticket++;options.replaceChildren();sync();
  }
  function select(value){
    input.value=value;
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function apply(){
    if(!filename())return;
    box.open=false;
    read();
  }
  function sourceChanged(keep=false){
    resetPreview();
    if(!keep&&input.value){
      select('');
      return true;
    }
    return false;
  }
  async function sample(){
    const current=++ticket,name=filename();
    const inherit=right&&k!=='run'&&(k!=='check'||/\.xlsx$/i.test(form.elements.file.value));
    const target=sheet.value.trim()||(inherit?form.elements.sheet.value.trim():'');
    options.innerHTML='<small>正在读取原表片段…</small>';get('sample').disabled=true;
    try{
      const result=await act('columns',{tool:k,name,showRows:true,sheet:target});
      if(!box.isConnected||current!==ticket)return;
      const names=result[0].tabs||result.map(t=>t.name);
      options.replaceChildren();
      if(names.length>1){
        options.innerHTML='<label class="field"><span>请选择要查看的工作表</span><select aria-label="预览工作表"><option value="">请选择</option>'+
          names.map(n=>'<option value="'+h(n)+'" '+(n===target?'selected':'')+'>'+h(n)+'</option>').join('')+'</select></label>';
        options.querySelector('select').onchange=e=>{
          if(!e.target.value)return;
          sheet.value=e.target.value;
          sheet.dispatchEvent(new Event('input',{bubbles:true}));
          sample();
        };
      }
      if(result[0].error){
        options.insertAdjacentHTML('beforeend',tip(result[0].error,'warn'));
        return;
      }
      const {name:tab,rows,nativeDates,percentages}=result[0];
      if(!rows)return;
      if(percentages)options.insertAdjacentHTML('beforeend',
        tip('有 '+percentages+' 格使用百分比格式。片段中标注原值，例如 12% 显示为 0.12（百分比）。'));
      if(nativeDates){
        const {count,calendar,partial}=nativeDates;
        const dates=count?'按 '+calendar+' 日期系统显示 '+count+' 格日期。':'';
        const other=partial?partial+' 格仅含时间、时长或部分日期，保留原数值。':'';
        options.insertAdjacentHTML('beforeend',tip(dates+other,partial?'warn':'plain'));
      }
      options.insertAdjacentHTML('beforeend','<small>'+h(name)+(/\.xlsx$/i.test(name)?' · '+h(tab):'')+'。点选含列名的一行，最多显示前 10 条非空记录的片段。</small>'+
        '<div class="rowSamples">'+rows.map(r=>'<button type="button" data-row="'+r.row+'" class="link"><strong>第 '+r.row+' 行</strong><span>'+h(r.text)+'</span></button>').join('')+'</div>');
    }catch(e){
      if(box.isConnected&&current===ticket)options.innerHTML=tip(e.message,'warn');
    }finally{if(current===ticket)sync();}
  }
  box.ontoggle=()=>{if(!box.open)resetPreview();};
  box.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn)return;
    e.stopPropagation();
    if(btn.dataset.head==='sample')return sample();
    if(btn.dataset.head==='clear'){select('');box.open=false;caption.focus();return;}
    if(btn.dataset.row)select(btn.dataset.row);
    apply();
  };
  input.addEventListener('input',()=>{resetPreview();initial();});
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();apply();}});
  sync();
  return {input,sourceChanged,reveal(){box.open=true;}};
}

export function tableDateReview(result,tool,{h,tip}){
  const rows=result.calendars;
  if(!Array.isArray(rows)||!rows.length||!result.calendarNote)return '';
  const count=rows.reduce((n,x)=>n+x.count,0);
  const partial=rows.reduce((n,x)=>n+(x.partial||0),0);
  const types=[...new Set(rows.filter(x=>x.count).map(x=>x.calendar))].sort();
  const caption=[count?'已换算 '+count+' 格日期 · '+types.join(' 和 ')+' 日历':'',partial?partial+' 格需核对格式':''].filter(Boolean).join(' · ');
  const note=tool==='combine'?(result.format==='xlsx'?'合并和分表保留 Excel 日期类型，预览以文字显示。':'CSV 使用年月日文本。'):
    tool==='diff'?'按日期和时刻比对。文本写法不同仍可能显示为修改。':
    tool==='reconcile'?'日期和时间格式的数字不计入金额。请确认金额列。':
    '补列结果按年月日显示，带时间的值保留时刻。';
  return '<details class="sample tableDates"'+(partial?' open':'')+'><summary>'+h(caption)+'</summary>'+
    tip(result.calendarNote+' '+note,partial?'warn':'plain')+'</details>';
}

export function percentageColumns(columns,tool){
  if(!Array.isArray(columns)||!columns.length)return '';
  const labels=columns.slice(0,6).map(x=>'「'+x+'」').join('、')+(columns.length>6?'等 '+columns.length+' 列':'');
  const note=tool==='clean'?'CSV 将附原单位记录，请勿把该列当成日期或金额。':
    tool==='reconcile'?'请选用实际金额列。':tool==='combine'?'请用其他列拆分和查重。':
    tool==='lookup'?'补列保留原值，例如 12% 对应 0.12。':'请核对两期单位是否相同。';
  return labels+'含百分比格式。'+note;
}

export function tableUnitReview(result,tool,{h,tip},preview=false){
  const notes=[];
  if(tool==='reconcile'){
    for(const [side,label,field] of [['orders','订单金额','amount'],['payments','到账金额','right-amount']]){
      const meta=result.sources?.[side];
      if(!meta?.rateAmount&&!meta?.timeAmount)continue;
      const problems=[meta.rateAmount?meta.rateAmount+' 格百分比':'',
        meta.timeAmount?meta.timeAmount+' 格日期、时间或时长':''].filter(Boolean).join(' 和 ');
      notes.push(tip(label+'列「'+meta.amount+'」含 '+problems+'，相关订单暂不计算差额。请核实原表或改选金额列。','warn')+
        (preview?'<button type="button" class="link" data-fix-amount="'+field+'">重选'+label+'列</button>':''));
    }
  }
  if(result.percentageNote){
    const description=tool==='combine'&&result.format==='xlsx'?'合并表保留百分比格式。':
      tool==='diff'?'按原值比对，百分比格式差异会单独提示。':'';
    const note=h(result.percentageNote+description);
    notes.push(notes.length?'<details class="sample tableRates"><summary>百分比识别说明</summary><small>'+note+'</small></details>':
      '<small class="tableRates">'+note+'</small>');
  }
  return notes.join('');
}

export function cleanUnitSummary(result,params,{h,table}){
  const info=result.preservedUnits;
  if(!info?.cells)return '';
  const view=info.columns.slice(0,20);
  const buttons=[];
  if(result.previewStamp&&/\.xlsx$/i.test(params?.file)){
    const selected=String(params.dates||'').split(/[,，、]/).map(x=>x.trim());
    for(const {name,kind} of view){
      if(!kind.startsWith('日期序号')||selected.includes(name)||/[，、,]|^\*$|^-/.test(name))continue;
      selected.push(name);
      buttons.push('<button type="button" class="link" data-add-date="'+h(name)+'">将「'+h(name)+'」加入日期列</button>');
    }
  }
  return '<details open class="sample cleanUnits"><summary>保留原单位 · '+info.cells+' 格</summary>'+
    table([['字段','原单位','格数'],...view.map(c=>[c.column+' · '+c.name,c.kind,c.count])])+
    (info.columns.length>view.length?'<small>仅列出前 20 项，全部记录见核验文件。</small>':'')+
    (buttons.length?'<small>如需显示年月日，可加入日期列，再勾选原生 Excel 日期并重新预演。</small>'+buttons.join(''):'')+
    '</details>';
}
