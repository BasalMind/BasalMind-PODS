// The signed rule file: how safety updates reach a pod whose code can no longer change (own-AI chat; the same rules as core's pod_chat_rules.py, whose
// signed cases test/schema/chat_rules.test.js replays here). It can only ADD: no field removes or loosens anything, and the baked floor (chat_floor.js) always runs.
//   patterns  added phrases, signed by ci-1, at most 30 days
//   wording   replacement fixed lines, signed by ci-1 AND hw-1 (the hardware key)
import { canonicalJson } from "../schema/canonical.js";
import { encodeEd25519Multikey, verifyEd25519 } from "./encoding.js";
import RELEASE_KEYS from "../release/keys.json";

export const FORMAT = "basalmind-chat-rules-v1";
export const MAX_FILE_CHARS = 256 * 1024;
export const PINNED = RELEASE_KEYS.keys;
const TAGS = { patterns: "basalmind-chat-rules-patterns-v1", wording: "basalmind-chat-rules-wording-v1" };
const NEEDS = { patterns: ["ci-1"], wording: ["ci-1", "hw-1"] };
const KINDS = ["patterns", "wording"];
const LISTS = ["crisis", "emergency", "blocked_claims"];
const LINES = { crisis: "988", emergency: "911", ai: "AI", blocked: "" };
const MAX_LIFE_SECONDS = 30 * 86400;
const PLAIN = /^[\x20-\x3b=\x3f-\x7e]+$/;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sameKeys = (o, keys) => isObject(o) && Object.keys(o).sort().join() === [...keys].sort().join();
const whole = (v) => Number.isSafeInteger(v) && v > 0;
const plain = (v, low, high) => typeof v === "string" && v.length >= low && v.length <= high && PLAIN.test(v) && v === v.trim();
const own = (o, k) => isObject(o) && Object.prototype.hasOwnProperty.call(o, k);

const CHECKS = {
  patterns: (p) =>
    sameKeys(p, ["version", "not_before", "expires_at", ...LISTS]) && whole(p.version) && whole(p.not_before) && whole(p.expires_at) &&
    p.expires_at > p.not_before && p.expires_at - p.not_before <= MAX_LIFE_SECONDS &&
    LISTS.every((n) => Array.isArray(p[n]) && p[n].length <= 500 && p[n].every((s) => plain(s, 3, 80)) && new Set(p[n]).size === p[n].length),
  wording: (p) =>
    sameKeys(p, ["version", "not_before", "lines"]) && whole(p.version) && whole(p.not_before) && isObject(p.lines) &&
    Object.entries(p.lines).every(([name, text]) => own(LINES, name) && plain(text, 1, 600) && text.includes(LINES[name])),
};

const hexBytes = (hex) => Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16));

async function signedByAll(kind, part, signatures, pinned) {
  const payload = new TextEncoder().encode(TAGS[kind] + "\n" + canonicalJson(part));
  const good = new Set();
  for (const s of Array.isArray(signatures) ? signatures.slice(0, 8) : []) {
    if (!isObject(s) || s.alg !== "ed25519" || !NEEDS[kind].includes(s.key_id) || !own(pinned, s.key_id)) continue;
    if (typeof s.sig !== "string" || !/^[0-9a-f]{128}$/.test(s.sig)) continue;
    if (await verifyEd25519(encodeEd25519Multikey(hexBytes(pinned[s.key_id])), hexBytes(s.sig), payload)) good.add(s.key_id);
  }
  return NEEDS[kind].every((k) => good.has(k)) && new Set(NEEDS[kind].map((k) => pinned[k])).size === NEEDS[kind].length;
}

const current = (part, now) => now >= part.not_before && (part.expires_at === undefined || now < part.expires_at);

// -> { patterns, wording }, each the part that may be used now or null; or null when the file is not this format. Never throws. `now` in seconds.
export async function verifyRules(doc, pinned, now, seen = {}) {
  if (!isObject(doc) || doc.format !== FORMAT || !Object.keys(doc).every((k) => ["format", "signatures", ...KINDS].includes(k))) return null;
  const out = { patterns: null, wording: null };
  for (const kind of KINDS) {
    const part = doc[kind];
    try {
      if (!CHECKS[kind](part) || part.version < (seen[kind] ?? 0) || !current(part, now)) continue;
      if (await signedByAll(kind, part, doc.signatures?.[kind], pinned)) out[kind] = part;
    } catch (e) {
      // this part is not used; the other one still may be
    }
  }
  return out;
}

const rows = (sql, q, ...b) => [...sql(q, ...b)];

export function ensureRules(sql) {
  sql(`CREATE TABLE IF NOT EXISTS chat_rules (kind TEXT PRIMARY KEY CHECK (kind IN ('patterns', 'wording')), version INTEGER NOT NULL, body TEXT NOT NULL) STRICT;`);
}

// Keeps a newer part. The version of an expired part stays, so an old file can never come back. -> the kinds that were stored
export async function acceptRules(sql, text, now, pinned = PINNED) {
  if (typeof text !== "string" || text.length > MAX_FILE_CHARS) return [];
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return [];
  }
  const used = await verifyRules(doc, pinned, now);
  const stored = [];
  for (const kind of KINDS) {
    const part = used?.[kind];
    if (!part) continue;
    // the version is compared in the write itself: two files arriving together cannot leave the older one
    const wrote = rows(sql, `INSERT INTO chat_rules (kind, version, body) VALUES (?, ?, ?)
      ON CONFLICT (kind) DO UPDATE SET version = excluded.version, body = excluded.body WHERE excluded.version > chat_rules.version RETURNING kind;`,
    kind, part.version, JSON.stringify(part));
    if (wrote.length) stored.push(kind);
  }
  return stored;
}

// What this pod may use now: the last good file, or nothing (the baked floor alone).
export function loadRules(sql, now) {
  const out = { patterns: null, wording: null };
  for (const r of rows(sql, `SELECT kind, body FROM chat_rules;`)) {
    try {
      const part = JSON.parse(r.body);
      if (CHECKS[r.kind](part) && current(part, now)) out[r.kind] = part;
    } catch (e) {
      // unreadable: not used
    }
  }
  return out;
}
