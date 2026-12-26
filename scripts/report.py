"""Render a verified summary to an editable Word brief."""
import json
import sys
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

b = json.load(sys.stdin)
doc = Document()
section = doc.sections[0]
section.page_width, section.page_height = Inches(8.5), Inches(11)
section.left_margin = section.right_margin = Inches(1)
section.top_margin = section.bottom_margin = Inches(1)
theme = '135D56' if b['theme'] == '绿' else '174564'
for name, size in [('Normal', 12), ('Title', 19), ('Heading 1', 15)]:
    style = doc.styles[name]
    style.font.name, style.font.size = 'Times New Roman', Pt(size)
    style.font.color.rgb = RGBColor.from_string('000000')
    style.font.bold = name != 'Normal'
    fonts = style.element.rPr.rFonts
    for key in list(fonts.attrib):
        if 'theme' in key.lower():
            del fonts.attrib[key]
    fonts.set(qn('w:eastAsia'), '宋体')
    pf = style.paragraph_format
    pf.line_spacing, pf.space_after = 1.1, Pt(6)
    pf.space_before = Pt(12 if name == 'Heading 1' else 0)
    for border in style.element.xpath('./w:pPr/w:pBdr'):
        border.getparent().remove(border)

doc.add_heading(b['intro'], 0)
doc.add_paragraph(b['result'] + b['target'])
doc.add_heading(b['ranking'], 1)
doc.add_paragraph(b['lead'])
matrix = b['table']
table = doc.add_table(rows=len(matrix), cols=len(matrix[0]))
table.autofit = False
widths = [1.5, 1.35, 1.35, 1.15, 1.15] if len(matrix[0]) == 5 else [2, 1.6, 1.6, 1.3]
for col, width in zip(table.columns, widths):
    col.width = Inches(width)
table.rows[0]._tr.get_or_add_trPr().append(OxmlElement('w:tblHeader'))
for i, row in enumerate(matrix):
    for j, value in enumerate(row):
        cell = table.cell(i, j)
        cell.width = Inches(widths[j])
        p = cell.paragraphs[0]
        p.alignment = 2 if j else 0
        p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.keep_with_next = i == 0
        run = p.add_run(value)
        run.bold, run.font.size = not i, Pt(11)
        if not i:
            run.font.color.rgb = RGBColor.from_string('FFFFFF')
        shade = OxmlElement('w:shd')
        shade.set(qn('w:fill'), theme if not i else ('EDF4F6' if i % 2 else 'F9FAFB'))
        cell._tc.get_or_add_tcPr().append(shade)
if b['detail']:
    doc.add_paragraph(b['detail'])
doc.add_heading('核对事项', 1)
if b['highlights']:
    doc.add_paragraph(''.join(b['highlights']))
doc.add_paragraph(b['review'])
for line in [b['scope'] + b['span'], '数据来自' + b['source'] + '。缺少明细或比较基数非正时不计算增长率。']:
    doc.add_paragraph().add_run(line).font.size = Pt(10)
doc.save(sys.argv[1])
