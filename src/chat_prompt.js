// What the person's own AI is sent, in the order that lets Cloudflare reuse the start of the prompt (prefix caching): everything that stays the same first,
// everything that changes per turn last.
//   1 system text + BasalMind bundle     2 earlier turns     3 THE TAIL: passages + the new message
// Nothing that changes per turn (a time, an id, passages) may move above the tail. Labels come from core (chat_rules_data.js) and match the system text.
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
// A person's text can never open or close a block.
const data = (s, n) => clip(s, n).replace(/={2,}/g, "=");
const block = (label, body) => `=== ${label} ===\n${body}\n=== END ${label} ===`;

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

// The state block's label comes from core (BLOCKS["context"]); a core that has not exported it yet gets this fallback, never a missing block.
const CONTEXT_LABEL = LABEL.context || "TRUE RIGHT NOW";
export const CONTEXT_CHARS = 2000;

export function buildMessages({ bundle, turns = [], passages = [], message, context = null }) {
  const head = [bundle.system, block(LABEL.bundle, bundleText(bundle))];
  const shown = passages.slice(0, PASSAGES_MAX).map((p) => `[${p.kind === "plan" ? "plan" : `journal, ${data(p.day, 10)}`}] ${data(p.text, PASSAGE_CHARS)}`);
  const tail = [];
  if (context) tail.push(block(CONTEXT_LABEL, data(context, CONTEXT_CHARS)));      // changes during a day: tail only, so the head stays cached
  if (shown.length) tail.push(block(LABEL.passages, shown.join("\n\n")));
  tail.push(block(LABEL.message, data(message, 8000)));
  return [
    { role: "system", content: head.join("\n\n") },
    ...historyWindow(turns).map((t) => ({ role: t.role === "assistant" ? "assistant" : "user", content: data(t.text, TURN_CHARS) })),
    { role: "user", content: tail.join("\n\n") },
  ];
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
