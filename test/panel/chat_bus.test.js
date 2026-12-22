// The pod's own frame-to-frame channel for own-AI replies (panel/chat_bus.js): strict shapes, the engine remembers and answers, a bubble asks for one turn only, the sibling
// fallback keeps the words inside the pod, and a wipe hides them.
import { describe, it, expect } from "vitest";
import { engineBus, bubbleLink, parseState, parseWire, stepFor, BUBBLE_STEPS, MAX_LINES } from "../../panel/chat_bus.js";
import { BUBBLE_HEIGHTS } from "../../schema/postmessage.js";

const T = "turn-00000001";
const TEXT = { state: "text", lines: ["zebra stripes"], help: false };

// A tiny BroadcastChannel: every instance of a name hears every other instance (not itself).
function world() {
  const chans = [];
  class BC {
    constructor(name) { this.name = name; chans.push(this); this.closed = false; }
    postMessage(data) { for (const c of chans) if (c !== this && c.name === this.name && !c.closed && c.onmessage) queueMicrotask(() => c.onmessage({ data: structuredClone(data) })); }
    close() { this.closed = true; }
  }
  return { BroadcastChannel: BC };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("shapes", () => {
  it("takes only the exact state shapes", () => {
    expect(parseState({ state: "typing" })).toEqual({ state: "typing" });
    expect(parseState(TEXT)).toEqual(TEXT);
    expect(parseState({ state: "wiped" })).toEqual({ state: "wiped" });
    for (const bad of [null, [], {}, { state: "typing", x: 1 }, { state: "text", lines: [], help: false }, { state: "text", lines: ["a"] }, { state: "text", lines: ["a"], help: "no" }, { state: "text", lines: [1], help: false },
      { state: "text", lines: new Array(MAX_LINES + 1).fill("a"), help: false }, { state: "text", lines: ["a".repeat(12_001)], help: false }, { state: "html", lines: ["a"], help: false }]) expect(parseState(bad)).toBe(null);
  });
  it("takes only want, state and wipe on the wire", () => {
    expect(parseWire({ k: "want", t: T })).toEqual({ k: "want", t: T });
    expect(parseWire({ k: "state", t: T, p: TEXT })).toEqual({ k: "state", t: T, p: TEXT });
    expect(parseWire({ k: "wipe" })).toEqual({ k: "wipe" });
    for (const bad of [null, {}, { k: "want" }, { k: "want", t: "x" }, { k: "want", t: T, extra: 1 }, { k: "state", t: T }, { k: "state", t: T, p: { state: "bogus" } }, { k: "wipe", x: 1 }, { k: "token", t: T }]) expect(parseWire(bad)).toBe(null);
  });
  it("uses the same height steps as the contract", () => {
    expect(BUBBLE_STEPS).toEqual(BUBBLE_HEIGHTS);
    expect([0, 56, 57, 88, 300, 440, 441, 5000].map(stepFor)).toEqual([56, 56, 88, 88, 312, 440, 440, 440]);
  });
});

describe("the channel", () => {
  it("answers a bubble that asks, and tells it when the reply arrives later", async () => {
    const w = world();
    const eng = engineBus(w);
    const got = [];
    const link = bubbleLink(T, (s) => got.push(s), w);
    await tick();
    expect(got).toEqual([]);      // the engine knows nothing yet
    eng.publish(T, { state: "typing" });
    eng.publish(T, TEXT);
    await tick();
    expect(got).toEqual([{ state: "typing" }, TEXT]);
    link.stop();
    const late = [];
    const link2 = bubbleLink(T, (s) => late.push(s), w);      // a bubble that loads after the reply
    await tick();
    expect(late).toEqual([TEXT]);
    link2.stop();
  });
  it("gives a bubble only its own turn, and ignores a message that does not parse", async () => {
    const w = world();
    const eng = engineBus(w);
    const got = [];
    const link = bubbleLink(T, (s) => got.push(s), w);
    eng.publish("turn-00000002", TEXT);
    new w.BroadcastChannel("pod-chat").postMessage({ k: "state", t: T, p: { state: "text", lines: ["x"], help: false, token: "abc" } });
    await tick();
    expect(got).toEqual([]);
    link.stop();
  });
  it("wipes: every bubble hides, and a new bubble is told nothing", async () => {
    const w = world();
    const eng = engineBus(w);
    eng.publish(T, TEXT);
    const got = [];
    const link = bubbleLink(T, (s) => got.push(s), w);
    await tick();
    eng.wipe();
    await tick();
    expect(got.at(-1)).toEqual({ state: "wiped" });
    expect(eng.has(T)).toBe(false);
    link.stop();
  });
  it("keeps only the last 200 answers", () => {
    const eng = engineBus(world());
    for (let i = 0; i < 205; i++) eng.publish("turn-" + String(i).padStart(8, "0"), { state: "typing" });
    expect(eng.has("turn-00000000")).toBe(false);
    expect(eng.has("turn-00000204")).toBe(true);
  });
});

describe("the sibling fallback", () => {
  it("serves one turn to a same-origin sibling bubble, never through the parent", async () => {
    const engineWin = {};      // no BroadcastChannel here: the fallback is the only way
    const eng = engineBus(engineWin);
    eng.publish(T, TEXT);
    const bubbleWin = { parent: { frames: [engineWin] } };
    bubbleWin.parent.frames[1] = bubbleWin;
    const got = [];
    const link = bubbleLink(T, (s) => got.push(s), bubbleWin);
    await new Promise((r) => setTimeout(r, 1600));
    expect(got).toEqual([TEXT]);
    expect(engineWin.podChatBridge("x", () => {})).toBe(false);      // not a turn id
    expect(engineWin.podChatBridge(T, "no")).toBe(false);      // not a function
    link.stop();
  });
  it("skips a cross-origin sibling that throws on access", async () => {
    const hostile = { get podChatBridge() { throw new Error("SecurityError"); } };
    const bubbleWin = { parent: { frames: [hostile] } };
    const got = [];
    const link = bubbleLink(T, (s) => got.push(s), bubbleWin);
    await new Promise((r) => setTimeout(r, 1600));
    expect(got).toEqual([]);
    link.stop();
  });
});
