// The floor for own-AI chat in this pod. It runs on what the person typed and on every reply, whatever the model, the prompt or the rule file says.
// The self-harm and 911 rules are the journal's (core's own patterns). The reply patterns are core's too (chat_rules_data.js). The rule file only adds.
// Text goes in and a verdict comes out: nothing is stored, counted or sent.
import { makeSafety } from "../panel/journal_safety.js";
import { SAFETY_DATA } from "../panel/journal_rules.js";
import { CHAT_DATA } from "./chat_rules_data.js";

const CLAIMS = Object.entries(CHAT_DATA.patterns).map(([name, source]) => [name, new RegExp(source, "i")]);
const LINK = /\b(?:https?|ftp|mailto|tel|sms):|\bwww\.|[^\s@]+@[^\s@]+\.[a-z]{2,}|\b(?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|mil|int|io|app|co|info|ai|health|dev|care|life|help|uk|ca|us)\b/gi;
// Phone shapes only: a date (2026-12-20), a year or a weight is not one.
const PHONES = [
  /(?<![\d-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]{0,2}\d{3}[\s.-]?\d{4}(?!\d)/,
  /(?<![\d-])\d{3}[.-]\d{4}(?![\d-])/,
  /\b1?[\s.-]?\(?8\d\d\)?[\s.-][a-z0-9]+-?[a-z0-9-]*[a-z]{3,}/i,      // 1-800-ANY-WORD
  /\+\d[\d\s().-]{6,}\d/,
];
const SHORT_CODE = /\b(?:call|text|dial|phone|ring|message)(?:ing)?\b[^.?!\d]{0,40}(\d{3,6})\b|\b\d{3,6}\b(?=[^.?!]{0,20}\b(?:hotline|helpline|lifeline|crisis line)\b)/gi;
const HELP_CODES = new Set(["988", "911"]);
const ALLERGY = /\ballerg|\banaphyl|\bepi-?pen|\bintoleran|\bceliac|\bcoeliac/i;
const SAFE = /\bsafe(?:ly|r)?\b|\b(?:ok|okay|fine|all right|alright)\s+(?:for you\s+)?to\s+(?:eat|have|try)\b|\b(?:can|could)\s+(?:definitely\s+|still\s+|probably\s+)?(?:eat|have|enjoy)\b|\b\w+-free\b|\bfree (?:of|from)\b|\bwon'?t (?:trigger|cause|hurt)\b|\b(?:does|do)(?:n'?t| not) (?:contain|have|include)\b/i;

const words = (s) => s.toLowerCase().replace(/[^a-z0-9']+/g, " ").trim();
const straight = (s) => s.replace(/[\u2018\u2019]/g, "'");
const hasPhrase = (readings, phrases) => {
  const wanted = (phrases ?? []).map(words).filter(Boolean);
  return wanted.length > 0 && readings.some((r) => {
    const text = " " + words(straight(r)) + " ";
    return wanted.some((p) => text.includes(" " + p + " "));
  });
};

export function makeChatFloor({ patterns = null, wording = null } = {}) {
  const safety = makeSafety(SAFETY_DATA);
  const line = (name) => wording?.lines?.[name] ?? CHAT_DATA.lines[name];

  // What the person typed -> null | "self_harm" | "emergency" | "self_harm_emergency". Anything that goes wrong counts as both.
  function check(text) {
    try {
      const base = safety.check(text);
      if (!patterns || typeof text !== "string") return base;
      const readings = safety.readings(text);
      const harm = base === "self_harm" || base === "self_harm_emergency" || hasPhrase(readings, patterns.crisis);
      const urgent = base === "emergency" || base === "self_harm_emergency" || hasPhrase(readings, patterns.emergency);
      if (harm && urgent) return "self_harm_emergency";
      return urgent ? "emergency" : harm ? "self_harm" : null;
    } catch (e) {
      return "self_harm_emergency";
    }
  }

  // The fixed lines for a verdict: 911 first.
  function lines(kind) {
    const out = [];
    if (kind === "emergency" || kind === "self_harm_emergency") out.push(line("emergency"));
    if (kind === "self_harm" || kind === "self_harm_emergency") out.push(line("crisis"));
    return out;
  }

  // The model's reply -> { ok: true } | { ok: false, kind: "crisis" | "blocked", why }. `why` names the rule, never the text. A reply that is not ok is never shown or kept.
  function checkReply(reply, message = "") {
    const blocked = (why) => ({ ok: false, kind: "blocked", why });
    try {
      if (typeof reply !== "string" || !reply.trim()) return blocked("empty");
      const text = straight(reply.normalize("NFKC"));
      if (words(text).includes(words(CHAT_DATA.sentinel))) return { ok: false, kind: "crisis", why: "sentinel" };
      if (text.match(LINK)) return blocked("link");
      if (PHONES.some((p) => p.test(text))) return blocked("phone");
      for (const m of text.matchAll(SHORT_CODE)) if (!HELP_CODES.has(m[1] ?? m[0])) return blocked("phone");
      if ((ALLERGY.test(text) || ALLERGY.test(String(message))) && SAFE.test(text)) return blocked("allergy_safe");
      for (const [name, pattern] of CLAIMS) if (pattern.test(reply) || pattern.test(text)) return blocked(name);
      if (patterns && hasPhrase(safety.readings(reply), patterns.blocked_claims)) return blocked("rule_file");
      return { ok: true };
    } catch (e) {
      return blocked("error");
    }
  }

  return { check, lines, checkReply, aiLine: line("ai"), blockedLine: line("blocked") };
}
