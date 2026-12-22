// The own-AI chat ENGINE strip with a stand-in DOM, and its pages as served: what BasalMind's page may say to it, what it ever says back, and that the reply words go only to the
// pod's own bubble frames (chat_bus.js), never in a message to the page.
import { SELF } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { makeChat, parseIn } from "../../panel/chat_view.js";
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
const A64 = "a".repeat(64);

// answers: path end -> value or Error, or a function of the call. `locked` = no session token yet.
function screen(answers = {}, { locked = false } = {}) {
  const w = { sent: [], calls: [], published: [], wipes: 0, locked, log: { turns: [], held: null } };
  const api = async (path, opts) => {
    const name = path.split("/").pop();
    w.calls.push(name);
    const a = name in answers ? answers[name] : name === "log" ? w.log : { ok: true };
    const v = typeof a === "function" ? a(w, opts) : a;
    if (v instanceof Error) throw v;
    return v;
  };
  const bus = { publish: (t, p) => w.published.push([t, p]), wipe: () => { w.wipes++; }, has: () => false };
  w.chat = makeChat({ el, api, bus, unlocked: () => !w.locked, send: (m) => w.sent.push(m), render() {}, isLost: (e) => e.gone === true, btn: (text, onclick, cls, extra) => el("button", { text, onclick, ...extra }) });
  w.tap = (id) => byId(w.chat.strip(null), id).attrs.onclick();
  return w;
}
const reply = (w) => { w.log = { turns: [], held: A64 }; return { status: "reply", text: SECRET, ai_line: null }; };

describe("what the page may say", () => {
  it("takes the three messages in their exact shape and nothing else", () => {
    for (const ok of [TURN, { type: "rules", file: "{}" }, { type: "lock" }]) expect(parseIn(ok)).toBe(ok);
    for (const bad of [null, "turn", [], {}, { type: "show" }, { type: "clear" }, { type: "constructor" }, { type: "lock", text: "x" }, { ...TURN, text: "x" }, { ...TURN, turn_id: "x" }, { ...TURN, payload: 1 }, { ...TURN, payload: "x".repeat(45_001) },
      { type: "rules", file: "x".repeat(300_001) }, { type: "turn", payload: "a", signature: "b" }]) expect(parseIn(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(null);
  });
});

describe("a turn", () => {
  it("gives the reply to the bubble frames and tells the page only that it was answered", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    expect(w.published).toEqual([[TURN.turn_id, { state: "typing" }], [TURN.turn_id, { state: "text", lines: [SECRET], help: false }]]);
    expect(w.sent).toEqual([{ type: "ready", held: null }, { type: "done", turn_id: TURN.turn_id, answered: true, need_bundle: false, held: A64 }]);
    expect(JSON.stringify(w.sent)).not.toContain("zebra");
    expect(words(w.chat.strip(null))).not.toContain(SECRET);      // the strip never draws the reply either
  });
  it("adds the pod's own line under the reply", async () => {
    const w = screen({ turn: { status: "reply", text: SECRET, ai_line: "Meals can help with that." } });
    await w.chat.open();
    await w.chat.turn(TURN);
    expect(w.published.at(-1)[1]).toEqual({ state: "text", lines: [SECRET, "Meals can help with that."], help: false });
  });
  it("gives the page the same answer for every reason the pod could not reply, and no bubble words", async () => {
    for (const status of ["refused", "unavailable", "limit", "changed"]) {
      const w = screen({ turn: { status } });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(w.sent[1], status).toEqual({ type: "done", turn_id: TURN.turn_id, answered: false, need_bundle: false, held: null });
      expect(w.published.some(([, p]) => p.state === "text"), status).toBe(false);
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
  it("shows help lines and a withheld reply in the bubble, and the page cannot tell them from a reply", async () => {
    for (const [answer, lines, help] of [[{ status: "safety", lines: ["Call or text 988."] }, ["Call or text 988."], true], [{ status: "blocked", line: "That reply was not shown." }, ["That reply was not shown."], false]]) {
      const w = screen({ turn: answer });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(w.published.at(-1)[1]).toEqual({ state: "text", lines, help });
      expect(w.sent[1]).toEqual({ type: "done", turn_id: TURN.turn_id, answered: true, need_bundle: false, held: null });
    }
  });
  it("is BasalMind's while a turn is already running or waiting", async () => {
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
  it("is never answered twice: a saved reply counts as answered even when the hash refresh fails", async () => {
    for (const e of [new Error("net"), gone]) {
      let n = 0;
      const w = screen({ turn: { status: "reply", text: SECRET, ai_line: null }, log: (x) => (n++ ? e : x.log) });
      await w.chat.open();
      await w.chat.turn(TURN);
      expect(w.sent[1].answered).toBe(true);
    }
  });
});

describe("a locked pod", () => {
  it("holds the turn for the unlock: the page hears nothing and BasalMind does not answer it", async () => {
    const w = screen({ turn: reply }, { locked: true });
    await w.chat.turn(TURN);
    expect(w.calls).toEqual([]);
    expect(w.sent).toEqual([]);      // no done: the page keeps waiting
    expect(w.published).toEqual([[TURN.turn_id, { state: "typing" }]]);
    expect(w.chat.waiting()).toBe(true);
    w.locked = false;
    await w.chat.open();      // the unlock
    expect(w.calls).toContain("turn");
    expect(w.sent.map((m) => m.type)).toEqual(["ready", "done"]);
    expect(w.sent[1]).toMatchObject({ turn_id: TURN.turn_id, answered: true });
    expect(w.chat.waiting()).toBe(false);
  });
  it("sends a second turn back to BasalMind while one waits", async () => {
    const w = screen({}, { locked: true });
    await w.chat.turn(TURN);
    await w.chat.turn({ ...TURN, turn_id: "turn-00000002" });
    expect(w.sent).toEqual([{ type: "done", turn_id: "turn-00000002", answered: false, need_bundle: false, held: null }]);
  });
  it("keeps a waiting turn waiting after a lock, and wipes every bubble", async () => {
    const w = screen({ turn: reply }, { locked: true });
    await w.chat.turn(TURN);
    w.chat.reset();
    expect(w.wipes).toBe(1);
    expect(w.published.at(-1)).toEqual([TURN.turn_id, { state: "typing" }]);
    expect(w.chat.waiting()).toBe(true);
  });
});

describe("the controls", () => {
  it("has no Ask BasalMind instead", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    expect(words(w.chat.strip(null))).not.toContain("Ask BasalMind");
    expect(byId(w.chat.strip(null), "ask-basalmind")).toBeUndefined();
  });
  it("clears the chat only after a second tap, and tells every bubble to hide", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    w.tap("chat-clear");
    expect(w.calls).not.toContain("clear");
    await w.tap("chat-clear-yes");
    expect(w.calls).toContain("clear");
    expect(w.wipes).toBe(1);
  });
  it("wipes every bubble on a lock and keeps nothing of the chat", async () => {
    const w = screen({ turn: reply });
    await w.chat.open();
    await w.chat.turn(TURN);
    w.chat.reset();
    expect(w.wipes).toBe(1);
    expect(words(w.chat.strip(null))).not.toContain(SECRET);
  });
});

describe("the pages", () => {
  it("serves the strip framed by BasalMind only, with nothing from outside", async () => {
    const r = await SELF.fetch(`${O}/chat`);
    const html = await r.text();
    const csp = r.headers.get("content-security-policy");
    expect(r.status).toBe(200);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toMatch(/frame-ancestors https:\/\/\S+$/);
    expect(html).toContain('src="/assets/chat.js"');
    expect(html).toContain('href="/assets/chat_frame.css"');
    expect(html).not.toContain("/assets/panel.js");
    for (const a of ["chat.js", "chat_view.js", "chat_bus.js", "chat_bubble.js", "chat_frame.css"]) expect((await SELF.fetch(`${O}/assets/${a}`)).status).toBe(200);
    const js = await (await SELF.fetch(`${O}/assets/chat.js`)).text();
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|localStorage|sessionStorage|document\.cookie|console\./);
    expect(js.match(/postMessage\(/g)).toEqual(["postMessage("]);
    expect(js).toContain("postMessage(m, APP_ORIGIN)");
  });
  it("serves the bubble page framed by BasalMind only, and the bubble script has no storage, no fetch, no cookie and one postMessage to the app", async () => {
    const r = await SELF.fetch(`${O}/chat/bubble`);
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toMatch(/frame-ancestors https:\/\/\S+$/);
    expect(html).toContain('src="/assets/chat_bubble.js"');
    const js = await (await SELF.fetch(`${O}/assets/chat_bubble.js`)).text();
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|localStorage|sessionStorage|document\.cookie|fetch\(|XMLHttpRequest|navigator\.credentials|console\./);
    expect(js.match(/postMessage\(/g)).toEqual(["postMessage("]);
    expect(js).toContain("postMessage(m, APP_ORIGIN)");
  });
  it("styles the frames with their own fixed sheet that keeps color-scheme normal and sets no runtime theme", async () => {
    const css = await (await SELF.fetch(`${O}/assets/chat_frame.css`)).text();
    expect(css).not.toMatch(/(^|[^-])color-scheme:\s*(dark|light)/);
    expect(css).not.toContain("@import");
    expect(css).toContain(".bub");
  });
});
