# TouchBoard: a robot arm that makes any page touchable

TouchBoard turns textbook diagrams and route directions into raised-dot tactile pages with Grade-1 Braille labels, for blind and low-vision people. An SO-101 robot arm digital twin in [Cyberwave](https://cyberwave.com) plans and embosses every dot.

Built at the **Build with Cyberwave: Physical AI Workshop**, Pune.

## What it does
- **Learn mode:** type a topic or upload a photo of a diagram. Gemini simplifies it for touch: it keeps the key parts, removes clutter and writes short Braille labels.
- **Travel mode:** describe a route ("from the main gate walk 20 steps, go down the stairs...") and get a tactile route map.
- **Tactile design checks:** 6 mm line spacing, Braille clearance, merged overlapping dots, density limits, and a symbol key that keeps the page uncluttered.
- **Three detail levels:** Beginner, Intermediate and Detailed, from one AI call.
- **Robot pre-flight:** every dot is checked for reach and SO-101 joint limits before the arm moves. The page auto-fits the arm's workspace.
- **Cyberwave digital twin:** the SO-101 follows the stylus path live, and the finished sheet appears on the paper in the scene.
- **Explore mode:** move landmark by landmark with the keyboard or voice. The arm points to each one, and TouchBoard explains what it is.
- **Hands-free voice mode:** press Space and say "make a map...", "explore", "next", "explain", "read the key", "new page".

## How it works
```
photo / topic / route
   -> Gemini (one structured JSON call per page, schema-validated, cached, offline fallback)
   -> tactile engine (simplify, design checks, Braille, symbol key, levels)
   -> dot planner + SO-101 inverse kinematics + pre-flight
   -> Cyberwave twin (joint commands + paper texture)
```
IK and robot control never call the LLM. The AI provider is modular (`providers.py`).

## Run (Windows PowerShell)
```powershell
python -m pip install --user cyberwave
copy .env.example .env   # then fill in your keys
python touchboard.py
```
Open **http://localhost:8001** in Chrome. Without keys it still runs with offline sample pages (circuit, lever, station route).

For the arm to follow in the Cyberwave viewer, open the environment in **Edit** mode.

## Files
- `touchboard.py`: web server and API (`/api/page`, `/api/pose`, `/api/paper`, `/api/telemetry`)
- `tactile.py`: Gemini page schema, prompt rules, validation and cache
- `providers.py`: LLM providers (Gemini with model fallbacks)
- `twin_bridge.py`: Cyberwave SO-101 bridge (latest-pose sender, paper texture updates)
- `tb_static/app.js`: dot planner, relief rendering, IK, feel mode
- `tb_static/features.js`: design checks, levels, symbol key, pre-flight, Explore mode
- `tb_static/voice.js`: hands-free voice mode
- `tb_static/braille.js`: exact Grade-1 (uncontracted) English Braille, no AI
- `tb_static/pages.js`: offline sample pages

## Status
Runs in simulation on a Cyberwave SO-101 digital twin. Design checks follow common tactile-graphics guidance and are not a certification. The Braille and tactile output have not been validated with readers or on a physical embosser.

---

## Earlier prototype: Board Brain
`server.py`, `lesson.py` and `static/` are an earlier whiteboard-tutor prototype (port 8000), kept for reference.
