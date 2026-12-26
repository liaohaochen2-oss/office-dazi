// Excel stores the dimensions of a pivot separately from its rendered cells.
// Only accept a rectangular, tabular layout whose labels and field definitions
// agree. Never refresh an imported pivot while reading the user's example.
import assert from 'node:assert/strict';
import {percentageFormat,temporalFormat} from './workbook-dates.mjs';

const ops={sum:'Sum',count:'Count',mean:'Average'};
const captions={sum:'求和',count:'计数',mean:'平均值'};
const total=/^(?:总计|合计|Grand Total)$/i;
const blank=x=>x==null||x==='';
const fold=x=>x.normalize('NFKC').trim().toLowerCase();
const clean=x=>typeof x==='string'&&!!x.trim()&&x===x.trim()&&x.length<=500&&
  !/[|\x00-\x1f]/.test(x.normalize('NFKC'))&&!/^[\s\p{Cf}]*[=+@-]/u.test(x.normalize('NFKC'));
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>b[i]===v);
const unique=values=>new Set(values.map(fold)).size===values.length;
const key=JSON.stringify;
const unsupported='请使用表格形式的透视表，关闭筛选和分类小计，将指标横向放在最内层。';
function limits(keys,axes,metrics){
  assert(Number.isInteger(axes)&&keys>=1&&keys<=3&&axes>=1&&axes<=3&&metrics.length>=1&&metrics.length<=6,
    '可刷新透视支持 1 至 3 个行字段、1 至 3 个列字段以及 1 至 6 个指标。');
  assert(metrics.every(m=>m&&clean(m.name)&&typeof m.op==='string'&&Object.hasOwn(ops,m.op))&&unique(metrics.map(m=>m.name)),
    '请给透视指标分别命名，只能使用求和、计数或平均值。');
}
function source(layout){
  const {dimensions,axes,metrics,rows,totalRow,totalColumn}=layout;
  assert(Array.isArray(dimensions)&&Array.isArray(metrics)&&Array.isArray(rows)&&rows.length&&
    typeof totalRow==='boolean'&&typeof totalColumn==='boolean','透视源数据或合计设置不完整。');
  const keys=dimensions.length-axes;
  limits(keys,axes,metrics);
  const headers=[...dimensions,...metrics.map(m=>m.name)];
  assert(dimensions.every(clean)&&unique(headers),'透视字段或指标名重复，或含有竖线、换行等不适用的字符。');
  assert(rows.length<=100000,'可刷新透视最多支持 10 万行明细，请分批处理。');
  const rowKeys=new Set(),colKeys=new Set(),seen=dimensions.map(()=>new Map());
  for(const [i,row] of rows.entries()){
    assert(Array.isArray(row)&&row.length===headers.length,'透视源第 '+(i+2)+' 行与字段数不符。');
    for(const [j,value] of row.entries()){
      if(j>=dimensions.length){
        assert(typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<1e13&&Math.round(value*100)/100===value,
          '透视源第 '+(i+2)+' 行第 '+(j+1)+' 列需为可精确到分的数字。');
      }else{
        assert(clean(value)&&!total.test(value)&&!/^(\(blank\)|\(空白\))$/i.test(fold(value)),
          '透视源第 '+(i+2)+' 行的标签为空、使用合计名称或含有竖线等特殊字符。');
        const label=fold(value);
        assert(!seen[j].has(label)||seen[j].get(label)===value,'透视标签仅大小写或全半角不同，Excel 可能合并，请先明确区分。');
        seen[j].set(label,value);
      }
    }
    rowKeys.add(key(row.slice(0,keys)));
    colKeys.add(key(row.slice(keys,dimensions.length)));
  }
  const height=rowKeys.size+Number(totalRow)+axes+2;
  const width=keys+(colKeys.size+Number(totalColumn))*metrics.length;
  assert(width<=100&&height*width<=5000000,'透视结果超过 100 列或 500 万格，请减少字段或缩小范围。');
  return {keys,headers};
}

export function addNative(book,native){
  const {keys,headers}=source(native);
  const {dimensions,axes,metrics,rows,totalRow,totalColumn}=native;
  const output=book.worksheets.add('可刷新透视'),input=book.worksheets.add('透视源数据');
  const range=input.getRangeByIndexes(0,0,rows.length+1,headers.length);
  range.values=[headers,...rows];
  range.format.rowHeight=20;
  range.format.columnWidth=20;
  const head=input.getRangeByIndexes(0,0,1,headers.length);
  head.format.fill='#CCEBE3';
  head.format.font.bold=true;
  input.getRangeByIndexes(1,0,rows.length,dimensions.length).setNumberFormat('@');
  const format=op=>op==='count'?'#,##0':'#,##0.00;[Red](#,##0.00);0.00';
  for(const [j,m] of metrics.entries())input.getRangeByIndexes(1,dimensions.length+j,rows.length,1).setNumberFormat(format(m.op));
  input.freezePanes.freezeRows(1);
  const pivot=output.pivotTables.add('DaziAnalysis',range,output.getRange('A1'));
  for(const [j,name] of dimensions.entries()){
    const axis=j<keys?pivot.rowHierarchies:pivot.columnHierarchies;
    axis.add(pivot.hierarchies.getItem(name));
  }
  for(const {name,op} of metrics){
    const data=pivot.dataHierarchies.add(pivot.hierarchies.getItem(name));
    data.summarizeBy=ops[op];
    data.name=captions[op]+' · '+name;
    data.numberFormat=format(op);
  }
  pivot.layout.layoutType='Tabular';
  pivot.layout.subtotalLocation='Off';
  pivot.layout.repeatAllItemLabels(true);
  pivot.layout.showRowGrandTotals=totalColumn;
  pivot.layout.showColumnGrandTotals=totalRow;
  pivot.styleName='PivotStyleMedium9';
  pivot.refresh();
  const area=pivot.layout.getRange();
  area.format.columnWidth=22;
  area.format.rowHeight=22;
  output.getCell(0,0).format.columnWidth=26;
  output.freezePanes.freezeRows(axes+1+Number(metrics.length>1));
}

// The top-level column value or the first row label can be printed only
// once in Excel. A blank cannot be filled across a change of parent label.
function labels(parts,previous,lastRequired){
  const result=[];
  for(const [i,v] of parts.entries()){
    let text=blank(v)?'':String(v);
    if(!text&&(!lastRequired||i<parts.length-1)&&previous&&same(result,previous.slice(0,i)))text=previous[i];
    assert(clean(text)&&!total.test(text)&&!/^(\(blank\)|\(空白\))$/i.test(fold(text)),
      '透视标签缺失、与总计重名或含有竖线等特殊字符。请打开重复项目标签后重试。');
    result.push(text);
  }
  return result;
}
function number(v,op,line,col){
  if(blank(v))return '';
  const message='原生透视第 '+line+' 行第 '+col+' 列不是可核实的数值。';
  assert(typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<1e13,message);
  if(op==='mean')return String(v);
  if(op==='count'){
    assert(Number.isSafeInteger(v)&&v>=0,message);
    return String(v);
  }
  const exact=Math.round(v*100)/100;
  assert(Math.abs(v-exact)<1e-7,message+' 求和金额请保留到分。');
  return String(exact);
}
function inspect(sheet){
  const tables=sheet?.pivotTables?.items;
  assert(tables?.length===1,'成品页请仅保留一张透视表。');
  const p=tables[0],layout=p.layout,meta=p.toProto();
  assert(layout.layoutType==='Tabular'&&!meta.dataOnRows&&!meta.pageFields?.length&&!meta.filters?.length&&
    !p.filterHierarchies.items.length&&!meta.pivotFields.some(f=>f.items?.some(i=>i.hidden))&&
    ![...meta.rowItems,...meta.columnItems].some(item=>item.typeEnum&&![1,14].includes(item.typeEnum)),
    unsupported);
  const fieldNames=p.rowHierarchies.items.map(h=>h.name),axisNames=p.columnHierarchies.items.map(h=>h.name);
  const axes=axisNames.length,keys=fieldNames.length,data=p.dataHierarchies.items;
  const metrics=data.map((d,i)=>{
    const op=Object.keys(ops).find(k=>ops[k]===d.summarizeBy);
    assert(op&&!meta.dataFields[i].showDataAsEnum&&!percentageFormat(d.numberFormat)&&!temporalFormat(d.numberFormat),
      '透视指标仅支持普通数值的求和、计数和平均值，不支持日期、时长、百分比、累计或占比。');
    const source=d.field.name;
    const name=data.some(x=>x!==d&&x.field.name===source)?d.name:source;
    return {name,op};
  });
  limits(keys,axes,metrics);
  const count=metrics.length,more=count>1;
  assert(!more||meta.columnFields.at(-1)===-2,unsupported);
  const area=layout.getRange(),body=layout.getDataBodyRange();
  assert(area&&body&&area.rowCount*area.columnCount<=5000000&&area.columnCount<=100,
    '透视区域为空、超过 100 列或 500 万格，请检查成品范围。');
  const top=body.rowIndex-area.rowIndex;
  const first=top-axes-Number(more),totalRow=layout.showColumnGrandTotals,totalColumn=layout.showRowGrandTotals;
  const end=area.columnCount-(totalColumn?count:0);
  assert(first>=0&&first<=1&&body.columnIndex-area.columnIndex===keys&&
    end>keys&&(end-keys)%count===0&&area.rowCount>top+Number(totalRow),unsupported);
  assert(!area.formulas.some(r=>r.some(Boolean)),'原生透视中有公式，无法独立核实缓存值。');
  const matrix=area.values,headers=matrix[top-1].slice(0,keys).map(v=>String(v??''));
  assert(headers.every(clean)&&unique(headers)&&fieldNames.every(clean)&&axisNames.every(clean),unsupported);
  const columns=[];
  let previous;
  for(let j=keys;j<end;j++){
    const m=(j-keys)%count;
    const part=labels(axisNames.map((_,i)=>matrix[first+i][j]),previous,!m);
    assert(!m||same(part,previous),'同一列组合的透视指标未连续排列。'+unsupported);
    assert(!more||matrix[top-1][j]===data[m].name,'透视指标名与列顺序不一致。'+unsupported);
    if(!m)columns.push(part);
    headers.push([...part,metrics[m].name].join('|'));
    previous=part;
  }
  if(totalColumn){
    for(const [i,m] of metrics.entries()){
      const caption=String(matrix[first][end+i]??'');
      assert(/(?:总计|合计|\btotal\b)/i.test(caption)&&(!more||caption.includes(data[i].name)),
        '透视表合计列的标题或顺序无法辨认。'+unsupported);
      headers.push('总计|'+m.name);
    }
  }
  assert(unique(headers),'透视标签重复或仅大小写不同，请区分后再试。');
  const rows=[],lines=[],seen=new Set();
  previous=undefined;
  for(let i=top;i<matrix.length;i++){
    const raw=matrix[i],last=totalRow&&i===matrix.length-1;
    const physical=area.rowIndex+i+1;
    let tuple;
    if(last){
      assert(total.test(raw[0])&&raw.slice(1,keys).every(blank),'透视表总计行位置或标题不符。');
      tuple=['总计',...Array(keys-1).fill('')];
    }else{
      tuple=labels(raw.slice(0,keys),previous,true);
      previous=tuple;
      const id=key(tuple);
      assert(!seen.has(id),'透视行标签重复，请关闭分类小计并明确行字段。');
      seen.add(id);
    }
    const values=raw.slice(keys).map((v,j)=>number(v,metrics[j%count].op,physical,area.columnIndex+keys+j+1));
    rows.push([...tuple,...values]);
    lines.push(physical);
  }
  const result={headers,rows,native:{keys,axes,metrics,axisNames,fieldNames},header:area.rowIndex+top,lines,ignored:0,ignoredLines:[]};
  return {result,columns,totalRow,totalColumn,p};
}
export function readNative(sheet){
  return inspect(sheet).result;
}

function verifySource(sheet,p,headers,rows){
  assert(sheet&&p.cache?.fields?.length&&p.cache.worksheetSourceReference,'缺少透视源数据或缓存记录。');
  const used=sheet.getUsedRange(true),cache=p.cache;
  assert(used&&used.rowIndex===0&&used.columnIndex===0&&used.columnCount===headers.length&&
    used.rowCount===rows.length+1&&!used.formulas.some(r=>r.some(Boolean)),'透视源数据范围或公式回读不一致。');
  const data=used.values,fields=cache.fields;
  assert(same(headers,data[0])&&same(headers,fields.map(f=>f.name))&&cache.worksheetSourceSheet===sheet.name&&
    cache.worksheetSourceReference.replaceAll('$','')===used.address&&cache.records?.length===rows.length,
    '透视缓存的来源、表头或记录数不一致。');
  for(const [i,r] of rows.entries()){
    assert(same(r,data[i+1]),'透视源数据第 '+(i+2)+' 行回读不一致。');
    const values=cache.records[i].values;
    assert(values.length===r.length&&r.every((v,j)=>{
      let item=values[j];
      if(item.sharedItemIndex!=null)item=fields[j].sharedItems.items[item.sharedItemIndex];
      return item&&(item.text??item.number)===v;
    }),'透视缓存第 '+(i+1)+' 笔与源记录不一致。');
  }
}

// Recompute each observed intersection and each margin from raw records.
// A mean must be weighted by the actual record count, never by group size
// after aggregation. Empty values and genuine numeric zero remain distinct.
export function verifyNative(saved,native){
  const {headers,keys}=source(native);
  const {metrics,rows,dimensions}=native;
  const {result,columns,totalRow,totalColumn,p}=inspect(saved.worksheets.getItem('可刷新透视'));
  const spec=result.native;
  assert(same([...spec.fieldNames,...spec.axisNames],dimensions)&&same(result.headers.slice(0,keys),dimensions.slice(0,keys))&&
    keys===spec.keys&&totalRow===native.totalRow&&totalColumn===native.totalColumn&&metrics.length===spec.metrics.length&&
    metrics.every(({op,name},i)=>spec.metrics[i].name===name&&spec.metrics[i].op===op),'透视行列、合计设置或指标回读不一致。');
  verifySource(saved.worksheets.getItem('透视源数据'),p,headers,rows);
  const groups=new Map(),channels=new Set();
  function include(a,b,r){
    if(!groups.has(a))groups.set(a,new Map());
    const intersections=groups.get(a);
    if(!intersections.has(b))intersections.set(b,{count:0,sums:metrics.map(()=>0n)});
    const item=intersections.get(b);
    item.count++;
    for(let j=0;j<metrics.length;j++)item.sums[j]+=BigInt(Math.round(r[dimensions.length+j]*100));
  }
  for(const r of rows){
    const a=key(r.slice(0,keys)),b=key(r.slice(keys,dimensions.length));
    channels.add(b);
    include(a,b,r);
    if(totalRow)include('',b,r);
    if(totalColumn)include(a,'',r);
    if(totalRow&&totalColumn)include('','',r);
  }
  const order=columns.map(c=>key(c));
  assert(order.length===channels.size&&order.every(x=>channels.has(x))&&result.rows.length===groups.size,
    '可刷新透视页的行列标签回读不一致。');
  if(totalColumn)order.push('');
  for(const [i,r] of result.rows.entries()){
    const id=totalRow&&i===result.rows.length-1?'':key(r.slice(0,keys));
    const group=groups.get(id);
    assert(group,'可刷新透视页第 '+result.lines[i]+' 行的行标签回读不一致。');
    for(const [j,b] of order.entries()){
      const bucket=group.get(b);
      for(const [k,m] of metrics.entries()){
        const col=keys+j*metrics.length+k,got=r[col];
        const expected=!bucket?null:m.op==='count'?bucket.count:Number(bucket.sums[k])/100/(m.op==='mean'?bucket.count:1);
        assert(expected===null?got==='':got!==''&&Math.abs(Number(got)-expected)<1e-7,
          '可刷新透视页第 '+result.lines[i]+' 行第 '+(col+1)+' 列的「'+m.name+'」回读不一致，请核对或改用 CSV。');
      }
    }
  }
}
