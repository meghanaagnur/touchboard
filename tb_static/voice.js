/* Hands-free voice mode: a blind user can make a page, hear progress and explore it without the screen.
   Uses the browser's speech recognition and speech synthesis. No extra AI calls: "make" reuses the normal
   one-call page pipeline, everything else is local. Loaded after app.js and features.js. */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const V = { on: false, rec: null, await: null, quietUntil: 0, seenDots: null, half: null, readyFor: null };

// keep our own speech from being heard as commands
const _speak = speak, _toast = toast;
speak = function (text, interrupt = true) { V.quietUntil = Date.now() + 800; _speak(text, interrupt); };
toast = function (t, ms) { _toast(t, ms); if (V.on && t && !/^Listening/.test(t)) _speak(t, false); };
setInterval(() => { if (speechSynthesis.speaking) V.quietUntil = Date.now() + 700; }, 100);
const busy = () => speechSynthesis.speaking || Date.now() < V.quietUntil;

const HELP_HOME = "To make a route map, say: make a map, then describe the route. To learn a diagram, say: explain, and a topic, for example explain a lever. Say stop listening to turn voice off.";
const HELP_STUDIO = "Say explore to go through the landmarks, then next, previous, repeat or explain. Say describe for an overview, key to hear the symbol key, directions for the steps, beginner, intermediate or detailed to change the detail, emboss again, or new page.";
const help = () => ($("studio").hidden ? HELP_HOME : HELP_STUDIO);

function makeFrom(mode, text, preset) {
  text = (text || "").trim();
  if (!text && !preset) {
    V.await = mode;
    speak(mode === "travel" ? "Okay. Describe the route, from where you start to where you want to go." : "Okay. Which topic or diagram?");
    return;
  }
  V.await = null;
  if (!$("studio").hidden) $("homeBtn").click();
  setMode(mode); clearImage();
  if (mode === "travel") {
    if (preset) document.querySelector("[data-route=station]").click();
    else { $("route").value = text; delete $("route").dataset.preset; }
  } else $("topic").value = text;
  speak(mode === "travel" ? "Making your route map. This takes a few seconds." : `Making a tactile diagram of ${text}. This takes a few seconds.`);
  $("makeBtn").click();
}

function level(n) { document.querySelector(`.seg.lvl button[data-level="${n}"]`).click(); }

function handle(raw) {
  const c = raw.toLowerCase().replace(/[.?!,]/g, " ").replace(/\s+/g, " ").trim();
  if (!c) return;
  $("vbHeard").textContent = `“${raw.trim()}”`;
  if (/^(stop talking|quiet|be quiet|silence|shh)/.test(c)) return speechSynthesis.cancel();
  if (/^(stop listening|voice off|turn off voice|turn voice off)/.test(c)) return setVoice(false);
  if (/^(help|what can i say|commands|options)\b/.test(c)) return speak(help());
  if (/^(cancel|never mind|nevermind)\b/.test(c)) { V.await = null; return speak("Cancelled."); }

  if ($("makeBtn").disabled) return speak("Still working on your page. One moment.");
  let m;
  if (/^(station route|pune station|platform 3)\b/.test(c)) return makeFrom("travel", "", "station");
  // answer to "describe the route" / "which topic"
  if (V.await) { const mode = V.await; return makeFrom(mode, c.replace(/^(it'?s |the route is |from )/, (m) => (m === "from " ? "from " : ""))); }

  if ((m = c.match(/^(?:make |create |draw )?(?:me )?(?:a |an )?(?:tactile )?(?:route )?map\b(?: of| for| to)?\s*(.*)$/))) return makeFrom("travel", m[1]);
  if ((m = c.match(/^(?:route|directions to|directions from)\s+(.+)$/))) return makeFrom("travel", m[1]);
  if ((m = c.match(/^(?:explain|teach me|teach|show me|learn|make (?:a )?diagram of|diagram of|draw)\s+(?:about\s+)?(?:a |an |the )?(.+)$/)) && !/^(this|it|that|again|more)$/.test(m[1])) return makeFrom("learn", m[1]);
  if (/^(explain|make a diagram|diagram|learn)$/.test(c) && $("studio").hidden) return makeFrom("learn", "");

  if ($("studio").hidden) return speak("Sorry, I didn't catch that. Say make a map, or explain and a topic. Say help for more.");

  // ---- studio ----
  if (/^(new page|go back|back|dashboard|home|start over|make another)\b/.test(c)) { $("backBtn").click(); return speak("Back to the start. " + HELP_HOME); }
  if (/^(beginner|simpler|simple|easier|less detail)\b/.test(c)) return level(1);
  if (/^(intermediate|medium|normal)\b/.test(c)) return level(2);
  if (/^(detailed|more detail|full detail|advanced)\b/.test(c)) return level(3);
  if (/^(emboss again|re ?emboss|print again|again from the start)\b/.test(c)) { $("embossBtn").click(); return speak("Embossing again."); }
  if (/^(how long|progress|status|are you done)\b/.test(c)) return speak(S.done >= S.dots.length ? "Embossing is finished." : `${Math.round((S.done / S.dots.length) * 100)} percent done. ${$("eta").textContent}.`);
  if (/^(describe|overview|summary|what is this|what's this|read the description)\b/.test(c)) return speak(S.page.description.join(" "));
  if (/^(read the key|the key|key|legend|what do the symbols mean|symbols)\b/.test(c)) return speak(keySpeech());
  if (/^(directions|steps|read the steps|route steps)\b/.test(c)) return speak(S.page.steps?.length ? S.page.steps.map((s, i) => `Step ${i + 1}. ${s}`).join(" ") : "This page has no directions.");
  if (!S.ex && /^(explain|tell me more|what is it)$/.test(c)) return speak(S.page.description.join(" "));
  if (/^(explore|start exploring|landmarks|let me explore)\b/.test(c) || (!S.ex && /^(next|first|start)\b/.test(c))) { if (!S.ex) startExplore(); return; }
  if (S.ex && exCmd(c.replace(/^(explain|tell me more)\s+(this|it|that)$/, "explain"))) return;
  speak("Sorry, I didn't catch that. Say help to hear what you can say.");
}

function setVoice(on) {
  if (on && !SR) return _toast("Voice mode needs Chrome or Edge.");
  V.on = on;
  $("talkBtn").classList.toggle("on", on);
  $("talkBtn").innerHTML = on ? '<i class="i i-mic"></i>Listening' : '<i class="i i-mic"></i>Talk';
  $("voiceBar").hidden = !on;
  if (on) {
    startRec();
    speak("Voice mode on. " + help());
  } else {
    const r = V.rec; V.rec = null; try { r?.stop(); } catch {}
    V.await = null; _speak("Voice mode off.");
  }
}
function startRec() {
  const rec = new SR(); rec.lang = "en-IN"; rec.continuous = true; rec.interimResults = true;
  rec.onresult = (e) => {
    const r = e.results[e.results.length - 1], t = r[0].transcript;
    if (!r.isFinal) { if (!busy()) $("vbHeard").textContent = t + "…"; return; }
    if (busy() && !/^\s*(stop|quiet|shh)/i.test(t)) return; // ignore our own voice
    handle(t);
  };
  rec.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { setVoice(false); _toast("Microphone access was blocked. Allow it in the address bar."); } };
  rec.onend = () => { if (V.on && V.rec === rec) setTimeout(() => { try { rec.start(); } catch {} }, 150); };
  V.rec = rec;
  try { rec.start(); } catch {}
}

// narrate embossing: start, halfway, done
setInterval(() => {
  if (!V.on || $("studio").hidden || !S.dots.length) return;
  if (S.dots !== V.seenDots) {
    V.seenDots = S.dots; V.half = null; V.readyFor = null; V.started = null;
  }
  if (S.running && V.started !== S.dots && S.done < S.dots.length) { V.started = S.dots; speak(`Embossing now. ${$("eta").textContent}.`, false); }
  const pct = S.done / S.dots.length;
  if (S.running && pct >= 0.5 && V.half !== S.dots) { V.half = S.dots; speak("Halfway there.", false); }
  if (!S.running && pct >= 1 && V.readyFor !== S.dots) {
    V.readyFor = S.dots;
    const n = landmarks().length, kind = S.mode === "travel" ? "Your route map" : `The ${S.page.title} diagram`;
    speak(`${kind} is ready. ${n} landmark${n === 1 ? "" : "s"}, ${LEVEL_NAMES[S.level].toLowerCase()} level. Say explore to go through it, describe for an overview, or new page.`, false);
  }
}, 250);

// one microphone at a time: explore's own mic defers to voice mode
const _exMic = $("exMic").onclick;
$("exMic").onclick = () => (V.on ? speak("Voice mode is already listening. Say next, repeat or explain.") : _exMic());

$("talkBtn").onclick = () => setVoice(!V.on);
addEventListener("keydown", (e) => {
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  if (e.code === "Space" && !["input", "textarea", "button", "select"].includes(tag)) { e.preventDefault(); setVoice(!V.on); }
  if (e.altKey && e.key.toLowerCase() === "v") { e.preventDefault(); setVoice(!V.on); }
});
