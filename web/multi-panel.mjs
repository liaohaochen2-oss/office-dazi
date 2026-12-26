// Multi-table plans are job products, separate from single-table rule libraries.
const excel=n=>/\.xls[xm]$/i.test(n);
const macroBook=n=>/\.xlsm$/i.test(n);
const macroFile=n=>/\.(?:bas|xlsm)$/i.test(n);
const tableFile=n=>/\.(?:csv|tsv|xlsx|xlsm)$/i.test(n);
const json=n=>/\.json$/i.test(n);
const validId=n=>/^\d{13}-[0-9a-f]{8}$/.test(n);
const ok=(v,msg)=>{if(!v)throw Error(msg);};
const eligible=j=>j.cmd==='infer'&&!j.archived&&j.state==='已完成'&&validId(j.id);
const prefix='plan:';
export const multiJob=cmd=>cmd==='infer'||cmd==='apply-multi';

// A saved job or an import draft can supply the source selections, never an
// answer to a question asked about a different set of files.
export function multiDraft(cmd,previous={},file='',artifact=true){
  const learn=cmd==='infer';
  const asTarget=learn&&macroBook(file);
  const files=Array.isArray(previous?.files)?previous.files:tableFile(file)&&!asTarget?[file]:[];
  const q={cmd,files:[...files],csv:!artifact||!!previous?.csv};
  if(learn){
    q.other=previous?.other||(asTarget?file:'');
    if(previous?.macro)q.macro=previous.macro;
    else if(/\.bas$/i.test(file))q.macro=file;
    if(excel(q.other)&&previous?.['target-sheet'])q['target-sheet']=previous['target-sheet'];
  }else if(previous?.planId)q.planId=previous.planId;
  else q.file=previous?.file||(json(file)?file:'');
  return q;
}

export function multiPayload(draft,state){
  const {cmd,files,other,file,planId}=draft;
  ok(multiJob(cmd),'请重新打开多表学习或复用流程。');
  const available=new Set(state.inputs.map(x=>x.name));
  const q={cmd,files:[...files]};
  if(cmd==='infer'){
    ok(other&&available.has(other)&&tableFile(other),'请选择同一批数据整理出的人工成品。');
    q.other=other;
    if(draft.macro){
      ok(available.has(draft.macro)&&macroFile(draft.macro),'请选择仍在收件箱的 .bas 或 .xlsm 文件作为参考宏。');
      q.macro=draft.macro;
    }
    const sheet=excel(other)&&draft['target-sheet'];
    if(sheet)q['target-sheet']=sheet;
    if(files.includes(other)){
      ok(excel(other),'人工成品不能同时作为原表。');
      ok(sheet,'同一工作簿中，请指定哪一页是人工成品，其他非空页才会作为原表。');
    }
  }else if(planId){
    ok(!file&&state.jobs.some(j=>j.id===planId&&eligible(j)),'找不到这份多表流程，请先恢复原任务，或重新选择流程。');
    q.planId=planId;
  }else{
    ok(file&&available.has(file)&&json(file),'请选择历史任务中的多表流程，或导入多表学习生成的流程.json。');
    q.file=file;
  }
  ok(files.length&&files.every(n=>available.has(n)&&tableFile(n)),'请勾选本次要用的原表文件。若原表已移出，请先放回收件箱。');
  ok(new Set(files).size===files.length,'同一份原表只需勾选一次。');
  ok(files.length<=6,'请选择 1–6 张原表。可选多份文件，也可以只选一个含多张原表的 Excel 工作簿。');
  if(cmd==='infer'&&!q.macro&&!macroBook(other))
    ok(files.filter(macroBook).length<=1,'多份原表都是 XLSM，请选择其中一份或另选文件作为参考宏。');
  ok(state.env.artifact||![...files,q.other].some(excel),'读取 Excel 需要表格引擎。请查看「环境检查」，或先将各工作表另存为 CSV。');
  if(draft.csv||!state.env.artifact)q.csv=true;
  return q;
}

export function multiDecision(request,result,index){
  if(index!==undefined){
    const opt=result?.选项?.[index];
    ok(request.cmd==='infer'&&result?.需确认&&result.通过===false&&opt&&typeof opt.编号==='string'&&opt.编号,
      '这项选择已失效，请重新试学。');
    ok(result.previewStamp,'本次试学已失效，请重新试学。');
    const {previewStamp,...base}=request;
    return {...base,choice:opt.编号,choiceStamp:result.previewStamp};
  }
  ok(result?.通过===true&&!result.需确认&&result.previewStamp&&
    (result.差异单元格==null||result.差异单元格===0),'请先确认处理方法并重新预演，核对通过后再保存。');
  return {...request,previewStamp:result.previewStamp};
}

function planOptions(state,q,{h,when}){
  const jobs=state.jobs.filter(eligible);
  const files=state.inputs.filter(x=>json(x.name));
  const item=(value,text)=>'<option value="'+h(value)+'"'+(value===(q.planId?prefix+q.planId:q.file)?' selected':'')+'>'+h(text)+'</option>';
  return '<label class="field"><span>选择一份多表流程</span><select name="file">'+
    item('',jobs.length||files.length?'请选择历史流程或已导入的 JSON':'请先学习一份流程，或导入流程.json')+
    (jobs.length?'<optgroup label="已保存的多表学习">'+jobs.map(j=>item(prefix+j.id,j.title+' · '+when(j.created)+' · '+j.id.slice(-4))).join('')+'</optgroup>':'')+
    (files.length?'<optgroup label="收件箱中的 JSON">'+files.map(x=>item(x.name,x.name)).join('')+'</optgroup>':'')+'</select></label>';
}

export function macroHint(target,macro,files=[]){
  if(macro)return '使用所选文件中的宏作为参考。只静态分析，不执行宏，也不把宏代码写入结果。';
  if(macroBook(target))return '已选 XLSM 成品，将自动参考其中的宏，无需再选。只静态分析，不执行宏。';
  const books=files.filter(macroBook);
  if(books.length>1)return '原表有多份 XLSM，请明确选择一份参考宏。只静态分析，不执行宏。';
  if(books.length===1)return '将自动参考原表「'+books[0]+'」中的宏，无需再选。只静态分析，不执行宏。';
  return '可导入 .bas 或 .xlsm，帮助识别整理步骤。只静态分析，不执行宏。';
}
export function multiForm(state,q,{h,btn,tip,when,choice},attention=false){
  const learn=q.cmd==='infer',files=state.inputs.map(x=>x.name).filter(tableFile);
  const macros=learn?state.inputs.map(x=>x.name).filter(macroFile):[];
  const plans=state.jobs.some(eligible)||state.inputs.some(x=>json(x.name));
  const missing=q.files.some(n=>!files.includes(n))||learn&&q.other&&!files.includes(q.other)||learn&&q.macro&&!macros.includes(q.macro)||
    !learn&&(q.planId&&!state.jobs.some(j=>eligible(j)&&j.id===q.planId)||q.file&&!state.inputs.some(x=>x.name===q.file));
  const lead=learn?'用同批成品学习多级关联或多指标透视，先试学再保存。':'按已学流程处理新原表，无需上传宏或人工成品。';
  return '<form id="form" class="multiForm" novalidate><fieldset class="multiControls">'+
    '<div class="bar multiLead"><p>'+lead+'</p>'+btn('upload',state.inputs.length?'补充导入':'导入文件',state.inputs.length?'link':'primary','','upload')+'</div>'+
    (attention||missing?tip('部分文件已移出、另存或未导入。请重新核对文件名、角色和工作表。','warn'):'')+
    '<div class="multiSetup"><section class="multiGoal"><h3><span>1</span>'+(learn?'选人工成品':'选已学流程')+'</h3>'+
      (learn?choice('other','成品文件',[['','请选择整理后的表格'],...files],q.other)+
        '<div class="multiSheet" aria-live="polite"></div><small>原表和成品在同一个工作簿时，选好成品页后再勾选该文件作为原表。</small>'+
        '<div class="multiMacro">'+choice('macro','参考宏（选填）',[['','自动识别 XLSM，优先使用成品'],...macros],q.macro||'')+
        '<small data-macro-hint role="status">'+h(macroHint(q.other,q.macro,q.files))+'</small></div>':
        planOptions(state,q,{h,when})+'<small>历史流程直接从原任务读取。外部文件请选择多表学习生成的「流程.json」。</small>'+
        (plans?'':btn('tool','先去多表学习','link','infer','arrow')))+
    '</section><section class="multiFiles"><div class="bar"><h3><span>2</span>勾选'+(learn?'原表':'新原表')+'</h3><small data-count role="status"></small></div>'+
    '<small>'+(learn?'多表关联选 2–6 张，透视或参考宏也可选 1 张。Excel 读取除成品页外的全部非空页。':
      '请保留原有列名。工作簿会读取全部非空页，请勿包含成品页。')+'</small>'+
    (files.length?'<div class="multiSearch">'+(files.length>5?'<input type="search" placeholder="查找原表文件" aria-label="查找原表文件">':'')+
      '<button type="button" data-select class="link">全选</button></div>'+
      '<div class="multiList">'+files.map(n=>'<label class="check"><input type="checkbox" name="files" value="'+h(n)+'"'+
      (q.files.includes(n)?' checked':'')+'><span>'+h(n)+'</span><small></small></label>').join('')+'</div><small data-empty hidden>没有匹配的原表，试试其他文件名。</small>':
      '<p class="multiEmpty">请导入 CSV、TSV、XLSX 或 XLSM 文件。</p>')+
    (learn?'<small class="singleLearn">只整理一张普通明细表？'+btn('learn','从单表样例学习','link')+'</small>':'')+
    '</section></div><div data-order></div>'+
    '<label class="check multiFormat"><input type="checkbox" name="csv"'+(q.csv?' checked':'')+(!state.env.artifact?' disabled':'')+
      '>输出 CSV'+(!state.env.artifact?'（未检测到表格引擎）':'（不勾选则生成 Excel）')+'</label>'+
    '</fieldset><section id="preview" tabindex="-1" aria-live="polite"></section>'+
    '<footer>'+btn('close','取消')+'<button type="button" data-act="preview" class="primary">'+(learn?'先试学':'先预演')+'</button>'+
      '<button type="submit" class="primary" hidden>'+(learn?'保存流程和结果':'保存处理结果')+'</button></footer></form>';
}

function macroSteps(lines,h){
  const stats=[];
  for(const line of lines){
    const match=/^宏第\s*(\d+)\s*行，(.+?)，(命中|执行)\s*(\d+)\s*次[。.]?$/u.exec(line);
    if(match&&(match[3]==='命中'||match[2].includes('循环'))){
      stats.push('<li><span>第 '+match[1]+' 行</span><span>'+h(match[2])+'</span><strong>'+match[3]+' '+match[4]+' 次</strong></li>');
    }
  }
  const list='<ol>'+lines.map(s=>'<li>'+h(s)+'</li>').join('')+'</ol>';
  if(!stats.length&&lines.length<=4)return list;
  const summary=stats.length?'<div class="multiFlow"><h4>循环与条件</h4><ul>'+stats.join('')+'</ul>'+
    '<small>次数按每条指令统计。同一行在循环中可能被处理多次。</small></div>':'';
  return summary+'<details class="multiMacroSteps"><summary>查看全部 '+lines.length+' 步</summary>'+list+'</details>';
}

function multiMethod(r,{h},learn){
  const pivot=r.透视,lines=Array.isArray(r.宏步骤)?r.宏步骤:[];
  const fields=(values=[])=>Array.isArray(values)?values.map(v=>'<span>'+h(v)+'</span>').join(''):'';
  const items=Array.isArray(pivot?.列项目)?pivot.列项目:[];
  const columns=Array.isArray(pivot?.列字段)?pivot.列字段:[pivot?.列字段];
  const methods=Array.isArray(pivot?.指标)?pivot.指标.map(m=>'<div class="multiMethod"><b>'+h(m?.名称)+'</b><span>'+h(m?.汇总)+'</span></div>').join(''):
    h(pivot?.汇总)+'　'+h(pivot?.指标);
  const matrix=pivot?'<section class="multiPivot"><h3>透视汇总</h3><dl>'+
    '<div><dt>按行分组</dt><dd>'+fields(pivot.行字段)+'</dd></div>'+
    '<div><dt>按列展开</dt><dd>'+fields(columns)+'</dd></div>'+
    '<div><dt>统计方式</dt><dd>'+methods+'</dd></div></dl>'+
    (items.length?'<details'+(items.length<=8?' open':'')+'><summary>列项目 · '+items.length+' 项</summary><div>'+
      fields(items.map(item=>Array.isArray(item)?item.join(' / '):item))+'</div></details>':'')+'</section>':'';
  const hints=lines.length?'<section class="multiVba"><h3>'+(learn?'宏中识别的步骤':'流程中的预处理')+'</h3><small>'+
    (learn?'仅静态分析，未运行宏。复用时按流程文件处理。':'按已保存的步骤处理，未读取或运行原宏。')+'</small>'+
    macroSteps(lines,h)+'</section>':'';
  return matrix+hints;
}

function multiEvidence(r,{h,table}){
  const listed=(key,heading,open=false)=>Array.isArray(r[key])&&r[key].length?
    '<details'+(open?' open':'')+'><summary>'+heading+' · '+r[key].length+' 项</summary><ul>'+
      r[key].map(s=>'<li>'+h(s)+'</li>').join('')+'</ul></details>':'';
  const sources=Array.isArray(r.来源)?r.来源:[],joins=Array.isArray(r.关联)?r.关联:[];
  const skipped=sources.some(t=>t.跳过行数>0)||joins.some(t=>t.未使用行数>0);
  const details=(sources.length||joins.length)?'<details'+(skipped?' open':'')+'><summary>核对原表与关联范围'+
    (skipped?' · 存在跳过或未使用的行':'')+'</summary>'+
    (sources.length?table([['原表','表头行','明细行数','另跳过行数','跳过行号示例'],...sources.map(t=>
      [t.表,t.表头行,t.明细行数,t.跳过行数,Array.isArray(t.跳过原行示例)&&t.跳过原行示例.length?t.跳过原行示例.join('、'):'—'])]):'')+
    (joins.length?table([['参照表','处理方式','匹配主表行数','未使用行数'],...joins.map(t=>
      [t.表,t.处理,t.匹配主表行数,t.未使用行数])]):'')+'</details>':'';
  return '<div class="multiEvidence">'+listed('注意','使用前请注意',true)+listed('查重','查重条件')+details+
    listed('用户确认','已确认的处理方法')+'</div>';
}

// The engine gives each numeric column a position and a meaning. Never
// split user labels on "|" or infer whether a column is an average.
function pivotModel(r){
  const p=r.透视,head=r.表头,labels=p?.行字段,axes=p?.列字段,layout=p?.列布局,methods=p?.指标;
  const names=list=>Array.isArray(list)&&list.length&&list.every(v=>typeof v==='string'&&v);
  if(!names(labels)||!names(axes)||!Array.isArray(head)||!Array.isArray(layout)||!layout.length||
    labels.length+layout.length!==head.length||!Array.isArray(methods)||!methods.length||
    !methods.every(m=>typeof m?.名称==='string'&&m.名称&&typeof m.汇总==='string'))return;
  const metrics=methods.map(m=>({label:m.名称,method:m.汇总,columns:[],total:null}));
  if(new Set(metrics.map(m=>m.label)).size!==metrics.length)return;
  for(const [i,c] of layout.entries()){
    const metric=metrics.find(m=>m.label===c?.指标);
    if(!metric||typeof c.总计!=='boolean')return;
    const index=i+labels.length;
    if(c.总计){
      if(metric.total!==null)return;
      metric.total=index;
    }else{
      if(!names(c.项目)||c.项目.length!==axes.length)return;
      metric.columns.push({items:c.项目,index});
    }
  }
  if(metrics.some(m=>!m.columns.length))return;
  if(!Array.isArray(r.示例)||!r.示例.length)return;
  const rows=r.示例.slice(0,5);
  const valid=row=>Array.isArray(row)&&row.length===head.length;
  if(!rows.every(valid))return;
  const total=valid(r.末行总计)&&Number.isInteger(r.结果行数)&&r.结果行数>rows.length?r.末行总计:null;
  return {metrics,labels,axes,rows,total,gap:total?r.结果行数-rows.length-1:0};
}

function pivotTable(model,active,h){
  const {metrics,labels,axes,rows,total,gap}=model;
  const metric=metrics[active],{columns,total:last}=metric;
  const key=values=>values.map(v=>v===''?'':'<span>'+h(v)+'</span>').join('');
  const head=axes.map((axis,d)=>{
    const lastLevel=d===axes.length-1;
    let cells='';
    for(let i=0;i<columns.length;){
      // Merge adjacent siblings only. A repeated member name under another
      // parent must still identify a different column.
      const group=columns[i].items;
      let j=i+1;
      if(!lastLevel)while(j<columns.length&&group.slice(0,d+1).every((v,k)=>columns[j].items[k]===v))j++;
      // On a narrow screen a merged header can have its text entirely
      // behind the pinned edges. Repeat the path above each visible leaf.
      const context=lastLevel&&d?'<small class="multiPath" aria-hidden="true">'+h(group.slice(0,d).join(' / '))+'</small>':'';
      cells+='<th scope="'+(lastLevel?'col':'colgroup')+'" colspan="'+(j-i)+'" title="'+h(axis+' · '+group[d])+'">'+context+h(group[d])+'</th>';
      i=j;
    }
    const corners='<th class="multiFixed" scope="col" rowspan="'+axes.length+'">'+key(labels)+'</th>';
    const sum='<th class="multiSum" scope="col" rowspan="'+axes.length+'">合计</th>';
    return '<tr>'+(!d?corners:'')+cells+(!d&&last!==null?sum:'')+'</tr>';
  }).join('');
  const row=data=>'<tr><th class="multiFixed" scope="row">'+key(data.slice(0,labels.length))+'</th>'+
    columns.map(c=>'<td>'+h(data[c.index])+'</td>').join('')+
    (last===null?'':'<td class="multiSum">'+h(data[last])+'</td>')+'</tr>';
  const status=metric.label+' · '+metric.method+' · '+columns.length+' 组';
  return '<div class="multiSlice"><strong role="status">'+h(status)+'</strong><small>宽表可左右滑动</small></div>'+
    '<div class="scroll multiTotals multiGrid" role="region" aria-label="'+h(status)+'" tabindex="0"><table>'+
    '<thead>'+head+'</thead><tbody>'+rows.map(row).join('')+
    (gap?'<tr class="multiGap"><td colspan="'+(columns.length+1+Number(last!==null))+'"><span>中间省略 '+gap+' 行</span></td></tr>':'')+
    '</tbody>'+(total?'<tfoot>'+row(total)+'</tfoot>':'')+'</table></div>';
}

function pivotSample(model,h){
  const {metrics,rows,total}=model;
  const tabs=metrics.length>1?'<div class="multiMeasures" role="group" aria-label="切换预览指标">'+
    metrics.map((m,i)=>'<button type="button" data-measure="'+i+'" aria-pressed="'+(i===0)+'">'+h(m.label)+'</button>').join('')+
    '</div><small>切换只影响预览，保存时保留全部指标。</small>':'';
  return '<section class="multiSample"><h3>结果预览 <small>前 '+rows.length+' 行'+(total?'和末行总计':'')+'</small></h3>'+
    tabs+'<div data-pivot-view>'+pivotTable(model,0,h)+'</div></section>';
}

export function mountMultiView(root,r,{h}){
  const section=root.querySelector('.multiSample');
  if(!section)return;
  const model=pivotModel(r);
  if(!model||model.metrics.length<2)return;
  const buttons=section.querySelectorAll('[data-measure]'),view=section.querySelector('[data-pivot-view]');
  buttons.forEach((button,i)=>{
    button.onclick=()=>{
      if(button.getAttribute('aria-pressed')==='true'||!model.metrics[i])return;
      buttons.forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
      view.innerHTML=pivotTable(model,i,h);
    };
  });
}

function multiSample(r,{h,table}){
  const head=r.表头;
  if(!Array.isArray(head)||!head.length)return '';
  const model=pivotModel(r);
  if(model)return pivotSample(model,h);
  const rows=Array.isArray(r.示例)?r.示例.filter(Array.isArray).slice(0,5):[];
  const total=r.末行总计,n=r.结果行数;
  const label=rows.length?'前 '+rows.length+' 行':'只有表头';
  // Use the verified result's total. The first five groups are not enough
  // to compute it, especially for averages or a newly added channel.
  if(!Array.isArray(total)||total.length!==head.length||!Number.isInteger(n)||n<=rows.length)
    return '<h3>结果预览 <small>'+label+'</small></h3>'+table([head,...rows]);
  const remaining=n-rows.length-1;
  const row=values=>'<tr>'+values.map(v=>'<td>'+h(v)+'</td>').join('')+'</tr>';
  return '<h3>结果预览 <small>'+(rows.length?label+'和末行总计':'末行总计')+'</small></h3>'+
    '<div class="scroll multiTotals"><table><thead><tr>'+head.map(v=>'<th scope="col">'+h(v)+'</th>').join('')+'</tr></thead>'+
    '<tbody>'+rows.map(row).join('')+(remaining?'<tr class="multiGap"><td colspan="'+head.length+'">中间省略 '+remaining+' 行</td></tr>':'')+
    '</tbody><tfoot>'+row(total)+'</tfoot></table></div>';
}

export function multiSummary(r,cmd,{h,tip,table},preview=false){
  if(!r)return '';
  const learn=cmd==='infer',asking=r.需确认&&r.通过===false,passed=r.通过===true&&!r.需确认;
  const all=Array.isArray(r.步骤)?r.步骤:[],pre=Array.isArray(r.宏步骤)?r.宏步骤:[];
  const steps=passed&&pre.length&&pre.every((s,i)=>all[i]===s)?all.slice(pre.length):all;
  const lines=steps.map(s=>'<li>'+h(s)+'</li>');
  const sequence=steps.length?'<section class="multiSteps"><h3>'+(asking?'已确认的方法':learn?'学到的处理步骤':'本次处理步骤')+'</h3><ol>'+
    lines.slice(0,6).join('')+'</ol>'+(lines.length>6?'<details><summary>展开其余 '+(lines.length-6)+' 步</summary><ol start="7">'+
    lines.slice(6).join('')+'</ol></details>':'')+'</section>':'';
  if(asking){
    const options=Array.isArray(r.选项)?r.选项:[];
    return '<section class="multiQuestion"><strong>需要你确认'+(preview?' · 选择后自动重新试学':'')+'</strong><h3>'+h(r.问题)+'</h3>'+
      (preview?options.map((o,i)=>'<button type="button" class="ghost" data-choice="'+i+'"><span>'+h(o.说明)+'</span><b aria-hidden="true">›</b></button>').join(''):'')+
      '<small>这些做法都能得到同样的成品。没有确认前，不会保存流程和结果。</small></section>'+multiMethod(r,{h},learn)+(preview?'':sequence);
  }
  if(!passed||r.差异单元格>0)return tip(r.问题||'处理结果与成品仍有差异，请检查原表范围和成品。','warn')+sequence;
  const title=learn?'本批成品核对通过':preview?'新表预演完成':'新表处理完成';
  const metrics=[['原表',r.来源表数+' 张'],['主表计入',r.计入行数+' 行'],['主表排除',r.排除行数+' 行'],['结果',r.结果行数+' 行']];
  return '<div class="multiSummary"><div class="multiPass"><strong>'+title+'</strong><span>'+(preview?'尚未保存':'已保存到本机')+'</span></div>'+
    '<div class="multiMetrics">'+metrics.map(([label,val])=>'<div><small>'+label+'</small><strong>'+h(val)+'</strong></div>').join('')+'</div>'+
    (learn&&r.核对单元格!=null?'<p class="multiCheck">逐格核对 '+h(r.核对单元格)+' 格，差异 '+h(r.差异单元格)+' 格。</p>':'')+
    multiMethod(r,{h},learn)+sequence+multiSample(r,{h,table})+
    multiEvidence(r,{h,table})+tip((learn?'核对只覆盖本次样例。':'请抽查新表的匹配关系与排除行。')+
      (learn&&preview?'保存后可直接复用「流程.json」。流程含字段和业务条件，分享前请检查。':''))+'</div>';
}

export function mountMulti(form,q,state,{h,btn,tip,table,choice,act,start,fail,matches,tab}){
  const $=s=>form.querySelector(s),learn=q.cmd==='infer';
  const controls=$('.multiControls'),goal=$(learn?'select[name=other]':'select[name=file]');
  const macro=$('select[name=macro]');
  const syncMacro=()=>{if(macro)$('[data-macro-hint]').textContent=macroHint(goal.value,macro.value,selected);};
  const sheet=$('.multiSheet'),count=$('[data-count]'),order=$('[data-order]');
  const boxes=[...form.querySelectorAll('[name=files]')],search=$('[type=search]'),toggle=$('[data-select]');
  const tray=$('#preview'),trial=$('[data-act=preview]'),save=$('[type=submit]');
  const error=form.closest('dialog').querySelector('#error');
  let revision=0,sheetTicket=0,sheetBusy=false,waiting=false,ready=null,question=null,answers=[];
  let selected=q.files.filter(n=>boxes.some(b=>b.value===n));
  const values=()=>{
    const draft={cmd:q.cmd,files:[...selected],csv:$('[name=csv]').checked};
    if(learn){
      draft.other=goal.value;
      if(macro?.value)draft.macro=macro.value;
      if(sheet.querySelector('[name=target-sheet]')?.value)draft['target-sheet']=sheet.querySelector('[name=target-sheet]').value;
    }else if(goal.value.startsWith(prefix))draft.planId=goal.value.slice(prefix.length);
    else draft.file=goal.value;
    return draft;
  };
  form.importContext=()=>waiting?null:{tool:q.cmd,tab,params:values()};
  function actions(){
    controls.disabled=waiting;
    trial.disabled=sheetBusy||waiting;
    save.hidden=!ready;
    save.disabled=waiting||!ready;
    trial.className=ready||question?'ghost':'primary';
    trial.textContent=question?'重新试学':learn?(ready?'重新试学':'先试学'):ready?'重新预演':'先预演';
  }
  function reset(){
    revision++;ready=question=null;answers=[];error.hidden=true;
    tray.replaceChildren();actions();
  }
  function showOrder(){
    const open=order.querySelector('details')?.open;
    order.innerHTML=selected.length<2?'':'<details'+(open?' open':'')+'><summary>核对文件顺序 · '+selected.length+' 份</summary><ol>'+
      selected.map((name,i)=>'<li><div><span>'+h(name)+'</span>'+
        '<button type="button" class="link" data-move="'+i+'" aria-label="上移第 '+(i+1)+' 份文件"'+(!i?' disabled':'')+'>上移</button></div></li>').join('')+'</ol></details>';
  }
  function syncList(){
    selected=selected.filter(n=>!(learn&&goal.value===n&&!excel(n)));
    syncMacro();
    for(const b of boxes){
      const same=learn&&goal.value===b.value;
      b.disabled=same&&!excel(b.value);
      if(b.disabled)b.checked=false;
      const label=b.closest('label');
      label.hidden=!!search&&!matches(search.value,[b.value]);
      const n=selected.indexOf(b.value);
      label.querySelector('small').textContent=same?(b.disabled?'成品':'仅其他页'):n<0?'':'第 '+(n+1)+' 份';
    }
    count.textContent='已选 '+selected.length+' 份文件';
    if(!toggle)return;
    const shown=boxes.filter(b=>!b.disabled&&!b.closest('label').hidden);
    $('[data-empty]').hidden=boxes.some(b=>!b.closest('label').hidden);
    const all=shown.length>0&&shown.every(b=>b.checked);
    toggle.textContent=(all?'取消全选':'全选')+(search?.value?'匹配项':'');
    toggle.disabled=!shown.length;
    return shown;
  }
  async function chooseSheet(previous=''){
    if(!sheet)return;
    const name=goal.value,ticket=++sheetTicket;
    sheetBusy=excel(name)&&!!state.env.artifact;actions();
    sheet.replaceChildren();
    if(!sheetBusy)return;
    sheet.innerHTML='<small>正在读取成品工作表…</small>';
    try{
      const tabs=await act('columns',{name,tool:'infer'});
      if(ticket!==sheetTicket||!form.isConnected)return;
      const list=tabs.map(t=>t.name).filter(Boolean);
      ok(list.length,'未发现非空工作表。');
      const stale=previous&&!list.includes(previous);
      sheet.innerHTML=choice('target-sheet','成品工作表',[['','请选择成品所在页'],...list],stale?'':previous||(list.length===1?list[0]:''))+
        (stale?tip('原先选择的成品页已不存在，请重新选择。','warn'):'');
    }catch(e){
      if(ticket!==sheetTicket||!form.isConnected)return;
      sheet.innerHTML=tip(e.message,'warn')+'<label class="field"><span>手填成品工作表</span>'+
        '<input name="target-sheet" placeholder="仅一页可留空" value="'+h(previous)+'"></label>';
    }finally{if(ticket===sheetTicket){sheetBusy=false;actions();}}
  }
  goal.onchange=()=>{reset();syncList();showOrder();chooseSheet();};
  if(macro)macro.onchange=()=>{reset();syncMacro();};
  if(sheet)sheet.oninput=sheet.onchange=reset;
  $('[name=csv]').onchange=reset;
  const select=b=>{
    if(b.checked&&!selected.includes(b.value))selected.push(b.value);
    if(!b.checked)selected=selected.filter(n=>n!==b.value);
  };
  for(const b of boxes)b.onchange=()=>{
    if(b.checked&&selected.length>=6){
      b.checked=false;
      return fail(Error('最多选择 6 份原表文件，请先取消不需要的文件。'));
    }
    reset();select(b);syncList();showOrder();
  };
  if(search){
    search.oninput=syncList;
    search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  }
  if(toggle)toggle.onclick=()=>{
    const shown=syncList(),pick=shown.some(b=>!b.checked);
    if(pick&&selected.length+shown.filter(b=>!b.checked).length>6)return fail(Error('最多选择 6 份原表文件，请逐份勾选或缩小搜索范围。'));
    reset();
    for(const b of shown){b.checked=pick;select(b);}
    syncList();showOrder();
  };
  order.onclick=e=>{
    const b=e.target.closest('[data-move]');
    if(!b)return;
    const i=Number(b.dataset.move);
    reset();
    [selected[i-1],selected[i]]=[selected[i],selected[i-1]];
    syncList();showOrder();
    order.querySelector('[data-move="'+Math.max(1,i-1)+'"]')?.focus();
  };
  function scope(){
    ok(!sheet?.querySelector('select')||sheet.querySelector('select').value,'请选择成品工作表。');
    return multiPayload(values(),state);
  }
  function display(result){
    const trail=answers.length?'<div class="multiTrail"><div><small>已确认的方法</small><ol>'+
      answers.map(v=>'<li>'+h(v)+'</li>').join('')+'</ol></div><button type="button" class="link" data-restart>重新选择</button></div>':'';
    tray.innerHTML=trail+multiSummary(result,q.cmd,{h,tip,table},true);
    mountMultiView(tray,result,{h});
    tray.focus({preventScroll:true});tray.scrollIntoView({block:'start'});
  }
  async function preview(index){
    if(waiting||sheetBusy)return;
    const ticket=++revision;
    ready=null;error.hidden=true;
    try{
      const base=scope();
      let request=base;
      if(index!==undefined){
        ok(question&&JSON.stringify(base)===question.key,'原表或设置已变化，请重新试学。');
        request=multiDecision(question.request,question.result,index);
        answers.push(question.result.选项[index].说明);
      }else answers=[];
      question=null;waiting=true;actions();
      tray.innerHTML=tip(learn?'正在对照人工成品试学，不会保存文件。':'正在按流程处理新原表，不会保存文件。');
      const result=await act('preview',{params:request});
      if(!form.isConnected||ticket!==revision)return;
      const key=JSON.stringify(base);
      if(result.需确认&&result.通过===false&&learn){
        ok(result.previewStamp&&result.选项?.length,'缺少可确认的方法，请检查原表和成品后重新试学。');
        question={request,result,key};
      }else if(result.通过===true){
        ready={key,params:multiDecision(request,result)};
      }
      display(result);
    }catch(e){
      if(ticket===revision&&form.isConnected){reset();fail(e);}
    }finally{waiting=false;if(form.isConnected)actions();}
  }
  trial.onclick=e=>{e.stopPropagation();preview();};
  tray.onclick=e=>{
    const answer=e.target.closest('[data-choice]');
    if(answer&&question)preview(Number(answer.dataset.choice));
    if(e.target.closest('[data-restart]'))preview();
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(waiting||sheetBusy)return;
    if(!ready){if(question)tray.querySelector('[data-choice]')?.focus();else preview();return;}
    try{
      ok(ready.key===JSON.stringify(scope()),'文件或设置已变化，请重新预演。');
      waiting=true;actions();
      await start(ready.params);
    }catch(e){
      if(form.isConnected){reset();fail(e);}
    }finally{waiting=false;if(form.isConnected)actions();}
  };
  syncList();showOrder();actions();chooseSheet(q['target-sheet']);
}
