// BL#22516 (0.1.7): the chat's search query is cut the way Smarter search counts (UTF-16 units, QUERY_MAX), so a long message with emoji is never
// refused by smartSearch (which falls back to word matching, losing search by meaning for that turn). Never cut inside a character.
import { describe, it, expect } from "vitest";
import { QUERY_CHARS, queryOf } from "../../src/chat_retrieve.js";
import { QUERY_MAX } from "../../src/journal_smart.js";

describe("chat search query cut", () => {
  it("uses smartSearch's own limit", () => expect(QUERY_CHARS).toBe(QUERY_MAX));
  it("a plain message keeps 500 characters", () => expect(queryOf("a".repeat(600))).toBe("a".repeat(500)));
  it("emoji count as 2 units and are never split", () => {
    const q = queryOf("\u{1F600}".repeat(300));
    expect(q.length).toBe(500);
    expect(Array.from(q).every((c) => c === "\u{1F600}")).toBe(true);
    const odd = queryOf("a" + "\u{1F600}".repeat(300));
    expect(odd.length).toBe(499);
    expect(odd.endsWith("\u{1F600}")).toBe(true);
  });
  it("a short message is unchanged", () => expect(queryOf("dinner with Sam \u{1F37D}")).toBe("dinner with Sam \u{1F37D}"));
});
