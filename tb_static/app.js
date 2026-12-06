/* TouchBoard front end. Page units: 100 x 70 (A4 landscape, 1 unit ~ 3 mm). */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PW = 100, PH = 70;

const S = {
  mode: "learn", image: null, page: null, dots: [], groups: [], done: 0, view: "sighted", speed: 4,
  feel: false, llm: false, twinLive: false, running: false, imgURL: null,
  pen: { x: 50, y: 66, z: 1 }, mouse: null, lastTick: -1, lastSay: null,
};

// =============================================================== dot planner ==
const SP = 1.25; // raised-line dot spacing (3.7 mm)
function sample(pts, spacing = SP, dashed = false) {
  const out = []; let carry = 0, k = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], len = Math.hypot(bx - ax, by - ay);
    for (let d = carry; d <= len; d += spacing) {
      const keep = !dashed || k % 5 < 3; k++;
      if (keep) out.push([ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len]);
    }
    carry = (carry - len) % spacing; if (carry < 0) carry += spacing;
  }
  const end = pts[pts.length - 1], last = out[out.length - 1]; // close corners: always finish on the endpoint
  if (!dashed && last && Math.hypot(end[0] - last[0], end[1] - last[1]) > 0.45 * spacing) out.push([end[0], end[1]]);
  return out;
}
const circlePts = (x, y, r) => { const n = Math.max(10, Math.round((2 * Math.PI * r) / SP)); return Array.from({ length: n }, (_, i) => [x + r * Math.cos((i / n) * 2 * Math.PI - Math.PI / 2), y + r * Math.sin((i / n) * 2 * Math.PI - Math.PI / 2)]); };
function shapeDots(s) {
  switch (s.t) {
    case "line": return { kind: "line", pts: sample([[s.x1, s.y1], [s.x2, s.y2]]) };
    case "arrow": {
      const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1), h = 3.2;
      const head = [[s.x2 - h * Math.cos(a - 0.5), s.y2 - h * Math.sin(a - 0.5)], [s.x2, s.y2], [s.x2 - h * Math.cos(a + 0.5), s.y2 - h * Math.sin(a + 0.5)]];
      return { kind: "line", pts: [...sample([[s.x1, s.y1], [s.x2, s.y2]]), ...sample(head).slice(0)] };
    }
    case "circle": return { kind: "line", pts: circlePts(s.x, s.y, s.r) };
    case "rect": return { kind: "line", pts: sample([[s.x, s.y], [s.x + s.w, s.y], [s.x + s.w, s.y + s.h], [s.x, s.y + s.h], [s.x, s.y]]) };
    case "curve": return { kind: "line", pts: sample(s.pts) };
    case "path": return { kind: "path", pts: sample(s.pts, 1.1, true) };
    case "start": return { kind: "symbol", pts: [[s.x, s.y], ...circlePts(s.x, s.y, 1.2), ...circlePts(s.x, s.y, 2.4)] };
    case "end": { const pts = []; for (let r = 0; r <= 3; r++) for (let c = -r; c <= r; c++) pts.push([s.x + c * 0.95, s.y - 2.6 + r * 1.1]); return { kind: "symbol", pts }; }
    case "stairs": {
      const pts = sample([[s.x, s.y], [s.x + s.w, s.y], [s.x + s.w, s.y + s.h], [s.x, s.y + s.h], [s.x, s.y]]);
      for (let yy = s.y + 1.8; yy < s.y + s.h - 0.8; yy += 1.8) pts.push(...sample([[s.x + 1, yy], [s.x + s.w - 1, yy]]));
      return { kind: "symbol", pts };
    }
  }
  return { kind: "line", pts: [] };
}
function plan(page) {
  const groups = [];
  const title = page.title;
  groups.push({ kind: "braille", say: `Title: ${title}`, pts: BRAILLE.dots(title, 4, 3), label: { x: 4, y: 3, text: title, say: `Title: ${title}` } });
  page.shapes.forEach((s) => { const g = shapeDots(s); if (g.pts.length) groups.push({ ...g, say: s.say || "", shape: s }); });
  page.labels.forEach((l) => {
    const w = BRAILLE.width(l.text), x = clamp(l.x, 2, PW - 2 - w), y = clamp(l.y, 9, PH - 4);
    groups.push({ kind: "braille", say: l.say || l.text, pts: BRAILLE.dots(l.text, x, y), label: { ...l, x, y, w } });
  });
  const report = tactileCheck(groups);
  // greedy nearest-neighbour over groups (keep each group's internal order, reverse if cheaper)
  const order = []; let cur = [50, 66]; const left = groups.slice();
  let travel = 0;
  while (left.length) {
    let best = 0, bd = 1e9, rev = false;
    left.forEach((g, i) => {
      const a = g.pts[0], b = g.pts[g.pts.length - 1];
      const da = Math.hypot(a[0] - cur[0], a[1] - cur[1]), db = g.kind === "braille" ? 1e9 : Math.hypot(b[0] - cur[0], b[1] - cur[1]);
      if (da < bd) { bd = da; best = i; rev = false; } if (db < bd) { bd = db; best = i; rev = true; }
    });
    const g = left.splice(best, 1)[0]; if (rev) g.pts.reverse();
    travel += bd; order.push(g); cur = g.pts[g.pts.length - 1];
  }
  const dots = [];
  order.forEach((g, gi) => g.pts.forEach(([x, y], k) => {
    if (k) travel += Math.hypot(x - g.pts[k - 1][0], y - g.pts[k - 1][1]);
    dots.push({ x, y, kind: g.kind, g: gi, t: 0 });
  }));
  return { groups: order, dots, travel, report };
}

// ============================================================= rendering =====
const cv = $("cv"), ctx = cv.getContext("2d");
let L = { s: 1, pages: [] }; // layout
function layout() {
  const r = $("stage").getBoundingClientRect(), dpr = devicePixelRatio || 1;
  cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
  const split = S.view === "split";
  const uw = split ? 2 * PW + 8 : PW, uh = PH + 15;
  const s = Math.min((cv.width - 40 * dpr) / uw, (cv.height - 30 * dpr) / uh);
  const ox = (cv.width - uw * s) / 2, oy = (cv.height - uh * s) / 2 + 4 * dpr;
  L = { s, dpr, pages: split ? [{ ox, oy, mode: "sighted", orig: true }, { ox: ox + (PW + 8) * s, oy, mode: "touch", arm: true, cap: "TACTILE-OPTIMISED" }] : [{ ox, oy, mode: S.view, arm: true }] };
  sprites = {};
}
addEventListener("resize", layout);
let sprites = {};
function sprite(kind, touch) {
  const key = kind + touch;
  if (sprites[key]) return sprites[key];
  const r = (kind === "braille" ? 0.36 : 0.42) * L.s, pad = Math.ceil(r * 1.8), c = document.createElement("canvas");
  c.width = c.height = pad * 2; const g = c.getContext("2d");
  g.fillStyle = `rgba(60,45,20,${touch ? 0.38 : 0.28})`; g.beginPath(); g.ellipse(pad + r * 0.28, pad + r * 0.34, r * 1.05, r * 1.0, 0, 0, 7); g.fill();
  const grd = g.createRadialGradient(pad - r * 0.35, pad - r * 0.4, r * 0.1, pad, pad, r);
  grd.addColorStop(0, "#ffffff"); grd.addColorStop(0.55, touch ? "#ece6da" : "#f1ece2"); grd.addColorStop(1, touch ? "#c9bfae" : "#d6cdbd");
  g.fillStyle = grd; g.beginPath(); g.arc(pad, pad, r, 0, 7); g.fill();
  return (sprites[key] = { c, pad });
}
const P = (pg, x, y) => [pg.ox + x * L.s, pg.oy + y * L.s];

function drawPage(pg, now) {
  const s = L.s, touch = pg.mode === "touch";
  const [x0, y0] = P(pg, 0, 0);
  ctx.save();
  ctx.shadowColor = "#17171a26"; ctx.shadowBlur = 24 * L.dpr; ctx.shadowOffsetY = 8 * L.dpr;
  ctx.fillStyle = touch ? "#f1ece3" : "#fbf9f4"; ctx.fillRect(x0, y0, PW * s, PH * s);
  ctx.restore();
  if (pg.orig || pg.cap) { ctx.fillStyle = "#6b6a70"; ctx.font = `500 ${Math.max(10 * L.dpr, 1.7 * s)}px "IBM Plex Mono", monospace`; ctx.textBaseline = "bottom"; ctx.fillText(pg.cap || (S.imgEl ? "ORIGINAL PHOTO" : "SIGHTED VIEW"), x0, y0 - 0.6 * s); }
  if (!S.page) return;
  if (pg.orig && S.imgEl) {
    const iw = S.imgEl.width, ih = S.imgEl.height, k = Math.min((PW * s) / iw, (PH * s) / ih);
    ctx.drawImage(S.imgEl, x0 + (PW * s - iw * k) / 2, y0 + (PH * s - ih * k) / 2, iw * k, ih * k); return;
  }
  if (!touch) { // ink layer for sighted readers
    ctx.strokeStyle = "#2d5be3"; ctx.globalAlpha = 0.22; ctx.lineWidth = 0.35 * s; ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const sh of S.page.shapes) inkShape(pg, sh);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#5b6478"; ctx.font = `${2.4 * s}px "Inter", sans-serif`; ctx.textBaseline = "top";
    for (const g of S.groups) if (g.label) ctx.fillText(g.label.text, ...P(pg, g.label.x, g.label.y + 3));
  }
  const dsp = { line: sprite("line", touch), braille: sprite("braille", touch) };
  for (let i = 0; i < S.done; i++) {
    const d = S.dots[i], sp = d.kind === "braille" ? dsp.braille : dsp.line, [px, py] = P(pg, d.x, d.y);
    const age = now - d.t;
    if (age < 260) {
      const k = age / 260, sc = 1 + 0.6 * (1 - k);
      ctx.drawImage(sp.c, px - sp.pad * sc, py - sp.pad * sc, sp.pad * 2 * sc, sp.pad * 2 * sc);
      ctx.strokeStyle = `rgba(45,91,227,${0.7 * (1 - k)})`; ctx.lineWidth = 0.2 * s;
      ctx.beginPath(); ctx.arc(px, py, (0.5 + 1.6 * k) * s, 0, 7); ctx.stroke();
    } else ctx.drawImage(sp.c, px - sp.pad, py - sp.pad);
  }
}
function inkShape(pg, sh) {
  const path = (pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ...P(pg, x, y))); ctx.stroke(); };
  switch (sh.t) {
    case "line": case "arrow": path([[sh.x1, sh.y1], [sh.x2, sh.y2]]); break;
    case "circle": case "start": ctx.beginPath(); ctx.arc(...P(pg, sh.x, sh.y), (sh.t === "start" ? 2.4 : sh.r) * L.s, 0, 7); ctx.stroke(); break;
    case "rect": case "stairs": path([[sh.x, sh.y], [sh.x + sh.w, sh.y], [sh.x + sh.w, sh.y + sh.h], [sh.x, sh.y + sh.h], [sh.x, sh.y]]); break;
    case "curve": case "path": path(sh.pts); break;
    case "end": path([[sh.x - 3, sh.y + 0.7], [sh.x, sh.y - 2.8], [sh.x + 3, sh.y + 0.7], [sh.x - 3, sh.y + 0.7]]); break;
  }
}

// ---- robot arm (front view; base below the sheet) ----
const BASE = { x: 50, y: PH + 12 }, A1 = 52, A2 = 48;
function ik2(px, py, l1, l2, flip) {
  let d = clamp(Math.hypot(px, py), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  const c2 = clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1);
  const t2 = flip * Math.acos(c2);
  return { t1: Math.atan2(py, px) - Math.atan2(l2 * Math.sin(t2), l1 + l2 * Math.cos(t2)), t2 };
}
function drawArm(pg) {
  const s = L.s, pen = S.pen;
  const dx = pen.x - BASE.x, dy = BASE.y - pen.y;
  const { t1 } = ik2(dx, dy, A1, A2, dx < 0 ? 1 : -1);
  const ex = BASE.x + A1 * Math.cos(t1), ey = BASE.y - A1 * Math.sin(t1);
  const [bx, by] = P(pg, BASE.x, BASE.y), [jx, jy] = P(pg, ex, ey), [tx, ty] = P(pg, pen.x, pen.y);
  const seg = (ax, ay, cx, cy, w, c1, c2) => {
    const g = ctx.createLinearGradient(ax, ay, cx, cy); g.addColorStop(0, c1); g.addColorStop(1, c2);
    ctx.strokeStyle = "#17171a26"; ctx.lineWidth = w + 1.2 * s; ctx.beginPath(); ctx.moveTo(ax + s, ay + 1.4 * s); ctx.lineTo(cx + s, cy + 1.4 * s); ctx.stroke();
    ctx.strokeStyle = g; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(cx, cy); ctx.stroke();
  };
  ctx.lineCap = "round";
  ctx.globalAlpha = 0.92;
  seg(bx, by, jx, jy, 2.4 * s, "#f08a6c", "#f7b98a");
  seg(jx, jy, tx, ty, 1.7 * s, "#f7b98a", "#fbd3ad");
  ctx.globalAlpha = 1;
  const disc = (x, y, r, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); };
  ctx.fillStyle = "#17171a"; ctx.beginPath(); ctx.roundRect(bx - 9 * s, by - 1 * s, 18 * s, 5 * s, 1.5 * s); ctx.fill();
  disc(bx, by, 3.2 * s, "#17171a"); disc(bx, by, 1.2 * s, "#f08a6c");
  disc(jx, jy, 1.6 * s, "#17171a"); disc(jx, jy, 0.6 * s, "#f7b98a");
  const press = 1 - pen.z; // stylus tip
  disc(tx, ty, (1.1 - 0.3 * press) * s, "#17171a");
  disc(tx, ty, (0.4 + 0.2 * press) * s, press > 0.5 ? "#2d5be3" : "#94a3b8");
}
function drawFinger(pg) {
  if (!S.feel || !S.mouse || S.mouse.pg !== pg) return;
  const [x, y] = P(pg, S.mouse.x, S.mouse.y), r = 2.2 * L.s;
  ctx.fillStyle = "#0f9b7a22"; ctx.strokeStyle = "#0f9b7a"; ctx.lineWidth = 0.25 * L.s;
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); ctx.stroke();
}
function frame(now) {
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (L.s > 0 && !$("studio").hidden) for (const pg of L.pages) { drawPage(pg, now); drawExplore(pg, now); if (pg.arm && !S.feel) drawArm(pg); drawFinger(pg); }
  requestAnimationFrame(frame);
}

// ============================================================= embossing =====
const TAP = 0.09, TRAVEL = 70; // seconds per tap, units/s travel (at 1x)
function cost(i) { const a = i ? S.dots[i - 1] : { x: 50, y: 66 }, b = S.dots[i]; return Math.hypot(b.x - a.x, b.y - a.y) / TRAVEL + TAP; }
let runId = 0;
async function emboss() {
  const id = ++runId; S.running = true; S.done = 0; S.dots.forEach((d) => (d.t = 0)); paperSent = -1;
  let lastGroup = -1;
  const total = S.dots.length;
  if (S.speed === 0) { const now = performance.now(); S.dots.forEach((d) => (d.t = now - 1000)); S.done = total; progress(); S.running = false; caption(""); return; }
  let i = 0, phase = 0, last = performance.now();
  while (i < total && id === runId) {
    await sleep(16);
    const now = performance.now(); let budget = ((now - last) / 1000) * S.speed; last = now;
    while (budget > 0 && i < total) {
      const c = cost(i), need = c - phase;
      if (budget >= need) {
        budget -= need; phase = 0; S.dots[i].t = now; S.done = ++i;
        const d = S.dots[i - 1]; S.pen.x = d.x; S.pen.y = d.y; S.pen.z = 0;
      } else {
        phase += budget; budget = 0;
        const a = i ? S.dots[i - 1] : { x: 50, y: 66 }, b = S.dots[i], k = Math.min(1, phase / (c - TAP));
        S.pen.x = a.x + (b.x - a.x) * k; S.pen.y = a.y + (b.y - a.y) * k; S.pen.z = k < 1 ? 1 : 0;
      }
    }
    if (i < total && S.dots[i].g !== lastGroup) { lastGroup = S.dots[i].g; const g = S.groups[lastGroup]; caption(`Embossing: ${g.kind === "braille" ? "Braille “" + (g.label?.text || "") + "”" : (g.say || "raised line").replace(/\.$/, "")}`); }
    progress();
  }
  if (id === runId) { S.running = false; S.pen.z = 1; caption("Done. Press “Feel it” and explore with your eyes closed."); setTimeout(() => caption(""), 4500); }
}
// ---- mirror the embossed page onto the paper in the Cyberwave scene (texture upload, latest-wins)
let paperSent = -1;
function sendPaper(force) {
  if (!S.twinLive) return;
  const step = S.dots.length ? Math.floor((S.done / S.dots.length) * 5) : 0; // 0..5
  const pm = localStorage.getItem("tbPaper") || "end"; // live | end | off
  if (pm === "off") return;
  if (pm === "end" && !force && step > 0 && step < 5) { return; } // step 0 = blank sheet at the start of a run
  if (!force && step === paperSent) return;
  paperSent = step;
  const k = 12, c = document.createElement("canvas"); c.width = PW * k; c.height = PH * k;
  const g = c.getContext("2d");
  g.fillStyle = "#fbfaf6"; g.fillRect(0, 0, c.width, c.height);
  const sc = WS.scale;
  if (sc < 0.999) { g.strokeStyle = "#c9c4b8"; g.setLineDash([10, 10]); g.lineWidth = 3; const [ax, ay] = texXY(0, 0, k), [bx, by] = texXY(PW, PH, k); g.strokeRect(ax, ay, bx - ax, by - ay); g.setLineDash([]); }
  for (let i = 0; i < S.done; i++) {
    const d = S.dots[i], r = (d.kind === "braille" ? 0.5 : 0.6) * k * sc, [x, y] = texXY(d.x, d.y, k);
    g.fillStyle = "rgba(10,12,20,.7)"; g.beginPath(); g.arc(x + r * 0.3, y + r * 0.35, r, 0, 7); g.fill();
    const grd = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    grd.addColorStop(0, "#9a9aa2"); grd.addColorStop(0.55, "#4a4a52"); grd.addColorStop(1, "#1c1c22");
    g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  fetch("/api/paper", { method: "POST", body: JSON.stringify({ png: c.toDataURL("image/png") }) }).catch(() => {});
}
function progress() {
  sendPaper(false);
  const t = S.dots.length, pct = t ? S.done / t : 0;
  $("ringFg").style.strokeDashoffset = 97.4 * (1 - pct); $("ringPct").textContent = Math.round(pct * 100) + "%";
  $("dotCount").textContent = `${S.done} / ${t} dots`;
  let rem = 0; for (let i = S.done; i < t; i++) rem += cost(i);
  $("eta").textContent = S.done >= t ? "embossed" : S.speed ? `${Math.ceil(rem / S.speed)} s left at ${S.speed}×` : "";
}
function caption(t) { $("caption").textContent = t; $("caption").classList.toggle("show", !!t); }

// ------------------------------------------- SO-101 twin pose (paper flat on the table)
const CAL = { shoulder_pan: [1, 0], shoulder_lift: [-1, 90], elbow_flex: [-1, 0], wrist_flex: [1, 0], gripper: [1, 0] }; // [sign, offset deg] - tune at venue
const TOOL = 0.1; // stylus length below the wrist (m), nominal
function so101(x, y, z) { // IK for a stylus on the SO-101; tilts the stylus (up to 45 deg) only when vertical is infeasible
  const { X, Y } = toWorld(x, y), Z = 0.005 + z * 0.02;
  const pan = Math.atan2(Y, X), r = Math.hypot(X, Y), deg = (v) => (v * 180) / Math.PI;
  let best = null;
  for (let tilt = 0; tilt <= 45; tilt += 5) {
    const phi = ((-90 + tilt) * Math.PI) / 180, rw = r - TOOL * Math.cos(phi), zw = Z - TOOL * Math.sin(phi);
    const reach = Math.hypot(rw, zw), { t1, t2 } = ik2(rw, zw, 0.116, 0.135, -1);
    const raw = { shoulder_pan: deg(pan), shoulder_lift: deg(t1), elbow_flex: deg(t2), wrist_flex: deg(phi) - deg(t1 + t2), gripper: 4 };
    const out = {}; for (const k in raw) out[k] = +(CAL[k][0] * raw[k] + CAL[k][1]).toFixed(1);
    const ok = reach >= REACH[0] && reach <= REACH[1] && Object.keys(LIMITS).every((k) => out[k] >= LIMITS[k][0] && out[k] <= LIMITS[k][1]);
    if (!best || ok) best = { out, reach, tilt };
    if (ok) break;
  }
  so101.reach = best.reach; so101.tilt = best.tilt; return best.out;
}
let lastPose = "";
setInterval(() => {
  const pose = so101(S.pen.x, S.pen.y, S.pen.z);
  if (!$("tab-robot").hidden) $("joints").textContent = Object.entries(pose).map(([k, v]) => `${k.padEnd(14)}${String(v).padStart(7)}°`).join("\n");
  const js = JSON.stringify(pose);
  if (S.twinLive && js !== lastPose) { lastPose = js; fetch("/api/pose", { method: "POST", body: js }).catch(() => {}); }
}, 110);

// ============================================================= feel mode =====
let actx = null;
function tick(kind) {
  actx = actx || new AudioContext();
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = "triangle"; o.frequency.value = kind === "braille" ? 1500 : kind === "path" ? 700 : 950;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.06);
  navigator.vibrate?.(8);
}
let sayTimer = null;
function onFeelMove(e) {
  const r = cv.getBoundingClientRect(), dpr = L.dpr, cx = (e.clientX - r.left) * dpr, cy = (e.clientY - r.top) * dpr;
  const pg = L.pages.find((p) => cx >= p.ox && cx <= p.ox + PW * L.s && cy >= p.oy && cy <= p.oy + PH * L.s);
  if (!pg) { S.mouse = null; return; }
  const x = (cx - pg.ox) / L.s, y = (cy - pg.oy) / L.s; S.mouse = { x, y, pg };
  let best = -1, bd = 1.0;
  for (let i = 0; i < S.done; i++) { const d = S.dots[i], dd = Math.abs(d.x - x) + Math.abs(d.y - y); if (dd < bd) { bd = dd; best = i; } }
  if (best >= 0 && best !== S.lastTick) { S.lastTick = best; tick(S.dots[best].kind); }
  // what is under the finger? labels win over shapes
  let target = null;
  for (const g of S.groups) if (g.label && x >= g.label.x - 0.8 && x <= g.label.x + (g.label.w || BRAILLE.width(g.label.text)) + 0.8 && y >= g.label.y - 0.8 && y <= g.label.y + 2.6) target = g;
  if (!target && best >= 0) target = S.groups[S.dots[best].g];
  if (target !== S.lastSay) {
    S.lastSay = target; clearTimeout(sayTimer);
    if (target) sayTimer = setTimeout(() => { speak(target.say || ""); highlightStep(target.say); }, 280);
  }
}
function highlightStep(say) {
  document.querySelectorAll("#steps li").forEach((li) => li.classList.toggle("now", !!say && li.dataset.say === say));
}

// ================================================================ speech =====
let voice = null;
const pickVoice = () => { const v = speechSynthesis.getVoices(); voice = v.find((x) => /en-IN/i.test(x.lang)) || v.find((x) => /Google UK English Female|Zira|Samantha/i.test(x.name)) || v.find((x) => /^en/i.test(x.lang)) || null; };
speechSynthesis.onvoiceschanged = pickVoice; pickVoice();
function speak(text, interrupt = true) {
  if (!text) return; if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); if (voice) u.voice = voice; u.rate = 1.0; speechSynthesis.speak(u);
}
function toast(t, ms = 3200) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), ms); }

// voice input (Chrome Web Speech API; needs internet)
document.querySelectorAll(".mic").forEach((btn) => btn.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast("Voice input needs Chrome. You can type instead.");
  const rec = new SR(); rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = btn.dataset.target === "route";
  const el = $(btn.dataset.target), base = el.value ? el.value.trim() + " " : "";
  btn.classList.add("rec"); toast("Listening… speak now");
  rec.onresult = (e) => { el.value = base + [...e.results].map((r) => r[0].transcript).join(" "); };
  rec.onerror = (e) => toast("Voice input error: " + e.error);
  rec.onend = () => btn.classList.remove("rec");
  btn.onclick = () => rec.stop();
  rec.start();
  btn.addEventListener("click", () => { btn.onclick = null; }, { once: true });
}));

// ================================================================ create =====
function setMode(m) {
  S.mode = m;
  document.querySelectorAll(".mode").forEach((b) => { b.classList.toggle("active", b.dataset.mode === m); b.setAttribute("aria-selected", b.dataset.mode === m); });
  $("learnPanel").hidden = m !== "learn"; $("travelPanel").hidden = m !== "travel";
}
document.querySelectorAll(".mode").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
document.querySelectorAll("[data-topic]").forEach((b) => (b.onclick = () => { $("topic").value = b.dataset.topic; clearImage(); }));
document.querySelectorAll("[data-routetext]").forEach((b) => (b.onclick = () => ($("route").value = b.dataset.routetext)));
document.querySelector("[data-route=station]").onclick = () => { $("route").value = "From the main entrance of Pune Station walk straight about 15 steps, the ticket counter is on the right. Go down the stairs, about 20 steps. At the bottom turn left and walk about 30 steps. Platform 3 is on the right."; $("route").dataset.preset = "station"; };
$("route").addEventListener("input", () => delete $("route").dataset.preset);

function clearImage() { S.image = null; S.imgEl = null; $("preview").hidden = true; $("dropInner").hidden = false; }
async function loadImage(file) {
  if (!file || !file.type.startsWith("image/")) return toast("Please choose an image file.");
  const url = URL.createObjectURL(file), img = new Image(); img.src = url; await img.decode();
  const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const dataURL = c.toDataURL("image/jpeg", 0.85);
  S.image = { b64: dataURL.split(",")[1], mime: "image/jpeg", url: dataURL };
  S.imgEl = new Image(); S.imgEl.src = dataURL;
  $("preview").src = dataURL; $("preview").hidden = false; $("dropInner").hidden = true;
}
$("drop").addEventListener("click", (e) => { if (e.target.id !== "file") $("file").click(); e.preventDefault(); });
$("drop").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") $("file").click(); });
$("file").onchange = (e) => loadImage(e.target.files[0]);
["dragover", "dragenter"].forEach((ev) => $("drop").addEventListener(ev, (e) => { e.preventDefault(); $("drop").classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => $("drop").addEventListener(ev, (e) => { e.preventDefault(); $("drop").classList.remove("over"); }));
$("drop").addEventListener("drop", (e) => loadImage(e.dataTransfer.files[0]));

function check(k, state) { const li = document.querySelector(`#checklist li[data-k=${k}]`); li.className = state; }
function offlineFor(text) {
  if (S.mode === "travel") return OFFLINE_PAGES.station;
  return /lever|see.?saw|fulcrum/i.test(text) ? OFFLINE_PAGES.lever : OFFLINE_PAGES.circuit;
}
$("makeBtn").onclick = async () => {
  const text = S.mode === "travel" ? $("route").value.trim() : $("topic").value.trim();
  if (!text && !S.image) return toast(S.mode === "travel" ? "Speak or type a route first." : "Add a photo or a topic first.");
  $("makeBtn").disabled = true; $("checklist").hidden = false;
  document.querySelector("#checklist li[data-k=read]").textContent = S.mode === "travel" ? "Understanding the route" : S.image ? "Reading the diagram" : "Understanding the topic";
  ["read", "simplify", "braille", "plan"].forEach((k) => check(k, ""));
  check("read", "doing");
  const t0 = performance.now();
  let page = null, source = "offline";
  const usePreset = S.mode === "travel" && $("route").dataset.preset === "station";
  await refresh(); // make sure the AI status is current before deciding
  if (S.llm && !usePreset) {
    setTimeout(() => { if (!page) { check("read", "done"); check("simplify", "doing"); } }, 1400);
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 80000);
      const r = await fetch("/api/page", { method: "POST", signal: ctl.signal, body: JSON.stringify({ mode: S.mode, text, image: S.mode === "learn" && S.image ? S.image.b64 : "", mime: "image/jpeg" }) });
      clearTimeout(to);
      const j = await r.json();
      if (!r.ok || j.error) throw Object.assign(new Error(j.error), { kind: j.kind });
      page = j.page; source = j.source;
    } catch (e) {
      const why = (e.name === "AbortError" ? "Gemini took too long" : { quota: "Gemini daily quota reached", network: "Can't reach Gemini (check internet)", timeout: "Gemini is slow right now", http: "Gemini is busy right now", invalid: "AI returned an unusable page" }[e.kind] || "AI unavailable");
      toast(`${why}. Using the offline page.`, 4500);
    }
  } else if (!S.llm && !usePreset) toast("AI is off. Using a ready-made offline page.", 3500);
  if (!page) { page = JSON.parse(JSON.stringify(offlineFor(text))); await sleep(Math.max(0, 1200 - (performance.now() - t0))); }
  check("read", "done"); check("simplify", "doing"); await sleep(450); check("simplify", "done");
  check("braille", "doing"); await sleep(400); check("braille", "done");
  check("plan", "doing");
  const p = plan(atLevel(page, S.level));
  document.querySelector("#checklist li[data-k=plan]").textContent = `Planning ${p.dots.length} embossing points`;
  await sleep(450); check("plan", "done"); await sleep(350);
  openStudio(page, p, source);
  $("makeBtn").disabled = false;
};

// ================================================================ studio =====
function openStudio(page, p, source) {
  S.full = page; page = atLevel(page, S.level);
  const pf = preflight(p.dots); p.dots = p.dots.filter((d) => !d.bad);
  S.page = page; S.groups = p.groups; S.dots = p.dots; S.done = 0; S.report = p.report; S.pf = pf;
  stopExplore(); renderInsights(S.full, p.report); renderPreflight(pf);
  $("create").hidden = true; $("studio").hidden = false;
  $("pageTitle").textContent = page.title;
  $("modeTag").textContent = S.mode === "travel" ? "TRAVEL · TACTILE ROUTE MAP" : "LEARN · TACTILE DIAGRAM";
  $("modeTag").classList.toggle("travel", S.mode === "travel");
  // page tab
  $("labelList").innerHTML = "";
  for (const g of p.groups) if (g.label && !g.label.key) {
    const d = document.createElement("div"); d.className = "lbl";
    d.innerHTML = `<span class="br" aria-hidden="true">${BRAILLE.unicode(g.label.text)}</span><span class="pr">${esc(g.label.text)}${g.label.code ? ` <em>= ${esc(g.label.full)}</em>` : ""}</span>`;
    d.title = g.say; $("labelList").appendChild(d);
  }
  buildLegend(page);
  $("origWrap").hidden = !(S.mode === "learn" && S.image); if (S.image) $("orig").src = S.image.url;
  // description tab
  $("descText").innerHTML = page.description.map((x) => `<p>${esc(x)}</p>`).join("");
  $("stepsWrap").hidden = !page.steps?.length;
  $("steps").innerHTML = "";
  (page.steps || []).forEach((st) => { const li = document.createElement("li"); li.textContent = st; $("steps").appendChild(li); });
  // map path "say" lines to steps for highlight (best effort: same order)
  const sayers = page.shapes.filter((s) => s.t === "path").map((s) => s.say);
  document.querySelectorAll("#steps li").forEach((li, i) => (li.dataset.say = sayers[i - 1] ?? ""));
  // robot tab
  const lineDots = p.dots.filter((d) => d.kind !== "braille").length;
  $("kvLine").textContent = lineDots; $("kvBraille").textContent = p.dots.length - lineDots; $("kvTravel").textContent = Math.round(p.travel * 0.297) + " cm";
  setFeel(false); layout(); progress();
  if (source === "cache") toast("Loaded from cache: 0 API calls"); else if (source === "llm") toast("Generated with 1 AI call");
  if (source !== null) setTimeout(emboss, 500);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function buildLegend(page) {
  const types = new Set(page.shapes.map((s) => s.t));
  const items = [["line", "Raised line"], ...(types.has("path") ? [["path", "Walking route (dashed)"]] : []), ...(types.has("start") ? [["start", "Start point"]] : []), ...(types.has("end") ? [["end", "Destination"]] : []), ...(types.has("stairs") ? [["stairs", "Stairs (hatched)"]] : []), ["braille", "Braille label"]];
  $("legend").innerHTML = "";
  for (const [k, name] of items) {
    const c = document.createElement("canvas"); c.width = 68; c.height = 44; const g = c.getContext("2d");
    g.fillStyle = "#14213d"; const dot = (x, y, r = 2.6) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    if (k === "line") for (let x = 8; x <= 60; x += 7) dot(x, 22);
    if (k === "path") for (let x = 6, n = 0; x <= 62; x += 6, n++) if (n % 5 < 3) dot(x, 22);
    if (k === "start") { dot(34, 22); for (let a = 0; a < 6.28; a += 0.7) dot(34 + 11 * Math.cos(a), 22 + 11 * Math.sin(a), 2); }
    if (k === "end") for (let r = 0; r < 4; r++) for (let c2 = -r; c2 <= r; c2++) dot(34 + c2 * 6, 8 + r * 8, 2.2);
    if (k === "stairs") { g.strokeStyle = "#14213d"; g.lineWidth = 3; g.strokeRect(14, 6, 40, 32); for (let y = 14; y < 38; y += 8) { g.beginPath(); g.moveTo(14, y); g.lineTo(54, y); g.stroke(); } }
    if (k === "braille") BRAILLE.dots("ab", 0, 0).forEach(([x, y]) => dot(20 + x * 11, 12 + y * 11, 3));
    const lab = document.createElement("span"); lab.textContent = name;
    $("legend").append(c, lab);
  }
}
document.querySelectorAll(".seg.view button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".seg.view button").forEach((x) => x.classList.toggle("on", x === b)); S.view = b.dataset.view; layout();
}));
document.querySelectorAll(".speed button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".speed button").forEach((x) => x.classList.toggle("on", x === b)); S.speed = +b.dataset.speed;
  if (S.speed === 0 && S.running) { const now = performance.now(); S.dots.forEach((d) => (d.t = d.t || now - 1000)); S.done = S.dots.length; runId++; S.running = false; progress(); caption(""); }
}));
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  ["page", "desc", "robot"].forEach((t) => ($("tab-" + t).hidden = t !== b.dataset.tab));
}));
$("embossBtn").onclick = () => { setFeel(false); emboss(); };
$("playDesc").onclick = () => { speechSynthesis.cancel(); [...S.page.description, ...(S.page.steps || [])].forEach((t) => speak(t, false)); };
function setFeel(on) {
  S.feel = on; $("feelBtn").classList.toggle("on", on); $("feelBtn").innerHTML = on ? '<i class="i i-x"></i>Stop feeling' : '<i class="i i-hand"></i>Feel it <i class="i i-chev"></i>';
  $("feelHint").hidden = !on; $("stage").classList.toggle("feeling", on); S.mouse = null; S.lastSay = null;
  if (on && S.done < S.dots.length) toast("Still embossing. You can feel the dots made so far.");
  if (on) speak("Feel mode. Move slowly over the page.");
}
$("feelBtn").onclick = () => setFeel(!S.feel);
$("testArm").onclick = async () => { // big slow circle over the page so the twin's motion is obvious
  runId++; S.running = false; setFeel(false); toast("Sweeping the arm for 10 s. Watch Cyberwave.");
  const t0 = performance.now();
  while (performance.now() - t0 < 10000) {
    const a = ((performance.now() - t0) / 10000) * Math.PI * 4;
    S.pen.x = 50 + 38 * Math.cos(a); S.pen.y = 36 + 24 * Math.sin(a); S.pen.z = 1;
    await sleep(50);
  }
  S.pen.x = 50; S.pen.y = 66; toast("Sweep done.");
};
cv.addEventListener("pointermove", (e) => S.feel && onFeelMove(e));
cv.addEventListener("pointerleave", () => (S.mouse = null));
$("homeBtn").onclick = () => { runId++; speechSynthesis.cancel(); $("studio").hidden = true; $("create").hidden = false; $("checklist").hidden = true; };
addEventListener("keydown", (e) => { if (e.key === "Escape" && S.feel) setFeel(false); });

// ================================================================ status =====
async function refresh() {
  try {
    const s = await (await fetch("/api/status")).json();
    S.llm = s.llm; S.twinLive = s.twin === "live";
    $("llmPill").textContent = s.llm ? `AI: ${s.provider} · ${s.model}` : "AI: offline pages";
    $("llmPill").className = "pill" + (s.llm ? " on" : "");
    const tw = { live: "Cyberwave: SO-101 live", connecting: "Cyberwave: connecting…", error: "Cyberwave: error", off: "Cyberwave: not connected" }[s.twin] || s.twin;
    $("twinPill").textContent = tw; $("twinPill").className = "pill" + (s.twin === "live" ? " on" : s.twin === "error" ? " err" : "");
    $("twinPill").title = s.twin_detail; $("twinDetail").textContent = s.twin_detail;
    $("twinDot").className = "dotLive" + (s.twin === "live" ? " on" : s.twin === "error" ? " err" : "");
  } catch {}
}
layout(); requestAnimationFrame(frame); refresh(); setInterval(refresh, 3000);
