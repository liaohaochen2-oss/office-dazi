"""Build desktop installers with private runtimes and a separate, persistent workspace."""
import hashlib, os, shutil, subprocess, sys, platform, plistlib, tempfile, json, zipfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
dist=root/'dist'
cache=Path(os.getenv('DAZI_CACHE',str(dist/'cache')))
cache.mkdir(parents=True,exist_ok=True)
win=sys.platform=='win32'
arm=platform.machine()=='arm64'
target=0 if win else 1 if arm else 2
if not win and sys.platform!='darwin':raise SystemExit('Use Windows x64 or macOS')
def run(*args,**options):
    subprocess.run(list(map(str,args)),check=True,**options)
def get(filename,url,hashes):
    f=cache/filename
    if not f.exists():
        run('curl.exe' if win else 'curl','-fLsS','--retry','4','--max-time','900',url,'-o',f)
    with f.open('rb') as stream:digest=hashlib.file_digest(stream,'sha256').hexdigest()
    if digest!=hashes[target]:raise RuntimeError(f'Unexpected digest for {filename} {digest}')
    return f
app=dist/'image/办公搭子.app'
base=dist/'app' if win else app/'Contents/Resources'
runtime=base/'runtime'
runtime.mkdir(parents=True,exist_ok=False)
for name in ['scripts','web','references','agents']:
    shutil.copytree(root/name,base/name,ignore=shutil.ignore_patterns('__pycache__','*.pyc','.DS_Store'))
for name in ['package.json','README.md','SKILL.md','requirements.txt','THIRD-PARTY.md','Start-Windows.cmd' if win else 'Start-Mac.command']:
    shutil.copy2(root/name,base/name)
nodefile=['node-v24.11.1-win-x64.zip','node-v24.11.1-darwin-arm64.tar.gz','node-v24.11.1-darwin-x64.tar.gz'][target]
nodepkg=get('node.zip' if win else 'node.tar.gz','https://nodejs.org/dist/v24.11.1/'+nodefile,[
    '5355ae6d7c49eddcfde7d34ac3486820600a831bf81dc3bdca5c8db6a9bb0e76','b05aa3a66efe680023f930bd5af3fdbbd542794da5644ca2ad711d68cbd4dc35','096081b6d6fcdd3f5ba0f5f1d44a47e83037ad2e78eada26671c252fe64dd111'])
node=runtime/('node.exe' if win else 'node')
if win:
    with zipfile.ZipFile(nodepkg) as z:
        for f in ['node.exe','LICENSE']:(runtime/f).write_bytes(z.read(nodefile[:-4]+'/'+f))
else:
    src=nodefile[:-7]
    run('tar','xf',nodepkg,'-C',cache,src+'/bin/node',src+'/LICENSE')
    shutil.copy2(cache/src/'bin/node',node);shutil.copy2(cache/src/'LICENSE',runtime/'LICENSE')
arch=['x86_64-pc-windows-msvc','aarch64-apple-darwin','x86_64-apple-darwin'][target]
pyfile='cpython-3.12.16%2B20261215-'+arch+'-install_only_stripped.tar.gz'
pyarchive=get('python.tar.gz','https://github.com/astral-sh/python-build-standalone/releases/download/20261215/'+pyfile,[
    '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da','608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255','c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995'])
run('tar','xf',pyarchive,'-C',runtime)
py=runtime/'python'/('python.exe' if win else 'bin/python3')
run(py,'-I','-m','pip','install','--only-binary=:all:','--no-compile','--disable-pip-version-check','-r',base/'requirements.txt')
for item in list((runtime/'python').rglob('__pycache__')):
    if item.is_dir():shutil.rmtree(item)
officefile=['win/x86_64/LibreOffice_26.2.7_Win_x86-64.msi','mac/aarch64/LibreOffice_26.2.7_MacOS_aarch64.dmg','mac/x86_64/LibreOffice_26.2.7_MacOS_x86-64.dmg'][target]
office=get('office.msi' if win else 'office.dmg','https://download.documentfoundation.org/libreoffice/stable/26.2.7/'+officefile,[
    '480fecf759fc6393bd614fbf43753eb95a8198fc1a065d41b727e3b664cd1e59','58601808ae2b919c82dc7c4d6a26389de0e167f344ca48e5b6c9189218eb95ae','26a830205c617cc624b2a83783ef46434a4d6c337c3a873f79c43012171f83de'])
if win:
    run('msiexec.exe','/a',office,'/qn','TARGETDIR='+str(cache/'lo'))
    lo=next((cache/'lo').rglob('soffice.exe')).parent.parent
    shutil.copytree(lo,runtime/'office',ignore=shutil.ignore_patterns('*.msi'))
    run('npm.cmd','ci','--ignore-scripts','--no-audit','--no-fund',cwd=root/'packaging/ocr')
    shutil.copy2(root/'packaging/ocr.cjs',runtime)
    modules=root/'packaging/ocr/node_modules'
    shutil.copytree(modules,runtime/'node_modules',ignore=shutil.ignore_patterns('@tesseract.js-data','examples','test','tests','.bin'))
    (runtime/'lang').mkdir()
    for lang in ['chi_sim','eng']:
        shutil.copy2(modules/'@tesseract.js-data'/lang/'4.0.0_best_int'/(lang+'.traineddata.gz'),runtime/'lang')
else:
    mount=cache/'mounted'
    run('hdiutil','attach',office,'-nobrowse','-readonly','-mountpoint',mount)
    try:run('ditto',mount/'LibreOffice.app',runtime/'LibreOffice.app')
    finally:run('hdiutil','detach',mount)
    run('clang','-fobjc-arc','-framework','Foundation','-framework','Vision','-framework','CoreGraphics',base/'scripts/ocr.m','-o',runtime/'ocr')
    launcher=app/'Contents/MacOS/OfficeDazi'
    launcher.parent.mkdir()
    run('clang','-fobjc-arc','-framework','Cocoa','-O2',root/'packaging/Start.m','-o',launcher)
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleName='办公搭子',CFBundleIdentifier='org.office-dazi.desktop',
        CFBundleVersion='4.0.0',CFBundleShortVersionString='4.0.0',CFBundleExecutable='OfficeDazi',CFBundlePackageType='APPL',NSHighResolutionCapable=True)))
    (dist/'image/Applications').symlink_to('/Applications')
env={**os.environ,'DAZI_PYTHON':str(py),'DAZI_NODE_HOME':str(runtime)}
data=json.loads(subprocess.check_output([node,'scripts/dazi.mjs','doctor'],cwd=base,env=env))
print(data,flush=True)
assert data['artifact'] and all(data['python'][k] for k in ('sqlite','pptx','docx','PIL','soffice','pypdfium2'))
assert data['macVision'] or data['python']['ocrLanguages']
with tempfile.TemporaryDirectory() as tmp:
    run(node,'--input-type=module','-e',"""import {startDesk} from './scripts/desk.mjs';
const d=await startDesk(process.argv[1],{watch:false});
try{if(!(await fetch(d.link)).ok)throw Error('desktop failed')}finally{await d.close()}
""",tmp,cwd=base,env=env)
    run(py,'-I','-B','-c',"""import sys,docx,os
from pathlib import Path
p=Path(sys.argv[1])
doc=docx.Document()
doc.add_paragraph('OfficeDazi 4.0')
doc.save(p/'check.docx')
""",tmp,env=env)
    run(node,'scripts/dazi.mjs','convert',Path(tmp)/'check.docx',Path(tmp)/'pdf',cwd=base,env=env)
    assert list(Path(tmp).rglob('*.pdf'))
    if win:
        run(py,'-I','-B','-c',"from PIL import Image;import sys;Image.new('RGB',(100,100),'white').save(sys.argv[1])",Path(tmp)/'check.png')
        run(node,runtime/'ocr.cjs',Path(tmp)/'check.png',cwd=base,env=env,timeout=120)
if win:
    run(Path(os.environ['ProgramFiles(x86)'])/'Inno Setup 6/ISCC.exe','/Qp',root/'packaging/windows.iss')
else:
    if b'com.apple.FinderInfo' in subprocess.check_output(['xattr',app]).splitlines():
        run('xattr','-d','com.apple.FinderInfo',app)
    run('codesign','--force','--sign','-',app)
    run('codesign','--verify',app)
    run('hdiutil','create','-quiet','-volname','办公搭子 4.0','-srcfolder',dist/'image','-format','UDZO',dist/('OfficeDazi-4.0.0-macOS-'+('arm64' if arm else 'x64')+'.dmg'))
