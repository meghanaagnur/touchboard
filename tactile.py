"""TouchBoard page generation: ONE LLM call per page (topic, photo or spoken route), validated + cached.

The AI only simplifies and describes. Braille encoding and robot motion are exact code in the browser.
"""
import base64
import hashlib
import json
import re
from pathlib import Path

from providers import LLMError, get_provider  # noqa: F401  (LLMError re-exported for the server)

CACHE = Path(__file__).parent / "page_cache"
SHAPES = ["line", "arrow", "circle", "rect", "curve", "path", "start", "end", "stairs"]
W, H = 100, 70  # A4 landscape in page units (1 unit ~ 2.97 mm)

_SHAPE = {
    "type": "OBJECT",
    "properties": {
        "t": {"type": "STRING", "enum": SHAPES},
        **{k: {"type": "NUMBER"} for k in ("x1", "y1", "x2", "y2", "x", "y", "r", "w", "h")},
        "pts": {"type": "ARRAY", "items": {"type": "ARRAY", "items": {"type": "NUMBER"}}},
        "say": {"type": "STRING"},
        "level": {"type": "INTEGER"},
    },
    "required": ["t"],
}
SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "title": {"type": "STRING"},
        "description": {"type": "ARRAY", "items": {"type": "STRING"}},
        "shapes": {"type": "ARRAY", "items": _SHAPE},
        "labels": {"type": "ARRAY", "items": {
            "type": "OBJECT",
            "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"},
                           "text": {"type": "STRING"}, "say": {"type": "STRING"}, "level": {"type": "INTEGER"}},
            "required": ["x", "y", "text"]}},
        "steps": {"type": "ARRAY", "items": {"type": "STRING"}},
        "components": {"type": "ARRAY", "items": {"type": "STRING"}},
        "relations": {"type": "ARRAY", "items": {"type": "STRING"}},
        "removed": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["title", "description", "shapes", "labels"],
}

RULES = f"""
The page is A4 landscape: x 0..{W} left to right, y 0..{H} top to bottom (1 unit = 3 mm).
Tactile graphics rules (BANA/RNIB style): FEWER, BOLDER shapes. Max 14 shapes. No decoration, no shading,
no overlapping lines, keep >= 4 units between separate parts. Keep all shapes inside x 6..94, y 12..64.
Labels are embossed in Braille: each character is 2.4 units wide and 3 units tall, so keep label text <= 8 characters
(abbreviate: "batt", "pf 3"), max 6 labels, and place each label in EMPTY space (not on a line), inside the page.
The title is embossed automatically at the top-left (y 2..6), so leave y < 10 empty.
Each shape and label may have "say": what a screen reader says when a finger touches it (short, helpful).
Each shape and label has "level": 1 = essential (beginner page shows only these), 2 = intermediate detail,
3 = extra detail. Level 1 alone must still be a correct, complete diagram; levels only add information.
Use all three levels: put secondary parts and labels at level 2 and fine detail (terminals, polarity, sub-parts,
direction arrows) at level 3, so each level visibly adds something.
Also return: "components" (the meaningful parts, e.g. "battery - power source"), "relations" (how parts connect
or where they sit relative to each other, e.g. "battery connects to the switch by the bottom wire"), and "removed"
(visual clutter you left out on purpose: shading, perspective, decoration, small text).
Shapes:
 {{"t":"line","x1","y1","x2","y2"}}  {{"t":"arrow","x1","y1","x2","y2"}}  {{"t":"circle","x","y","r"}}
 {{"t":"rect","x","y","w","h"}}  {{"t":"curve","pts":[[x,y],...]}}
 Travel-map only: {{"t":"path","pts":[[x,y],...]}} (walking route, dashed), {{"t":"start","x","y"}},
 {{"t":"end","x","y"}}, {{"t":"stairs","x","y","w","h"}}.
"""

LEARN_PROMPT = """You are TouchBoard, which turns school diagrams into tactile graphics for blind students.
{source}
Produce ONE simplified tactile page as JSON: title (<= 12 chars), description (3-5 spoken sentences that explain
the diagram the way a teacher would to a blind student, mentioning where things are: "on the left", "at the top"),
shapes, labels (with "say" giving the full word), steps: []."""

TRAVEL_PROMPT = """You are TouchBoard, which makes tactile route maps so blind travellers can learn a route before a journey.
The traveller described this route in their own words (these are the ONLY facts; never invent landmarks,
distances or turns that are not stated):
\"\"\"{route}\"\"\"
Draw it as a simple schematic map: start at the bottom centre ("start" shape near x 50, y 60), walking "up" the page
means straight ahead, left/right turns follow the route. Use "path" for walking segments, "stairs" where stairs are
mentioned, "rect" for stated landmarks (platform, counter, gate), "end" at the destination.
Give each path segment a "say" with the instruction ("Walk straight about 15 steps").
JSON: title (<= 12 chars), description (2-3 sentences overview), shapes, labels (short Braille names),
steps (numbered spoken directions, in order)."""


class InvalidPage(Exception):
    pass


def _n(v, lo, hi, d):
    try:
        return max(lo, min(hi, float(v)))
    except (TypeError, ValueError):
        return d


def _say(v, n=160):
    return str(v or "").strip()[:n]


def validate(raw) -> dict:
    if not isinstance(raw, dict):
        raise InvalidPage("not an object")
    shapes = []
    for s in raw.get("shapes") or []:
        if not isinstance(s, dict) or s.get("t") not in SHAPES:
            continue
        t, q = s["t"], {"t": s["t"], "say": _say(s.get("say"))}
        if t in ("line", "arrow"):
            q.update(x1=_n(s.get("x1"), 3, 97, 50), y1=_n(s.get("y1"), 9, 67, 35),
                     x2=_n(s.get("x2"), 3, 97, 50), y2=_n(s.get("y2"), 9, 67, 35))
        elif t in ("circle", "start", "end"):
            q.update(x=_n(s.get("x"), 4, 96, 50), y=_n(s.get("y"), 10, 66, 35), r=_n(s.get("r"), 1.5, 25, 3))
        elif t in ("rect", "stairs"):
            q.update(x=_n(s.get("x"), 3, 92, 10), y=_n(s.get("y"), 9, 64, 20),
                     w=_n(s.get("w"), 2, 90, 10), h=_n(s.get("h"), 2, 55, 8))
        elif t in ("curve", "path"):
            pts = [[_n(p[0], 3, 97, 50), _n(p[1], 9, 67, 35)] for p in (s.get("pts") or [])
                   if isinstance(p, (list, tuple)) and len(p) >= 2]
            if len(pts) < 2:
                continue
            q["pts"] = pts[:40]
        q["level"] = int(_n(s.get("level"), 1, 3, 1))
        shapes.append(q)
    labels = []
    for lb in raw.get("labels") or []:
        if not isinstance(lb, dict):
            continue
        text = re.sub(r"[^a-z0-9 ]", "", str(lb.get("text", "")).lower()).strip()[:10]
        if text:
            labels.append({"x": _n(lb.get("x"), 2, 90, 10), "y": _n(lb.get("y"), 10, 65, 20),
                           "text": text, "say": _say(lb.get("say")) or text, "level": int(_n(lb.get("level"), 1, 3, 1))})
    desc = [_say(d, 300) for d in (raw.get("description") or []) if _say(d)][:6]
    if len(shapes) < 2 or not desc:
        raise InvalidPage("page has too few shapes or no description")
    title = re.sub(r"[^a-z0-9 ]", "", str(raw.get("title", "")).lower()).strip()
    while len(title) > 14 and " " in title:  # drop whole words, never cut mid-word
        title = title.rsplit(" ", 1)[0]
    title = title[:14] or "page"
    return {"title": title, "description": desc, "shapes": shapes[:16], "labels": labels[:8],
            "steps": [_say(s, 200) for s in (raw.get("steps") or []) if _say(s)][:12],
            **{k: [_say(x, 140) for x in (raw.get(k) or []) if _say(x)][:10] for k in ("components", "relations", "removed")}}


def get_page(mode: str, text: str = "", image_b64: str = "", mime: str = "image/jpeg") -> dict:
    """Returns {"page": ..., "source": "cache"|"llm"}; raises LLMError / InvalidPage."""
    mode = "travel" if mode == "travel" else "learn"
    text = text.strip()[:1200]
    raw_img = base64.b64decode(image_b64) if image_b64 else b""
    key = hashlib.sha1(f"v2|{mode}|{text.lower()}|".encode() + hashlib.sha1(raw_img).digest()).hexdigest()[:16]
    path = CACHE / f"{key}.json"
    if path.exists():
        try:
            return {"page": validate(json.loads(path.read_text(encoding="utf-8"))), "source": "cache"}
        except Exception:
            path.unlink(missing_ok=True)
    provider = get_provider()
    if not provider.available():
        raise LLMError("config", f"{provider.name} not configured")
    images = None
    if mode == "travel":
        prompt = TRAVEL_PROMPT.format(route=text or "Walk straight to the exit.") + RULES
    elif raw_img:
        prompt = LEARN_PROMPT.format(source="The attached photo is a textbook diagram. Redraw its essential parts "
                                     "as a tactile graphic." + (f" Context from the student: {text}" if text else "")) + RULES
        images = [(mime, image_b64)]
    else:
        prompt = LEARN_PROMPT.format(source=f"Topic: {text or 'simple electric circuit'}. Draw the standard school "
                                     "diagram of it as a tactile graphic.") + RULES
    page = validate(provider.generate_json(prompt, SCHEMA, images))
    CACHE.mkdir(exist_ok=True)
    path.write_text(json.dumps(page, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"page": page, "source": "llm"}
