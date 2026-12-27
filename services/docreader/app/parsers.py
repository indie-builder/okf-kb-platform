from __future__ import annotations

import base64, binascii, csv, importlib, io, json, mimetypes, posixpath, re, shutil, zipfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable
from xml.etree import ElementTree as ET

SUPPORTED_FORMATS: list[str] = [
    "md", "txt", "code", "json", "yaml", "csv", "html", "pdf",
    "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff",
]
MAX_ZIP_ENTRIES = 4096
MAX_ZIP_EXPANDED_BYTES = 128 * 1024 * 1024
MAX_PDF_OCR_PAGES = 20
PDF_OCR_DPI = 200

CODE_EXTENSIONS: dict[str, str] = {
    ".py": "python", ".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "jsx",
    ".mjs": "javascript", ".cjs": "javascript", ".go": "go", ".rs": "rust", ".java": "java",
    ".kt": "kotlin", ".c": "c", ".h": "c", ".cpp": "cpp", ".hpp": "cpp", ".cs": "csharp",
    ".rb": "ruby", ".php": "php", ".sh": "bash", ".bash": "bash", ".zsh": "zsh", ".sql": "sql",
    ".toml": "toml", ".xml": "xml", ".css": "css", ".scss": "scss", ".vue": "vue",
    ".svelte": "svelte", ".swift": "swift", ".proto": "protobuf", ".graphql": "graphql", ".tf": "hcl",
}
IMAGE_EXTENSIONS: set[str] = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif"}

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

MIME_BY_EXTENSION: dict[str, str] = {
    ".md": "text/markdown", ".markdown": "text/markdown", ".mdx": "text/markdown",
    ".txt": "text/plain", ".log": "text/plain", ".rst": "text/x-rst", ".ini": "text/plain",
    ".cfg": "text/plain", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
    ".json": "application/json", ".jsonl": "application/x-ndjson",
    ".yaml": "application/yaml", ".yml": "application/yaml",
    ".html": "text/html", ".htm": "text/html", ".xhtml": "application/xhtml+xml",
    ".pdf": "application/pdf", ".docx": _DOCX, ".xlsx": _XLSX, ".pptx": _PPTX,
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".gif": "image/gif", ".bmp": "image/bmp", ".tiff": "image/tiff", ".tif": "image/tiff",
}
EXTENSION_BY_MIME: dict[str, str] = {
    "text/markdown": ".md", "text/plain": ".txt", "text/html": ".html",
    "application/xhtml+xml": ".html", "text/csv": ".csv", "text/tab-separated-values": ".tsv",
    "application/json": ".json", "application/x-ndjson": ".jsonl",
    "application/yaml": ".yaml", "text/yaml": ".yaml", "application/x-yaml": ".yaml",
    "application/pdf": ".pdf", _DOCX: ".docx", _XLSX: ".xlsx", _PPTX: ".pptx",
    "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp",
    "image/gif": ".gif", "image/bmp": ".bmp", "image/tiff": ".tiff",
}


def _optional_import(name: str) -> Any | None:
    try:
        return importlib.import_module(name)
    except ImportError:
        return None


def _decode_text(content: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = content.decode("utf-8", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _clean_markdown(text: str) -> str:
    return re.sub(r"\n{3,}", "\n\n", "\n".join(l.rstrip() for l in text.split("\n")).strip())


def _format_table(rows: list[list[str]]) -> str:
    cleaned = [[re.sub(r"\s+", " ", c.strip()).replace("|", r"\|") for c in r] for r in rows]
    cleaned = [r for r in cleaned if any(r)]
    if not cleaned:
        return ""
    w = max(len(r) for r in cleaned)
    padded = [r + [""] * (w - len(r)) for r in cleaned]
    row = lambda cells: "| " + " | ".join(cells) + " |"
    return "\n".join([row(padded[0]), row(["---"] * w), *(row(r) for r in padded[1:])])


def _open_safe_zip(content: bytes) -> zipfile.ZipFile:
    try:
        z = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ValueError("Invalid ZIP-based Office document") from exc
    infos = z.infolist()
    if len(infos) > MAX_ZIP_ENTRIES:
        z.close()
        raise ValueError("Archive entry count exceeds safety limit")
    if sum(i.file_size for i in infos) > MAX_ZIP_EXPANDED_BYTES:
        z.close()
        raise ValueError("Archive expanded size exceeds safety limit")
    return z


def _resp(filename: str, mime: str, pages: list[dict[str, Any]], parser: str, md: str | None = None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    pages = pages or [{"page_number": 1, "text": ""}]
    resolved = _clean_markdown(md if md is not None else "\n\n".join(p["text"] for p in pages if p["text"]))
    return {
        "filename": filename,
        "mime_type": mime,
        "markdown": resolved,
        "pages": pages,
        "metadata": {"page_count": len(pages), "char_count": len(resolved), "parser": parser, **(extra or {})},
    }


def _one(filename: str, mime: str, text: str, parser: str, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    return _resp(filename, mime, [{"page_number": 1, "text": text}], parser, text, extra)


def _resolve_mime_and_ext(filename: str, mime_type: str | None) -> tuple[str, str]:
    ext = Path(filename).suffix.lower()
    mime = (mime_type or "").split(";")[0].strip().lower()
    if not ext and mime in EXTENSION_BY_MIME:
        ext = EXTENSION_BY_MIME[mime]
    if not mime or mime == "application/octet-stream":
        mime = MIME_BY_EXTENSION.get(ext) or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    return mime, ext


def _parse_json(name: str, mime: str, content: bytes, ext: str) -> dict[str, Any]:
    raw = _decode_text(content).strip()
    extra: dict[str, Any] = {}
    formatted = raw
    if ext != ".jsonl":
        try:
            formatted = json.dumps(json.loads(raw), indent=2, ensure_ascii=False)
            extra["valid_json"] = True
        except json.JSONDecodeError:
            extra["valid_json"] = False
    return _one(name, mime, f"```json\n{formatted}\n```" if formatted else "", "json", extra)


def _parse_csv(name: str, mime: str, content: bytes, delim: str) -> dict[str, Any]:
    rows = [r for r in csv.reader(io.StringIO(_decode_text(content)), delimiter=delim) if any(c.strip() for c in r)]
    return _one(name, mime, _format_table(rows), "csv", {"row_count": len(rows), "column_count": max((len(r) for r in rows), default=0)})


class _HtmlToMarkdown(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "head"}
    BLOCK = {"p", "div", "section", "article", "header", "footer", "main", "aside", "nav"}
    HEAD = {"h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip, self._pre, self._code = 0, False, False
        self._lists: list[tuple[str, int]] = []
        self._href: str | None = None
        self._link: list[str] = []
        self._in_tbl, self._rows, self._row, self._in_cell, self._cell = False, [], [], False, []

    def _emit(self, text: str) -> None:
        (self._cell if self._in_cell else self._link if self._href is not None else self.parts).append(text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self.SKIP:
            self._skip += 1
            return
        if self._skip:
            return
        if t == "table":
            self._in_tbl, self._rows = True, []
            return
        if self._in_tbl:
            if t == "tr":
                self._row = []
            elif t in {"th", "td"}:
                self._in_cell, self._cell = True, []
            elif t == "br" and self._in_cell:
                self._cell.append(" ")
            return
        if t in self.HEAD:
            self._emit(f"\n\n{'#' * int(t[1])} ")
        elif t in self.BLOCK:
            self._emit("\n\n")
        elif t == "br":
            self._emit("\n")
        elif t == "hr":
            self._emit("\n\n---\n\n")
        elif t in {"ul", "ol"}:
            self._lists.append((t, 0))
            self._emit("\n")
        elif t == "li":
            ind = "  " * max(len(self._lists) - 1, 0)
            if self._lists and self._lists[-1][0] == "ol":
                k, n = self._lists[-1]
                self._lists[-1] = (k, n + 1)
                self._emit(f"\n{ind}{n + 1}. ")
            else:
                self._emit(f"\n{ind}- ")
        elif t in {"strong", "b"}:
            self._emit("**")
        elif t in {"em", "i"}:
            self._emit("*")
        elif t == "pre":
            self._pre = True
            self._emit("\n\n```\n")
        elif t == "code":
            self._code = True
            if not self._pre:
                self._emit("`")
        elif t == "blockquote":
            self._emit("\n\n> ")
        elif t == "a":
            href = {k.lower(): (v or "") for k, v in attrs}.get("href", "").strip()
            if href and not href.lower().startswith("javascript:"):
                self._href, self._link = href, []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self.SKIP:
            self._skip = max(0, self._skip - 1)
            return
        if self._skip:
            return
        if self._in_tbl:
            if t in {"th", "td"} and self._in_cell:
                self._row.append("".join(self._cell).strip())
                self._in_cell, self._cell = False, []
            elif t == "tr" and self._row:
                self._rows.append(self._row)
                self._row = []
            elif t == "table":
                md = _format_table(self._rows)
                self._in_tbl, self._rows = False, []
                if md:
                    self.parts.append(f"\n\n{md}\n\n")
            return
        if t in self.HEAD or t in self.BLOCK or t == "blockquote":
            self._emit("\n\n")
        elif t in {"ul", "ol"}:
            if self._lists:
                self._lists.pop()
            self._emit("\n\n")
        elif t in {"strong", "b"}:
            self._emit("**")
        elif t in {"em", "i"}:
            self._emit("*")
        elif t == "pre":
            self._pre = False
            self._emit("\n```\n\n")
        elif t == "code":
            if not self._pre:
                self._emit("`")
            self._code = False
        elif t == "a" and self._href is not None:
            href, label = self._href, re.sub(r"\s+", " ", "".join(self._link)).strip()
            self._href, self._link = None, []
            self._emit(f"[{label}]({href})" if label else href)

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        if self._pre or self._code:
            self._emit(data)
            return
        s = re.sub(r"\s+", " ", data)
        if s == " " and (not self.parts or self.parts[-1].endswith(("\n", " "))) and not self._in_cell and self._href is None:
            return
        self._emit(s)

    def markdown(self) -> str:
        raw = re.sub(r"[ \t]+\n", "\n", "".join(self.parts))
        return _clean_markdown(re.sub(r"\n[ \t]+(?![-*0-9])", "\n", raw))


def _parse_html(name: str, mime: str, content: bytes) -> dict[str, Any]:
    html = _decode_text(content)
    bs4 = _optional_import("bs4")
    parser = "html:bs4" if bs4 is not None else "html:stdlib"
    if bs4 is not None:
        html = str(bs4.BeautifulSoup(html, "html.parser"))
    conv = _HtmlToMarkdown()
    conv.feed(html)
    conv.close()
    return _one(name, mime, conv.markdown(), parser)


def _heading_level(style: str) -> int | None:
    s = style.strip().lower()
    if s == "title":
        return 1
    m = re.match(r"^heading\s*([1-6])$", s)
    return int(m.group(1)) if m else None


def _blocks_to_pages(blocks: list[list[str]]) -> list[dict[str, Any]]:
    return [{"page_number": i, "text": _clean_markdown("\n\n".join(b))} for i, b in enumerate([b for b in blocks if b] or [[]], 1)]


def _docx_lib(content: bytes, docx_mod: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    doc = docx_mod.Document(io.BytesIO(content))
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    blocks: list[list[str]] = [[]]
    paras = {p._element: p for p in doc.paragraphs}
    tables = {t._element: t for t in doc.tables}
    for ch in doc.element.body:
        if ch in paras:
            text = paras[ch].text.strip()
            if text:
                ps = ch.find(f"{w}pPr/{w}pStyle")
                lvl = _heading_level(paras[ch].style.name if paras[ch].style and paras[ch].style.name else "") or _heading_level(ps.get(f"{w}val", "") if ps is not None else "")
                blocks[-1].append(f"{'#' * lvl} {text}" if lvl else f"- {text}" if ch.find(f"{w}pPr/{w}numPr") is not None else text)
            if any(br.get(f"{w}type") == "page" for br in ch.iter(f"{w}br")):
                blocks.append([])
        elif ch in tables:
            md = _format_table([[c.text.strip() for c in r.cells] for r in tables[ch].rows])
            if md:
                blocks[-1].append(md)
    return _blocks_to_pages(blocks), {}


def _docx_stdlib(content: bytes) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    with _open_safe_zip(content) as z:
        if "word/document.xml" not in z.namelist():
            raise ValueError("DOCX archive missing word/document.xml")
        xml_bytes = z.read("word/document.xml")
    try:
        body = ET.fromstring(xml_bytes).find(f"{w}body")
    except ET.ParseError as exc:
        raise ValueError("Malformed word/document.xml in DOCX") from exc
    if body is None:
        return [{"page_number": 1, "text": ""}], {}

    def para(el: ET.Element) -> tuple[str, bool]:
        out, pb = [], False
        for n in el.iter():
            if n.tag == f"{w}t" and n.text:
                out.append(n.text)
            elif n.tag == f"{w}tab":
                out.append("\t")
            elif n.tag == f"{w}br":
                if n.attrib.get(f"{w}type") == "page":
                    pb = True
                else:
                    out.append("\n")
        return "".join(out).strip(), pb

    blocks: list[list[str]] = [[]]
    for ch in body:
        if ch.tag == f"{w}p":
            text, pb = para(ch)
            if text:
                p_pr = ch.find(f"{w}pPr")
                ps = p_pr.find(f"{w}pStyle") if p_pr is not None else None
                lvl = _heading_level(ps.attrib.get(f"{w}val", "") if ps is not None else "")
                blocks[-1].append(f"{'#' * lvl} {text}" if lvl else f"- {text}" if p_pr is not None and p_pr.find(f"{w}numPr") is not None else text)
            if pb:
                blocks.append([])
        elif ch.tag == f"{w}tbl":
            rows = [[" ".join(t for t in (para(p)[0] for p in tc.findall(f"{w}p")) if t) for tc in tr.findall(f"{w}tc")] for tr in ch.findall(f"{w}tr")]
            if md := _format_table(rows):
                blocks[-1].append(md)
    return _blocks_to_pages(blocks), {}


def _col_idx(ref: str) -> int | None:
    m = re.match(r"^([A-Za-z]+)", ref)
    if not m:
        return None
    col = 0
    for ch in m.group(1).upper():
        col = col * 26 + (ord(ch) - ord("A") + 1)
    return col - 1


def _xlsx_lib(content: bytes, openpyxl_mod: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    wb = openpyxl_mod.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    try:
        pages = [
            {"page_number": i, "text": f"## {n}\n\n{md}" if (md := _format_table([["" if v is None else str(v) for v in r] for r in wb[n].iter_rows(values_only=True)])) else f"## {n}"}
            for i, n in enumerate(wb.sheetnames, 1)
        ]
        return pages, {"sheet_names": list(wb.sheetnames)}
    finally:
        wb.close()


def _xlsx_stdlib(content: bytes) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    m = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    r = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    p = "{http://schemas.openxmlformats.org/package/2006/relationships}"
    with _open_safe_zip(content) as z:
        names = set(z.namelist())
        shared = ["".join(t.text or "" for t in si.iter(f"{m}t")) for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall(f"{m}si")] if "xl/sharedStrings.xml" in names else []
        rels = {
            rel.attrib["Id"]: posixpath.normpath(posixpath.join("xl", rel.attrib["Target"].lstrip("/")))
            for rel in (ET.fromstring(z.read("xl/_rels/workbook.xml.rels")).findall(f"{p}Relationship") if "xl/_rels/workbook.xml.rels" in names else [])
            if rel.attrib.get("Id") and rel.attrib.get("Target")
        }
        sheets = [
            (s.attrib.get("name", "Sheet"), t)
            for s in (ET.fromstring(z.read("xl/workbook.xml")).findall(f".//{m}sheet") if "xl/workbook.xml" in names else [])
            if (t := rels.get(s.attrib.get(f"{r}id", ""), "")) in names
        ]
        if not sheets:
            fb = sorted(n for n in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", n))
            if not fb:
                raise ValueError("XLSX archive contains no worksheet XML files")
            sheets = [(Path(x).stem, x) for x in fb]
        pages = []
        for idx, (sname, spath) in enumerate(sheets, 1):
            rows: list[list[str]] = []
            for row_el in ET.fromstring(z.read(spath)).findall(f".//{m}sheetData/{m}row"):
                vals: list[str] = []
                for c in row_el.findall(f"{m}c"):
                    ci = _col_idx(c.attrib.get("r", ""))
                    ci = len(vals) if ci is None else ci
                    vals.extend([""] * max(0, ci + 1 - len(vals)))
                    ct, v = c.attrib.get("t", ""), c.find(f"{m}v")
                    if ct == "s" and v is not None and v.text and v.text.isdigit():
                        vals[ci] = shared[int(v.text)] if 0 <= int(v.text) < len(shared) else ""
                    elif ct == "inlineStr":
                        is_el = c.find(f"{m}is")
                        vals[ci] = "".join(t.text or "" for t in is_el.iter(f"{m}t")) if is_el is not None else ""
                    elif ct == "b":
                        vals[ci] = "TRUE" if v is not None and v.text == "1" else "FALSE"
                    elif v is not None and v.text is not None:
                        vals[ci] = v.text
                if any(cell.strip() for cell in vals):
                    rows.append(vals)
            md = _format_table(rows)
            pages.append({"page_number": idx, "text": f"## {sname}\n\n{md}" if md else f"## {sname}"})
    return pages, {"sheet_names": [s[0] for s in sheets]}


def _pptx_lib(content: bytes, pptx_mod: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pages = []
    for i, slide in enumerate(pptx_mod.Presentation(io.BytesIO(content)).slides, 1):
        blocks = [f"## Slide {i}"]
        for sh in slide.shapes:
            if sh.has_text_frame and (lines := [p.text.strip() for p in sh.text_frame.paragraphs if p.text.strip()]):
                blocks.append("\n".join(lines))
            if sh.has_table and (md := _format_table([[c.text.strip() for c in r.cells] for r in sh.table.rows])):
                blocks.append(md)
        pages.append({"page_number": i, "text": _clean_markdown("\n\n".join(blocks))})
    return pages, {}


def _pptx_stdlib(content: bytes) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    with _open_safe_zip(content) as z:
        slides = sorted((int(m.group(1)), n) for n in z.namelist() if (m := re.match(r"^ppt/slides/slide(\d+)\.xml$", n)))
        if not slides:
            raise ValueError("PPTX archive contains no slide XML files")
        pages = []
        for idx, (_, spath) in enumerate(slides, 1):
            root = ET.fromstring(z.read(spath))
            blocks, tbl_p = [f"## Slide {idx}"], set()
            for tbl in root.findall(f".//{a}tbl"):
                rows = []
                for tr in tbl.findall(f"{a}tr"):
                    row = []
                    for tc in tr.findall(f"{a}tc"):
                        parts = []
                        for p in tc.findall(f".//{a}p"):
                            tbl_p.add(p)
                            if txt := "".join(t.text or "" for t in p.findall(f".//{a}t")).strip():
                                parts.append(txt)
                        row.append(" ".join(parts))
                    rows.append(row)
                if md := _format_table(rows):
                    blocks.append(md)
            for p in root.findall(f".//{a}p"):
                if p not in tbl_p and (txt := "".join(t.text or "" for t in p.findall(f".//{a}t")).strip()):
                    blocks.append(txt)
            pages.append({"page_number": idx, "text": _clean_markdown("\n\n".join(blocks))})
    return pages, {}


def _parse_office(name: str, mime: str, content: bytes, kind: str, mod_name: str, label: str, lib_fn: Callable[[bytes, Any], tuple[list[dict[str, Any]], dict[str, Any]]], std_fn: Callable[[bytes], tuple[list[dict[str, Any]], dict[str, Any]]]) -> dict[str, Any]:
    with _open_safe_zip(content):
        pass
    if (mod := _optional_import(mod_name)) is not None:
        try:
            pages, extra = lib_fn(content, mod)
            return _resp(name, mime, pages, f"{kind}:{label}", extra=extra)
        except Exception:
            pass
    pages, extra = std_fn(content)
    return _resp(name, mime, pages, f"{kind}:stdlib-xml", extra=extra)


def _ocr_image(img: Any, tess: Any) -> str:
    try:
        return _clean_markdown(tess.image_to_string(img, lang="chi_sim+eng"))
    except Exception as exc:
        if exc.__class__.__name__ == "TesseractNotFoundError":
            raise
        try:
            return _clean_markdown(tess.image_to_string(img, lang="eng"))
        except Exception:
            return _clean_markdown(tess.image_to_string(img))


def _format_pdf_run(lines: list[tuple[str, float, bool]], body_sz: float | None) -> str:
    text = "\n".join(t for t, _, _ in lines).strip()
    if not text or not body_sz or body_sz <= 0 or len(lines) > 2 or len(text) > 160 or text.startswith(("#", "- ", "* ", "• ", "|")) or text.endswith((".", "。", ";", "；", ",", "，")):
        return text
    ratio, single = max(s for _, s, _ in lines) / body_sz, re.sub(r"\s+", " ", text)
    if ratio >= 1.6:
        return f"# {single}"
    if ratio >= 1.25:
        return f"## {single}"
    return f"### {single}" if (ratio >= 1.12 or (all(b for _, _, b in lines) and ratio >= 1.05)) else text


def _parse_pdf_pymupdf(doc: Any, fitz: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    tess, pil = _optional_import("pytesseract"), _optional_import("PIL.Image")
    cmd = getattr(getattr(tess, "pytesseract", None), "tesseract_cmd", "tesseract") or "tesseract"
    ocr_on = pil is not None and tess is not None and (shutil.which(cmd) is not None or Path(cmd).is_file())
    rgb_cs = getattr(fitz, "csRGB", None)
    extracted, nt_fonts, all_fonts, tbl_cnt = [], {}, {}, 0

    for page in doc:
        t_items, t_boxes = [], []
        if hasattr(page, "find_tables"):
            try:
                for tbl in getattr(page.find_tables(), "tables", None) or []:
                    raw = [["" if c is None else str(c).strip() for c in r] for r in (tbl.extract() or []) if r]
                    raw = [r for r in raw if any(r)]
                    if not raw:
                        continue
                    w = max(len(r) for r in raw)
                    pad = [r + [""] * (w - len(r)) for r in raw]
                    cols = [c for c in range(w) if any(r[c] for r in pad)]
                    rows = [[r[c] for c in cols] for r in pad] if cols else []
                    if len(rows) >= 2 and len(rows[0]) >= 2 and (md := _format_table(rows)):
                        bb = tuple(float(v) for v in tbl.bbox)
                        t_boxes.append(bb)
                        t_items.append((bb[1], bb[0], md))
                        tbl_cnt += 1
            except Exception:
                pass
        runs = []
        for blk in page.get_text("dict", sort=True).get("blocks", []):
            if blk.get("type") != 0:
                continue
            cur, orig = [], None
            for line in blk.get("lines", []):
                spans = line.get("spans", [])
                ltxt = "".join(s.get("text", "") for s in spans).strip()
                if not ltxt:
                    continue
                tot = bold = 0
                max_sz = 0.0
                for s in spans:
                    if st := s.get("text", "").strip():
                        n, sz = len(st), round(float(s.get("size", 0.0)), 1)
                        if sz > 0:
                            all_fonts[sz] = all_fonts.get(sz, 0) + n
                            max_sz = max(max_sz, sz)
                        tot += n
                        if int(s.get("flags", 0)) & 16:
                            bold += n
                lb = tuple(float(v) for v in line.get("bbox", blk.get("bbox", (0.0, 0.0, 0.0, 0.0))))
                cx, cy = (lb[0] + lb[2]) / 2.0, (lb[1] + lb[3]) / 2.0
                if t_boxes and any((r[0] - 2.0) <= cx <= (r[2] + 2.0) and (r[1] - 2.0) <= cy <= (r[3] + 2.0) for r in t_boxes):
                    if cur and orig:
                        runs.append((orig[0], orig[1], cur))
                        cur, orig = [], None
                    continue
                for s in spans:
                    if (st := s.get("text", "").strip()) and (sz := round(float(s.get("size", 0.0)), 1)) > 0:
                        nt_fonts[sz] = nt_fonts.get(sz, 0) + len(st)
                orig = orig or (lb[1], lb[0])
                cur.append((ltxt, max_sz, tot > 0 and bold == tot))
            if cur and orig:
                runs.append((orig[0], orig[1], cur))
        extracted.append((t_items, runs, page))

    counts = nt_fonts if len(nt_fonts) > 1 else all_fonts
    body_sz = max(counts.items(), key=lambda x: (x[1], -x[0]))[0] if counts else None
    pages, ocr_try, ocr_ok, ocr_skip = [], 0, 0, 0
    for idx, (t_items, runs, page) in enumerate(extracted, 1):
        items = list(t_items) + [(y, x, t) for y, x, ls in runs if (t := _format_pdf_run(ls, body_sz))]
        items.sort(key=lambda x: (round(x[0], 1), round(x[1], 1)))
        text = _clean_markdown("\n\n".join(x[2] for x in items))
        if not text.strip() and ocr_on:
            if ocr_try < MAX_PDF_OCR_PAGES:
                ocr_try += 1
                try:
                    kw: dict[str, Any] = {"dpi": PDF_OCR_DPI, "alpha": False, **({"colorspace": rgb_cs} if rgb_cs is not None else {})}
                    pix = page.get_pixmap(**kw)
                    if ot := _ocr_image(pil.frombytes("RGB", [pix.width, pix.height], pix.samples), tess):
                        text, ocr_ok = ot, ocr_ok + 1
                except Exception:
                    pass
            else:
                ocr_skip += 1
        pages.append({"page_number": idx, "text": text})
    extra = {k: v for k, v in [("table_count", tbl_cnt), ("ocr_pages", ocr_ok), ("ocr_truncated_pages", ocr_skip)] if v}
    return pages, extra


def _parse_pdf(name: str, mime: str, content: bytes) -> dict[str, Any]:
    if b"%PDF-" not in content[:1024]:
        raise ValueError("Invalid PDF document header")
    fitz, pypdf = _optional_import("pymupdf") or _optional_import("fitz"), _optional_import("pypdf")
    if fitz is not None:
        try:
            doc = fitz.open(stream=content, filetype="pdf")
            try:
                pages, extra = _parse_pdf_pymupdf(doc, fitz)
            finally:
                doc.close()
            return _resp(name, mime, pages, "pdf:pymupdf", extra=extra)
        except Exception:
            if pypdf is None:
                raise
    if pypdf is not None:
        pages = [{"page_number": i, "text": _clean_markdown(p.extract_text() or "")} for i, p in enumerate(pypdf.PdfReader(io.BytesIO(content)).pages, 1)]
        return _resp(name, mime, pages, "pdf:pypdf")
    return _one(name, mime, "", "pdf:unavailable", {"pdf_backend_available": False, "note": "No PDF parser backend (pypdf or pymupdf) installed; install pypdf or pymupdf for PDF text extraction."})


def _parse_image(name: str, mime: str, content: bytes) -> dict[str, Any]:
    extra: dict[str, Any] = {}
    pil, tess = _optional_import("PIL.Image"), _optional_import("pytesseract")
    img = None
    if pil is not None:
        try:
            img = pil.open(io.BytesIO(content))
            extra.update({"width": img.width, "height": img.height, **({"image_format": img.format} if img.format else {})})
        except Exception as exc:
            raise ValueError("Invalid or corrupted image file") from exc
    if img is not None and tess is not None:
        try:
            return _one(name, mime, _ocr_image(img, tess), "image:pytesseract", {**extra, "ocr_available": True})
        except Exception as exc:
            return _one(name, mime, "", "image:ocr-unavailable", {**extra, "ocr_available": False, "note": f"OCR execution unavailable ({exc.__class__.__name__}); install tesseract-ocr to enable image OCR."})
    return _one(name, mime, "", "image:ocr-unavailable", {**extra, "ocr_available": False, "note": "OCR backend (pytesseract/tesseract) not installed; install pytesseract and tesseract-ocr to extract text from images."})


def get_health_payload() -> dict[str, Any]:
    return {"status": "ok", "service": "docreader", "supported_formats": list(SUPPORTED_FORMATS)}


def parse_document(filename: str, content: bytes, mime_type: str | None = None) -> dict[str, Any]:
    name = Path(filename or "untitled.txt").name or "untitled.txt"
    mime, ext = _resolve_mime_and_ext(name, mime_type)
    if ext in {".md", ".markdown", ".mdx"}:
        return _one(name, mime, _clean_markdown(_decode_text(content)), "markdown")
    if ext in {".txt", ".log", ".rst", ".ini", ".cfg"}:
        return _one(name, mime, _clean_markdown(_decode_text(content)), "text")
    if ext in CODE_EXTENSIONS:
        lang, body = CODE_EXTENSIONS[ext], _decode_text(content).strip("\n")
        return _one(name, mime, f"```{lang}\n{body}\n```" if body else "", "code", {"language": lang})
    if ext in {".json", ".jsonl"}:
        return _parse_json(name, mime, content, ext)
    if ext in {".yaml", ".yml"}:
        body = _decode_text(content).strip("\n")
        return _one(name, mime, f"```yaml\n{body}\n```" if body else "", "yaml")
    if ext in {".csv", ".tsv"}:
        return _parse_csv(name, mime, content, "\t" if ext == ".tsv" else ",")
    if ext in {".html", ".htm", ".xhtml"}:
        return _parse_html(name, mime, content)
    if ext == ".pdf":
        return _parse_pdf(name, mime, content)
    if ext == ".docx":
        return _parse_office(name, mime, content, "docx", "docx", "python-docx", _docx_lib, _docx_stdlib)
    if ext == ".xlsx":
        return _parse_office(name, mime, content, "xlsx", "openpyxl", "openpyxl", _xlsx_lib, _xlsx_stdlib)
    if ext == ".pptx":
        return _parse_office(name, mime, content, "pptx", "pptx", "python-pptx", _pptx_lib, _pptx_stdlib)
    if ext in IMAGE_EXTENSIONS or mime.startswith("image/"):
        return _parse_image(name, mime, content)
    if b"\x00" not in content[:4096]:
        return _one(name, mime, _clean_markdown(_decode_text(content)), "text")
    raise ValueError(f"Unsupported binary file format: {name}")


def parse_base64_document(filename: str, content_base64: str, mime_type: str | None = None, max_bytes: int | None = None) -> dict[str, Any]:
    try:
        content = base64.b64decode(content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 content") from exc
    if max_bytes is not None and len(content) > max_bytes:
        raise ValueError(f"File exceeds maximum allowed size of {max_bytes} bytes")
    return parse_document(filename=filename, content=content, mime_type=mime_type)
