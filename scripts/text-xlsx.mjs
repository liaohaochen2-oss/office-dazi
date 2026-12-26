// Text-only Open XML workbook. No formula, link, macro or external resource
// is derived from a value. XML parts are staged in a private sibling directory.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {writeZip} from './zip.mjs';

const declaration='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006';
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const illegal=/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\p{Cs}]/u;
const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\r':'&#13;'};
const xml=text=>text.replace(/[&<>"\r]/g,ch=>entities[ch]);

const styles=`${declaration}<styleSheet xmlns="${main}">
<fonts count="2">
<font><sz val="11"/><color rgb="FF20394A"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="11"/><color rgb="FF15394E"/><name val="Microsoft YaHei"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFDCEFF9"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left/><right/><top/><bottom style="thin"><color rgb="FF99C7DE"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="49" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function column(n){
  let out='';
  while(n){
    n--;
    out=String.fromCharCode(65+n%26)+out;
    n=Math.floor(n/26);
  }
  return out;
}

// Leave room for the filter button. CJK glyphs take roughly two Latin
// character widths. Give wrapped rows room to display the original lines.
function measure(value,padding){
  const limit=48-padding;
  let width=0,longest=0,lines=1,cr=false;
  for(const c of value){
    if(c==='\n'||c==='\r'){
      if(c!=='\n'||!cr)lines++;
      width=0;
    }else{
      const advance=c==='\t'?4:c.codePointAt(0)>255?2:1;
      if(width+advance>limit){
        lines++;
        longest=limit;
        width=0;
      }
      width+=advance;
      longest=Math.max(longest,width);
    }
    cr=c==='\r';
    if(longest===limit&&lines>=24)break;
  }
  return {width:longest+padding,lines};
}
function prepare(sheets){
  assert(Array.isArray(sheets)&&sheets.length>=1&&sheets.length<=50,'请提供 1 到 50 张工作表。');
  const names=new Set();
  let total=0;
  return sheets.map((sheet,index)=>{
    const {name,rows}=sheet??{};
    assert(typeof name==='string'&&name.trim()&&name.length<=31&&!illegal.test(name)&&
      !/[\x00-\x1f\\/:*?\[\]]|^'|'$|^history$/i.test(name),'工作表名称无效，请检查名称长度与特殊字符。');
    const key=name.normalize('NFC').toUpperCase().toLowerCase();
    assert(!names.has(key),'工作表名称重复，请先区分名称。');
    names.add(key);
    assert(Array.isArray(rows)&&rows.length&&rows.length<=1048576,'需要非空且行数符合 Excel 限制的工作表。');
    let columns=0;
    for(const row of rows){
      assert(Array.isArray(row),'工作表需要二维文本数组。');
      columns=Math.max(columns,row.length);
    }
    assert(columns>0&&columns<=16384,'每张表需要 1 到 16384 列。');
    total+=rows.length*columns;
    assert(total<=500000,'总计超过 50 万个单元格，请分批导出。');
    const widths=Array(columns).fill(10),heights=new Uint16Array(rows.length);
    heights[0]=28;
    for(const [i,row] of rows.entries()){
      for(let j=0;j<row.length;j++){
        const value=row[j];
        if(typeof value!=='string'||value.length>32767||illegal.test(value))
          throw Error('第 '+(index+1)+' 张表的 '+column(j+1)+(i+1)+' 需要有效文本，最长 32767 个字符。');
        const {width,lines}=measure(value,i===0?6:3);
        widths[j]=Math.max(widths[j],width);
        if(lines>1)heights[i]=Math.max(heights[i],Math.min(409,lines*17+(i===0?8:3)));
      }
    }
    return {name,rows,widths,heights};
  });
}

// OOXML readers can decode a literal "_x000A_" into a control character.
// Separate the underscore and the escape-shaped suffix into adjacent plain
// text runs. Each run is a complete string and the rendered text is unchanged.
function inline(value){
  const text=xml(value);
  if(!/_x[\da-f]{4}_/i.test(text))return '<t xml:space="preserve">'+text+'</t>';
  const runs=text.replace(/_(?=x[\da-f]{4}_)/gi,'_</t></r><r><t xml:space="preserve">');
  return '<r><t xml:space="preserve">'+runs+'</t></r>';
}

async function worksheet(handle,{rows,widths,heights}){
  const labels=widths.map((_,i)=>column(i+1));
  const range='A1:'+labels.at(-1)+rows.length;
  let chunk=`${declaration}<worksheet xmlns="${main}"><dimension ref="${range}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="20"/><cols>`;
  async function flush(){
    await handle.writeFile(chunk,'utf8');
    chunk='';
  }
  for(let j=0;j<widths.length;j++){
    chunk+=`<col min="${j+1}" max="${j+1}" width="${widths[j]}" customWidth="1"/>`;
    if(chunk.length>=65536)await flush();
  }
  chunk+='</cols><sheetData>';
  for(const [i,row] of rows.entries()){
    const r=i+1;
    const height=heights[i]?` ht="${heights[i]}" customHeight="1"`:'';
    chunk+=`<row r="${r}"${height}>`;
    for(let j=0;j<labels.length;j++){
      const v=j<row.length?row[j]:'';
      chunk+=`<c r="${labels[j]}${r}" s="${i===0?2:1}" t="inlineStr"><is>${inline(v)}</is></c>`;
      if(chunk.length>=65536)await flush();
    }
    chunk+='</row>';
  }
  chunk+=`</sheetData><autoFilter ref="${range}"/></worksheet>`;
  await flush();
}

function parts(tables){
  const each=fn=>tables.map(({name},i)=>fn(i+1,name)).join('');
  const relationships=body=>`${declaration}<Relationships xmlns="${pkg}/relationships">${body}</Relationships>`;
  const link=(id,type,target)=>`<Relationship Id="rId${id}" Type="${rel}/${type}" Target="${target}"/>`;
  const override=(target,type)=>`<Override PartName="/xl/${target}" ContentType="${mime}${type}+xml"/>`;
  return [
    ['[Content_Types].xml',`${declaration}<Types xmlns="${pkg}/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${override('workbook.xml','sheet.main')}${override('styles.xml','styles')}
${each(n=>override('worksheets/sheet'+n+'.xml','worksheet'))}</Types>`],
    ['_rels/.rels',relationships(link(1,'officeDocument','xl/workbook.xml'))],
    ['xl/_rels/workbook.xml.rels',relationships(
      each(n=>link(n,'worksheet','worksheets/sheet'+n+'.xml'))+link(tables.length+1,'styles','styles.xml'))],
    ['xl/workbook.xml',`${declaration}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>`+
      each((n,name)=>`<sheet name="${xml(name)}" sheetId="${n}" r:id="rId${n}"/>`)+'</sheets></workbook>'],
    ['xl/styles.xml',styles],
    ...tables.map((table,i)=>['xl/worksheets/sheet'+(i+1)+'.xml',table])
  ];
}

export async function writeTextXlsx(destination,sheets){
  assert(typeof destination==='string'&&path.isAbsolute(destination)&&!destination.includes('\0'),'请提供完整的 XLSX 输出路径。');
  const prior=await fs.lstat(destination).catch(e=>{if(e.code!=='ENOENT')throw e;});
  assert(!prior,'XLSX 已存在，原文件未覆盖。');
  const tables=prepare(sheets);
  const stage=await fs.mkdtemp(path.join(path.dirname(destination),'.office-dazi-xlsx-'));
  try{
    const entries=[];
    for(const [name,content] of parts(tables)){
      const file=path.join(stage,entries.length+'.xml');
      const handle=await fs.open(file,'wx',0o600);
      try{
        if(typeof content==='string')await handle.writeFile(content,'utf8');
        else await worksheet(handle,content);
      }finally{await handle.close();}
      const {size,mtimeMs}=await fs.lstat(file);
      entries.push({name,file,size,mtimeMs});
    }
    // Do not expose an incomplete workbook while the XML is being packaged.
    // link publishes all bytes together and refuses a competing destination.
    const ready=path.join(stage,'ready.xlsx');
    const result=await writeZip(ready,entries);
    try{
      try{await fs.link(ready,destination);}
      catch(e){
        // Removable drives can lack hard links. Copy only the finished file,
        // with exclusive creation so a concurrent save can never be overwritten.
        if(!['ENOTSUP','EOPNOTSUPP','ENOSYS','EPERM','EXDEV'].includes(e.code))throw e;
        await fs.copyFile(ready,destination,fs.constants.COPYFILE_EXCL);
      }
    }catch(e){
      if(e.code==='EEXIST')throw Error('XLSX 已存在，原文件未覆盖。请换一个文件名。');
      throw e;
    }
    return result;
  }finally{await fs.rm(stage,{recursive:true,force:true,maxRetries:3});}
}
