// The own-AI chat screen with a stand-in DOM, and its page as served: what BasalMind's page may say to it, and what it ever says back.
import { SELF } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { ASK_BASALMIND, makeChat, parseIn } from "../../panel/chat_view.js";
import { O } from "./helpers.js";

function el(tag, attrs, ...kids) {
  const node = { tag, attrs: attrs || {}, kids: kids.filter(Boolean), append(...more) { this.kids.push(...more); } };
  node.textContent = node.attrs.text || "";
  return node;
}
const all = (n) => [n, ...n.kids.flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.attrs.id === id);
const words = (n) => all(n).map((x) => x.textContent).join(" ");
const TURN = { type: "turn", turn_id: "turn-00000001", payload: "cGF5", signature: "c2ln" };
const SECRET = "zebra stripes";
const gone = Object.assign(new Error("gone"), { gone: true });

// answers: path end -> value or Error, or a function of the call
function screen(answers = {}) {
  const w = { sent: [], calls: [], log: { turns: [], held: null } };
  const api = async (path, opts) => {
    const name = path.split("/").pop();
    w.calls.push(name);
    const a = name in answers ? answers[name] : name === "log" ? w.log : { ok: true };
    const v = typeof a === "function" ? a(w, opts) : a;
    if (v instanceof Error) throw v;
    return v;
  };
  w.chat = makeChat({ el, api, send: (m) => w.sent.push(m), render() {}, isLost: (e) => e.gone === true, footer: () => null, btn: (text, onclick, cls, extra) => el("button", { text, onclick, ...extra }) });
  w.tap = (id) => byId(w.chat.view(), id).attrs.onclick();
  return w;
}
const reply = (w) => { w.log = { turns: [{ seq: 1, role: "user", text: "hello" }, { seq: 2, role: "assistant", text: SECRET }], held: "a".repeat(64) }; return { status: "reply", text: SECRET, ai_line: null }; };

describe("what the page may say", () => {
  it("takes the three messages in their exact shape and nothing else", () => {
    for (const ok of [TURN, { type: "rules", file: "{}" }, { type: "lock" }]) expect(parseIn(ok)).toBe(ok);
    for (const bad of [null, "turn", [], {}, { type: "show" }, { type: "constructor" }, { type: "lock", text: "x" }, { ...TURN, text: "x" }, { ...TURN, turn_id: "x" }, { ...TURN, payload: 1 }, { ...TURN, payload: "x".repeat(45_001) },
      { type: "rules", file: "x".repeat(300_001) }, { type: "turn", payload: "a", signature: "b" }]) expect(parseIn(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(null);
  });
});

describe("a turn", () => {
  it("shows the reply here and tells the page only that it was answered", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    expect(words(w.chat.view())).toContain(SECRET);
    expect(w.sent).toEqual([{ type: "ready", held: null }, { type: "done", turn_id: TURN.turn_id, answered: true, need_bundle: false, held: "a".repeat(64) }]);
  });
  it("gives the page the same answer for every reason the pod could not reply", async () => {
    for (const status of ["refused", "unavailable", "limit", "changed"]) {
      const w = screen({ turn: { status } });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(w.sent[1], status).toEqual({ type: "done", turn_id: TURN.turn_id, answered: false, need_bundle: false, held: null });
    }
    const down = screen({ turn: new Error("net") });
    await down.chat.open();
    await down.chat.turn(TURN);
    expect(down.sent[1].answered).toBe(false);
  });
  it("asks for the bundle again when the pod no longer has it", async () => {
    const w = screen({ turn: { status: "need_bundle" } });
    await w.chat.open();
    await w.chat.turn(TURN);
    expect(w.sent[1]).toMatchObject({ answered: false, need_bundle: true });
  });
  it("shows help lines and a withheld reply here, and the page cannot tell them from a reply", async () => {
    for (const [answer, line] of [[{ status: "safety", lines: ["Call or text 988."] }, "Call or text 988."], [{ status: "blocked", line: "That reply was not shown." }, "That reply was not shown."]]) {
      const w = screen({ turn: answer });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(words(w.chat.view())).toContain(line);
      expect(w.sent[1]).toEqual({ type: "done", turn_id: TURN.turn_id, answered: true, need_bundle: false, held: null });
    }
  });
  it("is BasalMind's while the screen is locked or busy", async () => {
    const w = screen();
    await w.chat.turn(TURN);
    expect(w.calls).toEqual([]);
    expect(w.sent).toEqual([{ type: "done", turn_id: TURN.turn_id, answered: false, need_bundle: false, held: null }]);
    let finish;
    const b = screen({ turn: () => new Promise((yes) => { finish = yes; }) });
    await b.chat.open();
    const first = b.chat.turn(TURN);
    await b.chat.turn({ ...TURN, turn_id: "turn-00000002" });
    finish({ status: "unavailable" });
    await first;
    expect(b.calls.filter((c) => c === "turn").length).toBe(1);
    expect(b.sent.slice(1).map((m) => m.turn_id)).toEqual(["turn-00000002", "turn-00000001"]);
  });
  it("is never answered twice: a saved reply counts as answered even when it cannot be shown", async () => {
    for (const e of [new Error("net"), gone]) {
      let n = 0;
      const w = screen({ turn: { status: "reply", text: SECRET, ai_line: null }, log: (x) => (n++ ? e : x.log) });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(w.sent[1].answered).toBe(true);
    }
  });
});

describe("the controls", () => {
  it("always shows Ask BasalMind instead, and it carries no words", async () => {
    const w = screen({ turn: reply });
    expect(words(w.chat.view())).toContain(ASK_BASALMIND);
    await w.chat.open();
    await w.chat.turn(TURN);
    w.tap("ask-basalmind");
    expect(w.sent.at(-1)).toEqual({ type: "ask_basalmind" });
    expect(JSON.stringify(w.sent)).not.toContain("zebra");
  });
  it("clears the chat only after a second tap", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    w.tap("chat-clear");
    expect(w.calls).not.toContain("clear");
    await w.tap("chat-clear-yes");
    expect(w.calls).toContain("clear");
    expect(words(w.chat.view())).not.toContain(SECRET);
  });
  it("keeps the help lines but nothing of the chat after a lock", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    w.chat.reset();
    expect(words(w.chat.view())).not.toContain(SECRET);
    const h = screen({ turn: { status: "safety", lines: ["Call or text 988."] } });
    await h.chat.open();
    await h.chat.turn(TURN);
    h.chat.reset();
    expect(words(h.chat.helpBox())).toContain("988");
  });
});

describe("the page", () => {
  it("is framed by BasalMind only and loads nothing from outside", async () => {
    const r = await SELF.fetch(`${O}/chat`);
    const html = await r.text();
    const csp = r.headers.get("content-security-policy");
    expect(r.status).toBe(200);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toMatch(/frame-ancestors https:\/\/\S+$/);
    expect(html).toContain('src="/assets/chat.js"');
    expect(html).not.toContain("/assets/panel.js");
    for (const a of ["chat.js", "chat_view.js"]) expect((await SELF.fetch(`${O}/assets/${a}`)).status).toBe(200);
    const js = await (await SELF.fetch(`${O}/assets/chat.js`)).text();
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|localStorage|sessionStorage|document\.cookie|console\./);
    expect(js.match(/postMessage\(/g)).toEqual(["postMessage("]);
    expect(js).toContain("postMessage(m, APP_ORIGIN)");
  });
});
