"""Board Brain - backend.

Serves the web UI, generates lessons (one LLM call per topic, cached), and mirrors
the whiteboard arm onto a Cyberwave SO-101 digital twin. Robot control never touches the LLM.

Env vars:
  GEMINI_API_KEY      - from aistudio.google.com (without it: scripted offline lesson)
  GEMINI_MODEL        - comma list, first preferred (default gemini-2.5-flash,gemini-2.5-flash-lite)
  LLM_PROVIDER        - default gemini (see providers.py to add mistral/ollama)
  CYBERWAVE_API_KEY   - optional: without it the arm runs only on the web board
  CYBERWAVE_MODE      - playground (free, default) | simulation (MuJoCo, uses credits)
  PORT                - default 8000
"""
import json
import os
import threading
import time
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from lesson import InvalidLesson, get_lesson
from providers import LLMError, get_provider

ROOT = Path(__file__).parent / "static"
PORT = int(os.environ.get("PORT", "8000"))
OUR_JOINTS = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"]


# ---------------------------------------------------------------- Cyberwave --
class Twin:
    """Latest-wins pose sender: the browser posts poses fast, we push at a steady rate."""

    def __init__(self):
        self.status = "off"
        self.detail = "CYBERWAVE_API_KEY not set - running board only"
        self.joint_names = []
        self._latest = None
        self._lock = threading.Lock()
        self._robot = None
        self._cw = None
        if os.environ.get("CYBERWAVE_API_KEY"):
            threading.Thread(target=self._connect, daemon=True).start()

    def _connect(self):
        try:
            self.status, self.detail = "connecting", "connecting to Cyberwave..."
            from cyberwave import Cyberwave

            self._cw = Cyberwave()
            self._robot = self._cw.twin("the-robot-studio/so101")
            mode = os.environ.get("CYBERWAVE_MODE", "playground")
            if mode == "simulation":
                self._cw.affect("simulation", duration=1800)
                try:
                    self._robot.policy.ensure_attached()
                except Exception:
                    pass
            else:
                self._cw.affect("playground")
            for getter in ("get_controllable_joint_names",):
                try:
                    self.joint_names = list(getattr(self._robot, getter)())
                except Exception:
                    self.joint_names = []
            self.status = "live"
            self.detail = f"SO-101 twin connected ({mode}); joints: {', '.join(self.joint_names) or '?'}"
            print("[twin]", self.detail)
            threading.Thread(target=self._loop, daemon=True).start()
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self.status, self.detail = "error", f"Cyberwave error: {e}"

    def push(self, pose: dict):
        with self._lock:
            self._latest = pose

    def _resolve(self, key):
        """Map our joint keys onto whatever names this twin exposes."""
        names = self.joint_names
        if not names or key in names:
            return key
        for n in names:
            if key.split("_")[0] in n.lower() and key.split("_")[-1] in n.lower():
                return n
        # Unknown naming (e.g. "1".."6"): fall back to standard SO-101 joint order.
        idx = OUR_JOINTS.index(key) if key in OUR_JOINTS else -1
        return names[idx] if 0 <= idx < len(names) else None

    def _loop(self):
        last_sent = {}
        while True:
            time.sleep(0.15)  # ~6-7 Hz is plenty for a smooth-looking twin
            with self._lock:
                pose, self._latest = self._latest, None
            if not pose:
                continue
            for key, deg in pose.items():
                name = self._resolve(key)
                if name is None or abs(last_sent.get(name, 1e9) - deg) < 0.8:
                    continue
                try:
                    self._robot.joints.set(name, float(deg), degrees=True)
                    last_sent[name] = deg
                except Exception as e:  # noqa: BLE001
                    self.detail = f"joint set failed ({name}): {e}"


TWIN = Twin()
PROVIDER = get_provider()


# ------------------------------------------------------------------- HTTP ----
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def log_message(self, fmt, *args):
        line = str(args[0]) if args else ""
        if "/api/pose" not in line and "/api/status" not in line:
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
            return self._json({
                "twin": TWIN.status, "twin_detail": TWIN.detail, "joints": TWIN.joint_names,
                "llm": PROVIDER.available(), "provider": PROVIDER.name, "model": PROVIDER.model,
            })
        return super().do_GET()

    def do_POST(self):
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        except json.JSONDecodeError:
            return self._json({"error": "bad json"}, 400)
        if self.path == "/api/pose":
            TWIN.push(body)
            return self._json({"ok": True})
        if self.path == "/api/lesson":
            try:
                res = get_lesson(str(body.get("topic", "")), float(body.get("hours", 3)), str(body.get("level", "2nd-year")))
                print(f"[lesson] {res['source']}: {res['lesson']['topic']}")
                return self._json(res)
            except LLMError as e:
                print("[lesson] LLM unavailable ->", e)
                return self._json({"error": str(e), "kind": e.kind}, 503)
            except InvalidLesson as e:
                print("[lesson] invalid response ->", e)
                return self._json({"error": f"invalid lesson: {e}", "kind": "invalid"}, 502)
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                return self._json({"error": str(e), "kind": "server"}, 500)
        self._json({"error": "not found"}, 404)


if __name__ == "__main__":
    print(f"Board Brain on http://localhost:{PORT}  | LLM: {PROVIDER.name} "
          f"{'on (' + PROVIDER.model + ')' if PROVIDER.available() else 'off -> scripted lesson'}  | Twin: {TWIN.status}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
