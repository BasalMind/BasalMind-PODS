// Own-AI chat ENGINE (the one-line strip at /chat, FRAME-CONTRACT.md). BasalMind's page holds the box the person types in and draws their message: each message goes to BasalMind
// first, which checks and signs it. The page passes the signed turn in here, this pod answers it, and the reply is drawn ONLY by this pod's own bubble frames (/chat/bubble),
// which get the words from here over chat_bus.js, never through BasalMind's page. This strip draws only the lock line, Clear chat and Lock.
// Messages in (chat.js checks the origin and the exact shape): turn, rules, lock. Nothing else: nothing the page sends can change or delete pod state.
// Messages out, never with words: ready {held}, done {turn_id, answered, need_bundle, held}, state, height. "answered: false" says only "BasalMind should answer
// this one", never why: the reason could come from a marked entry. A turn that arrives while the pod is locked WAITS here for the unlock: BasalMind does not answer it meanwhile.

export const TURN_TIMEOUT_MS = 40_000;      // longer than the pod's own limit for the model
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const isStr = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max;
const SHAPES = {
  turn: (d) => TURN_RE.test(d.turn_id) && isStr(d.payload, 1, 45_000) && isStr(d.signature, 1, 400) && ["type", "turn_id", "payload", "signature"],
  rules: (d) => isStr(d.file, 1, 300_000) && ["type", "file"],
  lock: () => ["type"],
};

export function parseIn(d) {
  if (!d || typeof d !== "object" || Array.isArray(d) || !Object.hasOwn(SHAPES, d.type)) return null;
  const keys = SHAPES[d.type](d);
  return keys && Object.keys(d).length === keys.length && keys.every((k) => Object.hasOwn(d, k)) ? d : null;
}

// d: { el, btn, render, send, api, isLost, bus, unlocked }. api(path, opts) rejects on any failure; isLost(e) = the session is gone (the page is locked again already).
// bus = chat_bus.js engineBus(); unlocked() = the pod holds a session token.
export function makeChat(d) {
  const { el, btn } = d;
  let held = null, loaded = false, busy = false, clearing = false, error = "", pending = null;

  const post = (path, body, timeout) => d.api(path, { body, auth: true, ...(timeout ? { timeout } : {}) });
  async function load() {
    const r = await d.api("/panel/api/chat/log", { method: "GET", auth: true });
    held = r.held;
    loaded = true;
  }
  const done = (id, answered, more) => d.send({ type: "done", turn_id: id, answered, need_bundle: false, held, ...more });

  async function open() {
    try {
      await load();
      error = "";
      d.render();
      d.send({ type: "ready", held });
    } catch (e) {
      if (d.isLost(e)) return;
      error = "Your chat could not be opened. Try again.";
      d.render();
      return;
    }
    if (pending) { const m = pending; pending = null; await run(m); }      // the turn that waited for the unlock
  }

  // A turn from the page. Locked (or the chat not open yet): it waits for the unlock, and the page is told nothing until then. One waits at a time; a second is BasalMind's.
  async function turn(m) {
    if (busy || pending) return done(m.turn_id, false);
    if (!d.unlocked() || !loaded) {
      pending = m;
      d.bus.publish(m.turn_id, { state: "typing" });
      d.render();
      return;
    }
    return run(m);
  }

  async function run(m) {
    busy = true;
    error = "";
    d.bus.publish(m.turn_id, { state: "typing" });
    d.render();
    let r = null;
    try {
      r = await post("/panel/api/chat/turn", { payload: m.payload, signature: m.signature }, TURN_TIMEOUT_MS);
      if (r.status === "reply") await load().catch(() => {});      // refreshes the held hash only
    } catch (e) {
      /* the pod could not answer: BasalMind will */
    }
    busy = false;
    const status = r ? r.status : "unavailable";
    let lines = null, help = false;
    if (status === "reply" && typeof r.text === "string" && r.text) lines = [r.text, ...(r.ai_line ? [r.ai_line] : [])];
    if (status === "safety" && Array.isArray(r.lines) && r.lines.length) { lines = r.lines; help = true; }
    if (status === "blocked" && r.line) lines = [r.line];
    if (lines) d.bus.publish(m.turn_id, { state: "text", lines, help });
    d.render();
    done(m.turn_id, !!lines, { need_bundle: status === "need_bundle" });
  }

  async function rules(m) {
    try {
      await post("/panel/api/chat/rules", { file: m.file });
    } catch (e) {
      /* the pod keeps the rules it has */
    }
  }

  async function clear() {
    clearing = false;
    try {
      await post("/panel/api/chat/clear", {});
      d.bus.wipe();
      error = "";
    } catch (e) {
      if (d.isLost(e)) return;
      error = "The chat was not cleared. Try again.";
    }
    d.render();
  }

  // The unlocked strip: one line, drawn by the pod.
  function strip(lock) {
    if (error) return el("div", { class: "strip" }, el("span", { class: "strip-note error", role: "alert", text: error }), lock);
    if (clearing) return el("div", { class: "strip" }, el("span", { class: "strip-note", text: "Delete this whole chat?" }), btn("Delete", clear, "link danger", { id: "chat-clear-yes" }), btn("Keep", () => { clearing = false; d.render(); }, "link", { id: "chat-clear-no" }));
    return el("div", { class: "strip" }, busy ? el("span", { class: "strip-note", text: "Your AI is answering..." }) : btn("Clear chat", () => { clearing = true; d.render(); }, "link", { id: "chat-clear" }), lock);
  }

  return {
    open, turn, rules, strip, clear,
    waiting: () => pending !== null,
    // Session gone or locked: nothing of the conversation stays here, and every bubble is told to hide its words. A waiting turn goes back to BasalMind only when the pod
    // cannot ever answer it (the page tells the person); here it stays until the person unlocks.
    reset() {
      held = null;
      loaded = busy = clearing = false;
      error = "";
      d.bus.wipe();
      if (pending) d.bus.publish(pending.turn_id, { state: "typing" });      // it still waits for the next unlock
    },
  };
}
