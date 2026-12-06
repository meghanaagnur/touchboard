"""Cyberwave SO-101 bridge: latest-wins joint sender. Knows nothing about the LLM.

Env: CYBERWAVE_API_KEY, CYBERWAVE_ENVIRONMENT_ID (optional), CYBERWAVE_MODE=playground|simulation
"""
import os
import threading
import time
import traceback

OUR_JOINTS = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"]


class Twin:
    def __init__(self, asset="the-robot-studio/so101", rate_hz=6):
        self.asset, self.period = asset, 1.0 / rate_hz
        self.status = "off"
        self.detail = "CYBERWAVE_API_KEY not set - running without twin"
        self.joint_names = []
        self._latest = None
        self._lock = threading.Lock()
        self._robot = self._cw = None
        self.mode = os.environ.get("CYBERWAVE_MODE", "playground")
        self.last_sent = {}
        self.extra_sources = [x.strip() for x in os.environ.get("CYBERWAVE_EXTRA_SOURCES", "edit").split(",") if x.strip()]
        self._tel = {"reported": None, "t": 0, "error": "not started"}
        if os.environ.get("CYBERWAVE_API_KEY"):
            threading.Thread(target=self._connect, daemon=True).start()

    def _connect(self):
        try:
            self.status, self.detail = "connecting", "connecting to Cyberwave..."
            from cyberwave import Cyberwave

            env = os.environ.get("CYBERWAVE_ENVIRONMENT_ID") or None
            os.environ.pop("CYBERWAVE_ENVIRONMENT_ID", None)  # resolve it ourselves (slug or URL -> UUID)
            self._cw = Cyberwave()
            env = self._resolve_env(env) if env else None
            self._env = env
            self._robot = self._cw.twin(self.asset, environment_id=env) if env else self._cw.twin(self.asset)
            mode = os.environ.get("CYBERWAVE_MODE", "playground")
            if mode == "simulation":
                self._cw.affect("simulation", duration=1800)
                try:
                    self._robot.policy.ensure_attached()
                except Exception:
                    pass
            else:
                self._cw.affect("playground")
            try:
                self.joint_names = list(self._robot.get_controllable_joint_names())
            except Exception:
                self.joint_names = []
            self.status = "live"
            self.detail = (f"SO-101 connected ({mode}, env {env or 'Quickstart'}); "
                           f"joints: {', '.join(self.joint_names) or '?'}")
            print("[twin]", self.detail)
            threading.Thread(target=self._loop, daemon=True).start()
            threading.Thread(target=self._tel_loop, daemon=True).start()
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self.status, self.detail = "error", f"Cyberwave error: {e}"

    def _resolve_env(self, value: str) -> str:
        """Accept a UUID, a full URL, or a name slug copied from the address bar."""
        import re

        m = re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", value, re.I)
        if m:
            return m.group(0)
        slug = value.rstrip("/").split("/")[-1].lower()
        norm = lambda s: re.sub(r"[^a-z0-9]+", "-", str(s).lower()).strip("-")  # noqa: E731
        for e in self._cw.environments.list():
            name = norm(getattr(e, "name", ""))
            if name and (name.startswith(slug) or slug.startswith(name)):
                uuid = str(getattr(e, "uuid", "") or getattr(e, "id", ""))
                print(f"[twin] environment '{value}' -> {uuid} ({getattr(e, 'name', '')})")
                return uuid
        raise RuntimeError(f"No Cyberwave environment matches '{value}'")

    # ---------------------------------------------------- paper texture
    PAPER_ID = os.environ.get("CYBERWAVE_PAPER_ID", "touchboard-white-a4-board")

    def push_paper(self, png: bytes):
        """Latest-wins: show the embossed page as the texture of the paper in the scene."""
        if self.status != "live":
            return
        with self._lock:
            busy, self._paper = getattr(self, "_paper_busy", False), png
            if busy:
                return
            self._paper_busy = True
        threading.Thread(target=self._paper_loop, daemon=True).start()

    def _paper_loop(self):
        from cyberwave.rest.models.environment_procedural_primitive_patch_schema import (
            EnvironmentProceduralPrimitivePatchSchema as Patch,
        )
        while True:
            with self._lock:
                png, self._paper = self._paper, None
                if png is None:
                    self._paper_busy = False
                    return
            try:
                api, env = self._cw.api, self._env
                att = api.src_app_api_environments_upload_primitive_texture(env, ("page.png", png)).attachment_id
                prims = self._cw.environments.get(env).settings.get("procedural_primitives", [])
                paper = next((p for p in prims if p.get("id") == self.PAPER_ID), None)
                if paper is None:
                    self.detail = f"paper primitive '{self.PAPER_ID}' not found"
                    continue
                params = dict(paper.get("parameters") or {})
                params["texture"] = {"tint": False, "mapping": "stretch", "rotation_deg":
                                     float(os.environ.get("CYBERWAVE_PAPER_ROT", "0")), "attachment_id": str(att)}
                api.src_app_api_environments_update_environment_procedural_primitive(env, self.PAPER_ID, Patch(parameters=params))
                print("[twin] paper texture updated")
            except Exception as e:  # noqa: BLE001
                print("[twin] paper update failed:", e)

    def push(self, pose: dict):
        with self._lock:
            self._latest = pose

    def _resolve(self, key):
        names = self.joint_names
        if not names or key in names:
            return key
        for n in names:
            if key.split("_")[0] in n.lower() and key.split("_")[-1] in n.lower():
                return n
        idx = OUR_JOINTS.index(key) if key in OUR_JOINTS else -1
        return names[idx] if 0 <= idx < len(names) else None

    def _tel_loop(self):
        """Read back the joint state Cyberwave reports for the twin (never blocks the command loop)."""
        import math
        while True:
            time.sleep(1.0)
            try:
                raw = dict(self._robot.joints.get())
                self._tel = {"reported": {k: round(math.degrees(float(v)), 1) for k, v in raw.items()},
                             "t": time.time(), "error": None}
            except Exception as e:  # noqa: BLE001
                self._tel = {"reported": None, "t": time.time(), "error": str(e)[:200]}

    def telemetry(self) -> dict:
        if self.status != "live":
            return {"available": False, "reason": self.detail}
        tel, ours = self._tel, {}
        for k in OUR_JOINTS:
            n = self._resolve(k)
            if n:
                ours[n] = k
        rep = tel.get("reported") or {}
        rows = [{"joint": n, "name": ours.get(n, n), "commanded": self.last_sent.get(n), "reported": rep.get(n)}
                for n in (self.joint_names or sorted(rep))]
        hardware = self.mode == "hardware"
        return {"available": bool(rep), "reason": tel.get("error"), "age_s": round(time.time() - tel["t"], 1) if tel["t"] else None,
                "source": "measured" if hardware else "simulated",
                "label": ("Measured by the physical arm" if hardware else
                          f"Reported by the Cyberwave twin ({self.mode}): simulated state, not a hardware measurement"),
                "rows": rows}

    def _loop(self):
        """Send only the latest pose, all joints in ONE message, and only when something moved."""
        last_sent = self.last_sent
        while True:
            time.sleep(self.period)
            with self._lock:
                pose, self._latest = self._latest, None
            if not pose:
                continue
            batch = {}
            for key, deg in pose.items():
                name = self._resolve(key)
                if name is not None:
                    batch[name] = float(deg)
            if not batch or all(abs(last_sent.get(n, 1e9) - d) < 0.6 for n, d in batch.items()):
                continue
            moved = {n: d for n, d in batch.items() if abs(last_sent.get(n, 1e9) - d) >= 0.6}
            for extra in (self.extra_sources if moved else []):  # also drive viewers that are not in Simulate > Playground
                try:
                    self._robot.joints.set(dict(moved), degrees=True, source_type=extra)
                except Exception as e:  # noqa: BLE001
                    print(f"[twin] {extra} publish failed: {e}")
                    self.extra_sources = [x for x in self.extra_sources if x != extra]
            for name, deg in batch.items():  # one message per joint: the path proven to move the twin
                if abs(last_sent.get(name, 1e9) - deg) < 0.6:
                    continue
                try:
                    self._robot.joints.set(name, deg, degrees=True)
                    last_sent[name] = deg
                except Exception as e:  # noqa: BLE001
                    self.detail = f"joint set failed ({name}): {e}"
                    print("[twin]", self.detail)
