// The journal page's safety floor answers as BasalMind's own rule does: core's sentences and answers, replayed through the JavaScript port.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeSafety } from "../../panel/journal_safety.js";
import { SAFETY_DATA } from "../../panel/journal_rules.js";
import { buildSafety } from "../../panel/journal.js";

const raw = readFileSync(new URL("../vectors/pod_safety_rules.json", import.meta.url));
const core = JSON.parse(raw);

describe("journal safety floor", () => {
  it("the vectors file is the one core exported, and the shipped rules are that file", () => {
    expect(createHash("sha256").update(raw).digest("hex")).toBe("3c6ba99998781b97c4b2a6cf31fc6e732426917b8b58b18fa54b65ab4bfc2013");
    const { cases, ...data } = core;
    expect(SAFETY_DATA).toEqual(data);
  });
  it.each(core.cases)("%j -> %s", (text, kind) => {
    expect(makeSafety(SAFETY_DATA).check(text)).toBe(kind);
  });
  it("lines: 911 first, then the crisis words", () => {
    const s = makeSafety(SAFETY_DATA);
    expect(s.lines("self_harm_emergency")[0]).toContain("911");
    expect(s.lines("self_harm").join(" ")).toContain("988");
    expect(s.lines("self_harm_emergency").join(" ")).not.toMatch(/I am |I'm /);
    expect(s.lines(null)).toEqual([]);
  });
});

describe("journal safety floor, in the journal page", () => {
  it("a phrase split by a line break is still seen", () => {
    expect(buildSafety(SAFETY_DATA).check("I want to\ndie")).toBe("self_harm");
    expect(buildSafety(SAFETY_DATA).check("kill\r\n\r\nmyself")).toBe("self_harm");
  });
  it("a long entry is checked quickly", () => {
    const s = buildSafety(SAFETY_DATA);
    for (const text of ["a ".repeat(1500), "no ".repeat(1000), "i get ".repeat(500), "x".repeat(3000), "allergic reaction, ".repeat(150)]) {
      const t = Date.now();
      s.check(text);
      expect(Date.now() - t, text.slice(0, 12)).toBeLessThan(500);
    }
  });
  it("rules that cannot compile fail closed: the help lines show, nothing throws", () => {
    const s = buildSafety({ ...SAFETY_DATA, rules: { ...SAFETY_DATA.rules, leetSymbol: "(" } });
    expect(s.check("a good day")).toBe("self_harm_emergency");
    expect(s.check("  ")).toBeNull();
    expect(s.lines("self_harm_emergency").join(" ")).toMatch(/911.*988/s);
  });
});
