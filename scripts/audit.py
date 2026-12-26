"""Read-only table inspection. Never evaluate formulas or load embedded content."""
import csv
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP, localcontext
from hashlib import sha256
from pathlib import Path
import json
import re
import sys
import tempfile
import unicodedata

sys.path.insert(0, str(Path(__file__).resolve().parent))
from library import rows_csv, inspect_xlsx, row_date, source_status, status_columns
from audit_header import inspect_columns, select_rows, likely_private_header
from excel_dates import excel_date

SENSITIVE = re.compile(r'姓名|名字|联系人|员工名|真实名|客户名|收件人|员工$|^客户$|家庭|出生|性别|住址|地址|电话|手机|传真|号码|邮箱|邮件|微信|QQ|账号|帐号|账户|卡号|银行卡|税号|身份证|证件|护照|工号|社保|学号|薪|工资|奖金|收入|密码|密钥|备注|病历|诊断|^name$|phone|mail|address|password|salary|token|secret|id.?card', re.I)
PATTERN = re.compile(r'[\w.+-]{1,128}@[\w.-]{1,256}\.\w+|(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)|(?:\d[ -]?){13,19}[Xx]?|(?:身份证|电话|银行卡|姓名|住址|薪资)\s*[:：]')
DANGEROUS = re.compile(r'^\s*[=+@-]')
# Normalize separators so "First Name", "first_name" and "FirstName" match.
PRIVATE = re.compile(
    r'姓名|名字|本名|姓氏|实名|地址|住址|住处|出生|工号|卡号|联系人|紧急联系|身份证|护照|'
    r'编号.*(?:用户|客户|员工)|(?:客户|员工|学生|收件人|人员|供应商|联系人|用户)(?:id|编号|编码|姓名|名称)|'
    r'收货人|寄件人|收件人|负责人|责任人|经手人|经办人|申请人|收款人|付款人|开户|账号|户名|'
    r'联系电话|联系方式|座机|邮箱|邮件|邮编|车牌|工资|薪酬|社保|住院号|密码|令牌|密钥|'
    r'姓名拼音|联系地址|证件号|税号|备注|说明|描述|顾客|^供应商$|^客户$|^人员$|^学生$|'
    r'fullName|surname|givenName|firstName|lastName|middleName|nickName|legalName|realName|'
    r'^name|contact|mail|mobile|phone|landline|^tel|^fax|address|postcode|zipcode|passport|'
    r'personalid|identity|govid|idno|idcard|^id$|nationalid|^ssn|socialsecurity|taxid|^dob|'
    r'person|recipient|owner|author|manager|employee|staff|student|customer|client|user|supplier|'
    r'wechat|weixin|alipay|birth|gender|^sex$|^age$|salary|wage|bonus|payroll|compensation|'
    r'bank|account|iban|cardno|cardnumber|creditcard|debitcard|password|passwd|secret|token|'
    r'apikey|privatekey|remarks|notes?|comments?|description|memo|beneficiary|driverlicense|'
    r'xingming|shouji|shenfenzheng|dianhua|youxiang|dizhi|gonghao|連絡先|氏名|電話|名前|住所|'
    r'身分證|聯絡|電郵|戶名|員工|密碼|薪資|帳號|備註|^客戶$',re.I)
EXTRA_VALUE = re.compile(
    r'(?<!\d)\(?0\d{2,3}\)?[ .‐‑–—-]?(?:\d[ .‐‑–—-]?){6,7}\d(?!\d)|'
    r'(?<!\d)(?:\+?86[ .‐‑–—-]?)?1[3-9]\d[ .‐‑–—-]?\d{4}[ .‐‑–—-]?\d{4}(?!\d)|'
    r'(?<!\d)\+\d[\d ()-]{7,24}\d(?!\d)|(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)|'
    r'(?<!\d)\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\d)|'
    r'(?:phone|email|mobile|address|password|token|wechat|account|姓名|住址|号码|账号|联系方式|'
    r'流水号|操作人|经办人|收款人|负责人|工资|实发金额|应发金额|附件路径|身份证号)\s*[:=]|'
    r'(?:省|市|区|县).{1,18}(?:路|街|巷|道|村).{0,12}(?:号|栋|室)|(?:\d[ -]?){13,19}[Xx]?',re.I)


def normalized(value):
    return ''.join(c for c in unicodedata.normalize('NFKC',value) if unicodedata.category(c)!='Cf').strip()


# An exported audit trail often duplicates values under a generic label.
# Match whole column names so status, file counts and ordinary totals survive.
TRACE_FIELD = re.compile(
    r'(?:补列|匹配)*(?:原值|清洗值|原金额与单位|单位核对|来源表|来源工作表|来源文件|来源文件或行号|来源路径|来源|'
    r'上期值|本期值|原始值|旧值|新值|(?:修改|改动|变更|调整|更新)(?:前|后)(?:值|内容|数据)?|'
    r'(?:原|交易|回款|银行|支付|转账|收款|业务|银行交易)?流水(?:号|编号|ID)|'
    r'交易单号|交易号|支付单号|付款单号|银行回单号|'
    r'操作人|操作员|审批人|审核人|修改人|变更人|执行人|创建人|提交人|'
    r'操作日志|操作内容|操作记录|操作详情|变更记录|变更内容|修改记录|审计日志|'
    r'文件名|原文件名|文件名称|原文件路径|文件路径|源文件|目标路径|目标文件|归档路径|'
    r'附件(?:路径|名称|名|链接|文件名|文件路径)|Word文件|PDF文件|归属候选|'
    r'字段内容|字段值|原始内容|原始文本|原文|提取(?:值|内容|原文|结果|文本|字段值|字段内容)|待办原文|期限原文|'
    r'任务内容|待办事项|任务备注|审批意见|跟进记录|沟通记录|'
    r'(?:应发|实发|税前|税后)(?:合计|总额|金额|数)?(?:元)?|'
    r'(?:劳务报酬|个人所得税|代扣个税|个税|(?:住房|个人|个人住房)?公积金|津贴|加班费)(?:元)?|'
    r'fileName|filePath|sourceFile|attachmentPath|attachmentName|transactionId|'
    r'oldValue|newValue|previousValue|currentValue|grossPay|netPay|auditLog|operationLog)\d*',re.I)


def confidential(field):
    key=re.sub(r'[\s_./()\[\]—-]+','',normalized(field))
    return TRACE_FIELD.fullmatch(key) or SENSITIVE.search(key) or PRIVATE.search(key)


def suspicious(value):
    value=normalized(value)
    return ('@' in value and re.search(r'\S@\S',value)) or PATTERN.search(value) or EXTRA_VALUE.search(value)


def total_price(q,u):
    with localcontext() as ctx:
        ctx.prec=60
        return (q*u).quantize(Decimal('.01'),rounding=ROUND_HALF_UP)


ID = r'(?:订单号|订单编号|单号|流水号|工号|学号|员工编号|合同编号|发票号码|身份证号|身份证号码)'
AMOUNT = r'(?:金额|销售额|订单金额|总价|合计金额|应收金额|实收金额|货款|总金额)(?:[（(]元[)）])?'
LEVELS = ('高','中','低')

def column(n):
    name = ''
    while n > 0:
        n, r = divmod(n-1, 26)
        name = chr(65+r)+name
    return name


def split(v):
    return [x.strip() for x in re.split('[,，、]', v or '') if x.strip()]


def number(s):
    s = s.lstrip('￥¥')
    if not re.fullmatch(r'[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?',s) or len(s)>24:
        return None
    try:
        return Decimal(s.replace(',',''))
    except InvalidOperation:
        return None


def date(s, xlsx, offset):
    try:
        return row_date(s,bool(offset) if xlsx else None)
    except (ValueError,OverflowError):
        pass
    return None


def sheets(file, *, include_raw=False, include_styles=False):
    if file.suffix.lower()=='.xlsx':
        yield from inspect_xlsx(file,include_raw=include_raw,include_styles=include_styles)
    elif file.suffix.lower() in ('.csv','.tsv'):
        if include_raw:
            yield '文本',{},((line,[v.strip() for v in row],{},False,row) for line,row,_ in rows_csv(file,strip=False))
        else:
            yield '文本',{},((line,values,{},False) for line,values,_ in rows_csv(file))
    else:
        raise ValueError('支持 XLSX、CSV 或 TSV，请先将旧表另存为其中一种')


def summary_label(values):
    return next((v.rstrip(':：') for v in values[:2] if re.fullmatch(r'(?:合计|总计|小计|汇总)[:：]?',v)),None)


# Match clean.mjs: Unicode space separators and tabs, never internal whitespace
# or embedded line breaks. Dates must be unambiguous text without a time.
EDGE_SPACES = '\t \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000'
CONTROL_PREFIX = re.compile(r'^[\s\x00-\x1f\x7f-\x9f]+')
DATE_COLUMN = re.compile(r'日期|时间|生日|入职日|离职日|开始日|结束日|到期日|下单日|付款日|发货日|签收日|签订日|(?:^|[ _-])date(?:$|[ _-])',re.I)
# Unlike free-form text suggestions, require a date label, not a field
# merely mentioning a date, such as 日期编号 or 时间戳.
EXCEL_DATE_COLUMN = re.compile(
    r'(?:日期|时间|生日|出生年月日|(?:入职|离职|开始|结束|到期|下单|付款|发货|签收|签订|生效|'
    r'截止|结算|开票|记账|交易|收款|交付|到货|生产)日|(?:^|[ _-])date|date of birth)'
    r'(?:\d+|\s*\([ymd年月日./ -]+\))?$',re.I)
DAY_TEXT = re.compile(r'(?:\d{8}|\d{4}([./-])\d{1,2}\1\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日)',re.ASCII)


def can_normalize_day(text):
    if not DAY_TEXT.fullmatch(text) or int(text[:4])<100:
        return False
    day=date(text,False,None)
    return day is not None and text!=day.isoformat()


def unsafe_cell(cell):
    if isinstance(cell,str):
        if not cell or cell[0].isalnum():
            return False
        value=CONTROL_PREFIX.sub('',normalized(cell))
        return bool(DANGEROUS.match(value) and not re.fullmatch(r'[+-](?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?',value,re.ASCII))
    kind,raw,_=cell
    if kind=='n':
        try:
            return not abs(float(raw))<1e15
        except ValueError:
            return True
    return kind=='e'


class CleanHints:
    """Collect a conservative, per-worksheet suggestion without saving cell values."""
    def __init__(self,header,hidden,styles=(),date1904=None):
        self.status=status_columns(header)
        self.columns={j:k for j,k in enumerate(header)
                      if j+1 not in hidden and len(k)<=500 and k!='*' and not re.search(r'[,，、\x00-\x1f]',k)
                      and not suspicious(k) and not DANGEROUS.match(normalized(k))}
        self.date_columns={j for j,k in self.columns.items() if DATE_COLUMN.search(k)}
        self.styles,self.date1904=styles,date1904
        self.excel_columns={j for j,k in self.columns.items()
                            if styles and EXCEL_DATE_COLUMN.search(normalized(k))}
        self.excel_dates=set()
        self.trim,self.dates,self.seen=set(),set(),set()
        self.duplicates=0

    def collect(self,values,raw):
        first=next((v for v in values if v),'')
        if not first or summary_label([first]) or source_status(self.status,values) or any(map(unsafe_cell,raw)):
            return
        # Include types, row lengths, styles of numeric cells and original
        # whitespace. Keep only a fixed-size digest for each distinct row.
        digest=sha256(json.dumps(raw,ensure_ascii=False,separators=(',',':')).encode()).digest()
        if digest in self.seen:
            self.duplicates+=1
            return
        self.seen.add(digest)
        for j,cell in enumerate(raw):
            if j not in self.columns or not cell:
                continue
            if not isinstance(cell,str):
                # Use the original OOXML numeric token. Display-rounded values
                # can silently discard a fractional day or a time component.
                if j in self.excel_columns and j not in self.excel_dates:
                    day,_=excel_date(cell,self.styles,self.date1904)
                    if day:
                        self.excel_dates.add(j)
                continue
            text=cell.strip(EDGE_SPACES)
            if cell!=text:
                self.trim.add(j)
            if j in self.date_columns and j not in self.dates and can_normalize_day(text):
                self.dates.add(j)

    def result(self):
        result={'trim':[self.columns[j] for j in sorted(self.trim)],
                'dates':[self.columns[j] for j in sorted(self.dates)],'duplicateRows':self.duplicates}
        if self.excel_dates:
            result['excelDates']=[self.columns[j] for j in sorted(self.excel_dates)]
        return result


def previous(job):
    if not job.get('previous'):
        return {},0
    history = {}
    row=job.get('previous-header')
    file=Path(job['previous'])
    chosen=job.get('previous-sheet')
    if not chosen and file.suffix.lower()==Path(job['file']).suffix.lower()=='.xlsx':
        chosen=job.get('sheet')
    pages=0
    for name,_,rows in sheets(file,include_raw=row is not None):
        if chosen and name!=chosen:
            continue
        pages+=1
        if row is not None:
            _,rows=select_rows(rows,row,name,masking=False)
        header=None
        for record in rows:
            _,values,fx,_=record[:4]
            if not any(values) and not (row is not None and fx):
                continue
            if header is None:
                header=values
                if row is not None and any(suspicious(k) for k in header):
                    raise ValueError(f'{name} 第 {row} 行表头疑似含个人数据，请核对表头行号')
                continue
            if values==header or summary_label(values):
                continue
            history[name]=history.get(name,(header,0))
            history[name]=(header,history[name][1]+1)
        if row is not None and name not in history:
            raise ValueError(f'{name} 第 {row} 行表头后没有可比的明细，请检查表头位置')
    if not history:
        raise ValueError('上期没有可比的明细或缺少指定工作表')
    return history,pages


def safe(s):
    return "'"+s if isinstance(s,str) and DANGEROUS.match(normalized(s)) else s


def scoped_fields(job,selected):
    if 'sheet-fields' not in job:
        return {}
    raw=job['sheet-fields']
    hint='--sheet-fields 请填写非空的工作表名和列名配对列表，例如 [["员工","部门代号"],["订单","客户简称"]]'
    if not isinstance(raw,str):
        raise ValueError(hint)
    if len(raw.encode('utf8'))>65536:
        raise ValueError('--sheet-fields 超过 64 KiB，请减少按页选择的列')
    try:
        pairs=json.loads(raw)
    except (ValueError,RecursionError):
        raise ValueError(hint) from None
    if not isinstance(pairs,list) or not pairs:
        raise ValueError(hint)
    if len(pairs)>1000:
        raise ValueError('--sheet-fields 最多可选择 1000 对工作表和列')
    scoped={}
    for n,pair in enumerate(pairs,1):
        if (not isinstance(pair,list) or len(pair)!=2 or
                not all(isinstance(v,str) and normalized(v) and '\0' not in v for v in pair)):
            raise ValueError(hint+f'，请检查第 {n} 项')
        sheet,field=pair
        if job.get('sheet') and sheet!=job['sheet']:
            raise ValueError(f'--sheet-fields 第 {n} 项不属于 --sheet 所选工作表，请移除或重新选表')
        fields=scoped.setdefault(sheet,set())
        if field in fields or field in selected:
            raise ValueError(f'--sheet-fields 第 {n} 项与已选列重复，请保留一项')
        fields.add(field)
    return scoped


def process(job, folder):
    file=Path(job['file'])
    masking=job['cmd']=='mask'
    row=job.get('header')
    prior_row=job.get('previous-header')
    if file.is_symlink() or (job.get('previous') and Path(job['previous']).is_symlink()):
        raise ValueError('请直接指定原件，不支持符号链接')
    try:
        hist,prior_pages=previous(job)
    except ValueError as exc:
        if prior_row is not None and not str(exc).startswith('上期'):
            raise ValueError('上期表格中'+str(exc)) from exc
        raise
    threshold=float(job.get('threshold',30))
    if not 0<threshold<1e9:
        raise ValueError('请给出正的行数变化提醒百分比')
    result=dict(total=0,review=0,levels={k:0 for k in LEVELS},issues=[],sheets=[],masked=0,fields=[],dryRun=folder is None)
    if row is not None:
        result['header']=row
    if prior_row is not None:
        result['previousHeader']=prior_row
    if masking:
        result['maskBySheet']=[]
    required=split(job.get('required'))
    selected=split(job.get('fields'))
    scoped=scoped_fields(job,set(selected))
    pending=set(scoped)
    missing=set(required+selected+split(job.get('key')))
    evidence=[]
    samples={level:[] for level in LEVELS}
    def warn(where,col,level,reason,tip):
        result['review']+=1
        result['levels'][level]+=1
        entry=[name,where,col,level,reason,tip]
        # Bound preview memory while keeping late high-risk issues visible.
        if len(samples[level])<20:
            samples[level].append(entry)
        if folder:
            evidence.append(entry)
    by_sheet,comparisons=[],[]
    for name,meta,stream in sheets(file,include_raw=not masking or row is not None,include_styles=not masking):
        if job.get('sheet') and name!=job['sheet']:
            continue
        if masking and meta.get('hidden'):
            raise ValueError('工作簿含隐藏页，请用 --sheet 明确选择一张可见表')
        if meta.get('hidden'):
            warn('整表','','中','工作表已隐藏','确认该工作表是否仍需参与统计')
        hidden=set(meta.get('hiddenColumns',[]))
        for j in sorted(hidden):
            warn(column(j),'','中','隐藏列','核对是否含敏感数据或应计入的项目')
        offset=0
        if row is not None:
            offset,stream=select_rows(stream,row,name,masking=masking)
        first_detail=True
        summary={'name':name,'rows':0}
        result['sheets'].append(summary)
        header=None
        hints=None
        seen,aliases,sums,invalid={}, {}, {}, set()
        grand,grand_invalid={},set()
        out=None
        try:
            for record in stream:
                line,values,fx,hidden_row=record[:4]
                if not any(values) and not fx:
                    continue
                if header is None:
                    header=values
                    heading=f'{name} 第 {line} 行' if row is not None else name+' 的首个非空行'
                    if not header or len(set(header))!=len(header) or not all(header) or fx:
                        raise ValueError(heading+' 需要唯一、完整的纯文本表头')
                    if (row is not None or masking) and any(suspicious(k) for k in header):
                        raise ValueError(heading+'表头疑似含个人数据，请核对表头行号')
                    if masking and (hidden_row or hidden):
                        raise ValueError('含隐藏表头或列，请先在副本中删除不应导出的内容')
                    if hidden_row and row is not None:
                        warn(str(line),'','中','表头行已隐藏','请确认选择了正确的表头行')
                    missing.difference_update(header)
                    keys=split(job.get('key')) or [k for k in header if re.fullmatch(ID,k)][:1]
                    if not set(keys+required+selected).issubset(header):
                        if masking:
                            raise ValueError(heading+' 缺少指定字段。请从「所有选中表都要遮盖的列」移除非共有列，重新预演后点「仅遮盖此表」，或用 --sheet-fields 按页指定')
                        raise ValueError(heading+' 缺少指定字段，请检查字段名称或用 --sheet 选表')
                    idx={k:i for i,k in enumerate(header)}
                    amounts=[k for k in header if re.fullmatch(AMOUNT,k)]
                    qty=next((k for k in header if k in ('数量','件数','销售数量','采购数量')),None)
                    price=next((k for k in header if k in ('单价','含税单价','单价（元）')),None)
                    identity=next((k for k in header if k in ('客户编号','客户编码','客户ID')),None)
                    customer=next((k for k in header if k in ('客户','客户名','客户名称')),None)
                    if (not masking and not hidden_row and not meta.get('hidden')
                            and len({normalized(k).lower() for k in header})==len(header)
                            and not any(map(unsafe_cell,header))):
                        # Formulas and cells are local to the selected table.
                        # Hidden columns and all user-facing locations are absolute.
                        hints=CleanHints(header,{j-offset for j in hidden if j>offset},
                                         meta.get('dateStyles',()),meta.get('date1904'))
                    if masking:
                        if any(DANGEROUS.search(normalized(k)) for k in header):
                            raise ValueError(heading+'表头疑似含公式，请先用副本改为普通字段名')
                        extra=scoped.get(name,set())
                        if extra and name not in pending:
                            raise ValueError('--sheet-fields 命中重名工作表，请先在副本中改为不同的名称')
                        if not extra.issubset(header):
                            raise ValueError(heading+' 缺少 --sheet-fields 指定的列，请按当前表头重新选择')
                        pending.discard(name)
                        manual=set(selected)|extra
                        marked=manual|{k for k in header if confidential(k)}
                        # Task ledgers and extraction logs can repeat names in
                        # the original sentence or in a generic value column.
                        if {'任务编号','负责人','经办人','责任人','负责人候选','截止日期','截止时间','任务状态'}.intersection(header):
                            marked.update({'任务','事项','建议动作'}.intersection(header))
                        if '字段' in header or '字段名' in header:
                            marked.update({'值','内容','文本'}.intersection(header))
                        if {'文件','同内容组','近版本组'}.issubset(header):
                            marked.update({'文件','同内容组','近版本组'})
                        if {'归属','缺件','需复核','结论'}.issubset(header):
                            marked.add('归属')
                        result['fields']=sorted(set(result['fields'])|marked)
                        coverage={'name':name,'header':line,'rows':0,'hiddenRows':0,'columns':[
                            {'name':k,'mode':'manual' if k in manual else 'auto' if k in marked else 'value',
                             'masked':0,'nonempty':0} for k in header]}
                        result['maskBySheet'].append(coverage)
                        if folder:
                            out=(folder/f"脱敏表-{len(result['sheets']):02d}.csv").open('x',encoding='utf-8-sig',newline='')
                            writer=csv.writer(out,quoting=csv.QUOTE_ALL)
                            writer.writerow(header)
                    continue
                if len(values)>len(header) or any(j>len(header) for j in fx):
                    if masking or row is not None:
                        raise ValueError(f'{name} 第 {line} 行超出表头，已停止导出')
                    # A standalone title can look like a one-column header.
                    # Never use a truncated row to recommend removing copies.
                    if any(values[len(header):]) or any(j>len(header) for j in fx):
                        hints=None
                    warn(str(line),'','高','明细超出表头','请核对表头行、错列和分隔符。若前面是标题，请选实际列名行')
                values=(values+['']*len(header))[:len(header)]
                if hidden_row:
                    warn(str(line),'','中','隐藏行','核对行内容，脱敏副本不会包含此行')
                    if masking:
                        coverage['hiddenRows']+=1
                        continue
                if first_detail and not hidden_row and not fx:
                    first_detail=False
                    if values!=header and likely_private_header(values):
                        if masking and any(confidential(v) and k not in marked for k,v in zip(header,values)):
                            raise ValueError(f'{name} 第 {line} 行疑似为敏感列的表头，已停止导出。请先核对表头行号，或整列遮盖后重试')
                        if not masking:
                            hints=None
                            warn(str(line),'','高','明细开头疑似为敏感列的表头','请检查表头上方是否还有标题，选择真正的列名行后重试')
                if masking:
                    clean=[]
                    for j,(k,v) in enumerate(zip(header,values),1):
                        stats=coverage['columns'][j-1]
                        if j in fx or v:
                            stats['nonempty']+=1
                        if j in fx or (v and (k in marked or suspicious(v) or normalized(v).startswith('='))):
                            v='[已遮盖]'
                            stats['masked']+=1
                            result['masked']+=1
                            if k not in result['fields']:
                                result['fields'].append(k)
                        clean.append(safe(v))
                    if out:
                        writer.writerow(clean)
                    coverage['rows']+=1
                    result['total']+=1
                    summary['rows']+=1
                    continue
                def get(k):
                    return values[idx[k]] if k in idx else ''
                def flag(k,level,reason,tip):
                    warn(column(offset+idx[k]+1)+str(line),k,level,reason,tip)
                for j,formula in fx.items():
                    if j<=len(header):
                        bad=re.search(r'#REF!|#DIV/0!|#VALUE!|#N/A|\[.+\]|WEBSERVICE\(',formula,re.I)
                        flag(header[j-1],'高' if bad else '低','可疑公式或错误引用' if bad else '公式待核对','在本地核对引用范围与计算结果，程序不执行公式')
                if values==header:
                    warn(str(line),'','中','明细内重复表头','核对后移除重复表头')
                    continue
                label=summary_label(values)
                if label:
                    overall=label=='总计'
                    expected,blocked=(grand,grand_invalid) if overall else (sums,invalid)
                    for k in amounts:
                        actual=number(get(k))
                        if k in expected and k not in blocked and idx[k]+1 not in fx and actual is not None and expected[k]!=actual:
                            if overall:
                                flag(k,'高','总计与全部明细不一致','核对整张表的明细，避免将小计重复算入')
                            else:
                                flag(k,'高','合计与前段明细不一致','核对上个汇总行之后的明细范围及舍入')
                    sums.clear()
                    invalid.clear()
                    continue
                summary['rows']+=1
                result['total']+=1
                if hints and not hidden_row and not fx:
                    hints.collect(values,record[4])
                for k in dict.fromkeys(required+keys):
                    if not get(k):
                        flag(k,'高','关键字段为空','回查原始记录，不要补零')
                key=tuple(get(k) for k in keys) if keys else tuple(values)
                if all(key) or not keys:
                    if key in seen:
                        flag((keys or header)[0],'高' if keys else '中',f'疑似重复，首次在第 {seen[key]} 行','确认是否同一订单多条明细，再决定是否合并')
                    else:
                        seen[key]=line
                for k in amounts:
                    n=number(get(k))
                    if n is None or idx[k]+1 in fx:
                        invalid.add(k)
                        grand_invalid.add(k)
                        if idx[k]+1 not in fx:
                            flag(k,'中','金额为空或格式异常','请确认金额与单位')
                    else:
                        sums[k]=sums.get(k,Decimal(0))+n
                        grand[k]=grand.get(k,Decimal(0))+n
                        q,u=number(get(qty)),number(get(price))
                        if q is not None and u is not None and total_price(q,u)!=n:
                            flag(k,'高','数量乘单价与金额不一致','核实折扣、税费与单价口径')
                dates={}
                for j,(k,v) in enumerate(zip(header,values),1):
                    if not v or j in fx:
                        continue
                    if re.search('日期|时间|入职日|离职日|开始日|结束日|到期日',k):
                        day=date(v,file.suffix.lower()=='.xlsx',meta.get('date1904'))
                        # The generic reader deliberately rejects 1900 serials
                        # <= 60. Only a verified date-only cell can establish a
                        # real day before Excel's fictitious February 29.
                        if day is None and meta.get('dateStyles') and meta['date1904'] is False:
                            iso,_=excel_date(record[4][j-1],meta['dateStyles'],False)
                            if iso and iso<'1900-03-01':
                                day=date(iso,False,None)
                        if not day:
                            flag(k,'中','日期格式或日历值异常','核对年月日，建议使用 YYYY-MM-DD')
                        else:
                            dates[k]=day
                    if '手机' in k and not re.fullmatch(r'(?:\+?86)?1[3-9]\d{9}',re.sub(r'[ -]','',v)):
                        flag(k,'中','手机号格式异常','确认区号和数字位数')
                    if '身份证' in k and not re.fullmatch(r'[1-9]\d{16}[\dXx]',v):
                        flag(k,'中','身份证号格式异常','按文本核对长度与末位，不据此验证身份')
                    if re.match(r'^#(?:REF!|N/A|VALUE!|DIV/0!|NUM!|NAME\?|NULL!)',v):
                        flag(k,'高','错误值','核对公式与来源单元格')
                    if v.startswith('='):
                        flag(k,'中','文本可能被识别为公式','请作为纯文本导入核实')
                for a,b in [('开始','结束'),('入职','离职'),('下单','发货'),('发货','签收'),('签订','到期')]:
                    left=next((k for k in dates if a in k),None)
                    right=next((k for k in dates if b in k),None)
                    if left and right and dates[left]>dates[right]:
                        flag(right,'高','日期先后异常','核对'+left+'与'+right)
                if get(identity) and get(customer):
                    pair=aliases.setdefault(get(identity),(get(customer),line))
                    if pair[0]!=get(customer):
                        flag(customer,'中',f'同一客户编号名称不同，首次在第 {pair[1]} 行','核对是否更名或录入错误')
            if row is not None and not summary['rows']:
                raise ValueError(f'{name} 第 {row} 行表头后没有可处理的明细，请检查表头位置')
            if not masking:
                suggestion=hints.result() if hints else {'trim':[],'dates':[],'duplicateRows':0}
                if row is not None:
                    suggestion['header']=row
                by_sheet.append({'name':name,**suggestion})
            if hist:
                comparisons.append((name,header,summary['rows']))
        finally:
            if out:
                out.close()
    if pending:
        raise ValueError('--sheet-fields 未命中指定工作表或表头，请检查表名和表头后重试')
    if not result['sheets'] or missing or not result['total']:
        raise ValueError('无可处理明细或未命中指定工作表、字段')
    if not masking:
        result['cleanBySheet']=by_sheet
        result['cleanHints']={k:list(dict.fromkeys(field for item in by_sheet for field in item[k])) for k in ('trim','dates')}
        result['cleanHints']['duplicateRows']=sum(item['duplicateRows'] for item in by_sheet)
    # Wait until all selected pages have been seen before pairing differently
    # named sheets. A single prior sheet cannot stand in for several reports.
    unmatched=set(hist)
    for name,header,count in comparisons:
        prior_name=next(iter(hist)) if prior_pages==len(comparisons)==1 else name
        prior=hist.get(prior_name)
        unmatched.discard(prior_name)
        if not prior or header!=prior[0]:
            warn('表头','','中','上期未找到同名表或字段顺序变化','核对两期工作表和字段')
        if prior and prior[1] and abs(count-prior[1])*100>=prior[1]*threshold:
            warn('整表','','中',f"明细行数变化达到 {threshold:g}%（{prior[1]} 至 {count}）",'检查报送范围、重复和漏报')
    for name in sorted(unmatched):
        warn('整表','','高','上期工作表本期未找到','核实是否漏报或改名')
    result['issues']=[entry for level in LEVELS for entry in samples[level]][:20]
    if folder:
        if not masking:
            evidence.sort(key=lambda x:LEVELS.index(x[3]))
            with (folder/'体检清单.csv').open('x',encoding='utf-8-sig',newline='') as f:
                writer=csv.writer(f,quoting=csv.QUOTE_ALL)
                writer.writerow(['工作表','位置','字段','风险','问题','建议'])
                writer.writerows([safe(x) for x in row] for row in evidence)
        else:
            (folder/'分享前请读.txt').write_text('仅分享复核过的脱敏表。已移除公式、隐藏行和原文件元数据。未识别的自由文本、简称及组合信息仍可能识别个人，请逐列复核。',encoding='utf8')
        (folder/'内部核验.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
    return result


def main(job):
    if 'sheet-fields' in job and (job.get('inspect') or job.get('cmd')!='mask'):
        raise ValueError('--sheet-fields 仅用于脱敏 mask，查看列名时请移除')
    if job.get('inspect'):
        return inspect_columns(job,sheets,suspicious,normalized)
    for key in ('header','previous-header'):
        if key in job and (type(job[key]) is not int or not 1<=job[key]<=1048576):
            raise ValueError(('上期' if key=='previous-header' else '')+'表头行请填写 1 至 1048576 的整数')
    for key in ('previous-header','previous-sheet'):
        if key in job and (job['cmd']!='check' or not job.get('previous')):
            raise ValueError(f'上期参数 --{key} 只能在体检时和 --previous 一起使用')
    if job.get('dry-run'):
        return process(job,None)
    output=Path(job['output'])
    if output.exists() or output.is_symlink():
        raise ValueError('输出已存在，请选新目录')
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent,prefix='.office-dazi-') as temp:
        result=process(job,Path(temp))
        output.mkdir(mode=0o700)
        for f in Path(temp).iterdir():
            f.rename(output/f.name)
        result['output']=str(output)
        return result

if __name__=='__main__':
    try:
        print(json.dumps(main(json.load(sys.stdin)),ensure_ascii=False))
    except Exception as e:
        sys.exit(str(e))
