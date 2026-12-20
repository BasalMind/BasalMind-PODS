// The journal page's safety floor answers as BasalMind's own rule does: core's sentences and answers, replayed through the JavaScript port.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeSafety } from "../../panel/journal_safety.js";
import { SAFETY_DATA } from "../../panel/journal_rules.js";

const raw = readFileSync(new URL("../vectors/pod_safety_rules.json", import.meta.url));
const core = JSON.parse(raw);

describe("journal safety floor", () => {
  it("the vectors file is the one core exported, and the shipped rules are that file", () => {
    expect(createHash("sha256").update(raw).digest("hex")).toBe("c23e3d3241b7d7b0292d441b11a1d86141ed2bc22314ba62443e1560c7dc2abe");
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
    expect(s.lines(null)).toEqual([]);
  });
});
