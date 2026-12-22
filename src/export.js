// Owner export (GET /export): a JSONL dump of the pod's SQLite tables plus a
// manifest carrying a sha256 per table, so the owner (or a new host, on
// move-out) can verify nothing was dropped or altered in transit.
//
// Format (text/jsonl, one JSON object per line):
//   line 1:  {"type":"manifest","format":"basalmind-pod-export-v1", pod_id,
//             generated_at, hash_covers, tables:{ name:{rows, sha256} }}
//   then:    {"type":"row","table":"<name>","row":{...}}   one per row
//
// Exactly which bytes each sha256 covers: the UTF-8 bytes of that table's
// row lines, each line being JSON.stringify({type:"row",table,row}) followed
// by "\n", concatenated in row order (ORDER BY rowid; insertion order for
// the append-only tables). The manifest line itself is not hashed.
//
// Table names are namespaced "<facet>/<table>" for facet DOs and bare for
// the pod root's own tables. Excluded on purpose: the replay-nonce cache
// (operational noise). The service key is never a SQL table (DO storage KV),
// so it cannot appear here. Known limit: rows are held in memory and BLOB
// columns are not representable; fine for the current schemas, revisit
// before large facets.
import { sha256Hex } from "./encoding.js";

export const EXPORT_FORMAT = "basalmind-pod-export-v1";
// Never exported: replay caches, panel sessions, single-use challenges and grants, and own-AI chat bookkeeping (the chat itself is exported).
const EXCLUDED_TABLES = new Set(["request_nonces", "panel_sessions", "used_challenges", "consumed_grants", "grant_failures", "chat_turns_used", "chat_bundle", "chat_state", "chat_turn_stats", "chat_intents", "chat_between_seen"]);
// The PANEL export (pod-export-1) has its OWN list; the signed GET /export above keeps EXCLUDED_TABLES exactly as it was.
// For the person's own download: chat_bundle (what BasalMind sent about them) and chat_turn_stats (their own use) ARE included; device credentials (passkeys), the panel meta row (it carries the setup grant id),
// failed-unlock counts, the log-acknowledged marker and the own-AI chat bookkeeping (intents, between-sessions seen) are not.
export const PANEL_ROOT_EXCLUDED = new Set([...EXCLUDED_TABLES].filter((t) => t !== "chat_bundle" && t !== "chat_turn_stats").concat(["passkeys", "panel_meta", "failed_unlocks", "log_ack", "chat_intents", "chat_between_seen"]));
export { EXCLUDED_TABLES };
// What the file says it leaves out (manifest "not_included"), so nobody thinks the copy is complete when it is not.
export const PANEL_NOT_INCLUDED = [
  { what: "Changes from the last 24 hours that you can still undo (edit history and Undo copies)", why: "Changes from the last 24 hours that you can still undo are not included. An entry you deleted is not handed back." },
  { what: "Search helpers made from your entries (vectors, use counters)", why: "Derived from what is in the file; not your own words." },
  { what: "Security bookkeeping: sign-in challenges, sessions, device keys, setup and unlock records", why: "Security bookkeeping, not included. The devices list shows a short hint of each device." },
  { what: "Own-AI chat bookkeeping (turn limits, session state, intents, what was seen between sessions)", why: "Bookkeeping, not your content. The chat itself is included." },
];
// What some fields mean (manifest "field_notes", the person's own download only). DRAFT words (FREEZE-WORDS), approved at the freeze.
export const PANEL_FIELD_NOTES = [
  { table: "chat_log", field: "nonce", note: "A one-time number your pod made when you pressed Send, so BasalMind's answer stays under your message." },      // BL#22546, DRAFT
];
// A facet's own store (pod-export-1): the item tables, the read mode and the smart-search setting go out; derived vectors, the usage counter, and the Undo / edit-history bookkeeping never do.
// <facet>_ops is not exported: forget() nulls its copies, and a deleted entry lingers there up to the Undo window; the item tables are the person's whole current data.
export const FACET_EXCLUDED = (facet) => new Set(["journal_vectors", "journal_smart_use", "facet_self", "facet_receipts", "facet_op_prior", `${facet}_ops`]);

// Returns { tableName: row[] } for every user table in this DO's SQLite, minus `exclude` (default: the pod root's list).
// strict (the panel export only): a BLOB value throws -- JSON cannot carry it, and a future binary column must fail loudly instead of corrupting a person's file. The signed route is unchanged.
export function dumpTables(sql, exclude = EXCLUDED_TABLES, { strict = false } = {}) {
  const names = [
    ...sql(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name;`),
  ]
    .map((r) => r.name)
    .filter((n) => !exclude.has(n));
  const out = {};
  for (const name of names) {
    let rows;
    try {
      rows = [...sql(`SELECT * FROM "${name}" ORDER BY rowid;`)];
    } catch {
      rows = [...sql(`SELECT * FROM "${name}";`)]; // WITHOUT ROWID table
    }
    if (strict) for (const row of rows) for (const v of Object.values(row)) if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) throw new Error(`export: table ${name} holds a BLOB value`);
    out[name] = rows;
  }
  return out;
}

// tables: { qualifiedName: row[] }. Returns the full JSONL body string.
export async function buildExport({ podId, generatedAt, tables, notIncluded, fieldNotes }) {
  const manifestTables = {};
  const bodies = [];
  for (const name of Object.keys(tables).sort()) {
    const lines = tables[name].map((row) => JSON.stringify({ type: "row", table: name, row }) + "\n");
    const text = lines.join("");
    manifestTables[name] = { rows: lines.length, sha256: await sha256Hex(text) };
    bodies.push(text);
  }
  const manifest = {
    type: "manifest",
    format: EXPORT_FORMAT,
    pod_id: podId,
    generated_at: generatedAt,
    hash_covers: "per table: UTF-8 bytes of its row lines (JSON.stringify of {type,table,row} + newline), concatenated in row order",
    tables: manifestTables,
    ...(notIncluded ? { not_included: notIncluded } : {}),      // only the person's own download says what it leaves out; the signed route's manifest is unchanged
    ...(fieldNotes ? { field_notes: fieldNotes } : {}),
  };
  return JSON.stringify(manifest) + "\n" + bodies.join("");
}
