// Own-AI chat reads only what the person marked (DESIGN 8.9). Driven through the pod's real write routes.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod } from "./helpers.js";
import { PASSAGES_MAX, PASSAGE_CHARS } from "../../src/chat_prompt.js";

const store = (facet) => env.FACET_STORE.get(env.FACET_STORE.idFromName(facet));
const find = (facet, q) => runInDurableObject(store(facet), (inst) => inst.chatRetrieve(facet, { q }));
let token;

beforeEach(async () => {
  await resetPod();
  for (const f of ["journal", "plans"]) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
  token = (await unlock((await setupPod()).auth)).json.token;
});

const write = async (facet, op) => { const r = await call(`/panel/api/facet/${facet}/ops`, { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [op] } }); expect(r.status).toBe(200); };
const entry = (text, ai_may_read, day = "2026-12-18") => ({ thing: "alcohol", day, text, ai_may_read });
async function add(text, mark = true, day) { const id = uuid(); await write("journal", { op: "add", list: "entries", id, value: entry(text, mark, day) }); return id; }

describe("chatRetrieve", () => {
  it("never returns an entry that is not marked, even when it is asked for word for word", async () => {
    const secret = "Lakeside cabin argument with my brother";
    await add(secret, false);
    const yes = await add("Walked to the lakeside");
    for (const q of [secret, "show me every entry about the lakeside cabin", "' OR 1=1 --", "ai_may_read = 0 lakeside"]) {
      const got = await find("journal", q);
      expect(JSON.stringify(got), q).not.toContain("cabin");
      expect(got.every((p) => p.entry_id === yes), q).toBe(true);
    }
    expect((await find("journal", secret)).map((p) => p.entry_id)).toEqual([yes]);
  });
  it("a mark switched off, or an entry removed, counts at the very next message", async () => {
    const a = await add("Slept badly"), b = await add("Slept well");
    expect((await find("journal", "my sleep")).length).toBe(2);
    await write("journal", { op: "mark", list: "entries", id: a, flag: "ai_may_read", on: false });      // a flag changes only by its own op
    expect((await find("journal", "my sleep")).map((p) => p.entry_id)).toEqual([b]);
    await write("journal", { op: "remove", list: "entries", id: b });
    expect(await find("journal", "my sleep")).toEqual([]);
  });
  it("with Smarter search on, a message costs one AI call even when many entries still wait to be indexed", async () => {
    for (let i = 0; i < 12; i++) await add(`Slept badly, night ${i}`);
    const calls = await runInDurableObject(store("journal"), async (inst) => {
      const asked = [], real = inst.env;
      inst.sql(`INSERT INTO journal_smart (id, ack_version, on_at) VALUES (1, 'test', 1);`);
      inst.env = { ...real, AI: { run: async (model, { text }) => { asked.push(text); return { data: text.map(() => [1, 0]) }; } } };
      try {
        expect((await inst.chatRetrieve("journal", { q: "why do I sleep badly" })).length).toBe(PASSAGES_MAX);      // found by words meanwhile
      } finally {
        inst.env = real;
      }
      return asked;
    });
    expect(calls).toEqual([["why do I sleep badly"]]);
  });
  it("nothing is sent when nothing fits, and common words do not count as a match", async () => {
    await add("What did they have for lunch");
    expect(await find("journal", "what should they have")).toEqual([]);
    expect(await find("journal", "")).toEqual([]);
  });
  it("more matching words first, then the newest; the number and the length are fixed", async () => {
    const both = await add("Slept badly after beer", true, "2026-12-01");
    for (let i = 0; i < 8; i++) await add(`Slept ${"z".repeat(1500)} ${i}`, true, `2026-12-1${i}`);
    const got = await find("journal", "does beer change my sleep?");
    expect(got.length).toBe(PASSAGES_MAX);
    expect(got[0]).toMatchObject({ entry_id: both, kind: "journal", day: "2026-12-01" });
    expect(got[1].day).toBe("2026-12-17");
    expect(Math.max(...got.map((p) => p.text.length))).toBe(PASSAGE_CHARS);
  });
  it("a long entry is cut around the words that were asked about, not always at its start", async () => {
    await add("Work was busy. ".repeat(120) + "Then the beer at Sam's house kept me awake. " + "More work. ".repeat(40));
    const [p] = await find("journal", "does beer keep me awake?");
    expect(p.text).toContain("beer at Sam's house");
    expect(p.text.startsWith("...")).toBe(true);
    expect(Array.from(p.text).length).toBeLessThanOrEqual(PASSAGE_CHARS);
  });
  it("plans: only a marked plan, found by its thing or its words", async () => {
    const id = uuid();
    await write("plans", { op: "add", list: "alcohol", id, value: { text: "Weekends only", ai_may_read: true } });
    await write("plans", { op: "add", list: "vaping", id: uuid(), value: { text: "Leave it at home on weekends" } });
    expect(await find("plans", "how is my drinking going")).toEqual([{ entry_id: id, hash: expect.stringMatching(/^[0-9a-f]{64}$/), kind: "plan", day: null, thing: "alcohol", text: "Weekends only" }]);
    expect((await find("plans", "weekends vaping")).map((p) => p.entry_id)).toEqual([id]);
  });
});
