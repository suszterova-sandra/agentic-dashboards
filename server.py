"""Agentic dashboards app: localhost backend.

    python3 server.py                     # 127.0.0.1:8769
    cd web && npm install && npm run dev  # UI on http://localhost:5179 (proxies /gd and /app here)

- /gd/<path>   proxy to GoodData with the API token from .env (GOODDATA_API_TOKEN) (the browser never calls GoodData directly)
- /app/config  host + workspace for the UI
- /app/token   token handed to the dashboard iframe through GoodData's setApiToken postMessage handshake

Binds to 127.0.0.1 only: the token it hands to the iframe is real.
"""
import json
import mimetypes
import sys
from http.client import HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
STATIC = HERE / "web" / "dist"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8769


def _load_env():
    """Settings from the environment, else from .env next to this file (see .env.example)."""
    import os
    env = {}
    for f in (HERE / ".env", HERE.parent / ".env"):
        if f.is_file():
            for line in f.read_text().splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    get = lambda k, d=None: os.environ.get(k) or env.get(k) or d
    token = get("GOODDATA_API_TOKEN")
    if not token:
        raise SystemExit("Set GOODDATA_API_TOKEN (copy .env.example to .env)")
    host, ws = get("GOODDATA_HOST"), get("GOODDATA_WORKSPACE")
    if not host or not ws:
        raise SystemExit("Set GOODDATA_HOST and GOODDATA_WORKSPACE (copy .env.example to .env)")
    return host.replace("https://", "").rstrip("/"), token, ws, get("DEFAULT_DASHBOARD", "")


HOST, TOKEN, WORKSPACE, DEFAULT_DASHBOARD = _load_env()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if args and ("/gd/" in str(args[0]) or "/app/" in str(args[0])):
            sys.stderr.write("%s\n" % (fmt % args))

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _route(self, method):
        url = urlparse(self.path)
        if url.path.startswith("/gd/"):
            return self._proxy(method, url)
        if url.path == "/app/config":
            return self._json({"host": f"https://{HOST}", "workspace": WORKSPACE, "defaultDashboard": DEFAULT_DASHBOARD})
        if url.path == "/app/token":
            return self._json({"token": TOKEN})
        return self._static(url.path)

    def _static(self, path):
        f = (STATIC / (path.lstrip("/") or "index.html")).resolve()
        if not str(f).startswith(str(STATIC)) or not f.is_file():
            f = STATIC / "index.html"
        if not f.is_file():
            return self._json({"error": "UI not built: cd web && npm run dev (or npm run build)"}, 404)
        body = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(f.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _proxy(self, method, url):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        headers = {"Authorization": f"Bearer {TOKEN}", "Accept": self.headers.get("Accept", "*/*")}
        if self.headers.get("Content-Type"):
            headers["Content-Type"] = self.headers["Content-Type"]
        path = url.path[3:] + (f"?{url.query}" if url.query else "")
        conn = HTTPSConnection(HOST, timeout=300)
        try:
            conn.request(method, path, body=body, headers=headers)
            resp = conn.getresponse()
            self.send_response(resp.status)
            for h in ("Content-Type", "Content-Disposition"):
                if resp.getheader(h):
                    self.send_header(h, resp.getheader(h))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            while True:  # stream through: AI Assistant answers arrive as server-sent events
                chunk = resp.read1(16384)
                if not chunk:
                    break
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            conn.close()

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    def do_PUT(self):
        self._route("PUT")

    def do_PATCH(self):
        self._route("PATCH")

    def do_DELETE(self):
        self._route("DELETE")


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.daemon_threads = True
    print(f"Agentic dashboards backend → http://127.0.0.1:{PORT}  (UI: cd web && npm run dev → http://localhost:5179)")
    srv.serve_forever()
