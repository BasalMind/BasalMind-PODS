// pod-export-1: "Download all my data" through the real Worker. Every facet's own tables (item tables incl. ai_may_read / ai_off_limits, the read mode) go out after a fresh
// passkey tap in the pod's own tab; never a vector, edit history, Undo copy, session, challenge or key. Erase still empties the facets.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod, PANEL_POD } from "./helpers.js";
import { dumpTables, buildExport, EXCLUDED_TABLES, PANEL_ROOT_EXCLUDED } from "../../src/export.js";
import { sha256Hex } from "../../src/encoding.js";

const store = (f) => env.FACET_STORE.get(env.FACET_STORE.idFromName(f));
const root = () => env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root"));

beforeEach(async () => {
  await resetPod();
  for (const f of ["journal", "plans"]) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

// top: the pod's own tab (crossOrigin false); otherwise the iframe shape.
const tapFor = async (auth, challenge, top) => {
  const a = await auth.get(top ? { challenge, origin: PANEL_POD.origin, crossOrigin: false } : { challenge, origin: PANEL_POD.origin, crossOrigin: true, topOrigin: PANEL_POD.app });
  return { challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature };
};

// an assertion whose clientDataJSON has no crossOrigin field at all (R2: this once got a full export)
const bareTap = async (auth, challenge) => {
  const a = await auth.get({ challenge, origin: PANEL_POD.origin });
  return { challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature };
};

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  const op = (f, o) => call(`/panel/api/facet/${f}/ops`, { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [o] } });
  const entry = async (text, extra = {}) => { const id = uuid(); expect((await op("journal", { op: "add", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text, ...extra } })).status).toBe(200); return id; };
  const plan = async (list, text, extra = {}) => { const id = uuid(); expect((await op("plans", { op: "add", list, id, value: { text, ...extra } })).status).toBe(200); return id; };
  const tap = async (purposePath, top = true) => {
    const b = await call(purposePath, { body: {}, token });
    expect(b.status).toBe(200);
    return tapFor(s.auth, b.json.challenge, top);
  };
  const download = async (o = {}) => call("/panel/api/export", { token, body: { assertion: await tap("/panel/api/export/begin", o.top ?? true) } });
  return { s, token, op, entry, plan, tap, download };
}
const parse = (text) => text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
const rowsOf = (text, table) => parse(text).filter((l) => l.type === "row" && l.table === table).map((l) => l.row);

describe("download all my data", () => {
  it("carries a marked entry, an unmarked one, an Off-limits one and a plan, with their flags, and the read mode of both facets", async () => {
    const p = await ready();
    await p.entry("Marked night", { ai_may_read: true });
    await p.entry("Plain night");
    await p.entry("Private night", { ai_off_limits: true });
    await p.plan("alcohol", "Weekends only");
    const mode = await call("/panel/api/ai-read-mode/begin", { body: { mode: "all_but_off_limits" }, token: p.token });
    expect((await call("/panel/api/ai-read-mode", { token: p.token, body: { mode: "all_but_off_limits", assertion: await tapFor(p.s.auth, mode.json.challenge, true) } })).status).toBe(200);

    const r = await p.download();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/jsonl/);
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="my-pod-data\.jsonl"$/);
    const entries = rowsOf(r.text, "journal/journal_entries");
    expect(entries.map((e) => e.text).sort()).toEqual(["Marked night", "Plain night", "Private night"]);
    expect(entries.find((e) => e.text === "Marked night").ai_may_read).toBe(1);
    expect(entries.find((e) => e.text === "Plain night")).toMatchObject({ ai_may_read: 0, ai_off_limits: 0 });
    expect(entries.find((e) => e.text === "Private night").ai_off_limits).toBe(1);
    expect(rowsOf(r.text, "plans/plans_alcohol").map((x) => x.text)).toEqual(["Weekends only"]);
    expect(rowsOf(r.text, "journal/ai_read_setting")[0].mode).toBe("all_but_off_limits");
    expect(rowsOf(r.text, "plans/ai_read_setting")[0].mode).toBe("all_but_off_limits");
    const manifest = parse(r.text)[0];
    expect(Object.keys(manifest.tables)).toEqual(expect.arrayContaining(["devices", "access_log"]));
    for (const name of Object.keys(manifest.tables)) {      // the manifest hash per table still verifies
      const lines = r.text.split("\n").filter((l) => l.startsWith('{"type":"row"')).filter((l) => JSON.parse(l).table === name);
      expect(lines.length, name).toBe(manifest.tables[name].rows);
      expect(await sha256Hex(lines.map((l) => l + "\n").join("")), name).toBe(manifest.tables[name].sha256);
    }
  });

  it("includes what BasalMind sent about the person (chat_bundle) and their own use (chat_turn_stats); never the chat bookkeeping; says what it leaves out", async () => {
    const p = await ready();
    await runInDurableObject(root(), async (inst, state) => {
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_bundle (id INTEGER PRIMARY KEY CHECK (id = 1), sha256 TEXT NOT NULL, body TEXT NOT NULL) STRICT;`);
      state.storage.sql.exec(`INSERT INTO chat_bundle VALUES (1, 'abc', 'preferred name: Sam');`);
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_turn_stats (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL, outcome TEXT NOT NULL, ms INTEGER NOT NULL) STRICT;`);
      state.storage.sql.exec(`INSERT INTO chat_turn_stats (turn_id, outcome, ms) VALUES ('t1', 'ok', 5);`);
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_intents (id TEXT PRIMARY KEY) STRICT;`);
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_between_seen (id TEXT PRIMARY KEY) STRICT;`);
    });
    const r = await p.download();
    const tables = Object.keys(parse(r.text)[0].tables);
    expect(tables).toEqual(expect.arrayContaining(["chat_bundle", "chat_turn_stats"]));
    expect(tables).not.toContain("chat_intents");
    expect(tables).not.toContain("chat_between_seen");
    expect(rowsOf(r.text, "chat_bundle")[0].body).toBe("preferred name: Sam");
    const notIncluded = parse(r.text)[0].not_included;
    expect(notIncluded.map((n) => n.why).join(" ")).toContain("Changes from the last 24 hours that you can still undo are not included.");
    expect(notIncluded.map((n) => n.why).join(" ")).toMatch(/Security bookkeeping, not included/);
  });

  it("carries the person's own chat rows with the nonce they were sent under, says what it is, and never the chat's marker token (BL#22546)", async () => {
    const p = await ready();
    const nonce = "N".repeat(22);
    expect((await call("/panel/api/chat/intent", { token: p.token, body: { nonce, text: "find me a soup" } })).status).toBe(200);
    const r = await p.download();
    expect(rowsOf(r.text, "chat_log").map((x) => [x.role, x.text, x.nonce])).toEqual([["user", "find me a soup", nonce]]);
    expect(parse(r.text)[0].field_notes).toEqual([{ table: "chat_log", field: "nonce", note: expect.stringContaining("pressed Send") }]);
    expect(Object.keys(parse(r.text)[0].tables)).not.toContain("chat_state");      // the marker token stays in the pod
  });
  it("a ten-megabyte journal comes out whole", { timeout: 90000 }, async () => {
    const p = await ready();
    await p.entry("seed so the facet exists");
    const big = "x".repeat(4800);
    await runInDurableObject(store("journal"), async (inst) => {
      for (let i = 0; i < 2200; i++) inst.sql(`INSERT INTO journal_entries (id, thing, day, text, updated_at) VALUES (?, 'alcohol', '2026-12-22', ?, 1);`, `big-${i}`, big);
    });
    const r = await p.download();
    expect(r.status).toBe(200);
    expect(r.text.length).toBeGreaterThan(10 * 1000 * 1000);
    const manifest = parse(r.text.slice(0, r.text.indexOf("\n")) )[0];
    expect(manifest.tables["journal/journal_entries"].rows).toBe(2201);
  });

  it("every panel facet is in the file, including one that was never touched", async () => {
    const p = await ready();
    const r = await p.download();
    const manifest = parse(r.text)[0];
    const facets = new Set(Object.keys(manifest.tables).filter((t) => t.includes("/")).map((t) => t.split("/")[0]));
    expect([...facets].sort()).toEqual(["health", "journal", "plans"]);
  });

  it("never holds a vector, edit history, Undo copy, session, challenge, key or passkey row", async () => {
    const p = await ready();
    await p.entry("Marked night", { ai_may_read: true });
    await p.plan("alcohol", "A plan");
    await runInDurableObject(store("journal"), async (inst) => { inst.sql(`INSERT INTO journal_vectors (item_id, hash, vec) VALUES ('v1', 'h', x'0102');`); });
    const r = await p.download();
    const tables = Object.keys(parse(r.text)[0].tables);
    for (const never of ["journal/journal_vectors", "journal/journal_ops", "plans/plans_ops", "journal/facet_op_prior", "journal/facet_receipts", "journal/journal_smart_use", "journal/facet_self", "passkeys", "panel_meta", "panel_sessions", "used_challenges", "failed_unlocks", "log_ack", "request_nonces"]) {
      expect(tables, never).not.toContain(never);
    }
    expect(r.text).not.toContain(p.token);
    expect(r.text).not.toContain(p.s.credentialId);      // a hint of 6 characters is the only trace of a device
    const devices = rowsOf(r.text, "devices");
    expect(devices).toHaveLength(1);
    expect(Object.keys(devices[0]).sort()).toEqual(["created_at", "disabled_at", "id_hint", "last_used_at"]);
    expect(devices[0].id_hint).toBe(p.s.credentialId.slice(0, 6));
  });

  it("needs a fresh tap for purpose export, in the pod's own tab: none, an erase tap, a frame tap and a replayed tap are all refused", async () => {
    const p = await ready();
    await p.entry("Mine");
    expect((await call("/panel/api/export", { token: p.token, body: {} })).status).toBeGreaterThanOrEqual(400);
    expect((await call("/panel/api/export", { token: p.token, body: { assertion: await p.tap("/panel/api/facet/journal/erase/begin") } })).status).toBeGreaterThanOrEqual(400);
    const b = await call("/panel/api/export/begin", { body: {}, token: p.token });
    expect((await call("/panel/api/export", { token: p.token, body: { assertion: await bareTap(p.s.auth, b.json.challenge) } })).status).toBe(401);      // no crossOrigin field: refused
    expect((await p.download({ top: false })).status).toBe(401);      // the iframe shape: BasalMind's page could lay something over the tap
    expect((await call("/panel/api/export", { body: { assertion: await p.tap("/panel/api/export/begin") } })).status).toBe(401);      // no session
    const a = await p.tap("/panel/api/export/begin");
    expect((await call("/panel/api/export", { token: p.token, body: { assertion: a } })).status).toBe(200);
    expect((await call("/panel/api/export", { token: p.token, body: { assertion: a } })).status).toBeGreaterThanOrEqual(400);      // a tap is used once
  });

  it("writes one access-log line saying it happened, never what was in it", async () => {
    const p = await ready();
    await p.entry("Secret words");
    expect((await p.download()).status).toBe(200);
    const rows = await runInDurableObject(root(), async (inst, state) => [...state.storage.sql.exec(`SELECT kind, detail FROM access_log WHERE kind = 'pod_exported';`)]);
    expect(rows).toEqual([{ kind: "pod_exported", detail: "{}" }]);
  });

  it("fails if a facet is defined (DEFS) but missing from the export: money and memoir join the file the day they are enabled", async () => {
    const { PANEL_FACETS } = await import("../../schema/dist/bundle.js");
    const defs = Object.keys((await import("../../src/facet_store.js")).DEFS_FOR_TEST ?? {});
    const p = await ready();
    const manifest = parse((await p.download()).text)[0];
    const exported = new Set(Object.keys(manifest.tables).filter((t) => t.includes("/")).map((t) => t.split("/")[0]));
    for (const f of Object.keys(PANEL_FACETS)) expect(exported.has(f), f).toBe(true);
    for (const f of defs) expect(exported.has(f) || !Object.hasOwn(PANEL_FACETS, f), f).toBe(true);      // a defined facet that is enabled must be exported
  });

  it("a table a facet gains later is exported by default", async () => {
    const p = await ready();
    await p.entry("x");
    await runInDurableObject(store("journal"), async (inst) => { inst.sql(`CREATE TABLE journal_future (id TEXT PRIMARY KEY, note TEXT) STRICT;`); inst.sql(`INSERT INTO journal_future VALUES ('f1', 'later');`); });
    expect(rowsOf((await p.download()).text, "journal/journal_future")).toEqual([{ id: "f1", note: "later" }]);
  });

  it("erase still empties the journal, and a download after it carries no entry (the devices stay)", async () => {
    const p = await ready();
    await p.entry("To be erased", { ai_may_read: true });
    await p.plan("alcohol", "A plan stays: only the journal was erased");
    const a = await p.tap("/panel/api/facet/journal/erase/begin", true);      // BL#22532: erase needs the pod's own tab
    expect((await call("/panel/api/facet/journal/erase", { token: p.token, body: { assertion: a } })).status).toBe(200);
    const r = await p.download();
    expect(rowsOf(r.text, "journal/journal_entries")).toEqual([]);
    expect(r.text).not.toContain("To be erased");
    expect(rowsOf(r.text, "devices")).toHaveLength(1);
  });
});

describe("the panel page", () => {
  it("releases a ready-but-unsaved export file wherever the token is dropped (lock, session end, a 401 all go through dropToken)", async () => {
    const js = (await call("/assets/panel.js", { method: "GET" })).text;
    const drop = js.slice(js.indexOf("function dropToken()"), js.indexOf("function dropToken()") + 400);
    expect(drop).toContain("exportDone();");
    expect(drop.indexOf("exportDone();")).toBeLessThan(drop.indexOf("token = null;"));
    expect(js).toMatch(/if \(res\.status === 401 && auth\) dropToken\(\);/);      // a 401 drops the token through the same function
    expect(js).toMatch(/function doLock\(\)[\s\S]{0,400}dropToken\(\)/);      // so does lock
  });
});

describe("the two exclusion lists", () => {
  it("the signed GET /export keeps its list EXACTLY (nothing the panel export changed leaks into it)", () => {
    // + chat_intents, chat_between_seen (PODS #34, R1 L1): own-AI bookkeeping leaves by neither export.
    expect([...EXCLUDED_TABLES].sort()).toEqual(["chat_between_seen", "chat_bundle", "chat_intents", "chat_state", "chat_turn_stats", "chat_turns_used", "consumed_grants", "grant_failures", "panel_sessions", "request_nonces", "used_challenges"]);
  });
  it("the panel list adds the device / bookkeeping tables and takes chat_bundle and chat_turn_stats back in", () => {
    for (const t of ["passkeys", "panel_meta", "failed_unlocks", "log_ack", "chat_intents", "chat_between_seen", "panel_sessions", "used_challenges", "request_nonces"]) expect(PANEL_ROOT_EXCLUDED.has(t), t).toBe(true);
    for (const t of ["chat_bundle", "chat_turn_stats", "chat_log", "access_log"]) expect(PANEL_ROOT_EXCLUDED.has(t), t).toBe(false);
  });
});

describe("dumpTables", () => {
  it("refuses a BLOB value instead of writing a corrupt file", () => {
    const sql = (q) => (q.includes("sqlite_master") ? [{ name: "t" }] : [{ id: 1, vec: new Uint8Array([1, 2]).buffer }]);
    expect(() => dumpTables(sql, new Set(), { strict: true })).toThrow(/BLOB/);      // the panel export
    expect(() => dumpTables(sql, new Set())).not.toThrow();      // the signed route behaves as it always did
  });
  it("buildExport keeps the v1 format", async () => {
    const out = await buildExport({ podId: "p", generatedAt: "t", tables: { "journal/x": [{ a: 1 }] } });
    expect(JSON.parse(out.split("\n")[0]).format).toBe("basalmind-pod-export-v1");
  });
});
