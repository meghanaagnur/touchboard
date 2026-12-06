/* TouchBoard extensions: tactile design checks, detail levels, explore mode, trajectory validation.
   Everything here runs locally: no extra AI calls. Loaded after app.js and shares its globals. */
S.level = 2;
S.ex = null; // explore state

// ======================================================= detail levels ======
function atLevel(page, n) {
  const p = JSON.parse(JSON.stringify(page));
  p.shapes = p.shapes.filter((s) => (s.level || 1) <= n);
  p.labels = p.labels.filter((l) => (l.level || 1) <= n);
  return S.keyOn ? applyKey(p) : p;
}

// ============================================================ symbol key =====
// Tactile-graphics practice: short Braille codes on the diagram, full words in a key strip
// below a raised separator line, plus a real-size sample of every special symbol.
S.keyOn = true;
const KEY_SYMS = { path: ["route", "dashed line"], start: ["start", "ring with a centre dot"], end: ["end", "triangle of dots"], stairs: ["stairs", "hatched box"] };
const SYM_W = { path: 6, start: 5, end: 6, stairs: 5 };
function nameOf(l) {
  let n = String(l.say || l.text).split(/[,.;(]/)[0].toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  while (n.length > 12 && n.includes(" ")) n = n.slice(0, n.lastIndexOf(" "));
  return n.slice(0, 12) || l.text;
}
function applyKey(p) {
  const types = new Set(p.shapes.map((s) => s.t));
  const syms = Object.keys(KEY_SYMS).filter((t) => types.has(t));
  p.labels = p.labels.filter((l) => !syms.some((t) => nameOf(l).startsWith(KEY_SYMS[t][0]))); // the symbol already says it
  const used = new Set(), entries = [];
  for (const t of syms) entries.push({ kind: "sym", t, full: KEY_SYMS[t][0], desc: KEY_SYMS[t][1] });
  for (const l of p.labels) {
    const full = nameOf(l), w = full.replace(/[^a-z]/g, "") || "x";
    let code = null;
    for (let k = 1; k < w.length && !code; k++) if (!used.has(w[0] + w[k])) code = w[0] + w[k];
    for (let k = 0; !code && k < 26; k++) { const c = w[0] + "abcdefghijklmnopqrstuvwxyz"[k]; if (!used.has(c)) code = c; }
    used.add(code);
    entries.push({ kind: "code", code, full, say: l.say || full });
    Object.assign(l, { text: code, full, code: true });
  }
  if (!entries.length) return p;
  // lay the key out in rows along the bottom of the sheet
  const ROW = 5.6, X0 = 5, XMAX = PW - 4, rows = [[]]; let x = X0;
  const wOf = (e) => (e.kind === "sym" ? SYM_W[e.t] + 2.4 : 0) + BRAILLE.width(e.kind === "sym" ? e.full : `${e.code} ${e.full}`);
  for (const e of entries) { const w = wOf(e); if (x + w > XMAX && rows[rows.length - 1].length) { rows.push([]); x = X0; } e.x = x; rows[rows.length - 1].push(e); x += w + 4.5; }
  const keyTop = PH - 2.5 - rows.length * ROW;
  // shrink the diagram uniformly (about the top centre) so it sits above the key
  const k = clamp((keyTop - 5 - 9) / (64 - 9), 0.55, 1), tx = (v) => 50 + (v - 50) * k, ty = (v) => 9 + (v - 9) * k;
  for (const sh of p.shapes) {
    if ("x1" in sh) { sh.x1 = tx(sh.x1); sh.y1 = ty(sh.y1); sh.x2 = tx(sh.x2); sh.y2 = ty(sh.y2); }
    if ("x" in sh) { sh.x = tx(sh.x); sh.y = ty(sh.y); }
    if ("r" in sh && sh.t === "circle") sh.r *= k;
    if ("w" in sh) { sh.w *= k; sh.h *= k; }
    if (sh.pts) sh.pts = sh.pts.map(([a, b]) => [tx(a), ty(b)]);
  }
  for (const l of p.labels) { l.x = tx(l.x); l.y = ty(l.y); }
  p.shapes.push({ t: "line", x1: 4, y1: keyTop - 2.4, x2: PW - 4, y2: keyTop - 2.4, say: "Key separator. The symbol key is below this line.", key: true });
  rows.forEach((row, ri) => row.forEach((e) => {
    const top = keyTop + ri * ROW, cy = top + 2.2, bx = e.x;
    if (e.kind === "sym") {
      const sample = { path: { t: "path", pts: [[bx, cy], [bx + 6, cy]] }, start: { t: "start", x: bx + 2.5, y: cy }, end: { t: "end", x: bx + 3, y: cy + 1.3 }, stairs: { t: "stairs", x: bx, y: cy - 1.6, w: 5, h: 3.4 } }[e.t];
      p.shapes.push({ ...sample, say: `Key: the ${e.desc} means ${e.full}.`, key: true });
      p.labels.push({ x: bx + SYM_W[e.t] + 2.4, y: top + 1.4, text: e.full, say: `Key: ${e.full}. The ${e.desc} to its left.`, key: true });
    } else {
      p.labels.push({ x: bx, y: top + 1.4, text: `${e.code} ${e.full}`, say: `Key: ${e.code.split("").join(" ")} means ${e.say}.`, key: true });
    }
  }));
  p.key = entries;
  return p;
}
function keySpeech() {
  const key = S.page?.key || [];
  if (!key.length) return "This page has no symbol key.";
  return "Key, at the bottom of the sheet. " + key.map((e) => (e.kind === "sym" ? `The ${e.desc} means ${e.full}.` : `${e.code.split("").join(" ")} means ${e.say.replace(/\.$/, "")}.`)).join(" ");
}
$("keyToggle").onchange = (e) => {
  S.keyOn = e.target.checked;
  if (!S.full || $("studio").hidden) return;
  openStudio(S.full, plan(atLevel(S.full, S.level)), "level");
  toast(S.keyOn ? "Symbol key on: short codes on the diagram, full words in the key strip." : "Key off: full Braille labels on the diagram.");
};
const LEVEL_NAMES = { 1: "Beginner", 2: "Intermediate", 3: "Detailed" };
document.querySelectorAll(".seg.lvl button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".seg.lvl button").forEach((x) => x.classList.toggle("on", x === b));
  S.level = +b.dataset.level;
  if (!S.full || $("studio").hidden) return;
  const pg = atLevel(S.full, S.level), all = S.full.shapes.length + S.full.labels.length;
  openStudio(S.full, plan(pg), "level");
  const ns = pg.shapes.filter((x) => !x.key).length, nl = pg.labels.filter((x) => !x.key).length;
  toast(`${LEVEL_NAMES[S.level]}: ${ns} shapes, ${nl} Braille labels (${ns + nl} of ${all} elements)`);
}));

// ================================================ tactile design checks =====
const MIN_BRAILLE_GAP = 2.0; // units (~6 mm) of clear space around Braille
const MERGE = 0.7;           // dots closer than this are one physical dot
const NEAR_MISS = 2.0;       // separate lines closer than this may feel joined
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
function minGap(ptsA, ptsB) { let m = 1e9; for (const a of ptsA) for (const b of ptsB) { const d = dist2(a, b); if (d < m) m = d; } return Math.sqrt(m); }
const gName = (g) => (g.label ? `“${g.label.text}”` : (g.say || g.kind).replace(/[.,].*$/, "").toLowerCase());

function tactileCheck(groups) {
  const items = [];
  // 1) drawing boundaries
  let clamped = 0;
  for (const g of groups) for (const p of g.pts) {
    const x = clamp(p[0], 2, PW - 2), y = clamp(p[1], 2, PH - 2);
    if (x !== p[0] || y !== p[1]) { clamped++; p[0] = x; p[1] = y; }
  }
  items.push(clamped ? { state: "fix", text: `Moved ${clamped} dots inside the 6 mm page margin` } : { state: "ok", text: "Every dot is inside the page margin" });

  // 2) connectivity map (before merging), then near-misses between unconnected lines
  const lines = groups.filter((g) => g.kind !== "braille");
  const near = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const m = minGap(lines[i].pts, lines[j].pts);
    if (m >= 1.0 && m < NEAR_MISS && gName(lines[i]) !== gName(lines[j])) near.push(`${gName(lines[i])} / ${gName(lines[j])} (${(m * 3).toFixed(0)} mm)`);
  }
  near.splice(0, near.length, ...new Set(near));
  items.push(near.length ? { state: "warn", text: `${near.length} separate line pair${near.length > 1 ? "s are" : " is"} closer than 6 mm and may feel joined`, sub: near.slice(0, 3).join("; ") }
    : { state: "ok", text: "Separate lines keep at least 6 mm apart" });

  // 3) overlapping dots: merge duplicates where lines meet or cross (keeps connectivity)
  let merged = 0; const kept = [];
  for (const g of lines) {
    const own = [];
    g.pts = g.pts.filter((p) => { const dup = kept.some((q) => dist2(p, q) < MERGE * MERGE); if (dup) merged++; else own.push(p); return !dup; });
    kept.push(...own);
  }
  for (let i = groups.length - 1; i >= 0; i--) if (!groups[i].pts.length) groups.splice(i, 1);
  items.push(merged ? { state: "fix", text: `Merged ${merged} overlapping dots where lines meet` } : { state: "ok", text: "No overlapping dots" });

  // 4) Braille clearance: nudge labels into clear space
  const nudged = [], stuck = [];
  const brailles = groups.filter((g) => g.kind === "braille");
  const others = (g) => groups.filter((h) => h !== g).flatMap((h) => h.pts);
  for (const g of brailles) {
    const obs = others(g);
    if (minGap(g.pts, obs) >= MIN_BRAILLE_GAP) continue;
    const { text } = g.label, w = BRAILLE.width(text); let best = null;
    for (let r = 1; r <= 10 && !best; r++) for (let a = 0; a < 16 && !best; a++) {
      const nx = clamp(g.label.x + r * Math.cos((a / 16) * 2 * Math.PI), 2, PW - 2 - w), ny = clamp(g.label.y + r * Math.sin((a / 16) * 2 * Math.PI), 9, PH - 5);
      const pts = BRAILLE.dots(text, nx, ny);
      if (minGap(pts, obs) >= MIN_BRAILLE_GAP) best = { nx, ny, pts };
    }
    if (best) { g.label = { ...g.label, x: best.nx, y: best.ny }; g.pts = best.pts; nudged.push(text); } else stuck.push(text);
  }
  if (stuck.length) items.push({ state: "warn", text: `Braille ${stuck.map((t) => `“${t}”`).join(", ")} has less than 6 mm clear space`, sub: "Try the Beginner level for more room." });
  else if (nudged.length) items.push({ state: "fix", text: `Moved ${nudged.length} Braille label${nudged.length > 1 ? "s" : ""} into clear space`, sub: nudged.map((t) => `“${t}”`).join(", ") });
  else items.push({ state: "ok", text: "All Braille labels have at least 6 mm of clear space" });

  // 5) information density
  const nShapes = lines.filter((g) => !g.shape?.key).length, nLabels = brailles.filter((g) => !g.label?.key).length - 1;
  items.push(nShapes > 14 || nLabels > 6 ? { state: "warn", text: `Busy page: ${nShapes} shapes, ${nLabels} labels`, sub: "Guidance: at most 14 shapes and 6 labels. Use a lower level." }
    : { state: "ok", text: `Density OK: ${nShapes} shapes, ${nLabels} labels` });
  return { items };
}

// ============================================== insights panel (Page tab) ===
function renderInsights(page, report) {
  const comp = page.components || [], rel = page.relations || [], rem = page.removed || [];
  $("aiWrap").hidden = !(comp.length || rel.length || rem.length);
  $("aiComp").innerHTML = comp.map((c) => { const [n, ...r] = c.split(/\s+[-–]\s+/); return `<span title="${esc(r.join(" - "))}"><b>${esc(n)}</b>${r.length ? " · " + esc(r.join(" - ")) : ""}</span>`; }).join("");
  $("aiRel").innerHTML = rel.map((r) => `<li>${esc(r)}</li>`).join("");
  $("aiRem").innerHTML = rem.map((r) => `<li>${esc(r)}</li>`).join("");
  $("aiRemSum").textContent = `Clutter removed (${rem.length})`;
  const icon = { ok: '<i class="i i-check"></i>', fix: '<i class="i i-refresh"></i>', warn: "!" };
  $("checks").innerHTML = (report?.items || []).map((it) => `<li class="${it.state}"><i>${icon[it.state]}</i><span>${esc(it.text)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</span></li>`).join("");
}

// =================================== robot workspace + trajectory checks ====
// Scene geometry (from the Cyberwave environment): paper centre 0.20 m in front of the SO-101 base.
const DP = 0.2;
const WS = { X0: DP, scale: 1 };
// Nominal SO-101 joint limits in degrees, applied to the commanded values. Not calibrated to a physical unit.
const LIMITS = { shoulder_pan: [-110, 110], shoulder_lift: [-100, 100], elbow_flex: [-97, 97], wrist_flex: [-95, 95], gripper: [-10, 100] };
const REACH = [0.03, 0.116 + 0.135 - 0.002];
function toWorld(x, y) { return { X: WS.X0 + ((PH / 2 - y) / PH) * 0.21 * WS.scale, Y: ((50 - x) / 100) * 0.297 * WS.scale }; }
function texXY(x, y, k) { const { X, Y } = toWorld(x, y); return [((0.15 - Y) / 0.3) * PW * k, ((DP + 0.105 - X) / 0.21) * PH * k]; }
function checkDot(d) {
  for (const z of [0, 1]) {
    const pose = so101(d.x, d.y, z);
    if (so101.reach < REACH[0] || so101.reach > REACH[1]) return "reach";
    for (const k in LIMITS) if (pose[k] < LIMITS[k][0] || pose[k] > LIMITS[k][1]) return k;
  }
  return null;
}
function evalWS(dots, X0, scale) { WS.X0 = X0; WS.scale = scale; let bad = 0; for (const d of dots) if (checkDot(d)) bad++; return bad; }
function preflight(dots) {
  const t0 = performance.now(), total = dots.length;
  const fullBad = evalWS(dots, DP, 1);
  let pick = { X0: DP, scale: 1, bad: fullBad };
  if (fullBad) {
    pick = null;
    for (let sc = 0.95; sc >= 0.399 && !pick; sc -= 0.05)
      for (const X0 of [0.2, 0.19, 0.18, 0.17, 0.16, 0.15, 0.14, 0.13, 0.21, 0.22]) {
        if (X0 + 0.105 * sc > DP + 0.105 + 1e-6 || X0 - 0.105 * sc < DP - 0.105 - 1e-6) continue; // stay on the sheet
        if (!evalWS(dots, X0, sc)) { pick = { X0, scale: +sc.toFixed(2), bad: 0 }; break; }
      }
    if (!pick) pick = { X0: DP, scale: 0.6, bad: evalWS(dots, DP, 0.6) };
  }
  WS.X0 = pick.X0; WS.scale = pick.scale;
  const ranges = {}, reasons = {}; let tiltMax = 0;
  for (const d of dots) {
    const why = checkDot(d); d.bad = !!why; if (why) reasons[why] = (reasons[why] || 0) + 1;
    for (const z of [0, 1]) { const p = so101(d.x, d.y, z); tiltMax = Math.max(tiltMax, so101.tilt); for (const k in LIMITS) { const r = (ranges[k] ||= [1e9, -1e9]); r[0] = Math.min(r[0], p[k]); r[1] = Math.max(r[1], p[k]); } }
  }
  return { total, fullBad, ...pick, ranges, reasons, tiltMax, ms: Math.round(performance.now() - t0) };
}
function renderPreflight(pf) {
  const ok = pf.bad === 0;
  let html = `<div class="pfHead ${ok ? "ok" : "bad"}">${ok ? '<i class="i i-check"></i>' : "!"} ${ok ? `All ${pf.total} points reachable and within nominal joint limits` : `${pf.bad} of ${pf.total} points cannot be reached and will be skipped`}</div>`;
  if (pf.fullBad) html += `<p class="note tight">Full-size A4: ${pf.fullBad} of ${pf.total} points are out of reach with the stylus vertical. Auto-fit: embossing at <b>${Math.round(pf.scale * 100)}% scale</b>, centred ${Math.round(pf.X0 * 100)} cm from the base.</p>`;
  html += `<table class="jt"><tr><th>joint</th><th>planned range</th><th>limit</th></tr>` +
    Object.keys(LIMITS).map((k) => { const r = pf.ranges[k] || [0, 0], L2 = LIMITS[k], inside = r[0] >= L2[0] && r[1] <= L2[1];
      return `<tr><td>${k}</td><td class="${inside ? "ok" : "bad"}">${r[0].toFixed(0)}° … ${r[1].toFixed(0)}°</td><td>${L2[0]}° … ${L2[1]}°</td></tr>`; }).join("") + `</table>`;
  html += `<p class="note tight">Stylus tilt needed: ${pf.tiltMax ? `up to ${pf.tiltMax}° from vertical` : "none (vertical everywhere)"}. Checked every dot at stylus-down and stylus-up in ${pf.ms} ms, before any command is sent. Nominal link lengths and limits; not calibrated to a physical arm.</p>`;
  $("preflight").innerHTML = html;
}

// telemetry: intended (commanded) vs what the Cyberwave twin reports
async function pollTelemetry() {
  if ($("tab-robot").hidden || !S.twinLive || $("studio").hidden) return;
  try {
    const t = await (await fetch("/api/telemetry")).json();
    const tag = $("telTag");
    if (!t.available) { tag.textContent = "No telemetry"; tag.className = "tag"; $("telemetry").innerHTML = `<p class="note tight">No joint state reported${t.reason ? ` (${esc(t.reason)})` : ""}. Showing predicted values only.</p>`; return; }
    tag.textContent = t.source === "measured" ? "Measured" : "Simulated twin"; tag.className = "tag " + (t.source === "measured" ? "meas" : "sim");
    $("telemetry").innerHTML = `<table class="jt"><tr><th>joint</th><th>commanded</th><th>reported</th><th>Δ</th></tr>` +
      t.rows.map((r) => { const d = r.commanded != null && r.reported != null ? r.reported - r.commanded : null;
        return `<tr><td>${esc(r.name)}</td><td>${r.commanded != null ? r.commanded.toFixed(1) + "°" : "—"}</td><td>${r.reported != null ? r.reported.toFixed(1) + "°" : "—"}</td><td class="${d == null ? "" : Math.abs(d) < 3 ? "ok" : "bad"}">${d == null ? "—" : (d >= 0 ? "+" : "") + d.toFixed(1) + "°"}</td></tr>`; }).join("") +
      `</table><p class="note tight">${esc(t.label)}. Updated ${t.age_s ?? "?"} s ago.</p>`;
  } catch {}
}
setInterval(pollTelemetry, 1500);

// ============================================================ explore =====
function where(x, y) {
  const h = x < 34 ? "left" : x > 66 ? "right" : "centre", v = y < 26 ? "top" : y > 48 ? "bottom" : "middle";
  return v === "middle" && h === "centre" ? "in the centre of the page" : v === "middle" ? `on the ${h} side` : h === "centre" ? `at the ${v} centre` : `at the ${v} ${h}`;
}
function landmarks() {
  const out = [], groups = S.groups.slice(0), lines = groups.filter((g) => g.kind !== "braille");
  if (S.mode === "travel") {
    for (const s of S.page.shapes) {
      if (s.key || !["start", "path", "stairs", "rect", "end"].includes(s.t)) continue;
      const key = JSON.stringify(s), g = groups.find((x) => x.shape && JSON.stringify(x.shape) === key); if (!g) continue;
      const c = g.pts.reduce((a, p) => [a[0] + p[0] / g.pts.length, a[1] + p[1] / g.pts.length], [0, 0]);
      const anchor = s.t === "path" ? g.pts[0] : c;
      out.push({ name: (s.say || s.t).split(/[.,]/)[0], say: s.say || s.t, x: anchor[0], y: anchor[1], key: (s.say || s.t).toLowerCase() });
    }
  } else {
    for (const g of groups) {
      if (!g.label || g.label.key || g.label.say?.startsWith("Title")) continue;
      const lc = [g.label.x + (g.label.w || BRAILLE.width(g.label.text)) / 2, g.label.y + 1.2];
      let best = null, bd = 1e9;
      for (const h of lines) for (const p of h.pts) { const d = dist2(p, lc); if (d < bd) { bd = d; best = p; } }
      const a = best && bd < 15 * 15 ? best : lc;
      out.push({ name: g.label.say || g.label.text, say: g.label.say || g.label.text, x: a[0], y: a[1], key: `${g.label.text} ${g.label.say || ""}`.toLowerCase(), braille: g.label });
    }
    out.sort((a, b) => (Math.abs(a.y - b.y) > 8 ? a.y - b.y : a.x - b.x));
  }
  return out;
}
function explainText(lm, i, all) {
  const STOP = new Set(["the", "and", "walk", "about", "steps", "step", "straight", "turn", "left", "right", "your", "you", "with", "from", "into", "side", "line", "end", "start"]);
  const words = lm.key.split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));
  const hit = (t) => words.some((w) => new RegExp(`\\b${w}`, "i").test(t));
  const parts = [`${clean(lm.say)}.`, `It is ${where(lm.x, lm.y)}.`];
  const rel = (S.full?.relations || []).filter(hit).slice(0, 2);
  const comp = (S.full?.components || []).find((c) => { const n = c.split(/\s+[-–]\s+/)[0].toLowerCase().trim(); return n && (lm.key.includes(n) || words.some((w) => n.startsWith(w))); });
  if (comp && comp.includes("-") && !lm.say.toLowerCase().includes(comp.split(/\s+[-–]\s+/).slice(1).join(", ").toLowerCase())) parts.push(`Role: ${comp.split(/\s+[-–]\s+/).slice(1).join(", ")}.`);
  parts.push(...rel.map((r) => r.replace(/\.?$/, ".")));
  let nb = null, nd = 1e9;
  all.forEach((o, j) => { if (j !== i) { const d = Math.hypot(o.x - lm.x, o.y - lm.y); if (d < nd) { nd = d; nb = o; } } });
  if (nb) {
    const dx = nb.x - lm.x, dy = nb.y - lm.y, dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "to the right" : "to the left") : dy > 0 ? "below" : "above";
    parts.push(nd < 7 ? `${clean(nb.name)} is right next to it, ${dir}.` : `The nearest landmark is ${clean(nb.name).toLowerCase()}, ${dir}, about ${Math.round(nd * 0.3)} centimetres away.`);
  }
  if (lm.braille) parts.push(lm.braille.code ? `Its Braille code is ${lm.braille.text.split("").join(" ")}, listed in the key as ${lm.braille.full}.` : `Its Braille label reads ${lm.braille.text.split("").join(" ")}.`);
  return parts.join(" ");
}
const clean = (t) => String(t || "").trim().replace(/[.\s]+$/, "");
function startExplore() {
  if (!S.page) return;
  if (S.running) { runId++; S.running = false; const now = performance.now(); S.dots.forEach((d) => (d.t = d.t || now - 1000)); S.done = S.dots.length; progress(); caption(""); }
  if (S.feel) setFeel(false);
  const lms = landmarks();
  if (!lms.length) return toast("No landmarks on this page.");
  S.ex = { lms, i: 0, listening: false, rec: null };
  $("explore").hidden = false; $("exploreBtn").classList.add("on"); $("exploreBtn").innerHTML = '<i class="i i-x"></i>Stop exploring';
  speak(`Explore mode. ${lms.length} landmark${lms.length === 1 ? "" : "s"}. Use the arrow keys or say next. Press E to explain.`);
  goTo(0, "queue");
}
function stopExplore() {
  if (!S.ex) return;
  try { S.ex.listening = false; S.ex.rec?.stop(); } catch {}
  S.ex = null; $("explore").hidden = true; $("exploreBtn").classList.remove("on"); $("exploreBtn").innerHTML = '<i class="i i-compass"></i>Explore';
  $("exMic").classList.remove("rec"); $("exMic").innerHTML = '<i class="i i-mic"></i>Voice commands'; $("exHeard").textContent = "";
  S.pen.x = 50; S.pen.y = 66; S.pen.z = 1;
}
function showLm(i) {
  const lm = S.ex.lms[i];
  $("exNum").textContent = `${i + 1} / ${S.ex.lms.length}`; $("exName").textContent = lm.name; $("exSay").textContent = lm.say;
  highlightStep(lm.say);
}
let penAnim = 0;
function pointArm(x, y) { // glide the stylus (raised) to hover over the landmark: the twin points at it
  const id = ++penAnim, x0 = S.pen.x, y0 = S.pen.y, t0 = performance.now(), T = 700;
  S.pen.z = 1;
  (function step() { if (id !== penAnim || !S.ex) return; const k = Math.min(1, (performance.now() - t0) / T), e = k * k * (3 - 2 * k);
    S.pen.x = x0 + (x - x0) * e; S.pen.y = y0 + (y - y0) * e; if (k < 1) setTimeout(step, 16); })();
}
function goTo(i, announce = true) {
  if (!S.ex) return;
  const n = S.ex.lms.length; S.ex.i = ((i % n) + n) % n; const lm = S.ex.lms[S.ex.i];
  showLm(S.ex.i); pointArm(lm.x, lm.y); S.ex.t = performance.now();
  const nm = clean(lm.name), sy = clean(lm.say);
  speak(`${S.ex.i + 1} of ${n}. ${sy.toLowerCase().startsWith(nm.toLowerCase()) ? sy : `${nm}. ${sy}`}.`, announce !== "queue");
}
function exCmd(c) {
  if (!S.ex) return false;
  const lm = S.ex.lms[S.ex.i];
  c = c.toLowerCase().trim();
  if (/^(next|forward|right)\b/.test(c)) goTo(S.ex.i + 1);
  else if (/^(previous|prev|back|left)\b/.test(c)) goTo(S.ex.i - 1);
  else if (/^(repeat|again|say again|what)\b/.test(c)) goTo(S.ex.i);
  else if (/^(explain|describe|tell me more|more|details?)\b/.test(c)) { const t = explainText(lm, S.ex.i, S.ex.lms); $("exSay").textContent = t; speak(t); }
  else if (/^(help|commands)\b/.test(c)) speak("Say next, previous, repeat, explain, first, last, go to and a landmark name, key, overview, or stop.");
  else if (/^(key|legend|read the key)\b/.test(c)) speak(keySpeech());
  else if (/^(first|start)\b/.test(c)) goTo(0);
  else if (/^last\b/.test(c)) goTo(S.ex.lms.length - 1);
  else if (/^(overview|summary|describe the page)\b/.test(c)) speak(S.page.description.join(" "));
  else if (/^(stop|exit|quit|close)\b/.test(c)) { stopExplore(); speak("Explore mode off."); }
  else {
    const m = c.match(/(?:go to|where is|where's|find|show)\s+(?:the\s+)?(.+)/), q = (m ? m[1] : c).replace(/[^a-z0-9 ]/g, "").trim();
    const j = q ? S.ex.lms.findIndex((l) => l.key.includes(q) || q.split(" ").some((w) => w.length > 2 && l.key.includes(w))) : -1;
    if (j >= 0) goTo(j); else return false;
  }
  return true;
}
$("exploreBtn").onclick = () => (S.ex ? stopExplore() : startExplore());
$("feelBtn").addEventListener("click", () => { if (S.feel) stopExplore(); });
$("embossBtn").addEventListener("click", stopExplore);
$("homeBtn").addEventListener("click", stopExplore);
addEventListener("keydown", (e) => {
  if (!S.ex || /input|textarea/i.test(document.activeElement?.tagName || "")) return;
  const k = e.key.toLowerCase(), map = { k: "key", arrowright: "next", n: "next", arrowdown: "next", arrowleft: "previous", p: "previous", arrowup: "previous", r: "repeat", e: "explain", enter: "explain", h: "help", "?": "help", home: "first", end: "last", o: "overview", escape: "stop" };
  if (/^[1-9]$/.test(k)) { goTo(+k - 1); e.preventDefault(); return; }
  if (k === "v") { $("exMic").click(); e.preventDefault(); return; }
  if (map[k]) { exCmd(map[k]); e.preventDefault(); }
});
$("exMic").onclick = () => {
  if (!S.ex) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast("Voice commands need Chrome. Use the keyboard instead.");
  if (S.ex.listening) { S.ex.listening = false; S.ex.rec?.stop(); return; }
  const rec = new SR(); rec.lang = "en-IN"; rec.continuous = true; rec.interimResults = false;
  S.ex.rec = rec; S.ex.listening = true; $("exMic").classList.add("rec"); $("exMic").innerHTML = '<i class="i i-mic"></i>Listening…';
  rec.onresult = (e) => { const t = e.results[e.results.length - 1][0].transcript; $("exHeard").textContent = `“${t.trim()}”`; if (!exCmd(t)) speak("Sorry, say next, previous, repeat or explain."); };
  rec.onerror = (e) => { if (e.error !== "no-speech") toast("Voice: " + e.error); };
  rec.onend = () => { if (S.ex?.listening) { try { rec.start(); } catch {} } else { $("exMic").classList.remove("rec"); $("exMic").innerHTML = '<i class="i i-mic"></i>Voice commands'; } };
  rec.start();
};

function drawExplore(pg, now) {
  if (!S.ex || pg.orig) return;
  const s = L.s;
  S.ex.lms.forEach((lm, i) => {
    const [x, y] = P(pg, lm.x, lm.y), cur = i === S.ex.i;
    if (cur) {
      const k = ((now - (S.ex.t || 0)) % 1400) / 1400;
      ctx.strokeStyle = `rgba(45,91,227,${0.6 * (1 - k)})`; ctx.lineWidth = 0.35 * s; ctx.beginPath(); ctx.arc(x, y, (2 + 4 * k) * s, 0, 7); ctx.stroke();
      ctx.strokeStyle = "#2d5be3"; ctx.lineWidth = 0.3 * s; ctx.beginPath(); ctx.arc(x, y, 2 * s, 0, 7); ctx.stroke();
    }
    const bx = x + 2.4 * s, by = y - 2.4 * s, r = 1.5 * s;
    ctx.fillStyle = cur ? "#2d5be3" : "#17171acc"; ctx.beginPath(); ctx.arc(bx, by, r, 0, 7); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = `600 ${1.7 * s}px "Inter", sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(String(i + 1), bx, by + 0.1 * s); ctx.textAlign = "left";
  });
}

// back to the dashboard (create view); highlighted once embossing is finished
$("backBtn").onclick = () => $("homeBtn").click();
setInterval(() => { const done = S.dots.length > 0 && S.done >= S.dots.length && !S.running; $("backBtn").classList.toggle("ready", done); }, 300);

// going back to the dashboard wipes the sheet in Cyberwave and parks the arm
$("homeBtn").addEventListener("click", () => {
  runId++; S.running = false; S.done = 0; S.pen.x = 50; S.pen.y = 66; S.pen.z = 1;
  if (typeof paperSent !== "undefined") paperSent = -1;
  sendPaper(true);
});

// sheet update mode (live | end | off), remembered across reloads
(function () {
  const btns = document.querySelectorAll(".paperSeg button"), cur = () => localStorage.getItem("tbPaper") || "end";
  const paint = () => btns.forEach((b) => b.classList.toggle("on", b.dataset.paper === cur()));
  btns.forEach((b) => (b.onclick = () => { localStorage.setItem("tbPaper", b.dataset.paper); paint(); }));
  paint();
})();
