from __future__ import annotations

import base64
import importlib.util
import io
import struct
import unittest
import zipfile
import zlib

from app.parsers import get_health_payload, parse_base64_document, parse_document

FASTAPI_AVAILABLE = importlib.util.find_spec("fastapi") is not None


def build_sample_docx() -> bytes:
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>"
    )
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>"
        "<w:r><w:t>Architecture Overview</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>OKF compiles documents into verified Markdown pages.</w:t></w:r></w:p>"
        "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr>"
        "<w:r><w:t>Grounded claims track provenance</w:t></w:r></w:p>"
        "<w:tbl>"
        "<w:tr>"
        "<w:tc><w:p><w:r><w:t>Service</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>Port</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "<w:tr>"
        "<w:tc><w:p><w:r><w:t>docreader</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>8090</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "</w:tbl>"
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
        "<w:p><w:r><w:t>Second page deployment notes.</w:t></w:r></w:p>"
        "</w:body>"
        "</w:document>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("word/document.xml", document_xml)
    return buf.getvalue()


def build_sample_xlsx() -> bytes:
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/sharedStrings.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<sheets>"
        '<sheet name="Metrics" sheetId="1" r:id="rId1"/>'
        "</sheets>"
        "</workbook>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    shared_strings = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">'
        "<si><t>Metric</t></si>"
        "<si><t>Value</t></si>"
        "</sst>"
    )
    sheet1 = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<sheetData>"
        '<row r="1">'
        '<c r="A1" t="s"><v>0</v></c>'
        '<c r="B1" t="s"><v>1</v></c>'
        "</row>"
        '<row r="2">'
        '<c r="A2" t="inlineStr"><is><t>Recall</t></is></c>'
        '<c r="B2"><v>0.98</v></c>'
        "</row>"
        "</sheetData>"
        "</worksheet>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", rels)
        zf.writestr("xl/sharedStrings.xml", shared_strings)
        zf.writestr("xl/worksheets/sheet1.xml", sheet1)
    return buf.getvalue()


def build_sample_pdf() -> bytes:
    stream = b"BT /F1 12 Tf 72 720 Td (Hello OKF PDF) Tj ET\n"
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        f"5 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"endstream\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        out.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def build_sample_pptx() -> bytes:
    slide1 = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        "<p:cSld><p:spTree><p:sp><p:txBody>"
        "<a:p><a:r><a:t>OKF Launch Deck</a:t></a:r></a:p>"
        "<a:p><a:r><a:t>Hybrid BM25 and Vector Retrieval</a:t></a:r></a:p>"
        "</p:txBody></p:sp></p:spTree></p:cSld>"
        "</p:sld>"
    )
    slide2 = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        "<p:cSld><p:spTree><p:sp><p:txBody>"
        "<a:p><a:r><a:t>MCP Integration</a:t></a:r></a:p>"
        "</p:txBody></p:sp></p:spTree></p:cSld>"
        "</p:sld>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("ppt/slides/slide1.xml", slide1)
        zf.writestr("ppt/slides/slide2.xml", slide2)
    return buf.getvalue()


def build_minimal_png() -> bytes:
    def chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    signature = b"\x89PNG\r\n\x1a\n"
    ihdr = chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    idat = chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
    iend = chunk(b"IEND", b"")
    return signature + ihdr + idat + iend


class TestDocreaderParsers(unittest.TestCase):
    def assert_contract(self, result: dict) -> None:
        self.assertIn("filename", result)
        self.assertIn("mime_type", result)
        self.assertIn("markdown", result)
        self.assertIn("pages", result)
        self.assertIn("metadata", result)
        self.assertIsInstance(result["pages"], list)
        self.assertGreaterEqual(len(result["pages"]), 1)
        meta = result["metadata"]
        self.assertEqual(meta["page_count"], len(result["pages"]))
        self.assertEqual(meta["char_count"], len(result["markdown"]))
        self.assertTrue(meta["parser"])

    def test_health_payload(self) -> None:
        health = get_health_payload()
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["service"], "docreader")
        self.assertIsInstance(health["supported_formats"], list)
        for fmt in ("md", "html", "csv", "json", "docx", "xlsx", "pptx", "pdf"):
            self.assertIn(fmt, health["supported_formats"])

    def test_parse_markdown(self) -> None:
        raw = b"# Guide\r\n\r\nHello **world**.\r\n"
        result = parse_document("guide.md", raw)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "text/markdown")
        self.assertEqual(result["metadata"]["parser"], "markdown")
        self.assertEqual(result["markdown"], "# Guide\n\nHello **world**.")

    def test_parse_html(self) -> None:
        html = b"""
        <html>
          <head><title>Ignored</title><style>body { color: red; }</style></head>
          <body>
            <h1>Platform Spec</h1>
            <p>Read the <a href="https://example.com">docs</a> carefully.</p>
            <ul><li>First item</li><li>Second item</li></ul>
            <table>
              <tr><th>Name</th><th>Role</th></tr>
              <tr><td>ParadeDB</td><td>BM25 &amp; Vector</td></tr>
            </table>
            <script>alert("ignore")</script>
          </body>
        </html>
        """
        result = parse_document("spec.html", html)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "text/html")
        self.assertTrue(result["metadata"]["parser"].startswith("html:"))
        md = result["markdown"]
        self.assertIn("# Platform Spec", md)
        self.assertIn("[docs](https://example.com)", md)
        self.assertIn("- First item", md)
        self.assertIn("| Name | Role |", md)
        self.assertIn("| ParadeDB | BM25 & Vector |", md)
        self.assertNotIn("alert", md)
        self.assertNotIn("color: red", md)

    def test_parse_csv(self) -> None:
        csv_bytes = b"service,port,notes\ndocreader,8090,fast|modular\nserver,3100,api\n"
        result = parse_document("services.csv", csv_bytes)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "text/csv")
        self.assertEqual(result["metadata"]["parser"], "csv")
        self.assertEqual(result["metadata"]["row_count"], 3)
        self.assertEqual(result["metadata"]["column_count"], 3)
        self.assertIn("| service | port | notes |", result["markdown"])
        self.assertIn(r"| docreader | 8090 | fast\|modular |", result["markdown"])

    def test_parse_json_and_base64(self) -> None:
        payload = b'{"name":"okf","version":3}'
        encoded = base64.b64encode(payload).decode("ascii")
        result = parse_base64_document("config.json", encoded)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "application/json")
        self.assertEqual(result["metadata"]["parser"], "json")
        self.assertTrue(result["metadata"]["valid_json"])
        self.assertIn('"name": "okf"', result["markdown"])
        self.assertTrue(result["markdown"].startswith("```json"))

    def test_parse_yaml_and_code(self) -> None:
        yaml_res = parse_document("config.yaml", b"port: 8090\nmode: hybrid\n")
        self.assert_contract(yaml_res)
        self.assertEqual(yaml_res["metadata"]["parser"], "yaml")
        self.assertIn("```yaml", yaml_res["markdown"])

        code_res = parse_document("worker.py", b"def run():\n    return 42\n")
        self.assert_contract(code_res)
        self.assertEqual(code_res["metadata"]["parser"], "code")
        self.assertEqual(code_res["metadata"]["language"], "python")
        self.assertIn("```python", code_res["markdown"])

    def test_parse_docx_zip(self) -> None:
        docx_bytes = build_sample_docx()
        result = parse_document("architecture.docx", docx_bytes)
        self.assert_contract(result)
        self.assertEqual(
            result["mime_type"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        self.assertTrue(result["metadata"]["parser"].startswith("docx:"))
        self.assertEqual(result["metadata"]["page_count"], 2)
        self.assertIn("# Architecture Overview", result["pages"][0]["text"])
        self.assertIn("- Grounded claims track provenance", result["pages"][0]["text"])
        self.assertIn("| docreader | 8090 |", result["pages"][0]["text"])
        self.assertIn("Second page deployment notes.", result["pages"][1]["text"])

    def test_parse_xlsx_zip(self) -> None:
        xlsx_bytes = build_sample_xlsx()
        result = parse_document("metrics.xlsx", xlsx_bytes)
        self.assert_contract(result)
        self.assertTrue(result["metadata"]["parser"].startswith("xlsx:"))
        self.assertEqual(result["metadata"]["sheet_names"], ["Metrics"])
        self.assertIn("## Metrics", result["markdown"])
        self.assertIn("| Metric | Value |", result["markdown"])
        self.assertIn("| Recall | 0.98 |", result["markdown"])

    def test_parse_pptx_zip(self) -> None:
        pptx_bytes = build_sample_pptx()
        result = parse_document("deck.pptx", pptx_bytes)
        self.assert_contract(result)
        self.assertTrue(result["metadata"]["parser"].startswith("pptx:"))
        self.assertEqual(result["metadata"]["page_count"], 2)
        self.assertIn("## Slide 1", result["pages"][0]["text"])
        self.assertIn("OKF Launch Deck", result["pages"][0]["text"])
        self.assertIn("## Slide 2", result["pages"][1]["text"])
        self.assertIn("MCP Integration", result["pages"][1]["text"])

    def test_parse_pdf(self) -> None:
        pdf_bytes = build_sample_pdf()
        result = parse_document("manual.pdf", pdf_bytes)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "application/pdf")
        self.assertTrue(result["metadata"]["parser"].startswith("pdf:"))
        if result["metadata"]["parser"] == "pdf:unavailable":
            self.assertFalse(result["metadata"]["pdf_backend_available"])
            self.assertIn("note", result["metadata"])
        else:
            self.assertIn("Hello OKF PDF", result["markdown"])

    def test_parse_image_graceful_ocr_hook(self) -> None:
        png_bytes = build_minimal_png()
        result = parse_document("diagram.png", png_bytes)
        self.assert_contract(result)
        self.assertEqual(result["mime_type"], "image/png")
        self.assertIn("ocr_available", result["metadata"])
        if not result["metadata"]["ocr_available"]:
            self.assertIn("note", result["metadata"])

    def test_invalid_inputs_raise_value_error(self) -> None:
        with self.assertRaises(ValueError):
            parse_base64_document("bad.txt", "!!!not-base64!!!")
        with self.assertRaises(ValueError):
            parse_document("corrupt.docx", b"not-a-zip")
        with self.assertRaises(ValueError):
            parse_document("corrupt.pdf", b"not-a-pdf")


@unittest.skipUnless(FASTAPI_AVAILABLE, "fastapi not installed in this environment")
class TestDocreaderFastApi(unittest.TestCase):
    def setUp(self) -> None:
        from fastapi.testclient import TestClient
        from app.main import create_app

        self.client = TestClient(create_app())

    def test_health_endpoint(self) -> None:
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.headers.get("x-request-id"))
        body = resp.json()
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["service"], "docreader")
        self.assertIn("docx", body["supported_formats"])

        live = self.client.get("/health/live", headers={"X-Request-Id": "req-live-123"})
        self.assertEqual(live.status_code, 200)
        self.assertEqual(live.headers.get("x-request-id"), "req-live-123")
        self.assertEqual(live.json()["status"], "ok")
        self.assertGreaterEqual(live.json()["uptimeSeconds"], 0)

        ready = self.client.get("/health/ready")
        self.assertEqual(ready.status_code, 200)
        ready_body = ready.json()
        self.assertEqual(ready_body["status"], "ok")
        self.assertGreater(ready_body["max_upload_bytes"], 0)
        self.assertRegex(
            ready.headers.get("traceparent", ""),
            r"^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$",
        )

    def test_traceparent_propagation_and_redaction(self) -> None:
        from app.main import redact_log_value

        incoming_trace_id = "4bf92f3577b34da6a3ce929d0e0e4736"
        incoming_parent = "00f067aa0ba902b7"
        incoming_tp = f"00-{incoming_trace_id}-{incoming_parent}-01"
        resp = self.client.get(
            "/health/live",
            headers={"traceparent": incoming_tp, "X-Request-Id": "req-trace-1"},
        )
        self.assertEqual(resp.status_code, 200)
        echoed_tp = resp.headers.get("traceparent", "")
        parts = echoed_tp.split("-")
        self.assertEqual(len(parts), 4)
        self.assertEqual(parts[0], "00")
        self.assertEqual(parts[1], incoming_trace_id)
        self.assertEqual(len(parts[2]), 16)
        self.assertNotEqual(parts[2], incoming_parent)
        self.assertEqual(parts[3], "01")

        redacted = redact_log_value(
            {
                "authorization": "Bearer secret-jwt",
                "nested": {
                    "api_key": "okf_secret",
                    "password": "pw",
                    "token": "tok",
                    "clientSecret": "shh",
                    "safe": "visible",
                },
                "items": [{"access_token": "abc"}, {"ok": True}],
            }
        )
        self.assertEqual(redacted["authorization"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["api_key"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["password"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["token"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["clientSecret"], "[REDACTED]")
        self.assertEqual(redacted["nested"]["safe"], "visible")
        self.assertEqual(redacted["items"][0]["access_token"], "[REDACTED]")
        self.assertTrue(redacted["items"][1]["ok"])

    def test_upload_size_limit_413(self) -> None:
        from fastapi.testclient import TestClient
        from app.main import create_app

        small_client = TestClient(create_app(max_upload_bytes=32))
        oversized = b"x" * 64
        mp_resp = small_client.post(
            "/parse",
            files={"file": ("big.txt", oversized, "text/plain")},
            headers={"X-Request-Id": "req-413-mp"},
        )
        self.assertEqual(mp_resp.status_code, 413)
        self.assertEqual(mp_resp.headers.get("x-request-id"), "req-413-mp")

        json_resp = small_client.post(
            "/parse",
            json={
                "filename": "big.txt",
                "content_base64": base64.b64encode(oversized).decode("ascii"),
            },
            headers={"X-Request-Id": "req-413-json"},
        )
        self.assertEqual(json_resp.status_code, 413)
        self.assertEqual(json_resp.headers.get("x-request-id"), "req-413-json")

    def test_parse_json_endpoint(self) -> None:
        encoded = base64.b64encode(b"# Hello\n\nFrom JSON").decode("ascii")
        resp = self.client.post(
            "/parse",
            json={
                "filename": "hello.md",
                "content_base64": encoded,
                "mime_type": "text/markdown",
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["filename"], "hello.md")
        self.assertEqual(body["markdown"], "# Hello\n\nFrom JSON")
        self.assertEqual(body["metadata"]["page_count"], 1)

    def test_parse_multipart_docx_endpoint(self) -> None:
        docx_bytes = build_sample_docx()
        resp = self.client.post(
            "/parse",
            files={
                "file": (
                    "architecture.docx",
                    docx_bytes,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["filename"], "architecture.docx")
        self.assertEqual(body["metadata"]["page_count"], 2)
        self.assertIn("# Architecture Overview", body["markdown"])

    def test_parse_error_responses(self) -> None:
        bad_ct = self.client.post("/parse", content=b"plain", headers={"Content-Type": "text/plain"})
        self.assertEqual(bad_ct.status_code, 415)
        bad_b64 = self.client.post(
            "/parse",
            json={"filename": "x.txt", "content_base64": "%%%"},
        )
        self.assertEqual(bad_b64.status_code, 400)


if __name__ == "__main__":
    unittest.main()
