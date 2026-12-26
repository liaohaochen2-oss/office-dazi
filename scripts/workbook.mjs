import assert from 'node:assert/strict';
import {workbookCalendar} from './xlsx-calendar.mjs';
import {applyCalendar,captureCleaningStyles} from './workbook-dates.mjs';

// Only an explicit all-zero integer display mask can establish leading zeros.
// Keep identifiers stored as text and potentially imprecise numbers untouched.
export function zeroPadded(value,format){
  if(!Number.isSafeInteger(value)||value<0||value>=1e15||
      typeof format!=='string'||!/^0{2,}$/.test(format))return value;
  return String(value).padStart(format.length,'0');
}

export function readWorkbook(bytes,SpreadsheetFile){
  return readSheets(bytes,SpreadsheetFile,{dates:true});
}
// Keep the layout of readWorkbook for single-table business tools. The
// style information is only used as evidence, never to rescale values.
export function readBusinessWorkbook(bytes,SpreadsheetFile){
  return readSheets(bytes,SpreadsheetFile,{dates:true,units:true});
}
export function readFormattedWorkbook(bytes,SpreadsheetFile){
  return readSheets(bytes,SpreadsheetFile,{formats:true});
}
// Cleaning needs raw values for row identity and a separate record of
// numeric formats. Only explicitly selected dates may be converted later.
export function readCleaningWorkbook(bytes,SpreadsheetFile){
  return readSheets(bytes,SpreadsheetFile,{formats:true,cleaning:true});
}
// Preserve identifier display masks and normalize dates only for the
// comparison / merge tools. Cleaning still requires an explicit opt-in.
export function readTableWorkbook(bytes,SpreadsheetFile,{pivots=false}={}){
  return readSheets(bytes,SpreadsheetFile,{formats:true,dates:true,pivots});
}

export function percentageSummary(groups){
  const percentages=[];
  for(const [role,source] of Object.entries(groups)){
    const count=(Array.isArray(source)?source:[source]).reduce((n,s)=>n+(s?.percentages??0),0);
    if(count)percentages.push({role,count});
  }
  if(!percentages.length)return {};
  const labels=percentages.map(({role,count})=>role+' '+count+' 格').join('、');
  return {percentages,percentageNote:labels+'使用百分比格式。预览和 CSV 保留单元格原值，例如 12% 对应 0.12。'};
}

export function calendarSummary(groups){
  const calendars=[];
  for(const [role,source] of Object.entries(groups)){
    const totals=new Map();
    for(const sheet of Array.isArray(source)?source:[source]){
      if(!sheet?.nativeDates)continue;
      const {calendar,count,timed}=sheet.nativeDates;
      const stats=totals.get(calendar)??{role,calendar,count:0,timed:0};
      stats.count+=count;
      stats.timed+=timed;
      if(sheet.nativeDates.partial)stats.partial=(stats.partial??0)+sheet.nativeDates.partial;
      totals.set(calendar,stats);
    }
    calendars.push(...totals.values());
  }
  if(!calendars.length)return {};
  const mixed=new Set(calendars.map(c=>c.calendar)).size>1;
  const summary=calendars.filter(c=>c.count).map(({role,calendar,count,timed})=>
    role+'按 '+calendar+' 日期系统读取 '+count+' 格日期'+(timed?'，其中 '+timed+' 格含时间':'')).join('。');
  const partial=calendars.reduce((n,c)=>n+(c.partial??0),0);
  const calendarNote=(summary?summary+'。':'')+(partial?(summary?'另有 ':'有 ')+partial+' 格为时间、时长或不完整日期，保留底层数值，请核对。':'')+(mixed?'已分别按原工作簿日历换算。':'')+
    (summary?'日期按年月日读取，时刻保留。':'')+'文本和无格式数字不自动换算。';
  return {calendars,calendarNote};
}
async function readSheets(bytes,SpreadsheetFile,{formats,dates,units,cleaning,pivots}) {
  const b=await SpreadsheetFile.importXlsx(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  await b.inspect({kind:'sheet',include:'id,name',maxChars:1200});
  const result=[];
  for(const s of b.worksheets.items) {
    // A blank cell with a number format must not expand the business table
    // to A1. Keep the basic reader's original layout for existing workflows.
    const range=formats?s.getUsedRange(true):s.getUsedRange();
    if(!range) continue;
    assert(range.rowCount*range.columnCount<5000000,s.name+' 数据区域过大，请清除多余格式或分批处理');
    const data=range.values,fx=range.formulas;
    for(let i=0;i<data.length;i++) for(let j=0;j<data[i].length;j++)
      if(fx[i]?.[j]) data[i][j]=fx[i][j];
    const sheet={name:s.name,data,fx,start:range.rowIndex+1,offset:range.columnIndex};
    if(pivots&&s.pivotTables?.items?.length){
      const items=s.pivotTables.items,p=items[0],m=p.dataHierarchies.items;
      if(m.length>1||p.columnHierarchies.items.length>1)sheet.matrixSheet=s;
      sheet.nativePivot={count:items.length,keys:p.rowHierarchies.items.length,
        axes:p.columnHierarchies.items.map(x=>x.name),op:m.length===1?m[0].summarizeBy:null};
    }
    // Indices are relative to data, including when the first column is not A.
    // Do not query styles on a full sheet to extract a single identifier column.
    if(formats)sheet.formatAt=(i,j)=>range.getCell(i,j).format.numberFormat;
    result.push(sheet);
  }
  if(cleaning){
    assert(typeof b.toProto==='function','表格引擎无法读取原始数字格式，请更新运行环境后再清洗');
    captureCleaningStyles(result,b.toProto(),workbookCalendar(bytes));
  }else if(units&&typeof b.toProto!=='function'){
    throw Error('当前表格组件无法核对原始单位，请升级表格组件后再处理 Excel 文件');
  }else if(dates&&typeof b.toProto==='function'&&result.some(sheet=>sheet.data.some(row=>row.some(n=>typeof n==='number'))||units&&sheet.fx?.some(row=>row.some(Boolean)))){
    const calendar=workbookCalendar(bytes);
    applyCalendar(result,b.toProto(),calendar,{capture:!!formats||!!units});
  }
  return result;
}
