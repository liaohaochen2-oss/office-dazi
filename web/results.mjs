// Shared with the desktop service. Inspect only the relative artifact name,
// never open individual files or infer that a file has been checked.
const normalized=value=>String(value??'').normalize('NFKC').toLowerCase().replaceAll('\\','/');
const review=/^(?:待复核|差异清单|异常清单|已跳过|已排除|体检清单|材料审核|缺件清单|错误清单)(?:[._-]|$)/;
const evidence=/^(?:核对明细|核查明细|核验|核查|参照核对|字段对照|收件计划|归档清单|生成清单|内部核验|成品核对|独立验证|执行记录|执行方案|处理记录|材料清单|提取记录|分析结果|学习报告|文件清单|补列说明|对比说明|打开结果)/;
const tracked=/^(?:跟进清单|待办清单|任务台账|任务报告|催交草稿|提醒草稿|跟踪记录|跟踪清单|字段提取)/;
const ruleFile=/^(?:流程|规则|记忆|执行规则|本次方案|skill\.md$)|\.(?:py|mjs|js|sh|ps1|bat|cmd)$/;
const report=/^(?:工作汇报|汇报演示|经营看板|群消息草稿|经营汇报|岗位汇报|对账报告|报告)(?:[._-]|$)/;
const detail=/^(?:处理结果|合并明细|清洗结果|输出结果|补列结果|对账结果|变化清单|模板填报|订单明细|关联核对|右表明细)(?:[._-]|$)/;

function describe(name,cmd){
  const parts=normalized(name).split('/');
  const file=parts.pop();
  // A store or an archived document may itself be named “工作汇报”.
  if(parts.includes('待复核'))return ['待复核','含未核实的原件或个人资料，请核对归属和授权后再分享。'];
  if(parts.some(x=>['示例原表','原表','归档','原件','输入副本'].includes(x))||/^(?:示例输入|原始输入|原表|示例原表)\./.test(file))
    return ['原表','原表或原件副本可能含个人信息和隐藏内容，未经核验请勿分享。'];
  if(parts.includes('分表'))return ['分表','分表包含业务明细，请核对每份分表和接收人，避免跨组分享。'];
  if(review.test(file))return ['待复核','含待复核记录或异常明细，核验前请勿分享。'];
  if(/^(?:修改明细|单元格变化)\./.test(file))
    return ['内部资料','含修改前的原值和修改后的明细，可能暴露个人信息，未经核验请勿分享。'];
  if(cmd==='index'||/\.(?:sqlite3?|db)$/.test(file)||file.startsWith('索引报告'))
    return ['内部资料','索引和资料库可能包含原文、文件名及路径，限内部核验，请勿直接分享。'];
  if(cmd==='export-skill'||ruleFile.test(file)||parts.some(x=>['规则库','规则'].includes(x)))
    return ['内部资料','规则、脚本或样例可能包含内部字段和处理逻辑，未经核验请勿分享。'];
  if(tracked.test(file))return ['内部资料','含跟进事项、负责人或资料提取结果，请核实个人信息和接收范围后再分享。'];
  if(evidence.test(file)||file.endsWith('.json'))
    return ['内部资料','核验记录可能包含内部路径、原行号和业务信息，请勿直接分享。'];
  if(/^脱敏(?:表|结果|副本)/.test(file)||cmd==='mask'&&/\.(csv|xlsx|tsv)$/.test(file))
    return ['脱敏','脱敏后仍可能识别个人，请逐列核验，确认无敏感信息后再分享。'];
  if(report.test(file)||cmd==='report'&&/\.(?:docx|pptx|pdf)$/.test(file))
    return ['汇报','汇报可能含经营数据，请核验统计口径及接收范围后再分享。'];
  if(detail.test(file)||/\.(?:csv|xlsx|tsv|docx|pdf)$/.test(file))
    return ['明细','可能含个人或业务明细，未经核验请勿分享。'];
  return ['其他',''];
}

export function resultKind(name,cmd){return describe(name,cmd)[0];}
export function resultWarning(name,cmd){return describe(name,cmd)[1];}

export function matchResults(files,{text='',kind=''}={},cmd){
  const words=normalized(text).trim().split(/\s+/u).filter(Boolean);
  return files.filter(({name})=>{
    if(kind==='仅 CSV / TSV'?!textTable(name):kind&&resultKind(name,cmd)!==kind)return false;
    if(!words.length)return true;
    const path=normalized(name);
    return words.every(word=>path.includes(word));
  });
}

// Validate the same relative names that will appear inside the ZIP. This check
// supplements the server's fresh file stats and the archive writer's checks.
const illegal=/[\\:*?"<>|\p{Cc}\p{Cs}]/u;
const device=/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const folded=s=>s.normalize('NFC').toUpperCase().toLowerCase();
const encoder=new TextEncoder();
export function validateBundle(files){
  if(!Array.isArray(files)||files.length===0)throw Error('请至少选择一个结果文件');
  if(files.length>1000)throw Error('一次最多打包 1000 个文件，请分批下载');
  const root=new Map();
  let bytes=0;
  for(const file of files){
    const {name,size,mtimeMs}=file??{};
    if(typeof name!=='string'||!name.startsWith('产物/'))throw Error('请选择当前任务产物目录内的文件');
    if(!Number.isSafeInteger(size)||size<0)throw Error('文件大小无效，请刷新任务后重试');
    if(!Number.isFinite(mtimeMs))throw Error('文件修改时间无效，请刷新任务后重试');
    bytes+=size;
    if(bytes>256*1024*1024)throw Error('所选文件合计超过 256 MiB，请分批下载');
    const relative=name.slice('产物/'.length);
    if(encoder.encode(relative).length>65535)throw Error('文件相对路径过长，请缩短后再下载');
    const parts=relative.split('/');
    let folder=root;
    for(const [index,part] of parts.entries()){
      if(!part||part.length>220||/^[.@$-]|^~\$/.test(part)||part.trim()!==part||part.endsWith('.')||illegal.test(part)||device.test(part))
        throw Error('结果文件名或路径不合法，请检查目录和文件名');
      const key=folded(part),last=index===parts.length-1;
      let entry=folder.get(key);
      if(entry){
        if(last&&!entry.children)throw Error('所选文件重名或重复，包含大小写或 Unicode 写法相同的名称，请分别下载');
        if(last||!entry.children)throw Error('文件名与文件夹路径冲突，请分别下载');
        if(entry.name!==part)throw Error('文件夹名称仅大小写或 Unicode 写法不同，请分别下载');
      }else{
        entry={name:part,children:last?null:new Map()};
        folder.set(key,entry);
      }
      folder=entry.children;
    }
  }
  return bytes;
}

export const textTable=name=>/\.(csv|tsv)$/i.test(name);
export function validateCollection(files){
  const total=validateBundle(files);
  if(files.some(f=>!textTable(f.name)))throw Error('合成 Excel 仅支持 CSV 和 TSV。请清空选择，筛选「仅 CSV / TSV」后重新勾选，或用「打包所选」下载原文件。');
  if(files.length>50)throw Error('每本工作簿最多 50 张表，请分批下载。');
  if(total>16*1024*1024)throw Error('所选表格合计超过 16 MiB，请分批下载。');
  return total;
}

export function collectionSummary(r,tip,table){
  return '<div class="workbookPreview">'+tip(r.count+' 张工作表，共 '+r.cells+' 个单元格。行数含首行。全部按文本保存，保留前导零和长编号，日期和金额也会是文本。')+
    table([['来源文件','工作表名','行数','列数'],...r.sheets.map(s=>[s.source,s.name,s.rows,s.columns])])+'</div>';
}

// There is no safe name-based fallback for older jobs. Only the original
// manifest can identify the full set of copies, independent of search and
// manual selection. The service checks the bytes again before sending them.
export function maskedBundlePlan(job){
  const r=job.result;
  if(job.cmd!=='mask'||!['已完成','需核对'].includes(job.state)||!r||!Object.hasOwn(r,'maskFiles'))return null;
  const invalid={problem:'脱敏副本与核验记录无法一一对应。请刷新列表，若仍不一致，请重新运行脱敏任务。'};
  const counts=n=>Number.isSafeInteger(n)&&n>=0;
  const sheets=r.maskBySheet,manifest=r.maskFiles;
  if(!Array.isArray(manifest)||!manifest.length||!Array.isArray(sheets)||manifest.length!==sheets.length||
    !Array.isArray(job.files)||!Array.isArray(r.sheets)||r.dryRun!==false||!counts(r.masked))return invalid;
  if(manifest.length>1000)return {problem:'本次脱敏副本超过 1000 份，请分批重新脱敏后下载。'};
  const live=new Map();
  for(const file of job.files){
    if(typeof file?.name!=='string'||live.has(file.name))return invalid;
    live.set(file.name,file);
  }
  // Blank workbook pages can leave gaps in the generated file numbers.
  const picked=[],entries=[];
  let rows=0,masked=0,kept=0,zero=0;
  for(const [i,page] of r.sheets.entries()){
    const s=sheets[picked.length];
    if(typeof page?.name!=='string')return invalid;
    if(!s||s.name!==page.name){
      if(page.rows!==0)return invalid;
      continue;
    }
    if(!counts(s.rows)||s.rows!==page.rows||!Array.isArray(s.columns)||!s.columns.length)return invalid;
    const label='脱敏表-'+String(i+1).padStart(2,'0')+'.csv';
    const name='产物/'+label,item=manifest[picked.length],file=live.get(name);
    if(item?.name!==name||!counts(item.size)||!item.size||typeof item.sha256!=='string'||!/^[0-9a-f]{64}$/.test(item.sha256))return invalid;
    if(!file||file.size!==item.size||!Number.isFinite(file.mtimeMs)||typeof file.revision!=='string'||!file.revision){
      return {problem:'「'+label+'」缺失或已变化，无法完整打包。请刷新列表，若文件未恢复，请重新运行脱敏任务。'};
    }
    live.delete(name);
    let hits=0,left=0;
    for(const col of s.columns){
      if(!col||!counts(col.masked)||!counts(col.nonempty)||col.nonempty>s.rows||col.masked>col.nonempty)return invalid;
      hits+=col.masked;
      left+=col.nonempty-col.masked;
    }
    rows+=s.rows;masked+=hits;kept+=left;
    if(!hits)zero++;
    entries.push({label,rows:s.rows,masked:hits,kept:left});
    picked.push(file);
  }
  if(picked.length!==manifest.length||masked!==r.masked||rows!==r.total)return invalid;
  for(const name of live.keys())if(/^产物\/脱敏表[^/]*\.csv$/iu.test(name))
    return {problem:'结果目录出现额外的脱敏表。请刷新列表，核实后重新脱敏。'};
  if(!masked)return {entries,zero,problem:'所有工作表都没有遮盖任何内容，无法下载脱敏专用包。请在「修改设置」中核对表头，重新选择需要整列遮盖的字段。'};
  const size=picked.reduce((sum,f)=>sum+f.size,0);
  if(size>256*1024*1024)return {problem:'脱敏副本合计超过 256 MiB，请分批重新脱敏后下载。'};
  try{validateBundle(picked);}catch{return invalid;}
  return {picked,entries,zero,rows,masked,kept,size};
}
