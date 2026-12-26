"""Bound physical header selection to one worksheet, without buffering records."""
from itertools import chain
from pathlib import Path
import re
import unicodedata

_PREFIX = re.compile(r'^[\s\x00-\x1f\x7f-\x9f]+')


def _key(value):
    text = ''.join(c for c in unicodedata.normalize('NFKC', value)
                   if unicodedata.category(c) != 'Cf')
    return _PREFIX.sub('', text).rstrip().casefold()


# A value like a person's name is often indistinguishable from a short label.
# For a manually chosen mask header, require evidence of a field, never merely
# a row of distinct text. Do not quote any candidate cells in an exception.
_FIELD = re.compile(
    r'(?:姓名|名字|氏名|联系人|收件人|经办人|负责人|客户|员工|人员|学生|用户|供应商|'
    r'部门|单位|公司|岗位|职位|职务|班级|年级|地区|区域|城市|省份|地址|住址|性别|年龄|'
    r'手机|手机号|手机号码|电话|电话号码|联系方式|身份证|证件|号码|证件号|身份证号|'
    r'邮箱|邮件|微信|微信号|账号|帐号|账户|卡号|银行卡号|银行卡|护照号|税号|邮编|'
    r'银行|工资|薪资|奖金|税额|金额|收入|支出|数量|单价|总价|余额|序号|序列|工号|学号|'
    r'编号|编码|代码|日期|时间|名称|订单号|单号|项目|品名|商品|产品|规格|类型|状态|'
    r'类别|备注|说明|描述|内容|字段|标识|客户名|用户名|密码|密钥|生日|标签|'
    r'流水号|操作人|操作日志|附件路径|实发金额|应发金额|字段名|字段值|字段内容|待办原文|上期值|本期值|'
    r'name|phone|mail|email|mobile|id|address|department|dept|team|date|status|amount|'
    r'customer|employee|company|staff|contact|order|code|number|salary|notes?|value|title)'
    r'(?:\([^()]*\)|\d+)?$')


def _field(text):
    value = re.sub(r'[\s_-]+', '', text)
    prefix = re.match(r'^(?:联系|所属|客户|真实|员工|职工|人员|收货|学生|用户|所在|工作|'
                      r'家庭|订单|交易|电子|证件|身份证|入职|收件人|姓名|first|last|full|'
                      r'user|staff|employee|company|home|customer|order)', value)
    return bool(_FIELD.fullmatch(value) or prefix and _FIELD.fullmatch(value[prefix.end():]))


_STRONG_LABELS = re.compile(
    r'(?:姓名|真实姓名|员工姓名|客户姓名|学生姓名|联系人|联系地址|收件人|手机|手机号|手机号码|联系电话|'
    r'身份证|身份证号|证件号|邮箱|电子邮件|银行卡号|工号|学号|工资|薪资|护照号|'
    r'流水号|操作人|操作日志|附件路径|实发金额|应发金额|字段值|字段内容|待办原文|上期值|本期值|'
    r'name|fullname|mobile|phone|email|idcard|salary|password)')


def likely_private_header(values):
    # A one-column title does not trigger a width mismatch. A second line of
    # labels such as “姓名” can then leave all names below it unprotected.
    keys = [re.sub(r'[\s_-]+', '', _key(v)) for v in values if v]
    return bool(keys) and any(_STRONG_LABELS.fullmatch(k) for k in keys) and all(map(_field, keys))


def _possible_table(values):
    cells = [_key(v) for v in values if v]
    if len(cells) > 1:
        # Explicit metadata pairs can legitimately share a row above the table.
        return not all(re.match(r'^(?:单位|制表人|制表日期|期间|统计期|日期|说明|来源):.+', k)
                       for k in cells)
    return bool(cells and cells[0] != '说明' and _field(cells[0]))


def _validate(values, fx, mask=False):
    keys = [_key(v) for v in values]
    if fx or any(k.startswith(('=', '+', '-', '@')) for k in keys):
        raise ValueError('表头含公式或疑似公式，请改用纯文本列名')
    if not keys or not all(keys) or len(set(keys)) != len(keys):
        raise ValueError('表头含空白或重复列名，请选择有完整且唯一列名的一行')
    if mask and (not any(map(_field, keys)) or
                 any('@' in k or re.fullmatch(r'[\d\s./()+-]+', k) for k in keys)):
        raise ValueError('无法确认所选表头是列名，可能选中了明细。请核对行号和常见字段名，如姓名、部门')


def select_rows(stream, row, name, masking=False):
    """Return the left offset and a single-pass, rebased record stream."""
    if type(row) is not int or not 1 <= row <= 1048576:
        raise ValueError('表头行应为 1 至 1048576 的整数')
    label = f'{name} 第 {row} 行'
    source = iter(stream)
    skipped_table = False
    for record in source:
        line, values, fx, hidden = record[:4]
        if line < row:
            if masking and not skipped_table:
                skipped_table = _possible_table(values)
            continue
        if line != row:
            break
        if fx:
            raise ValueError(label + ' 所选表头含公式，请选择纯文本列名')
        used = [j for j, value in enumerate(values) if value]
        if not used:
            raise ValueError(label + ' 所选表头是空行，请选择有列名的一行')
        if skipped_table:
            raise ValueError(label + ' 所选表头之前疑似已有列名或明细，脱敏已停止。请核对表头行号')
        left, end = used[0], used[-1] + 1
        try:
            _validate(values[left:end], fx, masking)
        except ValueError as exc:
            raise ValueError(label + ' ' + str(exc)) from exc
        return left, _crop(chain((record,), source), left, end, name)
    raise ValueError(label + ' 所选表头行不存在、为空行或位于跨行单元格内，请填写记录起始行号')


def _crop(records, left, end, name):
    for record in records:
        line, values, fx, hidden = record[:4]
        raw = record[4] if len(record) == 5 else values
        if any(raw[:left]) or any(raw[end:]) or any(j <= left or j > end for j in fx):
            raise ValueError(f'{name} 第 {line} 行有数据或公式超出表头范围，请核对列位置和表头行')
        base = (line, values[left:end], {j-left: v for j, v in fx.items()}, hidden)
        yield (*base, raw[left:end]) if len(record) == 5 else base


def _sample(stream, hidden, suspicious, normalized):
    rows = []
    for record in stream:
        line, values, fx, hidden_row = record[:4]
        if hidden_row:
            continue
        preview = []
        for j, value in enumerate(values, 1):
            if not value or j in hidden or j in fx:
                continue
            if _PREFIX.sub('', normalized(value)).startswith(('=', '+', '-', '@')):
                continue
            if len(preview) == 5:
                preview.append('…')
                break
            preview.append('已隐藏' if suspicious(value) else
                           value[:22] + ('…' if len(value) > 22 else ''))
        if preview:
            rows.append({'row': line, 'text': ' · '.join(preview)})
        if len(rows) == 10:
            break
    return rows


def _columns(stream, name, meta, job, suspicious, normalized):
    row, masking = job.get('header'), job['cmd'] == 'mask'
    if row is not None:
        _, stream = select_rows(stream, row, name, masking)
    for record in stream:
        line, values, fx, hidden_row = record[:4]
        if not any(values) and not fx:
            continue
        if hidden_row or meta.get('hiddenColumns'):
            raise ValueError('含隐藏表头或列，请先在副本中核对隐藏内容')
        _validate(values, fx, masking)
        if any(suspicious(k) or normalized(k).startswith(('=', '+', '-', '@')) for k in values):
            raise ValueError('表头疑似含个人数据或公式，请先用副本改为普通字段名')
        return {'name': name, 'row': line, 'columns': values}
    raise ValueError('未找到非空表头，请选择其他工作表')


def inspect_columns(job, sheets, suspicious, normalized):
    """Inspect visible sheets only. Never reuse one physical row across sheets."""
    file = Path(job['file'])
    if file.is_symlink():
        raise ValueError('请直接指定原件，不支持符号链接')
    selected, show = job.get('sheet'), job.get('showRows')
    tabs, results = [], []
    # XLSX child streams must be read before advancing to the next worksheet.
    for name, meta, stream in sheets(file, include_raw=job.get('header') is not None):
        if meta.get('hidden'):
            continue
        tabs.append(name)
        if selected and name != selected:
            continue
        if not selected and len(tabs) > 1 and (show or job.get('header') is not None):
            continue
        if show:
            rows = _sample(stream, set(meta.get('hiddenColumns', [])), suspicious, normalized)
            results.append({'name': name, 'rows': rows})
        else:
            try:
                results.append(_columns(stream, name, meta, job, suspicious, normalized))
            except ValueError as exc:
                results.append({'name': name, 'error': str(exc), 'columns': []})
    if not results:
        raise ValueError('未找到所选的可见工作表，请核对工作表名')
    if not selected and len(tabs) > 1 and (show or job.get('header') is not None):
        return [{'name': name, 'chooseSheet': True} for name in tabs]
    if show and len(tabs) > 1:
        results[0]['tabs'] = tabs
    return results
