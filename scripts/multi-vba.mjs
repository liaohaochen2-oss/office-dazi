// A static reader for standard XLSM packages. Only the VBA directory and the
// source portions declared by its MODULEOFFSET records are decompressed.
// No Office process, p-code, project references, or external links are used.
import {inflateRawSync} from 'node:zlib';
import {posix} from 'node:path';

const MiB=1024*1024,limit=2*MiB;
function check(ok,msg='VBA 项目格式不完整、损坏或不受支持'){
  if(!ok)throw Error(msg+'，已停止读取。请提供可读的标准 XLSM 或单独导出的 BAS 源文件。');
}
function reader(b){
  function get(i,n){
    check(i>=0&&i+n<=b.length);
    return n===2?b.readUInt16LE(i):b.readUInt32LE(i);
  }
  return {u16:i=>get(i,2),u32:i=>get(i,4)};
}
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function projectPart(b){
  const {u16,u32}=reader(b);
  let end=-1;
  for(let i=b.length-22;i>=Math.max(0,b.length-22-65535);i--){
    if(u32(i)!==0x06054b50||i+22+u16(i+20)!==b.length)continue;
    check(end<0);
    end=i;
  }
  check(end>=0,'XLSM 已加密或不是普通 ZIP 工作簿');
  const count=u16(end+10),index=u32(end+16);
  check(!u32(end+4)&&count&&count!==65535&&u16(end+8)===count&&index+u32(end+12)===end);
  let p=index,found;
  const offsets=new Set();
  for(let i=0;i<count;i++){
    check(p+46<=end&&u32(p)===0x02014b50&&!u16(p+34));
    const n=u16(p+28),next=p+46+n+u16(p+30)+u16(p+32),off=u32(p+42);
    check(n&&next<=end&&off+30<=index&&!offsets.has(off));
    offsets.add(off);
    const name=b.toString('latin1',p+46,p+46+n);
    check(!name.includes('\0'));
    if(posix.basename(name.replaceAll('\\','/')).toLowerCase()==='vbaproject.bin'){
      check(!found&&name.toLowerCase()==='xl/vbaproject.bin','工作簿含重复或非标准的 VBA 项目');
      found={name,off,flags:u16(p+8),method:u16(p+10),crc:u32(p+16),packed:u32(p+20),size:u32(p+24)};
    }
    p=next;
  }
  check(p===end&&found,'未找到唯一的 xl/vbaProject.bin');
  const {name,off,flags,method,crc,packed,size}=found;
  check([0,8].includes(method)&&!(flags&~(method===8?0x080e:0x0808)),'VBA 项目已加密或压缩方式不受支持');
  check(size&&size<=16*MiB&&packed<=17*MiB,'VBA 项目为空或超过 16 MiB');
  check(u32(off)===0x04034b50&&u16(off+6)===flags&&u16(off+8)===method);
  const start=off+30+u16(off+26)+u16(off+28),finish=start+packed;
  check(finish<=index&&b.toString('latin1',off+30,off+30+u16(off+26))===name);
  for(const location of offsets)check(location<=off||location>=finish);
  check([crc,packed,size].every((v,i)=>u32(off+14+i*4)===v||((flags&8)&&!u32(off+14+i*4))));
  let data=b.subarray(start,finish);
  if(method===8){
    const out=inflateRawSync(data,{maxOutputLength:size,info:true});
    check(out.engine.bytesWritten===packed);
    data=out.buffer;
  }
  let sum=-1;
  for(const v of data)sum=(sum>>>8)^table[(sum^v)&255];
  check(data.length===size&&((~sum)>>>0)===crc,'VBA 项目的长度或校验码不符');
  return data;
}

// MS-CFB, versions 3 and 4. All chain traversals are bounded and exclusive.
const END=0xfffffffe,FREE=0xffffffff;
function compound(b){
  const {u16,u32}=reader(b);
  check(b.subarray(0,8).toString('hex')==='d0cf11e0a1b11ae1'&&u16(28)===0xfffe);
  const version=u16(26),shift=u16(30),size=1<<shift;
  check((version===3&&shift===9||version===4&&shift===12)&&u16(32)===6&&u32(56)===4096&&b.length%size===0);
  const count=b.length/size-1,used=new Set(),miniUsed=new Set();
  function take(i){
    check(i<count&&!used.has(i),'VBA 文件扇区越界、重复或成环');
    used.add(i);
    return b.subarray((i+1)*size,(i+2)*size);
  }
  function ids(block){
    return Array.from({length:block.length/4},(_,i)=>block.readUInt32LE(4*i));
  }
  const fatN=u32(44),difN=u32(72),miniN=u32(64);
  check(fatN&&fatN<=count&&difN<=count&&miniN<=count);
  const fatIds=ids(b.subarray(76,512));
  let dif=u32(68);
  for(let i=0;i<difN;i++){
    const a=ids(take(dif));
    dif=a.pop();
    fatIds.push(...a);
  }
  check(!difN||dif===END);
  const fat=[];
  for(const i of fatIds)if(i!==FREE)fat.push(...ids(take(i)));
  check(fat.length===fatN*(size/4)&&fat.length>=count);
  function chain(start,len,mini=false){
    const unit=mini?64:size,next=mini?miniFat:fat,blocks=[];
    check(len===null||len<=b.length);
    for(let i=start;i!==END;i=next[i]){
      check(i<next.length&&(len===null||blocks.length*unit<len));
      if(mini){
        check(!miniUsed.has(i)&&(i+1)*unit<=pool.length);
        miniUsed.add(i);
        blocks.push(pool.subarray(i*unit,(i+1)*unit));
      }else blocks.push(take(i));
    }
    check(len===null||blocks.length===Math.ceil(len/unit));
    return Buffer.concat(blocks,len??undefined);
  }
  const dirs=chain(u32(48),version===3?null:u32(40)*size);
  check(dirs.length&&dirs.length<=4*MiB);
  const {u16:short,u32:long}=reader(dirs);
  const visited=new Set();
  function entry(id){
    const p=id*128;
    check(p+128<=dirs.length&&!visited.has(id));
    visited.add(id);
    const n=short(p+64),type=dirs[p+66];
    check(n>=4&&n<=64&&n%2===0&&short(p+n-2)===0&&[1,2,5].includes(type));
    const name=dirs.toString('utf16le',p,p+n-2).toUpperCase();
    check(!/[\x00/\\]/.test(name)&&(!long(p+124)||version===3));
    return {name,type,left:long(p+68),right:long(p+72),child:long(p+76),start:long(p+116),size:long(p+120)};
  }
  function children(parent){
    const out=new Map(),pending=[parent.child];
    while(pending.length){
      const id=pending.pop();
      if(id===FREE)continue;
      const e=entry(id);
      check(!out.has(e.name)&&e.type!==5);
      out.set(e.name,e);
      pending.push(e.left,e.right);
    }
    return out;
  }
  const root=entry(0);
  check(root.type===5);
  const vba=children(root).get('VBA');
  check(vba?.type===1,'未找到可读的 VBA 存储区');
  const entries=children(vba);
  const miniFat=miniN?ids(chain(u32(60),miniN*size)):[],pool=chain(root.start,root.size);
  function read(name){
    const e=entries.get(name.toUpperCase());
    check(e?.type===2&&e.size,'VBA 目录列出的模块缺失或不可读');
    return chain(e.start,e.size,e.size<4096);
  }
  return {read,names:[...entries.keys()]};
}

// MS-OVBA compressed container. Copy tokens may overlap their source.
function decompress(data,budget){
  check(data[0]===1,'VBA 模块没有可读的压缩源码');
  const chunks=[];
  let at=1;
  while(at<data.length){
    check(at+2<=data.length&&chunks.length<1024);
    const h=data.readUInt16LE(at),end=at+3+(h&4095);
    check((h&0x7000)===0x3000&&end<=data.length);
    at+=2;
    const block=Buffer.alloc(4096);
    let n=0;
    if(!(h&0x8000)){
      check(end-at===4096);
      data.copy(block,0,at,end);
      n=4096;
      at=end;
    }else while(at<end){
      const flags=data[at++];
      check(at<end);
      for(let bit=0;bit<8&&at<end;bit++){
        check(n<4096);
        if(!(flags&(1<<bit)))block[n++]=data[at++];
        else{
          check(at+2<=end);
          const token=data.readUInt16LE(at),bits=Math.max(4,Math.ceil(Math.log2(n)));
          at+=2;
          const back=1+(token>>>(16-bits)),len=3+(token&(0xffff>>>bits));
          check(back<=n&&n+len<=4096);
          for(let k=0;k<len;k++){block[n]=block[n-back];n++;}
        }
      }
    }
    budget.left-=n;
    check(budget.left>=0&&n,'VBA 项目源码和目录超出 2 MiB 或压缩块为空');
    chunks.push(Buffer.from(block.subarray(0,n)));
  }
  return Buffer.concat(chunks);
}

function directory(data){
  const {u16,u32}=reader(data);
  let at=0;
  function record(tag,expected){
    const len=u32(at+2);
    check(u16(at)===tag&&at+6+len<=data.length&&(expected===undefined||len===expected));
    at+=6+len;
    return data.subarray(at-len,at);
  }
  record(1,4);
  if(u16(at)===0x4a)record(0x4a,4);
  record(2,4);
  record(0x14,4);
  const codePage=record(3,2).readUInt16LE();
  const enc=({65001:'utf-8',936:'gb18030',950:'big5',932:'shift_jis',949:'euc-kr',10000:'macintosh'})[codePage]??
    (codePage>=1250&&codePage<=1258?'windows-'+codePage:null);
  check(enc,'VBA 源码字符集不受支持');
  const decode=b=>new TextDecoder(enc,{fatal:true}).decode(b);
  // Reference records have several non-TLV variants. Locate the unique
  // PROJECTMODULES / PROJECTCOOKIE boundary, then parse every module record
  // through the directory terminator. Never search binary streams for code.
  const boundary=[];
  for(let p=at;p+16<=data.length;p++){
    if(u16(p)===15&&u32(p+2)===2&&u16(p+8)===19&&u32(p+10)===2)boundary.push(p);
  }
  check(boundary.length===1,'VBA 模块目录存在歧义或不可读');
  at=boundary[0];
  const total=record(15,2).readUInt16LE();
  check(total>0&&total<=128,'VBA 项目为空或模块超过 128 个');
  record(19,2);
  const modules=[];
  for(let i=0;i<total;i++){
    record(0x19);
    if(u16(at)===0x47)record(0x47);
    const ansi=record(0x1a),wide=record(0x32);
    check(wide.length%2===0);
    const name=wide.length?wide.toString('utf16le'):decode(ansi);
    check(name&&!/[\x00-\x1f/\\]/.test(name));
    record(0x1c);
    record(0x48);
    const offset=record(0x31,4).readUInt32LE();
    record(0x1e,4);
    record(0x2c,2);
    record(u16(at)===0x21?0x21:0x22,0);
    if(u16(at)===0x25)record(0x25,0);
    if(u16(at)===0x28)record(0x28,0);
    record(0x2b,0);
    modules.push({name,offset});
  }
  record(0x10,0);
  check(at===data.length);
  return {decode,modules};
}

export function vbaModules(bytes){
  try{
    const {read,names}=compound(projectPart(bytes)),budget={left:limit};
    const {decode,modules}=directory(decompress(read('dir'),budget));
    const listed=new Set(modules.map(m=>m.name.toUpperCase()));
    check(listed.size===modules.length&&names.every(n=>listed.has(n)||/^(DIR|_VBA_PROJECT|__SRP_\d+)$/.test(n)),
      'VBA 存储区与代码模块清单不一致');
    return modules.map(({name,offset})=>{
      const stream=read(name);
      check(offset<stream.length,'VBA 模块缺少可读源代码');
      const data=decompress(stream.subarray(offset),budget);
      return {name,code:decode(data)};
    });
  }catch(e){
    if(e.message?.includes('已停止读取'))throw e;
    throw Error('XLSM 的 VBA 项目或源码无法完整读取，请导出可读的 BAS 源文件。',{cause:e});
  }
}
