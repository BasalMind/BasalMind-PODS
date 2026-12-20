// Own-AI chat screen (the BasalMind iframe at /chat). BasalMind's page holds the box the person types in: each message goes to BasalMind first, which checks and signs it. The
// page passes the signed turn in here, this pod answers it, and the conversation is shown only here.
// Messages in (chat.js checks the origin and the exact shape): turn, rules, lock. Nothing else.
// Messages out, never with words: ready {held}, done {turn_id, answered, need_bundle, held}, ask_basalmind, state, height. "answered: false" says only "BasalMind should answer
// this one", never why: the reason could come from a marked entry.
import { ALWAYS } from "./journal.js";

export const TURN_TIMEOUT_MS = 40_000;      // longer than the pod's own limit for the model
export const CRISIS_LINE = "If you are thinking about hurting yourself, call or text 988.";
export const AI_NOTE = "This is your own AI, not a person. It can be wrong.";
export const ASK_BASALMIND = "Ask BasalMind instead";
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

// d: { el, btn, render, send, api, isLost, footer }. api(path, opts) rejects on any failure; isLost(e) = the session is gone (the page is locked again already).
export function makeChat(d) {
  const { el, btn } = d;
  let turns = [], held = null, loaded = false, busy = false, clearing = false, notice = null, error = "";

  const post = (path, body, timeout) => d.api(path, { body, auth: true, ...(timeout ? { timeout } : {}) });
  async function load() {
    const r = await d.api("/panel/api/chat/log", { method: "GET", auth: true });
    turns = r.turns;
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
    }
  }

  async function turn(m) {
    if (!loaded || busy) return done(m.turn_id, false);      // one at a time; BasalMind answers the other
    busy = true;
    notice = null;
    error = "";
    d.render();
    let r = null;
    try {
      r = await post("/panel/api/chat/turn", { payload: m.payload, signature: m.signature }, TURN_TIMEOUT_MS);
      if (r.status === "reply") await load();
    } catch (e) {
      if (r && !d.isLost(e)) error = "Your AI answered, but the chat could not be shown. Try again.";      // it is saved in the pod: BasalMind must not answer it too
    }
    busy = false;
    const status = r ? r.status : "unavailable";
    if (status === "reply" && r.ai_line) notice = { kind: "note", lines: [r.ai_line] };
    if (status === "safety") notice = { kind: "help", lines: r.lines };
    if (status === "blocked") notice = { kind: "note", lines: [r.line] };
    d.render();
    done(m.turn_id, ["reply", "safety", "blocked"].includes(status), { need_bundle: status === "need_bundle" });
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
      turns = [];
      notice = null;
      error = "";
    } catch (e) {
      if (d.isLost(e)) return;
      error = "The chat was not cleared. Try again.";
    }
    d.render();
  }

  function view() {
    const list = el("div", { class: "chat-log", id: "chat-log", role: "log", "aria-live": "polite" });
    if (loaded && !turns.length && !notice && !busy) list.append(el("div", { class: "empty", text: "Type your message in the BasalMind chat box. Your own AI answers here." }));
    for (const t of turns) list.append(el("div", { class: "chat-turn " + (t.role === "user" ? "you" : "ai") }, el("span", { class: "sr", text: t.role === "user" ? "You:" : "Your AI:" }), el("p", { class: "chat-text", text: t.text })));
    if (busy) list.append(el("p", { class: "muted", text: "Your AI is answering..." }));
    if (notice) list.append(el("div", { class: notice.kind === "help" ? "journal-help" : "journal-note", role: notice.kind === "help" ? "alert" : null }, ...notice.lines.map((x) => el("p", { text: x }))));
    if (error) list.append(el("p", { class: "error", role: "alert", text: error }));
    const tools = clearing
      ? el("div", { class: "row" }, el("span", { text: "Delete this whole chat from your pod?" }), btn("Delete", clear, "danger", { id: "chat-clear-yes" }), btn("Keep", () => { clearing = false; d.render(); }, "", { id: "chat-clear-no" }))
      : el("div", { class: "row" }, btn(ASK_BASALMIND, () => d.send({ type: "ask_basalmind" }), "", { id: "ask-basalmind" }), turns.length ? btn("Clear chat", () => { clearing = true; d.render(); }, "link", { id: "chat-clear", disabled: busy }) : null);
    return el("div", { class: "panel chat" }, list, tools, el("p", { class: "journal-note", text: AI_NOTE + " " + ALWAYS + " " + CRISIS_LINE }), d.footer());
  }

  return {
    open, turn, rules, view,
    // Session gone or locked: nothing of the conversation stays on this page. Help lines do (a person in trouble keeps them).
    reset() {
      turns = [];
      held = null;
      loaded = busy = clearing = false;
      error = "";
      if (notice && notice.kind !== "help") notice = null;
    },
    helpBox: () => (notice && notice.kind === "help" ? el("div", { class: "journal-help", role: "alert" }, ...notice.lines.map((x) => el("p", { text: x }))) : null),
  };
}
