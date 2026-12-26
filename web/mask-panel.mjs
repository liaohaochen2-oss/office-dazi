// Build this panel only from the field-level counts. No source row values.
const description={manual:'手动指定',auto:'自动整列',value:'按内容匹配'};
const fold=s=>s.normalize('NFKC').toLowerCase();
export const keepCount=col=>col.nonempty-col.masked;
export function visibleColumns(cols,query='',onlyKeep=false){
  const text=fold(query.trim());
  return cols.filter(c=>(!onlyKeep||keepCount(c)>0)&&(!text||fold(c.name).includes(text)));
}
export function eligibleColumns(sheets){
  const allowed=new Set(sheets[0]?.columns.map(c=>c.name));
  for(const sheet of sheets.slice(1)){
    const local=new Set(sheet.columns.map(c=>c.name));
    for(const field of allowed)if(!local.has(field))allowed.delete(field);
  }
  for(const k of allowed){
    if(!k||k.startsWith('--')||k.length>500||/[,，、\p{Cc}]/u.test(k))allowed.delete(k);
  }
  return allowed;
}
export function addMaskField(value,name){
  const fields=value.split(/[，,、]/).map(v=>v.trim()).filter(Boolean);
  const next=[...new Set([...fields,name])].join(',');
  if(next.length>500||next.startsWith('--')||/[\p{Cc}]/u.test(next))
    throw Error('额外遮盖列过多或名称包含特殊字符，请缩短列名后重试。');
  return next;
}
export function maskSummary(result,{tip}){
  if(!result.maskBySheet?.length)return tip('处理 '+result.total+' 行，遮盖 '+result.masked+' 个单元格。涉及字段 '+(result.fields?.join('、')||'无')+'。分享前仍须检查自由文本和组合信息。','warn');
  const kept=result.maskBySheet.reduce((n,s)=>n+s.columns.reduce((v,c)=>v+keepCount(c),0),0);
  const info='共 '+result.maskBySheet.length+' 张表、'+result.total+' 行。遮盖 '+result.masked+' 格，保留 '+kept+' 个非空值。';
  return tip(info,result.masked?'plain':'warn')+
    (!result.masked?tip('没有遮盖任何内容。请确认表头和列名，补选需要整列遮盖的字段。','warn'):'')+
    '<section class="maskPanel" aria-label="逐列核对遮盖范围"></section>'+
    tip('按内容匹配的列可能仍含敏感信息。分享前请逐页检查保留值、表头和自由文本。原件及内部核验文件请单独保管。','warn');
}
export function scopedMaskEditor(form,{h,preview,fail}){
  const field=form.elements['sheet-fields'],list=form.querySelector('.maskScope');
  let pairs=[];
  const help='各页字段不同或列名含逗号时，请先预演，再点「仅遮盖此表」。';
  function draw(note=''){
    list.innerHTML='<small>'+h(note||help)+'</small>'+
      (pairs.length?'<div class="bar"><strong>按表额外遮盖 · '+pairs.length+' 列</strong>'+
        '<button type="button" class="link" data-reset-scope>全部移除</button></div>'+
        '<div class="scopeChips">'+pairs.map(([sheet,name],i)=>'<button type="button" class="ghost" data-drop-scope="'+i+
          '" aria-label="移除 '+h(sheet)+' 的 '+h(name)+'">'+h(sheet)+' › '+h(name)+' ×</button>').join('')+'</div>':'');
  }
  function update(next,again=true){
    const raw=next.length?JSON.stringify(next):'';
    if(next.length>1000||new TextEncoder().encode(raw).length>65536){fail(Error('所选字段过多，请按工作表分别处理。'));return;}
    pairs=next;field.value=raw;draw();
    field.dispatchEvent(new Event('input',{bubbles:true}));
    if(again)preview.click();
  }
  list.onclick=e=>{
    const button=e.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-reset-scope'))update([]);
    else update(pairs.filter((_,i)=>i!==Number(button.dataset.dropScope)));
  };
  if(field.value){
    try{
      const data=JSON.parse(field.value);
      if(!Array.isArray(data)||!data.length||!data.every(p=>Array.isArray(p)&&p.length===2&&p.every(x=>typeof x==='string')))throw Error();
      pairs=data;
    }catch{
      // Keep invalid settings attached so they cannot silently lose protection.
      draw('按表遮盖设置无法读取，请切换文件后重新选择。');
      return {reset:()=>update([],false)};
    }
  }
  draw();
  return {
    addScoped:(sheet,name)=>update([...pairs,[sheet,name]]),
    scoped:name=>pairs.some(p=>p[1]===name),
    reset:()=>{
      if(!pairs.length)return;
      update([],false);
      draw('来源、工作表或表头已变化。已清空按表选择，请重新预演并逐表核对。');
    }
  };
}
export function mountMask(root,result,{h,add,addScoped,scoped,state={}}){
  const sheets=result.maskBySheet;
  if(!root||!sheets?.length)return;
  const allowed=eligibleColumns(sheets),size=16;
  const set=Object.assign(state,{sheet:Math.min(state.sheet||0,sheets.length-1),text:state.text||'',only:!!state.only,page:state.page||0});
  root.innerHTML='<h3>逐列核对遮盖范围</h3>'+
    (sheets.length>1?'<label class="field"><span>查看工作表</span><select aria-label="查看脱敏工作表">'+sheets.map((s,i)=>
      '<option value="'+i+'">'+h(s.name)+'</option>').join('')+'</select></label>':'')+
    '<small class="maskOrigin"></small><div class="maskBar"><input type="search" placeholder="按列名查找" aria-label="筛选脱敏列">'+
    '<label class="check"><input type="checkbox">只看仍有保留值的列</label></div>'+
    '<div class="maskTable"></div><div class="maskPage"></div>'+
    (add?'<small>'+(sheets.length>1?'「全部表遮盖」应用到所有页。「仅遮盖此表」只作用于当前工作表。':'点「整列遮盖」可补入额外遮盖列。')+'每次点选后都会重新预演。</small>':'');
  const $=s=>root.querySelector(s),list=$('.maskTable'),pager=$('.maskPage'),search=$('input[type=search]'),check=$('input[type=checkbox]');
  search.value=set.text;check.checked=set.only;
  function draw(){
    const source=sheets[set.sheet],all=source.columns;
    const rows=visibleColumns(all,set.text,set.only),pages=Math.ceil(rows.length/size);
    set.page=Math.max(0,Math.min(set.page,pages-1));
    const visible=rows.slice(set.page*size,(set.page+1)*size);
    $('.maskOrigin').textContent=source.name+' · 表头在第 '+source.header+' 行 · 输出 '+source.rows+' 行'+
      (source.hiddenRows?' · 已略过 '+source.hiddenRows+' 个隐藏行':'')+' · 显示 '+rows.length+' / '+all.length+' 列';
    list.innerHTML=visible.length?
      '<table><thead><tr><th>列名</th><th>遮盖方式</th><th>遮盖</th><th>保留</th></tr></thead><tbody>'+
      visible.map((c,i)=>{
        const keep=keepCount(c),manual=keep>0&&c.mode==='value';
        const can=manual&&add&&allowed.has(c.name)&&!scoped?.(c.name);
        const local=manual&&addScoped&&(!can||sheets.length>1);
        const label=sheets.length>1?'全部表遮盖':'整列遮盖';
        return '<tr><td>'+h(c.name)+'</td><td>'+description[c.mode]+
          (can?'<button type="button" class="link" data-mask="'+i+'" aria-label="'+label+' '+h(c.name)+'">'+label+'</button>':'')+
          (local?'<button type="button" class="link" data-scope-mask="'+i+'" aria-label="仅遮盖此表 '+h(c.name)+'">仅遮盖此表</button>':'')+
          '</td><td>'+h(c.masked)+'</td><td'+(keep?' class="kept"':'')+'>'+h(keep)+'</td></tr>';
      }).join('')+'</tbody></table>':'<p>当前筛选下没有匹配的列。</p>';
    pager.innerHTML=pages>1?'<button type="button" class="link" data-prev '+(set.page?'':'disabled')+'>上一页</button>'+
      '<small>'+(set.page+1)+' / '+pages+'</small><button type="button" class="link" data-next '+(set.page===pages-1?'disabled':'')+'>下一页</button>':'';
    list.onclick=e=>{
      const pick=e.target.closest('button[data-scope-mask]');
      if(pick){e.stopPropagation();addScoped(source.name,visible[Number(pick.dataset.scopeMask)].name);return;}
      const b=e.target.closest('button[data-mask]');
      if(b){e.stopPropagation();add(visible[Number(b.dataset.mask)].name);}
    };
  }
  root.onkeydown=e=>{if(e.key==='Enter'&&e.target===search)e.preventDefault();};
  // Searching the review panel is independent of the submitted form.
  root.oninput=e=>e.stopPropagation();
  search.oninput=()=>{set.text=search.value;set.page=0;draw();};
  check.onchange=()=>{set.only=check.checked;set.page=0;draw();};
  if($('select')){
    $('select').value=String(set.sheet);
    $('select').onchange=e=>{set.sheet=Number(e.target.value);set.page=0;draw();};
  }
  pager.onclick=e=>{
    if(!e.target.matches('button'))return;
    e.stopPropagation();
    set.page+=e.target.hasAttribute('data-prev')?-1:1;
    draw();root.scrollIntoView({block:'nearest'});
  };
  draw();
}
