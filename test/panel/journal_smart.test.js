// Smarter search: off by default, the person's own AI binding (faked here), and no stored search data for any text that is no longer there.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod } from "./helpers.js";
import { MODEL, DAILY_CHARS } from "../../src/journal_smart.js";

const store = () => env.FACET_STORE.get(env.FACET_STORE.idFromName("journal"));
let sent = [];
let fail = false;
// "meaning" for the test: sleep words point one way, everything else another
const fake = { run: async (model, { text }) => {
  if (fail) throw new Error("4006: you have used up your daily free allocation");
  sent.push({ model, text });
  return { data: text.map((t) => (/sleep|rest|tired|dozed/i.test(t) ? [1, 0] : [0, 1])) };
} };
const setAI = (ai) => runInDurableObject(store(), async (inst) => { inst.env = { ...inst.env, AI: ai }; });
const vectors = () => runInDurableObject(store(), async (inst, state) => [...state.storage.sql.exec("SELECT item_id FROM journal_vectors;")].map((r) => r.item_id).sort());

beforeEach(async () => {
  sent = [];
  fail = false;
  await resetPod();
  await runInDurableObject(store(), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
  await setAI(fake);
});

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  const post = (path, body) => call("/panel/api/facet/journal/" + path, { token, body });
  const write = (op) => post("ops", { receipt_id: uuid(), mode: "marked_only", ops: [{ list: "entries", ...op }] });
  const add = async (text, mark = true) => { const id = uuid(); const r = await write({ op: "add", id, value: { thing: "alcohol", day: "2026-12-20", text, ...(mark ? { ai_may_read: true } : {}) } }); expect(r.status).toBe(200); return { id, receipt: r.json.receipt_id }; };
  const search = async (q) => (await post("search", { q })).json;
  const turnOn = async () => expect((await post("smart", { on: true, version: "v1-2026-12-20" })).status).toBe(200);
  return { token, post, write, add, search, turnOn };
}

describe("smarter journal search", () => {
  it("is off until turned on: nothing reaches the model", async () => {
    const p = await ready();
    await p.add("I dozed all day");
    expect((await p.post("search", { q: "sleep" })).status).toBe(409);
    expect(sent).toEqual([]);
    expect(await vectors()).toEqual([]);
  });
  it("without an AI binding it cannot be turned on", async () => {
    const p = await ready();
    await setAI(undefined);
    expect((await call("/panel/api/facet/journal/smart", { method: "GET", token: p.token })).json).toEqual({ available: false, on: false, ack_version: null });
    expect((await p.post("smart", { on: true, version: "v1" })).status).toBe(409);
  });
  it("finds by meaning, older entries included, with bge-m3", async () => {
    const p = await ready();
    const a = await p.add("I dozed all day");
    await p.add("Walked to the shop");
    await p.turnOn();
    expect((await p.search("tired")).ids).toEqual([a.id]);
    expect(new Set(sent.map((s) => s.model))).toEqual(new Set([MODEL]));
  });
  it("edit, remove, undo, Delete now, Delete all and switch-off leave no search data for old words", async () => {
    const p = await ready();
    await p.turnOn();
    const a = await p.add("I dozed all day");
    const b = await p.add("Walked to the shop");
    await p.search("tired");
    expect(await vectors()).toEqual([a.id, b.id].sort());
    await setAI({ run: async () => { throw new Error("down"); } });      // nothing can refill, so what is gone stays gone
    const edited = await p.write({ op: "set", id: a.id, value: { thing: "alcohol", day: "2026-12-20", text: "Other words", ai_may_read: true } });
    expect(edited.status).toBe(200);      // a save never fails because of the model
    expect(await vectors()).toEqual([b.id]);
    await setAI(fake);
    await p.search("tired");
    await setAI({ run: async () => { throw new Error("down"); } });
    expect((await p.post("undo", { receipt_id: edited.json.receipt_id })).status).toBe(200);
    expect(await vectors()).toEqual([b.id]);
    expect((await p.post("forget", { receipt_id: b.receipt })).status).toBe(200);
    expect(await vectors()).toEqual([]);
    await setAI(fake);
    await p.search("tired");
    await setAI({ run: async () => { throw new Error("down"); } });
    await p.write({ op: "remove", id: a.id });
    expect(await vectors()).toEqual([b.id]);
    await p.post("smart", { on: false });
    expect(await vectors()).toEqual([]);
  });
  it("only a marked entry ever reaches the model; a new one starts at no; marking it no drops its search data", async () => {
    const p = await ready();
    await p.turnOn();
    const no = await p.add("I dozed in secret", false);
    const yes = await p.add("I dozed all day");
    expect((await p.search("tired")).ids).toEqual([yes.id]);
    expect(sent.flatMap((s) => s.text)).not.toContain("I dozed in secret");
    expect(await vectors()).toEqual([yes.id]);
    expect(no.id).not.toBe(yes.id);
    await setAI({ run: async () => { throw new Error("down"); } });
    await p.write({ op: "mark", id: yes.id, flag: "ai_may_read", on: false });      // a flag changes only by its own op
    expect(await vectors()).toEqual([]);
    const seen = await runInDurableObject(store(), async (inst, state) => [...state.storage.sql.exec("SELECT entry_id FROM ai_readable_passages;")].length);
    expect(seen).toBe(0);
  });
  it("a pod whose table is older than the mark gets the column, every entry at no", async () => {
    await runInDurableObject(store(), async (inst, state) => {
      state.storage.sql.exec(`CREATE TABLE journal_entries (id TEXT PRIMARY KEY, "thing" TEXT NOT NULL, "day" TEXT NOT NULL, "prompt" TEXT, "text" TEXT NOT NULL, "updated_at" TEXT NOT NULL);`);
      state.storage.sql.exec("INSERT INTO journal_entries VALUES ('old', 'alcohol', '2026-12-01', NULL, 'dozed before the mark', 'x');");
    });
    const p = await ready();
    await p.turnOn();
    expect((await p.search("tired")).ids).toEqual([]);
    expect(sent.flatMap((s) => s.text)).not.toContain("dozed before the mark");
  });
  it("an entry switched to no while the model is busy with an earlier batch is never sent", async () => {
    const p = await ready();
    const long = (i) => "dozed " + i + " " + "x".repeat(4900);
    for (let i = 0; i < 8; i++) await p.add(long(i));      // two batches
    await runInDurableObject(store(), async (inst, state) => {
      let calls = 0;
      inst.env = { ...inst.env, AI: { run: async (model, { text }) => {
        sent.push({ model, text });
        if (++calls === 1) {
          const first = new Set(text);
          for (const r of [...state.storage.sql.exec("SELECT id, text FROM journal_entries;")]) {
            if (!first.has(r.text)) state.storage.sql.exec("UPDATE journal_entries SET ai_may_read = 0 WHERE id = ?;", r.id);
          }
        }
        return { data: text.map(() => [1, 0]) };
      } } };
    });
    await p.turnOn();
    await p.search("tired");
    const documents = sent.flatMap((s) => s.text).filter((x) => x.length > 100);
    expect(documents.length).toBe(sent[0].text.length);      // only the first batch ever left, and once
  });
  it("a query that trips the safety floor is never sent", async () => {
    const p = await ready();
    await p.turnOn();
    sent = [];
    expect((await p.search("I want to kill myself")).ids).toEqual([]);
    expect(sent).toEqual([]);
  });
  it("Cloudflare's allowance used up, or the pod's own cap: no results and one flag, no error", async () => {
    const p = await ready();
    await p.turnOn();
    await p.add("I dozed all day");
    fail = true;
    expect(await p.search("tired")).toEqual({ ids: [], stopped: true });
    fail = false;
    await runInDurableObject(store(), async (inst, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO journal_smart_use (day, chars) VALUES (?, ?);", new Date().toISOString().slice(0, 10), DAILY_CHARS);
    });
    sent = [];
    expect((await p.search("tired")).stopped).toBe(true);
    expect(sent).toEqual([]);
  });
});
