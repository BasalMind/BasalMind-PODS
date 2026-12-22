// FRAME-CONTRACT.md: the exact members of each own-AI chat message union, and that no message has a text field. A new message type needs a deliberate change here.
import { describe, it, expect } from "vitest";
import { ChatIn, ChatEngineOut, ChatBubbleOut, ENGINE_HEIGHTS, BUBBLE_HEIGHTS, PanelIn, PanelOut, ENGINE_HEIGHTS as EH } from "../../schema/postmessage.js";
import { chatBubbleAttributes, chatEngineAttributes, acceptEngineMessage, acceptBubbleMessage, postToEngine, CHAT_FRAME_SANDBOX } from "../../schema/host.js";

const ORIGIN = "https://pod.example.workers.dev";
const T = "turn-00000001";
const members = (u) => u._zod.def.options.map((o) => o._zod.def.shape);
const kind = (shape) => shape.type._zod.def.values[0];
const types = (u) => members(u).map(kind).sort();
const keys = (u) => Object.fromEntries(members(u).map((sh) => [kind(sh), Object.keys(sh).filter((k) => k !== "type").sort()]));

describe("the closed unions", () => {
  it("into the engine: turn, rules, lock. No clear, no show, no style.", () => {
    expect(types(ChatIn)).toEqual(["lock", "rules", "turn"]);
    for (const bad of [{ type: "clear" }, { type: "style", css: "x" }, { type: "show", facet: "journal" }, { type: "ask_basalmind" }]) expect(ChatIn.safeParse(bad).success).toBe(false);
  });
  it("out of the engine: ready, state, done, height. No ask_basalmind, no words.", () => {
    expect(types(ChatEngineOut)).toEqual(["done", "height", "ready", "state"]);
    expect(ChatEngineOut.safeParse({ type: "ask_basalmind" }).success).toBe(false);
    expect(ChatEngineOut.safeParse({ type: "done", turn_id: T, answered: true, need_bundle: false, held: null, text: "hi" }).success).toBe(false);
  });
  it("out of a bubble: bubble_height only", () => {
    expect(types(ChatBubbleOut)).toEqual(["bubble_height"]);
  });
  it("no message in any of them has a field that could carry words", () => {
    const fields = [ChatIn, ChatEngineOut, ChatBubbleOut].flatMap((u) => Object.entries(keys(u)));
    for (const [type, ks] of fields) {
      if (type === "turn") expect(ks).toEqual(["payload", "signature", "turn_id"]);      // the signed hand-off from BasalMind into the pod: words go IN, never out
      else if (type === "rules") expect(ks).toEqual(["file"]);
      else for (const k of ks) expect(["text", "words", "reply", "content", "lines", "message", "html", "css", "style"]).not.toContain(k);
    }
    expect(keys(ChatEngineOut)).toEqual({ ready: ["held"], state: ["state"], done: ["answered", "held", "need_bundle", "turn_id"], height: ["px"] });
    expect(keys(ChatBubbleOut)).toEqual({ bubble_height: ["px", "turn_id"] });
  });
  it("announces only the contract heights", () => {
    expect(ENGINE_HEIGHTS).toEqual([32, 56]);
    expect(EH).toBe(ENGINE_HEIGHTS);
    expect(BUBBLE_HEIGHTS).toEqual([56, 88, 120, 152, 184, 248, 312, 440]);
    for (const px of [0, 31, 33, 57, 560]) expect(ChatEngineOut.safeParse({ type: "height", px }).success, String(px)).toBe(false);
    for (const px of ENGINE_HEIGHTS) expect(ChatEngineOut.safeParse({ type: "height", px }).success).toBe(true);
    for (const px of [0, 57, 441, 1000]) expect(ChatBubbleOut.safeParse({ type: "bubble_height", turn_id: T, px }).success, String(px)).toBe(false);
    for (const px of BUBBLE_HEIGHTS) expect(ChatBubbleOut.safeParse({ type: "bubble_height", turn_id: T, px }).success).toBe(true);
  });
  it("leaves the panel unions as they were", () => {
    expect(types(PanelIn)).toEqual(["lock", "show", "smart_search_ok"]);
    expect(PanelOut.safeParse({ type: "bubble_height", turn_id: T, px: 56 }).success).toBe(false);
  });
});

describe("the page's side", () => {
  const win = {};
  it("builds the frames with the agreed attributes", () => {
    const e = chatEngineAttributes(ORIGIN);
    expect(e).toMatchObject({ src: `${ORIGIN}/chat`, sandbox: "allow-scripts allow-same-origin", referrerpolicy: "no-referrer", allow: "publickey-credentials-get" });
    const b = chatBubbleAttributes(ORIGIN, T);
    expect(b).toMatchObject({ src: `${ORIGIN}/chat/bubble#t=${T}`, sandbox: CHAT_FRAME_SANDBOX, referrerpolicy: "no-referrer", allow: "" });
    expect(CHAT_FRAME_SANDBOX).not.toMatch(/top-navigation|popups|forms/);
    expect(() => chatBubbleAttributes(ORIGIN, "x/../y")).toThrow();
  });
  it("accepts a message only from the right origin and frame, in the right union", () => {
    const ev = (data, origin = ORIGIN, source = win) => ({ data, origin, source });
    expect(acceptEngineMessage(ev({ type: "state", state: "locked" }), { podOrigin: ORIGIN, frameWindow: win })).toEqual({ type: "state", state: "locked" });
    expect(acceptEngineMessage(ev({ type: "state", state: "locked" }, "https://evil.example"), { podOrigin: ORIGIN, frameWindow: win })).toBe(null);
    expect(acceptEngineMessage(ev({ type: "state", state: "locked" }, ORIGIN, {}), { podOrigin: ORIGIN, frameWindow: win })).toBe(null);
    expect(acceptEngineMessage(ev({ type: "bubble_height", turn_id: T, px: 56 }), { podOrigin: ORIGIN, frameWindow: win })).toBe(null);
    expect(acceptBubbleMessage(ev({ type: "bubble_height", turn_id: T, px: 88 }), { podOrigin: ORIGIN, frameWindow: win })).toEqual({ type: "bubble_height", turn_id: T, px: 88 });
    expect(acceptBubbleMessage(ev({ type: "height", px: 32 }), { podOrigin: ORIGIN, frameWindow: win })).toBe(null);
  });
  it("posts only the three engine messages, to the pod origin", () => {
    const sent = [];
    const fw = { postMessage: (m, o) => sent.push([m, o]) };
    expect(postToEngine(fw, ORIGIN, { type: "lock" })).toBe(true);
    expect(postToEngine(fw, ORIGIN, { type: "clear" })).toBe(false);
    expect(postToEngine(fw, ORIGIN, { type: "turn", turn_id: T, payload: "a", signature: "b", extra: 1 })).toBe(false);
    expect(sent).toEqual([[{ type: "lock" }, ORIGIN]]);
  });
});
