"""Lesson generation: ONE LLM call per (topic, hours, level), validated and cached on disk.

Nothing here knows about the robot or inverse kinematics; the browser turns the
diagram primitives into pen paths itself.
"""
import hashlib
import json
import re
from pathlib import Path

from providers import LLMError, get_provider

CACHE = Path(__file__).parent / "lesson_cache"
PRIM_TYPES = ["line", "arrow", "circle", "rect", "curve", "label"]

# Gemini structured-output schema (OpenAPI subset).
_PRIM = {
    "type": "OBJECT",
    "properties": {
        "t": {"type": "STRING", "enum": PRIM_TYPES},
        **{k: {"type": "NUMBER"} for k in ("x1", "y1", "x2", "y2", "x", "y", "r", "w", "h")},
        "pts": {"type": "ARRAY", "items": {"type": "ARRAY", "items": {"type": "NUMBER"}}},
        "text": {"type": "STRING"},
    },
    "required": ["t"],
}
_SAY = {"type": "ARRAY", "items": {"type": "STRING"}}
_DIAG = {"type": "ARRAY", "items": _PRIM}
SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "topic": {"type": "STRING"},
        "mindmap": {
            "type": "OBJECT",
            "properties": {
                "center": {"type": "STRING"},
                "branches": {"type": "ARRAY", "items": {
                    "type": "OBJECT",
                    "properties": {"title": {"type": "STRING"}, "priority": {"type": "INTEGER"}, "minutes": {"type": "INTEGER"}},
                    "required": ["title", "priority", "minutes"]}},
            },
            "required": ["center", "branches"],
        },
        "sections": {"type": "ARRAY", "items": {
            "type": "OBJECT",
            "properties": {
                "title": {"type": "STRING"},
                "say": _SAY, "diagram": _DIAG,
                "simpler_say": _SAY, "simpler_diagram": _DIAG,
                "fresh_say": _SAY, "fresh_diagram": _DIAG,
                "check": {"type": "OBJECT", "properties": {
                    "q": {"type": "STRING"}, "options": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "answer": {"type": "INTEGER"}}, "required": ["q", "options", "answer"]},
            },
            "required": ["title", "say", "diagram", "simpler_say", "simpler_diagram", "fresh_say", "fresh_diagram", "check"]}},
    },
    "required": ["topic", "mindmap", "sections"],
}

PROMPT = """You are Board Brain, a robot tutor that teaches engineering students at a whiteboard by drawing with a robot arm.
Student: {level} engineering student. Topic: {topic}. Exam in {hours} hours.

Produce the WHOLE lesson in one JSON object:
- mindmap: center (<=3 words) and 4-6 branches. Triage like a smart senior the night before an exam:
  priority 1 = must-know / most asked, 2 = likely, 3 = nice to have. Minutes per branch should add up to about {budget}.
- sections: exactly one per branch, SAME ORDER as branches. Each has:
  say: 2-4 short spoken sentences, like a teacher at a board.
  diagram: 3-8 primitives the robot pen draws while talking (real engineering sketches: free-body diagrams,
           link chains with angles, axes and graphs, circuits as boxes/lines; not decoration).
  simpler_say + simpler_diagram: re-explanation for a confused student using a concrete everyday analogy
           (cricket, bikes, cranes, pressure cookers).
  fresh_say + fresh_diagram: a third, totally different explanation: a tiny worked example with numbers.
  check: one recall question with exactly 3 options and the index (0-2) of the correct one.
Diagram primitives (board: x 0..100 left to right, y 0..60 top to bottom; keep inside x 5..95, y 8..55):
  {{"t":"line","x1","y1","x2","y2"}} {{"t":"arrow","x1","y1","x2","y2"}} {{"t":"circle","x","y","r"}}
  {{"t":"rect","x","y","w","h"}} {{"t":"curve","pts":[[x,y],...]}} {{"t":"label","x","y","text"}} (<=4 words, max 4 labels per diagram)
Return ONLY the JSON."""


class InvalidLesson(Exception):
    pass


def _num(v, lo, hi, default):
    try:
        return max(lo, min(hi, float(v)))
    except (TypeError, ValueError):
        return default


def _prims(items):
    out = []
    for p in items or []:
        if not isinstance(p, dict) or p.get("t") not in PRIM_TYPES:
            continue
        t = p["t"]
        q = {"t": t}
        if t in ("line", "arrow"):
            for k in ("x1", "x2"):
                q[k] = _num(p.get(k), 2, 98, 50)
            for k in ("y1", "y2"):
                q[k] = _num(p.get(k), 2, 58, 30)
        elif t == "circle":
            q.update(x=_num(p.get("x"), 2, 98, 50), y=_num(p.get("y"), 2, 58, 30), r=_num(p.get("r"), 0.8, 28, 4))
        elif t == "rect":
            q.update(x=_num(p.get("x"), 2, 95, 10), y=_num(p.get("y"), 2, 55, 10),
                     w=_num(p.get("w"), 1, 90, 10), h=_num(p.get("h"), 1, 50, 8))
        elif t == "curve":
            pts = [[_num(pt[0], 2, 98, 50), _num(pt[1], 2, 58, 30)]
                   for pt in (p.get("pts") or []) if isinstance(pt, (list, tuple)) and len(pt) >= 2]
            if len(pts) < 2:
                continue
            q["pts"] = pts[:60]
        elif t == "label":
            text = str(p.get("text", "")).strip()[:40]
            if not text:
                continue
            q.update(x=_num(p.get("x"), 2, 95, 10), y=_num(p.get("y"), 4, 58, 10), text=text)
        out.append(q)
    return out[:14]


def _say(items):
    return [str(s).strip()[:300] for s in (items or []) if str(s).strip()][:5]


def validate(raw) -> dict:
    """Enforce SCHEMA's shape, repair small issues, reject anything unusable."""
    if not isinstance(raw, dict):
        raise InvalidLesson("not an object")
    mm, secs = raw.get("mindmap"), raw.get("sections")
    if not isinstance(mm, dict) or not isinstance(mm.get("branches"), list) or not isinstance(secs, list):
        raise InvalidLesson("missing mindmap/sections")
    n = min(len(mm["branches"]), len(secs), 6)
    if n < 2:
        raise InvalidLesson("fewer than 2 topics")
    branches, sections = [], []
    for b, s in zip(mm["branches"][:n], secs[:n]):
        if not isinstance(b, dict) or not isinstance(s, dict):
            raise InvalidLesson("bad branch/section")
        title = str(b.get("title") or s.get("title") or "").strip()[:22]
        say = _say(s.get("say"))
        if not title or not say:
            raise InvalidLesson("section without title or explanation")
        branches.append({"title": title, "priority": int(_num(b.get("priority"), 1, 3, 2)),
                         "minutes": int(_num(b.get("minutes"), 5, 240, 20))})
        chk = s.get("check") if isinstance(s.get("check"), dict) else {}
        opts = [str(o)[:80] for o in (chk.get("options") or [])][:3]
        check = ({"q": str(chk.get("q", ""))[:160], "options": opts, "answer": int(_num(chk.get("answer"), 0, len(opts) - 1, 0))}
                 if len(opts) >= 2 and chk.get("q") else None)
        simpler = _say(s.get("simpler_say")) or say
        sections.append({
            "title": str(s.get("title") or title)[:40], "say": say, "diagram": _prims(s.get("diagram")),
            "simpler_say": simpler, "simpler_diagram": _prims(s.get("simpler_diagram")),
            "fresh_say": _say(s.get("fresh_say")) or simpler, "fresh_diagram": _prims(s.get("fresh_diagram")),
            "check": check,
        })
    return {"topic": str(raw.get("topic") or "")[:60],
            "mindmap": {"center": str(mm.get("center") or branches[0]["title"])[:18], "branches": branches},
            "sections": sections}


def _key(topic, hours, level):
    norm = re.sub(r"\s+", " ", topic.strip().lower())
    return hashlib.sha1(f"{norm}|{hours}|{level}".encode()).hexdigest()[:16]


def get_lesson(topic: str, hours: float, level: str) -> dict:
    """Returns {"lesson": ..., "source": "cache"|"llm"}; raises LLMError / InvalidLesson."""
    topic = topic.strip()[:80] or "Robot Kinematics"
    path = CACHE / f"{_key(topic, hours, level)}.json"
    if path.exists():
        try:
            return {"lesson": validate(json.loads(path.read_text(encoding="utf-8"))), "source": "cache"}
        except Exception:
            path.unlink(missing_ok=True)
    provider = get_provider()
    if not provider.available():
        raise LLMError("config", f"{provider.name} not configured")
    budget = int(float(hours) * 60 * 0.8)
    raw = provider.generate_json(PROMPT.format(level=level, topic=topic, hours=hours, budget=budget), SCHEMA)
    lesson = validate(raw)
    lesson["topic"] = lesson["topic"] or topic
    CACHE.mkdir(exist_ok=True)
    path.write_text(json.dumps(lesson, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"lesson": lesson, "source": "llm"}
