"""Local file adapters. Only JSON enters stdin or leaves stdout."""
import copy
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

RUNTIME = Path(__file__).resolve().parents[1] / 'runtime'
OFFICE = RUNTIME / ('office/program/soffice.exe' if sys.platform=='win32' else 'LibreOffice.app/Contents/MacOS/soffice')
IMAGES = {'.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp', '.heic'}
FORMATS = IMAGES | {'.txt', '.md', '.docx', '.pdf'}
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
TOKEN = re.compile(r'{{\s*([^{}\n]+?)\s*}}')
MAX_MB = 128 * 1024 * 1024
HELD_STATES = {'待复核', '待核对', '待确认', '已筛除', '已排除', '重复副本', '汇总行', '重复表头', '参考行'}


def safe(name):
    value = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', str(name)).strip('. ')[:45] or '文件'
    if re.match(r'(?i)^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)', value):
        value = '_' + value
    return value


def sources(base, allowed):
    if base.is_symlink():
        raise ValueError('请直接指定原始文件或目录，不能使用符号链接')
    if base.is_file():
        if base.suffix.lower() not in allowed:
            raise ValueError('不支持此格式，可用格式包括 ' + ' '.join(sorted(allowed)))
        return [(base.name, base)]

    def walk(directory):
        for f in sorted(directory.iterdir()):
            if f.is_symlink() or f.name.startswith(('.', '~$')):
                continue
            if f.is_dir():
                yield from walk(f)
            elif f.is_file() and f.suffix.lower() in allowed:
                yield f.relative_to(base).as_posix(), f
    items = list(walk(base))
    if not items:
        raise ValueError('目录中没有可处理的文件')
    return items


def xml(data):
    from lxml import etree
    root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False))
    if root.getroottree().docinfo.doctype:
        raise ValueError('不接受引用外部实体的 Word 文档')
    return root


def word_parts(file, render=False):
    """Validate package before loading. Never unpack paths from ZIP to the filesystem."""
    with ZipFile(file) as z:
        names = z.namelist()
        if len(set(n.lower() for n in names)) != len(names) or sum(i.file_size for i in z.infolist()) > MAX_MB:
            raise ValueError('Word 压缩包过大或有重复条目')
        parts = {}
        for name in names:
            if '..' in Path(name).parts or name.startswith('/') or '\\' in name:
                raise ValueError('Word 包内路径无效')
            if not render and not re.fullmatch(r'word/(?:document|header\d+|footer\d+)\.xml', name):
                continue
            data = z.read(name)
            if render:
                if re.search(r'(vbaProject|activeX|embeddings/|_xmlsignatures/|\.bin$)', name, re.I):
                    raise ValueError('拒绝含宏、嵌入对象或签名的模板')
                if name.endswith('.rels'):
                    for relation in xml(data):
                        target = relation.get('Target', '')
                        kind = relation.get('Type', '').rsplit('/', 1)[-1]
                        if relation.get('TargetMode') == 'External' or re.match(r'(?i)^(?:[a-z]+:|//|\\)', target):
                            if kind != 'hyperlink' or not re.match(r'(?i)^(?:https?://|mailto:)', target):
                                raise ValueError('不支持引用外部数据的模板')
                if name.endswith('.xml'):
                    node = xml(data)
                    fields = ''.join(node.itertext(W + 'instrText'))
                    fields += ' '.join(n.get(W + 'instr', '') for n in node.iter(W + 'fldSimple'))
                    if re.search(r'(?i)\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|DATABASE|LINK|MACROBUTTON)\b', fields):
                        raise ValueError('文档包含动态外部引用')
                    if b'macroEnabled' in data or node.find('.//' + W + 'altChunk') is not None:
                        raise ValueError('不支持宏或外部内容')
            parts[name] = data
    if 'word/document.xml' not in parts:
        raise ValueError('无法定位 Word 正文')
    return parts


def doc_text(parts):
    # Adjacent runs may be one styled word. Only explicit breaks/tabs are
    # separators, otherwise a line such as 姓 + 名 would be split in two.
    separators = {W + 'br': '\n', W + 'cr': '\n', W + 'tab': '\t'}

    def flatten(e):
        return ''.join(separators.get(t.tag, t.text or '')
                       for t in e.iter(W + 't', *separators)).strip()

    lines = []
    for key in sorted(parts, key=lambda k: (k != 'word/document.xml', k)):
        data = parts[key]
        for child in xml(data).iter(W + 'p', W + 'tr'):
            ancestors = {p.tag for p in child.iterancestors()}
            if W + 'tr' in ancestors:
                continue
            if child.tag == W + 'tr':
                cells = [flatten(c) for c in child.findall(W + 'tc')]
                if len(cells) == 2 and cells[0] and not cells[0].endswith((':', '：')):
                    cells[0] += '：'
                lines.append('  '.join(cells))
            elif W + 'p' not in ancestors:
                lines.append(flatten(child))
    return '\n'.join(lines)


def make_template(file):
    """Prepare per-paragraph edits. Replacement starts in the first styled run."""
    parts = word_parts(file, render=True)
    plans, required = {}, set()
    for key, data in parts.items():
        if not re.fullmatch(r'word/(?:document|header\d+|footer\d+)\.xml', key):
            continue
        root = xml(data)
        edits = []
        for i, para in enumerate(root.iter(W + 'p')):
            nodes = [node for node in para.iter(W + 't') if next(node.iterancestors(W + 'p')) is para]
            text = ''.join(t.text or '' for t in nodes)
            if re.search(r'{{|}}', TOKEN.sub('', text)):
                raise ValueError('模板占位符不完整，请使用同一段内的 {{字段名}}')
            for m in reversed(list(TOKEN.finditer(text))):
                field = m.group(1).strip()
                if not field:
                    raise ValueError('模板占位符缺少字段名')
                required.add(field)
                edits.append((i, m.start(), m.end(), field))
        if edits:
            plans[key] = (root, edits)
    if not required:
        raise ValueError('模板正文、表格、页眉或页脚中未找到 {{字段名}}')
    return parts, plans, required


def render(template, row, path):
    from lxml import etree
    parts, plans, _ = template
    output = dict(parts)
    for key, (original, edits) in plans.items():
        root = copy.deepcopy(original)
        paragraphs = list(root.iter(W + 'p'))
        for index, start, end, field in edits:
            para = paragraphs[index]
            offset = 0
            for node in para.iter(W + 't'):
                if next(node.iterancestors(W + 'p')) is not para:
                    continue
                text = node.text or ''
                stop = offset + len(text)
                if stop > start and offset < end:
                    node.text = text[:max(0, start-offset)] + (str(row[field]) if offset <= start else '') + text[end-offset:]
                    node.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
                offset = stop
        output[key] = etree.tostring(root, encoding='UTF-8', xml_declaration=True, standalone=True)
    with ZipFile(path, 'x', compression=ZIP_DEFLATED) as z:
        for name, data in output.items():
            z.writestr(name, data)


class Recognizer:
    def __init__(self, temp):
        self.temp = temp
        self.exe = temp / 'ocr'

    def __call__(self, file):
        if (RUNTIME/'ocr.cjs').is_file() and (RUNTIME/'node.exe').is_file():
            result = subprocess.run([RUNTIME/'node.exe', RUNTIME/'ocr.cjs', file],timeout=120,capture_output=True)
            if not result.returncode and result.stdout.strip():
                return result.stdout.decode('utf-8')
        if sys.platform=='darwin' and (RUNTIME/'ocr').is_file():
            self.exe = RUNTIME/'ocr'
        if sys.platform == 'darwin' and (self.exe.is_file() or shutil.which('clang')):
            if not self.exe.exists():
                compiled = subprocess.run(['clang', '-fobjc-arc', '-framework', 'Foundation', '-framework',
                                           'Vision', '-framework', 'CoreGraphics', Path(__file__).with_name('ocr.m'),
                                           '-o', self.exe], capture_output=True, timeout=60)
                if compiled.returncode:
                    raise ValueError('无法编译本地 Vision 组件，请检查 Apple 命令行工具')
            result = subprocess.run([self.exe, file], timeout=90, capture_output=True)
            if result.returncode == 0 and result.stdout:
                data = json.loads(result.stdout)
                if data.get('text'):
                    return data['text']
        if shutil.which('tesseract'):
            result = subprocess.run(['tesseract', file, 'stdout', '-l', 'chi_sim+eng'], timeout=90, capture_output=True)
            if result.returncode == 0 and b'Failed loading language' not in result.stderr:
                return result.stdout.decode()
        raise ValueError('OCR 未识别，请检查系统 Vision 权限、图像清晰度或配置 Tesseract 中文语言包')


def extract(items, output, temp):
    folder = output / '文本'
    folder.mkdir()
    result, ocr = [], Recognizer(temp)
    for i, (label, file) in enumerate(items, start=1):
        record = {'file': label, 'issues': [], 'pages': [], 'ocrPages': []}
        result.append(record)
        issues = record['issues']

        def add(page, text):
            record['pages'].append({'page': page, 'text': text})
            if not text.strip():
                issues.append(f'第 {page} 页未读取到文字')

        def recognize(page, image):
            record['ocrPages'].append(page)
            try:
                add(page, ocr(image))
            except Exception as error:
                issues.append(f'第 {page} 页识别异常，{error}')

        try:
            ext = file.suffix.lower()
            if file.stat().st_size > MAX_MB:
                raise ValueError('文件超过 128 MiB，请先拆分')
            if ext in {'.txt', '.md'}:
                data = file.read_bytes()
                try:
                    add(1, data.decode('utf-8-sig'))
                except UnicodeDecodeError:
                    add(1, data.decode('gb18030'))
            elif ext == '.docx':
                add(1, doc_text(word_parts(file)))
            elif ext == '.pdf':
                import pypdfium2 as pdfium
                with pdfium.PdfDocument(file) as pdf:
                    for n in range(len(pdf)):
                        page = pdf[n]
                        text = page.get_textpage().get_text_bounded()
                        if text.strip():
                            add(n+1, text)
                        else:
                            pagefile = temp / 'page.png'
                            page.render(scale=min(2.5, 4200 / max(page.get_size()))).to_pil().save(pagefile)
                            recognize(n+1, pagefile)
                        page.close()
            else:
                recognize(1, file)
        except Exception as error:
            issues.append(str(error))
        if record['ocrPages']:
            issues.append('OCR 识别结果请与原件核对')
        if record['pages']:
            dest = folder / f'{i:04d}-{safe(file.stem)}.txt'
            dest.write_text('\n\f\n'.join(p['text'] for p in record['pages']), encoding='utf-8')
            record['text'] = dest.relative_to(output).as_posix()
        elif not issues:
            issues.append('无可读取内容')
    return result


def pdfs(jobs, folder, temp, office):
    # Isolated user profile. Batch related documents to avoid a startup per person.
    profile = (temp / 'profile').as_uri()
    if sys.platform == 'darwin':
        # A private rendering profile does not automatically load macOS CJK fonts.
        fonts = temp / 'profile' / 'user' / 'fonts'
        fonts.mkdir(parents=True)
        for filename in ('Hiragino Sans GB.ttc', 'Supplemental/Arial Unicode.ttf', 'STHeiti Light.ttc'):
            font = Path('/System/Library/Fonts') / filename
            if font.is_file():
                (fonts / font.name).symlink_to(font)
    for i in range(0, len(jobs), 20):
        batch = jobs[i:i+20]
        try:
            subprocess.run([office, '-env:UserInstallation=' + profile, '--headless', '--norestore',
                            '--convert-to', 'pdf:writer_pdf_Export', '--outdir', temp,
                            *[f for f, _ in batch]], cwd=temp, timeout=120, capture_output=True,
                           env={**os.environ, 'XDG_CACHE_HOME': str(temp)})
        except subprocess.TimeoutExpired:
            pass
        for doc, row in batch:
            file = temp / (doc.stem + '.pdf')
            valid = False
            if file.is_file():
                with file.open('rb') as stream:
                    valid = stream.read(5) == b'%PDF-'
            if valid:
                try:
                    import pypdfium2 as pdfium
                    expected = set(re.findall(r'[\u3400-\u9fff]', doc_text(word_parts(doc))))
                    if expected:
                        with pdfium.PdfDocument(file) as pdf:
                            actual = set(''.join(page.get_textpage().get_text_bounded() for page in pdf))
                        if expected - actual:
                            row[1] = '待复核'
                            row[4] = '部分中文字未从 PDF 回读，请检查字体与排版'
                except Exception:
                    row[1] = '待复核'
                    row[4] = 'PDF 未完成回读，请检查 pypdfium2 环境及输出'
                dest = folder / file.name
                shutil.move(file, dest)
                row[3] = '成品/' + dest.name
            else:
                row[1] = '待复核'
                row[4] = 'PDF 导出失败，请检查 LibreOffice 配置及原件'


def generate(items, output, temp, template, name, office):
    folder = output / '成品'
    folder.mkdir()
    result, jobs = [], []
    for idx, (label, source) in enumerate(items, 1):
        row = [label, '已生成', '', '', '']
        result.append(row)
        try:
            if template:
                state = str(source.get('处理状态', '')).strip()
                if state in HELD_STATES:
                    raise ValueError(f'名单原状态为「{state}」，核实后再生成')
                missing = [k for k in sorted(template[2] | {name}) if not str(source[k]).strip()]
                if missing:
                    raise ValueError('字段为空 ' + '、'.join(missing))
                doc = temp / f'{idx:04d}-{safe(source[name])}.docx'
                render(template, source, doc)
                shutil.copyfile(doc, folder / doc.name)
                row[2] = '成品/' + doc.name
            else:
                doc = temp / f'{idx:04d}-{safe(source.stem)}.docx'
                shutil.copyfile(source, doc)
                word_parts(doc, render=True)
            if office:
                jobs.append((doc, row))
        except Exception as error:
            row[1] = '待复核'
            row[4] = str(error)
    if jobs:
        pdfs(jobs, folder, temp, office)
    return result


def main(job):
    command, base, output = job['command'], Path(job['input']), Path(job['output'])
    if base.is_dir() and output.resolve().is_relative_to(base.resolve()):
        raise ValueError('请将输出目录放在输入目录之外')
    if output.exists() or output.is_symlink():
        raise ValueError('输出目录已存在，请使用新目录')
    office, template = None, None
    if job.get('pdf') or command == 'convert':
        bundled = OFFICE
        office = str(bundled) if bundled.is_file() else shutil.which('soffice')
        if not office:
            raise ValueError('导出 PDF 需要安装 LibreOffice 并将 soffice 加入 PATH')
    if command == 'fill':
        if base.is_symlink():
            raise ValueError('请直接指定原始模板')
        template = make_template(base)
        items = job['rows']
        missing = template[2] - items[0][1].keys()
        if missing:
            raise ValueError('名单缺少模板列 ' + '、'.join(sorted(missing)))
    else:
        items = sources(base, FORMATS if command == 'extract' else {'.docx'})
    output.mkdir(mode=0o700, parents=True)
    with tempfile.TemporaryDirectory(prefix='office-dazi-papers-') as directory:
        temp = Path(directory)
        if command == 'extract':
            return extract(items, output, temp)
        return generate(items, output, temp, template, job.get('name'), office)


if __name__ == '__main__':
    try:
        print(json.dumps(main(json.load(sys.stdin)), ensure_ascii=False))
    except Exception as error:
        sys.exit(str(error))
