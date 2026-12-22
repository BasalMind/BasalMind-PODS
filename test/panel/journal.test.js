// cutback-journal-1: the journal through the real Worker: write, read, delete all (fresh passkey tap, nothing left behind), and no other facet can be emptied.
import { env, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, assertion, uuid, resetPod } from "./helpers.js";

// the pod's own tab: crossOrigin false, no topOrigin (BL#22532: erase is top-strict)
const TOP = { crossOrigin: false, topOrigin: undefined };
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
const write = (token, op) => call("/panel/api/facet/journal/ops", { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [op] } });
const tables = () => runInDurableObject(store(), async (inst, state) =>
  ["journal_entries", "journal_ops", "facet_op_prior", "facet_receipts"].map((t) => [...state.storage.sql.exec(`SELECT * FROM ${t};`)].length));

describe("journal", () => {
  it("5000 characters save whatever their bytes: 3-byte script, and control characters JSON writes as 6 bytes each", async () => {
    const { token } = await ready();
    for (const text of ["\u6f22".repeat(5000), "a" + "\u0001".repeat(4998) + "b"]) expect((await write(token, entry(text))).status).toBe(200);
  });
  it("writes and reads an entry of up to 5000 characters; a longer one is refused", async () => {
    const { token } = await ready();
    expect((await write(token, entry("x".repeat(5000)))).status).toBe(200);
    expect((await write(token, entry("x".repeat(5001)))).status).toBe(400);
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
    const a = await assertion(auth, "/panel/api/facet/journal/erase/begin", TOP, token);
    const done = await call("/panel/api/facet/journal/erase", { token, body: { assertion: a } });
    expect(done.status, done.text).toBe(200);
    expect(await tables()).toEqual([0, 0, 0, 0]);
    expect((await call("/panel/api/facet/journal/erase", { token, body: { assertion: a } })).status).toBeGreaterThanOrEqual(400);
  });

  it("a facet that does not exist cannot be emptied (every real panel facet can, see erase_all.test.js)", async () => {
    const { token } = await ready();
    for (const path of ["/panel/api/facet/money/erase/begin", "/panel/api/facet/money/erase"]) {
      expect((await call(path, { token, body: {} })).status, path).toBe(404);
    }
  });
});

// Independent review of PR #24 (2026-12-20): the copy kept for Undo never outlives its window, even if nobody opens the pod again; "delete now" drops it at once.
const copies = () => runInDurableObject(store(), async (inst, state) => JSON.stringify([
  [...state.storage.sql.exec(`SELECT value_json FROM journal_ops WHERE value_json IS NOT NULL;`)],
  [...state.storage.sql.exec(`SELECT prior_json FROM facet_op_prior WHERE prior_json IS NOT NULL;`)],
]));
const alarmAt = () => runInDurableObject(store(), async (inst, state) => state.storage.getAlarm());

describe("journal: the undo copy", () => {
  it("an alarm set at the first write purges it on time, then waits for the next oldest", async () => {
    const { token } = await ready();
    const id = uuid();
    await write(token, entry("words that must go", id));
    const first = await alarmAt();
    expect(first).toBeGreaterThan(Date.now() + 23 * 3600 * 1000);
    await write(token, { op: "remove", list: "entries", id });
    expect(await alarmAt()).toBe(first);      // a later write never pushes the earlier copy's purge back
    expect(await copies()).toContain("words that must go");
    await runInDurableObject(store(), async (inst, state) => {
      const then = Date.now() - 25 * 3600 * 1000;
      state.storage.sql.exec(`UPDATE journal_ops SET at = ?;`, new Date(then).toISOString());
      state.storage.sql.exec(`UPDATE facet_op_prior SET at = ?;`, then);
      state.storage.sql.exec(`UPDATE facet_receipts SET at = ?;`, then);
    });
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await copies()).toBe("[[],[]]");
    expect(await alarmAt()).toBeNull();
  });

  it("delete now drops every copy of that entry's words and ends its undo", async () => {
    const { token } = await ready();
    const id = uuid();
    await write(token, entry("words that must go", id));
    await write(token, entry("words that stay"));
    const removed = await write(token, { op: "remove", list: "entries", id });
    const body = { receipt_id: removed.json.receipt_id };
    expect((await call("/panel/api/facet/journal/forget", { body })).status).toBe(401);
    expect((await call("/panel/api/facet/journal/forget", { token, body })).status).toBe(200);
    expect(await copies()).not.toContain("words that must go");
    expect(await copies()).toContain("words that stay");
    expect((await call("/panel/api/facet/journal/undo", { token, body })).status).toBe(410);
    expect((await call("/panel/api/facet/journal/forget", { token, body: { receipt_id: uuid() } })).status).toBe(404);
  });

  it("delete all is written in the pod's own log, with no content, and leaves no alarm", async () => {
    const { auth, token } = await ready();
    await write(token, entry("first words"));
    const a = await assertion(auth, "/panel/api/facet/journal/erase/begin", TOP, token);
    expect((await call("/panel/api/facet/journal/erase", { token, body: { assertion: a } })).status).toBe(200);
    expect(await alarmAt()).toBeNull();
    const rows = await runInDurableObject(env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root")), async (inst, state) => [...state.storage.sql.exec(`SELECT kind, detail FROM access_log WHERE kind = 'facet_erased';`)]);
    expect(rows).toEqual([{ kind: "facet_erased", detail: "{}" }]);
  });

  it("a day that is not YYYY-MM-DD is refused", async () => {
    const { token } = await ready();
    const bad = entry("x");
    bad.value.day = "yesterday";
    expect((await write(token, bad)).status).toBe(400);
  });
});

describe("journal: a lost alarm and the hash of the words", () => {
  const drop = () => runInDurableObject(store(), async (inst, state) => state.storage.deleteAlarm());
  const hashes = () => runInDurableObject(store(), async (inst, state) => [...state.storage.sql.exec(`SELECT ops_hash FROM facet_receipts WHERE kind = 'write';`)].map((r) => r.ops_hash));

  it("a read, or a retry of the same save, sets the alarm again", async () => {
    const { token } = await ready();
    const body = { receipt_id: uuid(), mode: "marked_only", ops: [entry("words")] };
    expect((await call("/panel/api/facet/journal/ops", { token, body })).status).toBe(200);
    await drop();
    await call("/panel/api/facet/journal", { method: "GET", token });
    expect(await alarmAt()).not.toBeNull();
    await drop();
    expect((await call("/panel/api/facet/journal/ops", { token, body })).status).toBe(200);
    expect(await alarmAt()).not.toBeNull();
  });

  it("an undone new entry can be deleted now with the undo's receipt, and no hash of the words stays", async () => {
    const { token } = await ready();
    const made = await write(token, entry("words that must go"));
    const undone = await call("/panel/api/facet/journal/undo", { token, body: { receipt_id: made.json.receipt_id } });
    expect(await copies()).toContain("words that must go");
    expect((await call("/panel/api/facet/journal/forget", { token, body: { receipt_id: undone.json.receipt_id } })).status).toBe(200);
    expect(await copies()).toBe("[[],[]]");
    expect(await hashes()).toEqual([""]);
  });

  it("the hash goes with the copy when the window ends", async () => {
    const { token } = await ready();
    await write(token, entry("words"));
    expect((await hashes())[0]).toMatch(/^[0-9a-f]{64}$/);
    await runInDurableObject(store(), async (inst, state) => { state.storage.sql.exec(`UPDATE facet_receipts SET at = ?;`, Date.now() - 25 * 3600 * 1000); });
    await call("/panel/api/facet/journal", { method: "GET", token });
    expect(await hashes()).toEqual([""]);
  });
});
