"""TouchBoard server: python touchboard.py  ->  http://localhost:8001

Env: GEMINI_API_KEY, GEMINI_MODEL, LLM_PROVIDER, CYBERWAVE_API_KEY, CYBERWAVE_ENVIRONMENT_ID, CYBERWAVE_MODE, PORT
"""
import json
import os
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def load_env(path=Path(__file__).parent / ".env"):
    """Read KEY=value lines from .env (keys never need to be typed into a terminal or chat)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            v = v.strip().strip('"').strip("'")
            if v and not v.startswith("paste-"):
                os.environ.setdefault(k.strip(), v)


load_env()

from providers import LLMError, get_provider  # noqa: E402  (after .env is loaded)
from tactile import InvalidPage, get_page  # noqa: E402
from twin_bridge import Twin  # noqa: E402

ROOT = Path(__file__).parent / "tb_static"
PORT = int(os.environ.get("PORT", "8001"))
TWIN = Twin()
PROVIDER = get_provider()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        line = str(args[0]) if args else ""
        if not any(k in line for k in ("/api/pose", "/api/status", "/api/telemetry", "/api/paper")):
            super().log_message(fmt, *args)

    def _json(self, obj, code=200):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/api/status":
            return self._json({"twin": TWIN.status, "twin_detail": TWIN.detail, "llm": PROVIDER.available(),
                               "provider": PROVIDER.name, "model": PROVIDER.model})
        if self.path == "/api/telemetry":
            return self._json(TWIN.telemetry())
        return super().do_GET()

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", 0))
            if n > 12_000_000:
                return self._json({"error": "image too large", "kind": "invalid"}, 413)
            body = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return self._json({"error": "bad json"}, 400)
        if self.path == "/api/pose":
            TWIN.push(body)
            return self._json({"ok": True})
        if self.path == "/api/paper":
            import base64
            png = base64.b64decode(str(body.get("png", "")).split(",")[-1] or b"")
            if png[:4] == b"\x89PNG":
                TWIN.push_paper(png)
            return self._json({"ok": True})
        if self.path == "/api/page":
            try:
                res = get_page(body.get("mode", "learn"), body.get("text", ""), body.get("image", ""),
                               body.get("mime", "image/jpeg"))
                print(f"[page] {res['source']}: {res['page']['title']}")
                return self._json(res)
            except LLMError as e:
                print("[page] LLM unavailable ->", e)
                return self._json({"error": str(e), "kind": e.kind}, 503)
            except InvalidPage as e:
                print("[page] invalid ->", e)
                return self._json({"error": str(e), "kind": "invalid"}, 502)
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                return self._json({"error": str(e), "kind": "server"}, 500)
        self._json({"error": "not found"}, 404)


if __name__ == "__main__":
    print(f"TouchBoard on http://localhost:{PORT} | LLM: {PROVIDER.name} "
          f"{'on (' + PROVIDER.model + ')' if PROVIDER.available() else 'off -> offline pages'} | Twin: {TWIN.status}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
