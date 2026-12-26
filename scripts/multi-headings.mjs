// A values-only copy of an Excel matrix often keeps just the first caption
// in each horizontal merge. Fill it within its parent only. Never spread a
// label down into the data, reinterpret a formula or swallow a numeric row.
import {str} from './core.mjs';
import {physicalLine,withHeader} from './header.mjs';

const total=v=>/^(合计|总计|Grand Total)$/i.test(v);
const text=v=>typeof v==='string'&&v.trim()&&!/[|｜]/.test(v)&&!/^[-+]?\d+(?:\.\d+)?$/.test(v.trim());
const distinct=a=>new Set(a).size===a.length;
export function matrixHeadings(tab){
  if(tab.data.length<4||tab.data.slice(0,4).every(r=>r.every(str)))return tab;
  const width=tab.data[0].length;
  for(let h=Math.min(4,tab.data.length-2);h>=2;h--){
    const prefix=tab.data.slice(0,h);
    if(prefix.some((row,i)=>row.length!==width||tab.fx?.[i]?.some(Boolean)||
      row.some(x=>str(x)&&!text(x)&&(i===h-1||!/^(?:19|20|21)\d\d$/.test(str(x))))))continue;
    const last=prefix.at(-1);
    for(let n=1;n<=Math.min(3,width-2);n++){
      const rowNames=Array.from({length:n},(_,j)=>prefix.map(row=>str(row[j])).filter(Boolean));
      if(!rowNames.every(a=>a.length===1)||!prefix.every(row=>str(row[n]))||!last.slice(n).every(str))continue;
      const base=rowNames.flat(),head=[...base];
      if(!distinct(base))continue;
      let previous=[],valid=true;
      for(let j=n;j<width;j++){
        const parts=[];
        for(let level=0;level<h-1;level++){
          const here=str(prefix[level][j]);
          if(total(parts[0])){
            if(here&&!total(here))valid=false;
            continue;
          }
          if(here)parts.push(here);
          else if(previous[level]&&parts.every((v,k)=>v===previous[k]))parts.push(previous[level]);
          else valid=false;
        }
        head.push([...parts,str(last[j])].join('|'));
        previous=parts;
      }
      if(!valid||!distinct(head))continue;
      // A leading blank in a regular worksheet is not evidence of a
      // hierarchy. Require a repeated parent or a repeated metric.
      if(distinct(last.slice(n))&&distinct(head.slice(n).map(v=>v.split('|')[0])))continue;
      const out=withHeader(tab,physicalLine(tab,h-1));
      if(out.data[0].length!==head.length)continue;
      out.data[0]=head;
      return {...out,headerLevels:h};
    }
  }
  return tab;
}
