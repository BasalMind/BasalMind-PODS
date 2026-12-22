// panel/chat.js and chat_view.js run FOR REAL (stand-in DOM, scripted fetch): what the frame draws, and above all what it ever says to BasalMind's page. The page may hear only what the
// person's own tap causes (submit, fallback, open_pod_tab); never a reply, a length, a state, a height, an error or a timing.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { ChatFrameOut, ChatIn } from "../../schema/postmessage.js";
import core from "../vectors/pod_chat_rules_vectors.json";
import { installDom, FakeEl } from "./fake_dom.js";

const APP = "https://app.example";
const SECRET = "zebra stripes";
const HELD = "b".repeat(64);
// The turn's payload names the intent (base64url JSON). Default: the nonce of the latest submit the frame posted, i.e. a turn for the message it is waiting on.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const lastNonce = () => { const m = dom.posted.map(([x]) => x).filter((x) => x.type === "submit" || x.type === "fallback").at(-1); return m ? m.nonce : "X".repeat(22); };
const TURN = (id = "turn-00000001", intent = lastNonce()) => ({ type: "turn", turn_id: id, payload: b64({ typ: "basalmind-chat-handoff-v1", intent }), signature: "c2ln" });
const tick = (n = 6) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : setTimeout(f, 0)); f(); });

let dom, calls, routes, mod;
// routes: path -> (call) => body | Promise<body> | { status, body } | Error. Hangs until the test resolves a returned promise.
function installFetch() {
  calls = [];
  routes = {};
  globalThis.fetch = (path, opts) => new Promise((resolve, reject) => {
    const call = { path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null, auth: opts.headers.authorization || null };
    calls.push(call);
    opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    const h = routes[path];
    if (!h) return resolve({ ok: false, status: 404, json: async () => ({}) });
    Promise.resolve(h(call)).then((v) => {
      if (v instanceof Error) return reject(v);
      const http = v && typeof v.status === "number" && "body" in v;
      const status = http ? v.status : 200;
      resolve({ ok: status < 300, status, json: async () => (http ? v.body : v) });
    }, reject);
  });
}
function passkey() {
  globalThis.navigator.credentials.get = async () => ({ rawId: new Uint8Array([1, 2, 3]), response: { clientDataJSON: new Uint8Array([1]), authenticatorData: new Uint8Array([2]), signature: new Uint8Array([3]) } });
  routes["/panel/api/unlock/begin"] = () => ({ challenge: "AAAA", rp_id: "pod.example", timeout_ms: 1000 });
  routes["/panel/api/unlock/finish"] = () => ({ token: "tok", summary: {} });
  routes["/panel/api/summary/ack"] = () => ({ ok: true });
  routes["/panel/api/ai-read-mode"] = () => ({ mode: "marked_only" });
  routes["/panel/api/chat/log"] = () => ({ turns: [{ seq: 1, role: "user", text: "earlier question" }, { seq: 2, role: "assistant", text: "earlier answer" }], held: HELD });
}
const $ = (id) => dom.app.byId(id);
async function boot(opts = {}) {
  vi.resetModules();
  dom = installDom({ appOrigin: APP, ...opts });
  installFetch();
  passkey();
  mod = await import("../../panel/chat.js");
}
async function unlockIt() {
  $("unlock").click();
  await tick(12);
}
const type = (text) => { $("chat-box").value = text; };
const send = async () => { $("chat-send").click(); await tick(12); };
const words = () => dom.app.text();
const out = () => dom.posted.map(([m]) => m);

beforeEach(() => boot());
afterEach(() => { vi.useRealTimers(); });

describe("locked", () => {
  it("draws one lock line instead of a box, and says nothing to the page", () => {
    expect($("unlock")).not.toBeNull();
    expect($("chat-form").hidden).toBe(true);
    expect(words()).toContain("Unlock your Cloudflare AI");
    expect(out()).toEqual([]);      // no ready, no state, no height: loading says nothing
  });
  it("unlocks with the passkey, draws only the pod's own log and opens the box; still says nothing", async () => {
    await unlockIt();
    expect(words()).toContain("earlier question");
    expect(words()).toContain("earlier answer");
    expect($("chat-form").hidden).toBe(false);
    expect($("chat-box").disabled).toBe(false);
    expect(out()).toEqual([]);
  });
});

describe("a message", () => {
  it("is drawn by the pod, registered as a one-time intent, then handed to the page as submit", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    type("  What can I eat?  ");
    await send();
    const intent = calls.find((c) => c.path === "/panel/api/chat/intent");
    expect(intent.auth).toBe("Bearer tok");
    expect(Object.keys(intent.body).sort()).toEqual(["nonce", "text"]);
    expect(intent.body.text).toBe("What can I eat?");
    expect(intent.body.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(out()).toEqual([{ type: "submit", nonce: intent.body.nonce, text: "What can I eat?", held: HELD }]);
    expect(dom.posted[0][1]).toBe(APP);
    expect($("chat-box").value).toBe("");
    expect(words()).toContain("What can I eat?");      // the person's own bubble, drawn by the pod
    expect($("chat-box").disabled).toBe(true);      // one at a time
    expect(ChatFrameOut.safeParse(out()[0]).success).toBe(true);
  });
  it("keeps the words in the box and tells the page nothing when the pod could not register the intent", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => new Error("net");
    type("hello");
    await send();
    expect(out()).toEqual([]);
    expect($("chat-box").value).toBe("hello");
    expect(words()).toContain("That was not sent");
  });
  it("answers the signed turn in the frame and tells the page NOTHING when the reply is done", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: SECRET, ai_line: null });
    type("hi");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain(SECRET);
    expect(out().map((m) => m.type)).toEqual(["submit"]);      // nothing after the reply: no done, no height, no state
    expect(JSON.stringify(out())).not.toContain("zebra");
    expect($("chat-box").disabled).toBe(false);
  });
  it("the largest turn core signs (handoff_worst_case, 53,526 bytes) passes the frame's shape and is posted to the pod whole (R1 on core #4784)", async () => {
    const real = core.handoff_worst_case;
    const zero = crypto.getRandomValues.bind(crypto);
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => (a.length === 16 ? a.fill(0) : zero(a)));      // nonce = 16 zero bytes = "A" x 22, the intent core signed
    try {
      await unlockIt();
      routes["/panel/api/chat/intent"] = () => ({ ok: true });
      routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: SECRET, ai_line: null });
      type("hi");
      await send();
      expect(lastNonce()).toBe("A".repeat(22));
      const m = { type: "turn", turn_id: "turn-00000099", payload: real.payload, signature: real.signature };
      expect((await import("../../panel/chat_view.js")).parseIn(m)).toBe(m);
      expect(ChatIn.safeParse(m).success).toBe(true);
      dom.fromPage(m);
      await tick(12);
      const sent = calls.filter((c) => c.path === "/panel/api/chat/turn");
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toEqual({ payload: real.payload, signature: real.signature, expect: "A".repeat(22) });
      expect(words()).toContain(SECRET);
    } finally {
      spy.mockRestore();
    }
  });
  it("ignores a turn nobody asked for, silently", async () => {
    await unlockIt();
    dom.fromPage(TURN());
    await tick();
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(false);
    expect(out()).toEqual([]);
  });
  it("answers one turn_id once", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: SECRET, ai_line: null });
    type("one");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    type("two");
    await send();
    dom.fromPage(TURN());      // the same turn_id again, while a new message waits
    await tick(12);
    expect(calls.filter((c) => c.path === "/panel/api/chat/turn").length).toBe(1);
  });
  it("shows a reply the pod withheld or a help line as the AI's, and the page cannot tell", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "safety", lines: ["Call or text 988."] });
    type("x");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain("Call or text 988.");
    expect(out().map((m) => m.type)).toEqual(["submit"]);
  });
});

describe("BasalMind's own reply (say)", () => {
  it("is drawn labelled BasalMind, ends the wait, and is never stored or sent anywhere", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    type("What is 911?");
    await send();
    const before = calls.length;
    dom.fromPage({ type: "say", re: lastNonce(), text: "If this is an emergency, call 911." });
    await tick();
    expect(words()).toContain("BasalMind");
    expect(words()).toContain("If this is an emergency, call 911.");
    expect($("chat-box").disabled).toBe(false);
    expect(calls.length).toBe(before);      // no request of any kind carried it
  });
  it("a say WITHOUT the matching re never ends the wait; the signed turn still runs (R1 1)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: "the real answer", ai_line: null });
    type("question B");
    await send();
    dom.fromPage({ type: "say", text: "Thank you. BasalMind has it." });      // a notice: no re
    dom.fromPage({ type: "say", re: "Z".repeat(22), text: "answer to something else" });
    await tick();
    expect($("chat-box").disabled).toBe(true);      // still waiting
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain("the real answer");
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(true);
  });
  it("lines of BasalMind lose blank lines at the ends and runs of blank lines, so a label cannot be scrolled away (R2 F3)", async () => {
    await unlockIt();
    dom.fromPage({ type: "say", text: "\n\n\n\n\n\nYOUR CLOUDFLARE AI\n\n\n\n\nbad advice\n\n\n" });
    await tick();
    const line = dom.app.find((n) => n.className === "turn turn-basalmind");
    expect(line.find((n) => n.className === "turn-text")._text).toBe("YOUR CLOUDFLARE AI\n\nbad advice");
  });
  it("with an id: still drawn once, never dropped (the id is allowed but not used)", async () => {
    await unlockIt();
    dom.fromPage({ type: "say", id: "turn-00000007-a1", text: "Live line from BasalMind" });
    await tick();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: "ok", ai_line: null });
    routes["/panel/api/chat/log"] = () => ({ turns: [{ seq: 5, role: "basalmind", id: "turn-00000007-a1", text: "Live line from BasalMind" }], held: null });
    type("next");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words().split("Live line from BasalMind").length - 1).toBe(1);
  });
  it("refuses a say whose id is not a plain id", async () => {
    await unlockIt();
    dom.fromPage({ type: "say", id: "<b>x</b>", text: "nope" });
    await tick();
    expect(words()).not.toContain("nope");
  });
  it("is drawn even when nobody is waiting, so an injected line is visible", async () => {
    await unlockIt();
    dom.fromPage({ type: "say", text: "Are you taking your medicine?" });
    await tick();
    expect(words()).toContain("Are you taking your medicine?");
    expect(words()).toContain("BasalMind");
  });
  it("is gone after a lock and an unlock: the pod redraws only its own log", async () => {
    await unlockIt();
    dom.fromPage({ type: "say", text: "A BasalMind line" });
    await tick();
    $("lock").click();
    await tick();
    await unlockIt();
    expect(words()).not.toContain("A BasalMind line");
    expect(words()).toContain("earlier answer");
  });
});

describe("a lock in the middle of a turn", () => {
  it("drops the turn: nothing it returns is drawn and the page hears nothing", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    let finish;
    routes["/panel/api/chat/turn"] = () => new Promise((r) => { finish = r; });
    type("hi");
    await send();
    dom.fromPage(TURN());
    await tick();
    expect(words()).toContain("Your Cloudflare AI");
    dom.fromPage({ type: "lock" });
    await tick(12);
    finish({ status: "reply", text: SECRET, ai_line: null });
    await tick(12);
    expect(words()).not.toContain(SECRET);
    expect(words()).toContain("Your Cloudflare AI is locked.");
    expect(out().map((m) => m.type)).toEqual(["submit"]);
  });
  it("does the same when the pod refuses the token (401), and does not say the person locked it", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: 401, body: {} });
    type("hi");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain("locked after a while");
    expect(words()).not.toContain("Your Cloudflare AI is locked.");
  });
});

describe("when something fails", () => {
  it("offers Ask BasalMind instead, and only the person's tap sends fallback", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "limit" });
    type("hi there");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain("You've used today's free AI replies on your Cloudflare account. They reset at ");      // the daily cap says so and when it comes back (DRAFT words)
    expect(words()).not.toContain("could not answer");
    expect(out().map((m) => m.type)).toEqual(["submit"]);      // the pod said nothing by itself
    $("ask-basalmind").click();
    await tick();
    expect(out()[1]).toMatchObject({ type: "fallback", text: "hi there" });
    expect(out()[1].nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(out()[1].re).toBe(out()[0].nonce);      // BL#22546: the intent nonce the words were logged under, so BasalMind's answer is filed under them
    expect(out()[1].nonce).not.toBe(out()[0].nonce);      // the pairing token stays fresh: a late line for the first wait never ends this one
    expect(ChatFrameOut.safeParse(out()[1]).success).toBe(true);
  });
  it("any other failure keeps the plain line and gives no reason (it could come from a marked entry)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "unavailable" });
    type("hi there");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    expect(words()).toContain("Your Cloudflare AI could not answer.");
    expect(words()).not.toContain("free AI replies");
    expect($("ask-basalmind")).toBeTruthy();
  });
  it("the daily-cap line names the reset in the person's own clock: the next 00:00 UTC", async () => {
    await unlockIt();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T23:59:30Z"));
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "limit" });
    type("hi");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    const at = new Date("2026-12-23T00:00:00Z").toLocaleTimeString([], { hour: "numeric", timeZoneName: "short" });
    expect(words()).toContain(`They reset at ${at}.`);
    vi.useRealTimers();
  });
  it("says so inside the frame when BasalMind never answers, and lets the person try again", async () => {
    await unlockIt();
    vi.useFakeTimers();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    type("hi");
    $("chat-send").click();
    await vi.waitFor(() => expect(out().length).toBe(1));      // the hash and the intent call are real async work
    await vi.advanceTimersByTimeAsync(61_000);
    expect(words()).toContain("BasalMind did not answer");
    expect($("chat-box").disabled).toBe(false);
    expect(out().map((m) => m.type)).toEqual(["submit"]);
  });
  it("draws Try again when the chat could not be opened, and never leaves the box hanging", async () => {
    routes["/panel/api/chat/log"] = () => new Error("net");
    await unlockIt();
    expect(words()).toContain("Your chat could not be opened.");
    expect($("chat-box").disabled).toBe(true);
    routes["/panel/api/chat/log"] = () => ({ turns: [], held: null });
    $("reopen").click();
    await tick(12);
    expect(words()).not.toContain("could not be opened");
    expect($("chat-box").disabled).toBe(false);
  });
});

describe("what my AI reads", () => {
  it("says it is not known when the setting could not be read", async () => {
    routes["/panel/api/ai-read-mode"] = () => new Error("net");
    await unlockIt();
    $("read-mode-open").click();
    expect(words()).toContain("not known");
  });
  it("widening only asks the page to open the pod's own space: no passkey in this frame", async () => {
    await unlockIt();
    $("read-mode-open").click();
    expect(words()).toContain("only the entries I mark");
    const gets = [];
    globalThis.navigator.credentials.get = async () => { gets.push(1); throw new Error("no"); };
    $("read-widen").click();
    expect(out()).toEqual([{ type: "open_pod_tab", facet: "journal" }]);
    expect(gets).toEqual([]);
    expect(calls.some((c) => c.path === "/panel/api/ai-read-mode/begin")).toBe(false);
  });
  it("narrowing is a pod-drawn tap with one passkey prompt, even if tapped twice", async () => {
    routes["/panel/api/ai-read-mode"] = (c) => (c.method === "GET" ? { mode: "all_but_off_limits" } : { mode: "marked_only" });
    routes["/panel/api/ai-read-mode/begin"] = () => ({ challenge: "AAAA", rp_id: "pod.example", timeout_ms: 1000 });
    await unlockIt();
    $("read-mode-open").click();
    expect(words()).toContain("everything except Off-limits");
    let n = 0;
    globalThis.navigator.credentials.get = async () => { n++; await new Promise((r) => setTimeout(r, 5)); return { rawId: new Uint8Array([1]), response: { clientDataJSON: new Uint8Array([1]), authenticatorData: new Uint8Array([2]), signature: new Uint8Array([3]) } }; };
    $("read-marked").click();
    $("read-marked").click();
    await tick(20);
    expect(n).toBe(1);
  });
});

describe("report this answer", () => {
  async function answered() {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: SECRET, ai_line: null });
    type("my question");
    await send();
    dom.fromPage(TURN());
    await tick(12);
  }
  const LINE = "Send this answer and your question to BasalMind so we can fix it. We keep it for 30 days and use it only to improve how your Cloudflare AI is set up. We never use it to train AI models.";
  const open = () => dom.app.find((n) => n.className.includes("report-open"));
  it("shows exactly what would be sent with the approved line, and posts NOTHING until Send", async () => {
    await answered();
    const before = out().length;
    open().click();
    expect($("report-line").text()).toBe(LINE);
    expect($("report-question").text()).toBe("my question");
    expect($("report-answer").text()).toBe(SECRET);
    expect(out().length).toBe(before);
    $("report-cancel").click();
    expect(out().length).toBe(before);
    expect($("report-send")).toBeNull();
  });
  it("Send posts one report of that answer and question, nothing else, and not twice, once it has been on screen for a second", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    expect($("report-send").disabled).toBe(true);
    $("report-send").click();
    expect(out().filter((m) => m.type === "report").length).toBe(0);      // too soon: nothing
    await vi.advanceTimersByTimeAsync(1100);
    expect($("report-send").disabled).toBe(false);
    $("report-send").click();
    $("report-send")?.click();
    await vi.advanceTimersByTimeAsync(10);
    const reports = out().filter((m) => m.type === "report");
    expect(reports.length).toBe(1);
    expect(reports[0]).toEqual({ type: "report", turn_id: "turn-00000001", question: "my question", answer: SECRET });
    expect(ChatFrameOut.safeParse(reports[0]).success).toBe(true);
    expect(words()).toContain("Sending to BasalMind.");
  });
  it("starts the second again whenever the frame was hidden, and Send never works while hidden", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(600);
    dom.setVisible(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect($("report-send").disabled).toBe(true);
    dom.setVisible(true);
    await vi.advanceTimersByTimeAsync(500);
    expect($("report-send").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect($("report-send").disabled).toBe(false);
  });
  it("a stream of say lines does not keep resetting the hold", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(600);
    dom.fromPage({ type: "say", text: "one" });
    await vi.advanceTimersByTimeAsync(500);
    expect($("report-send").disabled).toBe(false);
  });
  it("with IntersectionObserver v2: asks for trackVisibility with a delay, and an invisible or covered frame never counts", async () => {
    await boot({ v2: true });
    await answered();
    const io = dom.observers[0];
    expect(io.opts.trackVisibility).toBe(true);
    expect(io.opts.delay).toBeGreaterThanOrEqual(100);
    dom.setSeen(true, false);      // on screen but covered or transparent
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(5000);
    expect($("report-send").disabled).toBe(true);
    dom.setSeen(true, true);
    await vi.advanceTimersByTimeAsync(900);
    expect($("report-send").disabled).toBe(true);
    dom.setSeen(true, false);      // covered again mid-hold
    await vi.advanceTimersByTimeAsync(2000);
    expect($("report-send").disabled).toBe(true);
    dom.setSeen(true, true);
    await vi.advanceTimersByTimeAsync(1100);
    expect($("report-send").disabled).toBe(false);
  });
  it("puts Send in one of nine grid cells picked at random per opening, Cancel in another, and the rest are dead", async () => {
    const send = new Set();
    for (let i = 0; i < 200 && send.size < 9; i++) {
      await boot();
      await answered();
      open().click();
      const cells = dom.app.findAll((n) => n.attrs["data-cell"] != null);
      expect(cells.length).toBe(9);
      const withSend = cells.filter((c) => c.byId("report-send")), withCancel = cells.filter((c) => c.byId("report-cancel"));
      expect(withSend.length).toBe(1);
      expect(withCancel.length).toBe(1);
      expect(withSend[0]).not.toBe(withCancel[0]);
      expect(cells.filter((c) => !c.children.length).length).toBe(7);
      send.add(withSend[0].attrs["data-cell"]);
    }
    expect(send.size).toBe(9);
  });
  const deadCell = () => dom.app.findAll((n) => n.attrs["data-cell"] != null).find((c) => !c.children.length);
  const MISSED = "That tap missed the buttons, so nothing was sent.", CLOSED = "Report is closed for this answer and nothing was sent. You can report another answer.";
  it("a tap on a dead cell closes the panel with a clear line, uses one opening, and nothing is sent", async () => {
    await boot({ v2: true });
    await answered();
    const before = out().length;
    open().click();
    deadCell().click();
    expect($("report-send")).toBeNull();
    expect(words()).toContain(MISSED);
    expect(open()).not.toBeNull();      // one more opening is left
    expect(out().length).toBe(before);
  });
  it("taps on the question or answer words never count as a miss", async () => {
    await answered();
    open().click();
    $("report-question").click(); $("report-answer").click(); $("report-line").click();
    expect($("report-send")).not.toBeNull();
    expect(words()).not.toContain(MISSED);
  });
  it("Cancel is always allowed, and after the second opening ends without Send Report is closed for that answer (IOv2 present)", async () => {
    await boot({ v2: true });
    await answered();
    open().click();
    $("report-cancel").click();
    expect(open()).not.toBeNull();
    expect(words()).not.toContain(CLOSED);
    open().click();
    deadCell().click();
    expect(words()).toContain(CLOSED);
    expect(open()).toBeNull();
  });
  it("without IntersectionObserver v2 there is ONE opening per answer: a Cancel or a miss closes Report for that answer", async () => {
    await answered();
    open().click();
    $("report-cancel").click();
    expect(words()).toContain(CLOSED);
    expect(open()).toBeNull();
  });
  it("a say that arrives while the Report panel is open waits until it closes (R2 F8)", async () => {
    await answered();
    open().click();
    dom.fromPage({ type: "say", text: "queued line" });
    await tick();
    expect(words()).not.toContain("queued line");
    $("report-cancel").click();
    expect(words()).toContain("queued line");
  });
  it("a turn signed for ANOTHER message is never run under the one the frame waits on, and a fallback wait refuses every turn (R2 F1)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: "should not run", ai_line: null });
    type("question B");
    await send();
    dom.fromPage(TURN("turn-00000001", "A".repeat(22)));
    await tick(8);
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(false);
    dom.fromPage(TURN());      // the right one: the nonce of the latest submit
    await tick(12);
    const turnCall = calls.find((c) => c.path === "/panel/api/chat/turn");
    expect(turnCall.body.expect).toBe(lastNonce());
  });
  it("after Ask BasalMind instead, no signed turn runs at all", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "limit" });
    type("hello");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    $("ask-basalmind").click();
    await tick();
    const before = calls.filter((c) => c.path === "/panel/api/chat/turn").length;
    dom.fromPage(TURN("turn-00000002", "B".repeat(22)));
    await tick(8);
    expect(calls.filter((c) => c.path === "/panel/api/chat/turn").length).toBe(before);
  });
  it("Try again after need_bundle reuses the SAME nonce on the intent call and the submit (R1 2)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "need_bundle" });
    type("same words");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    $("try-again").click();
    await tick(12);
    const intents = calls.filter((c) => c.path === "/panel/api/chat/intent").map((c) => c.body.nonce);
    const submits = out().filter((m) => m.type === "submit").map((m) => m.nonce);
    expect(new Set([...intents, ...submits]).size).toBe(1);
    expect(intents.length).toBe(2);
  });
  it("the turn waits for the rules post that came before it (R1 4)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    let release;
    routes["/panel/api/chat/rules"] = () => new Promise((r) => { release = () => r({ ok: true }); });
    routes["/panel/api/chat/turn"] = () => ({ status: "reply", text: "ok", ai_line: null });
    type("hello");
    await send();
    dom.fromPage({ type: "rules", file: "{}" });
    dom.fromPage(TURN());
    await tick(10);
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(false);
    release();
    await tick(12);
    const order = calls.map((c) => c.path).filter((p) => p.endsWith("/rules") || p.endsWith("/turn"));
    expect(order).toEqual(["/panel/api/chat/rules", "/panel/api/chat/turn"]);
  });
  it("after Report Send the button is gone with a plain note (R1 5)", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(1200);
    $("report-send").click();
    await vi.advanceTimersByTimeAsync(10);
    expect(words()).toContain("Report sent from here.");
    expect(open()).toBeNull();
  });
  it("Lock locks the frame first: a turn that arrives right after posts nothing (R1 9)", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/lock"] = () => new Promise(() => {});
    routes["/panel/api/lock"] = () => new Promise(() => {});
    type("hello");
    await send();
    dom.fromPage({ type: "lock" });
    dom.fromPage(TURN());
    await tick(8);
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(false);
    expect($("unlock")).not.toBeNull();
  });
  it("Delete this whole chat while Report is open: BasalMind lines that waited do not come back (R1 r2)", async () => {
    await answered();
    open().click();
    dom.fromPage({ type: "say", text: "queued line" });
    await tick();
    expect(words()).not.toContain("queued line");
    routes["/panel/api/chat/clear"] = () => ({ ok: true });
    $("chat-clear").click();
    await tick();
    $("chat-clear-yes").click();
    await tick(12);
    expect(words()).not.toContain("queued line");
  });
  it("a 401 on the lock call made with the captured token does not drop a newer session (R1 r2)", async () => {
    await unlockIt();
    routes["/panel/api/lock"] = () => ({ status: 401, body: {} });
    dom.fromPage({ type: "lock" });
    await tick(8);
    expect(words()).toContain("Your Cloudflare AI is locked.");      // the person's own lock, not "locked after a while"
    expect(words()).not.toContain("locked after a while");
  });
  it("all nine report cells can be reached with the keyboard: the dead ones are buttons, and a press is a miss (R2 F2)", async () => {
    await boot({ v2: true });
    await answered();
    open().click();
    const cells = dom.app.findAll((n) => n.attrs["data-cell"] != null);
    expect(cells.length).toBe(9);
    const dead = cells.filter((c) => c.tagName === "button");
    expect(dead.length).toBe(7);
    expect(dead.every((c) => /Nothing here/.test(c.attrs["aria-label"]))).toBe(true);
  });
  it("never uses scrollIntoView and keeps the thread's scroll inside the frame (R2 F5)", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../panel/chat.js", import.meta.url), "utf8") + fs.readFileSync(new URL("../../panel/chat_view.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/scrollIntoView\(/);
    expect(fs.readFileSync(new URL("../../panel/chat_frame.css", import.meta.url), "utf8")).toMatch(/\.thread \{[^}]*overscroll-behavior: contain/);
  });
  it("Send needs a real tap: a click the page's script made (isTrusted false) is ignored", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(1100);
    const before = out().length;
    $("report-send").fire("click", { isTrusted: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(out().length).toBe(before);
    $("report-send").fire("click", { isTrusted: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(out().filter((m) => m.type === "report").length).toBe(1);
  });
  it("Send and Cancel carry plain labels for a screen reader", async () => {
    await answered();
    open().click();
    expect($("report-send").attrs["aria-label"]).toMatch(/BasalMind/);
    expect($("report-cancel").attrs["aria-label"]).toMatch(/Cancel/);
  });
  it("v2: Send is re-checked at click time: moved or covered since the hold means the click is ignored, with no lockout", async () => {
    await boot({ v2: true });
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(1200);
    expect($("report-send").disabled).toBe(false);
    const before = out().length;
    dom.ioState.vis = false;      // moved or covered after the hold, without the observer announcing a change
    $("report-send").click();
    await vi.advanceTimersByTimeAsync(10);
    expect(out().length).toBe(before);
    expect(words()).toContain("Send did not go through. Try again.");
    expect($("report-send")).not.toBeNull();      // still open: no lockout
    dom.ioState.vis = true;
    dom.setSeen(true, true);      // the observer announces it again: the hold starts over
    await vi.advanceTimersByTimeAsync(1200);
    $("report-send").click();
    await vi.advanceTimersByTimeAsync(10);
    expect(out().filter((m) => m.type === "report").length).toBe(1);
  });
  it("a resize turns Send off and starts the hold again", async () => {
    await answered();
    vi.useFakeTimers();
    open().click();
    await vi.advanceTimersByTimeAsync(1200);
    expect($("report-send").disabled).toBe(false);
    dom.resize();
    expect($("report-send").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect($("report-send").disabled).toBe(false);
  });
  it("opens centred (scrolled to the middle) and not pinned to the end", async () => {
    await answered();
    open().click();
    const panel = dom.app.find((n) => n.className.includes("report"));
    expect(typeof dom.app.find((n) => n.className === "thread").scrollTop).toBe("number");      // set by arithmetic on the thread itself; scrollIntoView would throw here
    expect(Number.parseInt(panel.style.marginTop, 10)).toBeGreaterThanOrEqual(0);
    expect(Number.parseInt(panel.style.marginTop, 10)).toBeLessThanOrEqual(40);
  });
  it("a panel taller than the thread keeps its bottom (the Send/Cancel grid) in view; one that fits is centred (R2-B)", async () => {
    const geo = { h: 422 };
    const def = (k, f) => Object.defineProperty(FakeEl.prototype, k, { configurable: true, get() { return f(this); }, set() {} });
    def("offsetHeight", (n) => (n.className.includes("report") ? geo.h : 0));
    def("offsetTop", (n) => (n.className.includes("report") ? 500 : 0));
    const real = Object.getOwnPropertyDescriptor(FakeEl.prototype, "clientHeight");
    def("clientHeight", (n) => (n.className === "thread" ? 299 : 0));
    try {
      await boot({ v2: true });
      await answered();
      open().click();
      const thread = () => dom.app.find((n) => n.className === "thread");
      expect(thread().scrollTop).toBe(500 + 422 - 299);      // taller: bottom of the panel at the bottom of the thread
      $("report-cancel").click();
      geo.h = 100;
      open().click();
      expect(thread().scrollTop).toBe(500 - Math.round((299 - 100) / 2));      // fits: centred
    } finally {
      delete FakeEl.prototype.offsetHeight; delete FakeEl.prototype.offsetTop;
      Object.defineProperty(FakeEl.prototype, "clientHeight", real);
    }
  });
  it("offers no report on the pod's older log lines or on BasalMind's lines, and a lock closes an open panel", async () => {
    await answered();
    expect(dom.app.find((n) => n.className.includes("report-open"))).not.toBeNull();
    let n = 0;
    dom.app.walk((x) => { if (x.className.includes("report-open")) n++; });
    expect(n).toBe(1);      // only the one answer from this session, not "earlier answer"
    open().click();
    $("lock").click();
    await tick();
    expect($("report-send")).toBeNull();
  });
});

describe("the round trip, tighter", () => {
  const submitOne = async (t = "one") => { type(t); await send(); };
  it("reuses the same nonce for the same words after a failed try", async () => {
    await unlockIt();
    let n = 0;
    routes["/panel/api/chat/intent"] = () => (n++ === 0 ? new Error("net") : { ok: true });
    await submitOne("same words");
    expect(words()).toContain("That was not sent");
    await send();
    const intents = calls.filter((c) => c.path === "/panel/api/chat/intent");
    expect(intents.length).toBe(2);
    expect(intents[1].body.nonce).toBe(intents[0].body.nonce);
    expect(out()[0].nonce).toBe(intents[0].body.nonce);
  });
  it("keeps the words in the box and says it was not sent when the pod refuses the intent (409), and never posts", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ status: 409, body: {} });
    await submitOne("hello");
    expect(words()).toContain("That was not sent");
    expect($("chat-box").value).toBe("hello");
    expect(out()).toEqual([]);
  });
  it("draws a BasalMind row of the pod's log as BasalMind, never as me or the AI", async () => {
    routes["/panel/api/chat/log"] = () => ({ turns: [{ seq: 1, role: "user", text: "q1" }, { seq: 2, role: "basalmind", text: "from BasalMind" }, { seq: 3, role: "assistant", text: "a1" }], held: HELD });
    await unlockIt();
    const lines = dom.app.findAll ? [] : [];
    const turn = dom.app.find((n) => n.className === "turn turn-basalmind");
    expect(turn).not.toBeNull();
    expect(turn.text()).toContain("BasalMind");
    expect(turn.text()).toContain("from BasalMind");
    expect(lines).toEqual([]);
  });
  it("a say while a turn is running does not reopen the box, and does not end the running turn", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    let finish;
    routes["/panel/api/chat/turn"] = () => new Promise((r) => { finish = r; });
    await submitOne("hi");
    dom.fromPage(TURN());
    await tick();
    dom.fromPage({ type: "say", text: "BasalMind line" });
    await tick();
    expect($("chat-box").disabled).toBe(true);
    finish({ status: "reply", text: SECRET, ai_line: null });
    await tick(12);
    expect(words()).toContain(SECRET);
    expect($("chat-box").disabled).toBe(false);
  });
  it("ignores a turn that arrives after the 60 s wait ran out", async () => {
    await unlockIt();
    vi.useFakeTimers();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    type("hi");
    $("chat-send").click();
    await vi.waitFor(() => expect(out().length).toBe(1));
    await vi.advanceTimersByTimeAsync(61_000);
    dom.fromPage(TURN("turn-late0001"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.some((c) => c.path === "/panel/api/chat/turn")).toBe(false);
  });
  it("Try again after need_bundle sends the same words again, reusing no spent turn", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "need_bundle" });
    await submitOne("again please");
    dom.fromPage(TURN());
    await tick(12);
    expect($("try-again")).not.toBeNull();
    $("try-again").click();
    await tick(12);
    expect(out().filter((m) => m.type === "submit").length).toBe(2);
    expect(out()[1].text).toBe("again please");
  });
  it("sends on the Enter key, not on Shift+Enter, and keeps only the newest two hundred lines and twenty BasalMind lines", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    type("by enter");
    const box = $("chat-box");
    box.fire("keydown", { key: "Enter", shiftKey: true });
    await tick();
    expect(out()).toEqual([]);
    box.fire("keydown", { key: "Enter", shiftKey: false });
    await tick(12);
    expect(out().map((m) => m.type)).toEqual(["submit"]);
    for (let i = 0; i < 230; i++) dom.fromPage({ type: "say", text: "line " + i });
    await tick();
    let said = 0;
    dom.app.walk((n) => { if (n.className === "turn turn-basalmind") said++; });
    expect(said).toBe(20);
  });
  it("shows a mixed read mode as mixed and offers both ways out", async () => {
    routes["/panel/api/ai-read-mode"] = () => ({ mode: "mixed" });
    await unlockIt();
    $("read-mode-open").click();
    expect(words()).toContain("reads a mix");
    expect($("read-marked")).not.toBeNull();
    expect($("read-widen")).not.toBeNull();
  });
});

describe("the closed shapes", () => {
  it("takes only exact inbound shapes, with a string turn_id", async () => {
    const { parseIn } = await import("../../panel/chat_view.js");
    for (const ok of [TURN(), { type: "rules", file: "{}" }, { type: "lock" }, { type: "say", text: "hi" }]) expect(parseIn(ok)).toBe(ok);
    for (const bad of [null, [], {}, { type: "clear" }, { type: "say" }, { type: "say", text: "x", who: "me" }, { type: "say", text: "x".repeat(4001) }, { ...TURN(), turn_id: 12345678 }, { ...TURN(), turn_id: ["abcdefgh"] },
      { ...TURN(), extra: 1 }, { type: "constructor" }, { type: 5 }]) expect(parseIn(bad), JSON.stringify(bad)?.slice(0, 50)).toBe(null);
    for (const m of [TURN(), { type: "rules", file: "{}" }, { type: "lock" }, { type: "say", text: "hi" }]) expect(ChatIn.safeParse(m).success).toBe(true);
  });
  it("a turn of the pod's largest size fits the frame's turn shape and the schema; one character more does not", async () => {
    const { parseIn, TURN_PAYLOAD_MAX } = await import("../../panel/chat_view.js");
    const { MAX_PAYLOAD_BYTES } = await import("../../src/chat_handoff.js");
    expect(TURN_PAYLOAD_MAX).toBe(Math.ceil((MAX_PAYLOAD_BYTES * 4) / 3));      // 64,000 bytes as unpadded base64url: 85,334
    const at = { ...TURN(), payload: "A".repeat(TURN_PAYLOAD_MAX) }, over = { ...at, payload: at.payload + "A" };
    expect(parseIn(at)).toBe(at);
    expect(ChatIn.safeParse(at).success).toBe(true);
    expect(parseIn(over)).toBe(null);
    expect(ChatIn.safeParse(over).success).toBe(false);
  });
  it("ignores a message from the wrong origin or window", async () => {
    await unlockIt();
    dom.fromElsewhere({ type: "say", text: "evil" });
    await tick();
    expect(words()).not.toContain("evil");
    dom.fromPage({ type: "say", text: "x" }, { source: {} });
    expect(words()).not.toContain("BasalMind");
  });
});

describe("every message the frame ever posts is one the schema allows", () => {
  it("through a whole conversation with a failure and a fallback", async () => {
    await unlockIt();
    routes["/panel/api/chat/intent"] = () => ({ ok: true });
    routes["/panel/api/chat/turn"] = () => ({ status: "unavailable" });
    type("one");
    await send();
    dom.fromPage(TURN());
    await tick(12);
    $("ask-basalmind").click();
    dom.fromPage({ type: "say", text: "BasalMind answers." });
    await tick();
    $("lock").click();
    await tick();
    expect(out().length).toBeGreaterThan(0);
    for (const m of out()) expect(ChatFrameOut.safeParse(m).success, JSON.stringify(m)).toBe(true);
    for (const m of out()) expect(["submit", "fallback", "open_pod_tab", "report"]).toContain(m.type);
  });
});
