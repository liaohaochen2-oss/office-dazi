// Read the calendar before converting Excel serial dates. Do not inflate cell
// data, or assume a corrupt or unsupported archive uses the Windows calendar.
import {inflateRawSync} from 'node:zlib';
import {posix} from 'node:path';

const part='xl/workbook.xml', MiB=1024*1024;
class CalendarError extends Error {}
function check(ok,why='文件结构损坏或不完整'){
  if(!ok)throw new CalendarError('无法确认 Excel 日期系统，'+why+'。请用表格软件另存为标准 XLSX 后重试。');
}

// Node 20 does not yet expose zlib.crc32.
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function crc32(data){
  let sum=-1;
  for(const b of data)sum=table[(sum^b)&255]^(sum>>>8);
  return (~sum)>>>0;
}

function workbookPart(b){
  const short=i=>b.readUInt16LE(i),long=i=>b.readUInt32LE(i);
  let end=-1;
  for(let i=b.length-22;i>=Math.max(0,b.length-22-65535);i--){
    if(long(i)!==0x06054b50||i+22+short(i+20)!==b.length)continue;
    check(end===-1,'压缩包目录有歧义');
    end=i;
  }
  check(end>=0,'未找到完整的 XLSX 压缩目录');
  const count=short(end+10),index=long(end+16);
  check(!long(end+4)&&count&&count!==65535&&short(end+8)===count&&index+long(end+12)===end,
    '压缩目录损坏，或使用了分卷或 ZIP64');
  let found,p=index;
  const offsets=new Set();
  for(let i=0;i<count;i++){
    check(p+46<=end&&long(p)===0x02014b50&&!short(p+34));
    const n=short(p+28),next=p+46+n+short(p+30)+short(p+32),local=long(p+42);
    check(n&&next<=end&&local+30<=index);
    const name=b.toString('latin1',p+46,p+46+n);
    check(!name.includes('\0'));
    if(posix.normalize(name.replaceAll('\\','/')).replace(/^\/+/,'').toLowerCase()===part){
      check(!found&&name===part,'工作簿配置路径重复或不规范');
      found={local,flags:short(p+8),method:short(p+10),crc:long(p+16),packed:long(p+20),size:long(p+24)};
    }
    check(!offsets.has(local),'压缩目录含重复文件位置');
    offsets.add(local);
    p=next;
  }
  check(p===end&&found,'工作簿配置缺失或压缩目录损坏');
  const {local,flags,method,crc,packed,size}=found;
  check((method===0||method===8)&&!(flags&~(method===8?0x080e:0x0808)),'工作簿配置已加密或压缩方式不受支持');
  check(size>0&&size<=8*MiB&&packed<=9*MiB,'工作簿配置为空或超过 8 MiB');
  let bound=index;
  for(const off of offsets)if(off>local&&off<bound)bound=off;
  check(long(local)===0x04034b50&&short(local+6)===flags&&short(local+8)===method);
  const name=local+30,start=name+short(local+26)+short(local+28),finish=start+packed;
  check(finish<=bound&&b.toString('latin1',name,name+short(local+26))===part);
  const matches=(at,blank)=>[crc,packed,size].every((val,i)=>{
    const actual=long(at+i*4);
    return actual===val||(blank&&actual===0);
  });
  check(matches(local+14,flags&8),'工作簿配置与压缩目录不一致');
  if(flags&8){
    check((finish+12<=bound&&matches(finish))||
      (finish+16<=bound&&long(finish)===0x08074b50&&matches(finish+4)),'工作簿配置校验记录损坏');
  }
  let data=b.subarray(start,finish);
  if(method===8){
    const out=inflateRawSync(data,{maxOutputLength:size,info:true});
    check(out.engine.bytesWritten===packed);
    data=out.buffer;
  }
  check(data.length===size&&crc32(data)===crc,'工作簿配置完整性校验失败');
  return data;
}

const main=new Set(['','http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main']);
const entities=new Map([['amp','&'],['lt','<'],['gt','>'],['quot','"'],['apos',"'"]]);
const valid=s=>!(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(s));
function unescapeXml(s,decode=true){
  // Scan incrementally: long formulas can contain many entity references.
  // No DTDs, recursive substitutions, external lookups or entity expansion.
  let start=0,result='';
  for(let at=s.indexOf('&');at>=0;at=s.indexOf('&',start)){
    const end=s.indexOf(';',at+1);
    check(end>at);
    const key=s.slice(at+1,end);
    let c=entities.get(key);
    if(c===undefined){
      check(/^#(?:\d+|x[a-fA-F\d]+)$/.test(key));
      const n=Number(key.slice(1).replace(/^x/,'0x'));
      check(n<=0x10ffff&&(n<0xd800||n>0xdfff));
      c=String.fromCodePoint(n);
      check(valid(c));
    }
    if(decode)result+=s.slice(start,at)+c;
    start=end+1;
  }
  if(decode)return result+s.slice(start);
}

// A small, namespace-aware XML reader. Match only a direct child of workbook,
// never comments, quoted attributes, extension content or processing instructions.
function calendar(data){
  const encoding=data[0]===255||data[1]===0?'utf-16le':data[0]===254||data[0]===0?'utf-16be':'utf-8';
  const xml=new TextDecoder(encoding,{fatal:true}).decode(data);
  check(valid(xml));
  const name=/[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy;
  const space=/[\t\n\r ]*/y;
  let i=0,root=false,seen=false,result='1900';
  const stack=[],base=Object.assign(Object.create(null),{'':'',xml:'http://www.w3.org/XML/1998/namespace'});
  function read(re){
    re.lastIndex=i;
    const m=re.exec(xml);
    check(m);
    i=re.lastIndex;
    return m[0];
  }
  function until(close){
    const end=xml.indexOf(close,i);
    check(end>=0);
    const text=xml.slice(i,end);
    i=end+close.length;
    return text;
  }
  while(i<xml.length){
    if(xml[i]!=='<'){
      const end=xml.indexOf('<',i),text=xml.slice(i,end<0?xml.length:end);
      check(stack.length?!text.includes(']]>'):!/[^\t\r\n ]/.test(text));
      unescapeXml(text,false);
      i+=text.length;
      continue;
    }
    if(xml.startsWith('<!--',i)){
      i+=4;
      check(!/--|-$/.test(until('-->')));
      continue;
    }
    if(xml.startsWith('<![CDATA[',i)){
      check(stack.length);
      i+=9;
      until(']]>');
      continue;
    }
    if(xml.startsWith('<?',i)){
      const start=i;
      i+=2;
      const target=read(name),body=until('?>');
      check(!body||/^[\t\n\r ]/.test(body));
      if(target.toLowerCase()==='xml'){
        check(!start&&target==='xml');
        const m=/^\s+version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])([\w.-]+)\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\4)?\s*$/.exec(body);
        const declared=m?.[3]?.toLowerCase();
        check(m&&(!declared||declared===encoding||(declared==='utf-16'&&encoding.startsWith('utf-16'))),'工作簿配置编码不明确');
      }
      continue;
    }
    i++;
    if(xml[i]==='/'){
      i++;
      check(read(name)===stack.pop()?.tag);
      read(space);
      check(xml[i++]==='>');
      continue;
    }
    check(xml[i]!=='!'&&stack.length<128,'工作簿配置包含不支持的声明或嵌套过深');
    const tag=read(name),attrs=new Map();
    const inherited=stack.at(-1)?.ns??base;
    let ns=inherited;
    for(;;){
      const gap=read(space);
      if(xml[i]==='>'||xml[i]==='/')break;
      check(gap&&attrs.size<512);
      const key=read(name);
      check(!attrs.has(key),'工作簿配置中有重复属性');
      read(space);
      check(xml[i++]==='=');
      read(space);
      const quote=xml[i++];
      check(quote==='"'||quote==="'");
      const raw=until(quote);
      check(!raw.includes('<'));
      const val=unescapeXml(raw);
      attrs.set(key,val);
      if(key==='xmlns'||key.startsWith('xmlns:')){
        const prefix=key.slice(6);
        check((!prefix||val)&&prefix!=='xmlns'&&val!=='http://www.w3.org/2000/xmlns/'&&
          (prefix==='xml')===(val===base.xml));
        if(ns===inherited)ns=Object.create(inherited);
        ns[prefix]=val;
      }
    }
    const colon=tag.indexOf(':'),local=tag.slice(colon+1),prefix=colon===-1?'':tag.slice(0,colon),uri=ns[prefix];
    check(uri!==undefined);
    const expanded=new Map();
    for(const key of attrs.keys()){
      const n=key.indexOf(':');
      if(n<0||key.startsWith('xmlns:'))continue;
      const scope=ns[key.slice(0,n)],attr=key.slice(n+1);
      const used=expanded.get(scope)??new Set();
      check(scope&&!used.has(attr),'工作簿配置中有重复属性或未声明的命名空间');
      used.add(attr);
      expanded.set(scope,used);
    }
    // Excel also emits x15:workbookPr inside extLst. This extension belongs
    // to a different namespace and is unrelated to the workbook calendar.
    if(!stack.length){
      check(!root&&local==='workbook'&&main.has(uri),'未找到唯一且有效的工作簿根元素');
      root=true;
    }else if(/^workbookPr$/i.test(local)&&(stack.length===1||main.has(uri))){
      check(local==='workbookPr'&&stack.length===1&&uri===stack[0].uri&&!seen,'工作簿属性重复、位置不明或命名空间不一致');
      seen=true;
      for(const key of attrs.keys()){
        if(!key.startsWith('xmlns:')&&/(^|:)date1904$/i.test(key))check(key==='date1904','日期系统属性有歧义');
      }
      const value=attrs.get('date1904')??'0';
      check(['true','1','false','0'].includes(value),'日期系统 date1904 的值无效');
      if(value==='1'||value==='true')result='1904';
    }
    if(xml[i]==='/')i++;
    else stack.push({tag,ns,uri});
    check(xml[i++]==='>');
  }
  check(root&&!stack.length);
  return result;
}

export function workbookCalendar(bytes){
  try{
    const b=ArrayBuffer.isView(bytes)?Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength):Buffer.from(bytes);
    return calendar(workbookPart(b));
  }catch(e){
    if(e instanceof CalendarError)throw e;
    check(false);
  }
}
