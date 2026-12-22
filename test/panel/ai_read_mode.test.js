// Seamless own-AI read mode (DESIGN-SEAMLESS.md P2, Jonah 2026-12-22): "marked_only" (today, and the default) or "all_but_off_limits" (every
// journal entry and plan except the ones marked Off-limits). Off-limits ALWAYS wins, in both modes. Set only by the person with a fresh passkey
// tap bound to the mode; letting the AI read MORE only from the pod's own top-level tab. The two flags change only by their own "mark" op.
// Behavior tests (R1/R2 review of PODS #32), not source pattern checks.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod, assertion } from "./helpers.js";
import { PanelIn, PanelOut } from "../../schema/postmessage.js";
import { PANEL_POD } from "./constants.js";

const store = (f) => env.FACET_STORE.get(env.FACET_STORE.idFromName(f));
const inStore = (f, fn) => runInDurableObject(store(f), async (inst, state) => fn((q, ...b) => [...state.storage.sql.exec(q, ...b)], inst));
const readable = (f) => inStore(f, (sql) => sql("SELECT text FROM ai_readable_passages ORDER BY text;").map((r) => r.text));

beforeEach(async () => {
  await resetPod();
  for (const f of ["journal", "plans"]) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

// top: a top-level pod tab (crossOrigin false, no topOrigin); otherwise the iframe shape (crossOrigin true, topOrigin = the app).
async function assertionFor(auth, challenge, top) {
  const a = await auth.get(top ? { challenge, origin: PANEL_POD.origin, crossOrigin: false } : { challenge, origin: PANEL_POD.origin, crossOrigin: true, topOrigin: PANEL_POD.app });
  return { challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature };
}

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  let cur = "marked_only";      // the mode this "screen" was drawn for; every write names it, as the panel does
  const ops = (f, list, body) => call(`/panel/api/facet/${f}/ops`, { token, body: { receipt_id: uuid(), mode: cur, ...body } });
  const op = (f, o, extra = {}) => ops(f, null, { ops: [o], ...extra });
  const entry = async (text, extra = {}) => { const id = uuid(); expect((await op("journal", { op: "add", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text, ...extra } })).status).toBe(200); return id; };
  const plan = async (list, text, extra = {}) => { const id = uuid(); expect((await op("plans", { op: "add", list, id, value: { text, ...extra } })).status).toBe(200); return id; };
  const mark = (f, list, id, flag, on, extra) => op(f, { op: "mark", list, id, flag, on }, extra);
  const tap = async (askedFor, { top = askedFor === "all_but_off_limits" } = {}) => {
    const b = await call("/panel/api/ai-read-mode/begin", { body: { mode: askedFor }, token });
    expect(b.status).toBe(200);
    return assertionFor(s.auth, b.json.challenge, top);
  };
  const setMode = (mode, a) => call("/panel/api/ai-read-mode", { token, body: { mode, assertion: a } });
  const toMode = async (mode) => { expect((await setMode(mode, await tap(mode))).status).toBe(200); cur = mode; };
  const getMode = async () => (await call("/panel/api/ai-read-mode", { method: "GET", token })).json.mode;
  return { s, token, op, entry, plan, mark, tap, setMode, toMode, getMode };
}

describe("ai read mode", () => {
  it("is marked_only by default: an unmarked entry or plan is never readable", async () => {
    const p = await ready();
    await p.entry("Unmarked night");
    await p.entry("Marked night", { ai_may_read: true });
    await p.plan("alcohol", "Unmarked plan");
    expect(await p.getMode()).toBe("marked_only");
    expect(await readable("journal")).toEqual(["Marked night"]);
    expect(await readable("plans")).toEqual([]);
  });

  it("all_but_off_limits: everything except Off-limits, in the journal AND the plans, from the next query", async () => {
    const p = await ready();
    await p.entry("Ordinary day");
    await p.entry("Private night", { ai_off_limits: true });
    await p.plan("alcohol", "Weekends only");
    await p.plan("tobacco", "Not this one", { ai_off_limits: true });
    await p.toMode("all_but_off_limits");
    expect(await p.getMode()).toBe("all_but_off_limits");
    expect(await readable("journal")).toEqual(["Ordinary day"]);
    expect(await readable("plans")).toEqual(["Weekends only"]);
    await p.entry("Written after the switch");
    expect(await readable("journal")).toEqual(["Ordinary day", "Written after the switch"]);
    await p.toMode("marked_only");
    expect(await readable("journal")).toEqual([]);
  });

  it("Off-limits always wins: marked readable, then Off-limits, then back to marked_only stays unreadable (R2 #2)", async () => {
    const p = await ready();
    const id = await p.entry("Both marks", { ai_may_read: true });
    await p.toMode("all_but_off_limits");
    expect((await p.mark("journal", "entries", id, "ai_off_limits", true)).status).toBe(200);
    await p.toMode("marked_only");
    expect(await readable("journal")).toEqual([]);
    const both = await p.entry("Marked and off-limits", { ai_may_read: true, ai_off_limits: true });
    expect(both).toBeTruthy();
    expect(await readable("journal")).toEqual([]);
  });

  it("a text save never changes a flag, whether it sends one or leaves it out (R2 #3, R1 M1)", async () => {
    const p = await ready();
    const id = await p.entry("Old words", { ai_may_read: true, ai_off_limits: true });
    for (const value of [{ thing: "alcohol", day: "2026-12-22", text: "New words" }, { thing: "alcohol", day: "2026-12-22", text: "Newer", ai_may_read: false, ai_off_limits: false }]) {
      expect((await p.op("journal", { op: "set", list: "entries", id, value })).status).toBe(200);
      expect(await inStore("journal", (sql) => sql("SELECT ai_may_read, ai_off_limits FROM journal_entries WHERE id = ?;", id))).toEqual([{ ai_may_read: 1, ai_off_limits: 1 }]);
    }
    const pid = await p.plan("alcohol", "Plan", { ai_off_limits: true });
    expect((await p.op("plans", { op: "set", list: "alcohol", id: pid, value: { text: "Plan v2" } })).status).toBe(200);
    expect(await inStore("plans", (sql) => sql("SELECT ai_off_limits FROM plans_alcohol;"))).toEqual([{ ai_off_limits: 1 }]);
  });

  it("a mark op changes one flag only, and a bad one is refused", async () => {
    const p = await ready();
    const id = await p.entry("Words", { ai_may_read: true });
    expect((await p.mark("journal", "entries", id, "ai_off_limits", true)).status).toBe(200);
    expect(await inStore("journal", (sql) => sql("SELECT text, ai_may_read, ai_off_limits FROM journal_entries;"))).toEqual([{ text: "Words", ai_may_read: 1, ai_off_limits: 1 }]);
    for (const bad of [{ op: "mark", list: "entries", id, flag: "text", on: true }, { op: "mark", list: "entries", id, flag: "ai_off_limits", on: 1 },
      { op: "mark", list: "entries", id, flag: "ai_off_limits", on: true, value: { text: "x" } }, { op: "mark", list: "nope", id, flag: "ai_off_limits", on: true }]) {
      expect((await p.op("journal", bad)).status).toBe(400);
    }
    expect((await p.mark("journal", "entries", uuid(), "ai_off_limits", true)).status).toBe(404);
  });

  it("an op made for another mode is refused with mode_changed (a second device changed it, R1 H2)", async () => {
    const p = await ready();
    const id = await p.entry("Words");
    await p.toMode("all_but_off_limits");
    const r = await p.mark("journal", "entries", id, "ai_may_read", true, { mode: "marked_only" });
    expect([r.status, r.json.error]).toEqual([409, "mode_changed"]);
    expect((await p.mark("journal", "entries", id, "ai_off_limits", true, { mode: "all_but_off_limits" })).status).toBe(200);
  });

  it("an Off-limits mark drops the entry's search data at once (R2 #7)", async () => {
    const p = await ready();
    const id = await p.entry("Searchable", { ai_may_read: true });
    await inStore("journal", (sql) => { sql("CREATE TABLE IF NOT EXISTS journal_vectors (item_id TEXT PRIMARY KEY, hash TEXT NOT NULL, vec BLOB NOT NULL) STRICT;"); sql("INSERT INTO journal_vectors VALUES (?, 'h', x'00');", id); });
    await p.mark("journal", "entries", id, "ai_off_limits", true);
    expect(await inStore("journal", (sql) => sql("SELECT item_id FROM journal_vectors;"))).toEqual([]);
  });

  it("needs a fresh tap bound to the SAME mode, used once; a session alone is not enough", async () => {
    const p = await ready();
    expect((await p.setMode("all_but_off_limits")).status).toBeGreaterThanOrEqual(400);
    expect((await p.setMode("all_but_off_limits", await p.tap("marked_only", { top: true }))).status).toBeGreaterThanOrEqual(400);
    const a = await p.tap("all_but_off_limits");
    expect((await p.setMode("all_but_off_limits", a)).status).toBe(200);
    expect((await p.setMode("all_but_off_limits", a)).status).toBeGreaterThanOrEqual(400);      // single use
    expect((await call("/panel/api/ai-read-mode/begin", { token: p.token, body: { mode: "everything" } })).status).toBe(400);
    expect((await call("/panel/api/ai-read-mode/begin", { body: { mode: "all_but_off_limits" } })).status).toBeGreaterThanOrEqual(400);
  });

  it("the same assertion sent twice at once sets the mode once (R2 #6)", async () => {
    const p = await ready();
    const a = await p.tap("all_but_off_limits");
    const [x, y] = await Promise.all([p.setMode("all_but_off_limits", a), p.setMode("all_but_off_limits", a)]);
    expect([x.status, y.status].filter((s) => s === 200)).toHaveLength(1);
  });

  it("letting the AI read MORE needs the pod's own tab; less is fine from the frame (R2 #5)", async () => {
    const p = await ready();
    expect((await p.setMode("all_but_off_limits", await p.tap("all_but_off_limits", { top: false }))).status).toBe(401);
    expect(await p.getMode()).toBe("marked_only");
    await p.toMode("all_but_off_limits");
    expect((await p.setMode("marked_only", await p.tap("marked_only", { top: false }))).status).toBe(200);
    expect(PanelOut.safeParse({ type: "open_pod_tab", facet: "journal" }).success).toBe(true);
    expect(PanelOut.safeParse({ type: "open_pod_tab", facet: "journal", url: "https://x" }).success).toBe(false);
  });

  it("an unlock assertion (another purpose) cannot set the mode", async () => {
    const p = await ready();
    const a = await assertion(p.s.auth, "/panel/api/unlock/begin");
    expect((await p.setMode("all_but_off_limits", a)).status).toBeGreaterThanOrEqual(400);
    expect(await p.getMode()).toBe("marked_only");
  });

  it("a failed plans write puts the journal back; if the facets still disagree, GET says mixed, never the narrower mode (R2 #4, R1 M2)", async () => {
    const p = await ready();
    await runInDurableObject(store("plans"), async (inst) => { inst.setReadMode = () => { throw new Error("down"); }; });
    expect((await p.setMode("all_but_off_limits", await p.tap("all_but_off_limits"))).status).toBeGreaterThanOrEqual(500);
    expect(await inStore("journal", (sql) => sql("SELECT mode FROM ai_read_setting;").map((r) => r.mode))).not.toContain("all_but_off_limits");
    await inStore("journal", (sql) => sql("INSERT INTO ai_read_setting (id, mode, at) VALUES (1, 'all_but_off_limits', 0) ON CONFLICT (id) DO UPDATE SET mode = excluded.mode;"));
    expect(await p.getMode()).toBe("mixed");
    await runInDurableObject(store("plans"), async (inst) => { delete inst.setReadMode; });
  });

  it("an older pod's journal (no ai_off_limits column, the old marked-only view) is upgraded on first use", async () => {
    const p = await ready();
    await p.entry("Marked before the upgrade", { ai_may_read: true });
    await runInDurableObject(store("journal"), async (inst, state) => {
      state.storage.sql.exec("DROP VIEW IF EXISTS ai_readable_passages;");
      state.storage.sql.exec("ALTER TABLE journal_entries DROP COLUMN ai_off_limits;");
      state.storage.sql.exec("DROP TABLE ai_read_setting;");
      state.storage.sql.exec("CREATE VIEW ai_readable_passages AS SELECT id AS entry_id, text, day, thing FROM journal_entries WHERE ai_may_read = 1;");
      inst.facetName = null;
    });
    expect(await p.getMode()).toBe("marked_only");
    expect(await readable("journal")).toEqual(["Marked before the upgrade"]);
    expect(await inStore("journal", (sql) => sql("PRAGMA table_info(journal_entries);").map((c) => c.name))).toContain("ai_off_limits");
  });

  it("logs that the mode changed and which, never an entry", async () => {
    const p = await ready();
    await p.entry("Words that must not be logged");
    await p.toMode("all_but_off_limits");
    const log = await runInDurableObject(env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root")), async (inst, state) =>
      [...state.storage.sql.exec(`SELECT kind, detail FROM access_log WHERE kind = 'ai_read_mode_set';`)]);
    expect(log.length).toBe(1);
    expect(JSON.stringify(log)).toContain("all_but_off_limits");
    expect(JSON.stringify(log)).not.toContain("must not be logged");
  });

  it("no page message can carry it", () => {
    for (const m of [{ type: "ai_read_mode", mode: "all_but_off_limits" }, { type: "show", facet: "journal", mode: "all_but_off_limits" }, { type: "lock", mode: "x" }]) {
      expect(PanelIn.safeParse(m).success).toBe(false);
    }
  });
});

describe("read mode, second review (R1 N1/N3/N5, R2 A and the crossOrigin residual)", () => {
  it("a save that edits the text AND moves a switch is undone in one go (N1)", async () => {
    const p = await ready();
    const id = await p.entry("Old words");
    const r = await p.op("journal", null);
    expect(r.status).toBeGreaterThanOrEqual(400);      // no ops at all: refused
    const save = await call("/panel/api/facet/journal/ops", { token: p.token, body: { receipt_id: uuid(), mode: "marked_only", ops: [
      { op: "set", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text: "New words" } }, { op: "mark", list: "entries", id, flag: "ai_off_limits", on: true }] } });
    expect(save.status).toBe(200);
    const undo = await call("/panel/api/facet/journal/undo", { token: p.token, body: { receipt_id: save.json.receipt_id } });
    expect(undo.status).toBe(200);
    expect(await inStore("journal", (sql) => sql("SELECT text, ai_off_limits FROM journal_entries;"))).toEqual([{ text: "Old words", ai_off_limits: 0 }]);
  });
  it("a mark naming an inherited list name or a bad id is a 400, never a 500 (N3)", async () => {
    const p = await ready();
    const id = await p.entry("Words");
    for (const list of ["__proto__", "constructor", "toString"]) expect((await p.mark("journal", list, id, "ai_off_limits", true)).status).toBe(400);
    expect((await p.mark("journal", "entries", "not-a-uuid", "ai_off_limits", true)).status).toBe(400);
  });
  it("every write that adds, sets or marks names a real mode; removes alone do not need one (N5)", async () => {
    const p = await ready();
    const id = await p.entry("Words");
    const send = (body) => call("/panel/api/facet/journal/ops", { token: p.token, body: { receipt_id: uuid(), ...body } });
    for (const mode of [undefined, "mixed", "everything"]) {
      expect((await send({ mode, ops: [{ op: "mark", list: "entries", id, flag: "ai_off_limits", on: true }] })).status).toBe(400);
    }
    expect((await send({ ops: [{ op: "remove", list: "entries", id }] })).status).toBe(200);
  });
  it("remove then add of the same id in one receipt is refused: flags change only by a mark (R2 A)", async () => {
    const p = await ready();
    const id = await p.entry("Words", { ai_may_read: true, ai_off_limits: true });
    const r = await call("/panel/api/facet/journal/ops", { token: p.token, body: { receipt_id: uuid(), mode: "marked_only", ops: [
      { op: "remove", list: "entries", id }, { op: "add", list: "entries", id, value: { thing: "alcohol", day: "2026-12-22", text: "Words" } }] } });
    expect(r.status).toBe(400);
    expect(await inStore("journal", (sql) => sql("SELECT ai_may_read, ai_off_limits FROM journal_entries;"))).toEqual([{ ai_may_read: 1, ai_off_limits: 1 }]);
  });
  it("widening needs crossOrigin STATED false: a missing value counts as framed (R2 residual)", async () => {
    const p = await ready();
    const b = await call("/panel/api/ai-read-mode/begin", { body: { mode: "all_but_off_limits" }, token: p.token });
    const a = await p.s.auth.get({ challenge: b.json.challenge, origin: PANEL_POD.origin });      // the soft authenticator leaves crossOrigin out
    const r = await p.setMode("all_but_off_limits", { challenge: b.json.challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature });
    expect(r.status).toBe(401);
    expect(await p.getMode()).toBe("marked_only");
  });
});

describe("the Smarter search note says what the model reads in the CURRENT read mode (FREEZE-WORDS, 12-22)", () => {
  it("never claims only marked entries are read when the mode is all-but-off-limits", async () => {
    const { smartNote } = await import("../../panel/journal.js");
    expect(smartNote({ mode: "all_but_off_limits" })).toContain("every entry except the ones you keep off-limits");
    expect(smartNote({ mode: "all_but_off_limits" })).not.toMatch(/you marked|you let it read/);
    expect(smartNote({ mode: "marked_only" })).toContain("the entries you let it read");
    for (const r of [null, undefined, { failed: true, mode: "marked_only" }, { mode: "other" }]) expect(smartNote(r)).toContain("the entries it may read");
  });
});
