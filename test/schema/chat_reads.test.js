// Source scan: the own-AI chat code has no way to journal or plan words except chat_retrieve.js, and chat_retrieve.js reads only the marked view.
import { describe, it, expect } from "vitest";

const sources = import.meta.glob("../../src/chat_*.js", { query: "?raw", import: "default", eager: true });

describe("what chat can read", () => {
  it("only the marked view, and only from chat_retrieve.js", () => {
    const names = Object.keys(sources).map((p) => p.split("/").at(-1));
    expect(names).toEqual(expect.arrayContaining(["chat_prompt.js", "chat_handoff.js", "chat_retrieve.js"]));
    for (const [path, text] of Object.entries(sources)) {
      expect(text, path).not.toMatch(/journal_entries|plans_[a-z$]|_ops\b|facet_op_prior|journal_vectors/);
      if (!path.endsWith("chat_retrieve.js")) expect(text, path).not.toMatch(/ai_readable_passages|journal_smart|facet_store/);
    }
    const tables = [...sources["../../src/chat_retrieve.js"].matchAll(/\b(?:FROM|JOIN)\s+(\w+)/g)].map((m) => m[1]);
    expect(new Set(tables)).toEqual(new Set(["ai_readable_passages"]));
  });
});
