// cutback-journal-1: the journal through the real Worker: write, read, delete all (fresh passkey tap, nothing left behind), and no other facet can be emptied.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, assertion, uuid, resetPod } from "./helpers.js";

const store = () => env.FACET_STORE.get(env.FACET_STORE.idFromName("journal"));

beforeEach(async () => {
  await resetPod();
  await runInDurableObject(store(), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

async function ready() {
  const s = await setupPod();
  const u = await unlock(s.auth);
  return { ...s, token: u.json.token };
}
const entry = (text, id = uuid()) => ({ op: "add", list: "entries", id, value: { thing: "alcohol", day: "2026-12-20", text } });
const write = (token, op) => call("/panel/api/facet/journal/ops", { token, body: { receipt_id: uuid(), ops: [op] } });
const tables = () => runInDurableObject(store(), async (inst, state) =>
  ["journal_entries", "journal_ops", "facet_op_prior", "facet_receipts"].map((t) => [...state.storage.sql.exec(`SELECT * FROM ${t};`)].length));

describe("journal", () => {
  it("writes and reads an entry of up to 3000 characters; a longer one is refused", async () => {
    const { token } = await ready();
    expect((await write(token, entry("x".repeat(3000)))).status).toBe(200);
    expect((await write(token, entry("x".repeat(3001)))).status).toBe(400);
    const r = await call("/panel/api/facet/journal", { method: "GET", token });
    expect(r.json.lists.entries).toHaveLength(1);
    expect((await call("/panel/api/facet/journal", { method: "GET" })).status).toBe(401);
  });

  it("delete all needs a fresh passkey tap and leaves no entry and no undo copy", async () => {
    const { auth, token } = await ready();
    const id = uuid();
    await write(token, entry("first words", id));
    await write(token, { op: "remove", list: "entries", id });
    await write(token, entry("second words"));
    expect((await tables()).every((n) => n > 0)).toBe(true);
    expect((await call("/panel/api/facet/journal/erase", { token, body: {} })).status).toBeGreaterThanOrEqual(400);
    expect((await tables())[0]).toBe(1);
    const a = await assertion(auth, "/panel/api/facet/journal/erase/begin", {}, token);
    const done = await call("/panel/api/facet/journal/erase", { token, body: { assertion: a } });
    expect(done.status, done.text).toBe(200);
    expect(await tables()).toEqual([0, 0, 0, 0]);
    expect((await call("/panel/api/facet/journal/erase", { token, body: { assertion: a } })).status).toBeGreaterThanOrEqual(400);
  });

  it("no other facet can be emptied", async () => {
    const { token } = await ready();
    for (const path of ["/panel/api/facet/health/erase/begin", "/panel/api/facet/health/erase"]) {
      expect((await call(path, { token, body: {} })).status, path).toBe(404);
    }
  });
});
