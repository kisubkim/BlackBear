#!/usr/bin/env python3
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary
"""Read-only static file server for the Blackbear mirror and policy server.

Same rules as serve.mjs (docs/SERVER_OPERATIONS.md), Python 3.8+ standard
library only:

    python3 serve.py --root <folder> [--port 8080] [--host 0.0.0.0] [--prefix /blackbear]
                     [--cert cert.pem --key key.pem] [--log access.log]

GET and HEAD of files only, no redirects, no folder listings, nothing outside
--root, never hidden files or key material (*.pem, *.key, *.pfx, *.p12,
*.crt, *.cer). HTTPS takes PEM files (convert a PFX with openssl first).
"""

import argparse
import datetime
import email.utils
import http.server
import os
import re
import ssl
import sys
import urllib.parse

CONTENT_TYPES = {
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".ps1": "text/plain; charset=utf-8",
    ".sh": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".zip": "application/zip",
    ".gz": "application/gzip",
    ".msi": "application/x-msi",
    ".vsix": "application/zip",
    ".html": "text/html; charset=utf-8",
}
MUTABLE = re.compile(
    r"^(latest\.txt|release\.json|SHA256SUMS\.txt|get\.ps1|get\.sh|policy\.json|policy-signing\.json)$",
    re.IGNORECASE,
)
PRIVATE = re.compile(r"(\.(pem|key|pfx|p12|crt|cer|previous|new|tmp)|^web\.config)$", re.IGNORECASE)


def resolve_request(root, prefix, url_path):
    """The file a request path names, or None (404)."""
    path_only = url_path.split("?", 1)[0]
    try:
        decoded = urllib.parse.unquote(path_only, errors="strict")
    except UnicodeDecodeError:
        return None
    if "\0" in decoded or "\\" in decoded:
        return None
    if prefix:
        if not decoded.startswith(prefix + "/"):
            return None
        decoded = decoded[len(prefix):]
    parts = [p for p in decoded.split("/") if p != ""]
    if not parts or any(p in (".", "..") or p.startswith(".") for p in parts):
        return None
    if PRIVATE.search(parts[-1]):
        return None
    real_root = os.path.realpath(root)
    target = os.path.join(real_root, *parts)
    if not os.path.exists(target):
        return None
    real = os.path.realpath(target)
    rel = os.path.relpath(real, real_root)
    if rel == "." or rel.startswith("..") or os.path.isabs(rel):
        return None
    if any(p.startswith(".") for p in rel.split(os.sep)):
        return None
    return real if os.path.isfile(real) else None


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "blackbear-serve"
    sys_version = ""
    root = "."
    prefix = ""
    log_file = None

    def log_message(self, fmt, *args):  # replaced by log_line
        pass

    def log_line(self, status, size):
        line = "%s %s %s %s %s %s\n" % (
            datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            self.client_address[0],
            self.command,
            self.path.split("?", 1)[0],
            status,
            size,
        )
        sys.stdout.write(line)
        sys.stdout.flush()
        if self.log_file:
            try:
                with open(self.log_file, "a", encoding="utf-8") as f:
                    f.write(line)
            except OSError:
                pass

    def send_text(self, status, text):
        body = (text + "\n").encode("utf-8") if text else b""
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if status == 405:
            self.send_header("Allow", "GET, HEAD")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        self.log_line(status, len(body))

    def serve(self, head):
        try:
            path = resolve_request(self.root, self.prefix, self.path)
        except OSError:
            path = None
        if path is None:
            self.send_text(404, "없습니다")
            return
        stat = os.stat(path)
        name = os.path.basename(path)
        etag = '"%x-%x"' % (stat.st_size, int(stat.st_mtime * 1000))
        ext = os.path.splitext(name)[1].lower()
        headers = {
            "Content-Type": CONTENT_TYPES.get(ext, "application/octet-stream"),
            "Last-Modified": email.utils.formatdate(stat.st_mtime, usegmt=True),
            "ETag": etag,
            "Cache-Control": "no-cache" if MUTABLE.match(name) else "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
        }
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            for k, v in headers.items():
                self.send_header(k, v)
            self.end_headers()
            self.log_line(304, 0)
            return
        self.send_response(200)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(stat.st_size))
        self.end_headers()
        if head:
            self.log_line(200, 0)
            return
        with open(path, "rb") as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
        self.log_line(200, stat.st_size)

    def do_GET(self):
        self.serve(False)

    def do_HEAD(self):
        self.serve(True)

    def not_allowed(self):
        self.send_text(405, "GET, HEAD만 받습니다")

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = not_allowed


def main(argv=None):
    p = argparse.ArgumentParser(description="흑곰 미러·정책 서버(읽기 전용 정적 파일)")
    p.add_argument("--root", required=True)
    p.add_argument("--port", type=int, default=8080)
    p.add_argument("--host", default="0.0.0.0")
    p.add_argument("--prefix", default="")
    p.add_argument("--cert")
    p.add_argument("--key")
    p.add_argument("--log")
    a = p.parse_args(argv)
    if not os.path.isdir(a.root):
        p.error("--root 폴더가 없습니다: %s" % a.root)
    if bool(a.cert) != bool(a.key):
        p.error("--cert 와 --key 는 함께 지정해야 합니다")
    prefix = "/" + a.prefix.strip("/")
    Handler.root = os.path.abspath(a.root)
    Handler.prefix = "" if prefix == "/" else prefix
    Handler.log_file = a.log
    httpd = http.server.ThreadingHTTPServer((a.host, a.port), Handler)
    scheme = "http"
    if a.cert:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(a.cert, a.key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"
    host = "<이 서버>" if a.host == "0.0.0.0" else a.host
    print("흑곰 운영 서버: %s://%s:%d%s/" % (scheme, host, httpd.server_address[1], Handler.prefix))
    print("폴더: %s (읽기 전용, 목록 없음, 리디렉션 없음)" % Handler.root)
    if scheme == "http":
        print("주의: http입니다. 사내 운영은 https를 쓰세요(docs/SERVER_OPERATIONS.md).")
    print("끝내려면 Ctrl+C", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
