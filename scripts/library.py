"""Build an offline, read-only query snapshot. The database stores no SQL from users."""
import codecs
import csv
import datetime as dt
from decimal import Decimal
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import unicodedata
from functools import lru_cache
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from papers import doc_text, word_parts

CURRENT_VERSION = 5
DB = '办公库.sqlite3'
REPORT = '索引报告.json'
TABLES = {'.xlsx', '.csv', '.tsv'}
TEXT = {'.txt', '.md', '.docx', '.pdf'}
LEGACY = {'.xls', '.et', '.wps', '.doc', '.xlsm'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def dump(x):
    return json.dumps(x, ensure_ascii=False, separators=(',', ':'))


def norm(s):
    return unicodedata.normalize('NFKC', s).strip().casefold()


def encoding(file):
    # Detect UTF-8 before the first INSERT. A mixed encoding never yields a partial import.
    decoder = codecs.getincrementaldecoder('utf-8-sig')()
    try:
        with file.open('rb') as stream:
            first = stream.read(4)
            if first.startswith((codecs.BOM_UTF16_BE, codecs.BOM_UTF16_LE)):
                return 'utf-16'
            decoder.decode(first)
            while block := stream.read(262144):
                decoder.decode(block)
            decoder.decode(b'', final=True)
        return 'utf-8-sig'
    except UnicodeDecodeError:
        return 'gb18030'


def rows_csv(file, *, strip=True):
    csv.field_size_limit(2**20)
    with file.open('r', encoding=encoding(file), newline='') as source:
        reader = csv.reader(source, delimiter='\t' if file.suffix.lower() == '.tsv' else ',', strict=True)
        start = 1
        for row in reader:
            yield start, [v.strip() for v in row] if strip else row, ''
            start = reader.line_num + 1


def strip_ns(tag):
    return tag.rsplit('}', 1)[-1]


def walk_xml(z, key, tag):
    # Discard processed rows and shared strings, including their parent references.
    with z.open(key) as stream:
        stack = []
        for event, elem in ET.iterparse(stream, events=('start', 'end')):
            if event == 'start':
                stack.append(elem)
                continue
            if strip_ns(elem.tag) == tag:
                yield elem
                if len(stack) > 1:
                    stack[-2].remove(elem)
                elem.clear()
            stack.pop()


def rich_text(elem):
    return ''.join(node.text or '' for node in elem.iter() if strip_ns(node.tag) == 't')


def native_date_text(raw, calendar):
    """Convert a confirmed Excel day only. Unstyled numbers stay numeric."""
    value = Decimal(raw)
    require(value.is_finite() and (0 if calendar else 1)<=value<(2957004 if calendar else 2958466),
            '日期序号超出范围')
    day = int(value)
    require(calendar or day!=60,'1900 年没有 2 月 29 日')
    base = dt.date(1904,1,1) if calendar else dt.date(1899,12,31 if day<60 else 30)
    date = (base+dt.timedelta(days=day)).isoformat()
    fraction = (value-day)*86400000
    ms = round(fraction)
    require(ms<86400000 and abs(fraction-ms)<=Decimal('0.1') and (not fraction or ms),
            '日期时间无法精确保留')
    if not ms:
        return date
    clock = (dt.datetime.min+dt.timedelta(milliseconds=ms)).time()
    return date+' '+clock.isoformat(timespec='milliseconds' if ms%1000 else 'seconds')


def rows_xlsx(z, key, shared, inspect=False, *, include_raw=False, unit_styles=None, calendar=False):
    last = 0
    for elem in walk_xml(z, key, 'row'):
        number = int(elem.get('r') or last + 1)
        require(number > last, '行号重复或顺序异常')
        last = number
        row, issue, formulas, units = [], '', {}, {}
        original = [] if inspect and include_raw else None
        for cell in elem:
            if strip_ns(cell.tag) != 'c':
                continue
            ref, typ = cell.get('r'), cell.get('t', 'n')
            col = len(row) + 1
            if ref:
                match = re.fullmatch(r'([A-Za-z]{1,3})\d+', ref)
                require(match and int(ref[len(match[1]):])==number, '无法解析单元格位置或行号不符')
                col = 0
                for c in match[1].upper():
                    col = col * 26 + ord(c) - 64
            require(len(row) < col <= 16384, '列位置异常')
            row.extend([''] * (col - len(row)))
            nodes = {strip_ns(c.tag): c for c in cell}
            if 'f' in nodes or typ == 'e':
                issue = '公式或错误值'
                if 'f' in nodes and inspect:
                    formulas[col] = '=' + (nodes['f'].text or '').lstrip('=')
                if not inspect:
                    continue
            raw = nodes['v'].text or '' if 'v' in nodes else ''
            if typ == 's':
                raw = shared(int(raw))
            elif typ == 'inlineStr':
                raw = rich_text(cell)
            if original is not None:
                # Only the clean-up advisor needs exact text and distinct numeric
                # representations. Never index these values or use them for masking.
                original.extend([''] * (col - 1 - len(original)))
                original.append(raw if not raw or typ in ('s','inlineStr','str')
                                else (typ,raw,cell.get('s','0')))
            if unit_styles is not None and raw and typ in ('n','d'):
                style = cell.get('s','0')
                idx = int(style) if re.fullmatch(r'[0-9]{1,9}',style) else -1
                kind = unit_styles[idx] if 0<=idx<len(unit_styles) else 'unknown'
                if typ=='d':
                    kind = 'date'
                elif kind=='date':
                    try:
                        raw = native_date_text(raw,calendar)
                        typ = 'd'
                    except (ValueError,ArithmeticError,OverflowError):
                        kind = 'invalidDate'
                if kind:
                    units[col-1] = kind
            if typ == 'b':
                raw = 'TRUE' if raw == '1' else 'FALSE'
            elif typ == 'n' and ('.' in raw or 'e' in raw.lower()):
                # XLSX producers can serialize 8.05 as 8.050000000000001.
                # Normalize sub-picounit noise in numeric cells only. Never round text.
                d = Decimal(raw)
                if d.is_finite() and abs(d.adjusted())<=100:
                    rounded = d.quantize(Decimal('0.000001')) if d.adjusted()<16 else d
                    if abs(d-rounded) < Decimal('1e-12'):
                        raw = format(rounded, 'f')
                        if '.' in raw:
                            raw = raw.rstrip('0').rstrip('.')
            row[-1] = raw.strip()
        while row and not row[-1] and len(row) not in formulas:
            row.pop()
        if inspect:
            inspected = (number, row, formulas, elem.get('hidden') in ('1','true'))
            yield inspected if original is None else (*inspected, original)
        else:
            result = (number,row,issue)
            yield (*result,units) if units else result


def hidden_columns(z, key):
    hidden = set()
    with z.open(key) as stream:
        for _, elem in ET.iterparse(stream, events=('start',)):
            if strip_ns(elem.tag) == 'sheetData':
                break
            if strip_ns(elem.tag) == 'col' and elem.get('hidden') in ('1','true'):
                a,b = int(elem.get('min')),int(elem.get('max'))
                require(0<a<=b<=16384, '隐藏列范围无效')
                hidden.update(range(a,b+1))
    return sorted(hidden)


def inspect_xlsx(file, *, include_raw=False, include_styles=False):
    # Nested streams must be consumed before advancing to the next worksheet.
    # Formula strings are for review only. Empty shared followers have no formula body.
    db = sqlite3.connect('')
    try:
        db.execute('CREATE TEMP TABLE strings(id INTEGER PRIMARY KEY,value TEXT)')
        yield from sheets(db,Path(file),inspect=True,include_raw=include_raw,include_styles=include_styles)
    finally:
        db.close()


def sheets(db, file, inspect=False, *, include_raw=False, include_styles=False):
    # Map sheet IDs through OOXML relationships; WPS exports need not use sheet1.xml.
    with ZipFile(file) as z:
        require(sum(i.file_size for i in z.infolist()) < 2**31, '工作簿解压后超过 2 GiB，请分批')
        names = set(z.namelist())
        require(len(names) == len(z.namelist()), '工作簿中有重复条目')
        for meta in ('xl/workbook.xml', 'xl/_rels/workbook.xml.rels'):
            require(meta in names and z.getinfo(meta).file_size < 8*1024*1024, '工作簿结构无效')
        book = ET.fromstring(z.read('xl/workbook.xml'))
        rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        refs = {}
        for rel in rels:
            if rel.get('TargetMode') == 'External':
                continue
            target = rel.get('Target', '').replace('\\', '/')
            refs[rel.get('Id')] = target.lstrip('/') if target.startswith('/') else 'xl/' + target.removeprefix('./')
        db.execute('DELETE FROM strings')
        if 'xl/sharedStrings.xml' in names:
            db.executemany('INSERT INTO strings VALUES(?,?)',
                           ((i, rich_text(e)) for i,e in enumerate(walk_xml(z, 'xl/sharedStrings.xml','si'))))

        @lru_cache(maxsize=1024)
        def shared(i):
            cell = db.execute('SELECT value FROM strings WHERE id=?', (i,)).fetchone()
            require(cell is not None, '共享字符串缺失')
            return cell[0]

        flags = [e.get('date1904','0') for e in book if strip_ns(e.tag)=='workbookPr']
        calendar = any(v in ('true','1') for v in flags)
        # Indexing needs unit evidence even for columns not selected yet.
        # The audit advisor has a different contract and still sees raw values.
        unit_styles = None
        if not inspect:
            require(len(flags)<=1 and all(v in ('0','1','false','true') for v in flags),
                    '无法确认工作簿日期系统，请检查原表并另存副本')
            from library_units import read_units
            unit_styles = read_units(z)
        styles = ()
        if (inspect and include_raw and include_styles and len(flags)<=1
                and all(v in ('0','1','false','true') for v in flags)):
            from excel_dates import read_styles
            styles = read_styles(z)
        for e in book.iter():
            if strip_ns(e.tag) != 'sheet':
                continue
            rid = next((v for k,v in e.attrib.items() if strip_ns(k)=='id'), None)
            key = refs.get(rid,'')
            if key.startswith('xl/chartsheets/'):
                continue
            require(key.startswith('xl/worksheets/') and key in names, '工作表关系无效')
            meta = {'date1904':calendar,'hidden':e.get('state') in ('hidden','veryHidden'),
                    'hiddenColumns':hidden_columns(z,key)} if inspect else calendar
            if styles:
                meta['dateStyles'] = styles
            yield e.get('name'), meta, rows_xlsx(z, key, shared, inspect, include_raw=include_raw,
                                                           unit_styles=unit_styles, calendar=calendar)
        shared.cache_clear()


def text_lines(file, warnings):
    ext = file.suffix.lower()
    if ext in ('.txt','.md'):
        with file.open(encoding=encoding(file)) as txt:
            for line, text in enumerate(txt,1):
                yield 0,line,text
    elif ext == '.docx':
        for line,text in enumerate(doc_text(word_parts(file)).splitlines(),1):
            yield 0,line,text
    elif ext == '.pdf':
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(file) as pdf:
            for n in range(len(pdf)):
                page = pdf[n]
                text = page.get_textpage().get_text_bounded()
                if not text.strip():
                    warnings.append('第 '+str(n+1)+' 页无文字层，请先用 extract 识别')
                for line,value in enumerate(text.splitlines(),1):
                    yield n+1,line,value
                page.close()


# Keep this classification aligned with row-status.mjs. Only generated audit
# columns count here; regular business fields such as 订单状态 are not gates.
EXCLUDED = {'已筛除','已排除','已跳过','重复副本','重复表头','汇总行'}
HELD = {'待复核','待确认','待核对','参考行'}


def status_columns(headers):
    return tuple(i for i,k in enumerate(headers)
                 if k in ('处理状态','补列状态') or re.fullmatch(r'补列_补列状态(?:_[0-9]+)?', k))


def source_status(indices, values):
    held = ''
    for i in indices:
        state = values[i].strip() if i < len(values) else ''
        if state in EXCLUDED:
            return state
        if state in HELD and held in ('','参考行'):
            held = state
    return held


def store(db, file, sheet, rows, calendar=False, document=False):
    from library_query_units import lookup_markers
    header, count, invalid, status = [], 0, 0, ()
    header_line, left, marks = 0, 0, None
    evidence = {}
    key = db.execute('INSERT INTO parts(file,sheet,calendar) VALUES(?,?,?)',
                     (file,sheet,int(calendar))).lastrowid

    def stream():
        nonlocal header, count, invalid, status, header_line, left, marks
        for entry in rows:
            row, values, issue = entry[:3]
            if document:
                page, line, text = row, values, issue.strip()
                if not text:
                    continue
                count += 1
                yield key,line,page,text,None,'',None
                continue
            if not any(values) and not issue:
                continue
            if not header:
                require(not issue and any(values),'首个非空行需要唯一、非空的表头')
                # Keep the physical start column. A later out-of-range cell
                # must trigger review, never shift a row to another column.
                left = next(i for i,v in enumerate(values) if v)
                right = len(values)
                while not values[right-1]:
                    right -= 1
                header = values[left:right]
                require(all(header) and len({norm(x) for x in header})==len(header),
                        '首个非空行需要唯一、非空的表头')
                require(all(len(s)<=200 for s in header), '表头过长')
                header_line = row
                status = status_columns(header)
                marks = lookup_markers(header)
                continue
            end = left+len(header)
            body = '  '.join(values)
            outside = any(values[:left]) or any(values[end:])
            values = values[left:end]
            units = {i-left:kind for i,kind in entry[3].items() if left<=i<end} if len(entry)>3 else {}
            if outside:
                issue = '超出表头列数，请检查原行是否错列'
            elif values == header or any(re.fullmatch(r'(?:小计|合计|总计|汇总)[:：]?',x) for x in values[:3]):
                issue = '重复表头或汇总行'
            elif status and source_status(status,values):
                issue = '源表未通过审核'
            try:
                for j,kind in marks(values).items():
                    units[j] = kind if units.get(j,kind)==kind else 'unknown'
            except ValueError as exc:
                issue = '第 '+str(row)+' 行'+str(exc)
            for j,kind in units.items():
                counts = evidence.setdefault(j,{})
                counts[kind] = counts.get(kind,0)+1
            invalid += int(bool(issue))
            count += 1
            yield key,row,0,body,dump(values),issue,dump(units) if units else None
    db.executemany('INSERT INTO records VALUES(?,?,?,?,?,?,?)',stream())
    if not count:
        db.execute('DELETE FROM parts WHERE id=?',(key,))
        return None
    db.execute('UPDATE parts SET headers=? WHERE id=?',(dump(header),key))
    info = {'sheet':sheet,'rows':count,'review':invalid,'fields':header}
    if header:
        info.update(header=header_line,firstColumn=left+1)
    if evidence:
        info['units'] = [{'column':header[j],**evidence[j]} for j in sorted(evidence)]
    return info


def files_under(folder):
    if folder.is_file():
        yield folder
    else:
        for root, folders, files in os.walk(folder,followlinks=False):
            folders[:] = sorted(x for x in folders if not x.startswith('.') and not (Path(root)/x).is_symlink())
            for name in sorted(files):
                p = Path(root)/name
                if not name.startswith(('.', '~$')) and not p.is_symlink() and p.is_file():
                    yield p


def build(db, root, output):
    db.executescript(f'''
      PRAGMA trusted_schema=OFF;
      PRAGMA user_version={CURRENT_VERSION};
      PRAGMA cache_size=-8192;
      CREATE TABLE parts(id INTEGER PRIMARY KEY,file TEXT,sheet TEXT,calendar INTEGER,headers TEXT);
      CREATE TABLE records(part INTEGER,line INTEGER,page INTEGER,body TEXT,cells TEXT,issue TEXT,units TEXT);
      CREATE TEMP TABLE strings(id INTEGER PRIMARY KEY,value TEXT);
    ''')
    result = dict(output=str(output),libraryVersion=CURRENT_VERSION,files=0,tables=0,rows=0,documents=0,review=0)
    manifest = []
    for file in files_under(root):
        ext = file.suffix.lower()
        if ext not in TABLES | TEXT | LEGACY:
            continue
        name = file.name if root.is_file() else file.relative_to(root).as_posix()
        entry = {'file':name,'parts':[],'warnings':[]}
        warnings, parts = entry['warnings'],entry['parts']
        db.execute('SAVEPOINT source')
        try:
            if ext in LEGACY:
                raise ValueError('请先另存为标准 XLSX 或 DOCX')
            if ext == '.xlsx':
                for sheet, calendar, rows in sheets(db,file):
                    item = store(db,name,sheet,rows,calendar)
                    if item:
                        parts.append(item)
            else:
                doc = ext in TEXT
                item = store(db,name,'' if doc else '文本',text_lines(file,warnings) if doc else rows_csv(file),document=doc)
                if item:
                    parts.append(item)
            require(parts,'没有可检索记录')
        except (sqlite3.Error,MemoryError):
            raise
        except Exception as exc:
            db.execute('ROLLBACK TO source')
            parts.clear()
            warnings.append(str(exc)[:240])
        db.execute('RELEASE source')
        manifest.append(entry)
        result['review'] += len(warnings)+sum(x['review'] for x in parts)
        if parts:
            result['files'] += 1
            if ext in TABLES:
                result['tables'] += len(parts)
                result['rows'] += sum(p['rows'] for p in parts)
            else:
                result['documents'] += 1
    require(manifest,'没有支持的表格或文档')
    db.execute('CREATE INDEX by_part ON records(part)')
    db.execute('CREATE TABLE history(omitted INTEGER)')
    db.execute('INSERT INTO history VALUES(?)',(sum(len(m['warnings']) for m in manifest),))
    db.commit()
    result['summary'] = '已索引 {files} 个文件，{tables} 张表共 {rows} 行，{documents} 份文档，{review} 项需复核。'.format(**result)
    return result, manifest


def index(job):
    output = Path(job['output'])
    require(not (output.exists() or output.is_symlink()),'输出已存在，请另选新库目录')
    require(job.get('source'),'请指定输入资料')
    root = Path(job['source'])
    require(not root.is_symlink() and (root.is_dir() or root.is_file()),'输入需为本地文件或目录，不支持链接')
    require(not output.resolve().is_relative_to(root.resolve()),'请将库目录放在原始文件夹之外')
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent,prefix='.office-dazi-db-') as folder:
        staged = Path(folder)/DB
        db = sqlite3.connect(staged)
        try:
            result, manifest = build(db,root,output)
        finally:
            db.close()
        report = Path(folder)/REPORT
        report.write_text(dump({**result,'output':'.','sources':manifest})+'\n',encoding='utf-8')
        output.mkdir(mode=0o700)
        for f in (staged,report):
            f.chmod(0o600)
            f.rename(output/f.name)
    return result


def parts_for(db, job):
    sql = 'SELECT id,file,sheet,calendar,headers FROM parts'
    params = []
    if job.get('file'):
        sql += ' WHERE file=?'
        params.append(job['file'].replace('\\','/'))
    if job.get('sheet'):
        sql += (' AND' if params else ' WHERE') + ' sheet=?'
        params.append(job['sheet'])
    items = list(db.execute(sql+' ORDER BY id',params))
    require(items,'没有匹配的来源，请查看索引报告中的文件名和工作表名')
    return items


def source(part, row, page=0):
    return dict(file=part['file'],sheet=part['sheet'],row=row,page=page or None)


def search(db, job):
    keyword = norm(job['question'])
    rows, refs, total = [], [], 0
    db.create_function('normalized',1,norm)
    for part in parts_for(db, job):
        named = keyword in norm(part['file']+' '+part['sheet']+' '+' '.join(json.loads(part['headers'])))
        sql = 'SELECT line,page,body FROM records WHERE part=? AND instr(normalized(body),?)>0'
        matched = False
        for line, page, body in db.execute(sql,(part['id'],keyword)):
            matched = True
            total += 1
            if len(rows)>=job['limit']:
                continue
            s = max(0,norm(body).find(keyword)-32)
            where = ('第 '+str(page)+' 页 ' if page else part['sheet']+' ')+'第 '+str(line)+' 行'
            rows.append([part['file'],where.strip(),('…' if s else '')+body[s:s+160]+('…' if s+160<len(body) else '')])
            refs.append(source(part,line,page))
        if named and not matched:
            total += 1
            if len(rows)<job['limit']:
                rows.append([part['file'],part['sheet'],'文件名、表头或工作表名命中'])
                refs.append(source(part,None))
    return dict(answer=f'找到 {total} 处匹配，显示 {len(rows)} 处。',columns=['来源','位置','片段'],
                rows=rows,sources=refs,total=total,review=0)


# The grammar compiles to Python field selections, never to user-supplied SQL.
METRICS = {
    '销售额': ('销售额','销售金额','订单金额','销售收入','成交额','成交金额'),
    '报销金额': ('报销金额','报销额','报销费用','报销'),
    '费用': ('费用','费用金额','开支','支出','支出金额'),
    '回款金额': ('回款','回款额','到账金额','回款金额','收款金额'),
    '实收': ('实收','实收金额','实收款'),
    '采购金额': ('采购额','采购金额','采购成本'),
    '工资': ('工资','薪资','实发工资','实发金额'),
    '金额': ('金额',)
}
DIMENSIONS = {
    '客户': ('客户','客户名称','顾客','购货单位','客户名'),
    '门店': ('门店','销售门店','门店名称','店铺'),
    '供应商': ('供应商','供应商名称','供货商'),
    '部门': ('部门','部门名称','所属部门'),
    '区域': ('区域','地区','省份','城市','大区'),
    '分公司': ('分公司','分公司名称','分支机构'),
    '商品': ('商品','商品名称','品名','产品','产品名称'),
    '姓名': ('姓名','经办人','员工姓名','员工','报销人','申请人','人员'),
    '销售员': ('销售员','业务员','销售人员','销售代表'),
    '项目': ('项目','项目名称','项目组'),
    '状态': ('状态','订单状态','处理状态')
}
DATES = ('日期','下单日期','订单日期','业务日期','报销日期','交易日期','时间','下单时间','销售日期','支付时间','付款日期')
ZH_NUM = {'一':1,'两':2,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十二':12}
SCALE = {'元':2,'万元':6,'分':0}


def iso(value):
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise ValueError('日期参数请使用 YYYY-MM-DD') from None


def row_date(value, calendar):
    value = norm(value)
    if re.fullmatch(r'\d{8}',value):
        return dt.date(int(value[:4]),int(value[4:6]),int(value[-2:]))
    m = re.fullmatch(r'(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?'
                     r'(?:[ t](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?',value)
    if m:
        year,month,day,hour,minute,second = map(int,m.groups('0'))
        try:
            return dt.datetime(year,month,day,hour,minute,second).date()
        except ValueError:
            raise ValueError('日期或时刻无效') from None
    if calendar is not None and re.fullmatch(r'\d{1,7}(?:\.\d+)?',value):
        serial = int(value.split('.')[0])
        if (calendar or serial>60) and serial<=2958465:
            return dt.date(1904 if calendar else 1899,1 if calendar else 12,1 if calendar else 30)+dt.timedelta(days=serial)
    raise ValueError('日期不明')


def month(d, offset):
    years, m = divmod(d.month-1+offset,12)
    return dt.date(d.year+years,m+1,1)


def number(raw):
    return int(raw) if raw.isdigit() else ZH_NUM[raw]


def dates(q,job,inactive,growth):
    end = iso(job['as-of']) if job.get('as-of') else dt.date.today()
    first, prior = None,None
    windows = list(re.finditer(r'(\d+|十二|[一两二三四五六七八九十])个月',q))
    window = windows[0] if windows else None
    fixed = re.search(r'(?<!\d)(\d{4})年(?:(\d{1,2})月)?',q)
    date_hits = re.findall(r'(?<!\d)\d{4}年(?:\d{1,2}月)?|今年|去年|本年|本月|这个月|上个?月|上周|本周|这周|昨天|今天',q)
    require(len(date_hits)+len(windows)<=1,'请只选一个统计期，跨期可使用 --from 和 --to')
    if job.get('from') or job.get('to'):
        require(not date_hits and not window,'起止参数和问题中只能指定一种日期范围')
        first,end = iso(job['from']) if job.get('from') else dt.date.min, iso(job['to']) if job.get('to') else end
    elif window:
        n = number(window[1])
        require(1<=n<=96,'月份区间应在 1 至 96 之间')
        first = month(end,1-n)
        if growth:
            prior = month(first,-n)
    elif fixed:
        year, mon = int(fixed[1]),int(fixed[2] or 1)
        require(1<=year<=9999 and 1<=mon<=12,'年份或月份无效，请填写有效的统计期')
        first = dt.date(year,mon,1)
        end = dt.date(year,12,31) if not fixed[2] or mon==12 else dt.date(year,mon+1,1)-dt.timedelta(days=1)
    elif re.search(r'上个?月',q):
        first,end = month(end,-1),month(end,0)-dt.timedelta(days=1)
    elif re.search(r'本月|这个月',q):
        first = month(end,0)
    elif '今年' in q or '本年' in q:
        first = dt.date(end.year,1,1)
    elif '去年' in q:
        first,end = dt.date(end.year-1,1,1),dt.date(end.year-1,12,31)
    elif '上周' in q:
        first = end-dt.timedelta(days=end.weekday()+7)
        end = first+dt.timedelta(days=6)
    elif '本周' in q or '这周' in q:
        first = end-dt.timedelta(days=end.weekday())
    elif '昨天' in q or '今天' in q:
        first = end = end-dt.timedelta(days=int('昨天' in q))
    elif job.get('as-of'):
        first = dt.date.min
    if inactive or growth:
        require(first and first!=dt.date.min,'请说明统计区间，例如最近三个月')
    require(not first or first<=end,'查询开始日期晚于结束日期')
    if growth and not prior:
        prior = first-dt.timedelta(days=(end-first).days+1)
    return first,end if first else None,prior


def cents(value,unit):
    raw = norm(value).removeprefix('¥').strip()
    suffix = re.search(r'(万元|元|分)$',raw)
    if suffix:
        require(suffix[1]==unit,'单元格金额单位与列单位不符，请先统一单位')
        raw = raw[:suffix.start()].strip()
    if not re.fullmatch(r'[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?',raw):
        raise ValueError('金额格式错误')
    whole,_,frac = raw.replace(',','').lstrip('+-').partition('.')
    scale = SCALE[unit]
    if len(whole)>16 or frac[scale:].strip('0'):
        raise ValueError('金额精度超过分')
    return (-1 if raw.startswith('-') else 1)*int(whole+frac[:scale].ljust(scale,'0'))


def money(n):
    return ('-' if n<0 else '')+str(abs(n)//100)+'.'+str(abs(n)%100).zfill(2)


def field(s):
    match = re.fullmatch(r'(.+?)(?:\((万元|元|分)\)|/(万元|元|分))?',norm(s),re.DOTALL)
    return match[1],match[2] or match[3] or '元'


def amount_unit(header):
    # --value can name any column, bypassing the normal metric alias lookup.
    name,unit = field(header)
    require(not re.search(r'(?:\([^()]+\)|/[^/]+|[百千万亿美欧日港]元|港币|英镑|usd|hkd|eur|jpy|gbp)$',name),
            '金额列单位只支持元、万元或分，请在副本中核对单位并规范列名')
    return unit


def infer(q, mapping):
    hits = [(len(word),key,word) for key,words in mapping.items() for word in words if word in q]
    if not hits:
        return None
    hits.sort(reverse=True)
    return hits[0][1]


def resolve(headers, name, aliases=None):
    if not name:
        return None
    options = aliases or (norm(name),)
    hits = [i for i,h in enumerate(headers) if norm(h)==norm(name)]
    if not hits:
        hits = [i for i,h in enumerate(headers) if field(h)[0]==norm(name)]
    if not hits:
        hits = [i for i,h in enumerate(headers) if field(h)[0] in options]
    require(len(hits)<=1,'字段有多种解释，请指定准确的列名 '+name)
    return hits[0] if hits else None


COMPARISON = re.compile(r'(达到|不低于|不超过|超过|大于等于|大于|高于|小于等于|小于|低于|至少|至多|>=|<=|>|<|≥|≤)\s*([+-]?\d+(?:\.\d+)?)\s*(万元|元|分)?')


def check_words(q,job):
    # Reject unknown qualifiers instead of silently answering an unfiltered question.
    rest = q
    vocabulary = {word for mapping in (DIMENSIONS,METRICS) for words in mapping.values() for word in words}
    vocabulary.update(norm(job[k]) for k in ('value','group') if job.get(k))
    vocabulary.update("""
        帮我 查一下 请问 统计一下 请 查 查找 查询 统计 汇总 合计 总和 平均值 平均 均值 多少 谁 哪个 哪些
        一下 看看 给我 列出 显示 算一下 帮忙 请帮忙 算 计算 榜 排行榜 名单 占据 最高值 结果 呢 总共
        有 的 人 了 是 为 一共 共 总 全部 各个 各 每个 每位 按照 按 分组 看 一下 分别 贡献
        记录数 行数 几笔 几条 笔数 订单数 多少笔 多少条 多少行 计数 下单量 排名 排行 排序 最多 最少 最低 最高
        最大 最小 最快 最高 最慢 降序 升序 从低到高 从高到低 前 名 top
        增长率 增长 增幅 最近 连续 近 已经 过去 未 没有 没 无 再 下单 订单 购买 交易 不活跃 沉睡
        今年 本年 去年 上个月 上月 本月 这个月 本周 上周 这周 昨天 今天 个月 已
        达到 不低于 不超过 超过 大于等于 大于 高于 小于等于 小于 低于 至少 至多
        已完成 已取消 已退款 已付款 未付款 只 计算 只看 且 并且
    """.split())
    rest=re.sub(r'(?:\d+|十二|[一两二三四五六七八九十])个月','',rest)
    rest=re.sub(r'(?:前|top)\s*(?:\d+|十二|[一两二三四五六七八九十])','',rest)
    rest=re.sub(r'\d{4}年(?:\d{1,2}月)?','',rest)
    rest=COMPARISON.sub('',rest)
    rest=re.sub(r'\((?:万元|元|分)\)','',rest)
    rest=re.sub('|'.join(re.escape(v) for v in sorted(vocabulary,key=len,reverse=True) if v),'',rest)
    rest=re.sub(r'[\s,。?!]+','',rest)
    require(not rest,'无法识别限定词「'+rest[:32]+'」，请用 --where 字段=值 筛选，或指定 --group 和 --value')


# Match whole aliases longest-first. 金额 inside 报销金额 is not a second metric.
METRIC_WORDS = {word:key for key,words in METRICS.items() for word in words}
METRIC_PATTERN = re.compile('|'.join(sorted(METRIC_WORDS,key=len,reverse=True)))


def criteria(job):
    q = norm(job['question'])
    require(not re.search(r'\b(?:select|from|delete|alter|drop|insert|update|attach|pragma)\b|;|--|/\*',q),
            '仅支持中文统计问题，不接受 SQL 或脚本')
    # Values can themselves contain words like 门店, 今年 or 费用.
    inline = re.compile(r'(?:^|[ ,])([\w]{1,24})=([^ ,?]+)')
    inline_filters = inline.findall(q)
    q = inline.sub(' ',q)
    inactivity = r'(?:未|没有|没|无)(?:再)?(?:下单|订单|购买|交易)|不活跃|沉睡客户'
    inactive = bool(re.search(inactivity,q))
    unhandled = re.sub(inactivity+'|未付款','',q)
    require(not re.search('没有|未|没|无',unhandled),'不支持此否定条件，请用 --where 字段=值 明确指定要统计的记录')
    growth = '增长' in q or '增幅' in q
    counting = bool(re.search(r'几笔|几条|笔数|订单数|多少笔|多少条|记录数|行数|多少行|计数|下单量',q))
    mean = '平均' in q or '均值' in q
    require(not any(term in q for term in ('同比','中位数','环比','毛利率','净利率','占比','去重','不等于','排除','不包含')),
            '这个问题超出查询语法。可先筛选数据，或用 analyze 进行同比环比分析。')
    require(int(inactive)+int(growth)+int(counting)+int(mean)<=1,'请每次只询问一种统计口径')
    # Reject a second grouping key instead of silently picking the longest alias.
    aliases = {word:key for key,words in DIMENSIONS.items() for word in words}
    dimension_text = re.sub(r'状态(?:已完成|已取消|已退款|已付款|未付款)','',q)
    dimensions = set(re.findall('|'.join(sorted(aliases,key=len,reverse=True)),dimension_text))
    require(len(dimensions)<=1,'一次只支持一个分组字段。请分别查询，或用 --where 限定另一列')
    dim = job.get('group') or infer(q,DIMENSIONS)
    direct = re.search(r'按(?:照)?(?:每个|各个)?('+'|'.join(sorted((x for a in DIMENSIONS.values() for x in a),key=len,reverse=True))+')',q)
    if direct and not job.get('group'):
        dim = infer(direct[1], DIMENSIONS)
    if not dim and ('谁' in q or '的人' in q):
        dim='姓名'
    if inactive:
        dim = dim or '客户'
    metric_text = q.replace('报销人','')
    metrics = set(re.findall('(?:'+METRIC_PATTERN.pattern+r')(?:\((?:万元|元|分)\))?',metric_text))
    require(len(metrics)<=1 and not ((inactive or counting) and (metrics or job.get('value'))),
            '每次请只查询一个指标，例如先查销售额，再查回款金额或订单数')
    metric = None if inactive or counting else job.get('value') or next(iter(metrics),None)
    require(metric or inactive or counting,'请说明金额字段，例如按客户汇总销售额。全文查找请用 search。')
    require(not growth or dim,'增长比较需指定分组，例如最近六个月哪个部门的费用增长最快')
    require(not ('单笔' in q or '每笔' in q),'金额条件按分组汇总，不能代替单行筛选，请先筛选原表')
    filters=[]
    for cond in job.get('where',[]):
        key,eq,val = cond.partition('=')
        require(key.strip() and eq and val.strip(),'--where 请使用 字段=值')
        filters.append((key.strip(),val.strip()))
    for key,val in inline_filters:
        if key in ('金额','销售额','报销金额'):
            raise ValueError('金额条件请使用大于、小于等比较词')
        filters.append((key,val))
    check_words(q,job)
    states = re.findall(r'已完成|已取消|已退款|已付款|未付款',q)
    require(len(set(states))<=1,'每次只筛选一个状态')
    if states:
        specified = [norm(v) for k,v in filters if '状态' in k]
        require(all(v==states[0] for v in specified),'问题和筛选参数的状态不一致，请核对后再查')
        if not specified:
            filters.append(('状态',states[0]))
        if not direct and not job.get('group') and dim=='状态':
            dim=infer(q.replace('状态',''), DIMENSIONS)
    if not job.get('group') and dimensions:
        dim = next(iter(dimensions))
    bounds = list(COMPARISON.finditer(q))
    if bounds:
        require(not (inactive or growth or counting),'阈值筛选仅支持金额合计或均值')
        require(not re.search(r'\d,\d|\d万(?!元)',q),'金额请使用纯数字及元或万元')
    limit = job['limit']
    top = re.search(r'(?:前|top)\s*(\d+|十二|[一两二三四五六七八九十])',q)
    if top:
        limit = min(limit,number(top[1]))
        require(limit>0,'排名数量需大于零')
    return dict(q=q,inactive=inactive,growth=growth,counting=counting,mean=mean,dim=dim,metric=metric,
                reverse=not re.search(r'最低|最少|最小|最慢|升序|从低到高',q),filters=filters,bounds=[(b[0],b[1],cents(b[2],b[3] or '元')) for b in bounds],limit=limit,
                dates=dates(q,job,inactive,growth))


def binding(part,job,c):
    headers = json.loads(part['headers'])
    if not headers:
        return None
    dim = c['dim']
    metric = c['metric']
    group = resolve(headers,dim,None if job.get('group') else DIMENSIONS.get(infer(dim or '',DIMENSIONS)))
    amount = resolve(headers,metric,None if job.get('value') else METRICS.get(METRIC_WORDS.get(metric)))
    if (dim and group is None) or (metric and amount is None):
        return None
    conditions=[]
    for key,val in c['filters']:
        pos=resolve(headers,key,DIMENSIONS.get(key))
        if pos is None:
            return None
        conditions.append((pos,val))
    first,end,prior=c['dates']
    daycol=None
    if first:
        daycol=resolve(headers,job.get('date') or '日期',None if job.get('date') else DATES)
        if daycol is None:
            return None
    return dict(part=part,group=group,amount=amount,conditions=conditions,date=daycol,status=status_columns(headers),
                unit=amount_unit(headers[amount]) if amount is not None else None)


def passes(value,bound):
    symbol=bound[1]
    n=bound[2]
    if symbol in ('达到','不低于','大于等于','至少','>=','≥'):
        return value>=n
    if symbol in ('不超过','小于等于','至多','<=','≤'):
        return value<=n
    return value>n if symbol in ('超过','大于','高于','>') else value<n


def aggregate(db,job,c,bindings):
    from library_query_units import check_unit
    first,end,prior = c['dates']
    groups, invalid, warnings = {}, set(), []
    unit_review, unit_fields = 0, {}
    review = 0
    for rule in bindings:
        part = rule['part']
        cal = part['calendar'] if part['file'].lower().endswith('.xlsx') else None
        headers = json.loads(part['headers'])
        sql = 'SELECT cells,line,issue,units FROM records WHERE part=?'
        for item in db.execute(sql,(part['id'],)):
            values = json.loads(item['cells'])

            def value(index):
                return values[index] if index<len(values) else ''

            units = json.loads(item['units']) if item['units'] else {}
            def conflict(index,role):
                if index is None or not units:
                    return None
                kind = units.get(str(index))
                if kind=='invalidDate':
                    return '字段「'+headers[index]+'」的 Excel 日期序号或时刻无效，请核对原表日期'
                return check_unit(kind,role,headers[index])

            # A trustworthy filter may exclude a record. An ambiguous unit
            # must never be treated as either an exact match or a mismatch.
            mismatch = False
            unit_error = None
            for k,v in rule['conditions']:
                problem = conflict(k,'filter')
                if problem:
                    unit_error = unit_error or (k,problem)
                elif norm(value(k))!=norm(v):
                    mismatch = True
                    break
            if mismatch:
                continue
            key = value(rule['group']) if c['dim'] else '全部'
            # Recheck the stored status without modifying the snapshot.
            state = source_status(rule['status'], values) if rule['status'] else ''
            try:
                if state:
                    raise ValueError('源表未通过审核（'+state+'）')
                if item['issue']:
                    raise ValueError(item['issue'])
                # Restrict the date window before validating an unused amount.
                date_problem = conflict(rule['date'],'date')
                if date_problem:
                    unit_error = (rule['date'],date_problem)
                elif first:
                    d = row_date(value(rule['date']),cal)
                    if d>end or (not c['inactive'] and d<(prior or first)):
                        continue
                else:
                    d = None
                for role in ('group','amount'):
                    problem = conflict(rule[role],role)
                    if problem:
                        unit_error = unit_error or (rule[role],problem)
                if unit_error:
                    column,reason = unit_error
                    label = headers[column]
                    unit_fields[label] = unit_fields.get(label,0)+1
                    unit_review += 1
                    raise ValueError(reason)
                require(key,'分组为空')
                amount = 1 if rule['amount'] is None else cents(value(rule['amount']),rule['unit'])
            except (ValueError,OverflowError) as e:
                review += 1
                if key and state not in EXCLUDED:
                    invalid.add(key)
                if len(warnings)<6:
                    warnings.append({**source(part,item['line']),'reason':str(e)})
                continue
            g = groups.setdefault(key,{'n':0,'sum':0,'base':0,'nbase':0,'recent':None,'proof':None})
            if c['inactive']:
                if g['recent'] is None or d>g['recent']:
                    g['recent'] = d
                    g['proof'] = source(part,item['line'])
                g['n'] += 1
            elif prior and d<first:
                g['base'] += amount
                g['nbase'] += 1
            else:
                g['sum'] += amount
                g['n'] += 1
                if not g['proof']:
                    g['proof'] = source(part,item['line'])
    data, held = [], len(invalid)
    for name,g in groups.items():
        if name in invalid:
            continue
        n = g['n']
        if c['inactive']:
            if g['recent']>=first:
                continue
            score = (end-g['recent']).days
            row = [name,g['recent'].isoformat(),score,n]
        elif c['growth']:
            if not n or not g['nbase'] or g['base']<=0:
                held += 1
                review += 1
                if len(warnings)<6:
                    warnings.append(dict(group=name,reason='缺少可比期间或基数非正'))
                continue
            score=(g['sum']-g['base'])*100/g['base']
            row=[name,money(g['base']),money(g['sum']),f'{score:.2f}%']
        else:
            score=g['sum']
            if c['mean']:
                score=(-1 if score<0 else 1)*((abs(score)*2+n)//(2*n))
            if not all(passes(score,b) for b in c['bounds']):
                continue
            row=[name,n] if c['counting'] else [name,money(score),n]
        data.append((score,row,g['proof']))
    data.sort(key=lambda x:((-x[0] if c['reverse'] else x[0]),x[1][0]))
    shown=data[:c['limit']]
    metric = c['metric'] or '记录数'
    columns=[c['dim'] or '范围']
    if c['inactive']:
        columns+=['最近下单日期','距今（天）','历史记录数']
    elif c['growth']:
        columns+=['对照期（元）','本期（元）','增长率']
    elif c['counting']:
        columns+=['记录数']
    else:
        columns+=[metric+('均值' if c['mean'] else '合计')+'（元）','记录数']
    if not shown:
        text='没有符合条件的可核实记录。'
    elif c['inactive']:
        text='有 '+str(len(data))+' 个'+c['dim']+'在该区间没有记录。'
    else:
        best=shown[0][1]
        name=best[0] if c['dim'] else '全部记录'
        if c['growth']:
            text=f'{name}的{metric}增长率为 {best[3]}。'
        elif c['counting']:
            text=f'{name}共 {best[1]} 条记录。'
        else:
            text=name+'的'+metric+('平均值' if c['mean'] else '合计')+'为 '+best[1]+' 元。'
        tied=sum(x[0]==data[0][0] for x in data)
        if c['dim']:
            text+='共 '+str(len(data))+' 组，按'+columns[-1 if c['growth'] else 1]+('降序' if c['reverse'] else '升序')+'排列。'
            if tied>1:
                text+=f'首位并列 {tied} 组。'
    scope=[]
    if first:
        if prior:
            scope.append(f'对照期 {prior} 至 {first-dt.timedelta(days=1)}')
        scope.append(('截至 '+str(end)) if first==dt.date.min else f'统计期 {first} 至 {end}')
    else:
        scope.append('全部日期')
    scope.extend(k+'='+v for k,v in c['filters'])
    if c['bounds']:
        scope.append('按分组统计后判断 '+'且'.join(b[0] for b in c['bounds']))
    if c['inactive']:
        scope.append('基于历史记录，未自动排除取消和退款')
    if c['counting']:
        scope.append('按明细行计数')
    if len(bindings)>1:
        scope.append(f'合并 {len(bindings)} 张表，未跨表去重')
    if review:
        text+=f'发现 {review} 个问题，暂缓 {held} 个有明细的分组，结果仅供核对。'
        if unit_review:
            text+=f'其中 {unit_review} 行单位不符，请核实所选字段和原表。'
    text+=' '+'，'.join(scope)+'。'
    used=[]
    for rule in bindings:
        part=rule['part']
        headers=json.loads(part['headers'])
        used.append(dict(file=part['file'],sheet=part['sheet'],
                         fields={k:headers[rule[k]] for k in ('group','date','amount') if rule[k] is not None}))
    return dict(answer=text,columns=columns,rows=[x[1] for x in shown],
                sources=[x[2] for x in shown],total=len(data),review=review,warnings=warnings,tables=used,
                **({'unitReview':unit_review,'unitFields':unit_fields} if unit_review else {}))


def ask(db,job):
    c=criteria(job)
    bindings=[b for part in parts_for(db,job) if (b:=binding(part,job,c))]
    require(bindings,'没有同时满足分组、金额、日期及筛选字段的表，请核对索引报告并指定实际列名')
    if len(bindings)>1 and not job.get('all'):
        choices='、'.join(x['part']['file']+' / '+x['part']['sheet'] for x in bindings[:5])
        raise ValueError('多个表可以回答，请用 --file 或 --sheet 选择一个，确认口径后可传 --all 合并。候选为 '+choices)
    return aggregate(db,job,c,bindings)


def main(job):
    if job['cmd']=='index':
        return index(job)
    file=Path(job['folder'])/DB
    require(not file.is_symlink() and file.is_file(),'未找到办公库，请先 index，查询时传库目录')
    db=sqlite3.connect(file.resolve().as_uri()+'?mode=ro&immutable=1',uri=True)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.row_factory=sqlite3.Row
        version = db.execute('PRAGMA user_version').fetchone()[0]
        require(version in (3,4,CURRENT_VERSION),'库版本不匹配，请检查软件版本或使用原始文件重建办公库')
        notice = '旧库缺少完整的数字单位或来源审核记录，仅支持全文检索。请使用 index 原始资料目录 新库目录 重建后查数。'
        require(version==CURRENT_VERSION or job['cmd']=='search',notice)
        result = search(db,job) if job['cmd']=='search' else ask(db,job)
        result['libraryVersion'] = version
        if version!=CURRENT_VERSION:
            result['answer'] += ' '+notice
        n = db.execute('SELECT omitted FROM history').fetchone()[0] if db.execute("SELECT 1 FROM sqlite_schema WHERE name='history'").fetchone() else 0
        if n:
            result['review'] += n
            result['answer'] += ' 建库时有 '+str(n)+' 项未能完整读取，请核对索引报告。'
        return result
    finally:
        db.close()


if __name__=='__main__':
    try:
        print(dump(main(json.load(sys.stdin))))
    except Exception as error:
        sys.exit(str(error) or '本地索引操作失败')
