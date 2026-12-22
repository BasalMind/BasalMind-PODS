// FacetStore -- the generic facet framework (PLAN P2), built from the P1 schema
// bundle (schema/dist/bundle.js). One Durable Object per facet name
// (idFromName(facet)); replaces the hand-written InventoryFacet.
//
// Only facets in PANEL_FACETS exist here: deployable AND whose data category's
// generated home is customer_pod (schema/build.mjs). Anything else is refused
// before any storage is touched.
//
// Reached ONLY over Workers RPC from PodRoot, after PodRoot verified a panel
// session (src/panel_auth.js). It has no fetch() handler, no HTTP surface and
// no auth of its own.
//
// Writes (DESIGN s6.3, FABLE-REVIEW-P2 s6):
//   - ops are validated with the facet's own zod op schema (schema/lib.js);
//   - every write is a receipt; the same receipt_id with the same ops is
//     idempotent, with different ops a 409;
//   - Undo is a superseding op (facet_undo) and only undoes a receipt whose ops
//     are still the latest for each item, within UNDO_WINDOW_MS;
//   - after that window every stored value copy used for Undo (ops value_json,
//     prior values, leave-out word) is purged: removed items do not linger. An
//     alarm does it on time even if nobody opens the pod again, and "forget"
//     drops an item's copies at once when the person asks.
import { DurableObject } from "cloudflare:workers";
import { PANEL_FACETS } from "../schema/dist/bundle.js";
import { opSchema } from "../schema/lib.js";
import { canonicalJson } from "../schema/canonical.js";
import { facet as health } from "../schema/facets/health.js";
import { facet as money } from "../schema/facets/money.js";
import { facet as memoir } from "../schema/facets/memoir.js";
import { facet as journal } from "../schema/facets/journal.js";
import { facet as plans } from "../schema/facets/plans.js";
import { chatMarks, chatRetrieve } from "./chat_retrieve.js";
import { ensureSmart, dropVectors, smartState, setSmart, smartSearch, fillVectors } from "./journal_smart.js";
import { ensureReadMode, readMode, setReadMode, MODES, FLAGS, pruneVectors } from "./ai_read_mode.js";
import { dumpTables, FACET_EXCLUDED } from "./export.js";

export const READ_MODE_FACETS = ["journal", "plans"];

export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000; // retention choice, one constant
export const MAX_OPS_PER_RECEIPT = 20;
const ALARM_RETRY_MS = 60 * 60 * 1000;
export const PURGE_SLACK_MS = 1000;      // purge() keeps a copy exactly as old as the window, so the alarm fires just after it

const DEFS = { health, money, memoir, journal, plans };
export const DEFS_FOR_TEST = DEFS;      // test/panel/export_all.test.js: a defined facet must be in the person's export once it is a panel facet
// Facets a person can empty in one step (with a fresh passkey tap in the pod's own tab, src/index.js).
export const ERASABLE_FACETS = Object.keys(PANEL_FACETS);      // every panel facet (BL#22532): journal, plans, health -- and any later one
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OP_SCHEMAS = Object.fromEntries(
  Object.keys(PANEL_FACETS).map((name) => [name, opSchema(DEFS[name])]),
);

export class FacetError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function isPanelFacet(name) {
  return typeof name === "string" && Object.hasOwn(PANEL_FACETS, name);
}

const te = new TextEncoder();
async function sha256Hex(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toColumn(v) {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v) || (v && typeof v === "object")) return JSON.stringify(v);
  return v;
}

export class FacetStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.facetName = null;
  }

  sql(q, ...b) {
    return this.ctx.storage.sql.exec(q, ...b);
  }

  // The only RPC entry (PodRoot.facetCall). Errors come back as data so their
  // status survives the RPC boundary.
  async call(method, facet, body) {
    if (!["read", "apply", "undo", "erase", "forget", "smart", "setSmart", "smartSearch", "chatRetrieve", "chatMarks", "readMode", "setReadMode", "exportTables"].includes(method)) return { __error: "bad_method", status: 400 };
    try {
      return await this[method](facet, body);
    } catch (e) {
      if (e instanceof FacetError) return { __error: e.code, status: e.status };
      throw e;
    }
  }

  rows(q, ...b) {
    return [...this.sql(q, ...b)];
  }

  // Idempotent: generated DDL + the framework's own tables.
  ensure(facet) {
    if (!isPanelFacet(facet)) throw new FacetError(404, "unknown_facet");
    if (this.facetName === facet) return PANEL_FACETS[facet];
    if (this.facetName !== null) throw new FacetError(500, "facet_mismatch");
    const def = PANEL_FACETS[facet];
    for (const stmt of def.sql.split(/;\s*\n/).map((s) => s.trim()).filter((s) => s && !/^(--[^\n]*\n?)+$/.test(s))) {
      this.sql(stmt + ";");
    }
    this.sql(`CREATE TABLE IF NOT EXISTS facet_receipts (
      receipt_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('write', 'undo')),
      ops_hash TEXT NOT NULL, undoes TEXT, op_ids TEXT NOT NULL, leave_out_text TEXT,
      at INTEGER NOT NULL, purged INTEGER NOT NULL DEFAULT 0
    ) STRICT;`);
    this.sql(`CREATE TABLE IF NOT EXISTS facet_op_prior (
      op_id TEXT PRIMARY KEY, prior_json TEXT, at INTEGER NOT NULL
    ) STRICT;`);
    this.sql(`CREATE TABLE IF NOT EXISTS facet_self (name TEXT PRIMARY KEY) STRICT;`);      // alarm() has no arguments: it reads its own facet here
    this.sql(`INSERT OR IGNORE INTO facet_self (name) VALUES (?);`, facet);
    if (facet === "journal") ensureSmart((q, ...b) => this.sql(q, ...b));      // the mark column (pods older than it) and the one view the AI reads
    if (facet === "plans") {      // the same one read point for any model, by the person's read mode (src/ai_read_mode.js)
      ensureReadMode((q, ...b) => this.sql(q, ...b), this.listNames(def).map((t) => ({ table: `plans_${t}`, cols: `'${t}' AS thing` })));
    }
    this.facetName = facet;
    return def;
  }

  // The Undo copy's time limit holds with nobody around: one alarm, at the oldest copy's end.
  async arm(facet) {
    if ((await this.ctx.storage.getAlarm()) !== null) return;
    const ops = this.rows(`SELECT min(at) AS at FROM ${facet}_ops WHERE value_json IS NOT NULL;`)[0]?.at;      // ISO text here, ms below
    const prior = this.rows(`SELECT min(at) AS at FROM facet_op_prior;`)[0]?.at;
    const oldest = [ops ? Date.parse(ops) : null, prior ?? null].filter((v) => v !== null);
    if (oldest.length) await this.ctx.storage.setAlarm(Math.min(...oldest) + UNDO_WINDOW_MS + PURGE_SLACK_MS);
  }

  // An alarm lost to an error is set again here (an hour on), and by any later read or write.
  async alarm() {
    let done = false;
    try {
      const self = this.rows(`SELECT name FROM facet_self;`)[0];
      if (self) {
        this.ensure(self.name);
        this.purge(self.name);
        await this.arm(self.name);
      }
      done = true;
    } finally {
      if (!done) await this.ctx.storage.setAlarm(Date.now() + ALARM_RETRY_MS);
    }
  }

  // body: { receipt_id } -> { ok }. "Delete now": every copy kept for Undo of the items that write touched goes at once (an entry's text also sits
  // in the op that first added it), and no receipt for them can be undone.
  async forget(facet, body) {
    this.ensure(facet);
    const target = body?.receipt_id;
    if (typeof target !== "string" || !/^[0-9a-f-]{36}$/.test(target)) throw new FacetError(400, "bad_receipt_id");
    const items = this.rows(`SELECT DISTINCT list, item_id FROM ${facet}_ops WHERE receipt_id = ?;`, target);
    if (!items.length) throw new FacetError(404, "no_such_receipt");
    this.ctx.storage.transactionSync(() => {
      for (const { list, item_id } of items) {
        this.sql(`UPDATE ${facet}_ops SET value_json = NULL WHERE list = ? AND item_id = ?;`, list, item_id);
        this.sql(`DELETE FROM facet_op_prior WHERE op_id IN (SELECT op_id FROM ${facet}_ops WHERE list = ? AND item_id = ?);`, list, item_id);
        this.sql(`UPDATE facet_receipts SET leave_out_text = NULL, purged = 1, ops_hash = ''
          WHERE receipt_id IN (SELECT receipt_id FROM ${facet}_ops WHERE list = ? AND item_id = ?);`, list, item_id);
      }
      this.dropSearchData(facet, items.map((i) => i.item_id));
    });
    this.embedLater(facet);
    return { ok: true };
  }

  // Smarter search (src/journal_smart.js): the journal only.
  smartSql(facet) {
    this.ensure(facet);
    if (facet !== "journal") throw new FacetError(404, "unknown_facet");
    return (q, ...b) => this.sql(q, ...b);
  }

  smart(facet) {
    return smartState(this.smartSql(facet), this.env);
  }

  setSmart(facet, body) {
    const sql = this.smartSql(facet);
    const out = setSmart(this.ctx, sql, this.env, body);
    if (out.on) this.embedLater(facet);
    return out;
  }

  smartSearch(facet, body) {
    return smartSearch(this.smartSql(facet), this.env, body);
  }

  // The read mode (src/ai_read_mode.js). Only PodRoot calls these, and only setReadMode after a fresh passkey assertion bound to `mode`.
  readMode(facet) {
    if (!READ_MODE_FACETS.includes(facet)) throw new FacetError(404, "unknown_facet");
    this.ensure(facet);
    return { mode: readMode((q, ...b) => this.sql(q, ...b)) };
  }

  setReadMode(facet, body) {
    if (!READ_MODE_FACETS.includes(facet)) throw new FacetError(404, "unknown_facet");
    if (!MODES.includes(body?.mode)) throw new FacetError(400, "bad_mode");
    this.ensure(facet);
    const sql = (q, ...b) => this.sql(q, ...b);
    let out;
    this.ctx.storage.transactionSync(() => {
      out = setReadMode(sql, body.mode);
      pruneVectors(sql);
    });
    return { mode: out };
  }

  // What the person's own AI may be shown for one message (src/chat_retrieve.js). The only way chat reads an entry or a plan.
  chatRetrieve(facet, body) {
    this.ensure(facet);
    return chatRetrieve((q, ...b) => this.sql(q, ...b), this.env, facet, body);
  }

  chatMarks(facet) {
    this.ensure(facet);
    return chatMarks((q, ...b) => this.sql(q, ...b));
  }

  // After a change is committed, never before: a save does not wait on the model.
  embedLater(facet) {
    if (facet === "journal") this.ctx.waitUntil(fillVectors((q, ...b) => this.sql(q, ...b), this.env).catch(() => {}));
  }

  // Inside the caller's transaction: these entries' words are changing.
  dropSearchData(facet, itemIds) {
    if (facet === "journal") dropVectors((q, ...b) => this.sql(q, ...b), itemIds);
  }

  listNames(def) {
    return Object.keys(def.lists);
  }

  table(facet, list) {
    return `${facet}_${list}`;
  }

  // Undo copies older than the window lose their values (FABLE-REVIEW-P2 s6).
  purge(facet, now = Date.now()) {
    const cut = now - UNDO_WINDOW_MS;
    this.sql(`UPDATE ${facet}_ops SET value_json = NULL WHERE value_json IS NOT NULL AND at < ?;`, new Date(cut).toISOString());
    this.sql(`DELETE FROM facet_op_prior WHERE at < ?;`, cut);
    this.sql(`UPDATE facet_receipts SET leave_out_text = NULL, purged = 1 WHERE purged = 0 AND at < ?;`, cut);
    this.sql(`UPDATE facet_receipts SET ops_hash = '' WHERE purged = 1 AND ops_hash <> '';`);      // a hash of the words goes with them
    this.sql(`UPDATE facet_receipts SET leave_out_text = NULL WHERE leave_out_text IS NOT NULL;`);      // release 1: a word an older panel's tick kept is dropped
  }

  readItem(facet, list, id) {
    return this.rows(`SELECT * FROM ${this.table(facet, list)} WHERE id = ?;`, id)[0] ?? null;
  }

  async read(facet) {
    const def = this.ensure(facet);
    this.purge(facet);
    const lists = {};
    for (const list of this.listNames(def)) {
      const fields = def.lists[list].fields;
      lists[list] = this.rows(`SELECT * FROM ${this.table(facet, list)} ORDER BY rowid;`).map((r) => {
        const item = { id: r.id, updated_at: r.updated_at };
        for (const f of fields) if (r[f.name] !== null && r[f.name] !== undefined) item[f.name] = r[f.name];
        return item;
      });
    }
    await this.arm(facet);      // a lost alarm comes back the next time the pod is read
    const cut = Date.now() - UNDO_WINDOW_MS;
    const undoable = this.rows(
      `SELECT receipt_id, at FROM facet_receipts r WHERE kind = 'write' AND at >= ? AND purged = 0
         AND NOT EXISTS (SELECT 1 FROM facet_receipts u WHERE u.undoes = r.receipt_id) ORDER BY at DESC LIMIT 20;`, cut,
    ).map((r) => ({ receipt_id: r.receipt_id, at: new Date(r.at).toISOString() }));
    return { facet, version: def.version, lists, undoable };
  }

  writeItem(facet, def, list, id, value, at) {
    const fields = def.lists[list].fields.map((f) => f.name);
    const cols = ["id", ...fields, "updated_at"];
    const vals = [id, ...fields.map((f) => toColumn(f === "ai_may_read" || f === "ai_off_limits" ? value[f] ?? 0 : value[f])), at];      // an Undo copy from before the mark means no
    this.sql(
      `INSERT INTO ${this.table(facet, list)} (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
       ON CONFLICT (id) DO UPDATE SET ${cols.slice(1).map((c) => `"${c}" = excluded."${c}"`).join(", ")};`,
      ...vals,
    );
  }

  rowToValue(def, list, row) {
    const v = {};
    for (const f of def.lists[list].fields) if (row[f.name] !== null && row[f.name] !== undefined) v[f.name] = row[f.name];
    return v;
  }

  // body: { receipt_id, ops } -> { receipt_id, op_ids }
  // Release 1 (medical-safety-fixes-1, BL#21901): the allergy tick is removed. A body with leave_out: true is refused, and no answer ever carries
  // leave_out_text (not even an undo or a retry of a receipt an older panel wrote): nothing in the lists leaves the pod.
  async apply(facet, body) {
    const def = this.ensure(facet);
    const receiptId = body?.receipt_id;
    if (typeof receiptId !== "string" || !/^[0-9a-f-]{36}$/.test(receiptId)) throw new FacetError(400, "bad_receipt_id");
    if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS_PER_RECEIPT) throw new FacetError(400, "bad_ops");
    const ops = [];
    const flagged = READ_MODE_FACETS.includes(facet);
    // R1 N5: every write to a flagged facet names the mode its screen was drawn for (never "mixed": the panel resolves that first); another mode = 409.
    // A receipt of removes only depends on no mode and needs none (removing never makes anything readable).
    const needsMode = flagged && body.ops.some((o) => o?.op !== "remove");
    if (needsMode && !MODES.includes(body.mode)) throw new FacetError(400, "mode_required");
    if (needsMode && body.mode !== readMode((q, ...b) => this.sql(q, ...b))) throw new FacetError(409, "mode_changed");      // drawn for another mode: reload
    for (const raw of body.ops) {
      if (raw?.op === "mark") {      // the only way a flag changes (R1 M1 / R2 #3): one flag, on or off, nothing else
        if (!flagged || !FLAGS.includes(raw.flag) || typeof raw.on !== "boolean" || typeof raw.list !== "string" || !Object.hasOwn(def.lists, raw.list)
          || typeof raw.id !== "string" || !UUID_RE.test(raw.id)
          || Object.keys(raw).some((k) => !["op", "list", "id", "flag", "on"].includes(k))) throw new FacetError(400, "bad_op");
        ops.push({ op: "mark", list: raw.list, id: raw.id, value: { [raw.flag]: raw.on } });
        continue;
      }
      const r = OP_SCHEMAS[facet].safeParse(raw);
      if (!r.success || r.data.op === "undo") throw new FacetError(400, "bad_op");
      ops.push(r.data);
    }
    if (body.leave_out === true) throw new FacetError(400, "leave_out_not_allowed");
    const opsHash = await sha256Hex(canonicalJson({ ops, leave_out: false }));      // the same hash a pre-release-1 write without the tick had
    const existing = this.rows(`SELECT * FROM facet_receipts WHERE receipt_id = ?;`, receiptId)[0];
    if (existing) {
      if (existing.kind !== "write" || (existing.ops_hash !== "" && existing.ops_hash !== opsHash)) throw new FacetError(409, "receipt_conflict");
      await this.arm(facet);
      return { receipt_id: receiptId, op_ids: JSON.parse(existing.op_ids) };
    }
    const now = Date.now();
    const at = new Date(now).toISOString();
    const opIds = ops.map(() => crypto.randomUUID());
    // R2 (A): an item removed and added again in one receipt would change its flags without a mark op. Refused.
    const removed = new Set();
    for (const op of ops) {
      const k = op.list + "\u0000" + op.id;
      if (op.op === "remove") removed.add(k);
      else if (op.op === "add" && removed.has(k)) throw new FacetError(400, "bad_op");
    }
    this.ctx.storage.transactionSync(() => {
      this.purge(facet, now);
      ops.forEach((op, i) => {
        const prior = this.readItem(facet, op.list, op.id);
        if (op.op === "add" && prior) throw new FacetError(409, "item_exists");
        if (op.op !== "add" && !prior) throw new FacetError(404, "no_such_item");
        if (op.op === "add" && facet === "plans" && this.rows(`SELECT 1 FROM ${this.table(facet, op.list)};`).length) throw new FacetError(409, "item_exists");      // one plan per thing
        if (op.op === "remove") this.sql(`DELETE FROM ${this.table(facet, op.list)} WHERE id = ?;`, op.id);
        else if (op.op === "mark") {
          const [flag, on] = Object.entries(op.value)[0];
          this.sql(`UPDATE ${this.table(facet, op.list)} SET "${flag}" = ?, updated_at = ? WHERE id = ?;`, on ? 1 : 0, at, op.id);
        } else if (op.op === "set" && flagged) {
          const keep = Object.fromEntries(FLAGS.map((f) => [f, prior[f] ?? 0]));      // a text save keeps the stored marks, whatever it sent
          this.writeItem(facet, def, op.list, op.id, { ...op.value, ...keep }, at);
        } else this.writeItem(facet, def, op.list, op.id, op.value, at);
        // A mark is kept in the op history as a "set" of the whole row after it (the history's own op names predate marks; Undo reads the prior copy).
        const logged = op.op === "mark" ? { op: "set", value: this.rowToValue(def, op.list, this.readItem(facet, op.list, op.id)) } : op;
        this.sql(
          `INSERT INTO ${facet}_ops (op_id, receipt_id, op, list, item_id, value_json, at, supersedes) VALUES (?, ?, ?, ?, ?, ?, ?, NULL);`,
          opIds[i], receiptId, logged.op, op.list, op.id, op.op === "remove" ? null : JSON.stringify(logged.value), at,
        );
        this.sql(`INSERT INTO facet_op_prior (op_id, prior_json, at) VALUES (?, ?, ?);`,
          opIds[i], prior ? JSON.stringify(this.rowToValue(def, op.list, prior)) : null, now);
      });
      this.sql(`INSERT INTO facet_receipts (receipt_id, kind, ops_hash, undoes, op_ids, leave_out_text, at) VALUES (?, 'write', ?, NULL, ?, ?, ?);`,
        receiptId, opsHash, JSON.stringify(opIds), null, now);
      this.dropSearchData(facet, ops.map((op) => op.id));
      if (flagged) pruneVectors((q, ...b) => this.sql(q, ...b));
    });
    this.embedLater(facet);
    await this.arm(facet);
    return { receipt_id: receiptId, op_ids: opIds };
  }

  // The person's own copy of this facet (pod-export-1): every item table (incl. ai_may_read / ai_off_limits), the read mode and the smart setting, namespaced "<facet>/<table>".
  // Only PodRoot calls it, and only for the panel export after a fresh passkey tap; the signed GET /export never reaches a facet.
  async exportTables(facet) {
    this.ensure(facet);
    const out = {};
    for (const [name, rows] of Object.entries(dumpTables((q, ...b) => this.sql(q, ...b), FACET_EXCLUDED(facet), { strict: true }))) out[`${facet}/${name}`] = rows;
    return out;
  }

  // Delete all (cutback-journal-1): every entry AND every copy kept for Undo goes in one transaction. Nothing here can be undone by the panel
  // (Cloudflare's own point-in-time recovery may still hold it for up to 30 days; BasalMind's acknowledgment says so).
  async erase(facet) {
    const def = this.ensure(facet);
    if (!ERASABLE_FACETS.includes(facet)) throw new FacetError(400, "erase_not_allowed");
    this.ctx.storage.transactionSync(() => {
      for (const list of this.listNames(def)) this.sql(`DELETE FROM ${this.table(facet, list)};`);
      this.sql(`DELETE FROM ${facet}_ops;`);
      this.sql(`DELETE FROM facet_op_prior;`);
      this.sql(`DELETE FROM facet_receipts;`);
      if (facet === "journal") this.sql(`DELETE FROM journal_vectors;`);
    });
    await this.ctx.storage.deleteAlarm();
    return { ok: true };
  }

  // facet_undo: a superseding op per original op, newest first.
  async undo(facet, body) {
    const def = this.ensure(facet);
    const target = body?.receipt_id;
    if (typeof target !== "string" || !/^[0-9a-f-]{36}$/.test(target)) throw new FacetError(400, "bad_receipt_id");
    const now = Date.now();
    this.purge(facet, now);
    const rec = this.rows(`SELECT * FROM facet_receipts WHERE receipt_id = ? AND kind = 'write';`, target)[0];
    if (!rec) throw new FacetError(404, "no_such_receipt");
    const done = this.rows(`SELECT * FROM facet_receipts WHERE undoes = ?;`, target)[0];
    if (done) {
      return { receipt_id: done.receipt_id, undone: target, op_ids: JSON.parse(done.op_ids) };
    }
    if (rec.purged || rec.at < now - UNDO_WINDOW_MS) throw new FacetError(410, "expired");
    const originals = this.rows(`SELECT o.*, p.prior_json FROM ${facet}_ops o JOIN facet_op_prior p ON p.op_id = o.op_id
      WHERE o.receipt_id = ? ORDER BY o.rowid DESC;`, target);
    if (originals.length !== JSON.parse(rec.op_ids).length) throw new FacetError(410, "expired");
    for (const o of originals) {
      // R1 N1: a later op on the same item from THIS receipt (a text set + its mark) does not block; anything newer from another receipt does.
      const latest = this.rows(`SELECT op_id, receipt_id FROM ${facet}_ops WHERE list = ? AND item_id = ? ORDER BY rowid DESC LIMIT 1;`, o.list, o.item_id)[0];
      if (!latest || latest.receipt_id !== target) throw new FacetError(409, "not_latest");
    }
    const undoReceipt = crypto.randomUUID();
    const at = new Date(now).toISOString();
    const opIds = originals.map(() => crypto.randomUUID());
    this.ctx.storage.transactionSync(() => {
      originals.forEach((o, i) => {
        const prior = o.prior_json ? JSON.parse(o.prior_json) : null;
        if (o.op === "remove" && facet === "plans" && this.rows(`SELECT 1 FROM ${this.table(facet, o.list)} WHERE id <> ?;`, o.item_id).length) throw new FacetError(409, "not_latest");      // a newer plan stands there
        if (o.op === "add") this.sql(`DELETE FROM ${this.table(facet, o.list)} WHERE id = ?;`, o.item_id);
        else this.writeItem(facet, def, o.list, o.item_id, prior, at);
        this.sql(
          `INSERT INTO ${facet}_ops (op_id, receipt_id, op, list, item_id, value_json, at, supersedes) VALUES (?, ?, 'undo', ?, ?, NULL, ?, ?);`,
          opIds[i], undoReceipt, o.list, o.item_id, at, o.op_id,
        );
      });
      this.sql(`INSERT INTO facet_receipts (receipt_id, kind, ops_hash, undoes, op_ids, leave_out_text, at) VALUES (?, 'undo', '', ?, ?, ?, ?);`,
        undoReceipt, target, JSON.stringify(opIds), null, now);
      this.dropSearchData(facet, originals.map((o) => o.item_id));
    });
    this.embedLater(facet);
    return { receipt_id: undoReceipt, undone: target, op_ids: opIds };
  }
}
