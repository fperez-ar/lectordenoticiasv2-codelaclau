#!/usr/bin/env python3
"""Lector — static file server + local CORS proxy.

Serves the app directory and exposes /proxy?url=<encoded-url>, a same-origin
passthrough so the browser can fetch cross-origin feeds/pages without relying
on flaky public CORS proxies. GET and POST are forwarded (POST enables
YouTube's innertube API). Stdlib only.

Usage: python3 serve.py [port]   (default 8093)
"""

import gzip
import http.server
import io
import ipaddress
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
import zlib

BIND = os.environ.get("LECTOR_BIND", "127.0.0.1")  # container: 0.0.0.0
DEFAULT_PORT = 8093
UPSTREAM_TIMEOUT = 30
MAX_BODY = 15 * 1024 * 1024  # upstream response cap

# Browser-like headers; some CDNs reject obvious bot UAs.
UPSTREAM_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9,es;q=0.8",
    "Accept-Encoding": "gzip, deflate",
}

FEED_ACCEPT = "application/rss+xml, application/atom+xml, text/xml, */*;q=0.1"
PAGE_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"

# Request headers the client may pass through for conditional GET; forwarded
# to upstream as-is so ETag/Last-Modified round-trips work end to end.
CONDITIONAL_REQUEST_HEADERS = ("If-None-Match", "If-Modified-Since")
CONDITIONAL_RESPONSE_HEADERS = ("ETag", "Last-Modified")

HEAD_OPEN_RE = re.compile(rb"<head\b[^>]*>", re.I)
BASE_TAG_RE = re.compile(rb"<base\b[^>]*>", re.I)
HTML_OPEN_RE = re.compile(rb"<html\b[^>]*>", re.I)
# Frame-busting / caching directives that break an in-frame render.
META_KILL_RE = re.compile(
    rb"""<meta\b[^>]*http-equiv\s*=\s*['"]?(?:refresh|content-security-policy)['"]?[^>]*>""",
    re.I,
)


def inject_base(body, url, charset):
    """Rewrite proxied HTML so relative asset URLs resolve at the real origin.

    The frame is served from our own origin, so a page's /css/... and /img/...
    references would hit this server and 404, leaving the page unstyled. A
    <base> pointing at the upstream URL restores them.
    """
    body = BASE_TAG_RE.sub(b"", body)
    body = META_KILL_RE.sub(b"", body)
    base = (
        b'<base href="' + url.encode("utf-8").replace(b'"', b"&quot;") + b'" target="_blank">'
    )
    if charset:
        base = b'<meta charset="' + charset.encode("ascii", "ignore") + b'">' + base

    m = HEAD_OPEN_RE.search(body)
    if m:
        return body[: m.end()] + base + body[m.end():]
    m = HTML_OPEN_RE.search(body)
    if m:
        return body[: m.end()] + b"<head>" + base + b"</head>" + body[m.end():]
    return b"<head>" + base + b"</head>" + body


def is_private_host(hostname):
    """True if hostname resolves to a private/loopback/reserved address."""
    try:
        infos = socket.getaddrinfo(hostname, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
        for _family, _t, _p, _c, sockaddr in infos:
            ip = ipaddress.ip_address(sockaddr[0])
            if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local:
                return True
    except Exception:
        return True  # can't resolve -> refuse
    return False


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path.startswith("/proxy"):
            self._proxy("GET")
        else:
            super().do_GET()

    def do_POST(self):
        if self.path.startswith("/proxy"):
            self._proxy("POST")
        else:
            self.send_error(404)

    def do_OPTIONS(self):
        # CORS preflight (only relevant if the app is served from elsewhere).
        self.send_response(204)
        self._cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _proxy_error(self, status, message):
        body = json.dumps({"error": message}).encode("utf-8")
        self.send_response(status)
        self._cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _proxy(self, method):
        qs = urllib.parse.urlparse(self.path).query
        url = urllib.parse.parse_qs(qs).get("url", [""])[0]
        if not url:
            return self._proxy_error(400, "Missing url parameter")

        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return self._proxy_error(400, "Only http/https URLs allowed")
        if is_private_host(parsed.hostname or ""):
            return self._proxy_error(403, "Refusing to fetch private addresses")

        kind = urllib.parse.parse_qs(qs).get("kind", [""])[0]
        headers = dict(UPSTREAM_HEADERS)
        headers["Accept"] = FEED_ACCEPT if kind == "feed" else PAGE_ACCEPT
        data = None
        if method == "POST":
            length = int(self.headers.get("Content-Length") or 0)
            data = self.rfile.read(length) if length else b""
            headers["Content-Type"] = self.headers.get("Content-Type", "application/json")

        # Forward the client's conditional-GET headers so ETag/Last-Modified
        # round-trip end to end (lets the app skip re-parsing unchanged feeds).
        for h in CONDITIONAL_REQUEST_HEADERS:
            v = self.headers.get(h)
            if v:
                headers[h] = v

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            resp = urllib.request.urlopen(req, timeout=UPSTREAM_TIMEOUT)
            status = resp.status
        except urllib.error.HTTPError as e:
            resp = e  # pass upstream error status/body through to the client
            status = e.code
        except Exception as e:
            return self._proxy_error(502, "Upstream fetch failed: %s" % str(e)[:200])

        with resp:
            if status == 304:
                self.send_response(304)
                self._cors_headers()
                for h in CONDITIONAL_RESPONSE_HEADERS:
                    v = resp.headers.get(h)
                    if v:
                        self.send_header(h, v)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            body = resp.read(MAX_BODY + 1)
            if len(body) > MAX_BODY:
                return self._proxy_error(502, "Upstream response exceeds %d bytes" % MAX_BODY)
            encoding = (resp.headers.get("Content-Encoding") or "").lower()
            try:
                if encoding == "gzip":
                    body = gzip.GzipFile(fileobj=io.BytesIO(body)).read()
                elif encoding == "deflate":
                    body = zlib.decompress(body, -zlib.MAX_WBITS)
            except Exception:
                pass  # serve as-is; the browser may still cope
            content_type = resp.headers.get("Content-Type", "application/octet-stream")

        if kind == "frame" and "html" in content_type.lower():
            charset = ""
            if "charset=" in content_type.lower():
                charset = content_type.lower().split("charset=", 1)[1].split(";")[0].strip()
            body = inject_base(body, url, charset)

        self.send_response(status)
        self._cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for h in CONDITIONAL_RESPONSE_HEADERS:
            v = resp.headers.get(h)
            if v:
                self.send_header(h, v)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        # Quieter static logs; keep proxy lines for debugging.
        if "/proxy" in (args[0] if args else ""):
            super().log_message(fmt, *args)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    server = http.server.ThreadingHTTPServer((BIND, port), Handler)
    print("Lector serving on http://%s:%d (proxy at /proxy?url=...)" % (BIND, port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
