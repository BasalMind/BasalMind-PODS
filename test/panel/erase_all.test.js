// BL#22532: every panel facet (journal, plans, health) can be emptied in one step, with a fresh passkey tap made in the pod's own tab ("top-strict": crossOrigin present AND false).
// Erase is complete (items, edit history, Undo copies, receipts, derived data); the other facets and the person's settings are untouched; the person's own export carries nothing of it afterwards.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { PanelOut } from "../../schema/postmessage.js";
import { call, setupPod, unlock, uuid, resetPod, assertion, PANEL_POD } from "./helpers.js";

const store = (f) => env.FACET_STORE.get(env.FACET_STORE.idFromName(f));
const root = () => env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root"));
const FACETS = ["journal", "plans", "health"];
const TOP = { crossOrigin: false, topOrigin: undefined };       // the pod's own tab
const NO_FIELD = { crossOrigin: undefined, topOrigin: undefined };   // a clientDataJSON with no crossOrigin field at all

beforeEach(async () => {
  await resetPod();
  for (const f of FACETS) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  const put = (f, o) => call(`/panel/api/facet/${f}/ops`, { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [o] } });
  const fill = async (f) => {
    const id = uuid();
    const op = f === "journal" ? { op: "add", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text: "words of " + f } }
      : f === "plans" ? { op: "add", list: "alcohol", id, value: { text: "words of " + f } }
      : { op: "add", list: "allergies", id, value: { substance: "words of " + f, severity: "Mild" } };
    expect((await put(f, op)).status).toBe(200);
    // an edit leaves an op-history row and an Undo copy
    const edit = f === "journal" ? { op: "set", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text: "edited words of " + f } }
      : f === "plans" ? { op: "set", list: "alcohol", id, value: { text: "edited words of " + f } }
      : { op: "set", list: "allergies", id, value: { substance: "edited words of " + f, severity: "Mild" } };
    expect((await put(f, edit)).status).toBe(200);
  };
  const tap = (f, o) => assertion(s.auth, `/panel/api/facet/${f}/erase/begin`, o, token);
  const erase = (f, a) => call(`/panel/api/facet/${f}/erase`, { token, body: a ? { assertion: a } : {} });
  const counts = (f) => runInDurableObject(store(f), async (inst, state) => {
    const names = [...state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '${f}\\_%' ESCAPE '\\' OR name IN ('facet_op_prior','facet_receipts'))`)].map((r) => r.name);
    const out = {};
    for (const n of names) if (!["journal_vectors", "journal_smart", "journal_smart_use"].includes(n)) out[n] = [...state.storage.sql.exec(`SELECT count(*) AS n FROM ${n};`)][0].n;
    return out;
  });
  const exported = async () => {
    const b = await call("/panel/api/export/begin", { body: {}, token });
    const a = await s.auth.get({ challenge: b.json.challenge, origin: PANEL_POD.origin, crossOrigin: false });
    return call("/panel/api/export", { token, body: { assertion: { challenge: b.json.challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature } } });
  };
  return { s, token, fill, tap, erase, counts, exported };
}

describe.each(FACETS)("delete all of %s", (f) => {
  it("is refused without a tap, with an export tap, in the frame, and with no crossOrigin field; nothing is deleted", async () => {
    const p = await ready();
    await p.fill(f);
    expect((await p.erase(f)).status).toBeGreaterThanOrEqual(400);
    const b = await call("/panel/api/export/begin", { body: {}, token: p.token });
    const wrong = await p.s.auth.get({ challenge: b.json.challenge, origin: PANEL_POD.origin, crossOrigin: false });
    expect((await p.erase(f, { challenge: b.json.challenge, credential_id: wrong.credentialId, client_data_json: wrong.clientDataJSON, authenticator_data: wrong.authenticatorData, signature: wrong.signature })).status).toBeGreaterThanOrEqual(400);
    expect((await p.erase(f, await p.tap(f, {}))).status).toBe(401);      // the iframe shape (the helper default): BasalMind's page could lay something over the tap
    expect((await p.erase(f, await p.tap(f, NO_FIELD))).status).toBe(401);      // no crossOrigin field
    const left = await p.counts(f);
    expect(Object.values(left).some((n) => n > 0)).toBe(true);      // still all there
  });

  it("with a top-level tap empties the facet completely (items, edit history, Undo copies, receipts) and the tap works once", async () => {
    const p = await ready();
    await p.fill(f);
    const a = await p.tap(f, TOP);
    expect((await p.erase(f, a)).status).toBe(200);
    expect(Object.values(await p.counts(f)).every((n) => n === 0)).toBe(true);
    expect((await p.erase(f, a)).status).toBeGreaterThanOrEqual(400);
    const rows = await runInDurableObject(root(), async (inst, state) => [...state.storage.sql.exec(`SELECT kind, detail FROM access_log WHERE kind = 'facet_erased';`)]);
    expect(rows).toEqual([{ kind: "facet_erased", detail: "{}" }]);      // that it happened, never what was there
  });

  it("leaves the other facets and the settings alone, and the person's export has nothing of it afterwards", async () => {
    const p = await ready();
    for (const x of FACETS) await p.fill(x);
    expect((await p.erase(f, await p.tap(f, TOP))).status).toBe(200);
    for (const other of FACETS.filter((x) => x !== f)) expect(Object.values(await p.counts(other)).some((n) => n > 0), other).toBe(true);
    const r = await p.exported();
    expect(r.status).toBe(200);
    expect(r.text).not.toContain("words of " + f);
    for (const other of FACETS.filter((x) => x !== f)) expect(r.text).toContain("words of " + other);
  });
});

describe("a tap is bound to the facet it was made for (R2)", () => {
  it.each([["journal", "plans"], ["plans", "health"], ["health", "journal"]])("a tap made for %s cannot delete %s", async (a, b) => {
    const p = await ready();
    await p.fill(a);
    await p.fill(b);
    const tapForA = await p.tap(a, TOP);
    expect((await p.erase(b, tapForA)).status).toBeGreaterThanOrEqual(400);
    expect(Object.values(await p.counts(b)).some((n) => n > 0), b).toBe(true);      // nothing of b was deleted
    expect((await p.erase(a, tapForA)).status).toBe(200);      // the same tap still deletes the facet it was made for
  });
});

describe("derived data", () => {
  it("erasing the journal also deletes its search vectors (a vector is derived from an entry's words)", async () => {
    const p = await ready();
    await p.fill("journal");
    await runInDurableObject(store("journal"), async (inst) => { inst.sql(`INSERT INTO journal_vectors (item_id, hash, vec) VALUES ('v1', 'h', x'0102');`); });
    expect((await p.erase("journal", await p.tap("journal", TOP))).status).toBe(200);
    const n = await runInDurableObject(store("journal"), async (inst, state) => [...state.storage.sql.exec(`SELECT count(*) AS n FROM journal_vectors;`)][0].n);
    expect(n).toBe(0);
  });
});

describe("delete all and settings", () => {
  it("keeps the read mode of the plans (a setting, not content)", async () => {
    const p = await ready();
    await p.fill("plans");
    const b = await call("/panel/api/ai-read-mode/begin", { body: { mode: "all_but_off_limits" }, token: p.token });
    const a = await p.s.auth.get({ challenge: b.json.challenge, origin: PANEL_POD.origin, crossOrigin: false });
    expect((await call("/panel/api/ai-read-mode", { token: p.token, body: { mode: "all_but_off_limits", assertion: { challenge: b.json.challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature } } })).status).toBe(200);
    expect((await p.erase("plans", await p.tap("plans", TOP))).status).toBe(200);
    expect((await call("/panel/api/ai-read-mode", { method: "GET", token: p.token })).json.mode).toBe("all_but_off_limits");
  });
  it("a facet that does not exist cannot be emptied", async () => {
    const p = await ready();
    expect((await call("/panel/api/facet/money/erase/begin", { token: p.token, body: {} })).status).toBe(404);
  });
});

describe("the host message list", () => {
  it("open_pod_tab accepts every facet that has something to do in the pod's own tab, including health, and nothing else", () => {
    for (const facet of ["journal", "plans", "health"]) expect(PanelOut.safeParse({ type: "open_pod_tab", facet }).success, facet).toBe(true);
    for (const facet of ["money", "memoir", "../x", ""]) expect(PanelOut.safeParse({ type: "open_pod_tab", facet }).success, facet).toBe(false);
  });
});

describe("the panel page", () => {
  it("clears an open delete-all question when the facet changes, and the ask says what stays and what goes", async () => {
    const js = (await call("/assets/panel.js", { method: "GET" })).text;
    expect(js).toMatch(/if \(changed\) \{ E\.asking = false; E\.error = ""; \}/);
    expect(js).toContain("Your own chat messages that mention them stay; the AI replies built on them are removed.");
    expect(js).toContain("Your settings (for example what your Cloudflare AI may read) are kept.");
  });

  it("sends a framed pod to its own tab to delete, and the frame never starts an erase", async () => {
    const js = (await call("/assets/panel.js", { method: "GET" })).text;
    expect(js).toContain("To delete everything here, open your pod in its own tab.");
    expect(js).toMatch(/if \(FRAMED\) return \[el\("span", \{ class: "note", text: ERASE_COPY\.open_tab \}\)/);
    const jr = (await call("/assets/journal.js", { method: "GET" })).text;
    expect(jr).toContain('d.framed ? btn("Delete all (open my pod)"');
  });
});
