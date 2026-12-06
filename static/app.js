/* Board Brain - front end.
 * Board coordinates: x 0..100, y 0..60 (top-left origin). The robot base sits below the board.
 */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ state --
const S = {
  lesson: null, topic: "", hours: 3, available: 0, usedMin: 0,
  llm: false, twinLive: false,
  token: null, speechRate: 1.0, drawSpeed: 42,
  cut: new Set(), done: new Set(), current: -1,
  log: [], stats: { confused: 0, redraws: 0, stressed: 0, skipped: 0, correct: 0, wrong: 0 },
  examEnd: 0, cooldown: {},
};

// --------------------------------------------------------------- canvases --
const board = $("board"), ctx = board.getContext("2d");
const INK_RES = 20; // px per board unit on the offscreen ink layer
const ink = document.createElement("canvas"); ink.width = 100 * INK_RES; ink.height = 60 * INK_RES;
const ictx = ink.getContext("2d"); ictx.lineCap = "round"; ictx.lineJoin = "round";
let view = { s: 1, ox: 0, oy: 0 };
function resize() {
  const r = $("stage").getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  board.width = r.width * dpr; board.height = r.height * dpr;
  const s = Math.min(r.width / 106, r.height / 80) * dpr;
  view = { s, ox: (board.width - 100 * s) / 2, oy: (board.height - 78 * s) / 2 + 2 * s };
}
addEventListener("resize", resize);

// ---------------------------------------------------------- arm kinematics --
// On-screen arm (front view, in the board plane)
const BASE = { x: 50, y: 72 }, L1 = 46, L2 = 44;
const pen = { x: 50, y: 40, down: false, color: "#1d4ed8" };
function ik2(px, py, l1, l2, elbowUp = false) { // returns shoulder & elbow angles (radians, y up)
  const dx = px, dy = py; let d = Math.hypot(dx, dy);
  d = clamp(d, Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  const c2 = clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1);
  // elbow on the outer side of the reach (looks natural on screen and keeps the elbow above the base)
  const t2 = (elbowUp ? (px < 0 ? 1 : -1) : -1) * Math.acos(c2);
  const t1 = Math.atan2(dy, dx) - Math.atan2(l2 * Math.sin(t2), l1 + l2 * Math.cos(t2));
  return { t1, t2 };
}
// Real SO-101 joints for the twin: board is a vertical plane in front of the robot.
// If the twin moves mirrored / offset at the venue, tweak CAL (sign, offset in degrees).
const CAL = {
  shoulder_pan: { sign: 1, off: 0 },
  shoulder_lift: { sign: -1, off: 90 },
  elbow_flex: { sign: -1, off: 0 },
  wrist_flex: { sign: 1, off: 0 },
  gripper: { sign: 1, off: 0 },
};
const PHYS = { D: 0.26, W: 0.24, H: 0.14, wrist: 0.10, l1: 0.116, l2: 0.135 };
function so101Pose(bx, by) {
  const Y = ((bx - 50) / 100) * PHYS.W, Z = ((60 - by) / 60) * PHYS.H, X = PHYS.D;
  const pan = Math.atan2(Y, X);
  const r = Math.hypot(X, Y) - PHYS.wrist;
  const { t1, t2 } = ik2(r, Z, PHYS.l1, PHYS.l2);
  const deg = (v) => (v * 180) / Math.PI;
  const raw = {
    shoulder_pan: deg(pan), shoulder_lift: deg(t1), elbow_flex: deg(t2),
    wrist_flex: -deg(t1 + t2), gripper: pen.down ? 5 : 20,
  };
  const out = {};
  for (const k in raw) out[k] = +(CAL[k].sign * raw[k] + CAL[k].off).toFixed(1);
  return out;
}

// ---------------------------------------------------------------- render ---
const B = (x, y) => [view.ox + x * view.s, view.oy + y * view.s];
let lastPose = 0;
function frame(t) {
  const s = view.s;
  ctx.clearRect(0, 0, board.width, board.height);
  // whiteboard
  const [bx, by] = B(0, 0);
  ctx.fillStyle = "#fdfdfb"; ctx.strokeStyle = "#cbd5e1"; ctx.lineWidth = 0.8 * s;
  roundRect(bx, by, 100 * s, 60 * s, 1.2 * s); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#e2e8f0"; ctx.fillRect(bx + 20 * s, by + 60.4 * s, 60 * s, 1.2 * s); // marker tray
  ctx.drawImage(ink, bx, by, 100 * s, 60 * s);
  // robot
  const { t1, t2 } = ik2(pen.x - BASE.x, BASE.y - pen.y, L1, L2, true);
  const [x0, y0] = B(BASE.x, BASE.y);
  const ex = BASE.x + L1 * Math.cos(t1), ey = BASE.y - L1 * Math.sin(t1);
  const [x1, y1] = B(ex, ey), [x2, y2] = B(pen.x, pen.y);
  ctx.lineCap = "round";
  ctx.strokeStyle = "#0f172a33"; ctx.lineWidth = 4.2 * s; line(x0 + s, y0 + s, x1 + s, y1 + s); line(x1 + s, y1 + s, x2 + s, y2 + s);
  ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 3.4 * s; line(x0, y0, x1, y1);
  ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = 2.6 * s; line(x1, y1, x2, y2);
  disc(x0, y0, 4 * s, "#334155"); disc(x1, y1, 1.9 * s, "#334155"); disc(x1, y1, 0.8 * s, "#94a3b8");
  disc(x2, y2, 1.4 * s, "#334155");
  disc(x2, y2, (pen.down ? 0.9 : 0.6) * s, pen.color);
  ctx.fillStyle = "#334155"; ctx.fillRect(x0 - 9 * s, y0 + 2.5 * s, 18 * s, 3 * s);
  // twin sync
  if (t - lastPose > 120) {
    lastPose = t;
    const pose = so101Pose(pen.x, pen.y);
    $("joints").textContent = Object.entries(pose).map(([k, v]) => `${k.padEnd(14)} ${String(v).padStart(6)}°`).join("\n");
    $("joints").style.whiteSpace = "pre";
    if (S.twinLive) fetch("/api/pose", { method: "POST", body: JSON.stringify(pose) }).catch(() => {});
  }
  requestAnimationFrame(frame);
}
function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function line(a, b, c, d) { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke(); }
function disc(x, y, r, c) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); }

// ------------------------------------------------------------ interrupts ---
class Token {
  constructor() { this.reason = null; this.waiters = []; }
  interrupt(reason) { if (this.reason) return; this.reason = reason; speechSynthesis.cancel(); this.waiters.forEach((f) => f()); }
  wait() { return new Promise((r) => this.reason ? r() : this.waiters.push(r)); }
}
const newToken = () => (S.token = new Token());

// ---------------------------------------------------------------- drawing --
// Timer-based (not rAF) so drawing never stalls if the tab is backgrounded.
function step() { return new Promise((r) => setTimeout(r, 16)); }
async function moveTo(x, y, tok, fast = 140) { return path([[pen.x, pen.y], [x, y]], false, tok, fast); }
async function path(pts, draw, tok, speed) {
  pen.down = draw;
  let last = performance.now();
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const len = Math.hypot(bx - ax, by - ay); let d = 0;
    while (d < len) {
      if (tok?.reason) { pen.down = false; return false; }
      await step(); const now = performance.now();
      d = Math.min(len, d + ((now - last) / 1000) * speed); last = now;
      const nx = ax + ((bx - ax) * d) / len, ny = ay + ((by - ay) * d) / len;
      if (draw) {
        ictx.strokeStyle = pen.color; ictx.lineWidth = 0.55 * INK_RES;
        ictx.beginPath(); ictx.moveTo(pen.x * INK_RES, pen.y * INK_RES); ictx.lineTo(nx * INK_RES, ny * INK_RES); ictx.stroke();
      }
      pen.x = nx; pen.y = ny;
    }
  }
  pen.down = false; return true;
}
function primToStrokes(p) {
  const n = (v, a = 3, b = 97) => clamp(+v || 0, a, b);
  switch (p.t) {
    case "line": return [[[n(p.x1), n(p.y1, 3, 57)], [n(p.x2), n(p.y2, 3, 57)]]];
    case "arrow": {
      const x1 = n(p.x1), y1 = n(p.y1, 3, 57), x2 = n(p.x2), y2 = n(p.y2, 3, 57);
      const a = Math.atan2(y2 - y1, x2 - x1), h = 2.6;
      return [[[x1, y1], [x2, y2]], [[x2 - h * Math.cos(a - 0.45), y2 - h * Math.sin(a - 0.45)], [x2, y2], [x2 - h * Math.cos(a + 0.45), y2 - h * Math.sin(a + 0.45)]]];
    }
    case "circle": {
      const r = clamp(+p.r || 3, 0.8, 28), cx = n(p.x), cy = n(p.y, 3, 57), pts = [];
      for (let i = 0; i <= 36; i++) { const a = -Math.PI / 2 + (i / 36) * Math.PI * 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
      return [pts];
    }
    case "rect": { const x = n(p.x), y = n(p.y, 3, 57), w = +p.w || 5, h = +p.h || 5; return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]]; }
    case "curve": return Array.isArray(p.pts) && p.pts.length > 1 ? [p.pts.map(([x, y]) => [n(x), n(y, 3, 57)])] : [];
    default: return [];
  }
}
async function writeLabel(p, tok) {
  const size = p.size || 3.4, text = String(p.text || "").slice(0, 40);
  ictx.font = `600 ${size * INK_RES}px Caveat, "Comic Sans MS", cursive`;
  const w = ictx.measureText(text).width / INK_RES;
  let x = clamp(+p.x || 0, 2, 98), y = clamp(+p.y || 0, 4, 58);
  if (p.center) x -= w / 2;
  x = clamp(x, 1, 99 - w);
  if (!(await moveTo(x, y, tok))) return false;
  pen.down = true;
  ictx.fillStyle = pen.color; ictx.textBaseline = "middle";
  let cur = "";
  for (const ch of text) {
    if (tok?.reason) { pen.down = false; return false; }
    cur += ch;
    const cw = ictx.measureText(cur).width / INK_RES;
    ictx.fillText(ch, (x + cw) * INK_RES - ictx.measureText(ch).width, y * INK_RES);
    pen.x = x + cw; pen.y = y + Math.sin(cur.length * 1.7) * 0.6;
    await sleep(Math.max(18, 1600 / S.drawSpeed));
  }
  pen.down = false; return true;
}
async function drawPrims(prims, tok, color) {
  pen.color = color;
  for (const p of prims || []) {
    if (tok?.reason) return false;
    if (p.t === "label") { if (!(await writeLabel(p, tok))) return false; continue; }
    for (const st of primToStrokes(p)) {
      if (!(await moveTo(st[0][0], st[0][1], tok))) return false;
      if (!(await path(st, true, tok, S.drawSpeed))) return false;
    }
  }
  return true;
}
async function wipe() { // the arm sweeps the board clean
  const strips = 7;
  await moveTo(4, 4, null, 180);
  for (let i = 0; i < strips; i++) {
    const y0 = (i * 60) / strips, y1 = ((i + 1) * 60) / strips, ym = (y0 + y1) / 2;
    const fromL = i % 2 === 0;
    const sx = fromL ? 3 : 97, ex = fromL ? 97 : 3;
    pen.x = sx; pen.y = ym;
    const t0 = performance.now(), dur = 170;
    while (performance.now() - t0 < dur) {
      await step(); const k = (performance.now() - t0) / dur;
      pen.x = sx + (ex - sx) * k;
      const a = Math.min(sx, pen.x), b = Math.max(sx, pen.x);
      ictx.clearRect(a * INK_RES - 40, y0 * INK_RES - 2, (b - a) * INK_RES + 80, (y1 - y0) * INK_RES + 4);
    }
  }
  ictx.clearRect(0, 0, ink.width, ink.height);
}

// ----------------------------------------------------------------- speech --
let voice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices();
  voice = vs.find((v) => /en-IN/i.test(v.lang)) || vs.find((v) => /Google UK English Female|Samantha|Zira/i.test(v.name)) || vs.find((v) => /^en/i.test(v.lang)) || null;
}
speechSynthesis.onvoiceschanged = pickVoice; pickVoice();
function subtitle(t) { $("subtitle").textContent = t; $("subtitle").classList.toggle("show", !!t); }
function speak(text, tok) {
  return new Promise((resolve) => {
    if (tok?.reason) return resolve(false);
    subtitle(text);
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.rate = S.speechRate;
    let done = false; const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
    u.onend = () => fin(true); u.onerror = () => fin(true);
    tok?.wait().then(() => fin(false));
    // safety net if the browser never fires onend
    setTimeout(() => fin(true), 1500 + text.length * 85 / S.speechRate);
    speechSynthesis.speak(u);
  });
}
async function speakAll(lines, tok) {
  for (const l of lines || []) { if (!(await speak(l, tok))) return false; await sleep(250); }
  return true;
}
function banner(t, ms = 2600) { const b = $("banner"); b.textContent = t; b.classList.add("show"); clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove("show"), ms); }
function log(text, kind = "") {
  const d = document.createElement("div"); d.className = kind; d.textContent = text;
  $("log").prepend(d);
  S.log.push({ t: new Date().toLocaleTimeString(), section: S.lesson?.sections[S.current]?.title || "plan", event: text });
}

// -------------------------------------------------------------- emotions ---
const M = { engaged: 0, confused: 0, stressed: 0, bored: 0 };
const override = { mood: null, until: 0 };
let sustained = { mood: null, since: 0 };
async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } });
    $("video").srcObject = stream;
    $("moodTag").textContent = "loading face model…";
    const url = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/";
    await faceapi.nets.tinyFaceDetector.loadFromUri(url);
    await faceapi.nets.faceExpressionNet.loadFromUri(url);
    $("moodTag").textContent = "watching 👀";
    detectLoop();
  } catch (e) {
    console.warn(e); $("moodTag").textContent = "camera off · use buttons";
    setInterval(() => updateMood(null), 300);
  }
}
async function detectLoop() {
  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.4 });
  for (;;) {
    let ex = null;
    try { const r = await faceapi.detectSingleFace($("video"), opts).withFaceExpressions(); ex = r ? r.expressions : null; } catch {}
    updateMood(ex, true);
    await sleep(250);
  }
}
function updateMood(ex, cam = false) {
  const a = 0.25, raw = { engaged: 0, confused: 0, stressed: 0, bored: 0 };
  if (ex) {
    raw.confused = clamp(ex.sad * 1.1 + ex.fearful + ex.disgusted * 0.9 + ex.surprised * 0.5 + ex.angry * 0.4, 0, 1);
    raw.stressed = clamp(ex.angry * 1.1 + ex.fearful * 0.5, 0, 1);
    raw.engaged = clamp(ex.happy + ex.neutral * 0.65, 0, 1);
    raw.bored = 0;
  } else if (cam) raw.bored = 1; // face gone = looked away
  if (override.mood && performance.now() < override.until) { for (const k in raw) raw[k] = 0; raw[override.mood] = 1; }
  for (const k in M) M[k] = M[k] * (1 - (k === "bored" ? 0.06 : a)) + raw[k] * (k === "bored" ? 0.06 : a);
  for (const k in M) $("m_" + k).style.width = Math.round(M[k] * 100) + "%";
  const th = { confused: 0.42, stressed: 0.5, bored: 0.75 };
  let mood = "engaged";
  for (const k of ["confused", "stressed", "bored"]) if (M[k] > th[k]) { mood = k; break; }
  const icon = { engaged: "🙂 engaged", confused: "🤔 confused", stressed: "😣 stressed", bored: "🥱 looking away" };
  $("moodTag").textContent = icon[mood];
  const now = performance.now();
  if (mood !== sustained.mood) sustained = { mood, since: now };
  else if (mood !== "engaged" && now - sustained.since > 1400) { onMood(mood); sustained.since = now + 1e9; }
}
function forceMood(m) { override.mood = m; override.until = performance.now() + 2200; }
function onMood(m) {
  const now = performance.now();
  if (!S.token || S.token.reason || !S.token.interruptible) return;
  if ((S.cooldown[m] || 0) > now) return;
  S.cooldown[m] = now + (m === "confused" ? 6000 : 15000);
  S.token.interrupt(m);
}

// ------------------------------------------------------------------- plan --
function triage(lesson, hours) {
  S.available = Math.round(hours * 60 * 0.8);
  const order = lesson.mindmap.branches.map((b, i) => ({ ...b, i })).sort((a, b) => b.priority - a.priority || a.minutes - b.minutes);
  let total = lesson.mindmap.branches.reduce((s, b) => s + b.minutes, 0);
  const cuts = [];
  for (const b of order) { if (total <= S.available || lesson.mindmap.branches.length - cuts.length <= 2) break; cuts.push(b.i); total -= b.minutes; }
  return cuts;
}
function nodePos(i, n) { const a = -Math.PI / 2 + (i / n) * Math.PI * 2; return [50 + 36 * Math.cos(a), 30 + 19 * Math.sin(a)]; }
async function drawMindmap(lesson, tok) {
  const mm = lesson.mindmap, n = mm.branches.length;
  await drawPrims([{ t: "circle", x: 50, y: 30, r: 8 }], tok, "#0f172a");
  await writeLabel({ x: 50, y: 30, text: mm.center, center: true, size: 3.6 }, tok);
  for (let i = 0; i < n; i++) {
    const b = mm.branches[i], [x, y] = nodePos(i, n), r = [0, 6.5, 5.2, 4.2][b.priority] || 5;
    const a = Math.atan2(y - 30, (x - 50) * 0.55);
    const color = ["", "#dc2626", "#d97706", "#2563eb"][b.priority] || "#2563eb";
    await drawPrims([
      { t: "line", x1: 50 + 9 * Math.cos(a) * 1.0, y1: 30 + 8 * Math.sin(a), x2: x - r * Math.cos(a), y2: y - r * Math.sin(a) },
      { t: "circle", x, y, r },
    ], tok, color);
    await writeLabel({ x, y: y < 30 ? y - r - 2.4 : y + r + 2.6, text: b.title, center: true, size: 3 }, tok);
    await writeLabel({ x, y, text: `${b.minutes}m`, center: true, size: 2.8 }, tok);
  }
}
async function strikeNode(i, tok) {
  const n = S.lesson.mindmap.branches.length, [x, y] = nodePos(i, n);
  await drawPrims([{ t: "line", x1: x - 7, y1: y - 5, x2: x + 7, y2: y + 7 }, { t: "line", x1: x + 7, y1: y - 5, x2: x - 7, y2: y + 7 }], tok, "#dc2626");
}
function renderCrumbs() {
  $("crumbs").innerHTML = "";
  S.lesson.sections.forEach((s, i) => {
    const c = document.createElement("span");
    c.className = "crumb" + (S.cut.has(i) ? " cut" : S.done.has(i) ? " done" : i === S.current ? " now" : "");
    c.textContent = s.title; $("crumbs").appendChild(c);
  });
  const planned = S.lesson.mindmap.branches.reduce((s, b, i) => s + (S.cut.has(i) ? 0 : b.minutes), 0);
  $("planInfo").textContent = `plan ${planned}m / ${S.available}m study time`;
  $("timeBar").style.width = Math.min(100, (planned / Math.max(1, S.available)) * 100) + "%";
}
function tickClock() {
  const ms = Math.max(0, S.examEnd - Date.now()), h = Math.floor(ms / 3.6e6), m = Math.floor((ms % 3.6e6) / 6e4);
  $("examLeft").textContent = `Exam in ${h}h ${String(m).padStart(2, "0")}m`;
}

// ------------------------------------------------------------------- quiz --
function quiz(check, tok) {
  return new Promise((resolve) => {
    if (!check || !check.options) return resolve(true);
    $("quizQ").textContent = "Quick check: " + check.q;
    $("quizOpts").innerHTML = "";
    check.options.forEach((o, i) => {
      const b = document.createElement("button"); b.textContent = `${"ABC"[i]}. ${o}`;
      b.onclick = () => { $("quiz").classList.remove("show"); resolve(i === +check.answer); };
      $("quizOpts").appendChild(b);
    });
    $("quiz").classList.add("show");
    speak("Quick check. " + check.q, null);
  });
}

// ---------------------------------------------------------------- teaching --
async function teachSection(i) {
  const sec = S.lesson.sections[i];
  S.current = i; renderCrumbs(); $("secTitle").textContent = sec.title;
  const variants = [
    { say: sec.say, diagram: sec.diagram, color: "#1d4ed8", name: "standard" },
    { say: sec.simpler_say, diagram: sec.simpler_diagram, color: "#ea580c", name: "analogy" },
    { say: sec.fresh_say, diagram: sec.fresh_diagram, color: "#15803d", name: "worked example" },
  ];
  let v = 0, confusions = 0, quizFails = 0;
  for (;;) {
    const variant = variants[Math.min(v, variants.length - 1)];
    const tok = newToken();
    await wipe();
    await writeLabel({ x: 4, y: 4, text: sec.title + (variant.name !== "standard" ? "  (another way)" : ""), size: 3 }, null);
    tok.interruptible = true;
    const [a, b] = await Promise.all([speakAll(variant.say, tok), drawPrims(variant.diagram, tok, variant.color)]);
    if (a && b) { await Promise.race([sleep(1800), tok.wait()]); }
    tok.interruptible = false;
    subtitle("");
    if (tok.reason === "confused") {
      confusions++; S.stats.confused++; S.stats.redraws++;
      const nextV = variants[Math.min(v + 1, variants.length - 1)];
      log(`Confusion detected on "${sec.title}" → redrawing as ${nextV.name === "analogy" ? "an everyday analogy" : "a worked example"}`, "adapt");
      banner("🤔 You look confused — let me draw it differently");
      S.speechRate = Math.max(0.85, S.speechRate - 0.07); S.drawSpeed = Math.max(28, S.drawSpeed - 5);
      await speak(v === 0 ? "Hmm, you look a bit lost. Let me draw this a different way." : "Still not clicking? No problem. Let's do it with numbers.", null);
      if (v >= variants.length - 1 && confusions >= 3) { log(`"${sec.title}" flagged for revision later — moving on to protect your time`, "adapt"); break; }
      v = Math.min(v + 1, variants.length - 1); continue;
    }
    if (tok.reason === "stressed") {
      S.stats.stressed++;
      const rest = S.lesson.mindmap.branches.map((b, j) => ({ ...b, j })).filter((b) => !S.cut.has(b.j) && !S.done.has(b.j) && b.j !== i).sort((a, b) => b.priority - a.priority)[0];
      S.speechRate = 0.88; S.drawSpeed = 32;
      banner("😣 Stress detected — slowing down and lightening the plan");
      let msg = "Hey. Take a breath. You are doing fine, and we are on the topics that matter most.";
      if (rest && rest.priority >= 2) { S.cut.add(rest.j); renderCrumbs(); msg += ` I am dropping ${rest.title} from the plan to give you breathing room.`; log(`Stress detected → slowed down, cut "${rest.title}" (+${rest.minutes}m buffer)`, "adapt"); }
      else log("Stress detected → slowed pace, reassured", "adapt");
      await speak(msg, null); continue;
    }
    if (tok.reason === "bored") { S.stats.skipped++; log(`Looked away / bored on "${sec.title}" → jumping to a quick check`, "adapt"); banner("🥱 Let's make it interactive"); await speak("Let's make this interactive. Quick check!", null); }
    const ok = await quiz(sec.check);
    if (ok) { S.stats.correct++; log(`✅ Got "${sec.title}" check right`, "good"); await speak("Correct! Moving on.", null); S.drawSpeed = Math.min(55, S.drawSpeed + 4); S.speechRate = Math.min(1.1, S.speechRate + 0.04); break; }
    S.stats.wrong++; quizFails++;
    log(`❌ Missed "${sec.title}" check → re-teaching another way`, "adapt");
    if (quizFails >= 2) { await speak("Let's flag this one and revise it later.", null); break; }
    await speak("Not quite. Let me show you another way.", null);
    v = Math.min(v + 1, variants.length - 1);
  }
  S.done.add(i); S.usedMin += S.lesson.mindmap.branches[i]?.minutes || 0; renderCrumbs();
}

async function run() {
  // plan
  const tok0 = newToken();
  $("secTitle").textContent = "Your study plan";
  await speak(`You have ${S.hours >= 24 ? "a day" : S.hours + (S.hours == 1 ? " hour" : " hours")} until the exam. Let me plan this on the board.`, null);
  const mmTok = newToken();
  await Promise.all([drawMindmap(S.lesson, mmTok), speak("Red topics are must-know. Orange are likely. Blue are nice to have.", null)]);
  const cuts = triage(S.lesson, S.hours);
  if (cuts.length) {
    const names = cuts.map((i) => S.lesson.mindmap.branches[i].title);
    await speak(`You do not have time for everything. I am cutting ${names.join(" and ")}. They rarely carry big marks.`, null);
    for (const i of cuts) { S.cut.add(i); await strikeNode(i, null); }
    log(`Time triage: cut ${names.join(", ")} to fit ${S.available}m`, "adapt");
  } else log(`Plan fits your ${S.available}m of study time`, "good");
  renderCrumbs();
  await sleep(1500);
  // teach in priority order
  const order = S.lesson.sections.map((_, i) => i).sort((a, b) => (S.lesson.mindmap.branches[a]?.priority || 3) - (S.lesson.mindmap.branches[b]?.priority || 3));
  for (const i of order) if (!S.cut.has(i)) await teachSection(i);
  await finish();
}

async function finish() {
  S.current = -1; renderCrumbs(); await wipe();
  await writeLabel({ x: 50, y: 28, text: "You're ready. Go ace it! ✌", center: true, size: 5 }, null);
  speak("That's the plan covered. Here is your report.", null);
  const sec = S.lesson.sections;
  // Report is built locally from the session log: no extra LLM call.
  const struggled = [...new Set(S.log.filter((l) => /Confusion|Missed|flagged/.test(l.event)).map((l) => l.section))];
  const rep = {
    strong: sec.filter((s, i) => S.done.has(i) && !struggled.includes(s.title)).map((s) => s.title).slice(0, 3),
    struggled,
    next: [...struggled.map((s) => `Redo 2 problems on ${s} (15m)`), ...[...S.cut].map((i) => `Skim ${sec[i].title} summary (5m)`)].slice(0, 3),
  };
  const li = (a) => (a || []).map((x) => `<li>${esc(x)}</li>`).join("") || "<li>—</li>";
  $("reportBody").innerHTML = `
    <h1>Session report</h1><p>${esc(S.topic)} · exam in ${S.hours}h</p>
    <div class="stats">
      <div class="stat"><b>${S.stats.confused}</b>confusions caught</div>
      <div class="stat"><b>${S.stats.redraws}</b>redraws</div>
      <div class="stat"><b>${S.cut.size}</b>topics cut for time</div>
      <div class="stat"><b>${S.stats.correct}/${S.stats.correct + S.stats.wrong}</b>checks right</div>
    </div>
    <h4>💪 Strong</h4><ul>${li(rep.strong)}</ul>
    <h4>⚠️ Struggled</h4><ul>${li(rep.struggled)}</ul>
    <h4>⏭ Do next</h4><ul>${li(rep.next)}</ul>
    <button class="primary" onclick="location.reload()">New session</button>`;
  $("reportOverlay").classList.remove("hide");
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ------------------------------------------------------------------- api ----
async function api(path, body) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 45000);
  try {
    const r = await fetch(path, { method: "POST", body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json();
    if (!r.ok || j.error) { const e = new Error(j.error || r.status); e.kind = j.kind; throw e; }
    return j;
  } finally { clearTimeout(t); }
}
function validLesson(l) {
  if (!l?.mindmap?.branches?.length || !l.sections?.length) return null;
  const n = Math.min(6, l.mindmap.branches.length, l.sections.length);
  l.mindmap.branches = l.mindmap.branches.slice(0, n).map((b) => ({ title: String(b.title).slice(0, 22), priority: clamp(+b.priority || 2, 1, 3), minutes: clamp(+b.minutes || 20, 5, 240) }));
  l.sections = l.sections.slice(0, n).map((s, i) => {
    const simpler_say = s.simpler_say?.length ? s.simpler_say : s.say || [];
    return { ...s, title: s.title || l.mindmap.branches[i].title, say: s.say || [], diagram: s.diagram || [],
      simpler_say, simpler_diagram: s.simpler_diagram || [],
      fresh_say: s.fresh_say?.length ? s.fresh_say : simpler_say, fresh_diagram: s.fresh_diagram?.length ? s.fresh_diagram : s.simpler_diagram || [] };
  });
  l.mindmap.center = String(l.mindmap.center || l.topic).slice(0, 18);
  return l;
}
async function refreshStatus() {
  try {
    const s = await (await fetch("/api/status")).json();
    S.llm = s.llm; S.twinLive = s.twin === "live";
    $("llmPill").textContent = s.llm ? `AI: ${s.provider} (${s.model})` : "AI: offline lesson";
    $("llmPill").className = "pill " + (s.llm ? "on" : "");
    $("twinPill").textContent = { live: "Twin: SO-101 live", connecting: "Twin: connecting…", error: "Twin: error", off: "Twin: off" }[s.twin] || s.twin;
    $("twinPill").className = "pill " + (s.twin === "live" ? "on" : s.twin === "error" ? "err" : "");
    $("twinPill").title = s.twin_detail;
  } catch {}
}

// ------------------------------------------------------------------ start ---
["Robot Kinematics", "Thermodynamics: Laws", "Laplace Transforms", "Op-Amps", "Beam Bending"].forEach((t) => {
  const b = document.createElement("button"); b.textContent = t; b.onclick = () => ($("topic").value = t); $("topicChips").appendChild(b);
});
$("startBtn").onclick = async () => {
  S.topic = $("topic").value.trim() || "Robot Kinematics"; S.hours = +$("hours").value;
  S.available = Math.round(S.hours * 60 * 0.8);
  S.examEnd = Date.now() + S.hours * 3.6e6; setInterval(tickClock, 1000); tickClock();
  $("startBtn").disabled = true;
  speechSynthesis.speak(new SpeechSynthesisUtterance("")); // unlock audio on click
  startCamera();
  let lesson = null;
  if (S.llm) {
    $("startNote").textContent = "Board Brain is planning your session…";
    try {
      const r = await api("/api/lesson", { topic: S.topic, hours: S.hours, level: $("level").value });
      lesson = validLesson(r.lesson);
      if (lesson) log(r.source === "cache" ? "Lesson loaded from cache (0 API calls)" : "Lesson generated in 1 API call", "good");
    } catch (e) {
      console.warn(e);
      const why = { quota: "Gemini quota reached", network: "no network", invalid: "AI returned a bad lesson" }[e.kind] || "AI unavailable";
      $("startNote").textContent = `${why} — switching to offline lesson`; await sleep(1200);
    }
  }
  if (!lesson) { lesson = validLesson(JSON.parse(JSON.stringify(window.FALLBACK_LESSON))); if (!/kinemat/i.test(S.topic)) log(`Offline mode: only the scripted Kinematics lesson is available`, "adapt"); S.topic = lesson.topic; }
  S.lesson = lesson;
  $("startOverlay").classList.add("hide");
  renderCrumbs();
  run();
};
document.querySelectorAll("[data-mood]").forEach((b) => (b.onclick = () => forceMood(b.dataset.mood)));
$("lostBtn").onclick = () => { S.cooldown.confused = 0; if (S.token?.interruptible) S.token.interrupt("confused"); };
addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  const k = { c: "confused", b: "bored", s: "stressed", g: "engaged" }[e.key.toLowerCase()];
  if (k) forceMood(k);
  if (e.key.toLowerCase() === "l") $("lostBtn").click();
});
resize(); requestAnimationFrame(frame); refreshStatus(); setInterval(refreshStatus, 3000);
