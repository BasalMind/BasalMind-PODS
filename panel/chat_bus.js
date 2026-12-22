// How the pod's own frames talk to each other (FRAME-CONTRACT.md, L-a). Reply words travel ONLY between the ENGINE frame (/chat) and the BUBBLE frames (/chat/bubble#t=<turn_id>),
// both at this pod's origin: never through BasalMind's page. Transport 1: BroadcastChannel("pod-chat"). Transport 2 (if the channel is missing or silent, for example on an older
// iPhone): the bubble reaches the engine frame as a same-origin sibling (window.parent.frames) and calls the bridge the engine put on its own window. Neither transport has a
// token or an API call in it, and a bubble can only ASK for one turn_id; the engine decides what to hand back.
export const CHANNEL = "pod-chat";
export const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_LINES = 6;
export const MAX_LINE = 12_000;
export const BUBBLE_STEPS = [56, 88, 120, 152, 184, 248, 312, 440];      // = BUBBLE_HEIGHTS in schema/postmessage.js (a test pins both)
export const stepFor = (px) => BUBBLE_STEPS.find((s) => s >= px) || BUBBLE_STEPS[BUBBLE_STEPS.length - 1];
export const KEEP = 200;      // answers kept in the engine's memory (never stored)
const isLines = (a) => Array.isArray(a) && a.length >= 1 && a.length <= MAX_LINES && a.every((x) => typeof x === "string" && x.length >= 1 && x.length <= MAX_LINE);

// What a bubble may be told about one turn. typing = dots; text = the paragraphs (help = a safety line, drawn as an alert); wiped = the person locked the pod.
export function parseState(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const keys = Object.keys(p);
  if (p.state === "typing") return keys.length === 1 ? { state: "typing" } : null;
  if (p.state === "wiped") return keys.length === 1 ? { state: "wiped" } : null;
  if (p.state === "text") return keys.length === 3 && isLines(p.lines) && typeof p.help === "boolean" ? { state: "text", lines: p.lines.slice(), help: p.help } : null;
  return null;
}
// What may travel on the channel. want {t}: a bubble asks. state {t, p}: the engine answers or announces. wipe {}: the engine locked.
export function parseWire(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const keys = Object.keys(m);
  if (m.k === "want") return keys.length === 2 && typeof m.t === "string" && TURN_RE.test(m.t) ? { k: "want", t: m.t } : null;
  if (m.k === "state") { const p = parseState(m.p); return keys.length === 3 && typeof m.t === "string" && TURN_RE.test(m.t) && p ? { k: "state", t: m.t, p } : null; }
  if (m.k === "wipe") return keys.length === 1 ? { k: "wipe" } : null;
  return null;
}

// ENGINE side. publish(t, p) remembers and announces; wipe() forgets everything and tells every bubble.
export function engineBus(win = window) {
  const known = new Map();
  let ch = null;
  try { if (typeof win.BroadcastChannel === "function") ch = new win.BroadcastChannel(CHANNEL); } catch (e) { ch = null; }
  const say = (t, p) => { if (ch) ch.postMessage({ k: "state", t, p }); };
  if (ch) ch.onmessage = (ev) => { const m = parseWire(ev.data); if (m && m.k === "want" && known.has(m.t)) say(m.t, known.get(m.t)); };
  // Fallback 1: a same-origin sibling bubble calls this with its turn_id and a callback (the callback runs in the bubble's own realm).
  win.podChatBridge = (t, cb) => {
    if (typeof t !== "string" || !TURN_RE.test(t) || typeof cb !== "function") return false;
    bridges.add({ t, cb });
    if (known.has(t)) cb(known.get(t));
    return true;
  };
  const bridges = new Set();
  return {
    publish(t, p) {
      const s = parseState(p);
      if (!s || !TURN_RE.test(t)) return;
      known.delete(t);
      known.set(t, s);
      while (known.size > KEEP) known.delete(known.keys().next().value);
      say(t, s);
      for (const b of bridges) if (b.t === t) { try { b.cb(s); } catch (e) { bridges.delete(b); } }
    },
    wipe() {
      known.clear();
      if (ch) ch.postMessage({ k: "wipe" });
      for (const b of bridges) { try { b.cb({ state: "wiped" }); } catch (e) { bridges.delete(b); } }
    },
    has: (t) => known.has(t),
    close() { if (ch) ch.close(); },
  };
}

// BUBBLE side. onState(p) gets a parsed state. Asks the channel at once and again until something arrives; after 1.5 s without an answer it also tries the sibling bridge.
export function bubbleLink(t, onState, win = window) {
  let ch = null, got = false, stopped = false;
  const deliver = (p) => { const s = parseState(p); if (s && !stopped) { got = true; onState(s); } };
  try { if (typeof win.BroadcastChannel === "function") ch = new win.BroadcastChannel(CHANNEL); } catch (e) { ch = null; }
  if (ch) {
    ch.onmessage = (ev) => {
      const m = parseWire(ev.data);
      if (!m) return;
      if (m.k === "state" && m.t === t) deliver(m.p);
      else if (m.k === "wipe") deliver({ state: "wiped" });
    };
  }
  const ask = () => { if (ch) ch.postMessage({ k: "want", t }); };
  const sibling = () => {
    try {
      const frames = win.parent && win.parent !== win ? win.parent.frames : [];
      for (let i = 0; i < frames.length; i++) {
        let bridge = null;
        try { if (frames[i] !== win) bridge = frames[i].podChatBridge; } catch (e) { bridge = null; }      // a cross-origin sibling throws: skip it
        if (typeof bridge === "function" && bridge(t, deliver)) return true;
      }
    } catch (e) { /* none */ }
    return false;
  };
  ask();
  const t1 = setTimeout(() => { if (!got) { sibling(); } }, 1500);
  const t2 = setInterval(() => { if (!got) { ask(); } }, 2000);
  return { stop() { stopped = true; clearTimeout(t1); clearInterval(t2); if (ch) ch.close(); } };
}
