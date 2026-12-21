// Own-AI chat: THE one way the chat gets words from the journal or the plans. It reads the view ai_readable_passages (what the person marked "my own AI may
// read this") and never a table, so nothing un-marked can be asked for, whatever a message, a model or a rule file says. No cache: a mark switched off counts
// at the next message. How many and how long are fixed here, not by the caller.
import { smartSearch, QUERY_MAX } from "./journal_smart.js";
import { sha256Hex } from "./encoding.js";
import { stemsOf, wordMatches } from "../panel/journal_words.js";
import { PASSAGES_MAX, PASSAGE_CHARS } from "./chat_prompt.js";

export const QUERY_CHARS = QUERY_MAX;      // counted the way smartSearch counts (UTF-16 units), so a long message with emoji still searches by meaning (BL#22516)

// The message cut to QUERY_CHARS UTF-16 units, never inside a character (an emoji is 2 units).
export function queryOf(text) {
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > QUERY_CHARS) break;
    out += ch;
  }
  return out;
}
const COMMON = new Set(("about after all and any are because been before but can could did does for from get had has have her him his how into just like more much not now "
  + "off our out over really she should some that the their them then there they this too very was were what when where which who why will with would you your").split(" "));

const rows = (sql, q, ...b) => [...sql(q, ...b)];
const wordsOf = (text) => [...new Set((String(text).toLowerCase().match(/[\p{L}'\u2019]+/gu) || []).filter((w) => w.length >= 3 && !COMMON.has(w)))];

// A long entry is cut to the part around the first word that was asked about, not always to its beginning.
function windowOf(text, typed) {
  const low = text.toLowerCase();
  const at = typed.map((w) => low.indexOf(w.slice(0, Math.max(4, w.length - 3)))).filter((i) => i >= 0);
  const chars = Array.from(text);
  const first = at.length ? Array.from(text.slice(0, Math.min(...at))).length : 0;
  if (chars.length <= PASSAGE_CHARS || first < PASSAGE_CHARS - 200) return chars.slice(0, PASSAGE_CHARS).join("");
  return "..." + chars.slice(first - 200, first - 200 + PASSAGE_CHARS - 3).join("");
}

// Which entries may be read now and what they say (a hash), so a kept reply can be dropped when one of them changes. No words.
export async function chatMarks(sql) {
  return Promise.all(rows(sql, `SELECT entry_id, text FROM ai_readable_passages;`).map(async (e) => ({ entry_id: e.entry_id, hash: await sha256Hex(e.text) })));
}

// -> [{ entry_id, hash, kind: "journal" | "plan", day, thing, text }], best first. [] when nothing fits: passages are never sent "just in case".
export async function chatRetrieve(sql, env, facet, body) {
  const query = queryOf(typeof body?.q === "string" ? body.q.trim() : "").trim();
  if (!query) return [];
  // By meaning only where the person switched Smarter search on; its own cap, safety check and mark check apply. Otherwise by words.
  let ids = [];
  if (facet === "journal") {
    const found = await smartSearch(sql, env, { q: query }, { fill: false });
    ids = found.ids ?? [];
  }
  const typed = wordsOf(query);
  // read AFTER the last await: what is marked now is what counts
  const marked = rows(sql, `SELECT * FROM ai_readable_passages;`);
  const score = (e) => {
    const written = stemsOf(e.text.toLowerCase()), label = stemsOf(String(e.thing).toLowerCase());
    return typed.reduce((n, w) => n + (wordMatches(w, written) ? 2 : wordMatches(w, label) ? 1 : 0), 0);      // their own words count more than the label
  };
  const near = ids.map((id) => marked.find((e) => e.entry_id === id)).filter(Boolean);
  const byWords = marked.filter((e) => !ids.includes(e.entry_id)).map((e) => ({ e, n: score(e) })).filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || String(b.e.day ?? "").localeCompare(String(a.e.day ?? "")) || String(a.e.entry_id).localeCompare(String(b.e.entry_id)))
    .map((x) => x.e);
  return Promise.all([...near, ...byWords].slice(0, PASSAGES_MAX).map(async (e) => ({
    entry_id: e.entry_id, hash: await sha256Hex(e.text), kind: facet === "plans" ? "plan" : "journal", day: e.day ?? null, thing: e.thing, text: windowOf(e.text, typed),
  })));
}
