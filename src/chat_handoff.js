// One chat turn BasalMind hands to this pod (core: pod_chat_handoff.py). BasalMind runs its checks first (18+, crisis, 911) and signs only what may be
// answered here, so a page cannot skip them by posting a message to the pod itself. The signature covers the exact payload bytes. Each turn is used once.
import { base64UrlToBytes, sha256Hex, verifyEd25519 } from "./encoding.js";

export const TYPE = "basalmind-chat-handoff-v1";
export const MAX_PAYLOAD_BYTES = 32 * 1024;
export const MAX_TTL_SECONDS = 60;
export const CLOCK_SLACK_SECONDS = 15;
export const MAX_TOKENS = 1024;
const MODEL_RE = /^@cf\/[a-z0-9._-]+\/[a-z0-9._-]+$/;
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Seamless own-AI (DESIGN-SEAMLESS, L-d). Both ride inside the signed turn document, so they are bound to this turn_id, its expiry and its one use.
// between: the turns BasalMind answered in the same thread since this pod last answered, so its history matches what the person sees. context: what is true
// now (set-up, this week's menu), shown in the tail block; absent = unknown, never "nothing".
export const BETWEEN_MAX = 8;
export const BETWEEN_TEXT_MAX = 800;
export const BETWEEN_TOTAL_MAX = 4000;
export const CONTEXT_MAX = 2000;
// Turn intents (FRAME-CONTRACT v2, R2 on PODS #33): the person types in the POD's own box. On Send the pod frame registers {nonce, sha256(text)}
// here; a signed turn is answered only if it names an open intent AND its message hashes to that intent's text. BasalMind signs every turn, so
// without this it could ask the person's AI anything; with it, BasalMind can only drop a turn, never invent or change one.
export const INTENT_TTL_MS = 10 * 60 * 1000;
export const INTENTS_OPEN_MAX = 8;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;      // 16 random bytes, base64url
const SHA_RE = /^[0-9a-f]{64}$/;
function readBetween(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > BETWEEN_MAX) return null;
  let total = 0;
  const out = [];
  for (const t of v) {
    if (!isObject(t) || typeof t.id !== "string" || !TURN_RE.test(t.id) || !["user", "basalmind"].includes(t.role)) return null;
    if (typeof t.text !== "string" || !t.text.trim() || t.text.length > BETWEEN_TEXT_MAX) return null;
    total += t.text.length;
    out.push({ id: t.id, role: t.role, text: t.text });
  }
  return total > BETWEEN_TOTAL_MAX ? null : out;
}
function readContext(v) {
  if (v === undefined || v === null) return { ok: true, value: null };
  return typeof v === "string" && v.length <= CONTEXT_MAX ? { ok: true, value: v.trim() || null } : { ok: false };
}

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
    const nonce = doc.nonce === undefined ? null : doc.nonce;      // a turn naming no intent parses, and chat_turn.js refuses it (takeIntent)
    if (nonce !== null && (typeof nonce !== "string" || !NONCE_RE.test(nonce))) return null;
    const between = readBetween(doc.between);
    const context = readContext(doc.context);
    if (between === null || !context.ok) return null;      // a malformed field is refused whole: BasalMind answers instead
    return { turnId: doc.turn_id, exp: doc.exp, message: doc.message, aiStatementDue: doc.ai_statement_due !== false, bundleSha256: doc.bundle_sha256, bundleText: text, bundle,
      between, context: context.value, nonce, messageSha256: await sha256Hex(doc.message) };
  } catch (e) {
    return null;
  }
}

// Session-authed (the person's unlocked pod frame). -> { ok, exp } | throws-free { error }. Never stores the text, only its hash.
export function registerIntent(sql, body, nowMs) {
  const nonce = body?.nonce, hash = body?.text_sha256;
  if (typeof nonce !== "string" || !NONCE_RE.test(nonce) || typeof hash !== "string" || !SHA_RE.test(hash) || Object.keys(body).some((k) => !["nonce", "text_sha256"].includes(k))) {
    return { status: 400, error: "bad_intent" };
  }
  sql(`DELETE FROM chat_intents WHERE exp <= ?;`, nowMs);
  if ([...sql(`SELECT count(*) AS n FROM chat_intents;`)][0].n >= INTENTS_OPEN_MAX) return { status: 429, error: "too_many_intents" };
  const exp = nowMs + INTENT_TTL_MS;
  if (![...sql(`INSERT INTO chat_intents (nonce, text_sha256, exp) VALUES (?, ?, ?) ON CONFLICT (nonce) DO NOTHING RETURNING nonce;`, nonce, hash, exp)].length) return { status: 409, error: "intent_exists" };
  return { ok: true, exp };
}

// Atomic: one statement both checks and removes, so two turns naming one intent can never both pass. A hash mismatch also burns nothing.
export function takeIntent(sql, turn, nowMs) {
  if (typeof turn.nonce !== "string") return false;
  return [...sql(`DELETE FROM chat_intents WHERE nonce = ? AND text_sha256 = ? AND exp > ? RETURNING nonce;`, turn.nonce, turn.messageSha256, nowMs)].length === 1;
}

export function ensureTurns(sql) {
  sql(`CREATE TABLE IF NOT EXISTS chat_turns_used (turn_id TEXT PRIMARY KEY, exp INTEGER NOT NULL) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS chat_intents (nonce TEXT PRIMARY KEY, text_sha256 TEXT NOT NULL, exp INTEGER NOT NULL) STRICT;`);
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
