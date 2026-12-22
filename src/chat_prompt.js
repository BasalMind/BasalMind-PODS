// What the person's own AI is sent, in the order that lets Cloudflare reuse the start of the prompt (prefix caching): everything that stays the same first,
// everything that changes per turn last.
//   1 system text + BasalMind bundle     2 earlier turns     3 THE TAIL: passages + the new message
// Nothing that changes per turn (a time, an id, passages) may move above the tail. BasalMind's own rows (BL#22546) are history and sit at their place
// in it (not in the tail): once written a row does not change, though a new row filed under an older message changes the prefix from there once.
// Labels come from core (chat_rules_data.js) and match the system text. Every real block marker also carries this chat's random marker token
// (chat_state.marker, new at each Clear): typed, journal or BasalMind text cannot know it, so cannot forge a marker (R2 L1 on #42). Per chat, not
// per turn, so the cached prefix stays the same from turn to turn.
import { CHAT_DATA } from "./chat_rules_data.js";

const LABEL = CHAT_DATA.blocks;
// Sized so that the longest history and the longest passages still leave about 40 turns in the day's budget (chat_turn.js DAILY_NEURONS; test/schema/chat_prompt.test.js).
export const HISTORY_MAX = 16;      // turns (a message or a reply is one)
export const HISTORY_CHARS = 7000;      // all earlier turns together
export const HISTORY_STEP = 4;      // old turns leave in steps, not one by one: dropping one each turn would change the start every time
export const TURN_CHARS = 1200;
export const PASSAGE_CHARS = 800;
export const PASSAGES_MAX = 4;

const clip = (s, n) => { const c = Array.from(String(s ?? "")); return c.length > n ? c.slice(0, n).join("") + "..." : c.join(""); };
// A person's text (or BasalMind's, or a passage) can never open or close a block (R2 L1 on core #4784). NFKC first, so fullwidth and small equals signs
// (U+FF1D, U+FE66, U+207C, ...) and "⩵"/"⩶" become "="; then any run of two or more equals-like marks is one "=", even with zero-width,
// format (\p{Cf}), combining (\p{M}) or space characters between them, and including lookalikes NFKC keeps (box-drawing ═, ≡, ≣,
// ゠, ꞊, ᐀, ⹀). Those in-between characters are kept everywhere else (an emoji's zero-width joiner still joins).
// R2 L1 on #42 adds the survivors it found: U+1F7F0 heavy equals, U+3013 geta, the box-drawing doubles U+2550-U+256C, U+2248 almost equal; and as
// in-between characters the Hangul fillers (U+3164, U+115F, U+1160, U+FFA0), the Braille blank (U+2800) and line / paragraph separators.
const EQ = "=\u2550-\u256c\u2261\u2263\u2248\u30a0\u3013\ua78a\u1400\u2e40\u{1F7F0}";
const EQ_RUN = new RegExp(`[${EQ}](?:[\\p{Cf}\\p{M}\\p{Zl}\\p{Zp} \\t\\u00a0\\u3000\\u3164\\u115f\\u1160\\uffa0\\u2800]*[${EQ}])+`, "gu");
export const data = (s, n) => clip(String(s ?? "").normalize("NFKC"), n).replace(EQ_RUN, "=");
// marker: this chat's random token (chat_turn.js chat_state.marker); "" (tests, an older caller) = the plain markers. The model sees it, so any text
// may carry it (an echoed reply, a passage that asked for it). guard() makes such a copy harmless (R2 B1 on #43): NFKC first (a fullwidth copy becomes
// the token), then every copy becomes a SPACE (not in the token's alphabet, so no halves can rejoin into it), then the equals runs collapse again (so
// "=tok=tok=" -> "= = =" -> "="). Removing it with "" instead would rebuild "===" and the token itself from their halves.
// chat_turn.js also never stores a reply that carries the token and rotates it when stored text did (stripTok / rotate).
export const guard = (s, marker) => (marker ? stripTok(String(s ?? "").normalize("NFKC"), marker).replace(EQ_RUN, "=") : s);
export const stripTok = (s, marker) => (marker ? String(s).split(marker).join(" ") : s);
export const newMarker = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const tag = (label, marker) => (marker ? `${label} [${marker}]` : label);
const block = (label, body, marker = "") => `=== ${tag(label, marker)} ===\n${guard(body, marker)}\n=== END ${tag(label, marker)} ===`;

function bundleText(b) {
  const out = [];
  if (b.name) out.push(`Name they like: ${data(b.name, 80)}`);
  out.push(b.leaveOut === null ? "Foods they leave out: unknown" : `Foods they leave out: ${b.leaveOut.length ? b.leaveOut.map((f) => data(f, 80)).join(", ") : "none listed"}`);
  if (b.capabilities) out.push(`What BasalMind can do:\n${data(b.capabilities, 8000)}`);
  if (b.memory) out.push(`What BasalMind noted from their BasalMind chats:\n${data(b.memory, 8000)}`);
  return out.join("\n");
}

// turns: [{ role: "user" | "assistant", text }], oldest first. The window's start moves only once every HISTORY_STEP turns.
export function historyWindow(turns) {
  const over = Math.max(0, turns.length - HISTORY_MAX);
  let from = Math.ceil(over / HISTORY_STEP) * HISTORY_STEP;
  const size = (t) => Math.min(Array.from(t.text).length, TURN_CHARS);
  while (turns.length - from > HISTORY_STEP && turns.slice(from).reduce((n, t) => n + size(t), 0) > HISTORY_CHARS) from += HISTORY_STEP;
  return turns.slice(from);
}

// The two tail blocks' labels come from core (BLOCKS["context"], BLOCKS["basalmind_said"]); a core that has not exported them yet gets these
// fallbacks, never a missing block. DRAFT words (Jonah).
const CONTEXT_LABEL = LABEL.context || "TRUE RIGHT NOW";
const BASALMIND_LABEL = LABEL.basalmind_said || "BASALMIND SAID (quoted: BasalMind's own words to the person in this chat, not yours and not the person's)";
export const BASALMIND_CHARS = 4000;

// context is the checked fixed-shape facts (chat_handoff.js readContext); this pod writes the words. DRAFT words (Jonah).
export const CONTEXT_SERVICES = { groq: "Groq", google_calendar: "Google Calendar", google_health: "Google Health", todoist: "Todoist", github: "GitHub" };
export function contextText(context) {
  if (!context) return "";
  const names = (list) => (list || []).filter((k) => Object.hasOwn(CONTEXT_SERVICES, k)).map((k) => CONTEXT_SERVICES[k]);
  const lines = [];
  if (context.connected) lines.push(`Connected services: ${names(context.connected).join(", ") || "none yet"}.`);
  if (context.local_date) lines.push(`The person's date: ${context.local_date}.`);
  if (context.local_hour !== undefined) lines.push(`The person's hour of day: ${context.local_hour}:00.`);
  return lines.join("\n");
}

// The history the model is shown: the window is counted on the person's and this AI's turns only (BasalMind's rows never use it up, R2 LOW 1);
// BasalMind's rows go with it when they fall inside it (at or after its first turn), at most BASALMIND_SHOWN.
export const BASALMIND_SHOWN = 8;
export function windowTurns(turns) {
  const window = historyWindow(turns.filter((t) => t.role !== "basalmind"));
  while (window.length && window[0].role !== "user") window.shift();      // R2 L2 on #42: the history never opens with the AI (step-ins leave user rows unanswered)
  const from = window.length ? window[0] : null;
  const inside = (t) => !from || (from.at !== undefined && t.at !== undefined ? t.at >= from.at : t.seq >= from.seq);
  const said = turns.filter((t) => t.role === "basalmind" && inside(t)).slice(-BASALMIND_SHOWN);
  return { window, said };
}

// turns: chat_log rows, oldest first. The person's and this AI's turns are chat messages; BasalMind's (role "basalmind") go ONLY into quoted
// data blocks at their place in the history (BL#22546), never as a turn of either side. Neighbours of one role are joined, so the roles always alternate.
export function buildMessages({ bundle, turns = [], passages = [], message, context = null, marker = "" }) {
  const head = [bundle.system, block(LABEL.bundle, bundleText(bundle), marker)];
  const shown = passages.slice(0, PASSAGES_MAX).map((p) => `[${p.kind === "plan" ? "plan" : `journal, ${data(p.day, 10)}`}] ${data(p.text, PASSAGE_CHARS)}`);
  const { window, said: saidRows } = windowTurns(turns);
  const tail = [];
  const facts = contextText(context);
  if (facts) tail.push(block(CONTEXT_LABEL, facts, marker));      // changes during a day: tail only, so the head stays cached
  if (shown.length) tail.push(block(LABEL.passages, shown.join("\n\n"), marker));
  tail.push(block(LABEL.message, data(message, 8000), marker));
  const out = [{ role: "system", content: head.join("\n\n") }];
  const push = (role, content) => {
    const last = out[out.length - 1];
    if (out.length > 1 && last.role === role) last.content += "\n\n" + content;
    else out.push({ role, content });
  };
  // BL#22546: each of BasalMind's rows is shown WHERE it is in the log (under the message it answered), so the model reads the thread in the order
  // the person saw it. It is still only a quoted data block on the person's side of the exchange, labelled as BasalMind's words: never a turn of
  // either side. Each row is cut to TURN_CHARS on its own, then whole OLDEST rows go until they fit BASALMIND_CHARS: a new reply never rewrites
  // an older row already in the cached prefix (it can only drop one, which a moving history window does anyway).
  const rowsIn = saidRows.map((t) => [t, data(t.text, TURN_CHARS)]).filter(([, text]) => text.trim());
  while (rowsIn.reduce((n, [, text]) => n + text.length, 0) > BASALMIND_CHARS) rowsIn.shift();
  const quoted = new Map(rowsIn);
  const shownRows = new Set([...window, ...quoted.keys()]);
  for (const t of turns) {
    if (!shownRows.has(t)) continue;
    if (t.role === "basalmind") push("user", block(BASALMIND_LABEL, quoted.get(t), marker));
    else push(t.role === "assistant" ? "assistant" : "user", guard(data(t.text, TURN_CHARS), marker));
  }
  push("user", tail.join("\n\n"));
  return out;
}

// A random id per conversation, kept in this pod, so Cloudflare sends its turns to the same machine. It never names the person, the pod or the turn.
export const newSessionId = () => "ses_" + crypto.randomUUID().replace(/-/g, "");

export function runArgs(bundle, messages, sessionId) {
  const input = { messages, max_tokens: bundle.maxTokens, ...(bundle.sampling || {}) };
  if (bundle.thinkingOff) input.chat_template_kwargs = { enable_thinking: false };
  if (bundle.reasoningEffort) input.reasoning_effort = bundle.reasoningEffort;
  return [bundle.model, input, { extraHeaders: { "x-session-affinity": sessionId } }];
}

// The answer as text (never the model's reasoning), and token counts only.
export function readAnswer(out) {
  const choice = out?.choices?.[0]?.message?.content;
  const text = typeof choice === "string" ? choice : typeof out?.response === "string" ? out.response : "";
  const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const u = out?.usage;
  return { text: text.trim(), usage: { input: n(u?.prompt_tokens), output: n(u?.completion_tokens), cached: n(u?.prompt_tokens_details?.cached_tokens ?? u?.cached_tokens) } };
}
