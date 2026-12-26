import {createHash} from 'node:crypto';
import {dateISO,str} from './core.mjs';
import {cellUnit} from './platform.mjs';
import {rowStatus} from './row-status.mjs';

// Only complete calendar days are interchangeable. A timestamp, an invalid
// date or an unformatted Excel serial must not turn into an equivalent day.
export function taskDay(value){
  const text=str(value);
  return /^\d{4}(?:([-/.])\d{1,2}\1\d{1,2}|年\d{1,2}月\d{1,2}日?|\d{4})$/.test(text)?dateISO(text):null;
}

// CSV output protects formula-like text with an apostrophe. Treat the
// protected spelling as the same ID when looking up unresolved references.
export function taskKey(id){
  const value=str(id).replace(/^([=@+\-])/,"'$1");
  return createHash('sha256').update(value).digest('hex').slice(0,32);
}

const idAdvice='任务编号与编号不一致，请核对两项编号。更正后清空冲突说明，下次滚动时重新检查';
const marker='〔台账关联编号/';
function previousLinks(row){
  const text=str(row.冲突说明);
  const links=new Set();
  if(!text)return links;
  // The user can clear a resolved note. A truncated note still represents
  // an unresolved second ID, so losing its reference must stop the import.
  const rest=text.replaceAll(idAdvice+marker,marker)
    .replace(/〔台账关联编号\/v1:([a-f0-9]{32})〕/g,(_,id)=>{links.add(id);return '';});
  if(rest.includes('台账关联编号/')||rest.includes(idAdvice)){
    const n=row[Symbol.for('office-dazi.row')];
    throw Error((n?'第 '+n+' 行':'')+'冲突说明中的关联编号记录不完整，请还原完整台账，或核实相关编号后清空冲突说明');
  }
  return links;
}

const populated=(row,fields)=>fields.filter(k=>Object.hasOwn(row,k)&&str(row[k]));
const values=(row,fields,canonical=str)=>[...new Set(fields.map(k=>canonical(str(row[k]))))];
const dayKey=v=>taskDay(v)||v;
export function taskState(value){
  const v=str(value);
  return v==='完成'?'已完成':v==='取消'?'已取消':v;
}

// Return new conflicts separately from the existing note. The caller merges
// them once per task, including evidence from later duplicate records.
export function taskConflicts(row){
  const {excluded,held}=rowStatus(row);
  if(excluded)return {excluded,held,conflict:'',ids:[],links:[]};
  const links=previousLinks(row),issues=[];
  const ids=values(row,populated(row,['任务编号','编号']));
  if(ids.length>1){
    const key=taskKey(ids[1]);
    if(!links.has(key)){
      issues.push(idAdvice+marker+'v1:'+key+'〕');
      links.add(key);
    }
  }
  function compare(fields,target,canonical){
    if(fields.length>1&&values(row,fields,canonical).length>1){
      issues.push(fields.join('、')+'不一致，请核对来源表并修正台账中的「'+target+'」');
    }
  }
  // A confirmed entry supersedes the wording in the extraction or report.
  // Keep the same priority as task() for aliases and fallback fields.
  const titles=populated(row,['任务','任务内容','事项','待办事项']);
  compare(titles.length?titles:populated(row,['待办原文','建议动作']),'任务');
  compare(populated(row,['负责人','经办人','责任人']),'负责人');
  const due=populated(row,['截止日期','截止时间','期限']);
  // A secondary percentage is not a calendar deadline. A separate time
  // column, however, can qualify the day. Never discard hours or interpret
  // a duration or incomplete date as an eight-digit date of the same value.
  const dates=due.filter((k,i)=>!i||cellUnit(row,k)!=='percentage');
  if(dates.length>1&&dates.some(k=>['clock','partial'].includes(cellUnit(row,k)))){
    issues.push(dates.join('、')+'含时刻、时长或不完整日期，请核实是否按天跟进再填写「截止日期」');
  }else compare(dates,'截止日期',dayKey);
  compare(populated(row,['状态','进度','任务状态']),'状态',taskState);
  return {excluded,held,conflict:issues.join('；'),ids,links:[...links]};
}
