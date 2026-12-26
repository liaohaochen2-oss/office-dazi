import assert from 'node:assert/strict';

// The business reader converts only Excel cells with a full calendar date.
// Cleaning uses a separate reader with raw values until the user opts in.
const calendarIds=new Map([[14,'day'],[15,'day'],[30,'day'],[31,'day'],[22,'time']]);
const separators=/^[年月日时分秒./,，:\s-]*$/u;
const bad='无法确认 Excel 日期格式，请在副本中将日期改为 YYYY-MM-DD 文本再试';

export function classifyFormat(code){
  if(typeof code!=='string'||!code||code.length>512)return;
  const format=code.trim().toLowerCase().replace(/;@$/,'')
    .replace(/^\[\$-(?:[0-9a-f]{3,4}|[a-z]{2,3}-[a-z]{2})\]/,'');
  const tokens=[];
  for(let i=0;i<format.length;){
    const c=format[i];
    if(c==='"'){
      const end=format.indexOf('"',i+1);
      if(end<0||!separators.test(format.slice(i+1,end)))return;
      i=end+1;
    }else if(c==='\\'){
      if(++i>=format.length||!separators.test(format[i]))return;
      i++;
    }else if(separators.test(c))i++;
    else{
      const token=/^(?:y+|m+|d+|h+|s+|am\/pm|a\/p|0+)/.exec(format.slice(i))?.[0];
      if(!token)return;
      tokens.push(token);i+=token.length;
    }
  }
  if(!['ymd','mdy','dmy'].includes(tokens.slice(0,3).map(s=>s[0]).join(''))||
     !tokens.slice(0,3).every(s=>/^(?:yy|yyyy|m{1,4}|dd?)$/.test(s)))return;
  if(tokens.length===3)return 'day';
  if(/^(hh?)( mm?)?( ss?( 0{1,3})?)?( am\/pm| a\/p)?$/.test(tokens.slice(3).join(' ')))return 'time';
}

export function calendarText(value,calendar,kind){
  assert(['1900','1904'].includes(calendar),bad);
  const old=calendar==='1900',days=Math.floor(value);
  assert(Number.isFinite(value)&&days>=(old?1:0)&&days<=(old?2958465:2957003),
    '日期序号超出工作簿日历范围');
  assert(!(old&&days===60),'1900 年没有 2 月 29 日，请核实日期序号 60');
  // Do not roll a late-night timestamp into tomorrow or discard a hidden
  // fraction. Excel exports decimal days with a small representation error.
  const fraction=(value-days)*86400000,ms=Math.round(fraction);
  assert(ms<86400000&&Math.abs(ms-fraction)<=0.1&&(!fraction||ms),
    '日期含无法精确保留的时间，请在副本中改为日期和时间文本');
  const base=old?Date.UTC(1899,11,days<60?31:30):Date.UTC(1904,0,1);
  const text=new Date(base+days*86400000+ms).toISOString();
  if(!ms&&kind==='day')return text.slice(0,10);
  return text.slice(0,ms%1000?23:19).replace('T',' ');
}

// A clock, a duration or a partial date is not a monetary amount. Leave the
// value untouched and retain a per-cell marker for tools that accept money.
const partialIds=new Set([16,17,18,19,20,21,27,28,29,32,33,34,35,36,45,46,47,50,51,52,53,54,55,56,57,58]);
export function temporalFormat(code){
  if(typeof code!=='string'||!code||code.length>512)return false;
  const plain=code.toLowerCase().replace(/"[^"]*"|[\\_*]./g,'');
  if(/\[(?:h{1,2}|m{1,2}|s{1,2}|\$-(?:f400|f800|sysdate|systime))\]/.test(plain))return true;
  return /[ymdhs]/.test(plain.replace(/\[[^\]]*\]/g,''));
}
// Excel scales a numeric display only for an unescaped percent sign.
// Ignore quoted units, currency/locale tags, padding and the text section.
// A mixed numeric mask is treated conservatively as a rate, even at zero.
export function percentageFormat(code){
  if(typeof code!=='string'||!code)return false;
  let quoted=false,section=0;
  for(let i=0;i<code.length;i++){
    const c=code[i];
    if(c==='\\'){i++;continue;}
    if(c==='"'){quoted=!quoted;continue;}
    if(quoted)continue;
    if(c==='_'||c==='*'){i++;continue;}
    if(c==='['){
      const end=code.indexOf(']',i+1);
      if(end<0)return false;
      i=end;continue;
    }
    if(c===';'&&++section===3)break;
    if(c==='%')return true;
  }
  return false;
}

// Only explicit hour/minute formats identify a time of day. Bracketed
// hours are elapsed time, even when their value happens to be under a day.
const clockIds=new Set([18,19,20,21,32,33]);
export function timeOfDayFormat(code){
  if(typeof code!=='string'||code.length>512)return false;
  const plain=code.trim().toLowerCase().replace(/;@$/,'')
    .replace(/^\[\$-(?:[0-9a-f]{3,4}|[a-z]{2,3}-[a-z]{2})\]/,'')
    .replace(/"([时分秒：:])"|\\([时分秒：:])/g,'$1$2')
    .replace(/[时：]/g,':').replace(/分(?=s)/g,':').replace(/[分秒]$/,'');
  return /^hh?:mm?(?::ss?(?:\.0{1,3})?)?(?:\s*(?:am\/pm|a\/p))?$/.test(plain);
}

function stylesOf(styles,capture){
  const codes=new Map();
  for(const {id,formatCode} of styles?.numberFormats||[]){
    const kind=capture&&percentageFormat(formatCode)?{percentage:formatCode}:
      classifyFormat(formatCode)??(capture&&temporalFormat(formatCode)?
        (timeOfDayFormat(formatCode)?'clock':'partial'):undefined);
    codes.set(id,codes.has(id)?undefined:kind);
  }
  return (styles?.cellXfs||[]).map(style=>{
    if(style.applyNumberFormat===false)return;
    const id=style.numFmtId;
    if(capture&&(id===9||id===10))return {percentage:id===9?'0%':'0.00%'};
    if(codes.has(id))return id>=164||calendarIds.has(id)||partialIds.has(id)?codes.get(id):undefined;
    if(capture&&clockIds.has(id))return 'clock';
    return calendarIds.get(id)??(capture&&partialIds.has(id)?'partial':undefined);
  });
}

function columnIndex(address){
  let col=0;
  for(const c of address){
    const code=c.charCodeAt(0);
    if(code<65||code>90)break;
    col=col*26+code-64;
  }
  return col-1;
}

// Cleaning is intentionally independent of date conversion. For instance,
// a serial 60 in the 1900 calendar must remain a number for review and must
// not stop collection of format evidence from later cells.
export function captureCleaningStyles(sheets,proto,calendar){
  const kinds=stylesOf(proto.styles,true);
  const codes=new Map((proto.styles?.numberFormats??[]).map(f=>[f.id,f.formatCode]));
  const styles=(proto.styles?.cellXfs??[]).map(({numFmtId:id,applyNumberFormat},i)=>{
    if(!id||applyNumberFormat===false)return;
    const type=kinds[i];
    const kind=type?.percentage?'percentage':type==='partial'||type==='clock'?'partial':
      type==='day'||type==='time'?'date':undefined;
    // Ignore unrelated formatting such as a border. Share one immutable
    // descriptor across every numeric cell with this number format.
    return Object.freeze({key:codes.get(id)??id,kind});
  });
  const pages=styles.some(Boolean)?new Map(proto.sheets.map(p=>[p.name,p])):null;
  for(const sheet of sheets){
    const evidence=new Map();
    sheet.cleanCalendar=calendar;
    // Absolute coordinates survive withHeader cropping both rows and columns.
    sheet.cleanStyle=(line,column)=>Number.isInteger(line)&&Number.isInteger(column)&&
      line>=1&&line<=1048576&&column>=1&&column<=16384?
      evidence.get((line-1)*16384+column-1):undefined;
    if(!pages)continue;
    const page=pages.get(sheet.name);
    assert(page?.rows,'无法读取工作表「'+sheet.name+'」的原始数字格式');
    for(const row of page.rows){
      const i=row.index-sheet.start;
      if(!sheet.data[i])continue;
      for(const cell of row.cells){
        const style=styles[cell.styleIndex??0];
        if(!style||cell.formula||(cell.dataType!==0&&cell.dataType!==5))continue;
        const col=columnIndex(cell.address),j=col-sheet.offset;
        if(typeof sheet.data[i][j]!=='number'||sheet.fx?.[i]?.[j])continue;
        assert(cell.address.replace(/^[A-Z]+/,'')===String(row.index),
          '工作表「'+sheet.name+'」数字格式位置与原行号不一致，请另存为新的 XLSX 再清洗');
        evidence.set((row.index-1)*16384+col,style);
      }
    }
  }
}

// Bulk styles preserve the built-in format IDs that range.numberFormat omits.
// Physical A1 coordinates also handle sparse rows and non-A1 used ranges.
export function applyCalendar(sheets,proto,calendar,{capture=false}={}){
  const styles=stylesOf(proto.styles,capture);
  if(!styles.some(Boolean))return;
  const byName=new Map(proto.sheets.map(page=>[page.name,page]));
  for(const sheet of sheets){
    const page=byName.get(sheet.name);
    assert(page?.rows,bad);
    const native=capture?new Map():null;
    const partial=new Map(),rates=new Map(),formulaUnits=new Map();
    let count=0,timed=0;
    outer:for(const row of page.rows){
      const i=row.index-sheet.start;
      if(!sheet.data[i])continue;
      for(const cell of row.cells){
        const kind=styles[cell.styleIndex??0];
        // Excel can omit t or write t="n". Both are numeric, but the
        // import engine assigns them different data-type codes.
        if(!kind)continue;
        const j=columnIndex(cell.address)-sheet.offset;
        // Allowed same-row arithmetic in a finished sample may yield the
        // requested raw value while Excel actually displays a rate or time.
        if(cell.formula||sheet.fx?.[i]?.[j]){
          if(capture&&j>=0&&sheet.fx?.[i]?.[j])
            formulaUnits.set(i*16384+j,kind.percentage?'percentage':kind==='day'||kind==='time'?'date':kind);
          continue;
        }
        if(![0,5].includes(cell.dataType))continue;
        const value=sheet.data[i][j];
        if(typeof value!=='number'||sheet.fx?.[i]?.[j])continue;
        if(kind.percentage){
          rates.set(i*16384+j,kind.percentage);
          continue;
        }
        if(kind==='partial'||kind==='clock'){
          partial.set(i*16384+j,kind);
          continue;
        }
        try{
          assert(String(cell.value??'').trim()&&Number(cell.value)===value&&cell.address.replace(/^[A-Z]+/,'')===String(row.index),bad);
          const text=calendarText(value,calendar,kind);
          if(native){
            // New XLSX workbooks use the 1900 system. Retain the original
            // numeric precision and make a previously hidden time visible.
            const serial=value+(calendar==='1904'?1462:0);
            const format=text.length===10?'yyyy-mm-dd':text.length===19?'yyyy-mm-dd hh:mm:ss':'yyyy-mm-dd hh:mm:ss.000';
            native.set(i*16384+j,{serial,format});
          }
          sheet.data[i][j]=text;
          if(text.length>10)timed++;
          count++;
        }catch(e){
          // A bad date on a different, unselected tab must not block use.
          sheet.dateIssue='工作表「'+sheet.name+'」'+cell.address+' 日期异常，'+e.message+'。请核对原表后在副本中修正。';
          break outer;
        }
      }
    }
    if(formulaUnits.size)sheet.formulaUnit=(i,j)=>formulaUnits.get(i*16384+j);
    if(rates.size){
      // Range.numberFormat is sometimes empty for built-in formats 9/10.
      const original=sheet.formatAt;
      sheet.formatAt=(i,j)=>rates.get(i*16384+j)??original?.(i,j);
      sheet.isPercentage=(i,j)=>rates.has(i*16384+j);
      sheet.percentages=rates.size;
      sheet.rateColumns=(after=-1)=>{
        const columns=new Map();
        for(const key of rates.keys()){
          if(Math.floor(key/16384)<=after)continue;
          const col=key%16384;
          columns.set(col,(columns.get(col)||0)+1);
        }
        return columns;
      };
    }
    if(count||partial.size){
      sheet.nativeDates={calendar,count,timed,...(partial.size?{partial:partial.size}:{})};
      if(native){
        if(partial.size)sheet.isClock=(i,j)=>partial.get(i*16384+j)==='clock';
        sheet.nativeAt=(i,j)=>native.get(i*16384+j);
        sheet.isTemporal=(i,j)=>native.has(i*16384+j)||partial.has(i*16384+j);
      }
    }
  }
}
