"""HTTP server: route registry, origin check, server-sent events."""
import os, json, queue, threading, traceback
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("TRANSCRIBER_PORT", 8765))
ORIGINS = {"http://tauri.localhost", "https://tauri.localhost", "tauri://localhost",
           f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}

_routes = {}
listeners, listeners_lock = [], threading.Lock()


def route(method, path):
    """Register a handler: fn(req) -> dict/list (200 JSON) | (code, obj) | bytes."""
    def deco(fn):
        _routes[(method, path)] = fn
        return fn
    return deco


def broadcast(ev):
    data = json.dumps(ev)
    with listeners_lock:
        for q in listeners: q.put(data)


class HttpError(Exception):
    def __init__(self, code, msg): super().__init__(msg); self.code = code


class Req:
    def __init__(self, h, url):
        self.h, self.q = h, {k: v[0] for k, v in parse_qs(url.query).items()}
        self._raw = None
    def raw(self):
        if self._raw is None: self._raw = self.h.rfile.read(int(self.h.headers.get("Content-Length", 0)))
        return self._raw
    def json(self):
        return json.loads(self.raw() or b"{}")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def end_headers(self):
        o = self.headers.get("Origin")
        if o in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", o)
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        super().end_headers()

    def send(self, code, body, ctype="application/json"):
        b = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204); self.end_headers()

    def handle_any(self, method):
        # Other websites open in a browser must not drive the engine (open files, read transcripts, use AI keys).
        o = self.headers.get("Origin")
        if o and o not in ORIGINS: return self.send(403, {"error": "forbidden origin"})
        url = urlparse(self.path)
        if method == "GET" and url.path == "/events": return self.events()
        fn = _routes.get((method, url.path))
        if not fn: return self.send(404, {"error": "not found"})
        try:
            r = fn(Req(self, url))
            if isinstance(r, tuple): self.send(r[0], r[1])
            elif isinstance(r, bytes): self.send(200, r)
            else: self.send(200, r if r is not None else {})
        except HttpError as e:
            self.send(e.code, {"error": str(e)})
        except Exception as e:
            traceback.print_exc()
            self.send(500, {"error": str(e)})

    def do_GET(self): self.handle_any("GET")
    def do_POST(self): self.handle_any("POST")

    def events(self):
        self.send_response(200); self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache"); self.end_headers()
        q = queue.Queue()
        with listeners_lock: listeners.append(q)
        try:
            while True:
                try: data = q.get(timeout=15)
                except queue.Empty: data = None
                self.wfile.write(f"data: {data}\n\n".encode() if data else b": ping\n\n"); self.wfile.flush()
        except Exception: pass
        finally:
            with listeners_lock: listeners.remove(q)


def make_server():
    # On Windows, reuse lets two copies share a port. Elsewhere it only skips the minute the system keeps the port
    # after the last run, which would leave the engine unavailable after a restart or an update.
    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    srv.daemon_threads = True
    return srv
