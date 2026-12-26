"""Conservative Excel numeric date recognition, using original OOXML text."""
import datetime as dt
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import posixpath
import re
import sys
import tempfile
from xml.etree import ElementTree as ET
from zipfile import ZipFile

_UNKNOWN = '数字没有明确的年月日格式，请核对后改为 YYYY-MM-DD 文本'
_TIME = '格式含时间，不能只保留日期，请核实时间部分'
_STYLE = '无法核实数字格式，请在副本中核对日期'
_NUMBER = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?')
# Only harmless separators/units may be literal. Do not infer a date from
# words inside quotes, escaped letters, conditions, colors or numeric masks.
_SEPARATORS = frozenset('年月日./- ,，\u00a0')
_LOCALE = re.compile(r'\[\$-(?:[0-9a-f]{3,4}|[a-z]{2,3}-[a-z]{2})\]', re.I)
_DATE_TOKEN = re.compile(r'y+|m+|d+')


class _Problem(ValueError):
    """Only our own fixed explanations may be returned to the caller."""


def _format_reason(code):
    if not code or len(code) > 512:
        return _UNKNOWN
    code = code.lower().strip()
    # A final text section cannot change rendering of a non-negative number.
    if code.endswith(';@'):
        code = code[:-2]
    if ';' in code:
        return _UNKNOWN
    if code.startswith(('[$-f400]', '[$-systime]')):
        return _TIME
    match = _LOCALE.match(code)
    if match:
        code = code[match.end():]
    tokens = []
    pos = 0
    while pos < len(code):
        ch = code[pos]
        pos += 1
        if ch in _SEPARATORS:
            continue
        if ch == '"':
            end = code.find('"', pos)
            if end < 0 or any(c not in _SEPARATORS for c in code[pos:end]):
                return _UNKNOWN
            pos = end + 1
            continue
        if ch == '\\':
            if pos >= len(code) or code[pos] not in _SEPARATORS:
                return _UNKNOWN
            pos += 1
            continue
        if ch in 'hs:' or code.startswith(('[h', '[m', '[s', 'am/pm', 'a/p'), pos-1):
            return _TIME
        token = _DATE_TOKEN.match(code, pos-1)
        if not token:
            return _UNKNOWN
        tokens.append(token.group())
        pos = token.end()
    if ''.join(t[0] for t in tokens) not in ('ymd', 'dmy', 'mdy'):
        return _UNKNOWN
    if not all(t in ('yy', 'yyyy', 'm', 'mm', 'mmm', 'mmmm', 'd', 'dd') for t in tokens):
        return _UNKNOWN
    return ''


def _id(value):
    text = str(value)
    return int(text) if re.fullmatch(r'[0-9]{1,9}', text) else -1


def _tag(node):
    return node.tag.rsplit('}', 1)[-1]


def _metadata(z, key, limit=8*1024*1024):
    if z.getinfo(key).file_size > limit:
        raise _Problem('工作簿元数据过大，请拆分后再试')
    return ET.fromstring(z.read(key))


def _target(rel):
    if rel.get('TargetMode', 'Internal') != 'Internal':
        return ''
    target = rel.get('Target', '').replace('\\', '/')
    path = posixpath.normpath(posixpath.join('xl', target)).lstrip('/')
    return path if path.startswith('xl/') else ''


def read_styles(z):
    """Map cellXfs indices to conversion blockers. Missing styles never imply dates."""
    try:
        key = 'xl/styles.xml'
        if 'xl/_rels/workbook.xml.rels' in z.namelist():
            rels = _metadata(z, 'xl/_rels/workbook.xml.rels')
            paths = [_target(rel) for rel in rels if rel.get('Type', '').endswith('/styles')]
            if len(paths) > 1:
                return ()
            if paths:
                key = paths[0]
        if not key or z.namelist().count(key) != 1:
            return ()
        root = _metadata(z, key, 16*1024*1024)
        if _tag(root) != 'styleSheet':
            return ()
        custom = {}
        xfs = None
        for group in root:
            kind = _tag(group)
            if kind not in ('numFmts', 'cellXfs'):
                continue
            if 'count' in group.attrib and _id(group.get('count')) != len(group):
                return ()
            if kind == 'numFmts':
                for fmt in group:
                    if _tag(fmt) == 'numFmt':
                        n = _id(fmt.get('numFmtId'))
                        custom[n] = _STYLE if n in custom else _format_reason(fmt.get('formatCode'))
            else:
                if xfs is not None:
                    return ()
                xfs = group
        if xfs is None:
            return ()
        result = []
        for xf in xfs:
            if _tag(xf) != 'xf':
                return ()
            n = _id(xf.get('numFmtId'))
            if n < 0 or xf.get('applyNumberFormat', '1') not in ('1', 'true'):
                reason = _STYLE
            elif n in custom:
                # Conflicting definitions of a built-in number mask are unsafe.
                reason = custom[n] if n >= 164 or n in (14, 15, 30, 31) else _STYLE
            elif n in (14, 15, 30, 31):
                reason = ''
            elif n in (18, 19, 20, 21, 22, 32, 33, 45, 46, 47):
                reason = _TIME
            else:
                reason = _UNKNOWN
            result.append(reason)
        return tuple(result)
    except Exception:
        # The rest of the workbook remains usable for a text-only inspection.
        return ()


def excel_date(cell, styles, date1904):
    """Return (ISO date or None, review reason). Never round the original serial."""
    if not isinstance(cell, tuple) or len(cell) != 3 or cell[0] != 'n':
        return None, '请核对原单元格类型，仅转换数字日期'
    _, raw, style = cell
    if type(date1904) is not bool:
        return None, '工作簿日期系统不明确，请核对 1900 或 1904 日历'
    index = _id(style)
    if not isinstance(styles, tuple) or not 0 <= index < len(styles):
        return None, _STYLE
    if styles[index]:
        return None, styles[index]
    if not isinstance(raw, str) or len(raw) > 256 or not _NUMBER.fullmatch(raw.strip()):
        return None, '数字日期原值无效，请核对原表'
    try:
        number = Decimal(raw)
    except InvalidOperation:
        return None, '数字日期原值无效，请核对原表'
    if number != number.to_integral_value():
        return None, '日期序号含小数，可能有隐藏时间，不能直接截断'
    low, high = (0, 2957003) if date1904 else (1, 2958465)
    if not low <= number <= high:
        return None, '日期序号超出工作簿日历范围，请核对原表'
    serial = int(number)
    if not date1904 and serial == 60:
        return None, '1900 日历的序号 60 对应不存在的 1900-02-29，请核对原表'
    base = dt.date(1904, 1, 1) if date1904 else dt.date(1899, 12, 31)
    days = serial - int(not date1904 and serial > 60)
    return (base + dt.timedelta(days=days)).isoformat(), ''


def _sheet(z, name):
    names = z.namelist()
    if len(set(names)) != len(names):
        raise _Problem('工作簿含重复条目，请另存为新的 XLSX')
    if sum(i.file_size for i in z.infolist()) >= 2**31:
        raise _Problem('工作簿解压后超过 2 GiB，请分批处理')
    book = _metadata(z, 'xl/workbook.xml')
    calendars = [node.get('date1904', '0') for node in book if _tag(node) == 'workbookPr']
    if len(calendars) > 1 or calendars and calendars[0] not in ('true', 'false', '0', '1'):
        raise _Problem('工作簿日期系统不明确，请核对 1900 或 1904 日历')
    date1904 = bool(calendars and calendars[0] in ('1', 'true'))
    sheets = [s for group in book if _tag(group) == 'sheets' for s in group
              if _tag(s) == 'sheet' and s.get('name') == name]
    if len(sheets) != 1:
        raise _Problem('无法唯一确定所选工作表，请核对工作表名称')
    rid = next((v for k, v in sheets[0].attrib.items() if k.endswith('}id')), None)
    rels = _metadata(z, 'xl/_rels/workbook.xml.rels')
    paths = [_target(rel) for rel in rels if rid and rel.get('Id') == rid]
    if len(paths) != 1 or not paths[0].startswith('xl/worksheets/') or paths[0] not in names:
        raise _Problem('无法定位日期所在工作表，请在副本中核对工作簿')
    return paths[0], date1904


def _column(ref, line, last):
    if not ref:
        return last + 1
    match = re.fullmatch(r'([A-Za-z]{1,3})([1-9][0-9]{0,6})', ref)
    if not match or int(match[2]) != line:
        raise _Problem('日期单元格与原行号不一致，请核对原表')
    col = 0
    for c in match[1].upper():
        col = col * 26 + ord(c) - 64
    return col


def _cells(z, key, columns, after, styles, calendar):
    # Reuse the workbook reader's streaming XML cursor. No shared strings,
    # values from other worksheets, or formula caches are needed.
    from library import walk_xml
    last = 0
    for row in walk_xml(z, key, 'row'):
        line = _id(row.get('r', last+1))
        if not last < line <= 1048576:
            raise _Problem('工作表行号异常，请核对日期位置')
        last = line
        if line <= after:
            continue
        col = 0
        for cell in row:
            if _tag(cell) != 'c':
                continue
            current = _column(cell.get('r'), line, col)
            if not col < current <= 16384:
                raise _Problem('工作表列号异常，请核对日期位置')
            col = current
            if col not in columns or cell.get('t', 'n') != 'n':
                continue
            if any(_tag(n) == 'f' for n in cell):
                continue
            values = [n.text for n in cell if _tag(n) == 'v']
            if not values or values == [None]:
                continue
            if len(values) != 1 or len(values[0]) > 256 or not _NUMBER.fullmatch(values[0].strip()):
                raise _Problem(f'第 {line} 行第 {col} 列的原始数字无法核实，请检查原表')
            raw = values[0]
            date, why = excel_date(('n', raw, cell.get('s', '0')), styles, calendar)
            yield [line, col, raw, date, why]


def _run(stream):
    line = stream.readline(512*1024)
    if not line.endswith(b'\n'):
        raise _Problem('日期列参数无效，请重新选择工作表和表头')
    job = json.loads(line)
    columns, after, name = job.get('columns'), job.get('after'), job.get('sheet')
    if not (isinstance(name, str) and name and type(after) is int and 1 <= after <= 1048576
            and isinstance(columns, list) and 0 < len(columns) <= 16384
            and all(type(j) is int and 1 <= j <= 16384 for j in columns)
            and len(set(columns)) == len(columns)):
        raise _Problem('请核对工作表、表头行和日期列位置')
    with tempfile.SpooledTemporaryFile(max_size=8*1024*1024) as source:
        while chunk := stream.read(1024*1024):
            source.write(chunk)
        with ZipFile(source) as z:
            key, calendar = _sheet(z, name)
            styles = read_styles(z)
            result = bytearray(b'{"calendar":"' + (b'1904' if calendar else b'1900') + b'","cells":[')
            for i, record in enumerate(_cells(z, key, set(columns), after, styles, calendar)):
                if i:
                    result.extend(b',')
                result.extend(json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode())
                if len(result) > 30*1024*1024:
                    raise _Problem('日期列数据量过大，请减少所选列或将工作表分批清洗')
            result.extend(b']}\n')
            return result


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        sys.stdout.buffer.write(_run(sys.stdin.buffer))
    except _Problem as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit('无法读取工作簿日期，请确认文件为未加密的有效 XLSX')
