import {v3,dispatch,help3} from './v3.mjs';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {pythonBin} from './platform.mjs';
import {memory,profile,defaults} from './profile.mjs';
import assert from 'node:assert/strict';

export const commands=[...v3,'memory','organize','extract','fill','convert','analyze','report','tasks','workflow','doctor'];
export const usage=[...help3,
  'workflow 方案.json或老规矩 收件目录 新目录 [--dry-run] [--profile 记忆.json]',
  'organize 收件目录 新目录 [--roster 名册] [--required 简历,证书] [--dry-run]',
  'extract 文件或目录 新目录 [--fields 姓名,部门,金额]',
  'fill 模板.docx 名单 新目录 [--name 姓名] [--pdf]',
  'convert Word文件或目录 新目录',
  'analyze 本期表 上期表 新目录 --group 分组列 --value 指标列 [--sheet 本期表名] [--previous-sheet 上期表名] [--year 去年同期表] [--year-sheet 去年表名] [--goal 数值] [--date 日期列] [--threshold 20] [--html-only]',
  'report 分析结果.json 新目录 [--period 日报或周报或月报] [--label 期间] [--formats docx,pptx] [--text-only]',
  'tasks [新增清单...] 新目录 [--previous 上期台账.csv] [--as-of YYYY-MM-DD] [--dry-run]    可单独滚动上期台账',
  'memory 记忆.json show | set 键 值 | correct 键 值 原因 | forget 键',
  'doctor     检查本地依赖'];
// Missing or misconfigured optional components must not prevent CSV-only startup.
export function doctor(probe=spawnSync){

  const env={node:process.version,artifact:false,python:false,macVision:false};
  const py=probe(pythonBin(),['-I','-B','-c',`import importlib.util as u,json,sys,shutil,pathlib
d={k:u.find_spec(k) is not None for k in ['xlsxwriter','openpyxl','pptx','docx','lxml','pypdfium2','PIL']}
try:
    import sqlite3
    d['sqlite']=True
except (ImportError,OSError):
    d['sqlite']=False
d['soffice']=bool(shutil.which('soffice') or (pathlib.Path(sys.executable).parent.parent.parent/'bin/override/soffice').is_file())
d['tesseract']=bool(shutil.which('tesseract'))
d['clang']=bool(shutil.which('clang'))
print(json.dumps({'version':list(sys.version_info[:3]),'modules':d}))`],{encoding:'utf8',timeout:12000});
  let info;
  if(py.status===0){
    try{info=JSON.parse(py.stdout);}catch{}
  }
  const v=info?.version,p=info?.modules;
  if(!Array.isArray(v)||v.length!==3||!v.every(Number.isSafeInteger)||typeof p?.sqlite!=='boolean'){
    env.pythonIssue=py.error?.code==='ENOENT'?'未找到 Python 3.10 或更高版本。':'未能读取 Python 环境，请检查解释器和版本。';
    return env;
  }
  env.pythonVersion=v.join('.');
  if(v[0]<3||(v[0]===3&&v[1]<10)){
    env.pythonIssue='检测到 Python '+env.pythonVersion+'，需要 3.10 或更高版本。';
    return env;
  }
  const bundled=name=>existsSync(new URL('../runtime/'+name,import.meta.url));
  p.soffice=p.soffice||bundled('LibreOffice.app/Contents/MacOS/soffice')||bundled('office/program/soffice.exe');
  env.python=p;
  env.artifact=!!(p.xlsxwriter&&p.lxml&&p.openpyxl);
  if(!p.sqlite)env.pythonIssue='当前 Python 缺少 SQLite，体检、脱敏和建库需要这个组件。';
  p.ocrLanguages=false;
  if(p.tesseract){
    const list=probe('tesseract',['--list-langs'],{encoding:'utf8',timeout:3000});
    const langs=new Set(list.stdout?.split(/\s+/));
    p.ocrLanguages=list.status===0&&langs.has('chi_sim')&&langs.has('eng');
  }
  if(bundled('ocr.cjs')&&bundled('node.exe')&&bundled('lang/chi_sim.traineddata.gz')&&bundled('lang/eng.traineddata.gz'))p.ocrLanguages=true;
  env.macVision=bundled('ocr')||process.platform==='darwin'&&p.clang===true&&probe('xcrun',['--find','clang'],{timeout:5000}).status===0;
  return env;
}
// An Excel tab can begin with a single dash. Keep its value attached to
// the long option when the same request arrives via desk, CLI or workflow.
function sheetArguments(args){
  const result=[];
  for(let i=0;i<args.length;i++){
    const key=args[i];
    if(key==='--')return [...result,...args.slice(i)];
    if(['--sheet','--right-sheet','--previous-sheet','--year-sheet'].includes(key)&&/^-(?!-)/.test(args[i+1]??''))
      result.push(key+'='+args[++i]);
    else result.push(key);
  }
  return result;
}
export async function office(cmd,args){
  if(['clean','combine','lookup','diff','reconcile','check','mask','fill','organize','catalog','analyze','ask','search'].includes(cmd))
    args=sheetArguments(args);
  if(v3.includes(cmd))return dispatch(cmd,args);
  if(cmd==='memory')return memory(args);
  if(cmd==='doctor'){assert(!args.length,'doctor 不接受参数');return doctor();}
  if(['workflow'].includes(cmd))return (await import('./workflow.mjs')).workflow(cmd,args);
  const i=args.indexOf('--profile');
  if(i!==-1){
    assert(args[i+1]&&!args[i+1].startsWith('--'),'请指定记忆文件');
    const saved=defaults(cmd,await profile(args.splice(i,2)[1]));
    for(const [k,v] of Object.entries(saved))
      if(!args.some(x=>x==='--'+k||x.startsWith('--'+k+'=')))args.push('--'+k,v);
  }
  if(cmd==='organize')return (await import('./filing.mjs')).organize(args);
  if(cmd==='tasks')return (await import('./tasks.mjs')).tasks(args);
  if(cmd==='report')return (await import('./report.mjs')).report(args);
  if(cmd==='analyze'){
    const r=await (await import('./analysis.mjs')).analyze(args);
    return {summary:r.summary,review:r.issues.length};
  }
  return (await import('./papers.mjs')).papers(cmd,args);
}
