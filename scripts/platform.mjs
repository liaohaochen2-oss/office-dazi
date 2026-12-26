import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import {inputs} from './io.mjs';
import {str} from './core.mjs';
import {readBusinessWorkbook} from './workbook.mjs';
import {lookupUnits} from './row-status.mjs';

const deps=path.join(os.homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies');
export const nodeHome=process.env.DAZI_NODE_HOME||path.join(deps,'node');
export function pythonBin(){
  const win=process.platform==='win32';
  const runtime=path.join(deps,'python',win?'python.exe':'bin/python3');
  return process.env.DAZI_PYTHON||(existsSync(runtime)?runtime:win?'python':'python3');
}
export function artifactPath(){
  for(const req of [createRequire(path.resolve(nodeHome,'index.cjs')),createRequire(import.meta.url)]){
    try{return req.resolve('@oai/artifact-tool');}catch{}
  }
  throw Error('未找到 @oai/artifact-tool。请设置 DAZI_NODE_HOME 或使用纯文本模式。');
}
export const loadArtifact=()=>import(pathToFileURL(artifactPath()).href);

// Keep format evidence out of user-facing values, JSON and column iteration.
const unitsKey=Symbol.for('office-dazi.units');
export function cellUnit(row,field){
  return row?.[unitsKey]?.get(field);
}
export function unitAt(tab,i,j){
  if(tab.isPercentage?.(i,j))return 'percentage';
  if(tab.isPartialUnit?.(i,j))return 'partial';
  if(tab.isTemporal?.(i,j)){
    if(tab.nativeAt?.(i,j))return 'date';
    return tab.isClock?.(i,j)?'clock':'partial';
  }
}

// The header inspection and the actual run must read exactly the same
// range and formulas. No row values leave this helper.
async function businessTables(file,sheet){
  const excel=/\.xlsx$/i.test(file);
  const engine=excel?{read:async bytes=>readBusinessWorkbook(bytes,(await loadArtifact()).SpreadsheetFile)}:null;
  return inputs([file],{sheets:excel&&sheet?[sheet]:[]},engine);
}
function businessFields(tab){
  const {data,fx}=tab;
  assert(!tab.dateIssue,tab.dateIssue);
  assert(!fx?.some(r=>r.some(Boolean)),'表格含公式，请先在副本中粘贴为值');
  const header=data[0].map(str);
  assert(header.length&&header.every(Boolean)&&new Set(header).size===header.length,'首行需要非空且唯一的字段名');
  lookupUnits(tab,header);
  return header;
}
export async function businessHeadings(file,sheet){
  const tabs=await businessTables(file);
  const names=tabs.map(t=>t.name);
  const tab=sheet?tabs.find(t=>t.name===sheet):tabs.length===1?tabs[0]:null;
  if(!tab)return [{tabs:names,chooseSheet:true,...(sheet?{error:'没有找到所选工作表，请重新选择'}:{})}];
  const info={name:tab.name,tabs:names,row:tab.lines?.[0]??tab.start};
  try{
    const columns=businessFields(tab),units=[];
    if(tab.isTemporal||tab.isPercentage||tab.isPartialUnit){
      for(let j=0;j<columns.length;j++){
        const counts={};
        for(let i=1;i<tab.data.length;i++){
          const kind=unitAt(tab,i,j);
          if(kind)counts[kind]=(counts[kind]??0)+1;
        }
        if(Object.keys(counts).length)units.push({column:columns[j],...counts});
      }
    }
    return [{...info,columns,units}];
  }catch(e){return [{...info,error:e.message}];}
}

// One table only. Never execute input formulas or silently use stale cached values.
export async function readRows(file,sheet){
  const tables=await businessTables(file,sheet);
  assert(tables.length===1,'有多张非空表，请指定 --sheet');
  const [tab]=tables,{data,lines,start}=tab;
  const header=businessFields(tab);
  const hasUnits=tab.isTemporal||tab.isPercentage||tab.isPartialUnit;
  const rows=[];
  for(let i=1;i<data.length;i++){
    const cells=data[i],line=lines?.[i]??(i+start);
    if(!cells.some(v=>str(v))) continue;
    assert(!cells.slice(header.length).some(v=>str(v)), '第 '+line+' 行的列数超过表头');
    const row=Object.fromEntries(header.map((h,j)=>[h,cells[j]??'']));
    Object.defineProperty(row,Symbol.for('office-dazi.row'),{value:line});
    if(hasUnits){
      let units;
      for(let j=0;j<header.length;j++){
        const unit=unitAt(tab,i,j);
        if(unit)(units??=new Map()).set(header[j],unit);
      }
      if(units)Object.defineProperty(row,unitsKey,{value:units});
    }
    rows.push(row);
  }
  return rows;
}
