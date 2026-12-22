// Seamless own-AI (Jonah 2026-12-22, DESIGN-SEAMLESS.md P2): which journal entries and plans the person's own AI may read.
//   marked_only        -- today's rule, and the rule for any pod whose owner never chose: only rows marked "my AI may read this" (ai_may_read = 1).
//   all_but_off_limits -- Jonah's design: every row except the ones the person marked Off-limits (ai_off_limits = 1). A new row is readable.
// In both modes Off-limits wins over "may read". The two flags change ONLY through a "mark" op (facet_store.js): a text save never touches them.
// The mode lives in each facet's own SQLite (journal, plans) and is read INSIDE the one view every model reads (ai_readable_passages), so a mode
// switch or an Off-limits mark counts from the next query, with no cache. Written ONLY by PodRoot's /panel/api/ai-read-mode route after a fresh
// passkey assertion bound to the chosen mode (src/index.js, src/panel_auth.js purpose "ai_read_mode"). Nothing BasalMind sends -- the signed
// chat bundle (chat_handoff.js parses a fixed field list), the signed rule file (chat_rules.js: safety patterns only) or a postMessage (closed
// PanelIn union) -- reaches this file.
export const MODES = ["marked_only", "all_but_off_limits"];
export const DEFAULT_MODE = "marked_only";

const rows = (sql, q, ...b) => [...sql(q, ...b)];
// Off-limits ALWAYS wins, in both modes (R2 decision 2026-12-22): a row marked Off-limits is never read, whatever the mode or its other mark.
const READABLE = `ai_off_limits = 0 AND ((SELECT mode FROM ai_read_setting WHERE id = 1) = 'all_but_off_limits' OR ai_may_read = 1)`;
export const FLAGS = ["ai_may_read", "ai_off_limits"];

// Derived data follows the rule: a vector of a row the AI may no longer read is deleted (journal only has vectors).
export function pruneVectors(sql) {
  if (!rows(sql, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'journal_vectors';`).length) return;
  sql(`DELETE FROM journal_vectors WHERE item_id NOT IN (SELECT entry_id FROM ai_readable_passages);`);
}

function ensureColumn(sql, table) {
  if (!rows(sql, `PRAGMA table_info(${table});`).some((c) => c.name === "ai_off_limits")) {
    sql(`ALTER TABLE ${table} ADD COLUMN ai_off_limits INTEGER NOT NULL DEFAULT 0 CHECK (ai_off_limits IN (0, 1));`);      // pods older than the flag
  }
}

// tables: [{ table, thing }] where thing is a column name or a quoted literal; extra: more columns of the view (journal: day).
// Idempotent, and it REPLACES an older view (a pod made before the mode existed has the marked-only view).
export function ensureReadMode(sql, parts) {
  sql(`CREATE TABLE IF NOT EXISTS ai_read_setting (id INTEGER PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL CHECK (mode IN ('marked_only', 'all_but_off_limits')), at INTEGER NOT NULL) STRICT;`);
  for (const p of parts) ensureColumn(sql, p.table);
  sql(`DROP VIEW IF EXISTS ai_readable_passages;`);
  sql(`CREATE VIEW ai_readable_passages AS ${parts.map((p) => `SELECT id AS entry_id, text, ${p.cols} FROM ${p.table} WHERE ${READABLE}`).join(" UNION ALL ")};`);
}

export function readMode(sql) {
  return rows(sql, `SELECT mode FROM ai_read_setting WHERE id = 1;`)[0]?.mode ?? DEFAULT_MODE;
}

export function setReadMode(sql, mode, now = Date.now()) {
  if (!MODES.includes(mode)) return null;
  sql(`INSERT INTO ai_read_setting (id, mode, at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET mode = excluded.mode, at = excluded.at;`, mode, now);
  return readMode(sql);
}
