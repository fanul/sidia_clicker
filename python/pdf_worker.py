"""
SIDIA Python PDF & Scrapling Context Extraction Worker
Extracts structured text & chunks from downloaded SIDIA PDFs (or HTML snapshots)
for sqlite-vec embedding and LLM contextual feedback generation.

Extraction cascade:
  1. Docling (if installed) -> rich markdown structure
  2. PyMuPDF (fitz) -> fast, reliable multi-page text & metadata
  3. pypdf -> pure Python fallback
  + Scrapling (if installed) for HTML cleaning
"""

import argparse
import json
import os
import re
import sys
from html.parser import HTMLParser


def normalize_whitespace(text: str) -> str:
    if not text:
        return ""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _split_long_paragraph(para: str, chunk_size: int, overlap: int) -> list:
    """Split a long paragraph (e.g. participant table) by lines first so names are never cut mid-row."""
    lines = [ln.strip() for ln in para.split("\n") if ln.strip()]
    if len(lines) > 1:
        parts = []
        buf = ""
        for ln in lines:
            if len(buf) + len(ln) + 1 <= chunk_size:
                buf = f"{buf}\n{ln}" if buf else ln
            else:
                if buf:
                    parts.append(buf)
                # If a single line is still > chunk_size, slice it safely
                if len(ln) > chunk_size:
                    step = max(100, chunk_size - overlap)
                    for s in range(0, len(ln), step):
                        seg = ln[s : s + chunk_size].strip()
                        if seg:
                            parts.append(seg)
                    buf = ""
                else:
                    buf = ln
        if buf:
            parts.append(buf)
        return parts

    parts = []
    step = max(100, chunk_size - overlap)
    start = 0
    while start < len(para):
        part = para[start : start + chunk_size].strip()
        if part:
            parts.append(part)
        start += step
    return parts


def chunk_text(text: str, chunk_size: int = 1200, overlap: int = 150) -> list:
    clean = normalize_whitespace(text)
    if not clean:
        return []

    paragraphs = [p.strip() for p in clean.split("\n\n") if p.strip()]
    chunks = []
    current = ""

    for para in paragraphs:
        if len(para) > chunk_size:
            if current.strip():
                chunks.append(current.strip())
                current = ""
            chunks.extend(_split_long_paragraph(para, chunk_size, overlap))
            continue

        if len(current) + len(para) + 2 <= chunk_size:
            current = f"{current}\n\n{para}" if current else para
        else:
            if current.strip():
                chunks.append(current.strip())
                tail = current[-overlap:] if overlap > 0 and len(current) > overlap else ""
                candidate = f"{tail}\n\n{para}".strip() if tail else para
                if len(candidate) <= chunk_size:
                    current = candidate
                else:
                    current = para
            else:
                current = para

    if current.strip():
        chunks.append(current.strip())

    return [
        {"index": i, "content": c, "char_len": len(c)}
        for i, c in enumerate(chunks)
    ]


def extract_with_docling(pdf_path: str):
    from docling.document_converter import DocumentConverter  # type: ignore

    converter = DocumentConverter()
    result = converter.convert(pdf_path)
    md = result.document.export_to_markdown()
    pages = len(getattr(result.document, "pages", []) or [])
    return {
        "extractor": "docling",
        "pages": pages or 1,
        "text": normalize_whitespace(md),
        "metadata": {"format": "markdown"},
    }


def create_clean_unlocked_pdf(pdf_path: str, password: str = "") -> dict:
    """
    Create an unlocked, watermark-free copy (<name>_clean.pdf) of a SIDIA PDF.
    1. Opens PDF and unlocks encryption/permission locks (using password or empty string).
    2. Strips dedicated diagonal watermark content streams (e.g. pdf-lib 45-deg rotated overlays)
       and any rotated BT...ET watermark blocks without touching real horizontal letter content.
    3. Saves clean copy with PDF_ENCRYPT_NONE so copy/print/extract locks are completely removed.
    """
    try:
        import pymupdf as fitz  # type: ignore
    except ImportError:
        import fitz  # type: ignore

    base, ext = os.path.splitext(pdf_path)
    clean_path = f"{base}_clean{ext or '.pdf'}"

    doc = fitz.open(pdf_path)
    was_encrypted = bool(doc.is_encrypted)
    if doc.is_encrypted:
        unlocked = False
        for pwd in ([password, ""] if password else [""]):
            if doc.authenticate(pwd):
                unlocked = True
                break
        if not unlocked:
            doc.close()
            raise RuntimeError("PDF terkunci password dan gagal dibuka dengan sandi yang tersedia")

    # Pattern matching rotated text transform matrix (a b c d e f Tm where |b|>0.1 or |c|>0.1)
    rotated_tm_re = re.compile(
        r"[-+]?\d*\.?\d+\s+[-+]?0?\.[1-9]\d*\s+[-+]?0?\.[1-9]\d*\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+Tm"
    )
    bt_et_re = re.compile(rb"BT\b.*?\bET", re.DOTALL)

    streams_removed = 0
    for page in doc:
        xrefs = page.get_contents() or []
        for xref in xrefs:
            try:
                raw = doc.xref_stream(xref)
                if not raw:
                    continue
                decoded = raw.decode("latin1", errors="ignore")
                # Case A: Entire dedicated overlay stream stamped by pdf-lib (rotated diagonal watermark)
                if len(xrefs) > 1 and ("0.7071067" in decoded or (rotated_tm_re.search(decoded) and "/GS-" in decoded)):
                    doc.update_stream(xref, b"")
                    streams_removed += 1
                    continue

                # Case B: Mixed stream — strip only rotated BT...ET blocks while preserving horizontal text
                if rotated_tm_re.search(decoded):
                    def _drop_if_rotated(match):
                        blk = match.group(0).decode("latin1", errors="ignore")
                        if rotated_tm_re.search(blk):
                            return b""
                        return match.group(0)

                    cleaned_bytes = bt_et_re.sub(_drop_if_rotated, raw)
                    if len(cleaned_bytes) < len(raw):
                        doc.update_stream(xref, cleaned_bytes)
                        streams_removed += 1
            except Exception:
                continue

    doc.save(clean_path, encryption=fitz.PDF_ENCRYPT_NONE, garbage=4, deflate=True)
    page_count = len(doc)
    doc.close()

    return {
        "clean_pdf_path": clean_path,
        "was_encrypted": was_encrypted,
        "watermark_streams_removed": streams_removed,
        "pages": page_count,
    }


def extract_with_pymupdf(pdf_path: str):
    try:
        import pymupdf as fitz  # type: ignore
    except ImportError:
        import fitz  # type: ignore

    doc = fitz.open(pdf_path)
    parts = []
    for idx, page in enumerate(doc):
        # Secondary safety filter: keep only horizontal/normal text lines (skip any residual rotated artifacts)
        d = page.get_text("dict")
        lines_out = []
        for b in d.get("blocks", []):
            if b.get("type") != 0:
                continue
            for l in b.get("lines", []):
                dv = l.get("dir", (1.0, 0.0))
                if abs(dv[1]) > 0.15:
                    continue
                txt = "".join(s.get("text", "") for s in l.get("spans", [])).strip()
                if txt:
                    lines_out.append(txt)
        page_txt = "\n".join(lines_out).strip()
        if page_txt:
            parts.append(f"[Halaman {idx + 1}]\n{page_txt}")
    meta = dict(doc.metadata or {})
    page_count = len(doc)
    doc.close()
    return {
        "extractor": "pymupdf",
        "pages": page_count,
        "text": normalize_whitespace("\n\n".join(parts)),
        "metadata": {k: str(v) for k, v in meta.items() if v},
    }


def extract_with_pypdf(pdf_path: str):
    from pypdf import PdfReader  # type: ignore

    reader = PdfReader(pdf_path)
    parts = []
    for idx, page in enumerate(reader.pages):
        txt = page.extract_text() or ""
        if txt.strip():
            parts.append(f"[Halaman {idx + 1}]\n{txt.strip()}")
    return {
        "extractor": "pypdf",
        "pages": len(reader.pages),
        "text": normalize_whitespace("\n\n".join(parts)),
        "metadata": {},
    }


def extract_pdf(pdf_path: str, prefer: str = "auto"):
    if not os.path.exists(pdf_path):
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")

    errors = []
    order = ["docling", "pymupdf", "pypdf"]
    if prefer in order:
        order = [prefer] + [x for x in order if x != prefer]

    for engine in order:
        try:
            if engine == "docling":
                return extract_with_docling(pdf_path)
            if engine == "pymupdf":
                return extract_with_pymupdf(pdf_path)
            if engine == "pypdf":
                return extract_with_pypdf(pdf_path)
        except Exception as exc:
            errors.append(f"{engine}: {exc}")

    raise RuntimeError("All PDF extractors failed: " + " | ".join(errors))


class _SimpleTextParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self._skip = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self._skip = True

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript"):
            self._skip = False
        elif tag in ("p", "div", "tr", "li", "br", "h1", "h2", "h3", "h4"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self._skip and data.strip():
            self.parts.append(data.strip() + " ")


def extract_html(html_path: str):
    with open(html_path, "r", encoding="utf-8", errors="ignore") as f:
        raw = f.read()

    # Try Scrapling first if installed
    try:
        from scrapling.parser import Adaptor  # type: ignore

        page = Adaptor(raw)
        text = page.get_all_text(ignore_tags=("script", "style", "noscript"))
        return {
            "extractor": "scrapling",
            "pages": 1,
            "text": normalize_whitespace(text),
            "metadata": {},
        }
    except Exception:
        parser = _SimpleTextParser()
        parser.feed(raw)
        return {
            "extractor": "html_parser",
            "pages": 1,
            "text": normalize_whitespace("".join(parser.parts)),
            "metadata": {},
        }


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="SIDIA PDF & HTML Context Extractor")
    parser.add_argument("--pdf", help="Path to PDF file")
    parser.add_argument("--html", help="Path to HTML file")
    parser.add_argument("--password", default="", help="Optional password to unlock encrypted PDF")
    parser.add_argument("--engine", default="auto", choices=["auto", "docling", "pymupdf", "pypdf"])
    parser.add_argument("--chunk-size", type=int, default=900)
    parser.add_argument("--chunk-overlap", type=int, default=150)
    args = parser.parse_args()

    try:
        clean_info = None
        if args.pdf:
            target_pdf = args.pdf
            try:
                clean_info = create_clean_unlocked_pdf(args.pdf, password=args.password)
                target_pdf = clean_info["clean_pdf_path"]
            except Exception:
                target_pdf = args.pdf
            res = extract_pdf(target_pdf, prefer=args.engine)
        elif args.html:
            res = extract_html(args.html)
        else:
            raise ValueError("Either --pdf or --html is required")

        chunks = chunk_text(res["text"], chunk_size=args.chunk_size, overlap=args.chunk_overlap)
        output = {
            "ok": True,
            "extractor": res["extractor"],
            "pages": res["pages"],
            "char_count": len(res["text"]),
            "text": res["text"],
            "chunks": chunks,
            "clean_pdf_path": clean_info["clean_pdf_path"] if clean_info else None,
            "watermark_streams_removed": clean_info["watermark_streams_removed"] if clean_info else 0,
            "was_encrypted": clean_info["was_encrypted"] if clean_info else False,
            "metadata": res.get("metadata", {}),
        }
        sys.stdout.write(json.dumps(output, ensure_ascii=True))
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=True))
        sys.exit(1)


if __name__ == "__main__":
    main()
