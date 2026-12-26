// Scope selectors display metadata from the immutable snapshot, never the
// current inbox. Keep the question when switching to another table.
export function queryWarnings(result,{table,tip}){
  const notes=result.warnings??[];
  if(!notes.length)return '';
  const items=notes.filter(w=>w&&typeof w==='object').map(w=>[
    w.file?[w.file,w.sheet].filter(Boolean).join(' / '):w.group||'分组',
    w.row?'第 '+w.row+' 行':'—',w.reason||'请核对来源']);
  const caption=result.review>notes.length?'核查示例 · 最多 6 项':'核查原因';
  return '<section class="queryWarnings reviewTable"><strong>'+caption+'</strong>'+
    (items.length?table([['来源或分组','位置','说明'],...items]):'')+
    notes.filter(w=>typeof w==='string').map(w=>tip(w,'warn')).join('')+'</section>';
}
export function scopeFields({field}){
  const text=(key,title,example)=>field(key,title,example);
  return '<details id="queryScope"><summary>选择数据表、日期和字段（可选）</summary>'+
    '<div class="bar"><button type="button" class="link" data-read-scope>查看库中表格</button>'+
    '<button type="button" class="link" data-clear-scope>清除限定</button></div>'+
    '<div class="scopePicker" aria-live="polite"></div>'+
    '<div class="form">'+text('file','文件相对路径','例如 订单.csv')+text('sheet','工作表名','选中表格后自动填写')+'</div>'+
    '<div class="form numericScope">'+text('group','分组字段','例如 门店')+text('value','数值字段','例如 销售额')+
    text('whereField','筛选字段','例如 区域')+text('whereValue','精确匹配值','例如 华南')+
    field('from','起始日期','',false,false,'','date')+field('to','截止日期','',false,false,'','date')+
    text('date','日期字段','按原表列名填写')+'<small>起止日期均含当天。设置日期后，请从问题中去掉月份、今年等时间条件。</small></div></details>';
}
const columns=['group','value','date','whereField'];
const scoped=['file','sheet',...columns,'whereValue','from','to'];
export function mountScope(form,{act,tip,h}){
  const el=form.elements,box=form.querySelector('#queryScope'),host=box.querySelector('.scopePicker');
  const button=box.querySelector('[data-read-scope]');
  const fields=box.querySelector('.numericScope');
  let stamp=0;
  function clearPicker(){
    stamp++;host.replaceChildren();button.disabled=false;
    for(const key of columns)el[key].removeAttribute('list');
  }
  function reset(){
    clearPicker();
    for(const key of scoped)el[key].value='';
  }
  function sync(){
    const search=el.mode.value==='全文检索';
    fields.hidden=search;
    for(const x of fields.querySelectorAll('input'))x.disabled=search;
  }
  const changed=()=>el.question.dispatchEvent(new Event('input',{bubbles:true}));
  el.id.addEventListener('input',reset);
  el.mode.addEventListener('input',sync);
  for(const key of ['file','sheet'])el[key].addEventListener('input',clearPicker);
  box.querySelector('[data-clear-scope]').onclick=()=>{reset();changed();};
  function choose(entry,restore=false){
    if(!restore)for(const key of scoped)el[key].value='';
    for(const key of columns)el[key].removeAttribute('list');
    const info=host.querySelector('.scopeInfo');info.replaceChildren();
    if(entry){
      el.file.value=entry.file;el.sheet.value=entry.sheet;
      for(const key of columns)el[key].setAttribute('list','scopeNames');
      const labels=entry.units.slice(0,8).map(u=>{
        const types=[u.percentage?'百分比':'',u.date?'日期':'',u.partial?'时间或时长':'',
          u.invalidDate?'日期异常':'',u.unknown?'格式待确认':''].filter(Boolean);
        return types.length?'「'+u.column+'」含'+types.join('、'):'';
      }).filter(Boolean);
      info.innerHTML='<small>'+h(entry.fields.slice(0,12).join('、')+(entry.fields.length>12?'…':''))+'</small>'+
        (labels.length?tip(labels.join('。')+'。请核实数值字段的单位。'):'')+
        '<datalist id="scopeNames">'+entry.fields.map(k=>'<option value="'+h(k)+'"></option>').join('')+'</datalist>';
    }
    if(!restore)changed();
  }
  async function read(){
    const current=++stamp;
    box.open=true;button.disabled=true;
    host.innerHTML='<small>正在读取建库时的表头…</small>';
    try{
      const {tables,more}=await act('libraryScope',{id:el.id.value});
      if(stamp!==current||!form.isConnected)return;
      if(!tables.length){host.innerHTML=tip('这份资料库没有可选的表格。可切换到全文检索，或查看索引报告。');return;}
      const options=tables.map((t,i)=>'<option value="'+i+'">'+h(t.file+' / '+t.sheet+' · '+t.rows+' 行')+'</option>');
      host.innerHTML='<label class="field"><span>选一张表查询</span><select aria-label="选一张表查询"><option value="">不限表格</option>'+
        options.join('')+'</select></label><div class="scopeInfo"></div>'+
        (more?'<small>仅列前 200 张表。可按索引报告手填来源。</small>':'');
      const selector=host.querySelector('select');
      selector.onchange=()=>choose(selector.value===''?null:tables[Number(selector.value)]);
      const index=tables.findIndex(t=>t.file===el.file.value&&t.sheet===el.sheet.value);
      if(index>=0){
        selector.value=String(index);choose(tables[index],true);
      }else if(el.file.value||el.sheet.value){
        selector.options[0].textContent='使用手填范围';
      }
      selector.focus();
    }catch(e){if(current===stamp)host.innerHTML=tip(e.message,'warn');}
    finally{if(current===stamp)button.disabled=false;}
  }
  button.onclick=read;
  sync();
  return {read,sync};
}
