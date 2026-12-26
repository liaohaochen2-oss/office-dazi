"""Interpret per-cell units for local library queries, without parsing business values."""
import json
import re


# Keep the complete trace signature in sync with row-status.mjs lookupUnits.
# A standalone business column called 补列_原单位 is not provenance.
_TRACE = ('补列状态', '核对说明', '主表行号', '参照行号')
_MARKER = re.compile(r'补列_原单位(?:_[0-9]+)?')
_CLEAN = re.compile(r'清洗_原单位(?:_[0-9]+)?')
_SIGNED = re.compile(r'^\{.*?"办公搭子"\s*:\s*"清洗(?:/|\\/)', re.S)
_KINDS = {'百分比': 'percentage', '时间或局部日期': 'partial'}
_INVALID = '补列单位记录与表头不符，请使用完整的补列结果，或从原表重新补列'
_BAD_CLEAN = '清洗单位记录损坏或与表头不符，请检查百分比、时间和日期序号，使用完整的清洗结果或从原表重新清洗'


def _marker(headers, col):
    if col < len(_TRACE) or not _MARKER.fullmatch(headers[col]):
        return False
    return all(field == label or re.fullmatch('补列_' + label + r'(?:_[0-9]+)?', field)
               for label, field in zip(_TRACE, headers[col-len(_TRACE):col]))


def _object(pairs):
    # JSON's usual last-key-wins behavior could silently discard a restriction.
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError(_INVALID)
    return result


def _fields(raw, clean):
    """A matching clean column name alone never authenticates a unit record."""
    if clean and not raw.startswith('{'):
        return None
    try:
        fields = json.loads(raw, object_pairs_hook=_object)
    except (ValueError, RecursionError):
        if clean and not _SIGNED.search(raw):
            return None
        raise ValueError(_BAD_CLEAN if clean else _INVALID) from None
    if clean:
        if not isinstance(fields, dict) or '办公搭子' not in fields:
            return None
        signature = fields.pop('办公搭子')
        if signature != '清洗/v1':
            if (isinstance(signature, str) and signature.startswith('清洗/')) or _SIGNED.search(raw):
                raise ValueError(_BAD_CLEAN)
            return None
    elif not isinstance(fields, dict) or not fields:
        raise ValueError(_INVALID)
    return fields


def lookup_markers(headers):
    """Compile a row reader once per table. Keys in its result are zero-based."""
    markers = [(j, bool(_CLEAN.fullmatch(name))) for j, name in enumerate(headers)
               if _marker(headers, j) or _CLEAN.fullmatch(name)]
    if not markers:
        return lambda row: {}
    index = {field: j for j, field in enumerate(headers)}
    if len(index) != len(headers):
        raise ValueError(_INVALID)

    def read(row):
        result, calendars = {}, {}
        for j, clean in markers:
            if j >= len(row) or row[j] is None:
                continue
            raw = str(row[j]).strip()
            if not raw:
                continue
            # A repeated header is handled as a source-row issue, not JSON.
            if raw == headers[j] and len(row) >= len(headers) and all(
                    str(row[i]).strip() == name for i, name in enumerate(headers)):
                return {}
            fields = _fields(raw, clean)
            if fields is None:
                continue
            error = _BAD_CLEAN if clean else _INVALID
            for key, names in fields.items():
                # Unconverted serials are not ordinary amounts or ISO dates.
                serial = clean and key in ('日期序号1900', '日期序号1904')
                unit = 'partial' if serial else _KINDS.get(key)
                if not unit or not isinstance(names, list) or not names:
                    raise ValueError(error)
                for name in names:
                    if not isinstance(name, str) or name not in index or index[name] == j:
                        raise ValueError(error)
                    col = index[name]
                    if serial and calendars.setdefault(col, key) != key:
                        raise ValueError(error)
                    # Repeated lookups carry forward prior markers. Identical
                    # entries agree; conflicting ones cannot be interpreted.
                    if result.setdefault(col, unit) != unit:
                        raise ValueError(error)
        return result

    return read


_UNIT = {'percentage': '百分比', 'partial': '时间、时长、局部日期或未转换的日期序号', 'date': '完整日期'}
_HINT = {
    'amount': '不能作为金额，请改选实际金额列',
    'date': '不能作为日期，请改选包含完整年月日的列',
    'group': '用作分组不可靠，请改选名称或编号列',
    'filter': '用作筛选条件不可靠，请核对原表并改选筛选列',
}


def check_unit(kind, role, header):
    """Return a localized review reason only for an incompatible field use.

    Plain cells still go through the caller's ordinary value validation.
    A confirmed date is usable as a date or as its normalized text label.
    """
    if role not in _HINT:
        raise ValueError('不支持的查数用途，请核对所选字段')
    if kind is None or (kind == 'date' and role != 'amount'):
        return None
    label = _UNIT.get(kind)
    problem = '为' + label if label else '的数字格式未知，无法确认单位'
    return '字段「' + header + '」' + problem + '，' + _HINT[role]
