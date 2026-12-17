"""Demo server: serves the page and runs the extractor on uploaded PDFs."""
from __future__ import annotations

import json
import os
import re
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from extractor import ScanTooHeavy, extract, parse_lines

ROOT = Path(__file__).parent / "web"

# Configuration (all optional; see .env.example)
PORT = int(os.environ.get("PORT", "8000"))
MAX_MB = float(os.environ.get("MAX_MB", "10"))
ALLOW_ORIGIN = os.environ.get("ALLOW_ORIGIN", "*")
MAX_BYTES = int(MAX_MB * 1024 * 1024)
MAX_TEXT_BYTES = 512 * 1024
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".ttf": "font/ttf",
    ".svg": "image/svg+xml",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "qaid-demo"

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", ALLOW_ORIGIN)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            return self._send(200, b'{"ok":true}', "application/json")
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (ROOT / rel).resolve()
        if not str(target).startswith(str(ROOT.resolve())) or not target.is_file():
            return self._send(404, b"not found", "text/plain; charset=utf-8")
        return self._send(200, target.read_bytes(), MIME.get(target.suffix, "application/octet-stream"))

    def do_POST(self):
        route = self.path.split("?")[0]
        if route == "/api/extract-text":
            return self._extract_text()
        if route != "/api/extract":
            return self._send(404, b"not found", "text/plain; charset=utf-8")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BYTES:
            return self._send(413, json.dumps({"error": "file too large"}).encode(), "application/json")
        payload = self.rfile.read(length)
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as fh:
                fh.write(payload)
                tmp = fh.name
            data = extract(tmp)
            data["file"] = "invoice.pdf"
            body = json.dumps(data, ensure_ascii=False).encode()
            return self._send(200, body, "application/json; charset=utf-8")
        except ScanTooHeavy:
            body = json.dumps(
                {
                    "error": "الفاتورة دي ممسوحة وثقيلة، مش هنقدر نخلصها في الوقت المناسب. جرّب نسخة أوضح أو PDF فيه نص.",
                    "code": "scan_too_heavy",
                },
                ensure_ascii=False,
            ).encode()
            return self._send(422, body, "application/json; charset=utf-8")
        except Exception as exc:  # noqa: BLE001
            body = json.dumps({"error": str(exc)}, ensure_ascii=False).encode()
            return self._send(500, body, "application/json; charset=utf-8")
        finally:
            if tmp and os.path.exists(tmp):
                os.unlink(tmp)

    def _extract_text(self):
        """Fields from text the visitor's browser already OCR'd. No file is stored."""
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_TEXT_BYTES:
            return self._send(413, json.dumps({"error": "text too large"}).encode(), "application/json")
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            text = payload.get("text") or ""
            name = (payload.get("file") or "invoice")[:120]
            if len(text.strip()) < 10:
                return self._send(
                    422,
                    json.dumps({"error": "مقدرناش نقرا نص واضح من الصورة. جرّب صورة أوضح وإضاءة أحسن."},
                               ensure_ascii=False).encode(),
                    "application/json; charset=utf-8",
                )
            lines = [re.sub(r"\s+", " ", ln).strip() for ln in text.splitlines()]
            lines = [ln for ln in lines if ln]
            data = parse_lines(lines, mode="ocr", pages=1, name=name)
            body = json.dumps(data, ensure_ascii=False).encode()
            return self._send(200, body, "application/json; charset=utf-8")
        except Exception as exc:  # noqa: BLE001
            body = json.dumps({"error": str(exc)}, ensure_ascii=False).encode()
            return self._send(500, body, "application/json; charset=utf-8")

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", ALLOW_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)


if __name__ == "__main__":
    print(f"serving on :{PORT}  (max upload {MAX_MB:g} MB, CORS {ALLOW_ORIGIN})", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
