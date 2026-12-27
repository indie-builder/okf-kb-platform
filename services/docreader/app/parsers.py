from __future__ import annotations

import base64
import binascii
import csv
import importlib
import io
import json
import mimetypes
import posixpath
import re
import shutil
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

SUPPORTED_FORMATS: list[str] = [
    "md",
    "txt",
    "code",
    "json",
    "yaml",
    "csv",
    "html",
    "pdf",
    "docx",
    "xlsx",
    "pptx",
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "bmp",
    "tiff",
]

MAX_ZIP_ENTRIES = 4096
MAX_ZIP_EXPANDED_BYTES = 128 * 1024 * 1024
MAX_PDF_OCR_PAGES = 20
PDF_OCR_DPI = 200

CODE_EXTENSIONS: dict[str, str] = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".jsx": "jsx",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".go": "go",
    ".rs": "rust",
    ".java": "java",
    ".kt": "kotlin",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".cs": "csharp",
    ".rb": "ruby",
    ".php": "php",
    ".sh": "bash",
    ".bash": "bash",
    ".zsh": "zsh",
    ".sql": "sql",
    ".toml": "toml",
    ".xml": "xml",
    ".css": "css",
    ".scss": "scss",
    ".vue": "vue",
    ".svelte": "svelte",
    ".swift": "swift",
    ".proto": "protobuf",
    ".graphql": "graphql",
    ".tf": "hcl",
}

IMAGE_EXTENSIONS: set[str] = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".bmp",
    ".tiff",
    ".tif",
}

MIME_BY_EXTENSION: dict[str, str] = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".mdx": "text/markdown",
    ".txt": "text/plain",
    ".log": "text/plain",
    ".rst": "text/x-rst",
    ".ini": "text/plain",
    ".cfg": "text/plain",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".json": "application/json",
    ".jsonl": "application/x-ndjson",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".html": "text/html",
    ".htm": "text/html",
    ".xhtml": "application/xhtml+xml",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".tiff": "image/tiff",
    ".tif": "image/tiff",
}

EXTENSION_BY_MIME: dict[str, str] = {
    "text/markdown": ".md",
    "text/plain": ".txt",
    "text/html": ".html",
    "application/xhtml+xml": ".html",
    "text/csv": ".csv",
    "text/tab-separated-values": ".tsv",
    "application/json": ".json",
    "application/x-ndjson": ".jsonl",
    "application/yaml": ".yaml",
    "text/yaml": ".yaml",
    "application/x-yaml": ".yaml",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/bmp": ".bmp",
    "image/tiff": ".tiff",
}


def _optional_import(module_name: str) -> Any | None:
    try:
        return importlib.import_module(module_name)
    except ImportError:
        return None


def _decode_text(content: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = content.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = content.decode("utf-8", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _clean_markdown(text: str) -> str:
    lines = [line.rstrip() for line in text.split("\n")]
    normalized = "\n".join(lines).strip()
    return re.sub(r"\n{3,}", "\n\n", normalized)


def _escape_table_cell(value: str) -> str:
    collapsed = re.sub(r"\s+", " ", value.strip())
    return collapsed.replace("|", r"\|")


def _format_markdown_table(rows: list[list[str]]) -> str:
    cleaned_rows = [[_escape_table_cell(cell) for cell in row] for row in rows]
    cleaned_rows = [row for row in cleaned_rows if any(cell for cell in row)]
    if not cleaned_rows:
        return ""
    width = max(len(row) for row in cleaned_rows)
    padded = [row + [""] * (width - len(row)) for row in cleaned_rows]
    header = "| " + " | ".join(padded[0]) + " |"
    separator = "| " + " | ".join(["---"] * width) + " |"
    body = ["| " + " | ".join(row) + " |" for row in padded[1:]]
    return "\n".join([header, separator, *body])


def _open_safe_zip(content: bytes) -> zipfile.ZipFile:
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ValueError("Invalid ZIP-based Office document") from exc
    infos = archive.infolist()
    if len(infos) > MAX_ZIP_ENTRIES:
        archive.close()
        raise ValueError("Archive entry count exceeds safety limit")
    if sum(info.file_size for info in infos) > MAX_ZIP_EXPANDED_BYTES:
        archive.close()
        raise ValueError("Archive expanded size exceeds safety limit")
    return archive


def _build_response(
    filename: str,
    mime_type: str,
    pages: list[dict[str, Any]],
    parser: str,
    markdown: str | None = None,
    extra_metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not pages:
        pages = [{"page_number": 1, "text": ""}]
    resolved_markdown = (
        _clean_markdown(markdown)
        if markdown is not None
        else _clean_markdown("\n\n".join(p["text"] for p in pages if p["text"]))
    )
    metadata: dict[str, Any] = {
        "page_count": len(pages),
        "char_count": len(resolved_markdown),
        "parser": parser,
    }
    if extra_metadata:
        metadata.update(extra_metadata)
    return {
        "filename": filename,
        "mime_type": mime_type,
        "markdown": resolved_markdown,
        "pages": pages,
        "metadata": metadata,
    }


def _resolve_mime_and_ext(filename: str, mime_type: str | None) -> tuple[str, str]:
    ext = Path(filename).suffix.lower()
    cleaned_mime = (mime_type or "").split(";")[0].strip().lower()
    if not ext and cleaned_mime in EXTENSION_BY_MIME:
        ext = EXTENSION_BY_MIME[cleaned_mime]
    if not cleaned_mime or cleaned_mime == "application/octet-stream":
        guessed = MIME_BY_EXTENSION.get(ext) or mimetypes.guess_type(filename)[0]
        cleaned_mime = guessed or "application/octet-stream"
    return cleaned_mime, ext


def _parse_markdown(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    text = _clean_markdown(_decode_text(content))
    return _build_response(filename, mime_type, [{"page_number": 1, "text": text}], "markdown", text)


def _parse_plain_text(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    text = _clean_markdown(_decode_text(content))
    return _build_response(filename, mime_type, [{"page_number": 1, "text": text}], "text", text)


def _parse_code(filename: str, mime_type: str, content: bytes, language: str) -> dict[str, Any]:
    body = _decode_text(content).strip("\n")
    markdown = f"```{language}\n{body}\n```" if body else ""
    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": markdown}],
        "code",
        markdown,
        {"language": language},
    )


def _parse_json(filename: str, mime_type: str, content: bytes, ext: str) -> dict[str, Any]:
    raw = _decode_text(content).strip()
    extra: dict[str, Any] = {}
    if ext == ".jsonl":
        formatted = raw
    else:
        try:
            parsed = json.loads(raw)
            formatted = json.dumps(parsed, indent=2, ensure_ascii=False)
            extra["valid_json"] = True
        except json.JSONDecodeError:
            formatted = raw
            extra["valid_json"] = False
    markdown = f"```json\n{formatted}\n```" if formatted else ""
    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": markdown}],
        "json",
        markdown,
        extra,
    )


def _parse_yaml(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    raw = _decode_text(content).strip("\n")
    markdown = f"```yaml\n{raw}\n```" if raw else ""
    return _build_response(filename, mime_type, [{"page_number": 1, "text": markdown}], "yaml", markdown)


def _parse_csv(filename: str, mime_type: str, content: bytes, delimiter: str) -> dict[str, Any]:
    text = _decode_text(content)
    rows = [row for row in csv.reader(io.StringIO(text), delimiter=delimiter) if any(cell.strip() for cell in row)]
    markdown = _format_markdown_table(rows)
    col_count = max((len(row) for row in rows), default=0)
    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": markdown}],
        "csv",
        markdown,
        {"row_count": len(rows), "column_count": col_count},
    )


class _HtmlToMarkdownParser(HTMLParser):
    SKIP_TAGS = {"script", "style", "noscript", "svg", "head"}
    BLOCK_TAGS = {"p", "div", "section", "article", "header", "footer", "main", "aside", "nav"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip_depth = 0
        self._in_pre = False
        self._in_code = False
        self._in_blockquote = False
        self._list_stack: list[tuple[str, int]] = []
        self._link_href: str | None = None
        self._link_text: list[str] = []
        self._in_table = False
        self._table_rows: list[list[str]] = []
        self._current_row: list[str] = []
        self._in_cell = False
        self._cell_parts: list[str] = []

    def _emit(self, text: str) -> None:
        if self._in_cell:
            self._cell_parts.append(text)
        elif self._link_href is not None:
            self._link_text.append(text)
        else:
            self.parts.append(text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t == "table":
            self._in_table = True
            self._table_rows = []
            return
        if self._in_table:
            if t == "tr":
                self._current_row = []
            elif t in {"th", "td"}:
                self._in_cell = True
                self._cell_parts = []
            elif t == "br" and self._in_cell:
                self._cell_parts.append(" ")
            return
        if t in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            self._emit(f"\n\n{'#' * int(t[1])} ")
        elif t in self.BLOCK_TAGS:
            self._emit("\n\n")
        elif t == "br":
            self._emit("\n")
        elif t == "hr":
            self._emit("\n\n---\n\n")
        elif t == "ul":
            self._list_stack.append(("ul", 0))
            self._emit("\n")
        elif t == "ol":
            self._list_stack.append(("ol", 0))
            self._emit("\n")
        elif t == "li":
            indent = "  " * max(len(self._list_stack) - 1, 0)
            if self._list_stack and self._list_stack[-1][0] == "ol":
                kind, idx = self._list_stack[-1]
                self._list_stack[-1] = (kind, idx + 1)
                self._emit(f"\n{indent}{idx + 1}. ")
            else:
                self._emit(f"\n{indent}- ")
        elif t in {"strong", "b"}:
            self._emit("**")
        elif t in {"em", "i"}:
            self._emit("*")
        elif t == "pre":
            self._in_pre = True
            self._emit("\n\n```\n")
        elif t == "code":
            self._in_code = True
            if not self._in_pre:
                self._emit("`")
        elif t == "blockquote":
            self._in_blockquote = True
            self._emit("\n\n> ")
        elif t == "a":
            href = attr_map.get("href", "").strip()
            if href and not href.lower().startswith("javascript:"):
                self._link_href = href
                self._link_text = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self.SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth > 0:
            return
        if self._in_table:
            if t in {"th", "td"} and self._in_cell:
                self._current_row.append("".join(self._cell_parts).strip())
                self._in_cell = False
                self._cell_parts = []
            elif t == "tr":
                if self._current_row:
                    self._table_rows.append(self._current_row)
                    self._current_row = []
            elif t == "table":
                table_md = _format_markdown_table(self._table_rows)
                self._in_table = False
                self._table_rows = []
                if table_md:
                    self.parts.append(f"\n\n{table_md}\n\n")
            return
        if t in {"h1", "h2", "h3", "h4", "h5", "h6", *self.BLOCK_TAGS}:
            self._emit("\n\n")
        elif t in {"ul", "ol"}:
            if self._list_stack:
                self._list_stack.pop()
            self._emit("\n\n")
        elif t in {"strong", "b"}:
            self._emit("**")
        elif t in {"em", "i"}:
            self._emit("*")
        elif t == "pre":
            self._in_pre = False
            self._emit("\n```\n\n")
        elif t == "code":
            if not self._in_pre:
                self._emit("`")
            self._in_code = False
        elif t == "blockquote":
            self._in_blockquote = False
            self._emit("\n\n")
        elif t == "a" and self._link_href is not None:
            href = self._link_href
            label = re.sub(r"\s+", " ", "".join(self._link_text)).strip()
            self._link_href = None
            self._link_text = []
            if label:
                self._emit(f"[{label}]({href})")
            else:
                self._emit(href)

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_pre or self._in_code:
            self._emit(data)
            return
        collapsed = re.sub(r"\s+", " ", data)
        if collapsed == " " and (not self.parts or self.parts[-1].endswith(("\n", " "))):
            if not self._in_cell and self._link_href is None:
                return
        self._emit(collapsed)

    def get_markdown(self) -> str:
        raw = "".join(self.parts)
        raw = re.sub(r"[ \t]+\n", "\n", raw)
        raw = re.sub(r"\n[ \t]+(?![-*0-9])", "\n", raw)
        return _clean_markdown(raw)


def _parse_html(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    html_text = _decode_text(content)
    bs4 = _optional_import("bs4")
    parser_name = "html:stdlib"
    if bs4 is not None:
        soup = bs4.BeautifulSoup(html_text, "html.parser")
        html_text = str(soup)
        parser_name = "html:bs4"
    converter = _HtmlToMarkdownParser()
    converter.feed(html_text)
    converter.close()
    markdown = converter.get_markdown()
    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": markdown}],
        parser_name,
        markdown,
    )


def _heading_level_from_style(style_name: str) -> int | None:
    cleaned = style_name.strip().lower()
    if cleaned == "title":
        return 1
    match = re.match(r"^heading\s*([1-6])$", cleaned)
    if match:
        return int(match.group(1))
    return None


def _parse_docx_with_python_docx(content: bytes, docx_mod: Any) -> list[dict[str, Any]]:
    document = docx_mod.Document(io.BytesIO(content))
    w_ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    pages_blocks: list[list[str]] = [[]]

    para_by_el = {p._element: p for p in document.paragraphs}
    table_by_el = {t._element: t for t in document.tables}

    for child in document.element.body:
        if child in para_by_el:
            para = para_by_el[child]
            has_page_break = any(
                br.get(f"{w_ns}type") == "page" for br in child.iter(f"{w_ns}br")
            )
            text = para.text.strip()
            if text:
                style_name = para.style.name if para.style is not None and para.style.name else ""
                p_style = child.find(f"{w_ns}pPr/{w_ns}pStyle")
                style_val = p_style.get(f"{w_ns}val", "") if p_style is not None else ""
                level = _heading_level_from_style(style_name) or _heading_level_from_style(style_val)
                if level is not None:
                    pages_blocks[-1].append(f"{'#' * level} {text}")
                elif child.find(f"{w_ns}pPr/{w_ns}numPr") is not None:
                    pages_blocks[-1].append(f"- {text}")
                else:
                    pages_blocks[-1].append(text)
            if has_page_break:
                pages_blocks.append([])
        elif child in table_by_el:
            table = table_by_el[child]
            rows = [[cell.text.strip() for cell in row.cells] for row in table.rows]
            table_md = _format_markdown_table(rows)
            if table_md:
                pages_blocks[-1].append(table_md)

    non_empty = [blocks for blocks in pages_blocks if blocks] or [[]]
    return [
        {"page_number": idx, "text": _clean_markdown("\n\n".join(blocks))}
        for idx, blocks in enumerate(non_empty, start=1)
    ]


def _parse_docx_stdlib(content: bytes) -> list[dict[str, Any]]:
    w_ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    with _open_safe_zip(content) as archive:
        if "word/document.xml" not in archive.namelist():
            raise ValueError("DOCX archive missing word/document.xml")
        xml_bytes = archive.read("word/document.xml")
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise ValueError("Malformed word/document.xml in DOCX") from exc

    body = root.find(f"{w_ns}body")
    if body is None:
        return [{"page_number": 1, "text": ""}]

    pages_blocks: list[list[str]] = [[]]

    def extract_paragraph(p_el: ET.Element) -> tuple[str, bool]:
        chunks: list[str] = []
        has_page_break = False
        for node in p_el.iter():
            if node.tag == f"{w_ns}t" and node.text:
                chunks.append(node.text)
            elif node.tag == f"{w_ns}tab":
                chunks.append("\t")
            elif node.tag == f"{w_ns}br":
                if node.attrib.get(f"{w_ns}type") == "page":
                    has_page_break = True
                else:
                    chunks.append("\n")
        return "".join(chunks).strip(), has_page_break

    for child in body:
        if child.tag == f"{w_ns}p":
            text, has_page_break = extract_paragraph(child)
            if text:
                p_pr = child.find(f"{w_ns}pPr")
                style_val = ""
                is_list = False
                if p_pr is not None:
                    p_style = p_pr.find(f"{w_ns}pStyle")
                    if p_style is not None:
                        style_val = p_style.attrib.get(f"{w_ns}val", "")
                    is_list = p_pr.find(f"{w_ns}numPr") is not None
                level = _heading_level_from_style(style_val)
                if level is not None:
                    pages_blocks[-1].append(f"{'#' * level} {text}")
                elif is_list:
                    pages_blocks[-1].append(f"- {text}")
                else:
                    pages_blocks[-1].append(text)
            if has_page_break:
                pages_blocks.append([])
        elif child.tag == f"{w_ns}tbl":
            rows: list[list[str]] = []
            for tr in child.findall(f"{w_ns}tr"):
                row_cells: list[str] = []
                for tc in tr.findall(f"{w_ns}tc"):
                    cell_texts = [extract_paragraph(p)[0] for p in tc.findall(f"{w_ns}p")]
                    row_cells.append(" ".join(t for t in cell_texts if t))
                rows.append(row_cells)
            table_md = _format_markdown_table(rows)
            if table_md:
                pages_blocks[-1].append(table_md)

    non_empty = [blocks for blocks in pages_blocks if blocks] or [[]]
    return [
        {"page_number": idx, "text": _clean_markdown("\n\n".join(blocks))}
        for idx, blocks in enumerate(non_empty, start=1)
    ]


def _parse_docx(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    with _open_safe_zip(content):
        pass
    docx_mod = _optional_import("docx")
    if docx_mod is not None:
        try:
            pages = _parse_docx_with_python_docx(content, docx_mod)
            return _build_response(filename, mime_type, pages, "docx:python-docx")
        except Exception:
            pass
    pages = _parse_docx_stdlib(content)
    return _build_response(filename, mime_type, pages, "docx:stdlib-xml")


def _col_ref_to_index(cell_ref: str) -> int | None:
    match = re.match(r"^([A-Za-z]+)", cell_ref)
    if not match:
        return None
    col = 0
    for ch in match.group(1).upper():
        col = col * 26 + (ord(ch) - ord("A") + 1)
    return col - 1


def _parse_xlsx_with_openpyxl(content: bytes, openpyxl_mod: Any) -> tuple[list[dict[str, Any]], list[str]]:
    wb = openpyxl_mod.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    pages: list[dict[str, Any]] = []
    sheet_names: list[str] = []
    try:
        for idx, name in enumerate(wb.sheetnames, start=1):
            ws = wb[name]
            rows = [
                ["" if val is None else str(val) for val in row]
                for row in ws.iter_rows(values_only=True)
            ]
            table_md = _format_markdown_table(rows)
            sheet_text = f"## {name}\n\n{table_md}" if table_md else f"## {name}"
            pages.append({"page_number": idx, "text": sheet_text})
            sheet_names.append(name)
    finally:
        wb.close()
    return pages, sheet_names


def _parse_xlsx_stdlib(content: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    main_ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    rel_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    pkg_rel_ns = "{http://schemas.openxmlformats.org/package/2006/relationships}"

    with _open_safe_zip(content) as archive:
        names = set(archive.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(f"{main_ns}si"):
                text = "".join(t.text or "" for t in si.iter(f"{main_ns}t"))
                shared_strings.append(text)

        rel_targets: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels_root = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
            for rel in rels_root.findall(f"{pkg_rel_ns}Relationship"):
                rid = rel.attrib.get("Id", "")
                target = rel.attrib.get("Target", "")
                if rid and target:
                    resolved = posixpath.normpath(posixpath.join("xl", target.lstrip("/")))
                    rel_targets[rid] = resolved

        sheet_entries: list[tuple[str, str]] = []
        if "xl/workbook.xml" in names:
            wb_root = ET.fromstring(archive.read("xl/workbook.xml"))
            for sheet in wb_root.findall(f".//{main_ns}sheet"):
                sheet_name = sheet.attrib.get("name", "Sheet")
                rid = sheet.attrib.get(f"{rel_ns}id", "")
                target = rel_targets.get(rid, "")
                if target in names:
                    sheet_entries.append((sheet_name, target))

        if not sheet_entries:
            fallback_paths = sorted(
                n for n in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)
            )
            if not fallback_paths:
                raise ValueError("XLSX archive contains no worksheet XML files")
            sheet_entries = [
                (Path(path).stem, path) for path in fallback_paths
            ]

        pages: list[dict[str, Any]] = []
        sheet_names: list[str] = []
        for idx, (sheet_name, path) in enumerate(sheet_entries, start=1):
            ws_root = ET.fromstring(archive.read(path))
            rows: list[list[str]] = []
            for row_el in ws_root.findall(f".//{main_ns}sheetData/{main_ns}row"):
                row_values: list[str] = []
                for c_el in row_el.findall(f"{main_ns}c"):
                    col_idx = _col_ref_to_index(c_el.attrib.get("r", ""))
                    if col_idx is None:
                        col_idx = len(row_values)
                    while len(row_values) <= col_idx:
                        row_values.append("")
                    cell_type = c_el.attrib.get("t", "")
                    value = ""
                    if cell_type == "s":
                        v_el = c_el.find(f"{main_ns}v")
                        if v_el is not None and v_el.text and v_el.text.isdigit():
                            s_idx = int(v_el.text)
                            if 0 <= s_idx < len(shared_strings):
                                value = shared_strings[s_idx]
                    elif cell_type == "inlineStr":
                        is_el = c_el.find(f"{main_ns}is")
                        if is_el is not None:
                            value = "".join(t.text or "" for t in is_el.iter(f"{main_ns}t"))
                    elif cell_type == "b":
                        v_el = c_el.find(f"{main_ns}v")
                        value = "TRUE" if v_el is not None and v_el.text == "1" else "FALSE"
                    else:
                        v_el = c_el.find(f"{main_ns}v")
                        if v_el is not None and v_el.text is not None:
                            value = v_el.text
                    row_values[col_idx] = value
                if any(cell.strip() for cell in row_values):
                    rows.append(row_values)
            table_md = _format_markdown_table(rows)
            sheet_text = f"## {sheet_name}\n\n{table_md}" if table_md else f"## {sheet_name}"
            pages.append({"page_number": idx, "text": sheet_text})
            sheet_names.append(sheet_name)

    return pages, sheet_names


def _parse_xlsx(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    with _open_safe_zip(content):
        pass
    openpyxl_mod = _optional_import("openpyxl")
    if openpyxl_mod is not None:
        try:
            pages, sheet_names = _parse_xlsx_with_openpyxl(content, openpyxl_mod)
            return _build_response(
                filename,
                mime_type,
                pages,
                "xlsx:openpyxl",
                extra_metadata={"sheet_names": sheet_names},
            )
        except Exception:
            pass
    pages, sheet_names = _parse_xlsx_stdlib(content)
    return _build_response(
        filename,
        mime_type,
        pages,
        "xlsx:stdlib-xml",
        extra_metadata={"sheet_names": sheet_names},
    )


def _parse_pptx_with_python_pptx(content: bytes, pptx_mod: Any) -> list[dict[str, Any]]:
    prs = pptx_mod.Presentation(io.BytesIO(content))
    pages: list[dict[str, Any]] = []
    for idx, slide in enumerate(prs.slides, start=1):
        blocks: list[str] = [f"## Slide {idx}"]
        for shape in slide.shapes:
            if shape.has_text_frame:
                lines = [p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip()]
                if lines:
                    blocks.append("\n".join(lines))
            if shape.has_table:
                rows = [
                    [cell.text.strip() for cell in row.cells]
                    for row in shape.table.rows
                ]
                table_md = _format_markdown_table(rows)
                if table_md:
                    blocks.append(table_md)
        pages.append({"page_number": idx, "text": _clean_markdown("\n\n".join(blocks))})
    return pages


def _parse_pptx_stdlib(content: bytes) -> list[dict[str, Any]]:
    a_ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    with _open_safe_zip(content) as archive:
        slide_entries: list[tuple[int, str]] = []
        for name in archive.namelist():
            match = re.match(r"^ppt/slides/slide(\d+)\.xml$", name)
            if match:
                slide_entries.append((int(match.group(1)), name))
        slide_entries.sort(key=lambda item: item[0])
        if not slide_entries:
            raise ValueError("PPTX archive contains no slide XML files")

        pages: list[dict[str, Any]] = []
        for page_idx, (_, slide_path) in enumerate(slide_entries, start=1):
            root = ET.fromstring(archive.read(slide_path))
            blocks: list[str] = [f"## Slide {page_idx}"]
            table_paragraphs: set[ET.Element] = set()
            for tbl in root.findall(f".//{a_ns}tbl"):
                rows: list[list[str]] = []
                for tr in tbl.findall(f"{a_ns}tr"):
                    row_cells: list[str] = []
                    for tc in tr.findall(f"{a_ns}tc"):
                        cell_parts: list[str] = []
                        for p in tc.findall(f".//{a_ns}p"):
                            table_paragraphs.add(p)
                            p_text = "".join(t.text or "" for t in p.findall(f".//{a_ns}t")).strip()
                            if p_text:
                                cell_parts.append(p_text)
                        row_cells.append(" ".join(cell_parts))
                    rows.append(row_cells)
                table_md = _format_markdown_table(rows)
                if table_md:
                    blocks.append(table_md)
            for p in root.findall(f".//{a_ns}p"):
                if p in table_paragraphs:
                    continue
                p_text = "".join(t.text or "" for t in p.findall(f".//{a_ns}t")).strip()
                if p_text:
                    blocks.append(p_text)
            pages.append({"page_number": page_idx, "text": _clean_markdown("\n\n".join(blocks))})
    return pages


def _parse_pptx(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    with _open_safe_zip(content):
        pass
    pptx_mod = _optional_import("pptx")
    if pptx_mod is not None:
        try:
            pages = _parse_pptx_with_python_pptx(content, pptx_mod)
            return _build_response(filename, mime_type, pages, "pptx:python-pptx")
        except Exception:
            pass
    pages = _parse_pptx_stdlib(content)
    return _build_response(filename, mime_type, pages, "pptx:stdlib-xml")


def _is_tesseract_available(pytesseract_mod: Any | None) -> bool:
    if pytesseract_mod is None:
        return False
    inner = getattr(pytesseract_mod, "pytesseract", None)
    cmd = getattr(inner, "tesseract_cmd", "tesseract") or "tesseract"
    return shutil.which(cmd) is not None or Path(cmd).is_file()


def _ocr_pil_image(img: Any, pytesseract_mod: Any) -> str:
    try:
        return _clean_markdown(pytesseract_mod.image_to_string(img, lang="chi_sim+eng"))
    except Exception as exc:
        if exc.__class__.__name__ == "TesseractNotFoundError":
            raise
        try:
            return _clean_markdown(pytesseract_mod.image_to_string(img, lang="eng"))
        except Exception:
            return _clean_markdown(pytesseract_mod.image_to_string(img))


def _normalize_pdf_table_rows(raw_rows: list[list[Any]]) -> list[list[str]]:
    rows = [
        ["" if cell is None else str(cell).strip() for cell in row]
        for row in raw_rows
        if row
    ]
    rows = [row for row in rows if any(row)]
    if not rows:
        return []
    width = max(len(row) for row in rows)
    padded = [row + [""] * (width - len(row)) for row in rows]
    keep_cols = [col for col in range(width) if any(row[col] for row in padded)]
    if not keep_cols:
        return []
    return [[row[col] for col in keep_cols] for row in padded]


def _bbox_center_in_any(
    bbox: tuple[float, float, float, float],
    regions: list[tuple[float, float, float, float]],
    margin: float = 2.0,
) -> bool:
    cx = (bbox[0] + bbox[2]) / 2.0
    cy = (bbox[1] + bbox[3]) / 2.0
    return any(
        (rx0 - margin) <= cx <= (rx1 + margin) and (ry0 - margin) <= cy <= (ry1 + margin)
        for rx0, ry0, rx1, ry1 in regions
    )


def _compute_pdf_body_font_size(
    non_table_counts: dict[float, int],
    all_counts: dict[float, int],
) -> float | None:
    counts = non_table_counts if len(non_table_counts) > 1 else all_counts
    if not counts:
        return None
    return max(counts.items(), key=lambda item: (item[1], -item[0]))[0]


def _format_pdf_text_run(
    lines: list[tuple[str, float, bool]],
    body_size: float | None,
) -> str:
    text = "\n".join(line_text for line_text, _, _ in lines).strip()
    if not text or not body_size or body_size <= 0:
        return text
    if (
        len(lines) > 2
        or len(text) > 160
        or text.startswith(("#", "- ", "* ", "• ", "|"))
        or text.endswith((".", "。", ";", "；", ",", "，"))
    ):
        return text
    max_size = max(size for _, size, _ in lines)
    all_bold = all(is_bold for _, _, is_bold in lines)
    ratio = max_size / body_size
    single_line = re.sub(r"\s+", " ", text)
    if ratio >= 1.6:
        return f"# {single_line}"
    if ratio >= 1.25:
        return f"## {single_line}"
    if ratio >= 1.12 or (all_bold and ratio >= 1.05):
        return f"### {single_line}"
    return text


def _parse_pdf_with_pymupdf(doc: Any, fitz_mod: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pytesseract_mod = _optional_import("pytesseract")
    pil_image_mod = _optional_import("PIL.Image")
    ocr_enabled = pil_image_mod is not None and _is_tesseract_available(pytesseract_mod)
    rgb_colorspace = getattr(fitz_mod, "csRGB", None)

    extracted_pages: list[
        tuple[
            list[tuple[float, float, str]],
            list[tuple[float, float, list[tuple[str, float, bool]]]],
            Any,
        ]
    ] = []
    non_table_font_counts: dict[float, int] = {}
    all_font_counts: dict[float, int] = {}
    table_count = 0

    for page in doc:
        table_items: list[tuple[float, float, str]] = []
        table_bboxes: list[tuple[float, float, float, float]] = []
        if hasattr(page, "find_tables"):
            try:
                finder = page.find_tables()
                for tbl in getattr(finder, "tables", None) or []:
                    rows = _normalize_pdf_table_rows(tbl.extract() or [])
                    if len(rows) < 2 or len(rows[0]) < 2:
                        continue
                    table_md = _format_markdown_table(rows)
                    if not table_md:
                        continue
                    bbox = tuple(float(v) for v in tbl.bbox)
                    table_bboxes.append(bbox)
                    table_items.append((bbox[1], bbox[0], table_md))
                    table_count += 1
            except Exception:
                pass

        text_runs: list[tuple[float, float, list[tuple[str, float, bool]]]] = []
        page_dict = page.get_text("dict", sort=True)
        for block in page_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            current_run: list[tuple[str, float, bool]] = []
            run_origin: tuple[float, float] | None = None
            for line in block.get("lines", []):
                spans = line.get("spans", [])
                line_text = "".join(span.get("text", "") for span in spans).strip()
                if not line_text:
                    continue
                weighted_chars = 0
                bold_chars = 0
                max_span_size = 0.0
                for span in spans:
                    span_text = span.get("text", "").strip()
                    if not span_text:
                        continue
                    char_len = len(span_text)
                    size = round(float(span.get("size", 0.0)), 1)
                    if size > 0:
                        all_font_counts[size] = all_font_counts.get(size, 0) + char_len
                        if size > max_span_size:
                            max_span_size = size
                    weighted_chars += char_len
                    if int(span.get("flags", 0)) & 16:
                        bold_chars += char_len

                line_bbox = tuple(float(v) for v in line.get("bbox", block.get("bbox", (0.0, 0.0, 0.0, 0.0))))
                if table_bboxes and _bbox_center_in_any(line_bbox, table_bboxes):
                    if current_run and run_origin is not None:
                        text_runs.append((run_origin[0], run_origin[1], current_run))
                        current_run = []
                        run_origin = None
                    continue

                for span in spans:
                    span_text = span.get("text", "").strip()
                    size = round(float(span.get("size", 0.0)), 1)
                    if span_text and size > 0:
                        non_table_font_counts[size] = non_table_font_counts.get(size, 0) + len(span_text)

                if run_origin is None:
                    run_origin = (line_bbox[1], line_bbox[0])
                line_is_bold = weighted_chars > 0 and bold_chars == weighted_chars
                current_run.append((line_text, max_span_size, line_is_bold))

            if current_run and run_origin is not None:
                text_runs.append((run_origin[0], run_origin[1], current_run))

        extracted_pages.append((table_items, text_runs, page))

    body_size = _compute_pdf_body_font_size(non_table_font_counts, all_font_counts)
    pages: list[dict[str, Any]] = []
    ocr_attempted = 0
    ocr_applied = 0
    ocr_skipped_limit = 0

    for idx, (table_items, text_runs, page) in enumerate(extracted_pages, start=1):
        ordered_items: list[tuple[float, float, str]] = list(table_items)
        for y0, x0, lines in text_runs:
            formatted = _format_pdf_text_run(lines, body_size)
            if formatted:
                ordered_items.append((y0, x0, formatted))
        ordered_items.sort(key=lambda item: (round(item[0], 1), round(item[1], 1)))
        page_text = _clean_markdown("\n\n".join(item[2] for item in ordered_items))

        if not page_text.strip() and ocr_enabled:
            if ocr_attempted < MAX_PDF_OCR_PAGES:
                ocr_attempted += 1
                try:
                    pixmap_kwargs: dict[str, Any] = {"dpi": PDF_OCR_DPI, "alpha": False}
                    if rgb_colorspace is not None:
                        pixmap_kwargs["colorspace"] = rgb_colorspace
                    pix = page.get_pixmap(**pixmap_kwargs)
                    pil_img = pil_image_mod.frombytes("RGB", [pix.width, pix.height], pix.samples)
                    ocr_text = _ocr_pil_image(pil_img, pytesseract_mod)
                    if ocr_text:
                        page_text = ocr_text
                        ocr_applied += 1
                except Exception:
                    pass
            else:
                ocr_skipped_limit += 1

        pages.append({"page_number": idx, "text": page_text})

    extra: dict[str, Any] = {}
    if table_count > 0:
        extra["table_count"] = table_count
    if ocr_applied > 0:
        extra["ocr_pages"] = ocr_applied
    if ocr_skipped_limit > 0:
        extra["ocr_truncated_pages"] = ocr_skipped_limit
    return pages, extra


def _parse_pdf(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    if b"%PDF-" not in content[:1024]:
        raise ValueError("Invalid PDF document header")
    fitz_mod = _optional_import("pymupdf") or _optional_import("fitz")
    pypdf_mod = _optional_import("pypdf")
    if fitz_mod is not None:
        try:
            doc = fitz_mod.open(stream=content, filetype="pdf")
            try:
                pages, extra = _parse_pdf_with_pymupdf(doc, fitz_mod)
            finally:
                doc.close()
            return _build_response(filename, mime_type, pages, "pdf:pymupdf", extra_metadata=extra)
        except Exception:
            if pypdf_mod is None:
                raise

    if pypdf_mod is not None:
        reader = pypdf_mod.PdfReader(io.BytesIO(content))
        pages = [
            {"page_number": idx, "text": _clean_markdown(page.extract_text() or "")}
            for idx, page in enumerate(reader.pages, start=1)
        ]
        return _build_response(filename, mime_type, pages, "pdf:pypdf")

    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": ""}],
        "pdf:unavailable",
        "",
        {
            "pdf_backend_available": False,
            "note": "No PDF parser backend (pypdf or pymupdf) installed; install pypdf or pymupdf for PDF text extraction.",
        },
    )


def _parse_image(filename: str, mime_type: str, content: bytes) -> dict[str, Any]:
    extra: dict[str, Any] = {}
    pil_image_mod = _optional_import("PIL.Image")
    pytesseract_mod = _optional_import("pytesseract")
    img = None

    if pil_image_mod is not None:
        try:
            img = pil_image_mod.open(io.BytesIO(content))
            extra["width"] = img.width
            extra["height"] = img.height
            if img.format:
                extra["image_format"] = img.format
        except Exception as exc:
            raise ValueError("Invalid or corrupted image file") from exc

    if img is not None and pytesseract_mod is not None:
        try:
            extracted = _ocr_pil_image(img, pytesseract_mod)
            extra["ocr_available"] = True
            return _build_response(
                filename,
                mime_type,
                [{"page_number": 1, "text": extracted}],
                "image:pytesseract",
                extracted,
                extra,
            )
        except Exception as exc:
            extra["ocr_available"] = False
            extra["note"] = f"OCR execution unavailable ({exc.__class__.__name__}); install tesseract-ocr to enable image OCR."
            return _build_response(
                filename,
                mime_type,
                [{"page_number": 1, "text": ""}],
                "image:ocr-unavailable",
                "",
                extra,
            )

    extra["ocr_available"] = False
    extra["note"] = "OCR backend (pytesseract/tesseract) not installed; install pytesseract and tesseract-ocr to extract text from images."
    return _build_response(
        filename,
        mime_type,
        [{"page_number": 1, "text": ""}],
        "image:ocr-unavailable",
        "",
        extra,
    )


def get_health_payload() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "docreader",
        "supported_formats": list(SUPPORTED_FORMATS),
    }


def parse_document(
    filename: str,
    content: bytes,
    mime_type: str | None = None,
) -> dict[str, Any]:
    clean_name = Path(filename or "untitled.txt").name or "untitled.txt"
    resolved_mime, ext = _resolve_mime_and_ext(clean_name, mime_type)

    if ext in {".md", ".markdown", ".mdx"}:
        return _parse_markdown(clean_name, resolved_mime, content)
    if ext in {".txt", ".log", ".rst", ".ini", ".cfg"}:
        return _parse_plain_text(clean_name, resolved_mime, content)
    if ext in CODE_EXTENSIONS:
        return _parse_code(clean_name, resolved_mime, content, CODE_EXTENSIONS[ext])
    if ext in {".json", ".jsonl"}:
        return _parse_json(clean_name, resolved_mime, content, ext)
    if ext in {".yaml", ".yml"}:
        return _parse_yaml(clean_name, resolved_mime, content)
    if ext == ".csv":
        return _parse_csv(clean_name, resolved_mime, content, ",")
    if ext == ".tsv":
        return _parse_csv(clean_name, resolved_mime, content, "\t")
    if ext in {".html", ".htm", ".xhtml"}:
        return _parse_html(clean_name, resolved_mime, content)
    if ext == ".pdf":
        return _parse_pdf(clean_name, resolved_mime, content)
    if ext == ".docx":
        return _parse_docx(clean_name, resolved_mime, content)
    if ext == ".xlsx":
        return _parse_xlsx(clean_name, resolved_mime, content)
    if ext == ".pptx":
        return _parse_pptx(clean_name, resolved_mime, content)
    if ext in IMAGE_EXTENSIONS or resolved_mime.startswith("image/"):
        return _parse_image(clean_name, resolved_mime, content)

    if b"\x00" not in content[:4096]:
        return _parse_plain_text(clean_name, resolved_mime, content)
    raise ValueError(f"Unsupported binary file format: {clean_name}")


def parse_base64_document(
    filename: str,
    content_base64: str,
    mime_type: str | None = None,
    max_bytes: int | None = None,
) -> dict[str, Any]:
    try:
        content = base64.b64decode(content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 content") from exc
    if max_bytes is not None and len(content) > max_bytes:
        raise ValueError(f"File exceeds maximum allowed size of {max_bytes} bytes")
    return parse_document(filename=filename, content=content, mime_type=mime_type)
