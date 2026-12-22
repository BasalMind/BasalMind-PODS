// One chat turn BasalMind hands to this pod (core: pod_chat_handoff.py). BasalMind runs its checks first (18+, crisis, 911) and signs only what may be
// answered here, so a page cannot skip them by posting a message to the pod itself. The signature covers the exact payload bytes. Each turn is used once.
import { base64UrlToBytes, sha256Hex, verifyEd25519 } from "./encoding.js";

export const TYPE = "basalmind-chat-handoff-v1";
// Core signs at most this many bytes (pod_chat_handoff.MAX_PAYLOAD_BYTES, the same number). Cloud KMS signs up to 65,536 (proved live 2026-12-22). Core's
// largest turn is about 53 KB, signed as UTF-8 (test/vectors handoff_worst_case). Orchestrator 2026-12-22.
export const MAX_PAYLOAD_BYTES = 64_000;
export const MAX_TTL_SECONDS = 60;
export const CLOCK_SLACK_SECONDS = 15;
export const MAX_TOKENS = 1024;
const MODEL_RE = /^@cf\/[a-z0-9._-]+\/[a-z0-9._-]+$/;
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Seamless own-AI (DESIGN-SEAMLESS, L-d). Both ride inside the signed turn document, so they are bound to this turn_id, its expiry and its one use.
// THREAT MODEL (FRAME-CONTRACT.md): BasalMind writes the AI's instructions, so it can steer the AI; it must never READ pod data or replies, never
// put words in the PERSON's mouth, and never pass its words off as the person's AI's. So:
//   between: ONLY BasalMind's own replies in the same thread (the person's own step-in messages are logged by this pod at Send, from its own box).
//            Kept as role "basalmind", shown to the model as quoted data labelled as BasalMind's words: never a user or assistant turn.
//   context: FIXED-SHAPE facts (short tokens, counts, yes/no), rendered into words by THIS pod. No free text, so no instruction can ride in it.
export const BETWEEN_MAX = 8;
export const BETWEEN_TEXT_MAX = 800;
export const BETWEEN_TOTAL_MAX = 4000;
// -> the checked replies, oldest first, or null (malformed: the whole turn is refused). `now` in seconds; `at` is when BasalMind said it, in MILLIseconds
// (the person's own messages are logged in ms at Send, and a reply in the same second must still sort after the message it answers).
function readBetween(v, now) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > BETWEEN_MAX) return null;
  let total = 0;
  const out = [];
  for (const t of v) {
    if (!isObject(t) || Object.keys(t).some((k) => !["id", "at", "text", "re"].includes(k))) return null;
    // re (optional, BL#22546): the nonce of the person's message this reply answers. Only a pointer: the pod looks it up among the nonces IT logged
    // at Send (takeBetween), so BasalMind can never name a row the pod did not write itself.
    if (t.re !== undefined && (typeof t.re !== "string" || !NONCE_RE.test(t.re))) return null;
    if (typeof t.id !== "string" || !TURN_RE.test(t.id) || !Number.isSafeInteger(t.at) || t.at < 0 || t.at > (now + CLOCK_SLACK_SECONDS) * 1000) return null;
    if (typeof t.text !== "string" || !t.text.trim() || t.text.length > BETWEEN_TEXT_MAX) return null;
    total += t.text.length;
    out.push({ id: t.id, at: t.at, text: t.text, ...(t.re !== undefined ? { re: t.re } : {}) });
  }
  return total > BETWEEN_TOTAL_MAX ? null : out;
}
const TOKEN_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const CONTEXT_LIST_MAX = 12;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
// -> { ok, value }: value is null (unknown: nothing is shown) or the checked facts. Service keys this pod does not know are dropped when it writes
// the words (chat_prompt.js CONTEXT_SERVICES), so a newer core never breaks an older pod; a wrong SHAPE refuses the turn.
function readContext(v) {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (!isObject(v) || Object.keys(v).some((k) => !["connected", "local_date", "local_hour"].includes(k))) return { ok: false };
  const out = {};
  if (v.connected !== undefined) {
    if (!Array.isArray(v.connected) || v.connected.length > CONTEXT_LIST_MAX || !v.connected.every((t) => typeof t === "string" && TOKEN_RE.test(t))) return { ok: false };
    out.connected = [...v.connected];
  }
  if (v.local_date !== undefined) {
    if (typeof v.local_date !== "string" || !DATE_RE.test(v.local_date)) return { ok: false };
    out.local_date = v.local_date;
  }
  if (v.local_hour !== undefined) {
    if (!Number.isSafeInteger(v.local_hour) || v.local_hour < 0 || v.local_hour > 23) return { ok: false };
    out.local_hour = v.local_hour;
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}
// Turn intents (FRAME-CONTRACT v2, R2 on PODS #33): the person types in the POD's own box. On Send the pod frame registers {nonce, text}; the pod
// keeps the text in the person's own chat log and only its hash in the intent. A signed turn is answered only if it names an open intent AND its
// message hashes to that intent's text: BasalMind can only drop a turn, never invent or change one. An intent is bound to the text, not to a turn:
// accepted (it answers once, within 10 minutes).
// The hash is sha256 of the exact UTF-8 of the typed string: no trim, no normalisation, on both sides.
export const INTENT_TTL_MS = 10 * 60 * 1000;
export const INTENTS_OPEN_MAX = 8;
export const INTENT_TEXT_MAX = 8000;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;      // 16 random bytes, base64url

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const textOrNull = (v) => v === null || v === undefined || typeof v === "string";

// The bundle (what BasalMind tells the model besides the message) is a JSON TEXT inside the signed document, named by its sha256. BasalMind sends the text only when
// the page says the pod does not hold that one yet; the hash is signed every time, so a stored copy is used only while BasalMind still means exactly it.
// Only the known fields are read. A newer BasalMind may add others; this pod cannot be updated, so it ignores them instead of going silent.
// Cloudflare allows 0..2 for each. repetition_penalty multiplies (1 = none, under 1 rewards repeats), so it is held to 1..2; the other two add (0 = none).
const SAMPLING_RANGE = { repetition_penalty: [1, 2], frequency_penalty: [0, 2], presence_penalty: [0, 2] };

function readBundle(text) {
  const b = JSON.parse(text);
  if (!isObject(b) || typeof b.system !== "string" || !b.system.trim() || typeof b.capabilities !== "string" || b.adult !== true) return null;
  if (!textOrNull(b.name) || !textOrNull(b.memory)) return null;
  if (typeof b.model !== "string" || !MODEL_RE.test(b.model) || !Number.isSafeInteger(b.max_tokens) || b.max_tokens < 1) return null;
  if (b.leave_out !== null && !(Array.isArray(b.leave_out) && b.leave_out.every((s) => typeof s === "string"))) return null;
  const rate = b.neurons_per_m;      // what Cloudflare counts per million tokens of this model: signed, because a claimed pod cannot be updated
  if (!isObject(rate) || ![rate.input, rate.output].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 10_000_000)) return null;
  const effort = ["low", "medium"].includes(b.reasoning_effort) ? b.reasoning_effort : null;
  const sampling = {};      // repeat penalties, tuned by BasalMind without a pod update; a field this pod does not know, or a value out of its range, is left out
  if (isObject(b.sampling)) for (const [k, [lo, hi]] of Object.entries(SAMPLING_RANGE)) if (Number.isFinite(b.sampling[k]) && b.sampling[k] >= lo && b.sampling[k] <= hi) sampling[k] = b.sampling[k];
  return { system: b.system, capabilities: b.capabilities, name: b.name ?? null, memory: b.memory ?? null, leaveOut: b.leave_out, model: b.model,
    maxTokens: Math.min(b.max_tokens, MAX_TOKENS), thinkingOff: b.thinking_off === true, reasoningEffort: effort, sampling, neurons: { input: rate.input, output: rate.output } };
}

// held: { sha256, body } or null, the bundle this pod stored last.
// -> { turnId, exp, message, aiStatementDue, bundleSha256, bundleText, bundle } | { needBundle: true } | null. Never throws, never says why. `now` in seconds.
export async function verifyHandoff(body, { publicKeys, origin, now, held = null }) {
  try {
    const { payload, signature } = body ?? {};
    if (typeof payload !== "string" || payload.length > Math.ceil((MAX_PAYLOAD_BYTES * 4) / 3) || typeof signature !== "string" || signature.length > 128) return null;
    const bytes = base64UrlToBytes(payload);
    const sig = base64UrlToBytes(signature);
    let signed = false;
    for (const key of publicKeys ?? []) signed = signed || (await verifyEd25519(key, sig, bytes));
    if (!signed) return null;
    const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
    // this key signs other documents too: only one that says it is a chat turn counts
    if (!isObject(doc) || doc.typ !== TYPE) return null;
    if (typeof origin !== "string" || !origin || doc.aud !== origin || typeof doc.turn_id !== "string" || !TURN_RE.test(doc.turn_id)) return null;
    if (!Number.isSafeInteger(doc.iat) || !Number.isSafeInteger(doc.exp) || doc.exp <= doc.iat || doc.exp - doc.iat > MAX_TTL_SECONDS) return null;
    if (doc.iat > now + CLOCK_SLACK_SECONDS || now >= doc.exp) return null;
    if (typeof doc.message !== "string" || !doc.message.trim() || typeof doc.bundle_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(doc.bundle_sha256)) return null;
    const text = doc.bundle === undefined || doc.bundle === null ? (held?.sha256 === doc.bundle_sha256 ? held.body : null) : doc.bundle;
    if (text === null) return { needBundle: true };
    if (typeof text !== "string" || (await sha256Hex(text)) !== doc.bundle_sha256) return null;
    const bundle = readBundle(text);
    if (!bundle) return null;
    // The signed field is `intent` (its value is the nonce the pod's box registered). Never `nonce`: that key, `audience` and `pod_did` are how the
    // OTHER documents this key signs are recognised (core pod_registry_authority._OTHER_DOCUMENT_KEYS); a turn carrying one is refused.
    if (["nonce", "audience", "pod_did"].some((k) => Object.hasOwn(doc, k))) return null;
    const nonce = doc.intent === undefined ? null : doc.intent;      // a turn naming no intent parses, and chat_turn.js refuses it (takeIntent)
    if (nonce !== null && (typeof nonce !== "string" || !NONCE_RE.test(nonce))) return null;
    const between = readBetween(doc.between, now);
    const context = readContext(doc.context);
    if (between === null || !context.ok) return null;      // a malformed field is refused whole: BasalMind answers instead
    return { turnId: doc.turn_id, exp: doc.exp, message: doc.message, aiStatementDue: doc.ai_statement_due !== false, bundleSha256: doc.bundle_sha256, bundleText: text, bundle,
      between, context: context.value, nonce, messageSha256: await sha256Hex(doc.message) };
  } catch (e) {
    return null;
  }
}

// Session-authed (the person's unlocked pod frame). -> { ok, exp } | { status, error }. A retry of the same nonce with the same words is a success
// (a lost response); the same nonce with other words is 409. When 8 are open, the oldest goes (step-ins never consume one).
// logUser(text, nonce) -> seq: the person's own message, written to their chat log once, at Send, with the nonce it was sent under (BL#22546).
export async function registerIntent(sql, body, nowMs, logUser) {
  const nonce = body?.nonce, text = body?.text;
  if (!isObject(body) || typeof nonce !== "string" || !NONCE_RE.test(nonce) || typeof text !== "string" || !text.trim() || text.length > INTENT_TEXT_MAX
    || Object.keys(body).some((k) => !["nonce", "text"].includes(k))) {
    return { status: 400, error: "bad_intent" };
  }
  const hash = await sha256Hex(text);
  sql(`DELETE FROM chat_intents WHERE exp <= ?;`, nowMs);
  const had = [...sql(`SELECT text_sha256, exp FROM chat_intents WHERE nonce = ?;`, nonce)][0];
  if (had) return had.text_sha256 === hash ? { ok: true, exp: had.exp } : { status: 409, error: "intent_exists" };
  sql(`DELETE FROM chat_intents WHERE nonce IN (SELECT nonce FROM chat_intents ORDER BY exp ASC LIMIT max(0, (SELECT count(*) FROM chat_intents) - ?));`, INTENTS_OPEN_MAX - 1);
  const exp = nowMs + INTENT_TTL_MS;
  const seq = logUser(text, nonce);
  sql(`INSERT INTO chat_intents (nonce, text_sha256, exp, log_seq) VALUES (?, ?, ?, ?);`, nonce, hash, exp, seq);
  return { ok: true, exp };
}

// Clear chat and Lock end every open intent: words typed before either are never answered after it.
export function dropIntents(sql) {
  ensureTurns(sql);
  sql(`DELETE FROM chat_intents;`);
}

// Atomic: one statement both checks and removes, so two turns naming one intent can never both pass. -> { seq } (the logged message), or null.
export function takeIntent(sql, turn, nowMs) {
  if (typeof turn.nonce !== "string") return null;
  const r = [...sql(`DELETE FROM chat_intents WHERE nonce = ? AND text_sha256 = ? AND exp > ? RETURNING log_seq;`, turn.nonce, turn.messageSha256, nowMs)];
  return r.length === 1 ? { seq: r[0].log_seq } : null;      // seq is null when the floor kept the message out of the log
}

export function ensureTurns(sql) {
  sql(`CREATE TABLE IF NOT EXISTS chat_turns_used (turn_id TEXT PRIMARY KEY, exp INTEGER NOT NULL) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS chat_intents (nonce TEXT PRIMARY KEY, text_sha256 TEXT NOT NULL, exp INTEGER NOT NULL, log_seq INTEGER) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS chat_bundle (id INTEGER PRIMARY KEY CHECK (id = 1), sha256 TEXT NOT NULL, body TEXT NOT NULL) STRICT;`);
}

export const heldBundle = (sql) => [...sql(`SELECT sha256, body FROM chat_bundle WHERE id = 1;`)][0] ?? null;

// Only ever called with a verified turn.
export function keepBundle(sql, turn) {
  sql(`INSERT INTO chat_bundle (id, sha256, body) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET sha256 = excluded.sha256, body = excluded.body WHERE excluded.sha256 <> chat_bundle.sha256;`,
    turn.bundleSha256, turn.bundleText);
}

// true the first time only. A row may go once its turn has expired: an expired turn is refused above.
export function takeTurn(sql, turn, now) {
  sql(`DELETE FROM chat_turns_used WHERE exp < ?;`, now - CLOCK_SLACK_SECONDS);
  return [...sql(`INSERT INTO chat_turns_used (turn_id, exp) VALUES (?, ?) ON CONFLICT (turn_id) DO NOTHING RETURNING turn_id;`, turn.turnId, turn.exp)].length === 1;
}
