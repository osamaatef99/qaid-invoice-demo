"""Invoice field extraction for the demo.

Pipeline: PDF text layer (pdfplumber; characters are re-ordered from glyph
position so Arabic comes out in logical order) -> if the page carries almost no
text, rasterise with PyMuPDF and OCR with Tesseract (ara+eng) -> parse the
fields -> run arithmetic checks -> return the JSON the page renders.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

import pdfplumber

OCR_MAX_PAGES = int(os.environ.get("OCR_MAX_PAGES", "5"))
OCR_TIMEOUT = float(os.environ.get("OCR_TIMEOUT", "25"))
OCR_BUDGET = float(os.environ.get("OCR_BUDGET", "30"))


class ScanTooHeavy(Exception):
    """A scanned PDF that would take too long to OCR for a demo request."""


AR = "\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff"
AR_RE = re.compile(f"[{AR}]")
MONEY_RE = re.compile(r"[0-9][0-9,]*(?:\.[0-9]{1,2})?")


def _tokens(chars: list) -> list[str]:
    """One line's glyphs -> tokens in reading order (RTL for Arabic lines)."""
    chars = [c for c in chars if c["text"].strip()]
    chars.sort(key=lambda c: c["x0"])
    toks, cur = [], []
    for c in chars:
        if cur:
            prev = cur[-1]
            size = float(c.get("size") or 10)
            gap = c["x0"] - prev["x1"]
            a_prev, a_cur = bool(AR_RE.match(prev["text"])), bool(AR_RE.match(c["text"]))
            if gap > 0.18 * size or (a_prev != a_cur and gap > 0.05 * size):
                toks.append(cur)
                cur = [c]
                continue
        cur.append(c)
    if cur:
        toks.append(cur)

    out = []
    for t in toks:
        arabic = any(AR_RE.match(c["text"]) for c in t)
        seq = t[::-1] if arabic else t
        out.append((t[0]["x0"], "".join(unicodedata.normalize("NFKC", c["text"]) for c in seq)))

    if any(AR_RE.search(s) for _, s in out):
        out.sort(key=lambda x: -x[0])
    else:
        out.sort(key=lambda x: x[0])
    return [s for _, s in out]


def _lines(page) -> list[str]:
    rows: dict[int, list] = {}
    for c in page.chars:
        if c["text"].strip():
            rows.setdefault(round(c["top"] / 4), []).append(c)
    lines = []
    for key in sorted(rows):
        line = " ".join(_tokens(rows[key])).strip()
        line = re.sub(r"\s+", " ", line)
        if line:
            lines.append(line)
    return lines


def _ocr_lines(path: str) -> list[str]:
    import time
    import pymupdf

    doc = pymupdf.open(path)
    pages = len(doc)
    if pages > OCR_MAX_PAGES:
        raise ScanTooHeavy("too many pages")
    dpi = 300 if pages <= 2 else 200
    out: list[str] = []
    started = time.monotonic()
    for page in doc:
        if time.monotonic() - started > OCR_BUDGET:
            raise ScanTooHeavy("time budget")
        pix = page.get_pixmap(dpi=dpi)
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as fh:
            fh.write(pix.tobytes("png"))
            tmp = fh.name
        try:
            res = subprocess.run(
                ["tesseract", tmp, "stdout", "-l", "ara+eng", "--psm", "6"],
                capture_output=True, text=True, timeout=OCR_TIMEOUT,
            )
            text = res.stdout
        except subprocess.TimeoutExpired:
            raise ScanTooHeavy("tesseract timeout")
        finally:
            os.unlink(tmp)
        for line in text.splitlines():
            line = re.sub(r"\s+", " ", line).strip()
            if line:
                out.append(line)
    return out


def _num(s):
    if s is None:
        return None
    try:
        return float(str(s).replace(",", ""))
    except ValueError:
        return None


def _fmt(v):
    return None if v is None else f"{v:,.2f}"


def _money_after(lines: list[str], labels: list[str]):
    """Value on the line that starts with one of the labels."""
    for label in labels:
        for i, line in enumerate(lines):
            if not line.startswith(label):
                continue
            nums = [m.group(0) for m in MONEY_RE.finditer(line)]
            nums = [n for n in nums if not re.search(r"%\s*$", line[: line.find(n)])]
            if nums:
                return _num(nums[-1])
            if i + 1 < len(lines):
                m = MONEY_RE.search(lines[i + 1])
                if m:
                    return _num(m.group(0))
    return None


def extract(path: str) -> dict:
    with pdfplumber.open(path) as pdf:
        page_count = len(pdf.pages)
        lines: list[str] = []
        for p in pdf.pages:
            lines += _lines(p)

    chars = sum(len(re.sub(r"\s", "", ln)) for ln in lines)
    mode = "text"
    if chars < 80:
        lines = _ocr_lines(path)
        mode = "ocr"

    return parse_lines(lines, mode=mode, pages=page_count, name=os.path.basename(path))


def parse_lines(lines: list[str], mode: str = "ocr", pages: int = 1, name: str = "invoice") -> dict:
    """Turn already-extracted text lines into the invoice JSON.

    Used for PDFs read on the server and for text OCR'd in the visitor's browser.
    """
    page_count = pages
    invoice_no = _first(lines, [
        r"رقم\s*الفاتورة\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/\.]{2,24})",
        r"(?:Invoice|INV)\s*(?:No\.?|Number|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/\.]{2,24})",
    ])
    date = _first(lines, [
        r"التاريخ\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[-/\.]\d{1,2}[-/\.]\d{2,4})",
        r"(\d{4}-\d{2}-\d{2})",
    ])
    vat = _first(lines, [r"الرقم\s*الضريبي(?:\s*للمورد)?\s*:?\s*(3\d{14})", r"\b(3\d{14})\b"])
    vendor = _first(lines, [r"(?:اسم\s*)?المورد\s*:?\s*(.{3,60})"])
    if not vendor:
        vendor = _vendor(lines)
    currency = "SAR" if re.search(r"(SAR|ر\.س|ريال)", "\n".join(lines)) else None

    subtotal = _money_after(lines, ["المجموع قبل الضريبة", "المبلغ قبل الضريبة", "الإجمالي قبل الضريبة"])
    discount = _money_after(lines, ["الخصم"])
    vat_amt = _money_after(lines, ["ضريبة القيمة المضافة", "الضريبة", "VAT"])
    total = _money_after(lines, ["الإجمالي المستحق", "المبلغ المستحق", "الإجمالي", "Total"])
    if subtotal is None:
        subtotal = _money_after(lines, ["المجموع بعد الخصم", "الصافي"])

    items = _items(lines)

    checks = []
    vat_bad = False
    total_bad = False
    if subtotal is not None and vat_amt is not None and total is not None:
        base = subtotal - (discount or 0)
        vat_bad = abs(vat_amt - base * 0.15) > 1.0
        total_bad = abs(total - (base + vat_amt)) > 1.0
        checks.append({"label": "الضريبة تساوي 15% من الصافي", "ok": not vat_bad,
                       "detail": f"المتوقع {_fmt(base * 0.15)} · المقروء {_fmt(vat_amt)}"})
        checks.append({"label": "الإجمالي = الصافي + الضريبة", "ok": not total_bad,
                       "detail": f"المتوقع {_fmt(base + vat_amt)} · المقروء {_fmt(total)}"})
    if subtotal is None or vat_amt is None or total is None:
        checks.append({"label": "الحساب متحقَّق", "ok": False,
                       "detail": "فيه أرقام مالية ناقصة، فمش قادرين نتحقق من الحساب"})
    if items:
        s_items = sum(float(str(i["total"]).replace(",", "")) for i in items if i["total"] is not None)
        checks.append({"label": "مجموع البنود يطابق الإجمالي قبل الضريبة",
                       "ok": subtotal is not None and abs(s_items - subtotal) <= 1.0,
                       "detail": f"مجموع البنود {_fmt(s_items)}"})

    fields = []

    def add(key, label, value, note=None, flag=False):
        fields.append({"key": key, "label": label, "value": value, "note": note, "flag": flag})

    add("invoice_no", "رقم الفاتورة", invoice_no, None, invoice_no is None)
    add("date", "التاريخ", date, None, date is None)
    add("vendor", "اسم المورد", vendor, None, vendor is None)
    add("vat_no", "الرقم الضريبي للمورد", vat, "15 رقماً يبدأ بـ 3", vat is None)
    add("currency", "العملة", currency, None, currency is None)
    unverified = subtotal is None or vat_amt is None or total is None
    add("subtotal", "الإجمالي قبل الضريبة", _fmt(subtotal),
        "مش متحقَّق حسابياً" if unverified and subtotal is not None else None,
        subtotal is None or unverified)
    add("discount", "الخصم", _fmt(discount), "لا يوجد" if not discount else "خصم على مستوى الفاتورة",
        bool(discount) and mode == "ocr")
    add("vat", "ضريبة القيمة المضافة", _fmt(vat_amt),
        "لا تطابق 15% من الصافي" if vat_bad else ("مش متحقَّق حسابياً" if unverified and vat_amt is not None else None),
        vat_amt is None or vat_bad or unverified)
    add("total", "الإجمالي المستحق", _fmt(total),
        "لا يطابق الصافي + الضريبة" if total_bad else ("مش متحقَّق حسابياً" if unverified and total is not None else None),
        total is None or total_bad or unverified)

    flagged = sum(1 for f in fields if f["flag"]) + sum(1 for i in items if i["flag"])
    flagged += sum(1 for c in checks if not c["ok"])

    return {
        "file": name,
        "pages": page_count,
        "mode": mode,
        # نص الفاتورة كما اتقرأ — بيستخدمه فاحص ZATCA في الواجهة.
        "lines": lines[:250],
        "fields": fields,
        "items": items,
        "checks": checks,
        "flagged": flagged,
        "fields_total": len(fields),
        "fields_ok": sum(1 for f in fields if not f["flag"]),
    }


def _vendor(lines: list[str]):
    """First line that reads like the seller's name."""
    company = re.compile(r"(شركة|مؤسسة|مكتب|مصنع|متجر|محدودة|Company|LLC|Ltd)")
    not_seller = re.compile(r"(العميل|الرقم|التاريخ|البنود|الإجمالي|العملة)")
    for ln in lines:
        cand = re.split(r"\s*(?:فاتورة\s*ضريبية|فاتورة|Tax Invoice|INVOICE)", ln)[0].strip(" —-|")
        if company.search(cand) and not not_seller.search(cand) and 3 < len(cand) <= 70:
            return cand
    for ln in lines:
        if AR_RE.search(ln) and not not_seller.search(ln) and 6 < len(ln) <= 70:
            return ln
    return None


def _first(lines: list[str], patterns: list[str]):
    for pat in patterns:
        for line in lines:
            m = re.search(pat, line)
            if m:
                return m.group(1).strip()
    return None


def _items(lines: list[str]) -> list[dict]:
    start = None
    for i, ln in enumerate(lines):
        if re.search(r"^(البنود|الأصناف|تفاصيل الفاتورة|Items)$", ln) or (
            "الوصف" in ln and "الكمية" in ln
        ):
            start = i
            break
    if start is None:
        return []

    rows = []
    for ln in lines[start + 1:]:
        if re.match(r"^(المجموع|المبلغ|الإجمالي|ضريبة|الخصم|العملة|Total|Subtotal)", ln):
            break
        nums = MONEY_RE.findall(ln)
        if len(nums) < 3:
            continue
        total, unit, qty = _num(nums[-1]), _num(nums[-2]), _num(nums[-3])
        desc = ln[: ln.rfind(nums[-3])].strip(" —-|")
        if not desc or total is None:
            continue
        flag = qty is not None and abs(qty * unit - total) > 0.02
        rows.append({
            "desc": desc, "qty": _fmt(qty), "unit": _fmt(unit), "total": _fmt(total),
            "flag": flag, "note": "الكمية × السعر لا يساوي الإجمالي" if flag else None,
        })
    return rows


if __name__ == "__main__":
    print(json.dumps(extract(sys.argv[1]), ensure_ascii=False, indent=1))
