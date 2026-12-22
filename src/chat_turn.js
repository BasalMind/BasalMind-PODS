// One turn of own-AI chat: BasalMind hands over a checked message (chat_handoff.js), this pod answers with the person's own Workers AI. Lives in PodRoot.
// Order, and why:
//   1 the handoff is verified and used up     a page cannot post a message here itself
//   2 the floor reads the message             BasalMind's checks ran first; this one cannot be skipped by anything outside the pod
//   3 passages are read                       only what the person marked, read again for every message
//   4 the model answers, the floor reads it   a reply that fails is never shown or stored
//   5 the marks are read once more            switched off while the model was thinking = no reply
// What is kept: the message, the reply and the ids of every entry the reply could have drawn on, also through earlier replies. A reply goes as soon as one of
// them is un-marked, edited or deleted (reconcile). Nothing here is sent to BasalMind or written to a log.
import { guardReply } from "./chat_reply_guard.js";
import { ensureTurns, heldBundle, keepBundle, takeIntent, takeTurn, verifyHandoff } from "./chat_handoff.js";
import { ensureRules, loadRules, PINNED, acceptRules } from "./chat_rules.js";
import { makeChatFloor } from "./chat_floor.js";
import { buildMessages, newMarker, newSessionId, stripTok, windowTurns, PASSAGES_MAX, readAnswer, runArgs } from "./chat_prompt.js";

export const CHAT_FACETS = ["journal", "plans"];
export const MODEL_TIMEOUT_MS = 30_000;
export const DAILY_TURNS = 150;                           // per UTC day, this pod only: a page gone wrong cannot use up the person's account
// Cloudflare's free allowance is 10,000 neurons per UTC day (pricing page read 2026-12-20). Smarter search may use about 1,100 of them (its own daily cap), so together
// this pod stays under it. It cannot see what else the person's account uses.
export const DAILY_NEURONS = 8_000;
export const AI_LINE_EVERY_MS = 3 * 60 * 60 * 1000;      // "you are talking to AI" again after this long
export const STATS_MAX = 200;                             // turns whose counts are kept, in this pod only: outcome, milliseconds, tokens; never words
export const LOG_MAX = 400;                               // the person's messages and this AI's replies kept; the oldest go first
export const BASALMIND_MAX = 40;                           // BasalMind's replies kept, counted apart: they can never push the person's own history out (R2 LOW 1)

// The oldest go first, each kind within its own count.
function trimLog(sql) {
  sql(`DELETE FROM chat_log WHERE role <> 'basalmind' AND seq NOT IN (SELECT seq FROM chat_log WHERE role <> 'basalmind' ORDER BY seq DESC LIMIT ?);`, LOG_MAX);
  sql(`DELETE FROM chat_log WHERE role = 'basalmind' AND seq NOT IN (SELECT seq FROM chat_log WHERE role = 'basalmind' ORDER BY seq DESC LIMIT ?);`, BASALMIND_MAX);
}

const rows = (sql, q, ...b) => [...sql(q, ...b)];

// BasalMind's own replies in the same thread (between, chat_handoff.js) go into the history once each, as role "basalmind": never as the person's
// words and never as this AI's. Only ones dated after the last Clear chat, only ones this pod has not seen (by id), and only ones the floor passes.
// The person's own messages are never taken from BasalMind: this pod logged them itself when they pressed Send (logUser).
export function takeBetween(ctx, sql, between, floor, now, typedSeq = null) {
  if (!between || !between.length) return;
  const cleared = state(sql).cleared_at ?? 0;
  ctx.storage.transactionSync(() => {
    for (const t of between) {
      // Signed by BasalMind, compared with this pod's clock: never after the reply this turn writes, and never before the newest row already
      // here (R2 LOW 2: BasalMind cannot backdate a line above the person's own words). The message typed for THIS turn is left out of that
      // floor, so BasalMind's answer to an earlier step-in still sorts above it.
      // BL#22546: a reply that names (re) a message the person typed in THIS chat is placed under that message instead: never earlier than that
      // row, never after now, never above a reply (assistant or basalmind) already in the log. The pod trusts only nonces it logged itself; an
      // unknown one (never typed here, trimmed, or from before a Clear) gets the rule above.
      const anchor = t.re === undefined ? null : rows(sql, `SELECT at FROM chat_log WHERE role = 'user' AND nonce = ? ORDER BY seq DESC LIMIT 1;`, t.re)[0];
      const newest = anchor
        ? Math.max(anchor.at, rows(sql, `SELECT max(at) AS at FROM chat_log WHERE role <> 'user';`)[0]?.at ?? 0)
        : rows(sql, `SELECT max(at) AS at FROM chat_log WHERE seq IS NOT ?;`, typedSeq)[0]?.at ?? 0;
      const at = Math.max(Math.min(t.at, now), Math.min(newest, now));
      // floor.check, as for the person's own message: a crisis exchange is never stored in the pod (the pod's own safety lines are not either);
      // the person saw BasalMind's lines live. checkReply would be wrong here: BasalMind's help lines carry links (211.org) and would be dropped.
      if (at <= cleared || floor.check(t.text)) continue;
      if (!rows(sql, `INSERT INTO chat_between_seen (id) VALUES (?) ON CONFLICT DO NOTHING RETURNING id;`, t.id).length) continue;
      sql(`INSERT INTO chat_log (role, text, at, bid) VALUES ('basalmind', ?, ?, ?);`, keep(sql, t.text, true), at, t.id);      // bid: the frame drops its live bubble of the same id
    }
    sql(`DELETE FROM chat_between_seen WHERE rowid <= (SELECT max(rowid) FROM chat_between_seen) - ?;`, LOG_MAX * 4);
    trimLog(sql);
  });
}

// R2 B1 on #43: text about to be stored that carries this chat's block-marker token. The token is rotated (one cache miss, only then), so a stored
// copy is a dead token. strip: BasalMind's and the AI's words lose it (a space each; it is a random code to the person); the person's own words are
// kept exactly as typed, the rotation alone disarms them.
function keep(sql, text, strip) {
  const marker = state(sql).marker;
  if (!marker || !String(text).normalize("NFKC").includes(marker)) return text;
  sql(`UPDATE chat_state SET marker = ? WHERE id = 1;`, newMarker());
  return strip ? stripTok(String(text).normalize("NFKC"), marker) : text;
}

// The person's own message, at Send, in their own pod (FRAME-CONTRACT v2). -> its seq.
// nonce: the one-time number the pod minted for this Send (FRAME-CONTRACT v2), kept on the person's own row so a later BasalMind reply can be placed
// under the message it answers (takeBetween, BL#22546). A random number, not person data; it goes when the row goes (Clear chat, trim, reconcile).
export function logUser(sql, text, at, nonce = null) {
  ensureChat(sql);
  const seq = rows(sql, `INSERT INTO chat_log (role, text, at, nonce) VALUES ('user', ?, ?, ?) RETURNING seq;`, keep(sql, text, false), at, nonce)[0].seq;
  trimLog(sql);
  return seq;
}

const LOG_SQL = `CREATE TABLE IF NOT EXISTS chat_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'basalmind')), text TEXT NOT NULL, at INTEGER NOT NULL) STRICT;`;

export function ensureChat(sql) {
  ensureTurns(sql);
  ensureRules(sql);
  sql(`CREATE TABLE IF NOT EXISTS chat_between_seen (id TEXT PRIMARY KEY) STRICT;`);
  // A pod from before role "basalmind" has the older CHECK: rebuilt once, every row and seq kept. No await runs in between, so the Durable
  // Object commits it as one write; and it is safe to stop anywhere: a left-over chat_log_new is finished (no chat_log) or started again.
  const table = (n) => rows(sql, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?;`, n)[0];
  if (table("chat_log_new")) {
    if (table("chat_log")) sql(`DROP TABLE chat_log_new;`);
    else sql(`ALTER TABLE chat_log_new RENAME TO chat_log;`);
  }
  const had = table("chat_log");
  if (had && !had.sql.includes("'basalmind'")) {
    sql(LOG_SQL.replace("chat_log (", "chat_log_new ("));
    sql(`INSERT INTO chat_log_new (seq, role, text, at) SELECT seq, role, text, at FROM chat_log;`);
    sql(`DROP TABLE chat_log;`);      // DROP fires no delete trigger: chat_log_sources stay
    sql(`ALTER TABLE chat_log_new RENAME TO chat_log;`);
  }
  sql(LOG_SQL);
  sql(`CREATE TABLE IF NOT EXISTS chat_log_sources (seq INTEGER NOT NULL, facet TEXT NOT NULL, entry_id TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (seq, facet, entry_id)) STRICT;`);
  sql(`CREATE TRIGGER IF NOT EXISTS chat_log_deleted AFTER DELETE ON chat_log BEGIN DELETE FROM chat_log_sources WHERE seq = OLD.seq; END;`);
  sql(`CREATE TABLE IF NOT EXISTS chat_turn_stats (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL, outcome TEXT NOT NULL, why TEXT, ms INTEGER NOT NULL, input INTEGER, cached INTEGER, output INTEGER) STRICT;`);
  sql(`CREATE TABLE IF NOT EXISTS chat_state (id INTEGER PRIMARY KEY CHECK (id = 1), session_id TEXT NOT NULL, ai_line_at INTEGER, day TEXT, turns INTEGER NOT NULL DEFAULT 0, neurons INTEGER NOT NULL DEFAULT 0) STRICT;`);
  // BasalMind's own id for a basalmind row (the core reply's say_id, the between id), so the frame can drop the live bubble it drew for it.
  if (!rows(sql, `SELECT 1 FROM pragma_table_info('chat_log') WHERE name = 'bid';`).length) sql(`ALTER TABLE chat_log ADD COLUMN bid TEXT;`);
  if (!rows(sql, `SELECT 1 FROM pragma_table_info('chat_log') WHERE name = 'nonce';`).length) sql(`ALTER TABLE chat_log ADD COLUMN nonce TEXT;`);      // BL#22546
  if (!rows(sql, `SELECT 1 FROM pragma_table_info('chat_state') WHERE name = 'cleared_at';`).length) sql(`ALTER TABLE chat_state ADD COLUMN cleared_at INTEGER;`);
  // This chat's block-marker token (chat_prompt.js): random, kept in the pod, new at each Clear. Never shown, never sent anywhere but the model.
  if (!rows(sql, `SELECT 1 FROM pragma_table_info('chat_state') WHERE name = 'marker';`).length) sql(`ALTER TABLE chat_state ADD COLUMN marker TEXT;`);
}

function state(sql) {
  sql(`INSERT OR IGNORE INTO chat_state (id, session_id) VALUES (1, ?);`, newSessionId());
  sql(`UPDATE chat_state SET marker = ? WHERE id = 1 AND marker IS NULL;`, newMarker());      // a pod from before the marker gets one now
  return rows(sql, `SELECT * FROM chat_state WHERE id = 1;`)[0];
}

const key = (s) => `${s.facet}/${s.entry_id}/${s.hash}`;

// Every entry that may be read right now, as keys. Throws when a store cannot answer: then nothing is shown and nothing is deleted.
async function markedNow(facet) {
  const out = new Set();
  for (const f of CHAT_FACETS) for (const m of await facet("chatMarks", f)) out.add(key({ facet: f, ...m }));
  return out;
}

// Deletes every reply that could have drawn on an entry that is no longer marked, or no longer says the same. Run after any change to a facet and before any use.
export async function reconcile(sql, facet) {
  ensureChat(sql);
  if (!rows(sql, `SELECT 1 FROM chat_log_sources LIMIT 1;`).length) return;
  const marked = await markedNow(facet);
  const gone = new Set(rows(sql, `SELECT * FROM chat_log_sources;`).filter((s) => !marked.has(key(s))).map((s) => s.seq));
  for (const seq of gone) sql(`DELETE FROM chat_log WHERE seq = ?;`, seq);
}

export async function readLog(sql, facet) {
  await reconcile(sql, facet);
  const turns = rows(sql, `SELECT seq, role, text, at, bid FROM chat_log ORDER BY at, seq;`)
    .map(({ bid, ...t }) => (t.role === "basalmind" && bid ? { ...t, id: bid } : t));      // `id` only on BasalMind's rows (FRAME-CONTRACT say {id,text})
  return { turns, held: heldBundle(sql)?.sha256 ?? null };
}

export function clearLog(ctx, sql, now = Date.now()) {
  ensureChat(sql);
  state(sql);
  ctx.storage.transactionSync(() => {
    sql(`DELETE FROM chat_log;`);
    sql(`DELETE FROM chat_intents;`);      // nothing typed before Clear is answered after it
    sql(`UPDATE chat_state SET cleared_at = ? WHERE id = 1;`, now);      // and no BasalMind reply dated before it comes back
    sql(`UPDATE chat_state SET session_id = ?, marker = ? WHERE id = 1;`, newSessionId(), newMarker());      // a new conversation, also for Cloudflare; a new marker
  });
  return { ok: true };
}

// The page brings BasalMind's signed rule file; the pod believes only the signature.
export async function takeRules(sql, text, now, pinned = PINNED) {
  ensureChat(sql);
  return { stored: await acceptRules(sql, text, Math.floor(now / 1000), pinned) };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error("timeout")), ms); })]).finally(() => clearTimeout(timer));
}

function reserveTurn(sql, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const s = state(sql);
  const used = s.day === day ? s.turns : 0;
  if (used >= DAILY_TURNS) return false;
  sql(`UPDATE chat_state SET day = ?, turns = ?, neurons = ? WHERE id = 1;`, day, used + 1, s.day === day ? s.neurons : 0);
  return true;
}

const neuronsFor = (rate, input, output) => Math.ceil((input * rate.input + output * rate.output) / 1e6);
// The most this call can cost: a token is never shorter than one byte, plus a little per message for the model's own markers.
function worstCase(bundle, messages) {
  const bytes = messages.reduce((n, m) => n + new TextEncoder().encode(m.content).length + 16, 64);
  return neuronsFor(bundle.neurons, bytes, bundle.maxTokens);
}
// Taken before the call, so two turns together can never pass the cap.
function reserveNeurons(sql, n) {
  return rows(sql, `UPDATE chat_state SET neurons = neurons + ? WHERE id = 1 AND neurons + ? <= ? RETURNING day;`, n, n, DAILY_NEURONS)[0]?.day ?? null;
}
// Afterwards the real count replaces it. No count (an error, a timeout) = the worst case stays: Cloudflare may have counted it.
function settleNeurons(sql, day, reserved, rate, usage) {
  if (!usage.input || usage.output === null) return;
  sql(`UPDATE chat_state SET neurons = max(0, neurons + ?) WHERE id = 1 AND day = ?;`, neuronsFor(rate, usage.input, usage.output) - reserved, day);
}

// Best passages of both stores: they are each sorted best first, so take them in turns.
async function passagesFor(facet, q) {
  const lists = await Promise.all(CHAT_FACETS.map((f) => facet("chatRetrieve", f, { q }).then((l) => (Array.isArray(l) ? l.map((p) => ({ ...p, facet: f })) : []), () => [])));
  const out = [];
  for (let i = 0; i < PASSAGES_MAX; i++) for (const l of lists) if (l[i] && out.length < PASSAGES_MAX) out.push(l[i]);
  return out;
}

// facet(method, name, body) reaches a facet store. Answers, always one of:
//   { status: "reply", text, ai_line }     { status: "safety", lines }      { status: "blocked", line }
//   { status: "need_bundle" }     { status: "refused" | "unavailable" | "limit" | "changed" }      BasalMind's own chat answers these
export async function chatTurn({ ctx, env, sql, facet, publicKeys, origin, clock = Date.now, timeoutMs = MODEL_TIMEOUT_MS }, body) {
  ensureChat(sql);
  const started = clock();
  const seconds = Math.floor(started / 1000);
  const turn = await verifyHandoff(body, { publicKeys, origin, now: seconds, held: heldBundle(sql) });
  if (!turn) return { status: "refused" };
  if (turn.needBundle) return { status: "need_bundle" };
  // The frame says which message it is waiting for (the nonce it registered). A turn signed for another message is refused here, before anything is consumed.
  if (body?.expect !== undefined && (typeof body.expect !== "string" || body.expect !== turn.nonce)) return { status: "refused" };
  if (!takeTurn(sql, turn, seconds)) return { status: "refused" };
  const typed = takeIntent(sql, turn, started);
  if (typed === null) return { status: "refused" };      // not typed in this pod's own box, or already answered
  keepBundle(sql, turn);

  const end = (answer, usage = {}, why = null) => {
    sql(`INSERT INTO chat_turn_stats (turn_id, outcome, why, ms, input, cached, output) VALUES (?, ?, ?, ?, ?, ?, ?);`,
      turn.turnId, answer.status, why, clock() - started, usage.input ?? null, usage.cached ?? null, usage.output ?? null);
    sql(`DELETE FROM chat_turn_stats WHERE seq <= (SELECT max(seq) FROM chat_turn_stats) - ?;`, STATS_MAX);
    return answer;
  };

  const floor = makeChatFloor(loadRules(sql, seconds));
  const kind = floor.check(turn.message);
  if (kind) return end({ status: "safety", lines: floor.lines(kind) });
  if (typeof env?.AI?.run !== "function") return end({ status: "unavailable" });
  if (!reserveTurn(sql, started)) return end({ status: "limit" });

  try {
    await reconcile(sql, facet);
  } catch (e) {
    return end({ status: "unavailable" }, {}, "marks");
  }
  takeBetween(ctx, sql, turn.between, floor, started, typed.seq);
  const passages = await passagesFor(facet, turn.message);
  // The message itself was logged at Send (logUser): it goes in once, as this turn's message, not again as history.
  const earlier = rows(sql, `SELECT seq, role, text, at FROM chat_log WHERE seq IS NOT ? ORDER BY at, seq;`, typed.seq);
  // Everything this reply could have drawn on: what it is shown now, and what the earlier replies it is shown were shown.
  const sources = new Map();
  const add = (s) => sources.set(key(s), s);
  for (const p of passages) add({ facet: p.facet, entry_id: p.entry_id, hash: p.hash });
  const shown = new Set(windowTurns(earlier).window.map((t) => t.seq));
  for (const s of rows(sql, `SELECT * FROM chat_log_sources;`)) if (shown.has(s.seq)) add({ facet: s.facet, entry_id: s.entry_id, hash: s.hash });

  const messages = buildMessages({ bundle: turn.bundle, turns: earlier, passages, message: turn.message, context: turn.context, marker: state(sql).marker });
  const reserved = worstCase(turn.bundle, messages);
  const day = reserveNeurons(sql, reserved);
  if (day === null) return end({ status: "limit" }, {}, "neurons");
  let answer;
  try {
    answer = readAnswer(await withTimeout(env.AI.run(...runArgs(turn.bundle, messages, state(sql).session_id)), timeoutMs));
  } catch (e) {
    return end({ status: "unavailable" }, {}, "model");      // never the error text: it can repeat the prompt
  }
  settleNeurons(sql, day, reserved, turn.bundle.neurons, answer.usage);
  const verdict = floor.checkReply(answer.text, turn.message);
  if (!verdict.ok) return end(verdict.kind === "crisis" ? { status: "safety", lines: floor.lines("self_harm") } : { status: "blocked", line: floor.blockedLine }, answer.usage, verdict.why);

  const shaped = guardReply(answer.text);      // a loop, or "added" with no tool: BasalMind's own chat answers instead
  if (!shaped.ok) return end({ status: "unavailable" }, answer.usage, shaped.why);
  answer = { ...answer, text: shaped.text };

  if (sources.size) {
    const marked = await markedNow(facet).catch(() => new Set());
    if ([...sources.keys()].some((k) => !marked.has(k))) return end({ status: "changed" }, answer.usage);
  }
  const now = clock();
  const said = state(sql).ai_line_at;
  const aiLine = turn.aiStatementDue || said === null || now - said >= AI_LINE_EVERY_MS;
  answer = { ...answer, text: keep(sql, answer.text, true) };      // R2 B1 on #43: a reply never keeps (nor shows) this chat's marker token
  ctx.storage.transactionSync(() => {
    const seq = rows(sql, `INSERT INTO chat_log (role, text, at) VALUES ('assistant', ?, ?) RETURNING seq;`, answer.text, now)[0].seq;
    for (const s of sources.values()) sql(`INSERT INTO chat_log_sources (seq, facet, entry_id, hash) VALUES (?, ?, ?, ?);`, seq, s.facet, s.entry_id, s.hash);
    trimLog(sql);
    if (aiLine) sql(`UPDATE chat_state SET ai_line_at = ? WHERE id = 1;`, now);
  });
  return end({ status: "reply", text: answer.text, ai_line: aiLine ? floor.aiLine : null }, answer.usage);
}
