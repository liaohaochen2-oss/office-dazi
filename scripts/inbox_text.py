"""Read a bounded sample for local triage. Output is consumed in memory only."""
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def snippet(file):
    try:
        path = Path(file)
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 32 * 1024**2:
            return ''
        if path.suffix.lower() == '.docx':
            from lxml import etree
            with ZipFile(file) as z:
                if z.getinfo('word/document.xml').file_size > 4 * 1024**2:
                    return ''
                node = etree.fromstring(z.read('word/document.xml'),
                                        etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False))
                return ' '.join(t.text or '' for t in node.iter('{*}t'))[:8192]
        if path.suffix.lower() == '.pdf':
            import pypdfium2 as pdf
            with pdf.PdfDocument(path) as doc:
                if len(doc):
                    return doc[0].get_textpage().get_text_bounded()[:8192]
    except Exception:
        pass
    return ''


if __name__ == '__main__':
    print(json.dumps([snippet(f) for f in json.load(sys.stdin)], ensure_ascii=False))
