// Own-AI chat: two shapes of a bad reply the pod never shows (judged run cq19-m1 on the same model, 2026-12-20). Fixed in the pod, because a claimed pod cannot be updated.
// 1. Repetition: a sentence said again is dropped (the first one stays). A run of LOOP_WORDS words seen LOOP_TIMES times even then is a loop, and the reply is not shown.
// 2. A claim that something was done: this chat has no tools, so "added to your list", "I saved it" or "I'll remind you" can never be true. Not shown.
// Not shown = the turn ends as "unavailable" and BasalMind's own chat answers it, which can really do those things. The reason is a word, never the text.
export const LOOP_WORDS = 8;
export const LOOP_TIMES = 3;
const MIN_WORDS = 4;      // "Yes." or "Good luck!" twice is not a loop

const DONE = "added|saved|logged|booked|scheduled|ordered|bought|sent|created|updated|removed|deleted|recorded|noted down|tracked|set up|cancell?ed|reserved";
const WILL = "add|save|log|book|schedule|order|buy|send|create|update|remove|delete|record|track|set up|cancel|reserve|remind";
const CLAIMS = [
  new RegExp(String.raw`\bi(?:'ve| have)?\s+(?:just\s+|now\s+|also\s+|already\s+|gone ahead and\s+)?(?:${DONE})\b`, "i"),
  new RegExp(String.raw`\b(?:it|that|this|they|these|those|everything|your \w+(?: \w+)?)(?:'s|'re| is| are| has been| have been| was| were)\s+(?:now\s+|been\s+|all\s+)?(?:${DONE})\b`, "i"),
  new RegExp(String.raw`\b(?:${DONE})\s+(?:it\s+|them\s+|that\s+|this\s+)?(?:to|in|on|for)\s+your\s+(?:shopping |grocery |to-do |todo |meal |food )?(?:list|calendar|journal|log|plan|cart|reminders?|schedule|account)\b`, "i"),
  new RegExp(String.raw`\b(?:i'll|i will|i'm going to|let me|i can)\s+(?:go ahead and\s+|now\s+|also\s+)?(?:${WILL})\b`, "i"),
  /\bdone[.!]\s*(?:i|it|your)\b/i,
];

const norm = (s) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

// -> { ok: true, text } | { ok: false, why: "empty" | "repeat" | "action" }
export function guardReply(text) {
  const plain = String(text ?? "");      // shown as written; only the checks see straightened quotes
  if (!plain.trim()) return { ok: false, why: "empty" };
  const straight = plain.replace(/[\u2018\u2019]/g, "'");
  if (CLAIMS.some((re) => re.test(straight))) return { ok: false, why: "action" };
  const seen = new Set();
  const lines = plain.split("\n").map((line) => {
    const parts = line.match(/[^.!?]+(?:[.!?]+|$)\s*/g) || [line];
    return parts.filter((p) => {
      const n = norm(p);
      if (n.split(" ").length < MIN_WORDS) return true;
      if (seen.has(n)) return false;
      seen.add(n);
      return true;
    }).join("");
  });
  const kept = lines.join("\n").replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n\n").trim();      // a line left empty by a dropped sentence leaves no gap
  const words = norm(kept).split(" ");
  const runs = new Map();
  for (let i = 0; i + LOOP_WORDS <= words.length; i++) {
    const k = words.slice(i, i + LOOP_WORDS).join(" ");
    const c = (runs.get(k) || 0) + 1;
    if (c >= LOOP_TIMES) return { ok: false, why: "repeat" };
    runs.set(k, c);
  }
  return { ok: true, text: kept };
}
