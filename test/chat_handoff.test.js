// A chat turn is answered here only with BasalMind's signature, for this pod, in time, once.
import { describe, it, expect } from "vitest";
import { freshPod, runInDurableObject } from "./helpers.js";
import { SEEDS } from "./test_keys.js";
import { importSeed, multikeyOfSeed } from "./log_builder.js";
import core from "./vectors/pod_chat_rules_vectors.json";
import { base64UrlToBytes, bytesToBase64Url, encodeEd25519Multikey, sha256Hex } from "../src/encoding.js";
import { MAX_PAYLOAD_BYTES, MAX_TOKENS, TYPE, ensureTurns, heldBundle, keepBundle, takeTurn, verifyHandoff } from "../src/chat_handoff.js";

const NOW = 1_800_000_000;
const ORIGIN = "https://pod.example";
const bundle = (over = {}) => ({ system: "You are Basal.", capabilities: "", name: "Sam", leave_out: ["Shellfish"], adult: true, model: "@cf/mistralai/mistral-small-3.1-24b-instruct",
  max_tokens: 1024, memory: null, neurons_per_m: { input: 31876, output: 50488 }, ...over });
const doc = (over = {}) => ({ typ: TYPE, aud: ORIGIN, turn_id: "turn-00000001", iat: NOW, exp: NOW + 60, message: "I slept badly", ai_statement_due: true, bundle: bundle(), ...over });
// as core does: the bundle travels as text, named by its hash
const signed = async (d, seed = SEEDS.registryAuthority) => {
  if (d.bundle && typeof d.bundle === "object") { const text = JSON.stringify(d.bundle); d = { ...d, bundle: text, bundle_sha256: d.bundle_sha256 ?? (await sha256Hex(text)) }; }
  const bytes = new TextEncoder().encode(typeof d === "string" ? d : JSON.stringify(d));
  return { payload: bytesToBase64Url(bytes), signature: bytesToBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", await importSeed(seed), bytes))) };
};
const verify = async (body, over = {}) => verifyHandoff(body, { publicKeys: [await multikeyOfSeed(SEEDS.registryAuthority)], origin: ORIGIN, now: NOW, ...over });

describe("chat handoff", () => {
  it("a good one gives the message and the known fields only", async () => {
    const got = await verify(await signed(doc({ bundle: bundle({ something_new: "later", max_tokens: 9999 }) })));
    expect(got).toMatchObject({ turnId: "turn-00000001", message: "I slept badly", aiStatementDue: true, bundle: { leaveOut: ["Shellfish"], maxTokens: MAX_TOKENS, reasoningEffort: null } });
    expect(JSON.stringify(got.bundle)).not.toContain("something_new");
  });
  it("the repeat penalties core signs are read; other names and values outside 0..2 are dropped", async () => {
    const got = await verify(await signed(doc({ bundle: bundle({ sampling: { frequency_penalty: 0.3, presence_penalty: 2.5, temperature: 2, repetition_penalty: 0.5 } }) })));
    expect(got.bundle.sampling).toEqual({ frequency_penalty: 0.3 });      // a repetition_penalty under 1 would reward repeats
    const ok = await verify(await signed(doc({ bundle: bundle({ sampling: { repetition_penalty: 1.1, presence_penalty: 0 } }) })));
    expect(ok.bundle.sampling).toEqual({ repetition_penalty: 1.1, presence_penalty: 0 });
  });
  it("a turn exactly as BasalMind core builds and signs it is accepted", async () => {
    const h = core.handoff;
    const key = encodeEd25519Multikey(Uint8Array.from(h.public_key.match(/../g), (x) => parseInt(x, 16)));
    const got = await verifyHandoff({ payload: h.payload, signature: h.signature }, { publicKeys: [key], origin: h.origin, now: h.now });
    expect(got).toMatchObject({ message: h.message, bundleSha256: h.bundle_sha256, bundle: { name: h.name, leaveOut: ["Shellfish"], sampling: { frequency_penalty: 0.3 } } });
  });
  it("the largest turn core sends (signed by core's own signer, as UTF-8) is accepted whole: every BasalMind reply and every context field", async () => {
    const h = core.handoff_worst_case;
    expect(h.signed_bytes).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES - 8 * 1024);      // at least 8 KB to spare (orchestrator 2026-12-22)
    expect(base64UrlToBytes(h.payload).length).toBe(h.signed_bytes);
    const key = encodeEd25519Multikey(Uint8Array.from(h.public_key.match(/../g), (x) => parseInt(x, 16)));
    const got = await verifyHandoff({ payload: h.payload, signature: h.signature }, { publicKeys: [key], origin: h.origin, now: h.now });
    expect(got).toMatchObject({ message: "\u4e2d".repeat(4000), bundleSha256: h.bundle_sha256, nonce: "A".repeat(22) });
    expect(got.between).toHaveLength(8);
    expect(got.context).toEqual({ connected: ["google_calendar", "google_health", "todoist", "github", "groq"], local_date: "2027-01-15", local_hour: 23 });
    expect(got.bundle.memory).toBe("\u4e2d".repeat(6000));
  });
  it("without a sensible price the day's cap could not hold: refused", async () => {
    for (const bad of [undefined, null, {}, { input: 0, output: 1 }, { input: 1 }, { input: -5, output: 1 }, { input: 1.5, output: 1 }]) expect(await verify(await signed(doc({ bundle: bundle({ neurons_per_m: bad }) })))).toBeNull();
  });
  it("signed by anyone else, or changed by one byte: refused", async () => {
    expect(await verify(await signed(doc(), SEEDS.stranger))).toBeNull();
    const good = await signed(doc());
    const other = await signed(doc({ message: "something else" }));
    expect(await verify({ payload: other.payload, signature: good.signature })).toBeNull();
    expect(await verify(good, { publicKeys: [] })).toBeNull();
  });
  it.each([["another pod", { aud: "https://other.example" }], ["another kind of document", { typ: "basalmind-liveness" }], ["too long a life", { exp: NOW + 61 }],
    ["ends before it starts", { exp: NOW - 1 }], ["from the future", { iat: NOW + 16, exp: NOW + 60 }], ["no message", { message: " " }], ["bad turn id", { turn_id: "a b" }], ["turn id not text", { turn_id: 7 }],
    ["not for an adult", { bundle: bundle({ adult: false }) }], ["a model outside Workers AI", { bundle: bundle({ model: "openai/gpt" }) }], ["no system text", { bundle: bundle({ system: "" }) }],
    ["no bundle and no hash", { bundle: null }], ["a bundle that is not the one named", { bundle_sha256: "0".repeat(64) }], ["leave-out list left out", { bundle: bundle({ leave_out: undefined }) }]])("%s: refused even when signed", async (_, over) => {
    expect(await verify(await signed(doc(over)))).toBeNull();
  });
  it("a bundle already held is used by its hash; any other is asked for, and nothing else is trusted", async () => {
    const first = await verify(await signed(doc()));
    const held = { sha256: first.bundleSha256, body: first.bundleText };
    const short = await signed(doc({ turn_id: "turn-00000002", bundle: undefined, bundle_sha256: held.sha256 }));
    expect((await verify(short, { held })).bundle).toEqual(first.bundle);
    expect(await verify(short)).toEqual({ needBundle: true });
    expect(await verify(short, { held: { ...held, sha256: "1".repeat(64) } })).toEqual({ needBundle: true });
    expect(await verify(short, { held: { ...held, body: held.body.replace("Sam", "Pat") } })).toBeNull();
  });
  it("the bundle is stored once and replaced when it changes", async () => {
    const stub = await freshPod();
    await runInDurableObject(stub, async (i) => {
      const sql = (q, ...b) => i.ctx.storage.sql.exec(q, ...b);
      ensureTurns(sql);
      expect(heldBundle(sql)).toBeNull();
      keepBundle(sql, { bundleSha256: "a", bundleText: "one" });
      keepBundle(sql, { bundleSha256: "b", bundleText: "two" });
      expect(heldBundle(sql)).toEqual({ sha256: "b", body: "two" });
    });
  });
  it("only within its minute", async () => {
    const good = await signed(doc());
    expect(await verify(good, { now: NOW + 59 })).not.toBeNull();
    expect(await verify(good, { now: NOW + 60 })).toBeNull();
    expect(await verify(good, { origin: "" })).toBeNull();
  });
  it.each([null, undefined, {}, { payload: 1, signature: 2 }, { payload: "!!", signature: "!!" }, { payload: "A".repeat(50000), signature: "AA" }])("rubbish is refused quietly: %#", async (body) => {
    expect(await verify(body)).toBeNull();
  });
  it("signed text that is not JSON is refused", async () => expect(await verify(await signed("not json"))).toBeNull());
  it("is used once, and the list does not grow for ever", async () => {
    const stub = await freshPod();
    await runInDurableObject(stub, async (i) => {
      const sql = (q, ...b) => i.ctx.storage.sql.exec(q, ...b);
      ensureTurns(sql);
      const turn = { turnId: "turn-00000001", exp: NOW + 60 };
      expect([takeTurn(sql, turn, NOW), takeTurn(sql, turn, NOW), takeTurn(sql, turn, NOW + 59)]).toEqual([true, false, false]);
      expect(takeTurn(sql, { turnId: "turn-00000002", exp: NOW + 400 }, NOW + 300)).toBe(true);
      expect([...sql(`SELECT count(*) AS n FROM chat_turns_used;`)][0].n).toBe(1);
    });
  });
});
