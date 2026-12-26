import {calendarNote} from './learning-panel.mjs';

export function replayUnits(info,{h,table,tip},caption=true){
  if(!info?.cells)return '';
  return '<section class="replayUnits reviewTable"><h3>核对原单位 · '+h(info.cells)+' 格</h3>'+
    (caption?tip(info.note,'warn'):'')+
    table([['文件和工作表','原表位置','识别到的单位'],...info.examples.map(x=>[
      x.source||'原表','第 '+x.line+' 行第 '+x.column+' 列',x.kind])])+
    '<small>最多列出 8 格。百分比请先确认采用小数还是百分数，时长应明确换算为小时或分钟。核对日期序号请回到原工作簿。</small></section>';
}

// Keep business values behind an explicit disclosure. The default view
// contains counts, physical locations and a suggested correction only.
export function verificationPanel(x,{h,tip,table,preview=false}){
  const count='回放 '+x.结果行数+' 行，人工成品 '+x.期望行数+' 行。按位置核对 '+x.核对单元格+
    ' 个单元格，差异 '+x.差异单元格+' 个，待复核 '+x.待复核+' 行。';
  const dates=calendarNote(x.日期识别,tip);
  if(x.通过)return '<section class="verification">'+tip('核对通过。'+count,'green')+dates+'</section>';
  const d=x.诊断;
  const body=[dates];
  if(d){
    body.push('<div class="note warn"><strong>核对未通过</strong><br>'+h(d.摘要)+'</div>');
    if(d.匹配列)body.push('<small>按「'+h(d.匹配列)+'」匹配'+
      (d.类型==='标识异常'?'时无法确认唯一性。':'仅用于解释差异。仍按原顺序判断是否通过。')+'</small>');
    body.push('<p class="advice">'+h(d.建议)+'</p>');
    if(d.首个不同列)body.push(tip('首处差异在第 '+d.首个不同列+' 列。请对照表头后再查看内容。'));
    if(d.单位核对)body.push(replayUnits(d.单位核对,{h,tip,table},false));
    if(d.待复核示例?.length&&!d.单位核对)body.push('<strong>原表待复核 · 最多 8 行</strong>'+
      table([['原表行','原因'],...d.待复核示例.map(a=>[a.原表行??'见明细',a.原因])]));
    if(d.差异列?.length)body.push('<strong>匹配后有差异的列 · 最多 8 列</strong>'+
      table([['列号','列名','差异格数'],...d.差异列.map(a=>[a.列号,a.列名,a.差异格])]));
    if(d.示例?.length)body.push('<strong>定位示例 · 最多 8 项</strong>'+
      table([['问题','回放行','成品原行','列号'],...d.示例.map(a=>[a.问题,a.回放行??'—',
        a.成品原行??(a.成品行?'整理后 '+a.成品行:'—'),a.列号?a.列号.join('、')+(a.差异格>a.列号.length?' 等':''):'—'])])+
      '<small>回放行从表头第 1 行起算。成品原行对应人工成品中的实际行号。</small>');
  }else body.push(tip('核对未通过，请检查工作表、列名与行顺序。','warn'));
  if(d)body.push('<small class="verifyFile">'+(preview?'可调整设置后重新预演，或保存结果，下载「核对定位.csv」查看问题位置。':'问题位置见「核对定位.csv」，清单不含业务原值。')+'</small>');
  body.push('<small class="verifyCounts">'+h(count)+'</small>');
  if(x.差异示例?.length&&!d?.单位核对&&x.差异示例.some(a=>'期望' in a||'实际' in a))body.push('<details class="sample verifyValues"><summary>按位置查看原值 · 最多 8 格，可能含敏感信息</summary>'+
    '<small>两表都以整理后的表头为第 1 行。少一行或顺序改变可能产生连续差异。</small>'+
    table([['整理后行','列','人工成品','规则回放'],...x.差异示例.map(a=>[a.结果行,a.列,a.期望??'（缺失）',a.实际??'（缺失）'])])+'</details>');
  return '<section class="verification reviewTable">'+body.join('')+'</section>';
}
