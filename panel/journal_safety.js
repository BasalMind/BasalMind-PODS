// The self-harm floor and the 911 rule, the same as BasalMind's (say_safety.check). The patterns and the fixed words come from journal_rules.js
// (exported by BasalMind core); only the matching steps are written here, and test/panel/journal_safety.test.js replays core's own answers.
// Runs in this page only: a hit is shown to the person and is never stored, counted or sent.
export function makeSafety(data) {
  const R = data.rules;
  const rx = (src, flags) => new RegExp(src, flags);
  const zeroWidth = rx(R.zeroWidth, "g"), leetSymbol = rx(R.leetSymbol, "g"), spaced = rx(R.spacedLetters, "g");
  const keywords = rx(R.keywords, "i"), euphemism = rx(R.euphemism, "i"), weak = rx(R.weak, "i");
  const emergencyAll = rx(R.emergency, "gi"), allergyOnly = rx("^(?:" + R.allergyOnly + ")$", "i"), past = rx(R.past, "i");
  const family = rx("^(?:" + R.allergyFamily + ")$", "i"), bound = rx(R.bound, "gi"), acute = rx(R.acute, "i");
  const shape = rx("^(?:" + R.shape + ")$", "i"), bare = rx("^(?:" + R.bare + ")$", "i");
  const quotes = (s) => String(s || "").replace(/[\u2018\u2019]/g, "'");

  function normalize(message) {
    let m = String(message || "").normalize("NFKC");
    m = quotes(m.replace(zeroWidth, "")).toLowerCase();
    m = m.replace(/[013457]/g, (c) => R.leet[c] || c).replace(leetSymbol, (c) => R.leetSymbolMap[c]);
    return m.replace(spaced, (run) => run.replace(/[ .\-_*]/g, ""));
  }
  const either = (pattern, m) => pattern.test(m) || pattern.test(normalize(m)) || pattern.test(normalize(m.replace(/1/g, "l")));

  function selfHarm(text) {
    try {
      if (either(keywords, text)) return true;
      // core: a euphemism counts unless the only one present is an idiom-prone ("weak") one
      return either(euphemism, quotes(text));
    } catch (e) {
      return true; // fail closed: the crisis line is never the wrong answer here
    }
  }

  function allergyStatement(t, found) {
    if (!found.every((h) => family.test(h[0]))) return false;
    const spans = [...t.matchAll(bound)].map((m) => [m.index, m.index + m[0].length]);
    if (!found.every((h) => spans.some(([a, b]) => a <= h.index && h.index + h[0].length <= b))) return false;
    if (acute.test(t) || bare.test(t.trim())) return false;
    return shape.test(t.trim());
  }

  function emergency(text) {
    const t = quotes(text).toLowerCase().split(/\s+/).filter(Boolean).join(" ");
    const found = t ? [...t.matchAll(emergencyAll)] : [];
    if (!found.length) return false;
    if (past.test(t) && found.every((h) => allergyOnly.test(h[0]))) return false;
    return !allergyStatement(t, found);
  }

  function check(text) {
    if (typeof text !== "string" || !text.trim()) return null;
    const harm = selfHarm(text);
    let urgent = false;
    try {
      urgent = emergency(text);
    } catch (e) {
      urgent = true;
    }
    if (harm && urgent) return "self_harm_emergency";
    if (urgent) return "emergency";
    return harm ? "self_harm" : null;
  }

  // The fixed lines for a result: 911 first, then the crisis words. Plain journal wording; only the detection is chat's.
  function lines(kind) {
    const out = [];
    if (kind === "emergency" || kind === "self_harm_emergency") out.push(data.emergencyLine);
    if (kind === "self_harm" || kind === "self_harm_emergency") out.push(data.crisisText);
    return out;
  }
  return { check, lines, helplines: data.helplines, crisisLine: data.crisisLine };
}
