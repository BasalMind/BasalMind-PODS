// Seamless own-AI read mode (DESIGN-SEAMLESS.md P2, Jonah 2026-12-22): "marked_only" (today, and the default) or "all_but_off_limits" (every
// journal entry and plan except the ones marked Off-limits). Set only by the person, with a fresh passkey tap bound to the mode; nothing BasalMind
// sends can set it.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod, assertion } from "./helpers.js";
import { PanelIn } from "../../schema/postmessage.js";

const store = (f) => env.FACET_STORE.get(env.FACET_STORE.idFromName(f));
const readable = (f) => runInDurableObject(store(f), async (inst, state) => [...state.storage.sql.exec("SELECT text FROM ai_readable_passages ORDER BY text;")].map((r) => r.text));

beforeEach(async () => {
  await resetPod();
  for (const f of ["journal", "plans"]) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
});

async function ready() {
  const s = await setupPod();
  const token = (await unlock(s.auth)).json.token;
  const ops = (f, op) => call(`/panel/api/facet/${f}/ops`, { token, body: { receipt_id: uuid(), ops: [op] } });
  const entry = (text, extra = {}) => ops("journal", { op: "add", list: "entries", id: uuid(), value: { thing: "alcohol", day: "2026-12-22", text, ...extra } });
  const plan = (list, text, extra = {}) => ops("plans", { op: "add", list, id: uuid(), value: { text, ...extra } });
  // A fresh assertion whose challenge was asked for `askedFor` (helpers.assertion posts {} to begin; this one posts the mode).
  const tap = async (askedFor) => {
    const begin = (path, body) => call(path, { body, token });
    const b = await begin("/panel/api/ai-read-mode/begin", { mode: askedFor });
    expect(b.status).toBe(200);
    return assertionFor(s.auth, b.json.challenge);
  };
  const setMode = (mode, a) => call("/panel/api/ai-read-mode", { token, body: { mode, assertion: a } });
  const getMode = async () => (await call("/panel/api/ai-read-mode", { method: "GET", token })).json.mode;
  return { s, token, entry, plan, tap, setMode, getMode };
}

// helpers.assertion() asks its own begin; here the challenge already exists, so sign it directly the same way.
import { PANEL_POD } from "./constants.js";
async function assertionFor(auth, challenge) {
  const a = await auth.get({ challenge, origin: PANEL_POD.origin, crossOrigin: true, topOrigin: PANEL_POD.app });
  return { challenge, credential_id: a.credentialId, client_data_json: a.clientDataJSON, authenticator_data: a.authenticatorData, signature: a.signature };
}

describe("ai read mode", () => {
  it("is marked_only by default: an unmarked entry or plan is never readable", async () => {
    const p = await ready();
    expect((await p.entry("Unmarked night")).status).toBe(200);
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
    expect((await p.setMode("all_but_off_limits", await p.tap("all_but_off_limits"))).status).toBe(200);
    expect(await p.getMode()).toBe("all_but_off_limits");
    expect(await readable("journal")).toEqual(["Ordinary day"]);
    expect(await readable("plans")).toEqual(["Weekends only"]);
    await p.entry("Written after the switch");      // a new entry is readable in this mode
    expect(await readable("journal")).toEqual(["Ordinary day", "Written after the switch"]);
    expect((await p.setMode("marked_only", await p.tap("marked_only"))).status).toBe(200);      // and back
    expect(await readable("journal")).toEqual([]);
  });

  it("needs a fresh tap bound to the SAME mode, used once; a session alone is not enough", async () => {
    const p = await ready();
    expect((await p.setMode("all_but_off_limits")).status).toBeGreaterThanOrEqual(400);
    const forOther = await p.tap("marked_only");
    expect((await p.setMode("all_but_off_limits", forOther)).status).toBeGreaterThanOrEqual(400);
    const a = await p.tap("all_but_off_limits");
    expect((await p.setMode("all_but_off_limits", a)).status).toBe(200);
    expect((await p.setMode("all_but_off_limits", a)).status).toBeGreaterThanOrEqual(400);      // single use
    expect((await call("/panel/api/ai-read-mode/begin", { token: p.token, body: { mode: "everything" } })).status).toBe(400);
    expect((await call("/panel/api/ai-read-mode/begin", { body: { mode: "all_but_off_limits" } })).status).toBeGreaterThanOrEqual(400);      // no session
  });

  it("an unlock assertion (another purpose) cannot set the mode", async () => {
    const p = await ready();
    const a = await assertion(p.s.auth, "/panel/api/unlock/begin");
    expect((await p.setMode("all_but_off_limits", a)).status).toBeGreaterThanOrEqual(400);
    expect(await p.getMode()).toBe("marked_only");
  });

  it("logs that the mode changed and which, never an entry", async () => {
    const p = await ready();
    await p.entry("Words that must not be logged");
    await p.setMode("all_but_off_limits", await p.tap("all_but_off_limits"));
    const log = await runInDurableObject(env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root")), async (inst, state) =>
      [...state.storage.sql.exec(`SELECT kind, detail FROM access_log WHERE kind = 'ai_read_mode_set';`)]);
    expect(log.length).toBe(1);
    expect(JSON.stringify(log)).toContain("all_but_off_limits");
    expect(JSON.stringify(log)).not.toContain("must not be logged");
  });
});

describe("nothing BasalMind sends can set the read mode (the boundary)", () => {
  const raw = { ...import.meta.glob("../../src/*.js", { query: "?raw", import: "default", eager: true }),
    ...import.meta.glob("../../schema/postmessage.js", { query: "?raw", import: "default", eager: true }) };
  const src = (p) => { const t = raw[`../../${p}`]; if (typeof t !== "string") throw new Error(`no source ${p}`); return t; };
  it("the signed chat bundle, the signed rule file and the page channel never name it", () => {
    for (const f of ["src/chat_handoff.js", "src/chat_rules.js", "src/chat_turn.js", "schema/postmessage.js"]) {
      expect(src(f)).not.toMatch(/read_?mode|ai_off_limits|ai_read_setting/i);
    }
  });
  it("only the passkey route sets it", () => {
    const idx = src("src/index.js");
    expect(idx.match(/facetCall\("setReadMode"/g).length).toBe(3);      // the set, the rest of the facets, the put-back on failure
    expect(idx).toMatch(/P\.confirmReadMode\(s, b\.assertion, mode\);\n\s+const before/);      // the tap is checked before any write
    for (const f of ["src/chat_handoff.js", "src/chat_turn.js", "src/chat_retrieve.js", "src/journal_smart.js"]) expect(src(f)).not.toContain("setReadMode");
  });
  it("no page message can carry it", () => {
    for (const m of [{ type: "ai_read_mode", mode: "all_but_off_limits" }, { type: "show", facet: "journal", mode: "all_but_off_limits" }, { type: "lock", mode: "x" }]) {
      expect(PanelIn.safeParse(m).success).toBe(false);
    }
  });
});
