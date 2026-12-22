// Smarter journal search (cutback-journal-1, Jonah 2026-12-20): the person's own Workers AI compares meaning. Off until they turn it on; absent when the
// Worker has no AI binding. The search data ("vectors", numbers made from an entry's words) lives in this Durable Object and nowhere else.
// One rule: a stored vector belongs to an entry's CURRENT text. Every path that changes an entry drops its vector in the same transaction
// (dropVectors), and the hash of the words is checked again after each model call. A save never waits on the model and never fails because of it.
import { makeSafety } from "../panel/journal_safety.js";
import { SAFETY_DATA } from "../panel/journal_rules.js";
import { sha256Hex } from "./encoding.js";
import { ensureReadMode } from "./ai_read_mode.js";

export const MODEL = "@cf/baai/bge-m3";
export const DAILY_CHARS = 1_000_000;      // per UTC day, this pod only: at most about 1,100 of the 10,000 free daily neurons
export const MIN_SCORE = 0.50;      // set from one bge-m3 run on made-up entries, 2026-12-20: right answers scored 0.48-0.73, wrong ones up to 0.60
export const MARGIN = 0.08;         // and nothing this far under the best match
export const TOP = 5;
export const MAX_PER_CALL = 100;      // entries embedded in one go; the rest the next time
const BATCH_CHARS = 30_000;
export const QUERY_MAX = 500;

let safety = null;
const flagged = (text) => {
  try {
    safety = safety || makeSafety(SAFETY_DATA);
    return !!safety.check(text);
  } catch (e) {
    return true;      // fail closed: nothing is sent
  }
};

export function ensureSmart(sql) {
  if (!rows(sql, `PRAGMA table_info(journal_entries);`).some((c) => c.name === "ai_may_read")) {
    sql(`ALTER TABLE journal_entries ADD COLUMN ai_may_read INTEGER NOT NULL DEFAULT 0 CHECK (ai_may_read IN (0, 1));`);
  }
  // THE read point for any model (Smarter search, own-AI chat): what the person allowed, by their read mode (src/ai_read_mode.js). Nothing here
  // reads an entry's words otherwise.
  ensureReadMode(sql, [{ table: "journal_entries", cols: "day, thing" }]);
  sql(`CREATE TABLE IF NOT EXISTS journal_smart (id INTEGER PRIMARY KEY CHECK (id = 1), ack_version TEXT NOT NULL, on_at INTEGER NOT NULL) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS journal_vectors (item_id TEXT PRIMARY KEY, hash TEXT NOT NULL, vec BLOB NOT NULL) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS journal_smart_use (day TEXT PRIMARY KEY, chars INTEGER NOT NULL) STRICT;`);
}

const available = (env) => typeof env?.AI?.run === "function";
const rows = (sql, q, ...b) => [...sql(q, ...b)];
const isOn = (sql) => rows(sql, `SELECT ack_version FROM journal_smart WHERE id = 1;`)[0] ?? null;

export function dropVectors(sql, itemIds) {
  for (const id of itemIds) sql(`DELETE FROM journal_vectors WHERE item_id = ?;`, id);
}

export function smartState(sql, env) {
  const on = isOn(sql);
  return { available: available(env), on: !!on, ack_version: on ? on.ack_version : null };
}

export function setSmart(ctx, sql, env, body) {
  if (body?.on === true) {
    if (!available(env)) return { __error: "smart_unavailable", status: 409 };
    if (typeof body.version !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(body.version)) return { __error: "bad_version", status: 400 };
    sql(`INSERT INTO journal_smart (id, ack_version, on_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET ack_version = excluded.ack_version, on_at = excluded.on_at;`,
      body.version, Date.now());
  } else if (body?.on === false) {
    ctx.storage.transactionSync(() => {
      sql(`DELETE FROM journal_smart;`);
      sql(`DELETE FROM journal_vectors;`);
    });
  } else return { __error: "bad_request", status: 400 };
  return smartState(sql, env);
}

// Reserved before the call, so two requests together can never pass the cap.
function reserve(sql, chars) {
  const day = new Date().toISOString().slice(0, 10);
  const used = rows(sql, `SELECT chars FROM journal_smart_use WHERE day = ?;`, day)[0]?.chars ?? 0;
  if (used + chars > DAILY_CHARS) return false;
  sql(`DELETE FROM journal_smart_use WHERE day <> ?;`, day);
  sql(`INSERT INTO journal_smart_use (day, chars) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET chars = chars + ?;`, day, chars, chars);
  return true;
}

// A call that never answers would hold up every later run, so it is given up on.
const EMBED_WAIT_MS = 25000;
async function embed(env, texts) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error("embed_timeout")), EMBED_WAIT_MS); });
  const out = await Promise.race([env.AI.run(MODEL, { text: texts }), late]).finally(() => clearTimeout(timer));
  if (!Array.isArray(out?.data) || out.data.length !== texts.length) throw new Error("bad_embedding");
  return out.data.map(normalize);
}

function normalize(vector) {
  const v = Float32Array.from(vector);
  let sum = 0;
  for (const x of v) sum += x * x;
  const length = Math.sqrt(sum) || 1;
  return v.map((x) => x / length);
}

const blobOf = (v) => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
const dot = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

// Embeds the entries that have no current vector. Returns false when the day's allowance (ours or Cloudflare's) stopped it. One run at a time:
// saves and searches that arrive while one is at the model wait their turn, then find only what is still missing.
const running = new WeakMap();
export function fillVectors(sql, env) {
  const run = () => fillNow(sql, env);
  const next = (running.get(env) || Promise.resolve()).then(run, run);
  running.set(env, next);
  return next;
}

async function fillNow(sql, env) {
  if (!available(env) || !isOn(sql)) return true;
  const have = new Map(rows(sql, `SELECT item_id, hash FROM journal_vectors;`).map((r) => [r.item_id, r.hash]));
  const todo = [];
  for (const e of rows(sql, `SELECT entry_id AS id, text FROM ai_readable_passages ORDER BY day DESC;`)) {
    if (todo.length >= MAX_PER_CALL) break;
    const hash = await sha256Hex(e.text);
    if (have.get(e.id) !== hash) todo.push({ id: e.id, text: e.text, hash });
  }
  while (todo.length) {
    const batch = [todo.shift()];
    let chars = batch[0].text.length;
    while (todo.length && chars + todo[0].text.length <= BATCH_CHARS) {
      chars += todo[0].text.length;
      batch.push(todo.shift());
    }
    // Read again right before sending, with no await in between: an entry switched to no, edited or deleted since the list was made never leaves.
    if (!isOn(sql)) return true;
    const current = batch.filter((b) => rows(sql, `SELECT text FROM ai_readable_passages WHERE entry_id = ?;`, b.id)[0]?.text === b.text);
    if (!current.length) continue;
    batch.length = 0;
    batch.push(...current);
    chars = batch.reduce((n, b) => n + b.text.length, 0);
    if (!reserve(sql, chars)) return false;
    let vectors;
    try {
      vectors = await embed(env, batch.map((b) => b.text));
    } catch (e) {
      return false;
    }
    // no await from here to the writes: switched off, deleted or edited meanwhile means nothing is kept for it
    if (!isOn(sql)) return true;
    batch.forEach((b, i) => {
      if (rows(sql, `SELECT text FROM ai_readable_passages WHERE entry_id = ?;`, b.id)[0]?.text !== b.text) return;      // edited, deleted or switched to no
      sql(`INSERT INTO journal_vectors (item_id, hash, vec) VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET hash = excluded.hash, vec = excluded.vec;`,
        b.id, b.hash, blobOf(vectors[i]));
    });
  }
  return true;
}

// -> { ids, stopped }: the closest entries, best first. A query that trips the safety floor is never sent to the model.
// fill: false = search what is indexed already (chat: one AI call for the search, however much is waiting to be indexed).
// `stopped` then says nothing about entries still waiting (chat does not read it).
export async function smartSearch(sql, env, body, { fill = true } = {}) {
  const query = typeof body?.q === "string" ? body.q.trim() : "";
  if (query.length < 3 || query.length > QUERY_MAX) return { __error: "bad_request", status: 400 };
  if (!available(env) || !isOn(sql)) return { __error: "smart_off", status: 409 };
  if (flagged(query)) return { ids: [], stopped: false };
  const filled = fill ? await fillVectors(sql, env) : true;
  if (!isOn(sql) || !reserve(sql, query.length)) return { ids: [], stopped: isOn(sql) !== null };
  let q;
  try {
    [q] = await embed(env, [query]);
  } catch (e) {
    return { ids: [], stopped: true };
  }
  if (!isOn(sql)) return { ids: [], stopped: false };
  const scored = rows(sql, `SELECT v.item_id, v.vec FROM journal_vectors v JOIN ai_readable_passages e ON e.entry_id = v.item_id;`)
    .map((r) => ({ id: r.item_id, score: dot(q, new Float32Array(r.vec)) }));
  const floor = scored.reduce((best, r) => Math.max(best, r.score - MARGIN), MIN_SCORE);
  const ids = scored
    .filter((r) => r.score >= floor)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP)
    .map((r) => r.id);
  return { ids, stopped: !filled };
}
