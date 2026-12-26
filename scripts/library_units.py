"""Read Excel display units for numeric library cells, without guessing from values."""
import posixpath
import re
from xml.etree import ElementTree as ET

# Keep the recognized calendar masks aligned with workbook-dates.mjs. The
# workbook's separate date1904 flag affects conversion, never classification.
_DATES = {14, 15, 22, 30, 31}
_PARTIAL = {16, 17, 18, 19, 20, 21, 27, 28, 29, 32, 33, 34, 35, 36,
            45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58}
_ORDINARY = {*range(9), 11, 12, 13, *range(37, 45), 48, 49}
_NAMESPACES = {'', '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}',
               '{http://purl.oclc.org/ooxml/spreadsheetml/main}'}
_LOCALE = re.compile(r'^\[\$-(?:[0-9a-f]{3,4}|[a-z]{2,3}-[a-z]{2})\]')
_SEP = r'[年月日时分秒./,，:\s-]'
_TOKEN = re.compile(rf'"{_SEP}*"|\\{_SEP}|{_SEP}|(y+|m+|d+|h+|s+|am/pm|a/p|0+)')
_ELAPSED = re.compile(r'hh?|mm?|ss?|\$-(?:f400|f800|sysdate|systime)')
_FORMAT_ATTRS = {k.lower(): k for k in ('numFmtId', 'applyNumberFormat', 'xfId')}


def _full_date(code):
    code = _LOCALE.sub('', code.strip().removesuffix(';@'))
    tokens = []
    pos = 0
    while pos < len(code):
        match = _TOKEN.match(code, pos)
        if not match:
            return False
        if match[1]:
            tokens.append(match[1])
        pos = match.end()
    if ''.join(t[0] for t in tokens[:3]) not in ('ymd', 'mdy', 'dmy'):
        return False
    if not all(re.fullmatch(r'yy|yyyy|m{1,4}|dd?', t) for t in tokens[:3]):
        return False
    return len(tokens) == 3 or bool(re.fullmatch(
        r'hh?(?: mm?)?(?: ss?(?: 0{1,3})?)?(?: am/pm| a/p)?', ' '.join(tokens[3:])))


def _custom(code):
    """Scan numeric sections only. Quoted, escaped or padded % is a literal."""
    if not code or not code.strip() or len(code) > 512:
        return 'unknown'
    # A trailing space can be the target of a padding or escape directive.
    code = code.lower()
    quoted = rate = temporal = False
    section = i = 0
    while i < len(code):
        c = code[i]
        i += 1
        if c == '\\' or not quoted and c in '_*':
            if i == len(code):
                return 'unknown'
            i += 1
        elif c == '"':
            quoted = not quoted
        elif quoted:
            continue
        elif c == '[':
            end = code.find(']', i)
            if end < 0 or '[' in code[i:end]:
                return 'unknown'
            if section < 3 and _ELAPSED.fullmatch(code[i:end]):
                temporal = True
            i = end + 1
        elif c == ']':
            return 'unknown'
        elif c == ';':
            section += 1
            if section > 3:
                return 'unknown'
        elif section < 3:
            if c == '%':
                rate = True
            elif c in 'ymdhs':
                temporal = True
    if quoted:
        return 'unknown'
    if rate:
        return 'percentage'
    if temporal:
        return 'date' if _full_date(code) else 'partial'
    return None


def _builtin(n):
    if n in (9, 10):
        return 'percentage'
    if n in _DATES:
        return 'date'
    if n in _PARTIAL:
        return 'partial'
    return None if n in _ORDINARY else 'unknown'


def _index(value):
    if value is None or not re.fullmatch('[0-9]{1,9}', value):
        return -1
    return int(value)


def _tag(elem):
    return elem.tag.rsplit('}', 1)[-1]


class _Metadata(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ValueError('工作簿样式不能包含文档类型声明')


def _xml(z, key, limit):
    if z.getinfo(key).file_size > limit:
        raise ValueError('工作簿样式数据过大')
    return ET.fromstring(z.read(key), parser=ET.XMLParser(target=_Metadata()))


def _styles(z):
    names = z.namelist()
    rels = 'xl/_rels/workbook.xml.rels'
    key = 'xl/styles.xml'
    if rels in names:
        if names.count(rels) != 1:
            raise ValueError('工作簿关系重复')
        root = _xml(z, rels, 8*1024*1024)
        if _tag(root) != 'Relationships':
            raise ValueError('工作簿关系无效')
        found = [rel for rel in root if rel.get('Type', '').endswith('/styles')]
        if found:
            rel = found[0]
            target = rel.get('Target', '').replace('\\', '/')
            if (len(found) != 1 or _tag(rel) != 'Relationship' or
                    rel.get('TargetMode', 'Internal') != 'Internal' or not target or ':' in target):
                raise ValueError('工作簿样式关系无效')
            key = posixpath.normpath(posixpath.join('xl', target)).lstrip('/')
            if not key.startswith('xl/') or key not in names:
                raise ValueError('工作簿样式文件缺失')
    matches = [name for name in names if posixpath.normpath(
        name.replace('\\', '/')).lstrip('/').casefold() == key.casefold()]
    if not matches:
        return None
    if matches != [key]:
        raise ValueError('工作簿样式路径重复或不明确')
    return _xml(z, key, 16*1024*1024)


def _groups(root):
    ns = root.tag.removesuffix('styleSheet')
    if _tag(root) != 'styleSheet' or ns not in _NAMESPACES:
        raise ValueError('工作簿样式无效')
    groups = {}
    for group in root:
        name = _tag(group)
        if name not in ('numFmts', 'cellStyleXfs', 'cellXfs'):
            continue
        if (name in groups or group.tag != ns+name or len(group) > 65536 or
                'count' in group.attrib and _index(group.get('count')) != len(group)):
            raise ValueError('工作簿样式序号不明确')
        expected = ns+('numFmt' if name == 'numFmts' else 'xf')
        if any(child.tag != expected for child in group):
            raise ValueError('工作簿样式表包含无法识别的元素')
        groups[name] = group
    return groups


def _unit(xf, custom, bases=None):
    # A misspelled or namespaced format attribute must not be silently
    # treated as an omitted attribute (General).
    for key in xf.attrib:
        expected = _FORMAT_ATTRS.get(key.rsplit('}', 1)[-1].lower())
        if expected and key != expected:
            return 'unknown'
    base = None
    if bases is not None and 'xfId' in xf.attrib:
        idx = _index(xf.get('xfId'))
        if not 0 <= idx < len(bases):
            return 'unknown'
        base = bases[idx]
    n = _index(xf.get('numFmtId', '0'))
    unit = custom.get(n, _builtin(n))
    apply = xf.get('applyNumberFormat')
    if apply not in (None, 'true', 'false', '0', '1'):
        return 'unknown'
    if apply in ('false', '0') and unit != base:
        return 'unknown'
    if apply is None and base is not None and unit != base:
        return 'unknown'
    return unit


def read_units(z):
    """Return a tuple indexed by cell s. Out-of-range s is unknown to callers.

    A workbook with no styles part has a single implicit General style. Broken
    metadata must not make a displayed percentage usable as a monetary amount.
    """
    try:
        root = _styles(z)
        if root is None:
            return (None,)
        groups = _groups(root)
        custom = {}
        for fmt in groups.get('numFmts', ()):
            n = _index(fmt.get('numFmtId'))
            if not 0 <= n <= 65535:
                return ('unknown',)
            unit = _custom(fmt.get('formatCode'))
            if n in custom or n < 164 and unit != _builtin(n):
                unit = 'unknown'
            custom[n] = unit
        # Older producers can omit cellStyleXfs and refer to the implicit
        # Normal style (xfId=0). All other missing references are uncertain.
        bases = tuple(_unit(xf, custom) for xf in groups.get('cellStyleXfs', ())) or (None,)
        result = tuple(_unit(xf, custom, bases) for xf in groups.get('cellXfs', ()))
        return result or ('unknown',)
    except Exception:
        # Missing ZIP entries, CRC failures or malformed XML: quarantine numeric
        # data, and leave the rest of the workbook available for text searches.
        return ('unknown',)
