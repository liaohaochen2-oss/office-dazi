"""Offline Office codec. Keep numeric serials, cached values and formula text separate."""
import sys, json, base64, posixpath, re, io, math, os
from zipfile import ZipFile, ZIP_DEFLATED
from collections import defaultdict
from lxml import etree as E
from xlsxwriter import Workbook
from xlsxwriter.utility import xl_cell_to_rowcol as rc, xl_range, xl_col_to_name
from openpyxl.styles.numbers import BUILTIN_FORMATS
from decimal import Decimal

NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
RID='{'+REL+'}id'
PKG='http://schemas.openxmlformats.org/package/2006/relationships'
def xml(raw):
    if b'<!DOCTYPE' in raw.upper(): raise ValueError('工作簿包含不支持的 XML 声明')
    return E.fromstring(raw,E.XMLParser(resolve_entities=False,no_network=True,load_dtd=False))
def dump(tree):
    return E.tostring(tree,xml_declaration=True,encoding='UTF-8',standalone=True)
def relfile(part):
    return posixpath.join(posixpath.dirname(part),'_rels',posixpath.basename(part)+'.rels')
def links(z,part):
    key=relfile(part)
    if key not in z.namelist():return {}
    return {a.get('Id'):posixpath.normpath(posixpath.join(posixpath.dirname(part),a.get('Target'))).lstrip('/')
            for a in xml(z.read(key)) if a.get('TargetMode')!='External'}
def one(items):
    if len(items)!=1:raise ValueError('无法确定透视来源，请检查工作簿关联')
    return items[0]
def pivot_read(z,part,formats):
    p=xml(z.read(part))
    cachepart=one([f for f in links(z,part).values() if 'pivotCacheDefinition' in f])
    cache=xml(z.read(cachepart))
    fields=[]
    for f in cache.findall('{*}cacheFields/{*}cacheField'):
        items=[{'text':e.get('v')} for e in f.findall('{*}sharedItems/*')]
        fields.append(dict(name=f.get('name'),sharedItems=dict(items=items)))
    source=cache.find('{*}cacheSource/{*}worksheetSource')
    records=[]
    recordfile=links(z,cachepart).get(cache.get(RID))
    if recordfile:
        for r in xml(z.read(recordfile)):
            items=[]
            for c in r:
                v=c.get('v')
                items.append({'sharedItemIndex':int(v)} if c.tag.endswith('}x') else
                             {'number':float(v)} if c.tag.endswith('}n') else {'text':v})
            records.append({'values':items})
    def indexes(key):return [int(f.get('x')) for f in p.findall('{*}'+key+'/{*}field')]
    def axes(cols):return dict(items=[dict(name=fields[i]['name']) for i in cols if i>=0])
    row,col=indexes('rowFields'),indexes('colFields')
    metrics=[];defs=[]
    for d in p.findall('{*}dataFields/{*}dataField'):
        name=fields[int(d.get('fld'))]['name']
        metrics.append(dict(field=dict(name=name),name=d.get('name',name),summarizeBy=d.get('subtotal','sum').capitalize(),
                            numberFormat=formats.get(int(d.get('numFmtId','0')),'General')))
        defs.append(dict(showDataAsEnum=d.get('showDataAs','normal')!='normal'))
    loc=p.find('{*}location')
    def yes(k,default='0'):return p.get(k,default) in ('true','1')
    hidden=any(e.get('h') in ('1','true') for e in p.findall('{*}pivotFields/{*}pivotField/{*}items/{*}item'))
    invalid=any(e.get('t','data') not in ('data','grand','default') for key in ('rowItems','colItems') for e in p.findall('{*}'+key+'/{*}i'))
    meta=dict(dataOnRows=yes('dataOnRows'),pageFields=p.find('{*}pageFields') is not None and [1] or [],
              filters=[1] if hidden or invalid or p.find('{*}filters') is not None else [],pivotFields=[],rowItems=[],columnItems=[],
              dataFields=defs,columnFields=col)
    return dict(ref=loc.get('ref').replace('$',''),keys=int(loc.get('firstDataCol')),top=int(loc.get('firstDataRow')),meta=meta,
        cache=dict(fields=fields,records=records,worksheetSourceReference=source.get('ref') if source is not None else None,
                   worksheetSourceSheet=source.get('sheet') if source is not None else None),
        layout=dict(layoutType='Compact' if yes('compact') and len(row)>1 else 'Tabular',
                    showColumnGrandTotals=yes('colGrandTotals','1'),showRowGrandTotals=yes('rowGrandTotals','1')),
        rowHierarchies=axes(row),columnHierarchies=axes(col),dataHierarchies=dict(items=metrics),filterHierarchies=dict(items=[]))

def read(data):
    with ZipFile(io.BytesIO(data)) as z:
        if len(z.filelist)>12000 or sum(x.file_size for x in z.filelist)>384*1024**2 or len(set(z.namelist()))!=len(z.filelist):
            raise ValueError('工作簿展开过大或含重复文件，请分批处理')
        part='xl/workbook.xml'
        wb=xml(z.read(part)); rels=links(z,part)
        def rich(c):
            # Apply escapes per run so a literal escape split across runs survives.
            def decode(t):
                return re.sub(r'_x([0-9a-fA-F]{4})_',lambda m:chr(int(m[1],16)),t.text or '')
            return ''.join(decode(t) for t in c.xpath('./m:t|./m:r/m:t',namespaces={'m':NS}))
        strings=[rich(c) for c in xml(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in z.namelist() else []
        styles=xml(z.read('xl/styles.xml')) if 'xl/styles.xml' in z.namelist() else E.Element('styles')
        custom={int(x.get('numFmtId')):x.get('formatCode') for x in styles.findall('{*}numFmts/{*}numFmt')}
        codes={**BUILTIN_FORMATS,**custom}
        xfs=[dict(numFmtId=int(x.get('numFmtId','0')),applyNumberFormat=x.get('applyNumberFormat') not in ('0','false'))
             for x in styles.findall('{*}cellXfs/{*}xf')] or [dict(numFmtId=0,applyNumberFormat=True)]
        pages=[];sheets=[]
        def bounds(cells):
            if not cells:return None
            a=min(x[0] for x in cells);b=min(x[1] for x in cells)
            return [a,b,max(x[0] for x in cells)-a+1,max(x[1] for x in cells)-b+1]
        for ref in wb.findall('{*}sheets/{*}sheet'):
            target=rels[ref.get(RID)]
            if '/chartsheets/' in target:continue
            page=xml(z.read(target));name=ref.get('name')
            cells=[];rows=[];formats={};occupied=[]
            for line in page.findall('{*}sheetData/{*}row'):
                styled=[]
                for c in line.findall('{*}c'):
                    addr=c.get('r')
                    if not re.fullmatch(r'[A-Z]{1,3}[1-9]\d{0,6}',addr or ''):raise ValueError('无法解析 Excel 单元格位置')
                    i,j=rc(addr)
                    if i>1048575 or j>16383:raise ValueError('无效 Excel 行列号')
                    occupied.append((i,j))
                    t=c.get('t','n');si=int(c.get('s','0'))
                    if not 0<=si<len(xfs):raise ValueError('工作簿数字样式缺失')
                    style=xfs[si]
                    if style['applyNumberFormat'] and style['numFmtId']:formats[f'{i},{j}']=codes.get(style['numFmtId'],'General')
                    v=c.findtext('{*}v');fx=c.find('{*}f')
                    formula='='+(fx.text or '#REF!') if fx is not None else None
                    if t=='s':v=strings[int(v)]
                    elif t=='inlineStr':v=rich(c.find('{*}is')) if c.find('{*}is') is not None else ''
                    elif t=='b':v=v in ('1','true')
                    elif t=='n' and v not in (None,''):
                        v=float(v)
                        if not math.isfinite(v):raise ValueError('无效数字')
                    elif t=='e' and not formula:formula='='+(v or '#VALUE!')
                    if v is None and not formula:continue
                    cells.append([i,j,v,formula])
                    if si or formula or style['numFmtId']:
                        styled.append(dict(address=addr,styleIndex=si,value=v,dataType=0 if t=='n' else 1,formula=formula))
                if styled:rows.append(dict(index=int(line.get('r',i+1)),cells=styled))
            pages.append(dict(name=name,rows=rows))
            pivots=[];charts=0
            for f in links(z,target).values():
                if '/pivotTables/' in f:pivots.append(pivot_read(z,f,codes))
                elif '/drawings/' in f:charts+=sum('/charts/' in t for t in links(z,f).values())
            sheets.append(dict(name=name,cells=cells,formats=formats,used=bounds(cells),all=bounds(occupied) if cells else None,pivots=pivots,charts=charts))
        return dict(sheets=sheets,proto=dict(sheets=pages,styles=dict(cellXfs=xfs,numberFormats=[dict(id=k,formatCode=v) for k,v in custom.items()])))


def fmt(style):
    result={}
    names={'numberFormat':'num_format','horizontalAlignment':'align','verticalAlignment':'valign','fill':'bg_color','wrapText':'text_wrap'}
    for k,n in names.items():
        if k in style:result[n]='vcenter' if n=='valign' and style[k]=='center' else style[k]
    for k,v in style.get('font',{}).items():
        result[{'name':'font_name','size':'font_size','color':'font_color'}.get(k,k)]=v
    return result

class ExcelNumber(float):
    # Avoid spurious sub-cent tails from formatting a binary float at 16 significant figures.
    def __format__(self,spec):
        return repr(float(self)) if spec=='.16G' else super().__format__(spec)

def emit(book,s):
    w=book.add_worksheet(s['name'])
    if not s.get('grid',True):w.hide_gridlines(2)
    w.freeze_panes(s.get('freezeR',0),s.get('freezeC',0))
    rowstyles=defaultdict(list);formats={}
    def form(x):
        key=tuple(sorted(x.items()))
        if key not in formats:formats[key]=book.add_format(x)
        return formats[key]
    for i,j,h,b,style in s.get('styles',[]):
        if 'columnWidth' in style:w.set_column(j,j+b-1,style['columnWidth'])
        f=fmt(style)
        if 'rowHeight' in style:
            for k in range(i,i+h):w.set_row(k,style['rowHeight'])
        if f:
            for k in range(i,i+h):rowstyles[k].append((j,j+b,f))
    for area in s.get('merges',[]):w.merge_range(area,'')
    values=s['values']
    for t in s.get('tables',[]):
        heads=[str(x) for x in values[0]]
        if len(set(x.casefold() for x in heads))==len(heads) and all(len(h)<=255 and h for h in heads):
            w.add_table(t['area'],dict(name=t['id'],style='Table Style Light 1',columns=[dict(header=h) for h in heads]))
    for a,typ,o in s.get('conditions',[]):
        opts=dict(type='formula',criteria=o['formula'],format=form(fmt(o['format'])))
        if typ=='cellIs':opts.update(type='cell',criteria='>',value=o['formula'])
        w.conditional_format(a,opts)
    formulas=s.get('formulas',[])
    for i,row in enumerate(values):
        if not row:continue
        specs=[{} for _ in row]
        for lo,hi,f in rowstyles[i]:
            for j in range(lo,min(hi,len(row))):specs[j].update(f)
        fx=(formulas[i] if i<len(formulas) else None) or []
        for j,v in enumerate(row):
            style=form(specs[j]) if specs[j] else None
            if j<len(fx) and fx[j]:
                w.write_formula(i,j,fx[j],style,v if v is not None else '')
            elif v=='':w.write_blank(i,j,None,style)
            elif isinstance(v,str):
                if len(v)>32767:raise ValueError('单元格内容超出 Excel 限制')
                w.write_string(i,j,v,style)
            elif isinstance(v,float):
                # Preserve round-trip precision for dates and percentages.
                w.write_number(i,j,ExcelNumber(v),style)
            else:w.write(i,j,ExcelNumber(v) if isinstance(v,float) else v,style)
    for spec in s.get('charts',[]):
        line=spec['type']=='line'
        chart=book.add_chart({'type':'line' if line else 'column'})
        if spec.get('area'):
            a,b=spec['area'].split(':');r,c=rc(a);last,end=rc(b)
            cat=[w.name,r+1,c,last,c];nums=[w.name,r+1,end,last,end]
        else:
            d=spec['series']['items'][0];cat=d['categoryFormula'];nums=d['formula']
        chart.add_series(dict(categories=cat,values=nums,fill={'color':'#147868'},line={'color':'#176F88'}))
        chart.set_title({'name':spec['title'],'name_font':{'size':12}})
        chart.set_legend({'none':True});chart.set_size({'width':375,'height':220})
        w.insert_chart(spec['pos'][0],chart)

def write(d):
    if 'original' in d:
        from openpyxl import load_workbook
        b=load_workbook(io.BytesIO(base64.b64decode(d['original'])),keep_links=False)
        for w,changes in zip(b.worksheets,d['edits']):
            for addr,v in changes.items():
                c=w[addr]
                if c.data_type=='f':raise ValueError('模板目标含公式')
                c.value=v
                if isinstance(v,str):c.data_type='s'
        out=io.BytesIO();b.save(out);return out.getvalue()
    out=io.BytesIO()
    with Workbook(out,{'strings_to_urls':False,'strings_to_formulas':False,'in_memory':True}) as b:
        for s in d['sheets']:emit(b,s)
        if d.get('pivot'):pivot=render_pivot(b,d['pivot'])
    buf=out.getvalue()
    return bind_pivot(buf,pivot) if d.get('pivot') else buf


def render_pivot(book,d):
    dims=d['dimensions'];n=len(dims);keys=n-d.get('axes',1)
    metrics=d.get('metrics') or [dict(name=d['metric'],op=d['op'])]
    count=len(metrics);heads=dims+[m['name'] for m in metrics]
    caps=[dict(sum='求和',count='计数',mean='平均值')[m['op']]+' · '+m['name'] for m in metrics]
    rows=d['rows']
    rk={};ck={};cube={}
    for row in rows:
        a=tuple(row[:keys]);b=tuple(row[keys:n])
        rk[a]=ck[b]=None
        for pair in ((a,b),(a,None),(None,b),(None,None)):
            item=cube.setdefault(pair,[0]+[Decimal(0)]*count)
            item[0]+=1
            for j,v in enumerate(row[n:]):item[j+1]+=Decimal(str(v))
    more=count>1;top=1+n-keys+int(more)
    width=keys+(len(ck)+int(d['totalColumn']))*count
    if width>100 or width*(top+len(rk)+1)>5000000:raise ValueError('透视结果超出大小限制')
    matrix=[[None]*width for _ in range(top)]
    matrix[0][keys:keys+n-keys]=dims[keys:]
    matrix[-1][:keys]=dims[:keys]
    for j,col in enumerate(ck):
        for i,v in enumerate(col):
            for k in range(count):matrix[i+1][keys+j*count+k]=v
        if more:matrix[-1][keys+j*count:keys+(j+1)*count]=caps
    if d['totalColumn']:matrix[1][-count:]=['Total '+c if more else 'Grand Total' for c in caps]
    for a in list(rk)+([None] if d['totalRow'] else []):
        out=list(a) if a else ['Grand Total']+[None]*(keys-1)
        for b in list(ck)+([None] if d['totalColumn'] else []):
            item=cube.get((a,b))
            for j,m in enumerate(metrics):
                out.append(None if not item else item[0] if m['op']=='count' else float(item[j+1]/(item[0] if m['op']=='mean' else 1)))
        matrix.append(out)
    def grid(name,values,header,fixed):
        w=book.add_worksheet(name);w.freeze_panes(header,fixed);w.set_column(0,len(values[0])-1,20)
        title=book.add_format({'bg_color':'#15675D','font_color':'#FFFFFF','bold':True})
        fmts=[book.add_format({'num_format':'#,##0' if m['op']=='count' else '#,##0.00'}) for m in metrics]
        for i,row in enumerate(values):
            w.set_row(i,22)
            for j,v in enumerate(row):
                style=title if i<header else None if j<fixed else fmts[(j-fixed)%count]
                if isinstance(v,str):w.write_string(i,j,v,style)
                else:w.write(i,j,ExcelNumber(v) if isinstance(v,float) else v,style)
    grid('可刷新透视',matrix,top,keys);grid('透视源数据',[heads,*rows],1,n)
    return d,metrics,caps,heads,keys,top,rk,ck,xl_range(0,0,len(matrix)-1,width-1)

def bind_pivot(buf,spec):
    d,metrics,caps,heads,keys,top,rk,ck,area=spec
    n=len(d['dimensions']);rows=d['rows'];count=len(metrics)
    nsmap={None:NS,'r':REL}
    def add(parent,tag,**kw):return E.SubElement(parent,'{'+NS+'}'+tag,**{k:str(v) for k,v in kw.items()})
    def root(tag,**kw):return E.Element('{'+NS+'}'+tag,nsmap=nsmap,**kw)
    cache=root('pivotCacheDefinition',recordCount=str(len(rows)),saveData='1',refreshOnLoad='0',createdVersion='6',refreshedVersion='6')
    cache.set(RID,'rId1')
    add(add(cache,'cacheSource',type='worksheet'),'worksheetSource',ref=xl_range(0,0,len(rows),len(heads)-1),sheet='透视源数据')
    cf=add(cache,'cacheFields',count=len(heads))
    recs=root('pivotCacheRecords',count=str(len(rows)))
    pivot=root('pivotTableDefinition',name='DaziAnalysis',cacheId='1',dataCaption='Values',compact='0',compactData='0',
               outline='0',outlineData='0',gridDropZones='1',useAutoFormatting='1',showDrill='1',
               rowGrandTotals=str(int(d['totalColumn'])),colGrandTotals=str(int(d['totalRow'])))
    add(pivot,'location',ref=area,firstHeaderRow=1,firstDataRow=top,firstDataCol=keys)
    pf=add(pivot,'pivotFields',count=len(heads))
    indexes=[]
    for j,h in enumerate(heads):
        f=add(cf,'cacheField',name=h)
        if j<n:
            ix=dict.fromkeys(r[j] for r in rows);indexes.append(ix)
            shared=add(f,'sharedItems',count=len(ix))
            field=add(pf,'pivotField',axis='axisRow' if j<keys else 'axisCol',compact=0,outline=0,defaultSubtotal=0,showAll=0)
            items=add(field,'items',count=len(ix))
            for k,v in enumerate(ix):
                ix[v]=k;add(shared,'s',v=v);add(items,'item',x=k)
        else:
            add(f,'sharedItems',containsNumber=1,containsString=0,containsSemiMixedTypes=0)
            add(pf,'pivotField',dataField=1,showAll=0)
    for row in rows:
        r=add(recs,'r')
        for j,v in enumerate(row):
            if j<n:add(r,'x',v=indexes[j][v])
            else:add(r,'n',v=v)
    for axis,levels,labels,total,start in [('row',list(range(keys)),rk,d['totalRow'],0),
        ('col',list(range(keys,n))+([-2] if count>1 else []),ck,d['totalColumn'],keys)]:
        fields=add(pivot,axis+'Fields',count=len(levels))
        for j in levels:add(fields,'field',x=j)
        mult=count if axis=='col' else 1
        items=add(pivot,axis+'Items',count=(len(labels)+int(total))*mult)
        for label in labels:
            for k in range(mult):
                entry=add(items,'i',i=k)
                for j,v in enumerate(label):add(entry,'x',v=indexes[start+j][v])
                if mult>1:add(entry,'x',v=k)
        if total:
            for k in range(mult):add(add(items,'i',t='grand',i=k),'x',v=k)
    df=add(pivot,'dataFields',count=count)
    for j,m in enumerate(metrics):
        add(df,'dataField',name=caps[j],fld=n+j,subtotal='average' if m['op']=='mean' else m['op'],numFmtId=3 if m['op']=='count' else 4)
    add(pivot,'pivotTableStyleInfo',name='PivotStyleMedium9',showRowHeaders=1,showColHeaders=1,showRowStripes=0,showColStripes=0,showLastColumn=1)
    with ZipFile(io.BytesIO(buf)) as z:files={k:z.read(k) for k in z.namelist()}
    def relate(src,kind,dst,ident='rId1'):
        fn=relfile(src)
        x=xml(files[fn]) if fn in files else E.Element('Relationships',nsmap={None:PKG})
        E.SubElement(x,'{'+PKG+'}Relationship',Type=REL+'/'+kind,Target=posixpath.relpath(dst,posixpath.dirname(src)),Id=ident)
        files[fn]=dump(x)
    cd='xl/pivotCache/pivotCacheDefinition1.xml';cr='xl/pivotCache/pivotCacheRecords1.xml';pt='xl/pivotTables/pivotTable1.xml'
    wb='xl/workbook.xml';w=xml(files[wb])
    add(add(w,'pivotCaches'),'pivotCache',cacheId=1).set(RID,'rIdDazi')
    files[wb]=dump(w)
    relate(wb,'pivotCacheDefinition',cd,'rIdDazi');relate('xl/worksheets/sheet2.xml','pivotTable',pt)
    relate(pt,'pivotCacheDefinition',cd);relate(cd,'pivotCacheRecords',cr)
    ct=xml(files['[Content_Types].xml'])
    for part,kind,obj in [(pt,'pivotTable',pivot),(cd,'pivotCacheDefinition',cache),(cr,'pivotCacheRecords',recs)]:
        files[part]=dump(obj)
        E.SubElement(ct,'{'+ct.nsmap[None]+'}Override',PartName='/'+part,ContentType='application/vnd.openxmlformats-officedocument.spreadsheetml.'+kind+'+xml')
    files['[Content_Types].xml']=dump(ct)
    out=io.BytesIO()
    with ZipFile(out,'w',ZIP_DEFLATED) as z:
        for k,v in files.items():z.writestr(k,v)
    return out.getvalue()



def slides(b):
    from pptx import Presentation
    from pptx.util import Pt
    from pptx.dml.color import RGBColor
    from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
    p=Presentation();p.slide_width=Pt(960);p.slide_height=Pt(540)
    green=b.get('theme')=='绿'
    accent='0D665F' if green else '155379'
    muted='506977';ink='14354A';pale='E7F4F1' if green else 'EAF3FA'
    color=RGBColor.from_string
    def configure(t,text,size,fill,bold=False,right=False):
        t.clear();t.word_wrap=True;t.vertical_anchor=MSO_ANCHOR.MIDDLE
        a=t.paragraphs[0];a.alignment=PP_ALIGN.RIGHT if right else PP_ALIGN.LEFT
        r=a.add_run();r.text=str(text);r.font.name='Microsoft YaHei'
        r.font.size=Pt(size);r.font.bold=bold;r.font.color.rgb=color(fill)
    def box(page,x,y,w,h,text,size=15,fill=ink,bold=False):
        shape=page.shapes.add_textbox(Pt(x),Pt(y),Pt(w),Pt(h))
        configure(shape.text_frame,text,size,fill,bold)
    def short(v,n):return v if len(v)<=n else v[:n-1]+'…'
    def page(title,sub,cue,cover=False):
        slide=p.slides.add_slide(p.slide_layouts[6])
        bg=slide.background.fill;bg.solid();bg.fore_color.rgb=color(accent if cover else 'FFFFFF')
        slide.notes_slide.notes_text_frame.text=cue+'\n来源　'+b['source']+'，按'+b['group']+'汇总'+b['value']
        if cover:
            box(slide,50,90,860,44,sub,18,'D0F1EC')
            box(slide,50,140,860,170,short(title,46),34,'FFFFFF',True)
            box(slide,50,335,860,140,short(b.get('note') or '',132),15,'DBF3F2')
        else:
            box(slide,46,24,866,55,short(title,30),24,accent,True)
            box(slide,46,80,866,46,short(sub,88),13,muted)
            box(slide,46,487,866,29,'数据来自 '+short(b['source'],70),10,muted)
        return slide
    def table(slide,rows):
        n=len(rows);m=len(rows[0])
        grid=slide.shapes.add_table(n,m,Pt(54),Pt(145),Pt(852),Pt(min(308,n*65))).table
        for i,row in enumerate(rows):
            for j,v in enumerate(row):
                c=grid.cell(i,j);c.fill.solid()
                c.fill.fore_color.rgb=color(accent if not i else pale if i%2 else 'F6F9FA')
                configure(c.text_frame,short(str(v),max(10,75//m)) if not j else v,12 if len(str(v))>12 else 14,
                          ink if i else 'FFFFFF',not i,j>0)
    page(b['title'],b.get('label') or '',b.get('note') or b['scope'],True)
    headline='本期'+short(b['value'],10)+('暂估 ' if b.get('unitReview') else '合计 ')+b['amount']
    table(page(headline,b.get('note') or b['scope'],b.get('unitNote') or b['scope']),b['comparison'])
    table(page(b['ranking'],b['lead'],b.get('detail') or b['scope']),b['table'])
    end=page('需要核对的事项',b['scope'],'请先核对统计范围和异常明细。')
    for i,line in enumerate(b['highlights'][:3]):box(end,48,145+66*i,858,60,short(line,48),16)
    box(end,48,350 if b['highlights'] else 155,858,110,short(b['review'],125),16,accent,True)
    if not b['highlights'] and b.get('span'):box(end,48,280,858,70,b['span'])
    out=io.BytesIO();p.save(out);out.seek(0)
    verify=Presentation(out)
    if len(verify.slides)!=4 or not all(any(s.has_table for s in verify.slides[i].shapes) for i in (1,2)):
        raise ValueError('PPT 表格回查失败')
    return out.getvalue()


def main():
    mode=sys.argv[1];data=sys.stdin.buffer.read()
    if mode=='read':return json.dumps(read(data),ensure_ascii=True,allow_nan=False).encode()
    if mode=='write':return write(json.loads(data))
    if mode=='slides':return slides(json.loads(data))
    raise ValueError('未知工作模式')
if __name__=='__main__':
    try:sys.stdout.buffer.write(main())
    except Exception as e:
        if os.environ.get('DAZI_DEBUG'):raise
        if sys.argv[1]=='read' and not re.search('[一-龥]',str(e)):
            sys.exit('无法读取工作簿，请检查是否损坏或加密，再另存为 XLSX。')
        sys.exit('本地办公引擎处理失败，请核对文件和环境。'+str(e)[:200])
