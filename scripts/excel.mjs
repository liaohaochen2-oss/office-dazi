import { Workbook, SpreadsheetFile } from '@oai/artifact-tool';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {tables,detail,safeName} from './io.mjs';
import {str} from './core.mjs';

import {readBusinessWorkbook} from './workbook.mjs';
const open=bytes=>SpreadsheetFile.importXlsx(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
export const read=bytes=>readBusinessWorkbook(bytes,SpreadsheetFile);
const fresh=()=>Workbook.create({defaultFont:'Helvetica Neue'});
function col(n) {
  let v='';
  for(;n;n=Math.floor((n-1)/26)) v=String.fromCharCode(65+(n-1)%26)+v;
  return v;
}
const literal=v=>typeof v==='string'&&v.startsWith('=')?"'"+v:v;
const amount='#,##0.00;[Red](#,##0.00);0.00';
const fmt=(m)=>Object.hasOwn(m.c.money??{},m.c.metric)?amount:'#,##0.00########';
function base(r) {
  r.format.font={name:'Helvetica Neue',size:10,color:'#19364B'};
  r.format.verticalAlignment='center';
  r.format.rowHeight=22;
}
function band(r) {
  r.format.fill='#D8EFEB';
  r.format.font.bold=true;
  r.format.horizontalAlignment='center';
  r.format.rowHeight=26;
}
const width=x=>Array.from(String(x??'')).reduce((sum,ch)=>sum+(ch.charCodeAt(0)>127?2:1),0);
function grid(s,rows,index) {
  const count=rows.length,head=rows[0];
  assert(head.length<=16384&&count<=1048576,'超出 Excel 单表容量');
  const area=s.getRangeByIndexes(0,0,count,head.length);
  area.values=rows.map(r=>r.map(literal));
  if(count>1) {
    const table=s.tables.add('A1:'+col(head.length)+count,true,'Data'+index);
    table.style='TableStyleLight1';
    table.showFilterButton=true;
  }
  base(area);
  band(s.getRangeByIndexes(0,0,1,head.length));
  if(s.name==='差异清单'&&count>1) {
    for(let i=1;i<count;i++){
      const n=Math.max(...rows[i].slice(-2).map(v=>v.split('\n').reduce((a,line)=>a+Math.max(1,Math.ceil(width(line)/36)),0)));
      if(n>1) s.getCell(i,0).format.rowHeight=Math.min(400,18*n+6);
    }
  }
  head.forEach((h,i)=>{
    const max=rows.slice(0,300).reduce((w,r)=>Math.max(w,width(r[i])+3),Math.max(width(h)+6,15));
    s.getCell(0,i).format.columnWidth=Math.min(max,58);
    if(count===1) return;
    const body=s.getRangeByIndexes(1,i,count-1,1);
    if(h.endsWith('（元）')) {
      body.setNumberFormat(amount);
      body.format.columnWidth=Math.max(20,Math.min(max,58));
    }
    if(s.name==='差异清单'&&h.endsWith('位置')){
      body.format.wrapText=true;
      body.format.columnWidth=42;
    }
    if(h==='异常类型') {
      body.format.horizontalAlignment='center';
      body.format.font.bold=true;
      body.format.font.color='#854706';
      body.format.fill='#FFF2D7';
    }
    if(s.name==='差异清单'&&h==='建议处理') body.format.horizontalAlignment='center';
    if(h==='统计周期') body.format.horizontalAlignment='center';
    if(h==='处理状态'||h==='关联结果') {
      body.format.horizontalAlignment='center';
      const k=col(i+1)+'2';
      body.conditionalFormats.addCustom(h==='处理状态'?'='+k+'="待复核"':'=AND('+k+'<>"一致",'+k+'<>"已匹配")',
        {fill:'#FFF0CD',font:{bold:true,color:'#874307'}});
    }
  });
  if(count>18) s.freezePanes.freezeRows(1);
}
function chart(s,range,title,slot,line) {
  const plot=s.charts.add(line?'line':'bar',s.getRange(range));
  plot.setPosition(...slot);
  plot.hasLegend=false;
  plot.title=title;
  plot.titleTextStyle.fontSize=12;
  plot.titleTextStyle.typeface='Helvetica Neue';
  const series=plot.series.items[0];
  if(line) series.line={fill:'#117D74',style:'solid',width:2};
  else series.fill='#21749A';
  plot.xAxis={axisType:'textAxis',textStyle:{fontSize:10,typeface:'Helvetica Neue'}};
  plot.yAxis={numberFormatCode:'#,##0.00',numberFormatSourceLinked:false,textStyle:{fontSize:10,typeface:'Helvetica Neue'}};
  plot.xAxis.majorGridlines=null;
  plot.yAxis.majorGridlines=null;
}
function summary(s,m,t) {
  const {c,groups,periods,rows}=m;
  const n=rows.length+1;
  const colRange=i=>"'合并明细'!$"+col(i)+'$2:$'+col(i)+'$'+n;
  const state=colRange(1);
  const metric=c.metric?colRange(m.names.indexOf(c.metric)+3):null;
  const caption=c.metric+(Object.hasOwn(c.money??{},c.metric)?'（元）':'');
  const title=c.title||'办公搭子数据汇总';
  const end=10+Math.max(groups.length,periods.length);
  s.showGridLines=false;
  base(s.getRange('A1:H'+end));
  [2,26,20,15,15,24,20,15].forEach((w,i)=>s.getCell(0,i).format.columnWidth=w);
  s.getRange('B2').values=[[literal(title)]];
  s.getRange('B2').format.font={name:'Helvetica Neue',size:14,bold:true,color:'#15526B'};
  s.getRange('B2').format.rowHeight=30;
  s.getRange('B2:H2').format.borders={bottom:{style:'thin',color:'#84B9BC'}};
  s.getRange('B3').values=[[s.name]];
  s.getRange('B5:E5').values=[['原始行数','已计入','待复核','已排除']];
  s.getRange('B6:E6').formulas=[['=COUNTA('+state+')','=COUNTIF('+state+',"已计入")','=COUNTIF('+state+',"待复核")','=B6-C6-D6']];
  if(metric) {
    s.getRange('F5').values=[[literal(caption)]];
    s.getRange('F6').formulas=[['=IF(C6=0,"暂无",SUMIFS('+metric+','+state+',"已计入"))']];
    s.getRange('F6').setNumberFormat(fmt(m));
  }
  band(s.getRange(metric?'B5:F5':'B5:E5'));
  s.getRange('B6:F6').format.horizontalAlignment='right';
  s.getRange('B6:F6').format.font.bold=true;
  s.getRange('D6').conditionalFormats.add('cellIs',{operator:'greaterThan',formula:0,format:{fill:'#FFF0CD',font:{color:'#874307'}}});
  s.getRange('B7').values=[['只统计已计入行。请按来源表和行号核对异常，修正原始数据后重新生成。']];
  s.getRange('B7').format.font.italic=true;
  if(m.audit) {
    s.getRange('G5').values=[['对账待办（项）']];
    band(s.getRange('G5'));
    if(m.pending.length){
      const k=col(c.join.key.length+1);
      s.getRange('G6').formulas=[["=COUNTA('差异清单'!"+k+"2:"+k+(m.pending.length+1)+")"]];
    } else s.getRange('G6').values=[[0]];
    s.getRange('G6').format.font.bold=true;
    s.getRange('G6').conditionalFormats.add('cellIs',{operator:'greaterThan',formula:0,format:{fill:'#FFF0CD',font:{color:'#874307'}}});
    if(m.pending.length) s.getRange('B7').values=[['待复核按主表行计。对账待办包含右表独有记录，按匹配键合并，缺键的每行单列。见「差异清单」。']];
  }
  const plots=[];
  function series(list,idx,name,keyRange,trend) {
    if(!list.length) return;
    const letter=col(idx);
    const head=s.getRangeByIndexes(8,idx-1,1,3);
    head.values=[[literal(name),literal(caption),'计入行数']];band(head);
    const dest=s.getRangeByIndexes(9,idx-1,list.length,1);
    dest.values=list.map(g=>[literal(g.key)]);
    const vals=s.getRangeByIndexes(9,idx,list.length,2);
    vals.formulas=list.map((g,i)=>{
      const key=letter+(10+i);
      if(!trend){
        // SUMIFS is case-insensitive and may merge "001" with "1".
        // A nonnumeric prefix keeps both sides textual even in engines
        // which otherwise coerce numeric-looking arguments of EXACT.
        const exact='--EXACT("k"&'+keyRange+',"k"&'+key+'),--('+state+'="已计入")';
        return ['=SUMPRODUCT('+exact+','+metric+')','=SUMPRODUCT('+exact+')'];
      }
      const test=keyRange+','+key+','+state+',"已计入"';
      return ['=SUMIFS('+metric+','+test+')','=COUNTIFS('+test+')'];
    });
    vals.format.horizontalAlignment='right';
    s.getRangeByIndexes(9,idx,list.length,1).setNumberFormat(fmt(m));
    if(list.length>1) {
      const range=letter+'9:'+col(idx+1)+(9+list.length);
      const slot=trend?['F'+(end+1),'H'+(end+11)]:['B'+(end+1),'D'+(end+11)];
      if(list.length<=24) plots.push(()=>chart(s,range,trend?caption+'趋势':name+caption+'排名',slot,trend));
    }
  }
  if(c.group) series(groups,2,c.group,colRange(m.names.indexOf(c.group)+3),false);
  if(c.date) series(periods,6,{day:'日期',week:'周一日期',month:'月份'}[c.period],colRange(t['合并明细'][0].lastIndexOf('统计周期')+1),true);
  for(const make of plots) make();
  return {end,charts:plots.length};
}

function numberCheck(got,expected) {
  if(expected===null) assert.equal(got,'暂无');
  else assert(typeof got==='number'&&Math.abs(got-expected)<0.000001,'数值验证失败 '+got+' / '+expected);
}
async function save(book,file,check) {
  book.recalculate();
  const blob=await SpreadsheetFile.exportXlsx(book);
  await fs.writeFile(file,blob.data,{flag:'wx',mode:0o600});
  const saved=await open(await fs.readFile(file));
  await check(saved);
}
function checkGrid(s,rows) {
  const used=s.getRangeByIndexes(0,0,rows.length,rows[0].length);
  const values=used.values;
  assert(!used.formulas.some(r=>r.some(Boolean)),s.name+' 含意外公式');
  for(let i=0;i<rows.length;i++) for(let j=0;j<rows[i].length;j++){
    const v=rows[i][j], got=values[i][j];
    assert(v===got||literal(v)===got||(!str(v)&&!str(got))||
      (typeof v==='number'&&typeof got==='number'&&Math.abs(v-got)<1e-8),s.name+' 数据回读失败 '+col(j+1)+(i+1));
  }
}
export async function exportResult(dir,rows) {
  const b=fresh(),s=b.worksheets.add('处理结果');
  grid(s,rows,0);
  await save(b,path.join(dir,'处理结果.xlsx'),async saved=>{
    const result=saved.worksheets.getItemAt(0);
    checkGrid(result,rows);
    if(process.env.DAZI_PREVIEW){
      const range='A1:'+col(rows[0].length)+Math.min(rows.length,16);
      const image=await saved.render({sheetName:result.name,range,scale:1,format:'png'});
      await fs.writeFile(path.join(process.env.DAZI_PREVIEW,'处理结果.png'),new Uint8Array(await image.arrayBuffer()),{flag:'wx'});
    }
  });
}
export async function exportBook(dir,m,template) {
  const t=tables(m),b=fresh(), s=b.worksheets.add('数据概览');
  for(const [i,[name,data]] of Object.entries(t).entries()) grid(b.worksheets.add(name),data,i);
  const {end,charts}=summary(s,m,t);
  await save(b,path.join(dir,'办公搭子.xlsx'),async wb=>{
    const top=wb.worksheets.getItemAt(0);
    assert.equal(top.name,s.name);
    assert.equal(top.charts.items.length,charts);
    if(m.audit) assert.equal(top.getRange('G6').values[0][0],m.pending.length);
    const st=m.stats;
    const values=top.getRange('B6:F6').values[0];
    assert.deepEqual(values.slice(0,4),[m.rows.length,st.accepted,st.review,st.skipped]);
    if(m.c.metric) numberCheck(values[4],st.total);
    for(const [list,i] of [[m.groups,2],[m.periods,6]]) {
      if(!list.length) continue;
      const result=top.getRangeByIndexes(9,i,list.length,2).values;
      list.forEach((g,j)=>{numberCheck(result[j][0],g.total);assert.equal(result[j][1],g.count);});
    }
    for(const [name,rows] of Object.entries(t)) checkGrid(wb.worksheets.getItem(name),rows);
    if(process.env.DAZI_PREVIEW) {
      const p=process.env.DAZI_PREVIEW;
      for(const tab of wb.worksheets.items){
        const range=tab===top||tab.name===top.name?'A1:H'+(charts?end+11:end):'A1:'+col(t[tab.name][0].length)+Math.min(16,t[tab.name].length);
        const img=await wb.render({sheetName:tab.name,range,scale:1,format:'png'});
        await fs.writeFile(path.join(p,safeName(tab.name)+'.png'),new Uint8Array(await img.arrayBuffer()),{flag:'wx'});
      }
      console.log((await wb.inspect({kind:'table',range:'数据概览!B5:H12',include:'values,formulas',tableMaxRows:8,tableMaxCols:7})).ndjson);
    }
    if(st.accepted&&m.c.metric){
      const idx=m.rows.findIndex(r=>!r.skip&&!r.errors.length);
      const field=wb.worksheets.getItem('合并明细').getCell(idx+1,m.names.indexOf(m.c.metric)+2);
      field.values=[[field.values[0][0]+1]];
      wb.recalculate();
      numberCheck(top.getRange('F6').values[0][0],st.total+1);
    }
  });
  for(const [i,g] of m.splits.entries()) {
    const sub=fresh(),data=detail(m,g.list);
    grid(sub.worksheets.add('明细'),data,0);
    await save(sub,path.join(dir,'分表',String(i+1).padStart(3,'0')+'-'+safeName(g.key)+'.xlsx'),
      x=>checkGrid(x.worksheets.getItemAt(0),data));
  }
  if(template){
    const b=await open(await fs.readFile(template));
    const {sheet,cells}=m.c.template,tab=b.worksheets.getItem(sheet);
    const metrics={title:m.c.title||'办公搭子数据汇总',...m.stats};
    for(const [addr,k] of Object.entries(cells)) {
      const cell=tab.getRange(addr);
      assert(!cell.formulas[0][0],'模板目标含公式 '+addr);
      cell.values=[[literal(metrics[k]??'暂无')]];
    }
    await save(b,path.join(dir,'模板填报.xlsx'),out=>{
      for(const [addr,k] of Object.entries(cells)) assert.equal(out.worksheets.getItem(sheet).getRange(addr).values[0][0],metrics[k]??'暂无');
    });
  }
}
