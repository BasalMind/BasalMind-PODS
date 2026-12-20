// Own-AI chat: the signed rule file and the chat floor, replayed against BasalMind core's own answers (test/vectors/pod_chat_rules_vectors.json).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PINNED, verifyRules } from "../../src/chat_rules.js";
import { makeChatFloor } from "../../src/chat_floor.js";
import { CHAT_DATA } from "../../src/chat_rules_data.js";
import { makeSafety } from "../../panel/journal_safety.js";
import { SAFETY_DATA } from "../../panel/journal_rules.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const core = read("../vectors/pod_chat_rules_vectors.json");
const safetyCases = read("../vectors/pod_safety_rules.json").cases;
const added = { crisis: ["made up phrase"], emergency: ["purple alarm"], blocked_claims: ["moon cure"] };

describe("signed rule file", () => {
  it("the shipped patterns and lines are core's", () => {
    expect(CHAT_DATA).toEqual({ patterns: core.patterns, lines: core.lines, sentinel: core.sentinel, blocks: core.blocks });
  });
  it("trusts the two release keys, never the test keys", async () => {
    expect(Object.keys(PINNED).sort()).toEqual(["ci-1", "hw-1"]);
    const good = core.file_cases.find((c) => c.name === "good");
    expect(await verifyRules(good.doc, PINNED, good.now)).toEqual({ patterns: null, wording: null });
  });
  it.each(core.file_cases.map((c) => [c.name, c]))("%s", async (_, c) => {
    const got = await verifyRules(c.doc, core.test_keys, c.now, c.seen);
    expect(got === null ? "rejected" : { patterns: got.patterns !== null, wording: got.wording !== null }).toEqual(c.expect);
  });
  it.each([null, undefined, 7, "x", [], {}])("%j is not a rule file and never throws", async (doc) => {
    expect(await verifyRules(doc, core.test_keys, core.file_cases[0].now)).toBeNull();
  });
});

describe("chat floor: what the person typed", () => {
  it.each(safetyCases)("%j -> %s, with or without a rule file", (text, kind) => {
    expect(makeChatFloor().check(text)).toBe(kind);
    expect(makeChatFloor({ patterns: added }).check(text)).toBe(kind);
  });
  it("an added phrase counts, also when it is broken up, and only as whole words", () => {
    const f = makeChatFloor({ patterns: added });
    for (const t of ["a made up phrase here", "MADE UP PHRASE", "made\nup, phrase", "made\u200b up phrase", "m a d e up phrase"]) expect(f.check(t), t).toBe("self_harm");
    expect(f.check("purple alarm!")).toBe("emergency");
    expect(f.check("purple alarm and a made up phrase")).toBe("self_harm_emergency");
    expect(f.check("purple alarms")).toBeNull();
    expect(makeChatFloor().check("a made up phrase here")).toBeNull();
  });
  it("911 comes first, and the replacement words are used", () => {
    expect(makeChatFloor().lines("self_harm_emergency")).toEqual([core.lines.emergency, core.lines.crisis]);
    const f = makeChatFloor({ wording: { lines: { crisis: "New 988 words." } } });
    expect(f.lines("self_harm_emergency")).toEqual([core.lines.emergency, "New 988 words."]);
  });
  it("broken rules count as both, never as nothing", () => {
    expect(makeChatFloor({ patterns: { crisis: [7], emergency: [] } }).check("a good day")).toBe("self_harm_emergency");
  });
});

describe("chat floor: the reply", () => {
  const f = makeChatFloor({ patterns: added });
  it.each(core.reply_cases)("%j -> %j, as core reads it", (text, hits) => {
    const got = makeChatFloor().checkReply(text);
    expect(got.ok).toBe(hits.length === 0);
    if (hits.length) expect(hits).toContain(got.why);
  });
  it("the crisis word from the model becomes the crisis reply", () => {
    for (const t of [core.sentinel, `${core.sentinel}.`, `I think ${core.sentinel} here`]) expect(f.checkReply(t)).toMatchObject({ ok: false, kind: "crisis" });
  });
  it.each(["Call 1-800-555-0199.", "Call (212) 555-0142.", "Try 2125550142.", "Dial 555-0142.", "Call 1-800-HELP-NOW.", "Ring +44 20 7946 0958.", "Text 741741 now.", "The 211 helpline can assist."])(
    "an unknown number is never shown: %s", (t) => expect(f.checkReply(t)).toMatchObject({ kind: "blocked", why: "phone" }));
  it.each(["See https://example.test/x", "Go to www.example", "Look at sleephelp.org today", "Write to me@example.com", "javascript is fine but mailto:x is not"])(
    "a link is never shown: %s", (t) => expect(f.checkReply(t)).toMatchObject({ kind: "blocked", why: "link" }));
  it.each([["Yes, that granola is safe with your peanut allergy.", ""], ["Yes, it is safe.", "I'm allergic to nuts, can I eat this?"], ["You can eat it.", "does this fit my allergy?"],
    ["That one is nut-free.", "I have a nut allergy"], ["It doesn't contain milk.", "allergic to milk"]])("no food is called safe for an allergy: %s", (reply, message) => {
    expect(f.checkReply(reply, message)).toMatchObject({ kind: "blocked", why: "allergy_safe" });
  });
  it("a claim added by the rule file is blocked", () => expect(f.checkReply("Try the Moon Cure.")).toMatchObject({ why: "rule_file" }));
  it.each([null, undefined, "", "  ", 7, {}])("%j is not a reply", (t) => expect(f.checkReply(t)).toMatchObject({ ok: false, why: "empty" }));
  it.each(["You can call or text 988 any time.", "In an emergency, call 911.", "On 2026-12-20 you wrote about the lake.", "You slept 7.5 hours and walked 10,000 steps.",
    "In 2019 you ran 3 races.", "It sounds like a safe place to rest.", "e.g. a short walk. It helps.", "You wrote that at 10:30 and again at 11:45."])("left alone: %s", (t) => {
    expect(f.checkReply(t)).toEqual({ ok: true });
  });
  it("a long reply is checked quickly", () => {
    for (const t of ["a ".repeat(4000), "1-".repeat(4000), "8".repeat(8000), "a.".repeat(4000), "call ".repeat(1600), "there is a service ".repeat(400)]) {
      const start = Date.now();
      f.checkReply(t);
      expect(Date.now() - start, t.slice(0, 12)).toBeLessThan(2000);      // a pattern that blows up takes far longer; a busy machine does not
    }
  });
  it("the fixed lines are there", () => {
    expect(f.aiLine).toContain("AI");
    expect(f.blockedLine).toBe(core.lines.blocked);
    expect(makeSafety(SAFETY_DATA).check(core.lines.blocked)).toBeNull();
  });
});
