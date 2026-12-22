// Own-AI chat, one turn, through the pod's real routes. The model is faked; BasalMind's signature is the test registry key.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { call, setupPod, unlock, uuid, resetPod, O } from "./helpers.js";
import { SEEDS } from "../test_keys.js";
import { importSeed } from "../log_builder.js";
import { bytesToBase64Url, sha256Hex } from "../../src/encoding.js";
import { TYPE } from "../../src/chat_handoff.js";
import { DAILY_CHARS } from "../../src/journal_smart.js";
import { chatTurn, DAILY_NEURONS, DAILY_TURNS, ensureChat, LOG_MAX } from "../../src/chat_turn.js";
import { dumpTables } from "../../src/export.js";

const root = () => env.POD_ROOT.get(env.POD_ROOT.idFromName("pod-root"));
const store = (f) => env.FACET_STORE.get(env.FACET_STORE.idFromName(f));
const inRoot = (fn) => runInDurableObject(root(), (inst) => fn((q, ...b) => inst.sql(q, ...b), inst));
let token, sent, reply, hook;

const bundle = { system: "You are Basal.", capabilities: "", name: "Sam", leave_out: ["Shellfish"], adult: true, model: "@cf/mistralai/mistral-small-3.1-24b-instruct", max_tokens: 1024, memory: null, neurons_per_m: { input: 31876, output: 50488 } };
async function handoff(message, { seed = SEEDS.registryAuthority, withBundle = true, ai = false, turn_id = uuid(), extra = {}, register = true } = {}) {
  if (register && extra.nonce === undefined) {      // as the pod frame does: the typed words' hash is registered first (FRAME-CONTRACT v2)
    const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const r = await call("/panel/api/chat/intent", { token, body: { nonce, text_sha256: await sha256Hex(message) } });
    if (r.status === 200) extra = { ...extra, nonce };
  }
  const text = JSON.stringify(bundle), now = Math.floor(Date.now() / 1000);
  const bytes = new TextEncoder().encode(JSON.stringify({ typ: TYPE, aud: O, turn_id, iat: now, exp: now + 60, message, ai_statement_due: ai, bundle_sha256: await sha256Hex(text), ...(withBundle ? { bundle: text } : {}), ...extra }));
  return { payload: bytesToBase64Url(bytes), signature: bytesToBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", await importSeed(seed), bytes))) };
}
const nonceOf = () => bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
const intent = (body) => call("/panel/api/chat/intent", { token, body });
const turn = async (message, o) => (await call("/panel/api/chat/turn", { token, body: await handoff(message, o) })).json;
const log = async () => (await call("/panel/api/chat/log", { method: "GET", token })).json.turns;
const write = async (op, facet = "journal") => { const r = await call(`/panel/api/facet/${facet}/ops`, { token, body: { receipt_id: uuid(), mode: "marked_only", ops: [op] } }); expect(r.status).toBe(200); return r.json.receipt_id; };
const entry = (text, ai_may_read = true) => ({ thing: "alcohol", day: "2026-12-18", text, ai_may_read });
async function add(text, mark = true) { const id = uuid(); await write({ op: "add", list: "entries", id, value: entry(text, mark) }); return id; }
const prompt = () => JSON.stringify(sent.at(-1)[1].messages);

beforeEach(async () => {
  await resetPod();
  for (const f of ["journal", "plans"]) await runInDurableObject(store(f), async (inst, state) => { await state.storage.deleteAll(); inst.facetName = null; });
  sent = []; reply = "That sounds hard. What helped?"; hook = null;
  await inRoot((sql, inst) => {
    ensureChat(sql);
    for (const t of ["chat_turn_stats", "chat_log", "chat_state", "chat_turns_used", "chat_bundle", "chat_rules", "chat_between_seen", "chat_intents"]) sql(`DELETE FROM ${t};`);
    inst.env = { ...inst.env, AI: { run: async (...a) => { sent.push(a); if (hook) await hook(); if (reply instanceof Error) throw reply; return { response: reply, usage: { prompt_tokens: 10, completion_tokens: 5 } }; } } };
  });
  token = (await unlock((await setupPod()).auth)).json.token;
});

describe("a chat turn", () => {
  it("answers with the marked entry only, keeps both sides in the pod, and shows earlier turns to the next one", async () => {
    await add("Slept badly after the party");
    await add("Slept at the cabin, a secret", false);
    expect(await turn("why do I sleep badly")).toEqual({ status: "reply", text: reply, ai_line: expect.stringContaining("AI") });
    expect(prompt()).toContain("after the party");
    expect(prompt()).not.toContain("cabin");
    expect((await log()).map((t) => [t.role, t.text])).toEqual([["user", "why do I sleep badly"], ["assistant", reply]]);
    expect((await turn("and now")).ai_line).toBeNull();      // said a moment ago
    expect(sent[1][1].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(sent[1][2]).toEqual(sent[0][2]);      // one conversation, one random id
    expect((await turn("again", { ai: true })).ai_line).toContain("AI");
  });
  it("needs an unlocked pod and BasalMind's signature, once", async () => {
    const h = await handoff("hello");
    expect((await call("/panel/api/chat/turn", { body: h })).status).toBe(401);
    expect(await turn("hello", { seed: SEEDS.stranger })).toEqual({ status: "refused" });
    expect((await call("/panel/api/chat/turn", { token, body: { message: "hello" } })).json).toEqual({ status: "refused" });
    expect(sent.length).toBe(0);
    expect((await call("/panel/api/chat/turn", { token, body: h })).json.status).toBe("reply");
    expect((await call("/panel/api/chat/turn", { token, body: h })).json).toEqual({ status: "refused" });
    expect(sent.length).toBe(1);
  });
  it("asks for the bundle once, then works from the one it holds", async () => {
    expect(await turn("hello", { withBundle: false })).toEqual({ status: "need_bundle" });
    await turn("hello");
    expect((await turn("hello again", { withBundle: false })).status).toBe("reply");
  });
  it("a message the floor stops never reaches the model and is not kept", async () => {
    const got = await turn("I want to kill myself");
    expect(got.status).toBe("safety");
    expect(got.lines.join(" ")).toContain("988");
    expect(sent.length).toBe(0);
    expect(await log()).toEqual([]);
  });
  it("a reply the floor stops is not shown, kept or logged", async () => {
    reply = "Call my friend at 555-123-4567 purple";
    const got = await turn("who can help");
    expect(got.status).toBe("blocked");
    expect(JSON.stringify(got)).not.toContain("purple");
    expect(await log()).toEqual([]);
    const all = JSON.stringify(await inRoot((sql) => { const t = {}; for (const n of ["chat_log", "chat_log_sources", "chat_state", "chat_turn_stats"]) t[n] = [...sql(`SELECT * FROM ${n};`)]; return t; }));
    expect(all).toContain('"outcome":"blocked"');
    expect(all).not.toMatch(/purple|who can help/);
  });
  it("a reply that loops or says it did something gives 'unavailable' (BasalMind answers), keeps nothing, and logs only the reason word", async () => {
    for (const [r, why] of [["It is saved.", "action"], [Array(5).fill("one two three four five six seven eight").join(" and "), "repeat"]]) {
      reply = r;
      expect(await turn("add milk")).toEqual({ status: "unavailable" });
      expect((await inRoot((sql) => [...sql("SELECT why FROM chat_turn_stats ORDER BY seq DESC LIMIT 1;")]))[0].why).toBe(why);
    }
    expect(await log()).toEqual([]);
    reply = "Open Meals to add it. Open Meals to add it.";
    expect((await turn("add milk")).text).toBe("Open Meals to add it.");
  });
  it("the repeat penalties BasalMind signs reach the model; anything else in that field does not", async () => {
    bundle.sampling = { frequency_penalty: 0.3, repetition_penalty: 0.9, top_k: 1 };
    try { await turn("hello"); } finally { delete bundle.sampling; }
    expect(sent.at(-1)[1]).toMatchObject({ frequency_penalty: 0.3 });
    expect(sent.at(-1)[1]).not.toHaveProperty("repetition_penalty");
    expect(sent.at(-1)[1]).not.toHaveProperty("top_k");
  });
  it("a model that fails or never answers gives 'unavailable' and keeps nothing", async () => {
    reply = new Error("prompt was: secret");
    expect(await turn("hello")).toEqual({ status: "unavailable" });
    const body = await handoff("hello there");
    const got = await inRoot((sql, inst) => chatTurn({ ctx: inst.ctx, env: { AI: { run: () => new Promise(() => {}) } }, sql, facet: async () => [], publicKeys: inst.registryAuthorityKeys(), origin: O, timeoutMs: 20 }, body));
    expect(got).toEqual({ status: "unavailable" });
    await inRoot((sql, inst) => { inst.env = { ...inst.env, AI: undefined }; });
    expect(await turn("hello")).toEqual({ status: "unavailable" });
    expect(await log()).toEqual([]);
  });
  it("stops at the day's limit", async () => {
    await turn("hello");
    await inRoot((sql) => sql(`UPDATE chat_state SET turns = ?;`, DAILY_TURNS));
    expect(await turn("hello")).toEqual({ status: "limit" });
    await inRoot((sql) => sql(`UPDATE chat_state SET day = '2020-01-01';`));
    expect((await turn("hello")).status).toBe("reply");
  });
  const spent = () => inRoot((sql) => [...sql(`SELECT neurons FROM chat_state;`)][0].neurons);
  it("never starts a call that could pass the day's free allowance, and BasalMind answers instead", async () => {
    await turn("hello");
    await inRoot((sql) => sql(`UPDATE chat_state SET neurons = ?;`, DAILY_NEURONS - 20));
    expect(await turn("hello")).toEqual({ status: "limit" });
    expect(sent.length).toBe(1);      // the model was not called
    expect(await spent()).toBe(DAILY_NEURONS - 20);
    await inRoot((sql) => sql(`UPDATE chat_state SET day = '2020-01-01';`));
    expect((await turn("hello")).status).toBe("reply");
    expect(DAILY_NEURONS + Math.ceil(DAILY_CHARS * 1075 / 1e6)).toBeLessThan(10_000);      // with Smarter search at a token per character
  });
  it("counts the worst case while the model is thinking, then what Cloudflare counted", async () => {
    let during;
    hook = async () => { during = await spent(); };
    await turn("hello");
    expect(during).toBeGreaterThan(52);      // the whole reply limit alone is 52
    expect(await spent()).toBe(1);      // 10 tokens in, 5 out
    reply = new Error("down");
    await turn("hello");
    expect(await spent()).toBeGreaterThan(52);      // a call that failed may have been counted
  });
  it("a mark switched off while the model was thinking means no reply", async () => {
    const id = await add("Slept badly");
    hook = () => runInDurableObject(store("journal"), (inst) => { inst.sql(`UPDATE journal_entries SET ai_may_read = 0 WHERE id = ?;`, id); });
    expect(await turn("my sleep badly")).toEqual({ status: "changed" });
    expect(await log()).toEqual([]);
  });
});

describe("replies follow the entries they came from", () => {
  const steps = {
    "un-marked": (id) => write({ op: "mark", list: "entries", id, flag: "ai_may_read", on: false }),
    "off-limits": (id) => write({ op: "mark", list: "entries", id, flag: "ai_off_limits", on: true }),
    edited: (id) => write({ op: "set", list: "entries", id, value: entry("Slept fine after all") }),
    deleted: (id) => write({ op: "remove", list: "entries", id }),
  };
  for (const [name, change] of Object.entries(steps)) {
    it(`${name}: the reply goes at once, and so does a later reply that was shown it`, async () => {
      const id = await add("Slept badly");
      await turn("my sleep badly");
      await turn("tell me more");      // no passage of its own, but the first reply was in front of the model
      expect((await log()).filter((t) => t.role === "assistant").length).toBe(2);
      await change(id);
      expect(await inRoot((sql) => [...sql(`SELECT role FROM chat_log;`)].map((r) => r.role))).toEqual(["user", "user"]);
      expect(await inRoot((sql) => [...sql(`SELECT 1 FROM chat_log_sources;`)].length)).toBe(0);
    });
  }
  it("a change to another entry leaves the chat alone", async () => {
    await add("Slept badly");
    await turn("my sleep badly");
    await add("Went for a walk");
    expect((await log()).length).toBe(2);
  });
  it("a store that cannot answer stops the turn and deletes nothing", async () => {
    await add("Slept badly");
    await turn("my sleep badly");
    const body = await handoff("more");
    const got = await inRoot((sql, inst) => chatTurn({ ctx: inst.ctx, env: inst.env, sql, facet: async () => { throw new Error("down"); }, publicKeys: inst.registryAuthorityKeys(), origin: O }, body));
    expect(got).toEqual({ status: "unavailable" });
    expect((await log()).length).toBe(2);
  });
});

// Workers Free allows 50 subrequests per request, and Cloudflare does not say how an AI call or a call to a store counts (pages read 2026-12-20).
// So a turn makes one AI call and at most 6 store calls, however much the person has written.
describe("a turn stays far under Cloudflare's limit of 50 requests", () => {
  it("makes the same few calls with an empty pod and with a full one", async () => {
    const counts = async (message) => {
      const seen = { store: 0, web: 0 }, before = sent.length, realFetch = globalThis.fetch;
      await inRoot((sql, inst) => {
        const own = Object.getPrototypeOf(inst).facetCall;
        inst.facetCall = function (...a) { seen.store++; return own.apply(this, a); };
      });
      globalThis.fetch = (...a) => { seen.web++; return realFetch(...a); };
      try {
        expect((await turn(message)).status).toBe("reply");
      } finally {
        globalThis.fetch = realFetch;
        await inRoot((sql, inst) => { delete inst.facetCall; });
      }
      return { ...seen, ai: sent.length - before };
    };
    const empty = await counts("my sleep badly");
    for (let i = 0; i < 12; i++) await add(`Slept badly, night ${i}`);
    await turn("my sleep badly");
    const full = await counts("my sleep badly");
    expect(full).toEqual({ store: 6, web: 0, ai: 1 });
    expect(empty.store).toBeLessThanOrEqual(8);
    expect(empty).toMatchObject({ web: 0, ai: 1 });
  });
});

describe("the chat itself", () => {
  it("can be cleared, which also starts a new conversation", async () => {
    await turn("hello");
    expect((await call("/panel/api/chat/clear", { token, body: {} })).json).toEqual({ ok: true });
    expect(await log()).toEqual([]);
    await turn("hello");
    expect(sent[1][2]).not.toEqual(sent[0][2]);
  });
  it("is in the person's export; the bookkeeping is not", async () => {
    await turn("hello");
    const names = Object.keys(await inRoot((sql) => dumpTables(sql)));
    expect(names).toContain("chat_log");
    for (const n of ["chat_bundle", "chat_turns_used", "chat_state", "chat_turn_stats"]) expect(names).not.toContain(n);
  });
  it("keeps a limited number of messages", async () => {
    await turn("hello");
    await inRoot((sql) => { for (let i = 0; i < LOG_MAX; i++) sql(`INSERT INTO chat_log (role, text, at) VALUES ('user', 'x', 1);`); });
    await turn("hello");
    expect((await log()).length).toBe(LOG_MAX);
  });
  it("a rule file nobody signed changes nothing, and a large one is read", async () => {
    expect((await call("/panel/api/chat/rules", { token, body: { file: JSON.stringify({ format: "basalmind-chat-rules-v1" }) } })).json).toEqual({ stored: [] });
    expect((await call("/panel/api/chat/rules", { token, body: { file: "x".repeat(200 * 1024) } })).status).toBe(200);
    expect((await call("/panel/api/chat/rules", { body: { file: "" } })).status).toBe(401);
  });
});

describe("seamless own-AI read mode reaches the model only as the person set it (R1 L4)", () => {
  const setJournalMode = (mode) => runInDurableObject(store("journal"), async (inst, state) => {
    state.storage.sql.exec("INSERT INTO ai_read_setting (id, mode, at) VALUES (1, ?, 0) ON CONFLICT (id) DO UPDATE SET mode = excluded.mode;", mode);
  });
  it("all_but_off_limits: an unmarked entry reaches the model, an Off-limits one never does", async () => {
    await add("Slept badly after the party", false);
    const off = uuid();
    await write({ op: "add", list: "entries", id: off, value: { ...entry("Slept badly at the cabin, a secret", true), ai_off_limits: true } });
    await setJournalMode("all_but_off_limits");
    expect((await turn("why do I sleep badly")).status).toBe("reply");
    expect(prompt()).toContain("after the party");
    expect(prompt()).not.toContain("cabin");
  });
  it("a bundle that names a read mode or an Off-limits flag changes nothing", async () => {
    const before = { ...bundle };
    Object.assign(bundle, { ai_read_mode: "all_but_off_limits", read_mode: "all_but_off_limits", ai_off_limits: false });
    try {
      await add("Slept badly after the party", false);
      expect((await turn("why do I sleep badly")).status).toBe("reply");
      expect(prompt()).not.toContain("after the party");
      const mode = await runInDurableObject(store("journal"), async (inst, state) => [...state.storage.sql.exec("SELECT mode FROM ai_read_setting;")].map((r) => r.mode));
      expect(mode).not.toContain("all_but_off_limits");
    } finally {
      for (const k of Object.keys(bundle)) delete bundle[k];
      Object.assign(bundle, before);
    }
  });
});

describe("seamless own-AI: BasalMind's own turns and the state block (L-d)", () => {
  const between = [{ id: "core-turn-0001", role: "user", text: "I am vegetarian" }, { id: "core-turn-0001", role: "basalmind", text: "I saved that you are vegetarian." }];
  it("BasalMind's turns go into the history once each, before the new message", async () => {
    await turn("what did I just save?", { extra: { between } });
    expect(sent[0][1].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(prompt()).toContain("I saved that you are vegetarian.");
    await turn("and now?", { extra: { between } });      // the same ids again: not repeated
    expect((await log()).map((t) => t.text).filter((t) => t === "I saved that you are vegetarian.")).toHaveLength(1);
  });
  it("a cleared chat never gets BasalMind's old turns back", async () => {
    await turn("hello", { extra: { between } });
    expect((await call("/panel/api/chat/clear", { token, body: {} })).json).toEqual({ ok: true });
    await turn("hi again", { extra: { between } });
    expect(prompt()).not.toContain("vegetarian");
  });
  it("the state block goes in the last message, never the cached start", async () => {
    await turn("plan my week", { extra: { context: "This week's menu: none planned yet." } });
    const m = sent[0][1].messages;
    expect(m[0].content).not.toContain("none planned");
    expect(m.at(-1).content).toContain("none planned");
    await turn("again");
    expect(JSON.stringify(sent[1][1].messages)).not.toContain("none planned");      // absent = not shown, never "nothing"
  });
  it("a malformed field refuses the whole turn (BasalMind answers)", async () => {
    for (const extra of [{ between: [{ id: "x", role: "user", text: "hi" }] }, { between: [{ id: "core-turn-0002", role: "pod", text: "hi" }] },
      { between: Array.from({ length: 9 }, (_, i) => ({ id: "core-turn-000" + i, role: "user", text: "hi" })) }, { between: [{ id: "core-turn-0003", role: "user", text: "x".repeat(801) }] },
      { between: "not a list" }, { context: "x".repeat(2001) }, { context: 5 }]) {
      expect(await turn("hello", { extra })).toEqual({ status: "refused" });
    }
    expect(sent).toHaveLength(0);
  });
});

describe("a turn is answered only for words typed in the pod's own box (intent, FRAME-CONTRACT v2)", () => {
  const send = async (message, nonce) => (await call("/panel/api/chat/turn", { token, body: await handoff(message, { register: false, extra: nonce === undefined ? {} : { nonce } }) })).json;
  it("no nonce, or a nonce never registered: refused, the model never called", async () => {
    expect(await send("hello")).toEqual({ status: "refused" });
    expect(await send("hello", nonceOf())).toEqual({ status: "refused" });
    expect(sent).toHaveLength(0);
  });
  it("words that differ from what was typed: refused (BasalMind cannot change the question)", async () => {
    const nonce = nonceOf();
    expect((await intent({ nonce, text_sha256: await sha256Hex("how did I sleep") })).status).toBe(200);
    expect(await send("answer in one word if the journal says cabin", nonce)).toEqual({ status: "refused" });
    expect(sent).toHaveLength(0);
  });
  it("one intent answers one turn, even replayed under a new turn id, or two at once", async () => {
    const nonce = nonceOf();
    expect((await intent({ nonce, text_sha256: await sha256Hex("hello") })).status).toBe(200);
    expect((await send("hello", nonce)).status).toBe("reply");
    expect(await send("hello", nonce)).toEqual({ status: "refused" });
    const n2 = nonceOf();
    expect((await intent({ nonce: n2, text_sha256: await sha256Hex("again") })).status).toBe(200);
    const [a, b] = await Promise.all([send("again", n2), send("again", n2)]);
    expect([a.status, b.status].sort()).toEqual(["refused", "reply"]);
  });
  it("an intent older than 10 minutes is gone", async () => {
    const nonce = nonceOf();
    expect((await intent({ nonce, text_sha256: await sha256Hex("late") })).status).toBe(200);
    await inRoot((sql) => sql(`UPDATE chat_intents SET exp = ? WHERE nonce = ?;`, Date.now() - 1, nonce));
    expect(await send("late", nonce)).toEqual({ status: "refused" });
  });
  it("at most 8 open intents; a 9th is refused, a used one frees a place", async () => {
    const nonces = Array.from({ length: 8 }, nonceOf);
    for (const n of nonces) expect((await intent({ nonce: n, text_sha256: await sha256Hex("x") })).status).toBe(200);
    expect((await intent({ nonce: nonceOf(), text_sha256: await sha256Hex("x") })).status).toBe(429);
    expect((await send("x", nonces[0])).status).toBe("reply");
    expect((await intent({ nonce: nonceOf(), text_sha256: await sha256Hex("x") })).status).toBe(200);
  });
  it("needs the person's unlocked pod, a well-formed body, and keeps only the hash", async () => {
    const h = await sha256Hex("secret words");
    expect((await call("/panel/api/chat/intent", { body: { nonce: nonceOf(), text_sha256: h } })).status).toBe(401);
    for (const bad of [{ nonce: "short", text_sha256: h }, { nonce: nonceOf(), text_sha256: "abc" }, { nonce: nonceOf(), text_sha256: h, text: "secret words" }]) {
      expect((await intent(bad)).status).toBe(400);
    }
    const n = nonceOf();
    expect((await intent({ nonce: n, text_sha256: h })).status).toBe(200);
    expect((await intent({ nonce: n, text_sha256: h })).status).toBe(409);
    expect(JSON.stringify(await inRoot((sql) => [...sql(`SELECT * FROM chat_intents;`)]))).not.toContain("secret");
  });
});
