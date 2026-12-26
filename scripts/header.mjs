import assert from 'node:assert/strict';
import {str} from './core.mjs';

// Header numbers refer to physical lines in the input, never the ordinal
// position of a record. A quoted CSV newline can span several such lines.
export function headerRow(value){
  if(value===undefined)return;
  assert((typeof value==='string'||typeof value==='number')&&/^[1-9]\d{0,6}$/.test(String(value))&&Number(value)<=1048576,
    '表头行请填写 1 至 1048576 的整数，例如 3，或留空使用默认位置');
  return Number(value);
}

export const physicalLine=(tab,i)=>tab.lines?.[i]??(tab.start??1)+i;
export function withHeader(tab,value){
  const row=headerRow(value);
  if(row===undefined)return tab;
  const i=tab.lines?tab.lines.indexOf(row):row-(tab.start??1);
  const label=(tab.source||tab.name||'原表')+' 第 '+row+' 行';
  assert(i>=0&&i<tab.data.length,label+'不存在或位于跨行单元格内。请填写表头所在记录的起始行号');
  assert(tab.data[i].some(str),label+'是空行，请选择有列名的表头行');
  // A title in A1 must not turn a table beginning at C4 into a table with
  // two unnamed columns. Trim only fully empty outer columns in the suffix.
  let left=Infinity,right=-1;
  const populated=(r,j)=>tab.fx?.[r]?.[j]||tab.data[r][j]!=null&&tab.data[r][j]!=='';
  for(let r=i;r<tab.data.length;r++){
    const cells=tab.data[r];
    for(let j=0;j<cells.length&&j<left;j++)if(populated(r,j)){left=j;break;}
    for(let j=cells.length-1;j>right;j--)if(populated(r,j)){right=j;break;}
  }
  const crop=rows=>rows.slice(i).map(r=>left||r.length>right+1?r.slice(left,right+1):r);
  const result={...tab,start:row,data:crop(tab.data),offset:(tab.offset??0)+left};
  if(tab.lines)result.lines=tab.lines.slice(i);
  if(tab.fx)result.fx=crop(tab.fx);
  if(tab.formatAt)result.formatAt=(r,c)=>tab.formatAt(r+i,c+left);
  if(tab.isPercentage){
    result.isPercentage=(r,c)=>tab.isPercentage(r+i,c+left);
    result.rateColumns=(after=-1)=>new Map([...tab.rateColumns(after+i)]
      .filter(([col])=>col>=left&&col<=right).map(([col,n])=>[col-left,n]));
    result.percentages=[...result.rateColumns(0).values()].reduce((a,b)=>a+b,0);
  }
  if(tab.formulaUnit)result.formulaUnit=(r,c)=>tab.formulaUnit(r+i,c+left);
  if(tab.isClock)result.isClock=(r,c)=>tab.isClock(r+i,c+left);
  if(tab.isTemporal)result.isTemporal=(r,c)=>tab.isTemporal(r+i,c+left);
  if(tab.nativeAt)result.nativeAt=(r,c)=>tab.nativeAt(r+i,c+left);
  return result;
}

// Only called on an explicit request to see the top of a local table.
// Read a bounded excerpt. Do not include paths or complete long cell values.
export function sampleHeadings(tab,displayNumber){
  const rows=[];
  for(let i=0;i<tab.data.length&&rows.length<10;i++){
    const cells=tab.data[i],preview=[];
    for(const [j,cell] of cells.entries()){
      const text=str(typeof cell==='number'&&displayNumber&&tab.formatAt?displayNumber(cell,tab.formatAt(i,j)):cell);
      if(!text)continue;
      if(preview.length===5){preview.push('…');break;}
      const chars=Array.from(text.slice(0,50));
      preview.push(chars.slice(0,22).join('')+(chars.length>22?'…':'')+(tab.isPercentage?.(i,j)?'（百分比）':''));
    }
    if(preview.length)rows.push({row:physicalLine(tab,i),text:preview.join(' · ')});
  }
  return {name:tab.name,rows};
}
