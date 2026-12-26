import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {loadArtifact} from './platform.mjs';

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const format=(v,rate=false)=>v===null?'—':v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:rate?4:2})+(rate?'%':'');
function scope({summary:s}){
  if(s.unitReview)return '暂估，仅汇总各期完整分组。'+s.unitNote+'核实前暂不展示整体变化和目标完成率。';
  return s.provisional?'各期分组有差异或存在无效记录。仅汇总各期完整组，合计和变化率为暂估，请核实后再引用。':'按各期完整分组汇总。对比基数为零或负数时不计算变化率。';
}
// Keep the analysis JSON intact. An omitted group is not a zero, and totals
// for two different sets of units cannot establish an overall growth rate.
const visible=s=>s.unitReview?{...s,delta:null,mom:null,yoy:null,attainment:null}:s;

// Different periods may be different tabs of the same workbook.
export function sourceLabel(r,key){
  const name=path.basename(r.sources[key]);
  const chosen=key==='previous'?r.previousSheet:key==='year'?r.yearSheet:null;
  const sheet=/\.xlsx$/i.test(name)?chosen??r.sheet:null;
  return '《'+name+'》'+(sheet?'「'+sheet+'」':'');
}

function bars(groups){
  const top=groups.filter(g=>g.current!==null).slice(0,8);
  const values=top.map(g=>g.current),min=Math.min(0,...values),max=Math.max(0,...values);
  const span=max-min||1,zero=-min/span*100;
  return top.map(g=>{
    const left=(Math.min(0,g.current)-min)/span*100;
    const bar='left:'+left+'%;width:'+(Math.abs(g.current)/span*100)+'%;background:'+(g.current<0?'#ae4928':'#157369');
    return '<div class="row"><span>'+esc(g.name)+'</span><div class="track"><i style="'+bar+'"></i><b style="left:'+zero+'%"></b></div><strong>'+format(g.current)+'</strong></div>';
  }).join('');
}

function curve(points){
  if(points.length===1) return '<p>'+points[0].date+'　'+format(points[0].value)+'</p>';
  let lo=0,hi=0;
  for(const p of points){lo=Math.min(p.value,lo); hi=Math.max(p.value,hi);}
  const y=v=>175-150*(v-lo)/(hi-lo||1);
  const x=i=>20+i*428/(points.length-1);
  const coords=points.map((p,i)=>x(i)+','+y(p.value)).join(' ');
  const marks=points.map((p,i)=>'<circle cx="'+x(i)+'" cy="'+y(p.value)+'" r="3"><title>'+p.date+'　'+format(p.value)+'</title></circle>').join('');
  return '<svg viewBox="0 0 470 210" role="img" aria-label="按有记录的日期排列的本期走势"><path d="M20 '+y(0)+' H448" stroke="#b0c6ce"/><polyline points="'+coords+'" fill="none" stroke="#236498" stroke-width="2.8"/><g fill="#236498">'+marks+'</g><g font-size="12" fill="#395872"><text x="20" y="200">'+points[0].date+'</text><text text-anchor="end" x="448" y="200">'+points.at(-1).date+'</text></g></svg>'+
    '<small>按有记录的日期等距显示，单日范围 '+format(points.reduce((a,p)=>Math.min(a,p.value),Infinity))+' 至 '+format(points.reduce((a,p)=>Math.max(a,p.value),-Infinity))+'</small>';
}

export function dashboard(r){
  const s=visible(r.summary),totals=s.unitReview?'暂估':'合计';
  const stats=[['本期'+totals,format(s.current)],['上期'+totals,format(s.previous)],['环比',format(s.mom,true)]];
  if(s.year!==null) stats.push([s.unitReview?'去年同期暂估':'去年同期',format(s.year)],['同比',format(s.yoy,true)]);
  if(r.goal!==null) stats.push(['目标 '+format(r.goal),format(s.attainment,true)]);
  const panel=stats.map(([label,v])=>'<div><small>'+label+'</small><strong>'+v+'</strong></div>').join('');
  const warning=r.summary.provisional?' class="warn"':'';
  const rows=r.groups.map(g=>'<tr><td>'+esc(g.name)+'</td><td>'+(g.rank??'—')+'</td><td>'+format(g.current)+'</td><td>'+format(g.previous)+'</td><td>'+format(g.delta)+'</td><td>'+format(g.mom,true)+'</td>'+
    (s.year!==null?'<td>'+format(g.year)+'</td><td>'+format(g.yoy,true)+'</td>':'')+
    '<td'+(g.status!=='正常'?' class="warn"':'')+'>'+g.status+'</td></tr>').join('');
  const issueRows=r.issues.map(i=>'<tr><td>'+esc(i.period)+'</td><td>'+(i.row??'—')+'</td><td>'+esc(i.group)+'</td><td>'+esc(i.reason)+'</td></tr>').join('');
  const periods=r.trend.length?r.trend[0].date+' 至 '+r.trend.at(-1).date:'本期与上期对比';
  const source=['current','previous','year'].map((k,i)=>r.sources[k]?'<p>'+['本期','上期','去年同期'][i]+'　'+esc(sourceLabel(r,k))+'　计入 '+r.coverage[k].validRows+' 行，待复核 '+r.coverage[k].invalidRows+' 行，来源已排除 '+(r.coverage[k].excludedRows??0)+' 行</p>':'').join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>${esc(r.value)}经营看板</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f1f6f5;color:#15354a;font:15px/1.65 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}main{max-width:1200px;margin:auto;padding:36px 22px}header{border-top:4px solid #157369;padding:18px 0}h1{font-size:32px;margin:2px 0;letter-spacing:-.03em}h2{margin:0 0 14px;font-size:18px}small,p{font-size:14px;color:#456376;margin:6px 0}article,section{background:white;padding:24px;border:1px solid #d9e5e5;border-radius:14px;margin-bottom:16px;min-width:0}section{overflow:auto}.charts,.stats{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr))}.stats{grid-template-columns:repeat(auto-fit,minmax(145px,1fr))}.stats strong{display:block;font-size:24px;overflow-wrap:anywhere}.stats div:first-child strong{color:#157369}p.warn{padding:12px;margin:16px 0;border-left:4px solid #d8892f}.warn{color:#8f3d0c;background:#fff3df}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{padding:11px 14px;border-bottom:1px solid #e1ebed;text-align:right}th{background:#ebf5f4}td:first-child,th:first-child,td:last-child,th:last-child{text-align:left}tbody tr:hover{background:#f0f8fa}.row{display:grid;grid-template-columns:22% 1fr auto;gap:12px;align-items:center;padding:6px 0}.row span{overflow-wrap:anywhere}.track{position:relative;background:#eff4f4;height:12px;border-radius:3px}.track i{position:absolute;height:100%;border-radius:3px}.track b{position:absolute;top:-2px;height:16px;width:1px;background:#7f9699}summary{cursor:pointer;font-size:17px;font-weight:600;padding:0 0 8px}svg{width:100%}circle:hover{fill:#c2671a;r:6}footer{overflow-wrap:anywhere}details+details{margin-top:12px}@media print{body{background:white;font-size:11px}main{padding:0}section{overflow:visible}td,th{padding:5px}tr,article{break-inside:avoid}}
</style>
<main><header><small>经营分析　${periods}</small><h1>${esc(r.value)}经营看板</h1>按${esc(r.group)}汇总，环比变动达到 ${r.threshold}% 时提醒（按未舍入数值判断）</header>
<section class="stats">${panel}</section><p${warning}>${esc(scope(r))}</p>
<div class="charts"><article><h2>本期${s.unitReview?'已计入':''}${esc(r.group)}排名（最多 8 组）</h2>${bars(r.groups)}</article>
${r.trend.length?'<article><h2>本期每日'+esc(r.value)+(s.unitReview?'（暂估）':'')+'</h2>'+curve(r.trend)+'</article>':''}</div>
<section><h2>分组对比</h2><table><thead><tr><th>${esc(r.group)}</th><th>排名</th><th>本期</th><th>上期</th><th>变化量</th><th>环比</th>${s.year!==null?'<th>去年同期</th><th>同比</th>':''}<th>核查提示</th></tr></thead><tbody>${rows}</tbody></table>
<p>横线表示${s.unitReview?'暂缓核算、':''}缺少数据或对比基数非正。并列名次按相同值计算。</p></section>
<section><details${r.issues.length?' open':''}><summary>需核对的项目（${r.issues.length}）</summary>${issueRows?'<table><thead><tr><th>期间</th><th>原行号</th><th>分组</th><th>原因</th></tr></thead><tbody>'+issueRows+'</tbody></table>':'没有触发复核规则。'}</details>
${r.trend.length?'<details><summary>每日数据</summary><table>'+r.trend.map(p=>'<tr><td>'+p.date+'</td><td>'+format(p.value)+'</td></tr>').join('')+'</table></details>':''}</section>
<footer><h2>数据来源</h2>${source}<p>核对明细按原表行号保留。数值沿用源表单位。</p></footer></main></html>`;
}

const money='#,##0.00;[Red](#,##0.00);0.00';
const pct='0.00##%;[Red](0.00##%);0.00%';
const family='Helvetica Neue';
const literal=v=>typeof v==='string'&&v.startsWith('=')?"'"+v:v;
function body(range){
  range.format.font={name:family,size:10,color:'#15354A'};
  range.format.rowHeight=22;
  range.format.verticalAlignment='center';
}
function head(range){
  range.format.fill='#D9EFEB';
  range.format.horizontalAlignment='center';
  range.format.font.bold=true;
  range.format.rowHeight=26;
}
function numbers(range,format){
  range.format.horizontalAlignment='right';
  range.setNumberFormat(format);
}
function grid(sheet,rows,widths,id){
  assert(rows.length<=1048576,'超过 Excel 单表容量，请按期间拆分');
  const area=sheet.getRangeByIndexes(0,0,rows.length,widths.length);
  area.values=rows.map(row=>row.map(literal));
  if(id&&rows.length>1){
    const table=sheet.tables.add('A1:'+String.fromCharCode(64+widths.length)+rows.length,true,id);
    table.showFilterButton=true;
    table.style='TableStyleLight1';
  }
  body(area);
  widths.forEach((width,i)=>sheet.getCell(0,i).format.columnWidth=width);
  head(sheet.getRangeByIndexes(0,0,1,widths.length));
  if(rows.length>18) sheet.freezePanes.freezeRows(1);
}

// Assign each period/group pair a numeric ID. Sorting the source table must
// not move amounts between groups, and “01”, “1” and wildcards must stay distinct.
function sourceBlocks(audit){
  const records=audit.slice(1);
  const key=(period,name)=>JSON.stringify([period,name]);
  const refs=new Map();
  const numbers=records.map(([period,,name,,,status],i)=>{
    if(status!=='已计入') return ['=0'];
    const k=key(period,name);
    if(!refs.has(k)) refs.set(k,{id:refs.size+1,first:i+2,count:0});
    const id=refs.get(k);
    id.count++;
    return ['=IF(COUNT(E'+(i+2)+')=1,'+id.id+',0)'];
  });
  const ids="'数据来源'!$H$2:$H$"+audit.length;
  const values="'数据来源'!$E$2:$E$"+audit.length;
  const formula=(period,name)=>{
    const data=refs.get(key(period,name));
    if(!data) return '="n.a."';
    return '=IF(COUNTIF('+ids+','+data.id+')='+data.count+',ROUND(SUMIF('+ids+','+data.id+','+values+'),2),"n.a.")';
  };
  return {formula,refs,numbers,rows:audit.map((row,i)=>[...row,i?null:'期间分组编号'])};
}

const growth=(a,b)=>'=IF(OR(COUNT('+a+','+b+')<2,'+b+'<=0),"n.a.",('+a+'-'+b+')/'+b+')';
const difference=(a,b)=>'=IF(COUNT('+a+','+b+')=2,ROUND('+a+'-'+b+',2),"n.a.")';
function compareSheet(sheet,r,blocks){
  const end=r.groups.length+1;
  grid(sheet,[['分组','本期','上期','变化量','环比','去年同期','同比','排名','核查提示'],
    ...r.groups.map(g=>[g.name,null,null,null,null,null,null,null,null])],[24,17,17,17,14,17,14,11,24]);
  const formulas=r.groups.map(({name,status},i)=>{
    const row=i+2,b='B'+row,c='C'+row,e='E'+row,f='F'+row;
    const rank='=IF(COUNT('+b+')=1,COUNTIF($B$2:$B$'+end+',">"&'+b+')+1,"n.a.")';
    const check=status.startsWith('环比')||status==='正常'||status==='上期基数非正'?
      '=IF(COUNT('+b+','+c+')<2,"待复核",IF('+c+'<=0,"上期基数非正",IF(ABS('+e+')>=\'经营看板\'!$I$9,IF('+e+'<0,"环比降幅较大","环比增幅较大"),"正常")))':'="'+status+'"';
    return [blocks.formula('本期',name),blocks.formula('上期',name),difference(b,c),growth(b,c),
      blocks.formula('去年同期',name),growth(b,f),rank,check];
  });
  sheet.getRange('B2:I'+end).formulas=formulas;
  for(const key of ['B','C','D','F']) numbers(sheet.getRange(key+'2:'+key+end),money);
  for(const key of ['E','G']) numbers(sheet.getRange(key+'2:'+key+end),pct);
  numbers(sheet.getRange('H2:H'+end),'0');
  sheet.getRange('I2:I'+end).conditionalFormats.addCustom('=I2<>"正常"',{fill:'#FFF1DB',font:{color:'#873C0F',bold:true}});
}

function plot(sheet,source,last,title,slot,line=false){
  const chart=sheet.charts.add(line?'line':'bar',{});
  chart.setPosition(...slot);
  const data=chart.series.add(title);
  data.categoryFormula="'"+source+"'!$A$2:$A$"+last;
  data.formula="'"+source+"'!$B$2:$B$"+last;
  if(line) data.line={fill:'#236498',style:'solid',width:2};
  else data.fill='#157369';
  chart.title=title; chart.hasLegend=false;
  chart.titleTextStyle.typeface=family;
  chart.titleTextStyle.fontSize=12;
  const textStyle={typeface:family,fontSize:10};
  chart.xAxis={axisType:'textAxis',textStyle,tickLabelInterval:Math.max(1,Math.ceil((last-1)/(line?4:8)))};
  chart.yAxis={numberFormatCode:'#,##0.00',numberFormatSourceLinked:false,textStyle};
  chart.xAxis.majorGridlines=null;
  chart.yAxis.majorGridlines=null;
}
function topSheet(sheet,r){
  const s=r.summary,units=s.unitReview>0;
  sheet.showGridLines=false;
  body(sheet.getRange('A1:I24'));
  [2,19,19,18,16,19,16,19,18].forEach((width,i)=>sheet.getCell(0,i).format.columnWidth=width);
  sheet.getRange('B2').values=[[literal(r.value+'按'+r.group+'对比')]];
  sheet.getRange('B2').format.font={name:family,color:'#155364',bold:true,size:14};
  sheet.getRange('B2').format.rowHeight=32;
  sheet.getRange('B2:I2').format.borders={bottom:{style:'thin',color:'#80B6BC'}};
  sheet.getRange('B3').values=[[sheet.name+(units?' · '+s.unitReview+' 行单位待核对':'')]];
  sheet.getRange('B5:I5').values=[[units?'本期暂估':'本期合计',units?'上期暂估':'上期合计',
    '变化量','环比',units?'去年同期暂估':'去年同期','同比','本期目标','完成率']];
  sheet.getRange('B8:I8').values=[['本期计入行数','本期待复核行数','本期未报组数','上期未报组数','需核对项目数','上期待复核行数','同期复核行数','环比提醒阈值']];
  for(const n of [5,8]){
    head(sheet.getRange('B'+n+':I'+n));
  }
  const end=r.groups.length+1;
  const total=(letter,key)=>{
    const ref="'分组对比'!"+letter+'2:'+letter+end,count=r.groups.filter(g=>g[key]!==null).length;
    return count?'=IF(COUNT('+ref+')='+count+',ROUND(SUM('+ref+'),2),"n.a.")':'="n.a."';
  };
  // Omit the calculations themselves. Recalculating the exported workbook
  // must not silently restore a comparison across incompatible scopes.
  const overall=formula=>units?'="n.a."':formula;
  sheet.getRange('B6:G6').formulas=[[total('B','current'),total('C','previous'),overall(difference('B6','C6')),
    overall(growth('B6','C6')),total('F','year'),overall(growth('B6','F6'))]];
  sheet.getRange('H6').values=[[r.goal??'n.a.']];
  sheet.getRange('I6').formulas=[[overall('=IF(OR(COUNT(B6,H6)<2,H6<=0),"n.a.",B6/H6)')]];
  sheet.getRange('B6:I6').format.font.bold=true;
  numbers(sheet.getRange('B6:I6'),money);
  for(const k of ['E6','G6','I6']) numbers(sheet.getRange(k),pct);
  sheet.getRange('I9').values=[[r.threshold/100]];
  sheet.getRange('B9:H9').values=[[s.validRows,s.invalidRows,s.missingGroups,s.newGroups,r.issues.length,
    r.coverage.previous.invalidRows,r.coverage.year?.invalidRows??'n.a.']];
  numbers(sheet.getRange('B9:H9'),'#,##0');
  numbers(sheet.getRange('I9'),pct);
  if(units){
    const warning=sheet.getRange('B11:I11');
    warning.merge();
    warning.format.wrapText=true;
    warning.format.rowHeight=62;
    warning.format.fill='#FFF1DB';
  }
  sheet.getRange('B11').values=[[scope(r)]];
  sheet.getRange('B11').format.font.color=s.provisional?'#93491E':'#456376';
  sheet.getRange('B11').format.font.italic=true;
  sheet.getRange('B24').values=[[units?'n.a. 表示暂缓核算、缺少数据或基数非正。请按核查清单核实单位，修正原表后重新生成。':
    '数值沿用源表单位。排名图和核查清单按生成时的记录排列，变更源文件后请重新生成。']];
  sheet.getRange('B24').format.font.italic=true;
  const trend=r.trend.length>1;
  const n=Math.min(r.groups.filter(g=>g.current!==null).length,8);
  plot(sheet,'分组对比',n+1,'本期'+r.value+(units?'（已计入的前 '+n+' 组）':'前 '+n+' 组'),['B12',trend?'E22':'I22']);
  if(trend) plot(sheet,'每日汇总',r.trend.length+1,'本期'+r.value+(units?'（每日暂估）':'（按有记录的日期）'),['F12','I22'],true);
}

export async function spreadsheet(dir,r,audit,problems){
  const {Workbook,SpreadsheetFile}=await loadArtifact();
  const book=Workbook.create({defaultFont:family});
  const top=book.worksheets.add('经营看板'),comp=book.worksheets.add('分组对比');
  const daily=r.trend.length?book.worksheets.add('每日汇总'):null;
  const errors=book.worksheets.add('核查清单'),base=book.worksheets.add('数据来源');
  const blocks=sourceBlocks(audit);
  grid(base,blocks.rows,[16,13,24,18,19,r.summary.unitReview?64:50,42,22],'ReportSource');
  base.getRange('H2:H'+audit.length).formulas=blocks.numbers;
  numbers(base.getRange('E2:E'+audit.length),money);
  grid(errors,problems,[16,13,24,64],'ReportReview');
  if(r.summary.unitReview){
    // A row may have more than one conflicting field. Do not let the next
    // populated column obscure the recommended corrective action.
    for(const [sheet,rows,col] of [[base,audit,5],[errors,problems,3]]){
      const longest=rows.reduce((n,row)=>Math.max(n,String(row[col]??'').length),0);
      const area=sheet.getRangeByIndexes(1,col,rows.length-1,1);
      area.format.wrapText=true;
      area.format.rowHeight=Math.min(126,Math.max(22,Math.ceil(longest/36)*18));
    }
  }
  if(daily){
    grid(daily,[['本期日期',r.summary.unitReview?'当日暂估':'当日合计'],...r.trend.map(p=>[p.date,null])],[19,22]);
    const range=col=>"'数据来源'!$"+col+'$2:$'+col+'$'+audit.length;
    const values=daily.getRange('B2:B'+(r.trend.length+1));
    values.formulas=r.trend.map((p,i)=>['=ROUND(SUMIFS('+range('E')+','+range('D')+',A'+(i+2)+','+range('F')+',"已计入"),2)']);
    numbers(values,money);
  }
  compareSheet(comp,r,blocks);
  topSheet(top,r);
  book.recalculate();
  const xlsx=path.join(dir,'经营看板.xlsx');
  const file=await SpreadsheetFile.exportXlsx(book);
  await fs.writeFile(xlsx,file.data,{flag:'wx',mode:0o600});
  const saved=await SpreadsheetFile.importXlsx(await fs.readFile(xlsx));
  const overview=saved.worksheets.getItemAt(0);
  await saved.inspect({kind:'table',range:'经营看板!B5:I9',include:'values,formulas',tableMaxRows:5,tableMaxCols:8});
  assert.equal(overview.charts.items.length,r.trend.length>1?2:1);
  const check=(actual,expected,label)=>{
    if(expected===null) assert.equal(actual,'n.a.',label+' 应为空');
    else assert(typeof actual==='number'&&Math.abs(actual-expected)<Math.max(1e-8,Math.abs(expected)*1e-14),
      label+' 核验失败 '+actual+'，期望 '+expected);
  };
  const ratio=v=>v===null?null:v/100;
  const s=visible(r.summary);
  const amounts=x=>[x.current,x.previous,x.delta,ratio(x.mom),x.year,ratio(x.yoy)];
  const totals=overview.getRange('B6:I6').values[0];
  [...amounts(s),r.goal,ratio(s.attainment)].forEach((v,i)=>check(totals[i],v,'经营看板 '+(i+1)));
  const groupRows=saved.worksheets.getItem('分组对比').getRange('B2:I'+(r.groups.length+1)).values;
  r.groups.forEach((g,i)=>{
    [...amounts(g),g.rank].forEach((v,j)=>check(groupRows[i][j],v,'分组对比 第'+(i+2)+'行 第'+(j+2)+'列'));
    assert.equal(groupRows[i][7],g.status,'分组核查提示不一致');
  });
  if(daily){
    const values=saved.worksheets.getItem('每日汇总').getRange('B2:B'+(r.trend.length+1)).values;
    r.trend.forEach((p,i)=>check(values[i][0],p.value,'每日汇总 '+p.date));
  }
  for(const tab of saved.worksheets.items){
    if(['数据来源','核查清单'].includes(tab.name)) assert(!tab.getUsedRange().formulas.some(row=>row.slice(0,7).some(Boolean)),'存在意外公式');
    if(process.env.DAZI_PREVIEW){
      const end={经营看板:'I24',分组对比:'I'+Math.min(r.groups.length+1,14),每日汇总:'B'+Math.min(r.trend.length+1,14),
        核查清单:'D'+Math.min(problems.length,14),数据来源:'H'+Math.min(audit.length,14)}[tab.name];
      const image=await saved.render({sheetName:tab.name,range:'A1:'+end,format:'png',scale:1});
      await fs.writeFile(path.join(process.env.DAZI_PREVIEW,tab.name+'.png'),new Uint8Array(await image.arrayBuffer()),{flag:'wx'});
    }
  }
  const first=blocks.refs.get(JSON.stringify(['本期',r.groups[0].name])).first;
  const cell=saved.worksheets.getItem('数据来源').getRange('E'+first);
  cell.values=[[cell.values[0][0]+1]];
  saved.recalculate();
  check(overview.getRange('B6').values[0][0],s.current+1,'本期明细变动');
}
