// The plans facet: one plan per thing, in the person's own pod; only a marked plan is ever readable by an AI.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod } from "./helpers.js";

const store = () => env.FACET_STORE.get(env.FACET_STORE.idFromName("plans"));
const readable = () => runInDurableObject(store(), async (inst, state) => [...state.storage.sql.exec("SELECT thing, text FROM ai_readable_passages ORDER BY thing;")]);

beforeEach(async () => {
  await resetPod();
  await runInDurableObject(store(), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  const write = (op) => call("/panel/api/facet/plans/ops", { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [op] } });
  const read = async () => (await call("/panel/api/facet/plans", { method: "GET", token })).json.lists;
  const undo = (receipt_id) => call("/panel/api/facet/plans/undo", { token, body: { receipt_id } });
  return { write, read, undo };
}
const add = (list, value, id = uuid()) => ({ op: "add", list, id, value });

describe("plans", () => {
  it("keeps one plan per thing", async () => {
    const p = await ready();
    expect((await p.write(add("alcohol", { text: "Weekends only" }))).status).toBe(200);
    expect((await p.write(add("alcohol", { text: "A second one" }))).status).toBe(409);
    expect((await p.write(add("vaping", { text: "Leave it at home" }))).status).toBe(200);
    expect((await p.read()).alcohol.map((r) => r.text)).toEqual(["Weekends only"]);
  });
  it("is not readable by an AI until that plan is marked", async () => {
    const p = await ready();
    await p.write(add("alcohol", { text: "Weekends only" }));
    expect((await p.read()).alcohol[0].ai_may_read).toBe(0);
    await p.write(add("tobacco", { text: "Marked", ai_may_read: true }));
    expect(await readable()).toEqual([{ thing: "tobacco", text: "Marked" }]);
  });
  it("refuses more than 1000 characters and a thing it does not know", async () => {
    const p = await ready();
    expect((await p.write(add("alcohol", { text: "x".repeat(1001) }))).status).toBe(400);
    expect((await p.write(add("sugar", { text: "x" }))).status).toBe(400);
  });
  it("undo of a removal never stands a second plan beside a newer one", async () => {
    const p = await ready();
    const id = uuid();
    await p.write(add("alcohol", { text: "Old" }, id));
    const gone = await p.write({ op: "remove", list: "alcohol", id });
    await p.write(add("alcohol", { text: "New" }));
    expect((await p.undo(gone.json.receipt_id)).status).toBe(409);
    expect((await p.read()).alcohol.map((r) => r.text)).toEqual(["New"]);
  });
});
