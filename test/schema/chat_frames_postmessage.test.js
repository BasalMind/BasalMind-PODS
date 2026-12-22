// FRAME-CONTRACT.md v2: the exact members of each own-AI chat message union. The frame may send BasalMind's page only what the person's own tap causes; no member carries a reply,
// a size, a state or a timing. A new message type needs a deliberate change here.
import { describe, it, expect } from "vitest";
import { ChatIn, ChatFrameOut, SAY_MAX, TEXT_MAX, REPORT_ANSWER_MAX } from "../../schema/postmessage.js";
import { chatFrameAttributes, readModeTopLevelUrl, acceptChatMessage, postToChat, CHAT_FRAME_SANDBOX } from "../../schema/host.js";

const ORIGIN = "https://pod.example.workers.dev";
const T = "turn-00000001";
const NONCE = "A".repeat(22);
const members = (u) => u._zod.def.options.map((o) => o._zod.def.shape);
const kind = (shape) => shape.type._zod.def.values[0];
const types = (u) => members(u).map(kind).sort();
const keys = (u) => Object.fromEntries(members(u).map((sh) => [kind(sh), Object.keys(sh).filter((k) => k !== "type").sort()]));

describe("the closed unions", () => {
  it("into the frame: turn, rules, lock, say. No clear, no show, no style, no line as the person.", () => {
    expect(types(ChatIn)).toEqual(["lock", "rules", "say", "turn"]);
    for (const bad of [{ type: "clear" }, { type: "style", css: "x" }, { type: "show", facet: "journal" }, { type: "say", who: "me", text: "x" }, { type: "say", text: "" }, { type: "say", text: "x".repeat(SAY_MAX + 1) }]) expect(ChatIn.safeParse(bad).success).toBe(false);
    expect(ChatIn.safeParse({ type: "say", text: "hi" }).success).toBe(true);
    expect(ChatIn.safeParse({ type: "say", id: "turn-00000001-a1", text: "hi" }).success).toBe(true);
    expect(ChatIn.safeParse({ type: "say", id: "a b", text: "hi" }).success).toBe(false);
    expect(ChatIn.safeParse({ type: "say", re: "N".repeat(22), text: "hi" }).success).toBe(true);
    expect(ChatIn.safeParse({ type: "say", re: "short", text: "hi" }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "fallback", text: "hi" }).success).toBe(false);      // the fallback carries its pairing token
    expect(keys(ChatIn)).toEqual({ turn: ["payload", "signature", "turn_id"], rules: ["file"], lock: [], say: ["id", "re", "text"] });
  });
  it("out of the frame: submit, fallback, open_pod_tab, report only. No done, no ready, no state, no height, no error.", () => {
    expect(types(ChatFrameOut)).toEqual(["fallback", "open_pod_tab", "report", "submit"]);
    expect(keys(ChatFrameOut)).toEqual({ submit: ["held", "nonce", "text"], fallback: ["nonce", "re", "text"], open_pod_tab: ["facet"], report: ["answer", "question", "turn_id"] });
    for (const bad of [{ type: "done", turn_id: T, answered: true }, { type: "height", px: 32 }, { type: "bubble_height", px: 56, turn_id: T }, { type: "state", state: "locked" }, { type: "ready", held: null }, { type: "error" }]) expect(ChatFrameOut.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it("the only words that can leave are the ones the person typed (bounded), and nothing else carries any field with a reply", () => {
    expect(ChatFrameOut.safeParse({ type: "submit", nonce: NONCE, text: "hi", held: null }).success).toBe(true);
    expect(ChatFrameOut.safeParse({ type: "submit", nonce: NONCE, text: "x".repeat(TEXT_MAX + 1), held: null }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "submit", nonce: "short", text: "hi", held: null }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "submit", nonce: NONCE, text: "hi", held: null, extra: 1 }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "fallback", text: "hi", nonce: "N".repeat(22), reason: "quota" }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "fallback", text: "hi", nonce: "N".repeat(22), re: "R".repeat(22) }).success).toBe(true);      // BL#22546
    expect(ChatFrameOut.safeParse({ type: "fallback", text: "hi", nonce: "N".repeat(22), re: "short" }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "open_pod_tab", facet: "journal", mode: "all_but_off_limits" }).success).toBe(false);
    expect(ChatFrameOut.safeParse({ type: "open_pod_tab", facet: "https://evil.example" }).success).toBe(false);
  });
});

describe("report", () => {
  it("is one answer and one question, bounded", () => {
    const ok = { type: "report", turn_id: T, question: "q", answer: "a" };
    expect(ChatFrameOut.safeParse(ok).success).toBe(true);
    for (const bad of [{ ...ok, answer: "x".repeat(REPORT_ANSWER_MAX + 1) }, { ...ok, question: "x".repeat(TEXT_MAX + 1) }, { ...ok, answers: [] }, { ...ok, all: true }, { type: "report", turn_id: T, question: "q" }]) expect(ChatFrameOut.safeParse(bad).success).toBe(false);
  });
});

describe("the host helpers", () => {
  it("one frame at the pod origin, sandboxed without forms, popups or navigation", () => {
    const a = chatFrameAttributes(ORIGIN);
    expect(a.src).toBe(`${ORIGIN}/chat`);
    expect(a.sandbox).toBe(CHAT_FRAME_SANDBOX);
    expect(CHAT_FRAME_SANDBOX).toBe("allow-scripts allow-same-origin");
  });
  it("widening opens the pod's own space at the top level, pod origins only", () => {
    expect(readModeTopLevelUrl(ORIGIN)).toBe(`${ORIGIN}/open/journal`);
    expect(() => readModeTopLevelUrl("https://evil.example")).toThrow();
  });
  it("accepts a message only from the pod origin AND the frame window", () => {
    const w = {};
    const msg = { type: "open_pod_tab", facet: "journal" };
    expect(acceptChatMessage({ origin: ORIGIN, source: w, data: msg }, { podOrigin: ORIGIN, frameWindow: w })).toEqual(msg);
    expect(acceptChatMessage({ origin: "https://evil.example", source: w, data: msg }, { podOrigin: ORIGIN, frameWindow: w })).toBe(null);
    expect(acceptChatMessage({ origin: ORIGIN, source: {}, data: msg }, { podOrigin: ORIGIN, frameWindow: w })).toBe(null);
    expect(acceptChatMessage({ origin: ORIGIN, source: w, data: { type: "done", turn_id: T, answered: true } }, { podOrigin: ORIGIN, frameWindow: w })).toBe(null);
  });
  it("posts only a known shape, with the pod origin as target", () => {
    const sent = [];
    const w = { postMessage: (m, o) => sent.push([m, o]) };
    expect(postToChat(w, ORIGIN, { type: "lock" })).toBe(true);
    expect(postToChat(w, ORIGIN, { type: "clear" })).toBe(false);
    expect(postToChat(w, ORIGIN, { type: "say", who: "me", text: "x" })).toBe(false);
    expect(sent).toEqual([[{ type: "lock" }, ORIGIN]]);
  });
});
