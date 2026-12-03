"""Local document extraction and source-addressable passages for the study library."""
import base64
import binascii
import io
from pathlib import PurePath
import re
import unicodedata
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile


MAX_FILE_BYTES = 8_000_000
MAX_TEXT = 500_000
MARKDOWN_FORMATS = {'.md', '.markdown'}
FORMATS = {'.pdf', '.docx', '.txt'} | MARKDOWN_FORMATS
WORD = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def filename(value):
    if (not isinstance(value, str) or not value.strip() or len(value) > 240
            or re.search(r'[\\/\x00-\x1f]', value) or PurePath(value).suffix.lower() not in FORMATS):
        raise ValueError('请选择 PDF、DOCX、Markdown 或 TXT 文件')
    return value


def file_bytes(value):
    if not isinstance(value, str) or len(value) > 4 * ((MAX_FILE_BYTES + 2) // 3):
        raise ValueError('单个资料文件最多 8 MB')
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ValueError('文件内容格式不正确') from error
    if not 0 < len(raw) <= MAX_FILE_BYTES:
        raise ValueError('文件为空或超过 8 MB')
    return raw


def text_sections(text, markdown=False, label='正文'):
    if not markdown:
        return [(label, text)]
    result, lines = [], []
    fenced = False
    for line in text.splitlines():
        if re.match(r'^ {0,3}(?:```|~~~)', line):
            fenced = not fenced
        heading = None if fenced else re.match(r'^ {0,3}#{1,6}\s+(.+)', line)
        if heading:
            if lines:
                result.append((label, '\n'.join(lines)))
            label, lines = heading[1].strip()[:160], [line]
        else:
            lines.append(line)
    if lines:
        result.append((label, '\n'.join(lines)))
    return result


def docx_sections(raw):
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            member = archive.getinfo('word/document.xml')
            if member.file_size > 8_000_000:
                raise ValueError('DOCX 正文过大')
            xml = archive.read(member)
            check = xml.replace(b'\x00', b'').upper()
            if b'<!DOCTYPE' in check or b'<!ENTITY' in check:
                raise ValueError('DOCX 文档结构不受支持')
            root = ElementTree.fromstring(xml)
    except (BadZipFile, KeyError, ElementTree.ParseError, RuntimeError, NotImplementedError) as error:
        raise ValueError('无法解析 DOCX，请检查文件是否损坏或加密') from error
    result, label, lines = [], '正文', []
    for paragraph in root.iter(WORD + 'p'):
        text = ''.join(node.text or '' for node in paragraph.iter(WORD + 't')).strip()
        if not text:
            continue
        style = paragraph.find(f'{WORD}pPr/{WORD}pStyle')
        if style is not None and re.match(r'heading|标题', style.get(WORD + 'val', ''), re.I):
            if lines:
                result.append((label, '\n'.join(lines)))
            label, lines = text[:160], []
        lines.append(text)
    return result + [(label, '\n'.join(lines))]


def pdf_sections(raw):
    try:
        from pypdf import PdfReader
    except ImportError as error:
        raise ValueError('读取 PDF 需要 pypdf。请安装后重试，或上传 Markdown、TXT、DOCX。') from error
    try:
        reader = PdfReader(io.BytesIO(raw), strict=False)
        if reader.is_encrypted:
            raise ValueError('请上传已解锁的 PDF')
        if len(reader.pages) > 300:
            raise ValueError('PDF 最多 300 页，请分成多个文件上传')
        result, chars = [], 0
        for index, page in enumerate(reader.pages, 1):
            text = page.extract_text() or ''
            chars += len(text)
            if chars > MAX_TEXT:
                raise ValueError('资料正文超过 50 万字符，请拆分后上传')
            result.append((f'第 {index} 页', text))
        return result
    except ValueError:
        raise
    except Exception as error:
        raise ValueError('无法解析 PDF，请检查文件或导出文字版后重试') from error


def is_markdown(name):
    return PurePath(name).suffix.lower() in MARKDOWN_FORMATS


def decode_text(raw):
    try:
        encoding = 'utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
        text = raw.decode(encoding)
    except UnicodeError:
        try:
            text = raw.decode('gb18030')
        except UnicodeError as error:
            raise ValueError('请把文本保存为 UTF-8 后重试') from error
    if '\x00' in text:
        raise ValueError('文件不是可读的纯文本')
    return text


def extract(name, raw):
    ext = PurePath(name).suffix.lower()
    if ext == '.docx':
        sections = docx_sections(raw)
    elif ext == '.pdf':
        sections = pdf_sections(raw)
    else:
        sections = text_sections(decode_text(raw), is_markdown(name))
    return passages(sections)


def passages(sections):
    if sum(len(text) for _, text in sections) > MAX_TEXT:
        raise ValueError('资料正文超过 50 万字符，请拆分后上传')
    result = []
    for label, text in sections:
        remaining = text.strip()
        while remaining:
            end = len(remaining)
            if end > 1200:
                end = max(remaining.rfind(separator, 650, 1200) + 1 for separator in ('\n', '。', '；', ' '))
                end = end or 1200
            result.append({'part': len(result) + 1, 'label': label, 'text': remaining[:end].strip()})
            remaining = remaining[end:].lstrip()
    if not result:
        raise ValueError('没有可提取的文字。扫描版 PDF 请先转换为带文字层的版本。')
    if len(result) > 3000:
        raise ValueError('资料分段过多，请拆分后上传')
    return result


def document_preview(texts, markdown, limit=720):
    first = ''
    chunks = []
    remaining = limit
    for text in texts:
        first = first or text
        if markdown and re.match(r'^ {0,3}#{1,6}[ \t]+', text):
            text = text.partition('\n')[2].lstrip()
        if not text:
            continue
        chunks.append(text[:remaining])
        remaining -= len(chunks[-1]) + 2
        if remaining <= 0:
            break
    return '\n\n'.join(chunks) or first[:limit]


def normalized(text):
    return unicodedata.normalize('NFKC', text).casefold()


def terms(text):
    words = set()
    for word in re.findall(r'[a-z0-9][a-z0-9._+/#-]*|[\u3400-\u9fff]+', normalized(text)):
        if re.fullmatch(r'[\u3400-\u9fff]+', word) and len(word) > 1:
            words.update(word[i:i + 2] for i in range(len(word) - 1))
        else:
            words.add(word.rstrip('.,'))
    return words - {'什么', '怎么', '如何', '请问', '一下', '哪些', '能否', '基于', '资料', '生成', '面试', '题目'}


def relevance(query, title, label, text, keywords):
    text, title = normalized(text), normalized(title + '\n' + label)
    exact = 8 if query and (query in text or query in title) else 0
    return exact + sum(3 if term in title else 1 if term in text else 0 for term in keywords)
